"""Intake an existing initial state or verified orbit as evidence for a new world."""
from __future__ import annotations

from pathlib import Path

from threebody.common.json import sha256_json
from threebody.errors import ConfigError
from threebody.physics.longrun.archive import load_run_settings, verify_run_archive
from threebody.web.world_catalog import world_paths
from threebody.web.world_visibility import safe_path
from threebody.world.models import WorldInitialState


def import_source(root: Path, run_id: str) -> dict:
    source, _ = world_paths(root, run_id)
    initial_path = safe_path(root, (source.name, "initial_state.json"))
    initial = WorldInitialState.model_validate_json(
        initial_path.read_text(encoding="utf-8"), strict=True
    )
    settings, orbit = None, None
    if safe_path(root, (source.name, "long_run_manifest.json")).is_file():
        manifest = verify_run_archive(source)
        if manifest.initial_state_sha256 != sha256_json(initial):
            raise ConfigError("archived initial-state hash mismatch")
        if manifest.task.status == "COMPLETED":
            settings = load_run_settings(source).model_dump(mode="json")
            orbit = source.name
    return {
        "run_id": run_id, "initial_state": initial.model_dump(mode="json"),
        "simulation": settings, "orbit_source_run_id": orbit,
    }
