"""Exercise the release build over HTTP in two Chromium WebGL viewports."""

import contextlib
import hashlib
import io
import json
import os
import re
import struct
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

OUT = Path("results")
OUT.mkdir(exist_ok=True)
DEMO = "/demo/berthoud-pass/"
PREVIEW = "https://mountainwindninja--berthoud-demo-p6b49ycc.web.app"
FRONTEND = Path(sys.argv[1])
VIEWPORTS = [("desktop", 1440, 900), ("mobile", 390, 844)]

# Resium publishes the native viewer via React refs. Read that existing ref in
# the test so we can query the *rendered terrain mesh*, without shipping a debug API.
PICK_TERRAIN = r"""(canvas) => {
    let viewer;
    for (let el=canvas; el && !viewer; el=el.parentElement) {
        const key=Object.keys(el).find(k => k.startsWith("__reactFiber$"));
        for (let f=el[key]; f && !viewer; f=f.return) {
            for (let s=f.memoizedState; s && !viewer; s=s.next) {
                const value=s.memoizedState;
                for (const v of [value, value?.current, value?.current?.cesiumElement]) {
                    if (v?.scene?.globe && v?.camera?.getPickRay) { viewer=v; break; }
                }
            }
        }
    }
    if (!viewer) return {reason:"viewer ref unavailable"};
    const globe=viewer.scene.globe, camera=viewer.camera, heights=[];
    for (const x of [.32,.41,.50,.59,.68]) for (const y of [.32,.41,.50,.59,.68]) {
        const ray=camera.getPickRay({x:x*canvas.clientWidth,y:y*canvas.clientHeight});
        const pos=globe.pick(ray,viewer.scene);
        if (!pos) continue;
        const h=globe.ellipsoid.cartesianToCartographic(pos).height;
        if (Number.isFinite(h) && h>2100 && h<4900) heights.push(Math.round(h));
    }
    return {samples:heights.length,min:Math.min(...heights),max:Math.max(...heights),
            pitch:camera.pitch*180/Math.PI,camera_height:camera.positionCartographic.height};
}"""


def image_of(data):
    return Image.open(io.BytesIO(data)).convert("RGB")


def center(image):
    w, h = image.size
    return image.crop((int(w*.10), int(h*.08), int(w*.90), int(h*.75)))


def difference(before, after):
    diff = ImageChops.difference(center(image_of(before)), center(image_of(after)))
    return sum(max(rgb) > 15 for rgb in diff.getdata())


def get_render(canvas, label, mode):
    data = canvas.screenshot(timeout=45000)
    (OUT / f"{label}-{mode}.png").write_bytes(data)
    return data


def download_files(page, base):
    items = page.request.get(base+DEMO+"output.json",max_redirects=0).json()["files"]
    sizes = {item["filename"]: item["size_bytes"] for item in items}
    assert len(sizes) == 7
    recorded = {}
    links = page.locator("a[download]")
    expect(links).to_have_count(7)
    for link in links.all():
        with page.expect_download() as event:
            link.click()
        download = event.value
        assert not download.failure()
        name = download.suggested_filename
        data = Path(download.path()).read_bytes()
        assert name not in recorded and sizes[name] == len(data)
        recorded[name] = hashlib.sha256(data).hexdigest()
        if name == "provenance.json":
            provenance = json.loads(data)
    expected = {step[key] for step in provenance["execution"]["timesteps"]
                for key in ("vel_sha256", "ang_sha256")}
    assert len(expected) == 6 and expected == {d for n, d in recorded.items() if n.endswith(".asc")}
    return sorted(recorded)


def terrain_asset(page, base):
    path = base+DEMO+"terrain/"
    metadata = page.request.get(path+"metadata.json",max_redirects=0)
    height = page.request.get(path+"height.i16",max_redirects=0)
    relief = page.request.get(path+"relief.jpg",max_redirects=0)
    assert metadata.ok and height.ok and relief.ok
    data = height.body()
    assert len(data) == 513 * 513 * 2
    values = struct.unpack("<263169h", data)
    assert max(values) > 3400 and min(v for v in values if v > 0) < 3400
    tags = json.dumps(metadata.json()).lower()
    for blob in (data, relief.body()):
        assert hashlib.sha256(blob).hexdigest() in tags
    return {"width": 513, "height": 513, "min": min(values), "max": max(values)}


def check(browser, label, width, height, base):
    context = browser.new_context(viewport={"width":width,"height":height},
                                  is_mobile=label=="mobile", has_touch=label=="mobile",
                                  device_scale_factor=1, accept_downloads=True, service_workers="block")
    origin = urlsplit(base)
    external = set()
    page_errors = []
    site_errors = []
    assets = set()
    def intercept(route):
        url = urlsplit(route.request.url)
        if url.scheme in ("http","https") and (url.scheme, url.netloc) != (origin.scheme, origin.netloc):
            external.add(url.hostname)
            route.abort()
        else:
            route.continue_()
    context.route("**/*", intercept)
    page=context.new_page()
    page.set_default_timeout(35000)
    def response(res):
        path = urlsplit(res.url).path
        if res.ok:
            assets.add(path)
        if res.status >= 400:
            site_errors.append([res.status,path])
    page.on("response",response)
    page.on("pageerror",lambda err: page_errors.append(type(err).__name__))
    report={"device":label, "origin":base}
    try:
        page.goto(base, wait_until="domcontentloaded")
        expect(page).to_have_url(base+"/forecasts/berthoud-pass")
        page.reload(wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="Berthoud Pass forecast")).to_be_visible()
        canvas=page.locator(".cesium-widget canvas").first
        expect(canvas).to_be_visible()
        assert canvas.evaluate("c => Boolean(c.getContext('webgl2'))")
        report["asset"] = terrain_asset(page, base)
        # A new channel release can retain the same URL. Confirm the forecast
        # and packaged terrain on that origin match the pinned source tree.
        hashes = {}
        for name in ("forecast.json", "wind-0.json", "wind-1.json", "wind-2.json", "output.json",
                     "files/provenance.json", "terrain/metadata.json", "terrain/height.i16", "terrain/relief.jpg"):
            response = page.request.get(base+DEMO+name, max_redirects=0)
            assert response.ok, name
            checksum = hashlib.sha256(response.body()).hexdigest()
            assert checksum == hashlib.sha256((FRONTEND/DEMO.strip("/")/name).read_bytes()).hexdigest(), name
            hashes[name] = checksum
        report["pinned_files"] = hashes
        for index, hour in enumerate(("04:00", "05:00", "06:00")):
            if index: page.get_by_role("button",name="Next timestep").click()
            expect(page.get_by_text(re.compile(hour+r"\s+UTC")).first).to_be_visible()
        page.get_by_role("button",name="Next timestep").click()
        expect(page.get_by_text(re.compile(r"04:00\s+UTC")).first).to_be_visible()
        report["downloads"] = download_files(page, base)
        page.get_by_role("button",name="Arrows",exact=True).click()
        canvas.scroll_into_view_if_needed()
        deadline=time.monotonic()+70
        while time.monotonic()<deadline:
            mesh = canvas.evaluate(PICK_TERRAIN)
            if mesh.get("samples", 0)>=4 and mesh["max"] - mesh["min"] > 30: break
            page.wait_for_timeout(1000)
        report["terrain"] = mesh
        assert mesh.get("samples",0)>=4 and mesh["max"] - mesh["min"] > 30, mesh
        assert -89.95 < mesh["pitch"] < -2 and 2500 < mesh["camera_height"] < 100000, mesh
        assert all(DEMO+"terrain/"+file in assets for file in ("metadata.json","height.i16","relief.jpg"))
        assert all(DEMO+f"wind-{index}.json" in assets for index in range(3))
        for mode in ("Arrows","Particles"):
            page.get_by_role("button",name=mode,exact=True).click()
            page.wait_for_timeout(2000)
            active=get_render(canvas,label,mode.lower())
            page.get_by_role("button",name="Hide wind").click()
            page.wait_for_timeout(1500)
            hidden=get_render(canvas,label,mode.lower()+"-hidden")
            page.get_by_role("button",name="Show wind").click()
            page.wait_for_timeout(1500)
            shown=get_render(canvas,label,mode.lower()+"-restored")
            report[mode]={"hide_pixels":difference(active,hidden), "show_pixels":difference(hidden,shown)}
            assert min(report[mode].values()) > 20, report[mode]
            assert len(set(center(image_of(hidden)).resize((120,90)).getdata())) > 32
        page.screenshot(path=str(OUT/f"{label}-viewer.png"))
        assert page.locator(".cesium-widget-errorPanel:visible").count()==0
        assert not page.evaluate("document.documentElement.scrollWidth > innerWidth+1")
        assert not page_errors and not site_errors and not external
        report["passed"]=True
    except Exception as err:
        tb=err.__traceback__
        while tb and tb.tb_next and tb.tb_next.tb_frame.f_code.co_filename == __file__:
            tb=tb.tb_next
        report["failure"]={"type":type(err).__name__,"line":tb.tb_lineno}
        try: page.screenshot(path=str(OUT/f"{label}-failure.png"),timeout=10000)
        except Exception: pass
    finally:
        report.update(external_hosts=sorted(external),page_errors=page_errors,site_errors=site_errors)
        print(json.dumps(report),flush=True)
        (OUT/f"{label}.json").write_text(json.dumps(report,indent=2))
        context.close()
    return report.get("passed",False)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kw):
        super().__init__(*args,directory=str(FRONTEND/"dist-demo"),**kw)

    def do_GET(self):
        if urlsplit(self.path).path == "/forecasts/berthoud-pass": self.path="/index.html"
        super().do_GET()

    def log_message(self, fmt, *args): pass


@contextlib.contextmanager
def test_origin():
    preview = os.environ.get("PREVIEW_URL", "")
    if preview:
        if preview != PREVIEW:
            raise ValueError("Unknown Firebase preview origin")
        yield preview
        return
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()


with test_origin() as base, sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-gl=angle","--use-angle=swiftshader",
                                      "--enable-unsafe-swiftshader","--enable-webgl","--ignore-gpu-blocklist"])
    results=[check(browser,*device,base) for device in VIEWPORTS]
    browser.close()
    sys.exit(0 if all(results) else 1)
