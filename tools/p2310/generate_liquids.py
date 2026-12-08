"""Regenerate the supplemental pure ammonia and CO2 saturation subset."""

import argparse
import hashlib
import json
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

from p238.generate_liquid_properties import FIELDS, build, cp  # noqa: E402

SOURCE_HASH = "a5e14e9fe5ab4028d7424cee1fa7439544d1f710409e284efddef1c8000f19fd"
FLUIDS = {"NH3": ("Ammonia", range(200, 321)), "CO2": ("CarbonDioxide", range(220, 291))}


def generate(wheel):
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != SOURCE_HASH:
        raise ValueError("supplemental table requires the pinned CoolProp wheel")
    table = build(wheel, FLUIDS, "p2310.pure_liquid_saturation.v1")
    for species, row in table["fluids"].items():
        fluid, temperatures = FLUIDS[species]
        errors = dict.fromkeys(FIELDS.values(), 0.)
        for a, b, t in zip(row["rows"][:-1], row["rows"][1:], temperatures[:-1], strict=True):
            for output, field in FIELDS.items():
                exact = cp.PropsSI(output, "T", t + .5, "Q", 0, fluid)
                linear = .5*(a[field]+b[field])
                errors[field] = max(errors[field], abs(linear/exact-1.))
        row["midpoint_max_relative_interpolation_error"] = errors
    return table


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(generate(args.wheel), indent=2, allow_nan=False) + "\n")
