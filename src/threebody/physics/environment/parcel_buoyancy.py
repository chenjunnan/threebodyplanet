"""Dry ideal-gas parcel reference for documented, Earth-like gas columns."""

from __future__ import annotations

import math

DRY_AIR_EXPONENT = 2. / 7.
SOURCE = "https://courses.ems.psu.edu/meteo300/node/666"


def dry_parcel_buoyancy(layers, gas, gravity_m_s2):
    """Integrate the signed dry parcel buoyancy, splitting intervals at zero."""
    fractions = [gas.get(name, 0.) for name in ("nitrogen", "oxygen")]
    if (not all(math.isfinite(f) and 0 <= f <= 1 for f in fractions)
            or not .97 <= sum(fractions) <= 1.00000001):
        return {"quality": "UNAVAILABLE", "reason": "OUTSIDE_DRY_AIR_APPROXIMATION"}
    if not math.isfinite(gravity_m_s2) or gravity_m_s2 <= 0 or len(layers) < 2:
        return {"quality": "UNAVAILABLE", "reason": "MISSING_LAYER_OR_GRAVITY"}
    values = [(layer.get("z_m"), layer.get("P_Pa"), layer.get("T_K")) for layer in layers]
    if any(z is None or p is None or t is None or not all(map(math.isfinite, (z, p, t)))
           or z < 0 or p <= 0 or not 180 <= t <= 350 for z, p, t in values):
        return {"quality": "UNAVAILABLE", "reason": "OUTSIDE_LAYER_DOMAIN"}
    if any(z1 <= z0 or p1 >= p0
           for (z0, p0, _), (z1, p1, _) in zip(values, values[1:], strict=False)):
        return {"quality": "UNAVAILABLE", "reason": "INVALID_VERTICAL_ORDER"}
    _, pressure, temperature = values[0]
    samples = [{"z_m": z, "buoyancy_m_s2": gravity_m_s2 * (
        temperature * (p / pressure)**DRY_AIR_EXPONENT / t - 1.
    )} for z, p, t in values]
    positive, negative = 0., 0.
    for left, right in zip(samples, samples[1:], strict=False):
        height = right["z_m"] - left["z_m"]
        a, b = sorted((left["buoyancy_m_s2"], right["buoyancy_m_s2"]))
        if a >= 0.:
            positive += height * (a + b) / 2
        elif b <= 0.:
            negative -= height * (a + b) / 2
        else:
            positive += height * b**2 / (2 * (b - a))
            negative += height * a**2 / (2 * (b - a))
    return {"quality": "DRY_PARCEL_REFERENCE", "model": "p2310_dry_parcel_v1", "source": SOURCE,
            "positive_work_j_kg": positive, "negative_work_j_kg": negative,
            "exponent": DRY_AIR_EXPONENT, "samples": samples, "moist_convection": "UNAVAILABLE"}
