# P239 World Service v1

The versioned service exposes three read-only resources for an admitted world.

| Resource | Parameters | Result |
| --- | --- | --- |
| `GET /api/v1/worlds/{run_id}/manifest` | None | Manifest and source identities |
| `GET /api/v1/worlds/{run_id}/snapshot` | `t_s`, `latitude_deg`, `longitude_deg` | Verified point snapshot, cloud field and resource references |
| `GET /api/v1/worlds/{run_id}/orbit-field` | `offset`, `limit`, optional `sha256` | Binary orbit rows with JSON descriptor in `X-Threebody-Field` |

The shared interval is the intersection of M5A and environment coverage. Unknown or removed world IDs use the existing visibility rules. Missing capabilities are recorded in the manifest. A request can be cancelled by its client. Clients must validate source hashes before reusing archived responses, and discard both the manifest and dependent resources on an identity change. Server-side verified archive caching includes on-disk version stamps. Binary blocks are content-checkable by payload hash. No runtime state or player save format changes.

[OpenAPI](p239-world-service.openapi.json) · [JSON Schema](p239-world-service.schema.json) · [Captured fixtures](p239-fixtures/)
