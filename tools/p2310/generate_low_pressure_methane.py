"""Generate a narrow N2–CH4 HEOS reference and independent validation evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import CoolProp.CoolProp as cp
import numpy as np
from scipy.optimize import least_squares

WHEEL_HASH = "a5e14e9fe5ab4028d7424cee1fa7439544d1f710409e284efddef1c8000f19fd"
DENSITY_DATA_HASH = "553949373dc53ec2e16c0f24a7befc77571c3dc7ad47f394276c989625c578e6"
# Cheung and Wang, 1964. IUPAC SDS 10, printed page 368. Numeric observations only.
VLE_OBSERVATIONS = (
    (91.7, 114700., .147, .861), (97.1, 168000., .146, .827),
    (105.1, 120000., .036, .512), (105.2, 274800., .145, .790),
    (114.4, 151900., .009, .144),
)


class ReferenceEOS:
    def __init__(self):
        self.liquid = cp.AbstractState("HEOS", "Nitrogen&Methane")
        self.vapor = cp.AbstractState("HEOS", "Nitrogen&Methane")

    @staticmethod
    def at(state, temperature, pressure, nitrogen, phase):
        state.set_mole_fractions([nitrogen, 1-nitrogen])
        state.specify_phase(phase)
        state.update(cp.PT_INPUTS, pressure, temperature)

    def coexistence(self, temperature, pressure, guess):
        def residual(compositions):
            self.at(self.liquid, temperature, pressure, compositions[0], cp.iphase_liquid)
            self.at(self.vapor, temperature, pressure, compositions[1], cp.iphase_gas)
            return [np.log(self.liquid.fugacity(n)/self.vapor.fugacity(n)) for n in (0, 1)]

        solution = least_squares(residual, guess, bounds=(1e-7, 1-1e-7), gtol=1e-12)
        x, y = solution.x
        mismatch = max(abs(r) for r in residual(solution.x))
        if (not solution.success or mismatch > 1e-8 or not 0. < x < y < 1.
                or self.liquid.rhomass() < self.vapor.rhomass()*10):
            raise ValueError(f"failed to find two distinct equilibrium phases at {temperature}, "
                             f"{pressure}: {solution.message}")
        return np.array([x, y]), float(mismatch)


def generate(wheel):
    if (hashlib.sha256(wheel.read_bytes()).hexdigest() != WHEEL_HASH
            or cp.get_global_param_string("version") != "7.2.0"):
        raise ValueError("requires the pinned CoolProp 7.2.0 wheel")
    temperatures = list(range(94, 116))
    pressures = list(range(140000, 160001, 5000))
    eos = ReferenceEOS()
    rows = np.empty((len(temperatures), len(pressures), 2))
    max_mismatch = 0.
    for column, pressure in enumerate(pressures):
        guess = [.13, .87]
        for row, temperature in enumerate(temperatures):
            guess, mismatch = eos.coexistence(temperature, pressure, guess)
            rows[row, column] = guess
            max_mismatch = max(max_mismatch, mismatch)
    midpoint_error = np.zeros(2)
    for r, temperature in enumerate(temperatures[:-1]):
        for c, pressure in enumerate(pressures[:-1]):
            approximate = rows[r:r+2, c:c+2].mean(axis=(0, 1))
            exact, _ = eos.coexistence(temperature+.5, pressure+2500., approximate)
            midpoint_error = np.maximum(midpoint_error, abs(approximate-exact))
    validation = []
    for temperature, pressure, liquid, vapor in VLE_OBSERVATIONS:
        predicted, _ = eos.coexistence(temperature, pressure, (liquid, vapor))
        validation.append({"temperature_k": temperature, "pressure_pa": pressure,
                           "measured_n2": [liquid, vapor], "eos_n2": predicted.tolist()})
    errors = np.abs([np.subtract(point["measured_n2"], point["eos_n2"])
                     for point in validation]).max(axis=0)
    # A practical screening buffer. It is not a statistical confidence interval.
    buffer = float(errors[1] + midpoint_error[1] + .02)
    eos.at(eos.liquid, 92., 159100., .116, cp.iphase_liquid)
    density = eos.liquid.rhomass()
    return {
        "model": "p2310_ch4_n2_low_pressure_heos_reference_v1",
        "status": "REFERENCE_ONLY",
        "source": {"url": "https://github.com/CoolProp/CoolProp/tree/v7.2.0", "license": "MIT",
                   "version": "7.2.0", "wheel_sha256": WHEEL_HASH,
                   "git_revision": cp.get_global_param_string("gitrevision"), "backend": "HEOS",
                   "binary_departure_function": cp.get_mixture_binary_pair_data(
                       "74-82-8", "7727-37-9", "function")},
        "units": {"temperature": "K", "pressure": "Pa", "density": "kg/m^3"},
        "temperatures_k": temperatures, "pressures_pa": pressures,
        "columns": ["liquid_n2_mole_fraction", "vapor_n2_mole_fraction"],
        "rows": rows.round(10).tolist(),
        "validation": {
            "max_log_fugacity_residual": max_mismatch,
            "vle_source": "https://doi.org/10.1021/i160012a014",
            "vle_numeric_source": "https://srdata.nist.gov/solubility/IUPAC/SDS-10/SDS-10.pdf#page=413",
            "vle_observations": validation,
            "max_abs_n2_observation_residual": errors.tolist(),
            "max_abs_n2_midpoint_interpolation_error": midpoint_error.tolist(),
            "nitrogen_dew_screening_buffer": buffer,
            "density": {"status": "NOT_VALIDATED_FOR_LAKE_VOLUME",
                        "source": "https://trc.nist.gov/ThermoML/10.1016/j.fluid.2018.01.023.html",
                        "dataset_sha256": DENSITY_DATA_HASH,
                        "temperature_k": 92., "pressure_pa": 159100., "nitrogen_fraction": .116,
                        "measured_kg_m3": 451., "reported_expanded_uncertainty_kg_m3": .7,
                        "eos_kg_m3": density, "relative_error": abs(density/451.-1.)},
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(generate(args.wheel), indent=2, allow_nan=False) + "\n")
