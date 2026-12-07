"""Pure-species saturation reference fits for the P2.3.8 column diagnostic."""
from __future__ import annotations

import math

from threebody.physics.environment.liquid_properties import pure_liquid_properties

CO2_SOURCE = {
    "url": "https://www.nist.gov/system/files/documents/srd/jpcrd516.pdf",
    "doi": "10.1063/1.555991",
    "edition": "Span and Wagner 1996, equation 3.12",
    "input_sha256": "85d732b0be26dc4736e8a768903e49e49e8ae6386447a93fd58bff6381544d34",
    "rights": "Numerical evaluation of cited published equation. Source PDF is not redistributed.",
    "temperature_domain_k": [130.0, 195.0],
    "units": "K, Pa",
}


def co2_sublimation_pressure_pa(temperature_k):
    """Use the solid CO₂ curve in a conservative low-pressure subdomain."""
    low, high = CO2_SOURCE["temperature_domain_k"]
    if not low <= temperature_k <= high:
        return None
    reduced = temperature_k / 216.592
    x = 1 - reduced
    return 517950 * math.exp((-14.740846*x + 2.4327015*x**1.9 - 5.3061778*x**2.9) / reduced)


def pure_phase_candidates(layers, composition):
    """Return valid pure-phase saturation diagnostics, without creating cloud mass."""
    output = []
    for layer in layers:
        temperature = layer["T_K"]
        pressure = layer["P_Pa"]
        for gas, species, phase in (
            ("carbon_dioxide", "CO2", "solid"), ("methane", "CH4", "liquid"),
        ):
            partial = composition.get(gas, 0.0) * pressure
            if partial <= 0:
                continue
            if species == "CO2":
                saturation = co2_sublimation_pressure_pa(temperature)
                source = CO2_SOURCE
            else:
                fluid = pure_liquid_properties(species, temperature)
                saturation = fluid.get("properties", {}).get("saturation_pressure_pa")
                source = fluid.get("source")
            if saturation is not None:
                output.append({
                    "species": species, "phase": phase, "height_m": layer["z_m"],
                    "temperature_k": temperature, "partial_pressure_pa": partial,
                    "saturation_pressure_pa": saturation, "ratio": partial / saturation,
                    "quality": "PURE_PHASE_DIAGNOSTIC", "source": source,
                })
    return output
