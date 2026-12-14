# SPDX-License-Identifier: MIT
"""Run the packaged command and inspect its held-only challenge in the installed Studio."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from phaseglass.resources import resource_root
from phaseglass.server import Handler, StudioServer


def exercise(browser, port, mirror, held, width):
    page = browser.new_page(viewport={"width": width, "height": 920}, reduced_motion="reduce")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{port}/sweep.html")
    page.locator("#sweep-case").select_option(label=mirror["title"])
    page.get_by_text("Edit or import the experiment", exact=True).click()
    page.locator("#validation-editor").fill(held)
    expect(page.locator("#fit-button")).to_be_disabled()
    page.locator("#apply-packets").click()
    page.locator("#fit-button").click()
    page.locator("#predict-button").click(timeout=35000)
    expect(page.locator("#result-heading")).to_have_text("A held position failed.", timeout=35000)
    expect(page.locator(".sweep-mode")).to_have_count(2)
    expect(page.locator("#joint-check")).to_contain_text("passes")
    page.locator(".position-check.mismatch").press("Enter")
    pair = page.locator("#trace-pair")
    expect(pair).to_be_focused()
    assert pair.evaluate("el => getComputedStyle(el).outlineStyle !== 'none'")
    expect(pair).to_have_value("1")
    expect(page.locator("#pose-view")).to_have_value("h1")
    expect(page.locator("#trace-reading")).to_contain_text("Held 2 · pair 1")
    page.locator("#trace-sample").press("End")
    frequency = int(mirror["training"]["frequencies_hz"][-1])
    expect(page.locator("#trace-reading")).to_contain_text(f"{frequency} Hz")
    assert page.locator("#trace-sample").evaluate("el => getComputedStyle(el).outlineStyle !== 'none'")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if width == 1280:
        result = json.loads(page.locator("#sweep-evidence").text_content())
        blocked = json.loads(held)
        for i, candidate in enumerate(result["fit"]["candidates"]):
            blocked["rx_poses_m"][i][1] = candidate["position_m"]
        page.locator("#validation-editor").fill(json.dumps(blocked))
        page.locator("#apply-packets").click()
        page.locator("#fit-button").click()
        page.locator("#predict-button").click(timeout=35000)
        expect(page.locator("#result-heading")).to_have_text("No held mode could be scored.", timeout=35000)
        expect(page.locator("#prediction-copy")).to_contain_text("0.15 m")
        expect(page.locator(".sweep-mode").first).to_contain_text("receiver 2")
        expect(page.locator("#held-inspection")).to_be_hidden()
    page.locator("#validation-editor").fill("{}")
    expect(page.locator("#held-inspection")).to_be_hidden()
    assert not errors, errors
    page.close()
    print(f"Checked localized mismatch, retained modes, keyboard inspection and invalidation at {width}px")


def main():
    cases = json.loads((resource_root() / "examples/coherent/index.json").read_text())
    mirror = next(case for case in cases if case["id"] == "mirror")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "held.json"
        result = subprocess.run([sys.executable, "-m", "phaseglass.cli", "sweep-demo", "--challenge",
                                 "--save-held", path], capture_output=True, check=True, text=True)
        assert json.loads(result.stdout)["held_status"] == "held-position-mismatch"
        held = path.read_text()
    with StudioServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(channel="chrome")
                try:
                    for width in (390, 1280):
                        exercise(browser, server.server_port, mirror, held, width)
                finally:
                    browser.close()
        finally:
            server.shutdown()
            thread.join(timeout=5)


if __name__ == "__main__":
    main()
