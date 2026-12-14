"""Bounded visual spectrum driven by resolved wind and pure-liquid properties."""

from __future__ import annotations

import math

TAU = 2 * math.pi
MODEL = "p2310_wind_spectrum_v1"
WAVELENGTH_FACTORS = (2.1, 1.4, 1.0, .72, .43, .23, .10, .04,
                      .019, .008, .004, .002, .001, .0005, .00025, .00012)


def dispersion(k, gravity, density, tension, depth):
    """Angular frequency of finite-depth capillary-gravity waves in SI."""
    if not all(math.isfinite(x) for x in (k, gravity, density, tension, depth)):
        raise ValueError("non-finite dispersion inputs")
    if k < 0 or gravity <= 0 or density <= 0 or tension < 0 or depth < 0:
        raise ValueError("invalid dispersion inputs")
    return math.sqrt((gravity*k+tension/density*k**3)*math.tanh(k*depth))


def wind_spectrum(*, east, north, duration, fetch, gravity, air_density, water_depth,
                  density, viscosity, tension):
    """Display spectrum, with an uncalibrated growth envelope and bounded steepness."""
    values = (east, north, duration, fetch, gravity, air_density, water_depth, density,
              viscosity, tension)
    if not all(math.isfinite(x) for x in values):
        raise ValueError("non-finite wave inputs")
    if min(duration, fetch, air_density, water_depth, viscosity, tension) < 0:
        raise ValueError("negative wind wave input")
    if gravity <= 0 or density <= 0:
        raise ValueError("invalid gravity or liquid density")
    speed = math.hypot(east, north)
    if speed < .25 or air_density <= 0 or duration <= 0 or fetch <= 0 or water_depth <= 0:
        return [], 0.
    # Fixed drag is a display parameter, not a calibrated planetary drag law.
    stress = air_density*.0013*speed**2
    active_fetch = min(fetch, speed*duration)
    growth = -math.expm1(-math.sqrt(gravity*active_fetch)/max(1, 44*speed))
    peak_length = min(95., max(.6, TAU*(.69*speed)**2/gravity*math.sqrt(growth)))
    visual_height = .8*math.sqrt(stress*active_fetch*growth/(density*gravity))
    rms_height = min(.28*water_depth, .85, visual_height)
    direction = math.atan2(east, north)
    variance = [math.exp(-.5*((math.log(factor)+.35)/1.55)**2)
                + .004/(1+i*.18) for i, factor in enumerate(WAVELENGTH_FACTORS)]
    total = sum(variance)
    bands = []
    for i, factor in enumerate(WAVELENGTH_FACTORS):
        wavelength = max(.025, peak_length*factor)
        k = TAU/wavelength
        bearing = direction + ((i*2.39996323) % 2. - 1.)*(.66 if i > 1 else .28)
        omega = dispersion(k, gravity, density, tension, water_depth)
        amplitude = rms_height*math.sqrt(2*variance[i]/total)
        if k*water_depth >= 3:
            # Weak-viscosity deep-water damping over one period.
            amplitude *= math.exp(-2*viscosity/density*k*k*TAU/omega)
        amplitude = min(amplitude, .12/k)
        bands.append({
            "wavelength_m": wavelength, "east": math.sin(bearing), "north": math.cos(bearing),
            "angular_frequency_rad_s": omega, "amplitude_m": amplitude,
        })
    return bands, stress
