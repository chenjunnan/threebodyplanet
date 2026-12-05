"""Finite-volume inventory and phase solver for P2.3.8.

Fields are column inventories (mol/m² in each layer). This reduced model
takes resolved layer forcing and microphysics as inputs. A verified rate or
phase source must supply its own applicability bounds.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from math import isfinite

import numpy as np

from threebody.common.json import sha256_json

MODEL_ID = "integrated_environment_v2"
R_GAS = 8.31446261815324


@dataclass(frozen=True)
class Species:
    name: str
    molar_mass_kg_mol: float
    elements: dict[str, int]


@dataclass(frozen=True)
class PhaseLaw:
    """An equilibrium vapor pressure fit, with an explicit thermal domain."""

    species: str
    phase: str
    temperature_k: tuple[float, float]
    latent_heat_j_mol: float
    response_s: float
    sedimentation_m_s: float
    source_sha256: str
    # Callable takes a temperature array in kelvin and returns Pa.
    saturation_pressure_pa: Callable[[np.ndarray], np.ndarray]


@dataclass(frozen=True)
class Reaction:
    id: str
    # Net stoichiometry; positive products, negative reactants.
    stoichiometry: dict[str, int]
    # k = A exp(-activation_k / T) in SI concentration units.
    coefficient_si: float
    activation_k: float
    temperature_k: tuple[float, float]
    pressure_pa: tuple[float, float]
    heat_j_mol: float
    source_sha256: str


@dataclass(frozen=True)
class ParticleSource:
    """Finite erodible bed and suspended particles sharing a registered composition."""

    species: str
    friction_velocity_m_s: np.ndarray
    threshold_m_s: float
    entrainment_per_m: float
    settling_m_s: float
    source_sha256: str


@dataclass(frozen=True)
class Forcing:
    # Equal-area latitude rows sampled uniformly in sin(latitude).
    temperature_k: np.ndarray
    gravity_m_s2: np.ndarray
    heat_capacity_j_m2_k: np.ndarray
    # Face Courant rates, 1/s. East is periodic. North has a closed outer face.
    east_rate_s: np.ndarray
    north_rate_s: np.ndarray
    # Exchange with the next layer above, 1/s. Top face is closed.
    vertical_rate_s: np.ndarray


@dataclass
class Inventory:
    gas: np.ndarray
    condensate: np.ndarray
    deposited: np.ndarray
    heat_j_m2: np.ndarray
    time_s: float = 0.0


def _valid_hash(value):
    return len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _domain(bounds):
    return len(bounds) == 2 and all(isfinite(x) for x in bounds) and 0 <= bounds[0] < bounds[1]


class EnvironmentV2:
    """Advance a closed gas/cloud/surface inventory using externally supplied forcing."""

    def __init__(self, species, interfaces_m, phase_laws=(), reactions=()):
        self.species = tuple(species)
        self.names = {s.name: i for i, s in enumerate(self.species)}
        self.interfaces_m = np.asarray(interfaces_m, dtype=float)
        self.thickness = np.diff(self.interfaces_m)
        if (self.interfaces_m.ndim != 1 or self.interfaces_m.size < 3
                or self.interfaces_m[0] != 0 or not np.all(np.isfinite(self.interfaces_m))
                or np.any(self.thickness <= 0)):
            raise ValueError("layer interfaces must ascend from the surface")
        if not self.names or len(self.names) != len(self.species) or any(
            not isfinite(s.molar_mass_kg_mol) or s.molar_mass_kg_mol <= 0
            or not s.elements or any(type(v) is not int or v <= 0 for v in s.elements.values())
            for s in self.species
        ):
            raise ValueError("invalid species registry")
        self.masses = np.array([s.molar_mass_kg_mol for s in self.species])
        self.elements = tuple(sorted({e for s in self.species for e in s.elements}))
        self.atoms = np.array([[s.elements.get(e, 0) for e in self.elements] for s in self.species])
        self.phase_laws = tuple(phase_laws)
        self.reactions = tuple(reactions)
        self.stoichiometry = {}
        if len({law.species for law in self.phase_laws}) != len(self.phase_laws):
            raise ValueError("the current reservoir layout allows one condensed phase per species")
        for law in self.phase_laws:
            if (law.species not in self.names or law.phase not in {"liquid", "solid"}
                    or not _domain(law.temperature_k) or not callable(law.saturation_pressure_pa)
                    or not _valid_hash(law.source_sha256)
                    or not all(isfinite(x) and x > 0 for x in (
                        law.latent_heat_j_mol, law.response_s,
                    ))
                    or not isfinite(law.sedimentation_m_s) or law.sedimentation_m_s < 0):
                raise ValueError("unverified phase law")
        for reaction in self.reactions:
            if (reaction.id in self.stoichiometry or set(reaction.stoichiometry) - self.names.keys()
                    or not _valid_hash(reaction.source_sha256)
                    or not _domain(reaction.temperature_k) or not _domain(reaction.pressure_pa)
                    or not isfinite(reaction.coefficient_si) or reaction.coefficient_si <= 0
                    or not all(isfinite(x) for x in (reaction.activation_k, reaction.heat_j_mol))):
                raise ValueError("unverified reaction")
            if any(type(x) is not int for x in reaction.stoichiometry.values()):
                raise ValueError("reaction stoichiometry must be integer")
            vector = np.array([reaction.stoichiometry.get(s.name, 0) for s in self.species])
            if not (np.any(vector < 0) and np.any(vector > 0)) or np.any(vector @ self.atoms):
                raise ValueError("reaction violates element conservation")
            self.stoichiometry[reaction.id] = vector

    def initialize(self, gas_mol_m2, deposited_mol_m2=None):
        gas = np.array(gas_mol_m2, dtype=float)
        if (gas.ndim != 4 or min(gas.shape[:2]) < 2
                or gas.shape[2:] != (len(self.thickness), len(self.names))):
            raise ValueError("gas requires latitude × longitude × layer × species")
        shape = (*gas.shape[:2], len(self.names))
        surface = np.zeros(shape) if deposited_mol_m2 is None else np.array(deposited_mol_m2, float)
        if surface.shape != shape or any(
            np.any(x < 0) or not np.all(np.isfinite(x)) for x in (gas, surface)
        ):
            raise ValueError("initial inventory must be finite and nonnegative")
        return Inventory(gas, np.zeros_like(gas), surface, np.zeros(gas.shape[:3]))

    def budget(self, state):
        amounts = (state.gas.sum((0, 1, 2)) + state.condensate.sum((0, 1, 2))
                   + state.deposited.sum((0, 1)))
        return dict(zip(self.elements, (amounts @ self.atoms).tolist(), strict=True))

    def pressure(self, state, forcing):
        # Weight of the gas above the layer plus half the layer's gas weight.
        weight = (state.gas @ self.masses) * forcing.gravity_m_s2
        return np.cumsum(weight[..., ::-1], axis=-1)[..., ::-1] - weight / 2

    def _validate_forcing(self, state, forcing):
        shape = state.gas.shape[:3]
        for field in vars(forcing).values():
            if field.shape != shape or not np.all(np.isfinite(field)):
                raise ValueError("forcing must match the finite inventory grid")
        if (np.any(forcing.temperature_k <= 0) or np.any(forcing.gravity_m_s2 <= 0)
                or np.any(forcing.heat_capacity_j_m2_k <= 0)
                or np.any(forcing.north_rate_s[-1]) or np.any(forcing.vertical_rate_s[..., -1])
                or np.any(forcing.vertical_rate_s < 0)):
            raise ValueError("invalid thermal forcing or open boundary")

    @staticmethod
    def _exchange(field, forcing, dt):
        east = forcing.east_rate_s[..., None] * dt
        east_flux = east * np.where(east >= 0, field, np.roll(field, -1, axis=1))
        north = forcing.north_rate_s[:-1, ..., None] * dt
        north_flux = north * np.where(north >= 0, field[:-1], field[1:])
        vertical = forcing.vertical_rate_s[..., :-1, None] * dt
        vertical_flux = vertical * (field[..., :-1, :] - field[..., 1:, :])
        field += np.roll(east_flux, 1, axis=1) - east_flux
        field[:-1] -= north_flux
        field[1:] += north_flux
        field[..., :-1, :] -= vertical_flux
        field[..., 1:, :] += vertical_flux

    def _reaction(self, state, reaction, temperature, pressure, dt):
        low_t, high_t = reaction.temperature_k
        low_p, high_p = reaction.pressure_pa
        active = (temperature >= low_t) & (temperature <= high_t)
        active &= (pressure > 0) & (pressure >= low_p) & (pressure <= high_p)
        if not np.any(active):
            return None
        nu = self.stoichiometry[reaction.id]
        gas = state.gas[active]
        layer_depth = np.broadcast_to(self.thickness, pressure.shape)[active]
        reactants = nu < 0
        order = -nu[reactants]
        upper = np.min(gas[:, reactants] / order, axis=1)
        lower = np.zeros_like(upper)
        rate = reaction.coefficient_si * np.exp(-reaction.activation_k / temperature[active])
        # Backward Euler for one irreversible reaction extent. The residual
        # is monotonic throughout the feasible interval of all reactants.
        for _ in range(44):
            extent = (lower + upper) / 2
            remaining = gas[:, reactants] - extent[:, None] * order
            speed = rate * np.prod((remaining / layer_depth[:, None]) ** order, axis=1)
            positive = extent >= dt * layer_depth * speed
            upper = np.where(positive, extent, upper)
            lower = np.where(positive, lower, extent)
        extent = lower
        state.gas[active] += extent[:, None] * nu
        state.heat_j_m2[active] += extent * reaction.heat_j_mol
        return float(extent.sum())

    def _phase(self, state, law, forcing, temperature, pressure, dt):
        index = self.names[law.species]
        gas, cloud = state.gas[..., index], state.condensate[..., index]
        low, high = law.temperature_k
        active = (temperature >= low) & (temperature <= high) & (pressure > 0)
        if not np.any(active):
            return False
        initial = gas[active]
        t0 = temperature[active]
        thermal = law.latent_heat_j_mol / forcing.heat_capacity_j_m2_k[active]
        inert_moles = state.gas.sum(axis=-1)[active] - initial
        half_weight_per_mole = forcing.gravity_m_s2[active] * self.masses[index] / 2
        base_pressure = pressure[active] - initial * half_weight_per_mole
        available = initial + cloud[active]
        # Solve p_i = P*y_i with local gas weight and latent heating included.
        # Limit the feasible extent to the measured phase-curve domain.
        lo = np.maximum(0.0, initial - (high - t0) / thermal)
        hi = np.minimum(available, initial + (t0 - low) / thermal)

        def supersaturated(moles):
            trial_temperature = np.clip(t0 + (initial - moles) * thermal, low, high)
            saturated = np.asarray(law.saturation_pressure_pa(trial_temperature))
            if not np.all(np.isfinite(saturated)) or np.any(saturated <= 0):
                raise ValueError("phase data returned invalid saturation pressure")
            # Cross-multiply so a pure species with zero inventory is defined.
            return (base_pressure + moles * half_weight_per_mole) * moles > (
                saturated * (inert_moles + moles)
            )

        upper = hi.copy()
        upper_unsaturated = ~supersaturated(upper)
        for _ in range(44):
            mid = (lo + hi) / 2
            selector = supersaturated(mid)
            hi = np.where(selector, mid, hi)
            lo = np.where(selector, lo, mid)
        target = np.where(upper_unsaturated, upper, lo)
        transfer = (initial - target) * -np.expm1(-dt / law.response_s)
        gas[active] -= transfer
        cloud[active] += transfer
        state.heat_j_m2[active] += transfer * law.latent_heat_j_mol
        # Compute all face values before updating the layer inventories.
        sinking = cloud * -np.expm1(-dt * law.sedimentation_m_s / self.thickness)
        cloud -= sinking
        cloud[..., :-1] += sinking[..., 1:]
        state.deposited[..., index] += sinking[..., 0]
        return True

    def advance(self, state, forcing, elapsed_s, *, max_step_s, particles=None):
        """Return a new state and interval diagnostics. The prior state is untouched."""
        self._validate_forcing(state, forcing)
        if not all(isfinite(x) and x > 0 for x in (elapsed_s, max_step_s)):
            raise ValueError("time step must be positive and finite")
        # Every cell loses through at most two faces per axis.
        fastest = sum(float(np.max(np.abs(getattr(forcing, name)))) for name in (
            "east_rate_s", "north_rate_s", "vertical_rate_s",
        ))
        step_limit = min(max_step_s, .45 / fastest) if fastest else max_step_s
        steps = int(np.ceil(elapsed_s / step_limit))
        if steps > 1_000_000:
            raise ValueError("forcing requires too many finite-volume steps")
        dt = elapsed_s / steps
        result = Inventory(
            state.gas.copy(), state.condensate.copy(), state.deposited.copy(),
            state.heat_j_m2.copy(), state.time_s + elapsed_s,
        )
        before = self.budget(state)
        if particles is not None:
            if (particles.species not in self.names or not _valid_hash(particles.source_sha256)
                    or any(not isfinite(n) or n <= 0 for n in (
                        particles.threshold_m_s, particles.entrainment_per_m,
                        particles.settling_m_s,
                    )) or particles.friction_velocity_m_s.shape != state.gas.shape[:2]
                    or not np.all(np.isfinite(particles.friction_velocity_m_s))
                    or np.any(particles.friction_velocity_m_s < 0)
                    or any(law.species == particles.species for law in self.phase_laws)
                    or any(particles.species in reaction.stoichiometry
                           for reaction in self.reactions)):
                raise ValueError("invalid finite particle source")
            particle_index = self.names[particles.species]
            if np.any(state.gas[..., particle_index]):
                raise ValueError("inert particles must start in a solid reservoir")
            lift_rate = particles.entrainment_per_m * np.maximum(
                0, particles.friction_velocity_m_s - particles.threshold_m_s,
            )
            erosion_fraction = -np.expm1(-dt * lift_rate)
            settling_fraction = -np.expm1(-dt * particles.settling_m_s / self.thickness)
        lifted_mol = 0.0
        reaction_progress = {}
        phase_support = {}
        for _ in range(steps):
            for field in (result.gas, result.condensate, result.heat_j_m2[..., None]):
                self._exchange(field, forcing, dt)
            for reaction in self.reactions:
                progress = self._reaction(
                    result, reaction, forcing.temperature_k + result.heat_j_m2
                    / forcing.heat_capacity_j_m2_k, self.pressure(result, forcing), dt,
                )
                if progress is not None:
                    reaction_progress[reaction.id] = (
                        reaction_progress.get(reaction.id, 0) + progress
                    )
            for law in self.phase_laws:
                if self._phase(
                    result, law, forcing, forcing.temperature_k + result.heat_j_m2
                    / forcing.heat_capacity_j_m2_k, self.pressure(result, forcing), dt,
                ):
                    phase_support[law.species] = "PARAMETERIZED"
            if particles is not None:
                bed = result.deposited[..., particle_index]
                suspended = result.condensate[..., particle_index]
                # A vacuum column cannot lift particles. Samples from a dry
                # column remain distinct from missing friction velocity data.
                lifted = bed * erosion_fraction * (result.gas[..., 0, :].sum(axis=-1) > 0)
                bed -= lifted
                suspended[..., 0] += lifted
                sinking = suspended * settling_fraction
                suspended -= sinking
                suspended[..., :-1] += sinking[..., 1:]
                bed += sinking[..., 0]
                lifted_mol += float(lifted.sum())
            temperature = forcing.temperature_k + result.heat_j_m2 / forcing.heat_capacity_j_m2_k
            physical_fields = result.gas, result.condensate, result.deposited
            if (any(np.any(x < 0) or not np.all(np.isfinite(x)) for x in physical_fields)
                    or np.any(temperature <= 0) or not np.all(np.isfinite(temperature))):
                raise ValueError("inventory or thermal budget left the physical domain")
        after = self.budget(result)
        errors = {element: after[element] - value for element, value in before.items()}
        if any(abs(error) > abs(before[element]) * 1e-8 for element, error in errors.items()):
            raise ValueError("closed inventory failed element conservation")
        return result, {
            "model": MODEL_ID,
            "t_s": result.time_s,
            "substeps": steps,
            "element_error_mol_m2_sum": errors,
            "reaction_extent_mol_m2_sum": {
                r.id: reaction_progress.get(r.id) for r in self.reactions
            },
            "phase_support": {
                law.species: phase_support.get(law.species, "UNAVAILABLE")
                for law in self.phase_laws
            },
            "particle_lift_mol_m2_sum": lifted_mol if particles is not None else None,
            "source_sha256": sha256_json({
                "species": [vars(species) for species in self.species],
                "phase_laws": [{k: v for k, v in vars(law).items()
                                if k != "saturation_pressure_pa"} for law in self.phase_laws],
                "reactions": [vars(reaction) for reaction in self.reactions],
                "particle_source": None if particles is None else {
                    key: (value.tolist() if key == "friction_velocity_m_s" else value)
                    for key, value in vars(particles).items()
                },
            }),
        }
