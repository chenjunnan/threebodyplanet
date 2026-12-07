# Coordinates and precision

| Frame | Convention |
| --- | --- |
| M5A barycentric inertial | Right-handed Cartesian XYZ, metres, seconds since validated run origin |
| Planet-centred inertial | Same axes, subtract simultaneous planet position. Orbit field rows store vectors in stellar ID order |
| Planet fixed | North is the positive spin axis. Start with the projection of inertial +X into the equatorial plane. Use +Y if the pole is within the existing near-parallel threshold. Rotate the equatorial basis around the pole by `longitude_phase_rad + rate_rad_s × t_s` |
| ENU local tangent | Right-handed East, North, Up. Wire latitude and longitude have explicit degree suffixes. Positive longitude is east |
| Game coordinates | Babylon local world uses X east, Y up, Z north, in metres. Converts from the right-handed scientific frames at the client boundary |

Reference sea datum and terrain altitude use the planet reference radius. Clearance is elevation minus the terrain surface at the same site. No scalar sea level alters the scientific reference radius. GPU coordinates are shifted to a local floating origin before conversion to binary32. Inertial vectors and source angles must remain in binary64. No rotation matrix or quaternion is serialized by v1.

At the equator and prime meridian, reference radius 100 m, terrain altitude 7 m, a Game displacement of (1 east, 2 up, 3 north) m converts to fixed XYZ (109, 1, 3) m. This vector is independently checked by the TypeScript suite. Future Unreal adapters must explicitly choose the handedness mapping and multiply metres by 100 at the final engine boundary.
