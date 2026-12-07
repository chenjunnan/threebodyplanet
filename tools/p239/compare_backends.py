"""Summarize steady-state frames from comparable P239 browser reports."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def percentile(values, fraction):
    if not values:
        return None
    values = sorted(values)
    return round(values[int((len(values) - 1) * fraction)], 2)


def summarize(report):
    trace = report["trace"]
    start = report["measurement"]["startMs"]
    frames = [frame for frame in trace["frames"] if frame["atMs"] - frame["intervalMs"] >= start]
    render = [(frame["atMs"] - frame["intervalMs"], frame["intervalMs"]) for frame in frames]
    values = [interval for _, interval in render]
    submit = [frame["renderSubmitMs"] for frame in frames]
    thresholds = (50, 100, 250, 500)
    gpu = [sample["durationMs"] for sample in trace["gpu"] if sample["atMs"] >= start]
    return {
        "requested_backend": report["graphics"]["backendRequested"],
        "actual_backend": report["graphics"]["backendActive"],
        "fallback_reason": report["graphics"]["fallbackReason"],
        "renderer": report["graphics"]["renderer"],
        "frames": len(frames),
        "p50_p95_p99_ms": [percentile(values, q) for q in (.5, .95, .99)],
        "gpu_result_observed_p50_p95_p99_ms": [percentile(gpu, q) for q in (.5, .95, .99)],
        "cpu_update_p95_ms": percentile([frame["updateMs"] for frame in frames], .95),
        "cpu_render_submission_p95_ms": percentile(submit, .95),
        "longer_than_ms": {str(ms): sum(value > ms for value in values) for ms in thresholds},
        "disabled_effects": report["disabledEffects"],
        "clouds": report["clouds"],
        "internal_size": report["internalSize"],
    }


def comparable_key(report):
    position = report["observation"]
    camera = position["camera"]
    coordinates = ("t_s", "latitude_deg", "longitude_deg", "altitude_m")
    world = {key: value for key, value in report["world"].items() if key != "orbitSha256"}
    return (
        world, report["quality"], report["internalSize"], report["viewport"],
        report["graphics"]["renderer"], report["graphics"]["defaultFramebufferAntialias"],
        report["optics"]["output"], camera["fovDeg"],
        *[round(position[key], 6) for key in coordinates],
        tuple(round(value, 5) for value in camera["position"]),
        tuple(round(value, 5) for value in camera["rotation"]),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", nargs="+", type=Path)
    parser.add_argument(
        "--allow-different-renderer", action="store_true",
        help="permit different backend renderer labels after checking device identity",
    )
    args = parser.parse_args()
    reports = [json.loads(path.read_text()) for path in args.reports]
    orbit_sources = {report["world"].get("orbitSha256") for report in reports} - {None}
    if len(orbit_sources) > 1:
        parser.error("reports contain different orbit sources")
    keys = [comparable_key(report) for report in reports]
    if args.allow_different_renderer:
        keys = [key[:4] + key[5:] for key in keys]
    if any(key != keys[0] for key in keys[1:]):
        parser.error("reports differ in source, renderer, resolution, view, HDR or antialiasing")
    print(json.dumps({str(path): summarize(report)
                      for path, report in zip(args.reports, reports, strict=True)}, indent=2))


if __name__ == "__main__":
    main()
