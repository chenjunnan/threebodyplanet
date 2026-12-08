"""Build the offline liquid thermodynamics table from CoolProp 7.2.0 (MIT)."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import CoolProp.CoolProp as cp

FLUIDS = {
    "H2O": ("Water", range(274, 333, 2)),
    "CH4": ("Methane", range(91, 127)),
    "C2H6": ("Ethane", range(91, 157, 2)),
}
FIELDS = {
    "Dmass": "density_kg_m3",
    "V": "viscosity_pa_s",
    "surface_tension": "surface_tension_n_m",
    "Cpmass": "heat_capacity_j_kg_k",
    "P": "saturation_pressure_pa",
}


def build(wheel, fluid_specs=FLUIDS, schema="p238.pure_liquid_saturation.v1"):
    version = cp.get_global_param_string("version")
    if version != "7.2.0":
        raise ValueError(f"expected CoolProp 7.2.0, found {version}")
    fluids = {}
    for name, (fluid, temperatures) in fluid_specs.items():
        metadata = json.loads(cp.get_fluid_param_string(fluid, "JSON"))[0]
        rows = []
        for t in temperatures:
            row = {
                field: cp.PropsSI(key, "T", t, "Q", 0, fluid)
                for key, field in FIELDS.items()
            }
            row["temperature_k"] = t
            row["latent_heat_j_kg"] = (
                cp.PropsSI("Hmass", "T", t, "Q", 1, fluid)
                - cp.PropsSI("Hmass", "T", t, "Q", 0, fluid)
            )
            rows.append(row)
        fluids[name] = {
            "eos": metadata["EOS"][0]["BibTeX_EOS"],
            "viscosity": metadata["TRANSPORT"]["viscosity"]["BibTeX"],
            "surface_tension": metadata["ANCILLARIES"]["surface_tension"]["BibTeX"],
            "temperature_domain_k": [rows[0]["temperature_k"], rows[-1]["temperature_k"]],
            "phase": "saturated_pure_liquid",
            "rows": rows,
        }
    return {
        "schema": schema,
        "source": {
            "url": "https://github.com/CoolProp/CoolProp/tree/v7.2.0",
            "license": "MIT",
            "license_url": "https://github.com/CoolProp/CoolProp/blob/v7.2.0/LICENSE",
            "version": version,
            "git_revision": cp.get_global_param_string("gitrevision"),
            "input_distribution": wheel.name,
            "input_distribution_sha256": hashlib.sha256(wheel.read_bytes()).hexdigest(),
        },
        "fluids": fluids,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(build(args.wheel), indent=2, allow_nan=False) + "\n")
