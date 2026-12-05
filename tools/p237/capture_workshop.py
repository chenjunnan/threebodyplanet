"""Capture the actual independent cloud workshop at all 48 preset IDs."""
import argparse
import hashlib
import json
from pathlib import Path

from test_m5b_browser import _live_server, sync_playwright


def capture(root, output):
    output.mkdir(parents=True, exist_ok=True)
    with _live_server(root.resolve()) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 920, "height": 510})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/game/?mode=cloud-workshop")
        canvas = page.locator("canvas")
        canvas.wait_for()
        records = []
        for number in range(1, 49):
            key = f"M{number:02}"
            page.locator("#cloud-preset").select_option(key)
            page.wait_for_function(
                "(id)=>document.querySelector('canvas').dataset.preset===id", arg=key,
            )
            name = key + ".jpg"
            page.screenshot(path=output / name, type="jpeg", quality=88, timeout=50000)
            metadata = page.evaluate("""() => {
              const c=document.querySelector('canvas'), gl=c.getContext('webgl2');
              return {width:c.width,height:c.height,error:gl.getError(),
                thickness:+document.querySelector('#cloud-thickness').value,
                coverage:+document.querySelector('#cloud-coverage').value};
            }""")
            if metadata["error"]:
                raise RuntimeError((key, metadata))
            records.append(dict(
                id=key, file=name, sha256=hashlib.sha256((output / name).read_bytes()).hexdigest(),
                kind="ART_PREVIEW", **metadata,
            ))
            print(key, flush=True)
        (output / "index.json").write_text(json.dumps(records, indent=2) + "\n")
        if errors:
            raise RuntimeError(errors)
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    capture(args.root, args.out)
