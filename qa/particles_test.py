"""Check the live wind particles in headless Chromium with and without WebGL."""

import argparse
from datetime import datetime, UTC
from io import BytesIO
import json
from pathlib import Path
import re
import time
from urllib.parse import parse_qs, urlsplit, urlencode
from zoneinfo import ZoneInfo

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright


SWIFTSHADER = [
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--enable-webgl", "--ignore-gpu-blocklist",
]


def frame(canvas, path=None):
    """Compare only interior terrain, away from the time controls and credits."""
    img = Image.open(BytesIO(canvas.screenshot(timeout=30_000))).convert("RGB")
    if path:
        img.save(path)
    w, h = img.size
    assert w >= 250 and h >= 180, img.size
    return img.crop((w // 8, h // 5, w * 7 // 8, h * 4 // 5))


def changed(a, b):
    assert a.size == b.size, (a.size, b.size)
    # Ignore small antialiasing fluctuations in static terrain.
    return sum(ImageChops.difference(a, b).convert("L").histogram()[16:])


def measure_motion(page, canvas, output, report):
    # Keep the camera still and compare separated frames, not just a play indicator.
    # A second change rules out a single late texture load.
    started = time.monotonic()
    previous = frame(canvas, output("particles-a"))
    differences = []
    while time.monotonic() - started < 35:
        page.wait_for_timeout(650)
        current = frame(canvas, output("particles-b"))
        differences.append(changed(previous, current))
        previous = current
        if len(differences) >= 2 and min(differences[-2:]) > 20:
            break
    report["changed_pixels"] = differences
    assert len(differences) >= 2 and min(differences[-2:]) > 20, (
        "No sustained particle motion in the map interior", differences
    )
    assert previous.resize((100, 80)).getcolors(48) is None, "Blank map"
    return previous


def check_particles(page, mobile, output, report):
    loc = page.locator
    page.wait_for_selector('#viewer[data-ready="true"], #fallback:visible')
    assert not loc("#fallback").is_visible(), loc("#reason").text_content()
    expect(loc("#loading")).to_be_hidden()
    expect(loc("#state")).not_to_have_text("Loading")
    report["state"] = loc("#state").inner_text()
    report["version"] = loc("#version").inner_text()
    canvas = loc("#viewer .cesium-widget canvas").first
    expect(canvas).to_be_visible()
    report["renderer"] = canvas.evaluate("""c => {
        const gl = c.getContext("webgl2");
        if (!gl || gl.isContextLost()) return null;
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        return gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    }""")
    assert report["renderer"], "Missing WebGL2 on the scene canvas"
    report["primitives"] = int(loc("#viewer").get_attribute("data-particles") or 0)
    assert report["primitives"] > 0, "No particle primitives attached"

    def press(control):
        if mobile:
            control.tap()
        else:
            control.click()

    motion = loc("#motion")
    expect(motion).to_have_text("Pause")
    expect(motion).to_have_attribute("aria-pressed", "true")
    canvas.scroll_into_view_if_needed()
    page.wait_for_selector('#viewer[data-terrain="ready"]')
    expect(loc("#viewer .mountain-label:visible").filter(has_text="Peak 8")).to_be_visible()
    page.wait_for_timeout(1500)
    active = measure_motion(page, canvas, output, report)
    press(motion)
    expect(motion).to_have_attribute("aria-pressed", "false")
    expect(motion).to_have_text("Play")
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(900)
    paused = frame(canvas, output("paused"))
    page.wait_for_timeout(650)
    report["paused_pixels"] = changed(paused, frame(canvas))
    report["hidden_pixels"] = changed(active, paused)
    press(motion)
    expect(motion).to_have_attribute("aria-pressed", "true")
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(1400)
    report["restored_pixels"] = changed(paused, frame(canvas, output("resumed")))
    # Same camera and forecast, same elapsed time. Hold the moving overlay to
    # a higher signal than any residual variation in stationary terrain.
    signal = min(report["hidden_pixels"], report["restored_pixels"],
                 *report["changed_pixels"][-2:])
    assert signal > max(20, report["paused_pixels"]), report

    buttons = loc("#times button")
    report["hours"] = buttons.count()
    assert report["hours"] == 6, "Expected the six published forecast hours"
    report["selected"] = []
    for button in (buttons.first, buttons.last):
        press(button)
        expect(button).to_have_attribute("aria-pressed", "true")
        expect(loc('#times button[aria-pressed="true"]')).to_have_count(1)
        expect(loc("#valid")).to_have_text(re.compile(r"\S"))
        report["selected"].append([loc("#valid").inner_text(), loc("#lead").inner_text()])
    assert report["selected"][0][0] != report["selected"][1][0], "Time selection did not update"
    press(loc("#reset"))
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(1300)
    assert not loc("#fallback").is_visible(), loc("#reason").text_content()
    assert not loc(".cesium-widget-errorPanel:visible").count()


def check_fallback(page, report):
    assert not page.evaluate("!!document.createElement('canvas').getContext('webgl2')")
    expect(page.locator("#fallback")).to_be_visible(timeout=30_000)
    expect(page.locator("#controls")).to_be_hidden()
    report["reason"] = page.locator("#reason").inner_text()
    assert re.search("webgl", report["reason"], re.I), report["reason"]
    link = page.locator("#fallback a")
    expect(link).to_be_visible()
    url = link.evaluate("a => a.href")
    assert url == page.locator("#map-link").evaluate("a => a.href")
    assert url == "https://austfi.github.io/breckenridge-wind/?solver=" + report["choice"], url
    report["fallback_url"] = url


def run(browser, url, label, width, height, directory):
    mobile = label != "desktop"
    # Desktop opens the unqualified mass URL. A phone deep link selects momentum.
    choice = "momentum" if mobile else "mass"
    q = urlencode({"solver": choice}) if mobile else ""
    url = urlsplit(url)._replace(query=q, fragment="").geturl()
    expected = "momentum" if mobile else "mass_conservation"
    context = browser.new_context(
        viewport={"width": width, "height": height}, device_scale_factor=1,
        is_mobile=mobile, has_touch=mobile, timezone_id="UTC", service_workers="block",
    )
    page = context.new_page()
    # Simulate a transient outage on the first mobile load in staging.
    # A real response from the published forecast is still mandatory.
    simulate = label == "mobile" and urlsplit(url).hostname == "127.0.0.1"
    if simulate:
        page.route(
            "https://raw.githubusercontent.com/**/latest.json*",
            lambda route: route.fulfill(status=503, headers={"Access-Control-Allow-Origin": "*"}),
            times=1,
        )
    page.set_default_timeout(60_000)
    report = dict(device=label, choice=choice, tested_at=datetime.now(UTC).isoformat(), viewport=[width, height])
    errors = []
    warnings = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def output(name):
        return directory / f"{label}-{name}.png" if directory else None

    def console(msg):
        if msg.type == "error" and not msg.location.get("url", "").endswith("favicon.ico"):
            resource = msg.location.get("url", "")
            if "Failed to load resource" in msg.text and urlsplit(resource).path.endswith(
                ("/latest.json", "/provenance.json")
            ):
                report.setdefault("transient_fetch_errors", []).append(msg.text[:100])
            else:
                errors.append(msg.text[:500])
        elif msg.type == "warning" and len(warnings) < 5:
            warnings.append(msg.text[:300])

    page.on("console", console)
    forecasts = []
    page.on("response", lambda r: forecasts.append(r)
            if r.ok and urlsplit(r.url).path.endswith("/latest.json") else None)
    try:
        response = page.goto(url, wait_until="domcontentloaded")
        assert response and response.ok, f"Could not load {url}: {response}"
        expect(page.locator("#solvers a[aria-current]")).to_have_count(1)
        expect(page.locator("#" + choice)).to_have_attribute("aria-current","page")
        expect(page.locator("#map-link")).to_have_attribute(
            "href", "https://austfi.github.io/breckenridge-wind/?solver=" + choice
        )
        if label == "fallback":
            check_fallback(page, report)
        else:
            check_particles(page, mobile, output, report)
            assert forecasts, "Missing live forecast response"
            run_data = forecasts[-1].json()
            host = urlsplit(forecasts[-1].url)
            report["data_host"] = host.hostname
            report["solver"] = run_data["solver"]
            report["surface"] = run_data.get("vegetation")
            assert run_data["solver"] == expected
            assert host.path.endswith("/momentum/latest.json") == mobile
            assert run_data.get("vegetation") == "landfire_2025"
            expect(page.locator("#surface")).to_contain_text("LANDFIRE 2025")
            for target in ["mass", "momentum"]:
                link = page.locator("#" + target).evaluate("a=>a.href")
                query = parse_qs(urlsplit(link).query)
                assert query["solver"] == [target]
                assert query["valid"] == [run_data["hours"][-1]["valid_time"]]
            if simulate:
                assert report.get("transient_fetch_errors"), "Outage was not simulated"
            assert not run_data["replay"] and len(run_data["hours"]) == report["hours"]
            if run_data.get("windninja_version"):
                assert run_data["windninja_version"] in report["version"]
            report["cycle"] = run_data["cycle"]
            report["generated_at"] = run_data["generated_at"]
            report["valid_times"] = [h["valid_time"] for h in run_data["hours"]]
            for (text, lead), hour in zip(report["selected"], run_data["hours"][::5], strict=True):
                local = datetime.fromisoformat(hour["valid_time"]).astimezone(ZoneInfo("America/Denver"))
                assert local.strftime("%I:%M %p %Z").lstrip("0") in " ".join(text.split()), text
                assert lead == f"HRRR +{hour['lead']} h", lead
        assert not page.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), (
            "Horizontal overflow", label
        )
        if directory:
            page.screenshot(path=output("viewer"), full_page=True)
        if label == "fallback":
            page.locator("#fallback a").tap()
            expect(page.locator("#forecast")).to_be_visible(timeout=35_000)
            expect(page.locator("#map")).to_be_visible()
            expect(page.locator("#speed")).to_have_text(re.compile(r"^\d+(\.\d+)?$"))
            report["fallback_valid"] = page.locator("#valid").inner_text()
            if directory:
                page.screenshot(path=output("2d"), full_page=True)
        assert not errors, errors
        report["passed"] = True
    except Exception as exc:
        report["failure"] = str(exc)[:1200]
        if directory:
            try:
                page.screenshot(path=output("failure"), timeout=10_000)
            except Exception:
                pass
    finally:
        report.update(errors=errors[:8], warnings=warnings)
        print(json.dumps(report), flush=True)
        if directory:
            (directory / f"{label}.json").write_text(json.dumps(report, indent=2))
        context.close()
    return report.get("passed", False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="Local HTTP server or public HTTPS viewer URL")
    parser.add_argument("--screenshots", type=Path, help="Artifact directory for PNGs and JSON results")
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as runner:
        browser = runner.chromium.launch(args=SWIFTSHADER)
        results = [run(browser, args.url, name, w, h, args.screenshots)
                   for name, w, h in [("desktop", 1280, 860), ("mobile", 390, 844)]]
        browser.close()
        browser = runner.chromium.launch(args=["--disable-webgl", "--disable-webgl2"])
        results.append(run(browser, args.url, "fallback", 390, 844, args.screenshots))
        browser.close()
    if not all(results):
        raise SystemExit("Wind viewer browser checks failed")


if __name__ == "__main__":
    main()
