"""Append and resume finite-inventory v2 runs with explicit resolved forcing."""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from pathlib import Path

import numpy as np

from threebody.common.json import sha256_json, write_json_atomic
from threebody.physics.environment.integrated_environment_v2 import (
    EnvironmentV2,
    Forcing,
    Inventory,
    _valid_hash,
)
from threebody.physics.environment.integrated_v2_checkpoint import (
    _descriptors,
    _fields,
    _model_token,
    load_checkpoint,
    save_checkpoint,
)
from threebody.physics.longrun.archive import SingleWriterLock

SCHEMA = "integrated_environment_v2_prescribed_archive_v1"


def advance_archive(
    root: Path, engine: EnvironmentV2, initial: Inventory,
    intervals: Sequence[tuple[float, Forcing]], *, max_step_s: float,
    forcing_source_sha256: str, limit: int | None = None,
):
    """Commit complete forcing intervals. A resumed call must supply the original plan."""
    if (not intervals or not math.isfinite(max_step_s) or max_step_s <= 0
            or not _valid_hash(forcing_source_sha256) or (limit is not None and limit < 0)):
        raise ValueError("invalid v2 archive inputs")
    schedule = []
    for seconds, forcing in intervals:
        if not math.isfinite(seconds) or seconds <= 0:
            raise ValueError("invalid v2 archive interval")
        engine._validate_forcing(initial, forcing)
        fields = {name: np.ascontiguousarray(value, dtype="<f8")
                  for name, value in vars(forcing).items()}
        schedule.append({"duration_s": seconds, "fields": _descriptors(fields)})
    inputs = {"source_sha256": forcing_source_sha256, "model_sha256": _model_token(engine),
              "initial_time_s": initial.time_s, "initial": _descriptors(_fields(engine, initial)),
              "schedule": schedule, "max_step_s": max_step_s}
    driver = sha256_json(inputs)
    root.mkdir(parents=True, exist_ok=True)
    index = root / "manifest.json"
    with SingleWriterLock(root, driver[:16]):
        if index.is_file():
            published = json.loads(index.read_text())
            expected_hash = published.pop("result_sha256")
            if (published["schema_version"] != SCHEMA or published["driver_sha256"] != driver
                    or sha256_json(published.get("inputs")) != driver
                    or published.get("quality") != "PRESCRIBED_FORCING_REFERENCE"
                    or sha256_json(published) != expected_hash):
                raise ValueError("v2 archive identity mismatch")
            manifest = published
        else:
            manifest = {"schema_version": SCHEMA, "quality": "PRESCRIBED_FORCING_REFERENCE",
                        "driver_sha256": driver, "inputs": inputs, "records": []}
        records = manifest["records"]
        state = initial
        expected_time = initial.time_s
        if len(records) > len(schedule):
            raise ValueError("v2 archive has excess committed intervals")
        for number, (record, slot) in enumerate(zip(records, schedule, strict=False)):
            name = f"state-{number:06d}.npz"
            expected_time += slot["duration_s"]
            if record["path"] != name or record["time_s"] != expected_time:
                raise ValueError("v2 archive interval identity mismatch")
            state = load_checkpoint(root / name, engine, driver,
                                    expected_sha256=record["checkpoint_sha256"])
            if state.time_s != expected_time:
                raise ValueError("v2 restart time differs from the committed interval")
        end = len(intervals) if limit is None else min(len(intervals), len(records) + limit)
        for number in range(len(records), end):
            seconds, forcing = intervals[number]
            state, diagnostics = engine.advance(state, forcing, seconds, max_step_s=max_step_s)
            name = f"state-{number:06d}.npz"
            digest = save_checkpoint(root / name, engine, state, driver)
            records.append({"path": name, "checkpoint_sha256": digest, "time_s": state.time_s,
                            "diagnostics": diagnostics})
            write_json_atomic(index, {**manifest, "result_sha256": sha256_json(manifest)})
        return state, {**manifest, "result_sha256": sha256_json(manifest)}
