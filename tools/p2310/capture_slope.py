"""Capture D12 at the slope measured by the archived terrain evaluator."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'tests'), str(ROOT / 'tools')]

from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402


def capture(root, output, report):
    result = next(row for row in json.loads(report.read_text()) if row['id'] == 'D12')
    expected, slope = result['readiness'], result['evidence']
    query = urlencode({
        'run': expected['run_id'], 'mode': 'observation', 'enter': 1, 'diagnostics': 1,
        't_s': 3600, 'latitude_deg': slope['latitude_deg'], 'longitude_deg': slope['longitude_deg'],
        'view_elevation_deg': -10, 'view_azimuth_deg': 0,
    })
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 720, 'height': 450})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f'{base}/game/?{query}', wait_until='domcontentloaded')
        wait_game(page, 'game.pendingTiles===0 && !!game.environmentHash', timeout=90000)
        page.wait_for_function('() => window.__P1_DIAGNOSTICS__?.art?.landscape?.instances > 0',
                               timeout=90000)
        page.keyboard.press('KeyH')
        page.locator('#world').screenshot(path=output / 'D12-slope.jpg')
        data = page.evaluate('''() => {
            const g=window.__P1_DIAGNOSTICS__;
            return {run:g.runId,terrain:g.terrainHash,environment:g.environmentHash,
                lat:g.latitudeDeg,lon:g.longitudeDeg,elevation:g.elevationM,
                camera:g.renderCamera,time:g.simulationTimeS,landscape:g.art.landscape};
        }''')
        browser.close()
    assert not errors, errors
    assert data['terrain'] == expected['terrain_contract_sha256']
    assert data['environment'] == expected['environment_result_sha256']
    assert abs(data['lat'] - slope['latitude_deg']) < 1e-7
    assert abs(data['lon'] - slope['longitude_deg']) < 1e-7
    evidence = json.dumps({'game': data, 'slope': slope}, indent=2) + '\n'
    (output / 'D12-slope.json').write_text(evidence)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('report', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root, args.output, args.report)
