"""Portable restart snapshots for the finite-inventory v2 solver."""

from __future__ import annotations

import json
import math
import os
from hashlib import sha256
from tempfile import NamedTemporaryFile

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.integrated_environment_v2 import Inventory, _valid_hash

SCHEMA = "integrated_environment_v2_checkpoint_v1"
FIELDS = ("gas", "condensate", "deposited", "heat_j_m2")


def _model_token(engine):
    return sha256_json({
        "species": [vars(species) for species in engine.species],
        "interfaces_m": engine.interfaces_m.tolist(),
        "phase_laws": [{key: value for key, value in vars(law).items()
                        if key != "saturation_pressure_pa"} for law in engine.phase_laws],
        "reactions": [vars(reaction) for reaction in engine.reactions],
    })


def _fields(engine, state):
    shape = state.gas.shape
    if (len(shape) != 4 or min(shape[:2]) < 2
            or shape[2:] != (len(engine.thickness), len(engine.names))
            or state.condensate.shape != shape
            or state.deposited.shape != (*shape[:2], shape[-1])
            or state.heat_j_m2.shape != shape[:3]
            or not math.isfinite(state.time_s) or state.time_s < 0):
        raise ValueError("invalid v2 checkpoint shape or time")
    fields = {name: np.ascontiguousarray(getattr(state, name), dtype="<f8") for name in FIELDS}
    if (any(not np.all(np.isfinite(data)) for data in fields.values())
            or any(np.any(fields[name] < 0) for name in FIELDS[:-1])):
        raise ValueError("invalid v2 checkpoint inventory")
    return fields


def _descriptors(fields):
    return {name: {"dtype": "<f8", "shape": list(value.shape),
                   "sha256": sha256(memoryview(value).cast("B")).hexdigest()}
            for name, value in fields.items()}


def save_checkpoint(path, engine, state, driver_sha256):
    """Atomically write an exact restart state and its numerical input identity."""
    if not _valid_hash(driver_sha256):
        raise ValueError("expected v2 forcing and schedule SHA-256")
    fields = _fields(engine, state)
    header = {"schema_version": SCHEMA, "time_s": state.time_s, "driver_sha256": driver_sha256,
              "model_sha256": _model_token(engine), "fields": _descriptors(fields)}
    encoded = np.frombuffer(json.dumps(header, allow_nan=False).encode("utf-8"), dtype=np.uint8)
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temp = file.name
        try:
            np.savez(file, header=encoded, **fields)
            file.flush()
            os.fsync(file.fileno())
            os.replace(temp, path)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)
    return sha256_json(header)


def load_checkpoint(path, engine, driver_sha256, *, expected_sha256):
    """Restore arrays only after validating their shape, hashes and driver identity."""
    with np.load(path, allow_pickle=False) as archive:
        if set(archive.files) != {"header", *FIELDS}:
            raise ValueError("unrecognized v2 checkpoint fields")
        header = json.loads(archive["header"].tobytes())
        if (header["schema_version"] != SCHEMA or header["model_sha256"] != _model_token(engine)
                or header["driver_sha256"] != driver_sha256
                or sha256_json(header) != expected_sha256):
            raise ValueError("v2 checkpoint identity mismatch")
        fields = {name: archive[name] for name in FIELDS}
    if any(value.dtype.str != "<f8" for value in fields.values()):
        raise ValueError("v2 checkpoint requires little-endian float64 arrays")
    state = Inventory(**fields, time_s=header["time_s"])
    if _descriptors(_fields(engine, state)) != header["fields"]:
        raise ValueError("v2 checkpoint field hash mismatch")
    return state
