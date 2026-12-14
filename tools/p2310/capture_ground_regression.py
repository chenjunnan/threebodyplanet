"""Replay archived D12 rock contact and T03/T04 shoreline controls in Game."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from p237.capture import diagnostic_hook  # noqa: E402
from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402

from threebody.web.world_catalog import readiness  # noqa: E402

D12 = "p2310-d12-r-7021f67dcf85a89e"
SLOPE_SITE = (-52.44373298906938, 38.045677711302616)
SHORES = {
    "T03-gentle": ("p236-t03-r-ce2c109a20469aee", -.8333, 52.935, -14, -28),
    "T04-steep": ("p236-t04-r-9cb5fef3cf4f48cb", -6.9998991848, 7.4996291526, -18, 105.66),
    "T04-steep-windy": ("p236-t04-r-9cb5fef3cf4f48cb", -8.4, 7.137791442871, -18, 0),
}


def open_site(page, base, root, run, t_s, latitude, longitude, pitch, yaw):
    source = readiness(root, run)
    assert source["can_enter_game"], source
    params = urlencode(dict(run=run, mode="observation", diagnostics=1, enter=1, t_s=t_s,
                            latitude_deg=latitude, longitude_deg=longitude,
                            view_elevation_deg=pitch, view_azimuth_deg=yaw))
    page.goto(f"{base}/game/?{params}", wait_until="domcontentloaded")
    wait_game(page, "game.pendingTiles===0 && !!game.environmentHash", timeout=90000)
    identity = page.evaluate("""() => {
        const g=window.__P1_DIAGNOSTICS__;
        return {run:g.runId, terrain:g.terrainHash, environment:g.environmentHash,
                timeS:g.simulationTimeS, latitude:g.latitudeDeg, longitude:g.longitudeDeg,
                camera:g.renderCamera, quality:g.quality};
    }""")
    assert identity["run"] == run and identity["timeS"] == t_s
    assert identity["terrain"] == source["terrain_contract_sha256"]
    assert identity["environment"] == source["environment_result_sha256"]
    assert identity["latitude"] == latitude and identity["longitude"] == longitude
    page.keyboard.press("KeyH")
    return identity


def rock_regression(page, base, root, output):
    identity = open_site(page, base, root, D12, 3600, *SLOPE_SITE, -10, 0)
    page.wait_for_function(
        "() => auditGame.details.ready && auditGame.details.collision.length > 0", timeout=90000
    )
    candidates = page.evaluate("""() => {
        const g=auditGame;
        const toFixed=(p)=>{
            const {originEcef,east,up,north}=g.terrain.renderFrame;
            return originEcef.map((v,i)=>v+p.x*east[i]+p.y*up[i]+p.z*north[i]);
        };
        const toSite=([x,y,z])=>({latitude: Math.atan2(z,Math.hypot(x,y))*180/Math.PI,
                                longitude: Math.atan2(y,x)*180/Math.PI});
        window.sampleRock=(id,site)=>{
            const {details,terrain}=g;
            const ground=terrain.support(site.latitude,site.longitude);
            const support=details.support(site,ground);
            const local=details.placements.get(id).matrix.getTranslation();
            const anchor=g.feet.constructor.TransformCoordinates(local,
                details.root.computeWorldMatrix(true));
            return {aboveTerrainM:support-ground, fixedM:toFixed(anchor),
                    lod:details.placements.get(id).shape?.lease.lod.triangle_count};
        };
        const rocks=[];
        for(const [id,p] of g.details.placements){
            if(!p?.rock||!p.contacts)continue;
            const site=toSite(toFixed(p.matrix.getTranslation()));
            const sample=sampleRock(id,site);
            if(sample.aboveTerrainM>.35)rocks.push({id,site,sample,
                                               distance:Math.hypot(p.rock.center[0],p.rock.center[2])});
        }
        return rocks.sort((a,b)=>a.distance-b.distance);
    }""")
    targets = [next(row for row in candidates if row["id"].endswith(f"/{asset}"))
               for asset in ("stone-ledge", "boulder-iron")]
    records = []
    for target in targets:
        page.evaluate("site => auditGame.motion.reset(site,.5)", target["site"])
        page.wait_for_function(
            "() => auditGame.motion.isGrounded && auditGame.details.ready", timeout=90000
        )
        page.keyboard.press("Space")
        wait_game(page, "game.movement === 'Jump' && game.feetM > .12", timeout=45000)
        page.wait_for_function(
            "() => auditGame.motion.isGrounded && auditGame.details.ready", timeout=90000
        )
        result = page.evaluate("""({id,site})=>{
            const g=auditGame, support=sampleRock(id,site);
            const foot=g.feet.y-g.terrain.project(site.latitude,site.longitude)[1];
            return {support,feetAboveTerrainM:foot,grounded:g.motion.isGrounded};
        }""", target)
        assert result["grounded"] and result["support"]["aboveTerrainM"] > .35, result
        assert abs(result["feetAboveTerrainM"] - result["support"]["aboveTerrainM"]) < .01, result
        page.locator("#world").screenshot(path=output / (target["id"].split("/")[-1] + ".jpg"))
        records.append({"id": target["id"], "site": target["site"], **result})

    target = targets[-1]
    rebase = page.evaluate("""({id,site})=>{
        const g=auditGame, before=sampleRock(id,site), revision=g.terrain.projectionVersion;
        const origin=g.terrain.renderOrigin;
        const [x,y,z]=g.details.placements.get(id).rock.center;
        // Use a new origin over a kilometre away. Room is left for the current
        // camera to stay within the Game's 1500 m automatic rebase limit.
        g.terrain.setOrigin(site.latitude,site.longitude+.018);
        const {originEcef,east,up,north}=g.terrain.renderFrame;
        const [px,py,pz]=originEcef.map((v,i)=>v+x*east[i]+y*up[i]+z*north[i]);
        const fake={latitude:Math.atan2(pz,Math.hypot(px,py))*180/Math.PI,
                    longitude:Math.atan2(py,px)*180/Math.PI};
        const ground=g.terrain.support(fake.latitude,fake.longitude);
        const ghost=g.details.support(fake,ground)-ground;
        return {before,during:sampleRock(id,site),ghostM:ghost,revision,
                originShiftM:Math.hypot(...originEcef.map((v,i)=>v-origin[i])),
                newRevision:g.terrain.projectionVersion,ready:g.details.ready};
    }""", target)
    assert rebase["newRevision"] > rebase["revision"] and not rebase["ready"], rebase
    assert rebase["ghostM"] == 0, rebase
    assert abs(rebase["during"]["aboveTerrainM"] - rebase["before"]["aboveTerrainM"]) < .015, rebase
    assert math.dist(rebase["during"]["fixedM"], rebase["before"]["fixedM"]) < .01, rebase
    page.wait_for_function("() => auditGame.details.ready", timeout=90000)
    settled = page.evaluate("({id,site})=>sampleRock(id,site)", target)
    assert math.dist(settled["fixedM"], rebase["before"]["fixedM"]) < .01, settled

    page.evaluate("""() => {
        const select=document.querySelector('#graphics-quality');
        select.value='1';select.dispatchEvent(new Event('change'));
    }""")
    page.wait_for_function("({id,lod})=>auditGame.details.ready && auditGame.quality===1 && "
                           "auditGame.details.placements.get(id)?.shape?.lease.lod.triangle_count "
                           "!==lod", arg={"id": target["id"], "lod": settled["lod"]},
                           timeout=90000)
    high = page.evaluate("({id,site})=>sampleRock(id,site)", target)
    assert math.dist(high["fixedM"], settled["fixedM"]) < .01, high
    assert high["aboveTerrainM"] > .35, high
    assert abs(high["aboveTerrainM"] - settled["aboveTerrainM"]) < .015, high
    return {"identity": identity, "landings": records,
            "rebase": {**rebase, "settled": settled}, "highLod": high}


def shore_regression(page, base, root, output, label, site):
    run, lat, lon, pitch, yaw = site
    identity = open_site(page, base, root, run, 234000, lat, lon, pitch, yaw)
    page.wait_for_function("() => auditGame.terrain.waterDiagnostics.enabled && "
                           "!!auditGame.terrain.waterDiagnostics.spectrum", timeout=90000)
    if label == "T04-steep-windy":
        page.wait_for_function(
            """() => {
                const s=auditGame.terrain.waterDiagnostics.spectrum;
                return s?.quality==='PARAMETERIZED_DISPLAY' && s.rmsHeightM>0;
            }""",
            timeout=90000,
        )
    data = page.evaluate("""() => {
        const g=auditGame,depth=g.terrain.waterDiagnostics.shoreDepthM;
        const radius=140, totals={faces:0,slopeEligible:0,blended:0,steepBlended:0};
        for(const mesh of g.scene.meshes){
            if(!mesh.name.startsWith('sea-')||!mesh.isEnabled())continue;
            const vertices=mesh.getVerticesData('position');
            const shore=mesh.getVerticesData('oceanDepthSpacing');
            const indices=mesh.getIndices(), m=mesh.computeWorldMatrix(true).m;
            for(let i=0;i<indices.length;i+=3){
                const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2];
                if(Math.min(shore[a],shore[b],shore[c])>=depth)continue;
                const average=(axis)=>(vertices[a+axis]+vertices[b+axis]+vertices[c+axis])/3;
                const [x,y,z]=[average(0),average(1),average(2)];
                if(Math.hypot(x*m[0]+y*m[4]+z*m[8]+m[12]-g.feet.x,
                              x*m[2]+y*m[6]+z*m[10]+m[14]-g.feet.z)>radius)continue;
                const gentle=Math.max(shore[a+2],shore[b+2],shore[c+2])>0;
                const blend=mesh.name.startsWith('sea-shore-');
                totals.faces++;
                totals.slopeEligible+=Number(gentle);
                totals.blended+=Number(blend);
                totals.steepBlended+=Number(blend&&!gentle);
            }
        }
        return {radiusM:radius,...totals, water:g.terrain.waterDiagnostics};
    }""")
    assert data["faces"] > 0 and data["steepBlended"] == 0, data
    if label.startswith("T04-steep"):
        assert data["slopeEligible"] == data["blended"] == 0, data
    else:
        assert data["blended"] > 0, data
    if label == "T04-steep-windy":
        spectrum = data["water"]["spectrum"]
        assert spectrum["fetchM"] > 0 and spectrum["windStressPa"] > 0, data
    page.locator("#world").screenshot(path=output / f"{label}.jpg")
    return {"identity": identity, **data}


def capture(root, output):
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        results = {}
        cases = [("D12", rock_regression, ()),
                 *((label, shore_regression, (label, site)) for label, site in SHORES.items())]
        for label, check, args in cases:
            print(f"Capturing {label}", flush=True)
            page = browser.new_page(viewport={"width": 720, "height": 450})
            page.route("**/assets/game-*.js", diagnostic_hook)
            errors = []
            page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
            results[label] = check(page, base, root, output, *args)
            webgl = page.evaluate("() => ({renderer:auditGame.engine.getGlInfo().renderer,"
                                  "error:auditGame.engine._gl.getError()})")
            assert not errors and webgl["error"] == 0, (label, webgl, errors)
            results[label]["webgl"] = webgl
            page.close()
        browser.close()
    (output / "ground-regression.json").write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root.resolve(), args.output)
