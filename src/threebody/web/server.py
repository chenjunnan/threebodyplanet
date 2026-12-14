from __future__ import annotations

import json
import math
import mimetypes
import re
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from pydantic import ValidationError

from threebody.config.loader import resolve_mapping
from threebody.errors import ConfigError, SerializationError
from threebody.physics.longrun.models import LongRunSettings
from threebody.web import world_deletion
from threebody.web.comparison import compare_runs
from threebody.web.integrated_environment_science import (
    query_integrated_environment_point,
    query_integrated_environment_series,
    query_integrated_environment_tile,
)
from threebody.web.jobs import LocalRunController
from threebody.web.outcome_science import read_long_outcome
from threebody.web.planet_scenarios import PlanetScenario, build_scenario
from threebody.web.science import query_body_metadata, query_events, query_trajectory
from threebody.web.thermal_science import read_long_environment
from threebody.web.world_catalog import (
    catalog,
    load_catalog_definition,
    readiness,
    world_archive,
    world_paths,
    world_scenario,
)
from threebody.web.world_creation import DraftRequest, draft_world
from threebody.web.world_definition import WorldInputs, freeze_definition, save_definition
from threebody.web.world_details import details
from threebody.web.world_import import import_source
from threebody.web.world_revision import experiment_revision
from threebody.web.world_visibility import require_available, trash_record
from threebody.web.worldsets import (
    create_worldset,
    list_worldsets,
    load_candidate,
    simulation_settings,
)
from threebody.world.models import WorldInitialState

MAX_REQUEST_BYTES = 1_048_576
RUN_ID = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
MANIFEST_NAMES = (
    "long_run_manifest.json",
    "simulation_manifest.json",
    "thermal_manifest.json",
    "world_outcome_manifest.json",
)


def _reject_nonfinite(value: str) -> None:
    raise ValueError(f"non-finite JSON value is forbidden: {value}")


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"), parse_constant=_reject_nonfinite)


def _manifest_summary(directory: Path) -> dict[str, Any] | None:
    manifests = []
    for name in MANIFEST_NAMES:
        path = directory / name
        if not path.is_file():
            continue
        value = _load_json(path)
        if not isinstance(value, dict):
            raise ValueError(f"{name} must contain an object")
        manifests.append((name, value))
    if not manifests:
        return None
    primary_name, primary = manifests[0]
    task = primary.get("task") if isinstance(primary.get("task"), dict) else {}
    return {
        "run_id": directory.name,
        "manifest": primary_name,
        "schema_version": primary.get("schema_version"),
        "world_id": primary.get("world_id"),
        "status": task.get("status", primary.get("status", "UNKNOWN")),
        "simulation_time_s": task.get(
            "simulation_time_s", primary.get("t_final_s")
        ),
        "available_manifests": [name for name, _ in manifests],
        "read_only": True,
    }


def list_runs(root: Path) -> list[dict[str, Any]]:
    results = []
    for path in sorted(root.iterdir()):
        if path.is_symlink() or not path.is_dir() or not RUN_ID.fullmatch(path.name):
            continue
        summary = _manifest_summary(path)
        if summary is not None:
            results.append(summary)
    return results


def list_game_worlds(root: Path) -> list[dict[str, Any]]:
    """List only worlds with completed M5A and integrated environment archives."""
    integrated_root = root / "integrated_environments"
    if integrated_root.is_symlink() or not integrated_root.is_dir():
        return []
    available = []
    for run in list_runs(root):
        run_id = run["run_id"]
        if trash_record(root, run_id):
            continue
        source = root / run_id
        derived = integrated_root / run_id
        if (
            source.is_symlink()
            or derived.is_symlink()
            or not (source / "long_run_manifest.json").is_file()
            or not (derived / "integrated_environment_manifest.json").is_file()
        ):
            continue
        manifest = _load_json(derived / "integrated_environment_manifest.json")
        if not isinstance(manifest, dict):
            raise ValueError("integrated environment manifest must contain an object")
        if (
            manifest.get("status") != "COMPLETED"
            or manifest.get("run_id") != run_id
            or manifest.get("world_id") != run.get("world_id")
            or not isinstance(manifest.get("result_sha256"), str)
        ):
            continue
        available.append({
            **run,
            "environment": {
                "model_id": manifest.get("model_id"),
                "coverage_s": manifest.get("coverage_s"),
                "fidelity_mode": manifest.get("fidelity_mode"),
                "result_sha256": manifest["result_sha256"],
                "grid": manifest.get("grid"),
            },
        })
    return available


def _run_directory(root: Path, run_id: str) -> Path:
    if run_id in {".", ".."} or not RUN_ID.fullmatch(run_id):
        raise ValueError("invalid run_id")
    candidate = root / run_id
    if candidate.is_symlink() or not candidate.is_dir():
        raise FileNotFoundError(run_id)
    if candidate.resolve().parent != root:
        raise ValueError("run path escapes artifact root")
    return candidate


class ScienceConsoleServer(ThreadingHTTPServer):
    def server_close(self) -> None:
        jobs = getattr(self, "jobs", None)
        if jobs is not None:
            jobs.close()
        super().server_close()


class ConsoleHandler(BaseHTTPRequestHandler):
    server_version = "ThreeBodyConsole/0.8.0"

    @property
    def artifact_root(self) -> Path:
        return self.server.artifact_root  # type: ignore[attr-defined,no-any-return]

    @property
    def jobs(self) -> LocalRunController:
        return self.server.jobs  # type: ignore[attr-defined,no-any-return]

    def _body(self) -> dict[str, Any]:
        length = int(self.headers.get('Content-Length', '0'))
        if not 0 < length <= MAX_REQUEST_BYTES:
            raise ValueError('request body size is invalid')
        if self.headers.get_content_type() != 'application/json':
            raise ValueError('Content-Type must be application/json')
        origin = self.headers.get('Origin')
        if origin is not None:
            expected = f'http://{self.headers.get("Host", "")}'
            if origin != expected:
                raise ValueError('cross-origin task mutation is forbidden')
        raw = json.loads(self.rfile.read(length), parse_constant=_reject_nonfinite)
        if not isinstance(raw, dict):
            raise ValueError('request must be a JSON object')
        return raw

    def _headers(
        self, status: HTTPStatus, content_type: str, length: int, *, game: bool = False,
        metadata: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'"
            + (" 'wasm-unsafe-eval'" if game else "") + "; style-src 'self'; "
            "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
        )
        for name, value in (metadata or {}).items():
            self.send_header(name, value)
        self.end_headers()

    def _respond(
        self, status: HTTPStatus, content_type: str, body: bytes, *, game: bool = False,
        metadata: dict[str, str] | None = None,
    ) -> None:
        try:
            self._headers(status, content_type, len(body), game=game, metadata=metadata)
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def _json(self, status: HTTPStatus, value: Any) -> None:
        body = json.dumps(
            value, ensure_ascii=False, sort_keys=True, allow_nan=False
        ).encode("utf-8")
        self._respond(status, "application/json; charset=utf-8", body)

    def _static(self, name: str, content_type: str, *, game: bool = False) -> None:
        body = files("threebody.web.static").joinpath(name).read_bytes()
        self._respond(HTTPStatus.OK, content_type, body, game=game)

    def _game_static(self, name: str) -> None:
        if not re.fullmatch(r"[A-Za-z0-9._/-]+", name) or ".." in name.split("/"):
            raise ValueError("invalid game asset path")
        content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
        if content_type in {"text/html", "text/css", "text/javascript", "application/javascript"}:
            content_type += "; charset=utf-8"
        self._static("game/" + name, content_type, game=name.endswith(".html"))

    def do_GET(self) -> None:  # noqa: N802
        parts = urlsplit(self.path)
        path = parts.path
        try:
            if path == "/api/v1/health":
                self._json(HTTPStatus.OK, {"status": "ok", "mode": "local_task_control"})
                return
            if path == "/api/v1/worlds/preset":
                self._static("world_preset.json", "application/json; charset=utf-8")
                return
            if path == "/api/v1/worldsets":
                self._json(HTTPStatus.OK, {"worldsets": list_worldsets(self.artifact_root)})
                return
            if path in {"/api/v1/experiments/compare", "/api/v1/experiments/report"}:
                params = parse_qs(
                    parts.query, keep_blank_values=True, strict_parsing=True,
                )
                if set(params) != {"runs"} or len(params["runs"]) != 1:
                    raise ValueError("required query: runs=id1,id2 (up to eight)")
                ids = params["runs"][0].split(",")
                result = compare_runs(self.artifact_root, ids)
                if path.endswith("/report"):
                    result = {
                        **result,
                        "report_type": "M5B_VERIFIED_SCIENCE_EXPORT",
                        "read_only": True,
                    }
                self._json(HTTPStatus.OK, result)
                return
            if path == "/api/v1/runs":
                self._json(HTTPStatus.OK, {"runs": list_runs(self.artifact_root)})
                return
            if path == "/api/v1/worlds/catalog":
                self._json(HTTPStatus.OK, {"worlds": catalog(self.artifact_root, self.jobs)})
                return
            if path == "/api/v1/worlds/trash":
                with self.jobs.maintenance():
                    records = world_deletion.list_trash(self.artifact_root)
                self._json(HTTPStatus.OK, {"worlds": [
                    entry for entry in records if entry["state"] != "PURGED"
                ]})
                return
            deletion_preview = re.fullmatch(r"/api/v1/worlds/([^/]+)/deletion-preview", path)
            if deletion_preview:
                run_id = unquote(deletion_preview.group(1))
                with self.jobs.maintenance():
                    data = world_deletion.preview(self.artifact_root, run_id, self.jobs)
                self._json(HTTPStatus.OK, data)
                return
            world_route = re.fullmatch(
                r"/api/v1/worlds/([^/]+)/(readiness|definition|observe|management|import-source)",
                path,
            )
            if world_route:
                run_id, operation = unquote(world_route.group(1)), world_route.group(2)
                info = readiness(self.artifact_root, run_id, self.jobs)
                if operation == "import-source":
                    self._json(HTTPStatus.OK, import_source(self.artifact_root, run_id))
                elif operation == "management":
                    self._json(HTTPStatus.OK, details(self.artifact_root, run_id, self.jobs))
                elif operation == "readiness":
                    self._json(HTTPStatus.OK, info)
                elif operation == "definition":
                    definition = load_catalog_definition(self.artifact_root, run_id)
                    self._json(HTTPStatus.OK, {"readiness": info,
                                               "definition": definition.model_dump(mode="json")
                                               if definition else None})
                else:
                    params = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
                    if not info["can_enter_game"]:
                        raise ValueError("world has no verified integrated environment")
                    position = ("t_s", "latitude_deg", "longitude_deg", "observer_height_m")
                    view = ("view_elevation_deg", "view_azimuth_deg")
                    required = {*position, *view}
                    if set(params) - required or any(len(v) != 1 for v in params.values()):
                        raise ValueError("invalid world observation query")
                    defaults = [info["coverage_s"][0], 0, 0, 2, 0, 0]
                    t_s, lat, lon, height, elevation, azimuth = (
                        float(params.get(key, [default])[0])
                        for key, default in zip(
                            (*position, *view),
                            defaults, strict=True,
                        )
                    )
                    source, derived = world_paths(self.artifact_root, run_id)
                    scenario = world_scenario(self.artifact_root, run_id, t_s, lat, lon)
                    point = query_integrated_environment_point(
                        derived, source, t_s=t_s, latitude_deg=lat, longitude_deg=lon,
                        optics_view=(height, elevation, azimuth),
                        verified_reader=world_archive(self.artifact_root, run_id),
                    )
                    self._json(HTTPStatus.OK, {
                        "readiness": info, "scenario": scenario, "environment": point,
                        "bodies": query_body_metadata(source),
                    })
                return
            world_resource = re.fullmatch(
                r"/api/v1/worlds/([^/]+)/(manifest|snapshot|orbit-field)", path,
            )
            if world_resource:
                from threebody.web.world_service import orbit_field, world_manifest, world_snapshot

                run_id, operation = unquote(world_resource[1]), world_resource[2]
                require_available(self.artifact_root, run_id)
                params = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
                if any(len(values) != 1 for values in params.values()):
                    raise ValueError("INVALID_QUERY: repeated parameter")
                coordinates = ("t_s", "latitude_deg", "longitude_deg")
                if operation == "manifest" and not params:
                    self._json(HTTPStatus.OK, world_manifest(self.artifact_root, run_id))
                elif operation == "snapshot" and params.keys() == set(coordinates):
                    self._json(HTTPStatus.OK, world_snapshot(
                        self.artifact_root, run_id,
                        *(float(params[key][0]) for key in coordinates),
                    ))
                elif operation == "orbit-field" and params.keys() <= {"offset", "limit", "sha256"}:
                    descriptor, payload = orbit_field(
                        self.artifact_root, run_id,
                        int(params.get("offset", ["0"])[0]), int(params.get("limit", ["4096"])[0]),
                    )
                    if "sha256" in params and params["sha256"][0] != descriptor["payload_sha256"]:
                        raise ValueError("PAYLOAD_HASH_MISMATCH")
                    self._respond(HTTPStatus.OK, "application/octet-stream", payload, metadata={
                        "X-Threebody-Field": json.dumps(descriptor, separators=(",", ":")),
                    })
                else:
                    raise ValueError("INVALID_QUERY")
                return
            if path == "/api/v1/game/worlds":
                self._json(
                    HTTPStatus.OK,
                    {"worlds": list_game_worlds(self.artifact_root), "read_only": True},
                )
                return
            game_scenario = re.fullmatch(r"/api/v1/game/worlds/([^/]+)/scenario", path)
            if game_scenario:
                params = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
                if set(params) != {"t_s"} or len(params["t_s"]) != 1:
                    raise ValueError("game scenario requires one finite t_s")
                t_s = float(params["t_s"][0])
                if not math.isfinite(t_s):
                    raise ValueError("game scenario time must be finite")
                run_id = unquote(game_scenario.group(1))
                require_available(self.artifact_root, run_id)
                self._json(HTTPStatus.OK, world_scenario(self.artifact_root, run_id, t_s))
                return
            if path == "/api/v1/liquids/capabilities":
                from threebody.physics.environment.liquid_properties import liquid_capabilities

                self._json(HTTPStatus.OK, liquid_capabilities())
                return
            if path == "/api/v1/atmosphere/capabilities":
                from threebody.web.atmosphere_column import capabilities

                self._json(HTTPStatus.OK, capabilities())
                return
            atmosphere_match = re.fullmatch(
                r"/api/v1/environment/([^/]+)/(atmosphere|cloud-morphology)", path,
            )
            if atmosphere_match:
                from threebody.web.atmosphere_column import (
                    atmosphere_diagnostics,
                    atmosphere_surface,
                )

                run_id = unquote(atmosphere_match.group(1))
                require_available(self.artifact_root, run_id)
                params = parse_qs(parts.query, strict_parsing=True, keep_blank_values=True)
                keys = ("t_s", "latitude_deg", "longitude_deg")
                if set(params) != set(keys) or any(len(v) != 1 for v in params.values()):
                    raise ValueError("atmosphere requires one time, latitude and longitude")
                t, lat, lon = (float(params[key][0]) for key in keys)
                if not math.isfinite(t) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                    raise ValueError("invalid atmosphere time or coordinates")
                reader = world_archive(self.artifact_root, run_id)
                scenario = atmosphere_surface(reader, self.artifact_root, run_id)
                diagnostics = atmosphere_diagnostics(reader, scenario, t, lat, lon)
                if atmosphere_match.group(2) == "cloud-morphology":
                    from threebody.web.cloud_morphology import archived_morphology

                    diagnostics = archived_morphology(diagnostics, reader.config.world_seed)
                self._json(HTTPStatus.OK, diagnostics)
                return
            spectrum_match = re.fullmatch(r"/api/v1/environment/([^/]+)/spectrum", path)
            if spectrum_match:
                from threebody.web.environment_v2_science import query_spectrum

                run_id = unquote(spectrum_match.group(1))
                require_available(self.artifact_root, run_id)
                params = parse_qs(parts.query, strict_parsing=True, keep_blank_values=True)
                required = ("t_s", "latitude_deg", "longitude_deg")
                optional = ("height_m", "elevation_deg", "azimuth_deg")
                if (not set(required) <= params.keys()
                        or params.keys() - (set(required + optional) | {"sky_view"})
                        or any(len(v) != 1 for v in params.values())):
                    raise ValueError("spectrum requires one time and coordinates")
                values = [float(params.get(key, ["0"])[0]) for key in required + optional]
                sky_view = params.get("sky_view", ["0"])[0]
                if sky_view not in {"0", "1"}:
                    raise ValueError("sky_view must be 0 or 1")
                reader = world_archive(self.artifact_root, run_id)
                if sky_view == "1":
                    from threebody.web.environment_v2_science import game_lighting_spectrum

                    spectrum = game_lighting_spectrum(self.artifact_root, run_id, reader, *values)
                else:
                    spectrum = query_spectrum(reader, *values)
                self._json(HTTPStatus.OK, spectrum)
                return
            environment_match = re.fullmatch(
                r"/api/v1/environment/([^/]+)/(point|series)", path
            )
            if environment_match:
                run_id = unquote(environment_match.group(1))
                source, derived = world_paths(self.artifact_root, run_id)
                if not source.is_dir() or not derived.is_dir():
                    raise FileNotFoundError(run_id)
                params = parse_qs(
                    parts.query, keep_blank_values=True, strict_parsing=True
                )
                endpoint = environment_match.group(2)
                required = {"t_s", "latitude_deg", "longitude_deg"}
                optics_parameters = {"observer_height_m", "view_elevation_deg", "view_azimuth_deg"}
                allowed = (required | optics_parameters | {"surface_dynamics"}
                           if endpoint == "point" else {
                               "latitude_deg", "longitude_deg", "start_s", "end_s", "max_points",
                           })
                if set(params) - allowed:
                    raise ValueError("unknown integrated environment query parameter")
                if any(len(values) != 1 for values in params.values()):
                    raise ValueError("duplicate integrated environment query parameter")

                def finite_parameter(name: str, *, optional: bool = False) -> float | None:
                    if name not in params:
                        if optional:
                            return None
                        raise ValueError(f"missing integrated environment parameter: {name}")
                    value = float(params[name][0])
                    if not math.isfinite(value):
                        raise ValueError(
                            f"integrated environment parameter {name} must be finite"
                        )
                    return value

                latitude = finite_parameter("latitude_deg")
                longitude = finite_parameter("longitude_deg")
                assert latitude is not None and longitude is not None
                if endpoint == "point":
                    if not required <= set(params):
                        raise ValueError(
                            "point query requires t_s, latitude_deg and longitude_deg"
                        )
                    t_s = finite_parameter("t_s")
                    assert t_s is not None
                    optics_view = None
                    if optics_parameters & set(params):
                        height = finite_parameter("observer_height_m")
                        elevation = finite_parameter("view_elevation_deg")
                        azimuth = finite_parameter("view_azimuth_deg")
                        assert height is not None and elevation is not None and azimuth is not None
                        optics_view = (height, elevation, azimuth)
                    include_dynamics = params.get("surface_dynamics", ["0"])[0]
                    if include_dynamics not in {"0", "1"}:
                        raise ValueError("surface_dynamics must be 0 or 1")
                    reader = world_archive(self.artifact_root, run_id)
                    result = query_integrated_environment_point(
                        derived, source, t_s=t_s, latitude_deg=latitude,
                        longitude_deg=longitude, optics_view=optics_view,
                        verified_reader=reader,
                    )
                    from threebody.web.procedural_environment import (
                        has_procedural_environment,
                        procedural_environment,
                    )

                    definition = (load_catalog_definition(self.artifact_root, run_id)
                                  if run_id.startswith("p2310-") else None)
                    if has_procedural_environment(definition):
                        result["procedural_environment"] = procedural_environment(
                            reader, result, t_s, definition.world_id,
                        )
                    if include_dynamics == "1":
                        from threebody.web.surface_dynamics import surface_dynamics

                        result["surface_dynamics"] = surface_dynamics(
                            self.artifact_root, run_id, reader, result,
                        )
                else:
                    if not {"latitude_deg", "longitude_deg"} <= set(params):
                        raise ValueError(
                            "series query requires latitude_deg and longitude_deg"
                        )
                    max_points = int(params.get("max_points", ["500"])[0])
                    result = query_integrated_environment_series(
                        derived, source, latitude_deg=latitude,
                        longitude_deg=longitude,
                        start_s=finite_parameter("start_s", optional=True),
                        end_s=finite_parameter("end_s", optional=True),
                        max_points=max_points,
                    )
                self._json(HTTPStatus.OK, result)
                return
            tile_match = re.fullmatch(
                r"/api/v1/environment/([^/]+)/tiles/(\d+)/(\d+)", path
            )
            if tile_match:
                if parts.query:
                    raise ValueError("environment tile does not accept query parameters")
                run_id = unquote(tile_match.group(1))
                source, derived = world_paths(self.artifact_root, run_id)
                if not source.is_dir() or not derived.is_dir():
                    raise FileNotFoundError(run_id)
                result = query_integrated_environment_tile(
                    derived, source, time_index=int(tile_match.group(2)),
                    level=int(tile_match.group(3)),
                )
                self._json(HTTPStatus.OK, result)
                return
            job_match = re.fullmatch(r"/api/v1/jobs/([^/]+)", path)
            if job_match:
                self._json(HTTPStatus.OK, self.jobs.status(unquote(job_match.group(1))))
                return
            if path == "/api/v1/openapi.json":
                self._static("openapi.json", "application/json; charset=utf-8")
                return
            if path in {"/game", "/game/", "/game/index.html"}:
                self._game_static("index.html")
                return
            game_asset = re.fullmatch(r"/game/(.+)", path)
            if game_asset:
                self._game_static(unquote(game_asset.group(1)))
                return
            outcome_match = re.fullmatch(r"/api/v1/runs/([^/]+)/outcome", path)
            if outcome_match:
                run_id = unquote(outcome_match.group(1))
                directory = _run_directory(self.artifact_root, run_id)
                outcome_root = self.artifact_root / "outcomes"
                if outcome_root.is_symlink() or not outcome_root.is_dir():
                    raise FileNotFoundError(run_id)
                outcome_dir = _run_directory(outcome_root, run_id)
                env_root = self.artifact_root / "environments"
                environment = None
                if env_root.is_dir() and not env_root.is_symlink():
                    try:
                        environment = _run_directory(env_root, run_id)
                    except FileNotFoundError:
                        pass
                self._json(HTTPStatus.OK, read_long_outcome(
                    directory, outcome_dir, environment,
                ))
                return
            thermal_match = re.fullmatch(r"/api/v1/runs/([^/]+)/environment", path)
            if thermal_match:
                run_id = unquote(thermal_match.group(1))
                directory = _run_directory(self.artifact_root, run_id)
                derived_root = self.artifact_root / "environments"
                if derived_root.is_symlink() or not derived_root.is_dir():
                    raise FileNotFoundError(run_id)
                derived = _run_directory(derived_root, run_id)
                params = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
                if set(params) - {"start_s", "end_s", "max_points"}:
                    raise ValueError("unknown environment query parameter")
                if any(len(values) != 1 for values in params.values()):
                    raise ValueError("duplicate environment query parameter")
                def env_time(key: str) -> float | None:
                    if key not in params:
                        return None
                    value = float(params[key][0])
                    if not math.isfinite(value):
                        raise ValueError("non-finite environment time")
                    return value
                self._json(HTTPStatus.OK, read_long_environment(
                    directory, derived,
                    start_s=env_time("start_s"),
                    end_s=env_time("end_s"),
                    max_points=int(params.get("max_points", ["500"])[0]),
                ))
                return
            bodies_match = re.fullmatch(r"/api/v1/runs/([^/]+)/bodies", path)
            if bodies_match:
                if parts.query:
                    raise ValueError("body metadata does not accept query parameters")
                run_id = unquote(bodies_match.group(1))
                directory, _ = world_paths(self.artifact_root, run_id)
                if not directory.is_dir():
                    raise FileNotFoundError(run_id)
                if not (directory / "long_run_manifest.json").is_file():
                    raise ValueError("body metadata requires M5A archive")
                value = query_body_metadata(directory)
                if directory.name != run_id:
                    value.update(run_id=run_id, orbit_source_run_id=directory.name)
                self._json(HTTPStatus.OK, value)
                return
            data_match = re.fullmatch(r"/api/v1/runs/([^/]+)/(trajectory|events)", path)
            if data_match:
                run_id = unquote(data_match.group(1))
                directory, _ = world_paths(self.artifact_root, run_id)
                if not directory.is_dir():
                    raise FileNotFoundError(run_id)
                if not (directory / "long_run_manifest.json").is_file():
                    raise ValueError("range science API requires M5A segmented archive")
                params = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
                allowed = {"start_s", "end_s"}
                if data_match.group(2) == "trajectory":
                    allowed.add("max_points")
                if set(params) - allowed:
                    raise ValueError("unknown range query parameter")
                if any(len(values) != 1 for values in params.values()):
                    raise ValueError("duplicated range query parameter")
                def time_arg(key: str) -> float | None:
                    if key not in params:
                        return None
                    number = float(params[key][0])
                    if not math.isfinite(number):
                        raise ValueError("time must be finite")
                    return number
                start = time_arg("start_s")
                end = time_arg("end_s")
                if data_match.group(2) == "trajectory":
                    count = int(params.get("max_points", ["500"])[0])
                    data = query_trajectory(
                        directory, start_s=start, end_s=end, max_points=count
                    )
                else:
                    data = query_events(directory, start_s=start, end_s=end)
                if directory.name != run_id:
                    data.update(run_id=run_id, orbit_source_run_id=directory.name)
                self._json(HTTPStatus.OK, data)
                return
            match = re.fullmatch(r"/api/v1/runs/([^/]+)/manifest", path)
            if match:
                run_id = unquote(match.group(1))
                directory = _run_directory(self.artifact_root, run_id)
                manifests = {
                    name: _load_json(directory / name)
                    for name in MANIFEST_NAMES
                    if (directory / name).is_file()
                }
                if not manifests:
                    raise FileNotFoundError(run_id)
                self._json(
                    HTTPStatus.OK,
                    {"run_id": run_id, "read_only": True, "manifests": manifests},
                )
                return
            if path in {"/", "/index.html"}:
                self._static("index.html", "text/html; charset=utf-8")
                return
            if path in {
                "/web-core.js", "/navigation.js", "/planet-explorer.js", "/ground-view.js",
                "/planet-globe.js",
                "/integrated-environment.js", "/world-integration.js", "/game-worlds.js",
                "/world-form.js",
            }:
                self._static(path[1:], "text/javascript; charset=utf-8")
                return
            if path == "/app.js":
                self._static("app.js", "text/javascript; charset=utf-8")
                return
            if path == "/science-adapter.js":
                self._static("science-adapter.js", "text/javascript; charset=utf-8")
                return
            if path == "/surface-materials.js":
                self._static("surface-materials.js", "text/javascript; charset=utf-8")
                return
            if path == "/webgl-observer.js":
                self._static("webgl-observer.js", "text/javascript; charset=utf-8")
                return
            if path in {"/styles.css", "/game-worlds.css"}:
                self._static(path[1:], "text/css; charset=utf-8")
                return
            self._json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
        except (FileNotFoundError, KeyError):
            self._json(HTTPStatus.NOT_FOUND, {"error": "run_not_found"})
        except (ConfigError, OSError, ValueError, json.JSONDecodeError) as exc:
            self._json(
                HTTPStatus.UNPROCESSABLE_ENTITY,
                {"error": "invalid_artifact", "message": str(exc)},
            )

    def do_POST(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path
        control = re.fullmatch(r"/api/v1/runs/([^/]+)/(pause|resume|cancel|analyze)", path)
        recover = re.fullmatch(r"/api/v1/worlds/([^/]+)/recover", path)
        revise = re.fullmatch(r"/api/v1/worlds/([^/]+)/revise-surface", path)
        maintenance = re.fullmatch(r"/api/v1/worlds/([^/]+)/(delete|restore|purge)", path)
        if (
            path not in {
                "/api/v1/experiments/validate", "/api/v1/runs",
                "/api/v1/worldsets", "/api/v1/worlds/run", "/api/v1/planet-scenarios",
                "/api/v1/worlds/definitions", "/api/v1/worlds/draft", "/api/v1/worlds/plan",
            }
            and not control and not recover and not revise and not maintenance
        ):
            self._json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "unsupported_operation"})
            return
        try:
            raw = self._body()
            with self.jobs.maintenance():
                if maintenance:
                    run_id, action = unquote(maintenance.group(1)), maintenance.group(2)
                    if action == "delete":
                        result = world_deletion.move(self.artifact_root, run_id, self.jobs, raw)
                    elif action == "purge":
                        result = world_deletion.purge(self.artifact_root, run_id, raw)
                    else:
                        if raw:
                            raise ValueError("restore requires an empty JSON object")
                        result = world_deletion.restore(self.artifact_root, run_id)
                    self._json(HTTPStatus.OK, result)
                    return
                if recover:
                    if raw:
                        raise ValueError("world recovery requires an empty JSON object")
                    run_id = unquote(recover.group(1))
                    self._json(HTTPStatus.ACCEPTED, self._recover_world(run_id))
                    return
                if revise:
                    run_id = unquote(revise.group(1))
                    experiment = PlanetScenario.model_validate_json(json.dumps(raw), strict=True)
                    definition = freeze_definition(experiment_revision(
                        self.artifact_root, run_id, experiment,
                    ))
                    require_available(self.artifact_root, definition.run_id)
                    save_definition(self.artifact_root, definition)
                    updated = self._recover_world(definition.run_id)
                    self._json(HTTPStatus.ACCEPTED, {
                        **updated, "reuses_orbit": definition.orbit_source_run_id is not None,
                    })
                    return
                if path == "/api/v1/worlds/plan":
                    if set(raw) != {"duration_s", "output_interval_s"}:
                        raise ValueError("duration_s and output_interval_s are required")
                    plan = simulation_settings(raw["duration_s"], raw["output_interval_s"])
                    self._json(HTTPStatus.OK, plan.model_dump(mode="json"))
                    return
                if path == "/api/v1/worlds/draft":
                    draft = draft_world(DraftRequest.model_validate(raw))
                    self._json(HTTPStatus.OK, draft.model_dump(mode="json"))
                    return
                if path == "/api/v1/worlds/definitions":
                    inputs = WorldInputs.model_validate_json(
                        json.dumps(raw, allow_nan=False), strict=True
                    )
                    definition = freeze_definition(inputs)
                    require_available(self.artifact_root, definition.run_id)
                    save_definition(self.artifact_root, definition)
                    info = readiness(self.artifact_root, definition.run_id, self.jobs)
                    if info["next_action"] in {"start", "analyze"}:
                        info = self._recover_world(definition.run_id)
                    self._json(HTTPStatus.ACCEPTED, {
                        "definition": definition.model_dump(mode="json"),
                        "readiness": info,
                    })
                    return
                if path == "/api/v1/planet-scenarios":
                    if set(raw) != {"run_id", "parameters"}:
                        raise ValueError("required fields: run_id, parameters")
                    directory = _run_directory(self.artifact_root, raw["run_id"])
                    parameters = PlanetScenario.model_validate_json(
                        json.dumps(raw["parameters"]), strict=True
                    )
                    self._json(HTTPStatus.OK, build_scenario(directory, parameters))
                    return
                if path == "/api/v1/experiments/validate":
                    if not isinstance(raw.get("config"), dict):
                        raise ValueError("request must contain a config object")
                    resolved, digest = resolve_mapping(raw["config"])
                    self._json(HTTPStatus.OK, {
                        "valid": True, "sha256": digest,
                        "resolved": resolved.model_dump(mode="json"),
                    })
                    return
                if path == "/api/v1/worldsets":
                    if set(raw) != {"config", "count"}:
                        raise ValueError("required fields: config, count")
                    result = create_worldset(
                        self.artifact_root, raw["config"], raw["count"]
                    )
                    self._json(HTTPStatus.CREATED, result)
                    return
                if path == "/api/v1/worlds/run":
                    if set(raw) != {
                        "batch_id", "candidate_index", "run_id",
                        "duration_s", "output_interval_s",
                    }:
                        raise ValueError(
                            "required fields: batch_id, candidate_index, run_id, "
                            "duration_s, output_interval_s"
                        )
                    run_id = raw["run_id"]
                    if (
                        not isinstance(run_id, str)
                        or run_id in {".", ".."}
                        or not RUN_ID.fullmatch(run_id)
                    ):
                        raise ValueError("invalid run_id")
                    initial = load_candidate(
                        self.artifact_root, raw["batch_id"], raw["candidate_index"]
                    )
                    settings = simulation_settings(
                        raw["duration_s"], raw["output_interval_s"]
                    )
                    self._json(HTTPStatus.ACCEPTED, self.jobs.start(
                        run_id, initial, settings,
                    ))
                    return
                if path == "/api/v1/runs":
                    if set(raw) != {"run_id", "initial_state", "settings"}:
                        raise ValueError("required fields: run_id, initial_state, settings")
                    run_id = raw["run_id"]
                    if (
                        not isinstance(run_id, str)
                        or run_id in {".", ".."}
                        or not RUN_ID.fullmatch(run_id)
                    ):
                        raise ValueError("invalid run_id")
                    initial = WorldInitialState.model_validate_json(
                        json.dumps(raw["initial_state"], allow_nan=False), strict=True
                    )
                    settings = LongRunSettings.model_validate_json(
                        json.dumps(raw["settings"], allow_nan=False), strict=True
                    )
                    self._json(HTTPStatus.ACCEPTED, self.jobs.start(run_id, initial, settings))
                    return
                assert control is not None
                run_id, action = unquote(control.group(1)), control.group(2)
                if run_id in {".", ".."} or not RUN_ID.fullmatch(run_id):
                    raise ValueError("invalid run_id")
                if raw:
                    raise ValueError("control request must contain an empty JSON object")
                if action == "resume":
                    result = self.jobs.resume(run_id)
                elif action == "analyze":
                    result = self.jobs.analyze(run_id)
                else:
                    result = self.jobs.request(run_id, action)
                self._json(HTTPStatus.ACCEPTED, result)
        except (FileNotFoundError, KeyError):
            self._json(HTTPStatus.NOT_FOUND, {"error": "run_not_found"})
        except (
            ConfigError, SerializationError, OSError, ValidationError, ValueError, TypeError,
        ) as exc:
            if path == "/api/v1/experiments/validate":
                self._json(
                    HTTPStatus.UNPROCESSABLE_ENTITY,
                    {"valid": False, "errors": [{"message": str(exc)}]},
                )
            else:
                self._json(
                    HTTPStatus.UNPROCESSABLE_ENTITY,
                    {"error": "invalid_request", "message": str(exc)},
                )

    def _recover_world(self, run_id: str) -> dict:
        require_available(self.artifact_root, run_id)
        info = readiness(self.artifact_root, run_id, self.jobs)
        action = info["next_action"]
        try:
            if action == "start":
                definition = load_catalog_definition(self.artifact_root, run_id)
                if definition is None:
                    raise ConfigError("world has no frozen definition")
                self.jobs.start(run_id, definition.initial_state, definition.simulation)
            elif action == "resume":
                self.jobs.resume(run_id)
            elif action == "analyze":
                definition = load_catalog_definition(self.artifact_root, run_id)
                if definition and definition.orbit_source_run_id:
                    self.jobs.analyze_revision(definition)
                else:
                    self.jobs.analyze(run_id)
        except ConfigError:
            concurrent = readiness(self.artifact_root, run_id, self.jobs)
            if concurrent["next_action"] == action:
                raise
            return concurrent
        return readiness(self.artifact_root, run_id, self.jobs)

    def log_message(self, format: str, *args: Any) -> None:
        return


def create_console_server(
    artifact_root: str | Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8765,
) -> ThreadingHTTPServer:
    root = Path(artifact_root).resolve()
    if not root.is_dir():
        raise ValueError(f"artifact root is not a directory: {root}")
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("local task control may bind only to a loopback address")
    if not 0 <= port <= 65535:
        raise ValueError("port must be between 0 and 65535")
    world_deletion.recover_transactions(root)
    server = ScienceConsoleServer((host, port), ConsoleHandler)
    server.artifact_root = root  # type: ignore[attr-defined]
    server.jobs = LocalRunController(root)  # type: ignore[attr-defined]
    return server
