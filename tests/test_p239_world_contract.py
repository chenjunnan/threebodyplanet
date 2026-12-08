"""Verify actual exported P239 science fixture identities, hashes and coordinates."""

import json
import struct
import tarfile
from hashlib import sha256
from pathlib import Path

import pytest

from threebody.common.json import sha256_json
from threebody.web.world_service import world_manifest

FIXTURES = Path(__file__).resolve().parents[1] / "docs/integration/p239-fixtures"
P2310_ARCHIVE = (FIXTURES.parents[1] / "development/p2310-evidence/gate1/worlds"
                 / "D01-D11-archives.tar.gz")


@pytest.mark.parametrize("name", ["A04", "A07", "S01", "S03", "T01", "T03", "T04-band"])
def test_archived_world_contract(name):
    folder = FIXTURES / name
    manifest = json.loads((folder / "manifest.json").read_text())
    snapshot = json.loads((folder / "snapshot.json").read_text())
    field = json.loads((folder / "orbit.json").read_text())
    payload = (folder / "orbit.f64le").read_bytes()
    saved = snapshot.pop("snapshot_sha256")
    assert sha256_json(snapshot) == saved
    assert sha256(payload).hexdigest() == field["payload_sha256"]
    assert field["source_sha256"] == manifest["orbit_sha256"]
    assert manifest["orbit_sha256"] == snapshot["provenance"]["orbit_sha256"]
    assert manifest["scientific_model_versions"]["environment"] == "integrated_environment_v1"
    unavailable = manifest["unavailable_features"]
    assert unavailable["integrated_environment_v2"] == "NO_V2_CHEMISTRY_ARCHIVE"
    identity = ("world_id", "revision_id", "run_id")
    assert snapshot["identity"] == {key: manifest[key] for key in identity}
    assert snapshot["rotation"]["axis_inertial_unit"] != [0, 0, 0]
    assert snapshot["orbit"]["body_ids"] == ["star-1", "star-2", "star-3"]
    assert snapshot["surface"]["pressure"]["unit"] == "Pa"
    assert snapshot["liquids"]["water"]["liquid_water"]["unit"] == "kg/m2"
    records = list(struct.iter_unpack("<10d", payload))
    assert len(records) == field["shape"][0] and field["shape"][1] == 10
    assert all(a[0] < b[0] for a, b in zip(records[:-1], records[1:], strict=True))
    if name == "S01":
        assert snapshot["surface"]["pressure"]["value"] == 0


def test_manifest_discovers_p2310_resources_from_real_archive(tmp_path):
    with tarfile.open(P2310_ARCHIVE) as archive:
        archive.extractall(tmp_path, filter="data")
    run = "p2310-d01-r-6a10c0aad6ac6254"
    manifest = world_manifest(tmp_path, run)
    assert manifest["schema_version"] == "1.0.0"
    assert manifest["scientific_model_versions"]["environment"] == "integrated_environment_v1"
    base = f"/api/v1/environment/{run}"
    assert manifest["liquid_resources"]["surface_dynamics"] == f"{base}/point?surface_dynamics=1"
    assert manifest["cloud_resources"]["morphology_diagnostics"] == f"{base}/cloud-morphology"
    assert manifest["weather_resources"]["wind_profile"] == f"{base}/atmosphere"
    assert manifest["unavailable_features"]["geologic_events"] == "NO_VERIFIED_EVENT_ARCHIVE"
