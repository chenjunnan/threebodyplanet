# P239 binary scientific fields

Orbit blocks use an HTTP octet stream of little-endian IEEE-754 binary64. The JSON `X-Threebody-Field` header specifies shape, axis order, units, body order, version, compression and hashes. Each row contains elapsed SI seconds followed by three planet-relative XYZ position vectors in canonical stellar ID order. No velocities are implied. A row occupies 80 bytes. Read incrementally with `offset` and `limit` (maximum 4096). Validate the byte count, scientific source hash and binary SHA-256 before interpreting values. A client may use a local content-addressed cache. Invalid offsets and requested payload hashes obtain errors.

Python can decode with `struct.iter_unpack("<10d", payload)`. TypeScript uses `decodeOrbitField`. A C++ reader can decode fixed little-endian 64-bit lanes and bit-cast to double. Other science resources continue to use their existing JSON endpoints.
