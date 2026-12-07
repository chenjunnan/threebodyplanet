# P239 World Manifest

The JSON manifest binds the requested run, world, revision, initial state, orbit source, integrated environment and local terrain contract. The planet's physical parameters come from the same verified orbit and environment archives. Canonical stellar IDs are stable across rendering backends. Resource references are origin-relative.

The manifest currently exposes integrated v1 worlds. Capability values retain archived versus parameterized semantics. The unavailable map records v2 chemistry, production nonwater phases and the global optical model boundary. A client encountering an unsupported major version or changed source must obtain a fresh manifest and discard dependent data.

[Service and schemas](WORLD_SERVICE_API.md)
