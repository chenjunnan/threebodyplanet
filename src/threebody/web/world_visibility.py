"""Names and tombstones shared by console maintenance and the world catalogue."""
from __future__ import annotations

import json
import re
from pathlib import Path

from threebody.errors import ConfigError

RUN_ID = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
TRASH = "world_trash"
NAMESPACES = (
    "world_definitions", "integrated_environments", "environments", "outcomes",
    "thermal_checkpoints", "analysis_status", "stale_derived",
)
RESERVED = {*NAMESPACES, TRASH, "worldsets"}


def check_run_id(run_id: str) -> None:
    if (
        not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id)
        or run_id.startswith(".") or run_id in RESERVED
    ):
        raise ValueError("invalid or reserved run ID")


def safe_path(root: Path, parts: tuple[str, ...]) -> Path:
    path = root
    for part in parts:
        if not part or part in {".", ".."} or Path(part).name != part:
            raise ConfigError("invalid archive path component")
        path = path / part
        if path.is_symlink():
            raise ConfigError(f"symbolic link is forbidden: {path.relative_to(root)}")
    return path


def trash_record(root: Path, run_id: str) -> dict | None:
    check_run_id(run_id)
    path = safe_path(root, (TRASH, run_id, "entry.json"))
    if not path.is_file():
        return None
    record = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(record, dict) or record.get("schema") != "world-trash-v1"
        or record.get("run_id") != run_id
        or record.get("state") not in {"MOVING", "TRASHED", "RESTORING", "PURGING", "PURGED"}
    ):
        raise ConfigError("invalid world trash transaction")
    return record


def require_available(root: Path, run_id: str) -> None:
    if trash_record(root, run_id):
        raise ConfigError("该运行已移出游戏目录或正在维护")
