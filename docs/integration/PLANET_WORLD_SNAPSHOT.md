# P239 scientific snapshot

A snapshot holds one time and one latitude/longitude, its world identity and four provenance hashes. The stellar relative positions come from the original M5A bracket, using the same Cartesian interpolation as the existing forcing contract. Ground height uses the frozen scientific terrain descriptor. Surface quantities, atmospheric column, water-cloud field, diagnostic wind, local water inventory and illumination retain their source units and quality labels. The spectral resource link gives view-dependent results. `snapshot_sha256` covers the canonical JSON science fields before the digest key is appended.

[Manifest](WORLD_MANIFEST.md) · [Coordinates](CROSS_CLIENT_COORDINATES.md) · [Archived test fixtures](p239-fixtures/)
