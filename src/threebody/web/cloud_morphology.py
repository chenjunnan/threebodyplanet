"""Versioned, strictly gated cloud morphology decisions."""

from __future__ import annotations

import json
import math
from functools import lru_cache
from importlib.resources import files

from threebody.common.json import sha256_json
from threebody.web.atmosphere_column import morphology_state, registry


@lru_cache(maxsize=1)
def shape_config():
    resource = files("threebody.resources")
    shapes = json.loads(resource.joinpath("p2310_cloud_shapes.json").read_text())
    gates = json.loads(resource.joinpath("p2310_morphology_gates.json").read_text())["gates"]
    presets = shapes["presets"]
    if [p["id"] for p in presets] != [f"M{i:02d}" for i in range(1, 49)]:
        raise ValueError("invalid morphology identities")
    if any(not all(g in gates for g in p["requires"])
           or not math.isfinite(p["base_weight"]) or p["base_weight"] <= 0 for p in presets):
        raise ValueError("invalid morphology gate or weight")
    return shapes


def resolve_morphology(presets, species, evidence, identity):
    """Select from supported shapes using stable canonical sampling."""
    statuses = []
    eligible = []
    for p in sorted(presets, key=lambda row: row["id"]):
        if species:
            status = morphology_state(p, species, evidence)
        else:
            failed = any(evidence.get(key) == "FAIL" for key in p["requires"])
            status = "FAIL" if failed else "UNAVAILABLE"
        statuses.append({
            "id": p["id"], "status": status,
            "gates": {key: evidence.get(key, "UNAVAILABLE") for key in p["requires"]},
        })
        if status == "PASS":
            eligible.append((p["id"], p["base_weight"]))
    if not eligible:
        return None, statuses
    sample = int(sha256_json(identity)[:13], 16) / 16**13 * sum(w for _, w in eligible)
    for name, weight in eligible:
        if sample < weight:
            return name, statuses
        sample -= weight
    return eligible[-1][0], statuses


def archived_morphology(atmosphere, seed):
    """Make missing production inputs explicit for the existing single water column."""
    cell = atmosphere["cells"][atmosphere["cell_id"]]
    column = atmosphere["column"]
    species = next((s for s in registry()["species"]
                    if s["id"] == cell.get("species_candidate")), None)
    layers = column["layers"]
    valid = column["quality"] == "PARAMETERIZED" and len(layers) >= 2
    supported_mass = species and cell.get("mass_kg_m2", 0.) > 0
    true_vacuum = column["quality"] == "VACUUM"
    evidence = {
        "source_inventory": "PASS" if supported_mass else "UNAVAILABLE",
        "positive_supported_particle_mass": "PASS" if supported_mass else (
            "FAIL" if cell["quality"] in {"VACUUM", "CLEAR_CONFIRMED"} else "UNAVAILABLE"
        ),
        "valid_atmospheric_column": "PASS" if valid else "UNAVAILABLE",
        "nonvacuum_continuum": "FAIL" if true_vacuum else ("PASS" if valid else "UNAVAILABLE"),
        # Optical depth in the v1 weather response is a grey display approximation.
        "valid_particle_optics": "UNAVAILABLE",
    }
    if supported_mass and valid:
        stability = [
            layer["N2_s_inv2"] for layer in layers
            if cell["bottom_agl_m"] <= layer["z_m"] <= cell["top_agl_m"]
            and layer["N2_s_inv2"] is not None
        ]
        if len(stability) >= 2:
            evidence["stable_saturated_layer"] = "PASS" if min(stability) > 0 else "FAIL"
    identity = {"world": atmosphere["world_id"], "revision": atmosphere["revision_id"],
                "cell": atmosphere["cell_id"], "event": "ARCHIVED_COLUMN",
                "epoch": math.floor(atmosphere["t_s"]/3600), "seed": seed}
    config = shape_config()
    selection, candidates = resolve_morphology(config["presets"], species, evidence, identity)
    return {
        "schema": "p2310_cloud_morphology_decision_v1",
        "source": {"environment_sha256": atmosphere["environment_sha256"],
                   "terrain_sha256": atmosphere["terrain_sha256"],
                   "cloud_field_sha256": atmosphere["cloud_field_sha256"],
                   "t_s": atmosphere["t_s"]},
        "shape_config_sha256": sha256_json(config), "identity": identity,
        "selected_morphology": selection, "candidates": candidates,
    }
