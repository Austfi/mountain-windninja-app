import collections, hashlib, io, json, re, sys, time
from pathlib import Path
from urllib.parse import urlsplit
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

BASE = 'https://mountainwindninja--berthoud-demo-p6b49ycc.web.app'
HOME = urlsplit(BASE).hostname
out = Path("results")
out.mkdir(exist_ok=True)

def camera_report(canvas):
    box = canvas.bounding_box()
    if not box:
        return {}
    png = canvas.screenshot(timeout=25000, animations="disabled")
    pic = Image.open(io.BytesIO(png)).convert("RGB").resize((192, 96))
    return {"width": int(box["width"]), "height": int(box["height"]), "unique_colors": len(set(pic.getdata()))}

def check(browser, label, width, height):
    ctx = browser.new_context(viewport={"width":width,"height":height},
                              is_mobile=label=="mobile", has_touch=label=="mobile", device_scale_factor=1)
    page = ctx.new_page()
    page.set_default_timeout(22000)
    stats = collections.Counter()
    errors = collections.Counter()
    hosts = set()
    fields = set()
    def observed(res):
        url = urlsplit(res.url)
        host = url.hostname or ''
        path = url.path.lower()
        if not host: return
        hosts.add(host)
        if host==HOME:
            m=re.search(r"/wind-([0-2])\.json$",path)
            if m and res.ok: fields.add(int(m.group(1)))
            if res.status>=400: stats["site_http_"+str(res.status)]+=1
        else:
            mime=res.headers.get("content-type","").lower()
            if path.endswith(".terrain") or "quantized-mesh" in mime: kind="terrain_tile"
            elif mime.startswith("image/") and ('tile' in path or re.search(r'/[0-9]+/',path) or 'virtualearth' in host or 'arcgisonline' in host): kind="imagery_tile"
            elif "endpoint" in path and "/assets/" in path:
                kind="ion_terrain_endpoint" if "/assets/1/" in path else "ion_other_endpoint"
            elif path.endswith("layer.json"): kind="terrain_layer"
            elif mime.startswith("image/"): kind="external_image"
            else: kind="other"
            outcome='ok' if 200<=res.status<300 else str(res.status)
            stats[kind+"_"+outcome]+=1
    page.on("response",observed)
    page.on("requestfailed",lambda req: errors.update(["failed_request_"+str(urlsplit(req.url).hostname)]))
    page.on("pageerror",lambda err: errors.update(["page_error"]))
    report={"device":label,"hours_utc":[]}
    try:
        page.goto(BASE+"/", wait_until="domcontentloaded", timeout=45000)
        page.get_by_role("heading",name="Berthoud Pass forecast").wait_for()
        report["deep_link"]=urlsplit(page.url).path=="/forecasts/berthoud-pass"
        page.reload(wait_until="domcontentloaded")
        page.get_by_role("heading",name="Berthoud Pass forecast").wait_for()
        report["refresh"]=True
        show=page.get_by_role("button",name="Arrows",exact=True)
        show.wait_for()
        canvas=page.locator(".cesium-widget canvas").first
        canvas.wait_for(timeout=40000)
        for _ in range(25):
            page.wait_for_timeout(1000)
            if stats["terrain_tile_ok"] and stats["imagery_tile_ok"]: break
        report["canvas"]=camera_report(canvas)
        report["renderer_errors"]=page.locator(".cesium-widget-errorPanel:visible").count()
        report["webgl2"]=canvas.evaluate("(canvas) => Boolean(canvas.getContext('webgl2'))")
        for i,hour in enumerate(("04:00","05:00","06:00")):
            if i: page.get_by_role("button",name="Next timestep").click()
            page.get_by_text(re.compile(hour+r"\s+UTC")).first.wait_for()
            report["hours_utc"].append(hour)
        show.click()
        canvas.scroll_into_view_if_needed()
        page.wait_for_timeout(1800)
        before=canvas.screenshot(timeout=25000)
        (out/f"{label}-arrows.png").write_bytes(before)
        page.get_by_role("button",name="Hide wind").click()
        page.wait_for_timeout(1000)
        hidden=canvas.screenshot(timeout=25000)
        page.get_by_role("button",name="Show wind").click()
        page.get_by_role("button",name="Particles",exact=True).click()
        page.wait_for_timeout(2200)
        particles=canvas.screenshot(timeout=25000)
        (out/f"{label}-particles.png").write_bytes(particles)
        def changed(a,b):
            a=Image.open(io.BytesIO(a)).convert('RGB')
            b=Image.open(io.BytesIO(b)).convert('RGB')
            if a.size != b.size: return -1
            return sum(max(p)>12 for p in ImageChops.difference(a,b).getdata())
        report["changed_pixels_hide_arrows"]=changed(before,hidden)
        report["changed_pixels_show_particles"]=changed(hidden,particles)
        links=page.locator('a[download]')
        report["download_count"]=links.count()
        checks=[]
        for link in links.all():
            with page.expect_download(timeout=20000) as event: link.click()
            dl=event.value
            if dl.failure(): raise ValueError("Download failed")
            saved=Path(dl.path())
            checks.append((dl.suggested_filename,saved.stat().st_size,hashlib.sha256(saved.read_bytes()).hexdigest()))
            if dl.suggested_filename=='provenance.json': proof=json.loads(saved.read_text())
        index=page.request.get(BASE+'/demo/berthoud-pass/output.json').json()
        sizes={e['filename']:e['size_bytes'] for e in index['files']}
        raster_hashes={f['vel_sha256'] for f in proof['execution']['timesteps']} | {f['ang_sha256'] for f in proof['execution']['timesteps']}
        report["downloads_verified"]=len(checks)==len(sizes)==7 and all(sizes.get(name)==size for name,size,digest in checks) and {d for n,s,d in checks if n.endswith('.asc')}==raster_hashes
        report["horizontal_overflow"]=page.evaluate("document.documentElement.scrollWidth > innerWidth+1")
    except Exception as exc:
        # Error messages can include signed network URLs. Record the type and source line only.
        tb=exc.__traceback__
        while tb and tb.tb_frame.f_code.co_filename!=__file__: tb=tb.tb_next
        report["test_error"]={"type":type(exc).__name__,"line":tb.tb_lineno if tb else None}
    report.update(hosts=sorted(hosts),network=dict(stats),errors=dict(errors),fields=sorted(fields))
    print(json.dumps(report),flush=True)
    (out/f"{label}.json").write_text(json.dumps(report,indent=2))
    ctx.close()
    return report

with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--enable-webgl","--ignore-gpu-blocklist"])
    reports=[check(browser,*device) for device in [("desktop",1440,900),("mobile",390,844)]]
    browser.close()
    sys.exit(0 if all(r.get("downloads_verified") and r.get("deep_link") and r.get("refresh") and r.get("webgl2") and r.get("canvas",{}).get("unique_colors",0)>16 and r.get("renderer_errors")==0 and r.get("changed_pixels_hide_arrows",0)>10 and r.get("changed_pixels_show_particles",0)>10 and r["network"].get("terrain_tile_ok") and r["network"].get("imagery_tile_ok") and r["fields"]==[0,1,2] and not r["errors"].get("page_error") for r in reports) else 1)