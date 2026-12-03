"""Quarantine named world artifacts with a resumable, idempotent transaction."""
from __future__ import annotations

import json
import os
import shutil
import stat
from datetime import UTC, datetime
from pathlib import Path

from threebody.common.json import sha256_json, write_json_atomic
from threebody.errors import ConfigError, SerializationError
from threebody.physics.longrun.archive import SingleWriterLock
from threebody.physics.longrun.models import WriterLockRecord
from threebody.web.world_catalog import clear_catalog_caches, readiness
from threebody.web.world_visibility import (
    NAMESPACES,
    TRASH,
    check_run_id,
    safe_path,
    trash_record,
)

ACTIVE = {"QUEUED", "RUNNING", "PAUSE_REQUESTED", "CANCEL_REQUESTED"}


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _allowed(run_id: str) -> tuple[tuple[str, ...], ...]:
    return ((run_id,), *((namespace, run_id + ".json" if namespace in {
        "world_definitions", "analysis_status",
    } else run_id) for namespace in NAMESPACES))


def _tree(root: Path, path: Path) -> tuple[int, list]:
    if not path.exists():
        return 0, []
    if not path.is_file() and not path.is_dir():
        raise ConfigError("archive contains a special file")
    pending = [path]
    total = 0
    files = []
    while pending:
        item = pending.pop()
        info = item.lstat()
        mode = info.st_mode
        if stat.S_ISREG(mode):
            total += info.st_size
        elif stat.S_ISDIR(mode):
            pending.extend(sorted(item.iterdir(), reverse=True))
        else:
            raise ConfigError(f"unsupported archive entry: {item.relative_to(root)}")
        files.append((str(item.relative_to(root)), info.st_ino, info.st_size,
                      info.st_mtime_ns, info.st_ctime_ns))
    return total, files


def _sources(root: Path, run_id: str) -> tuple[list[dict], list, list[str]]:
    components = []
    stamps = []
    errors = []
    for parts in _allowed(run_id):
        try:
            path = safe_path(root, parts)
            size, tree = _tree(root, path)
            if tree:
                components.append({"path": "/".join(parts), "size_bytes": size})
                stamps.extend(tree)
        except (ConfigError, OSError) as exc:
            errors.append(str(exc))
    return components, stamps, errors


def _read_object(path: Path) -> dict:
    if path.is_symlink():
        raise ConfigError("cannot inspect a symbolic-link definition")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ConfigError("archive metadata must be a JSON object")
    return value


def _dependent_runs(root: Path, run_id: str) -> tuple[list[str], list[str]]:
    definition_dir = safe_path(root, ("world_definitions",))
    candidates = [(p.stem, p) for p in definition_dir.glob("*.json")]
    for record in list_trash(root, complete_pending=False):
        if record["state"] != "PURGED" and record["scope"] == "archives":
            p = safe_path(root, (TRASH, record["run_id"], "payload",
                                 "world_definitions", record["run_id"] + ".json"))
            if p.is_file():
                candidates.append((record["run_id"], p))
    dependents, unknown = [], []
    for name, path in candidates:
        if name == run_id:
            continue
        try:
            raw = _read_object(path)
            parent = raw.get("parent_revision_id")
            parent_run = f"{raw.get('world_id')}-r-{parent}" if parent else None
            if run_id in {raw.get("orbit_source_run_id"), parent_run}:
                dependents.append(name)
        except (ConfigError, ValueError, OSError, TypeError):
            unknown.append(name)
    return sorted(set(dependents)), sorted(set(unknown))


def _entry(root: Path, run_id: str) -> Path:
    return safe_path(root, (TRASH, run_id, "entry.json"))


def _record_paths(root: Path, record: dict):
    run_id = record["run_id"]
    allowed = set(_allowed(run_id))
    for component in record["components"]:
        parts = tuple(component["path"].split("/"))
        if parts not in allowed:
            raise ConfigError("transaction contains an unrelated archive path")
        yield safe_path(root, parts), safe_path(root, (TRASH, run_id, "payload", *parts))


def _sync_directory(path: Path) -> None:
    if os.name != "nt":
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _writer_guard(root: Path, run_id: str, *, restoring: bool):
    parts = (TRASH, run_id, "payload", run_id) if restoring else (run_id,)
    archive = safe_path(root, parts)
    if not safe_path(root, (*parts, "long_run_manifest.json")).is_file():
        return None
    safe_path(root, (*parts, "locks", "writer.lock"))
    return SingleWriterLock(archive, run_id).acquire()


def _finish_guard(root: Path, record: dict, *, restoring: bool) -> None:
    if not record.get("writer_guard"):
        return
    run_id = record["run_id"]
    physical = (run_id,) if restoring else (TRASH, run_id, "payload", run_id)
    lock = safe_path(root, (*physical, "locks", "writer.lock"))
    if not lock.exists():
        return
    expected = WriterLockRecord.model_validate_json(
        json.dumps(record["writer_guard"]), strict=True,
    )
    actual = WriterLockRecord.model_validate_json(lock.read_text(encoding="utf-8"), strict=True)
    if actual != expected:
        raise ConfigError("another writer holds the archived M5A lock")
    lock.unlink()
    _sync_directory(lock.parent)


def _transfer(root: Path, record: dict, *, restoring: bool) -> None:
    pairs = [(target, source) if restoring else (source, target)
             for source, target in _record_paths(root, record)]
    for source, target in pairs:
        if source.exists() == target.exists():
            raise ConfigError(f"transaction archive conflict: {target.relative_to(root)}")
    for source, target in pairs:
        if not source.exists():
            continue
        _tree(root, source)
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, target)
        _sync_directory(source.parent)
        _sync_directory(target.parent)
    _finish_guard(root, record, restoring=restoring)
    clear_catalog_caches()
    if restoring:
        path = _entry(root, record["run_id"])
        path.unlink()
        _sync_directory(path.parent)
    else:
        path = _entry(root, record["run_id"])
        write_json_atomic(path, {**record, "state": "TRASHED"})
        _sync_directory(path.parent)


def _purge(root: Path, record: dict) -> None:
    payload = safe_path(root, (TRASH, record["run_id"], "payload"))
    if payload.exists():
        _tree(root, payload)
        shutil.rmtree(payload)
    path = _entry(root, record["run_id"])
    write_json_atomic(path, {**record, "state": "PURGED"})
    _sync_directory(path.parent)
    clear_catalog_caches()


def recover_transactions(root: Path) -> None:
    for record in list_trash(root, complete_pending=False):
        try:
            if record["state"] == "MOVING":
                _transfer(root, record, restoring=False)
            elif record["state"] == "RESTORING":
                _transfer(root, record, restoring=True)
            elif record["state"] == "PURGING":
                _purge(root, record)
        except (ConfigError, SerializationError, OSError, ValueError, TypeError, KeyError):
            # Keep both sides and the journal visible. A path conflict needs direct review.
            continue


def list_trash(root: Path, *, complete_pending=True) -> list[dict]:
    if complete_pending:
        recover_transactions(root)
    folder = safe_path(root, (TRASH,))
    records = []
    for directory in sorted(folder.glob("*")):
        if directory.is_symlink() or not directory.is_dir():
            continue
        try:
            record = trash_record(root, directory.name)
        except (ConfigError, OSError, ValueError):
            continue
        if record:
            records.append(record)
    return records


def _active(root: Path, run_id: str, row: dict) -> bool:
    job = row.get("job") or {}
    try:
        writer = safe_path(root, (run_id, "locks", "writer.lock"))
        derived = safe_path(root, ("integrated_environments", run_id,
                                   "integrated_environment_manifest.json"))
    except ConfigError:
        return True
    if writer.exists():
        return True
    if job.get("phase") in ACTIVE or job.get("analysis_status") in ACTIVE:
        return True
    if derived.is_file() and not derived.is_symlink():
        try:
            return _read_object(derived).get("status") == "RUNNING"
        except (ConfigError, ValueError, OSError):
            pass
    return False


def _save_identity(run_id: str, row: dict) -> dict:
    source, result = row.get("initial_state_sha256"), row.get("environment_result_sha256")
    return {"run_id": run_id, "initial_state_sha256": source,
            "environment_result_sha256": result}


def preview(root: Path, run_id: str, jobs) -> dict:
    check_run_id(run_id)
    existing = trash_record(root, run_id)
    if existing:
        return {**existing, "allow_archive_delete": False, "allow_hide": False}
    row = readiness(root, run_id, jobs)
    components, stamps, unsafe = _sources(root, run_id)
    dependents, unknown = _dependent_runs(root, run_id)
    active = _active(root, run_id, row)
    general = ["科学任务或归档写入仍在进行"] if active else []
    if not components:
        general.append("找不到该世界的归档或冻结定义")
    for parts in (
        (run_id, "long_run_manifest.json"),
        ("integrated_environments", run_id, "integrated_environment_manifest.json"),
        ("environments", run_id, "long_environment_manifest.json"),
        ("outcomes", run_id, "long_outcome_manifest.json"),
        ("thermal_checkpoints", run_id, "checkpoint_manifest.json"),
    ):
        try:
            path = safe_path(root, parts)
            if not path.is_file():
                continue
            identity = _read_object(path).get("run_id")
            expected = {run_id, None}
            if parts[0] == "integrated_environments":
                expected.add(row.get("orbit_run_id"))
            if identity not in expected:
                unsafe.append(f"归档标识属于其他运行：{'/'.join(parts)}")
        except (ConfigError, ValueError, OSError, TypeError):
            # The transaction preserves malformed metadata for inspection in trash.
            continue
    blockers = general + unsafe
    if dependents:
        blockers.append("仍有世界依赖此归档")
    if unknown:
        blockers.append("其他冻结定义无法读取，归档依赖尚未验证")
    result = {
        "run_id": run_id, "name": row["name"], "world_id": row["world_id"],
        "revision_id": row["revision_id"], "state": row["state"],
        "is_computing": active, "job": row.get("job"), "components": components,
        "size_bytes": sum(p["size_bytes"] for p in components),
        "dependents": dependents, "unverified_dependencies": unknown,
        "blockers": blockers, "allow_hide": not general,
        "allow_archive_delete": not blockers, "save_identity": _save_identity(run_id, row),
    }
    return {**result, "preview_token": sha256_json([result, stamps])}


def move(root: Path, run_id: str, jobs, raw: dict) -> dict:
    check_run_id(run_id)
    if set(raw) != {"scope", "preview_token", "confirmation"}:
        raise ValueError("scope, preview_token and exact run ID confirmation are required")
    scope = raw["scope"]
    if scope not in ("hide", "archives") or raw["confirmation"] != run_id:
        raise ValueError("confirm the exact run ID and deletion scope")
    existing = trash_record(root, run_id)
    if existing:
        if existing.get("scope") != scope:
            raise ConfigError("existing trash entry has a different deletion scope")
        return existing
    fresh = preview(root, run_id, jobs)
    if fresh["preview_token"] != raw["preview_token"]:
        raise ConfigError("归档或任务已变化，请重新预检")
    if not fresh["allow_archive_delete" if scope == "archives" else "allow_hide"]:
        raise ConfigError("；".join(fresh["blockers"]) or "当前世界不能删除")
    record = {**fresh, "schema": "world-trash-v1", "scope": scope,
              "state": "MOVING" if scope == "archives" else "TRASHED", "deleted_at": _now()}
    entry = _entry(root, run_id)
    guard = _writer_guard(root, run_id, restoring=False) if scope == "archives" else None
    if guard:
        record["writer_guard"] = guard.record.model_dump(mode="json")
    try:
        write_json_atomic(entry, record)
    except Exception:
        if guard:
            guard.release()
        raise
    _sync_directory(entry.parent)
    if scope == "archives":
        _transfer(root, record, restoring=False)
    return trash_record(root, run_id)


def restore(root: Path, run_id: str) -> dict:
    record = trash_record(root, run_id)
    if not record:
        return {"run_id": run_id, "state": "RESTORED"}
    if record["state"] != "TRASHED":
        raise ConfigError("trash transaction cannot currently be restored")
    if record["scope"] == "hide":
        path = _entry(root, run_id)
        path.unlink()
        _sync_directory(path.parent)
        return {"run_id": run_id, "state": "RESTORED"}
    for source, saved in _record_paths(root, record):
        if source.exists() or not saved.exists():
            raise ConfigError(f"cannot restore archive: {source.relative_to(root)}")
    guard = _writer_guard(root, run_id, restoring=True)
    record = {**record, "state": "RESTORING",
              "writer_guard": guard.record.model_dump(mode="json") if guard else None}
    path = _entry(root, run_id)
    try:
        write_json_atomic(path, record)
    except Exception:
        if guard:
            guard.release()
        raise
    _sync_directory(path.parent)
    _transfer(root, record, restoring=True)
    return {"run_id": run_id, "state": "RESTORED"}


def purge(root: Path, run_id: str, raw: dict) -> dict:
    if raw != {"confirmation": f"永久删除 {run_id}"}:
        raise ValueError("independent permanent deletion confirmation is required")
    record = trash_record(root, run_id)
    if record and record["state"] == "PURGED":
        return record
    if not record or record["scope"] != "archives" or record["state"] != "TRASHED":
        raise ConfigError("only archived, completed trash entries may be purged")
    dependents, unknown = _dependent_runs(root, run_id)
    if dependents or unknown:
        raise ConfigError("world archive dependencies must be resolved before purge")
    path = _entry(root, run_id)
    write_json_atomic(path, {**record, "state": "PURGING"})
    _sync_directory(path.parent)
    _purge(root, record)
    return trash_record(root, run_id)
