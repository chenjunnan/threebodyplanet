"""Finite inventory in a single connected lake on a regional height grid."""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass

import numpy as np

from threebody.physics.environment.liquid_properties import liquid_level_m


@dataclass(frozen=True)
class LakeBasin:
    sill_m: float
    capacity_m3: float
    floor_m: np.ndarray
    area_m2: np.ndarray
    connected: np.ndarray

    def retain(self, volume_m3: float) -> LakeFill:
        """Return retained and discharged volumes on the same height datum."""
        if not math.isfinite(volume_m3) or volume_m3 < 0:
            raise ValueError("invalid lake inventory")
        retained = min(volume_m3, self.capacity_m3)
        level = liquid_level_m(self.floor_m[self.connected], self.area_m2[self.connected], retained)
        if level is not None:
            level = min(level, self.sill_m)
        wet = np.zeros(self.floor_m.shape, dtype=bool)
        if level is not None:
            wet = self.connected & (self.floor_m < level)
        return LakeFill(level, wet, retained, volume_m3 - retained)

    def retain_mass(self, mass_kg: float, density_kg_m3: float) -> LakeMassFill:
        """Fill from a finite homogeneous liquid inventory at a supplied density."""
        if not math.isfinite(mass_kg) or mass_kg < 0:
            raise ValueError("invalid lake mass")
        if not math.isfinite(density_kg_m3) or density_kg_m3 <= 0:
            raise ValueError("invalid liquid density")
        fill = self.retain(mass_kg / density_kg_m3)
        retained_kg = min(mass_kg, self.capacity_m3 * density_kg_m3)
        return LakeMassFill(fill, retained_kg, mass_kg - retained_kg)


@dataclass(frozen=True)
class LakeFill:
    level_m: float | None
    wet: np.ndarray
    retained_m3: float
    spilled_m3: float


@dataclass(frozen=True)
class LakeMassFill:
    fill: LakeFill
    retained_kg: float
    spilled_kg: float


def connected_lake_basin(elevation_m, area_m2, seed: tuple[int, int]) -> LakeBasin | None:
    """Bound a single depression at its first outlet to a lower cell or the grid edge.

    Cells have piecewise-flat heights and connect over shared faces. The caller
    must provide a patch sampled on an equal-datum surface. Water that leaves
    this depression is accounted as discharge for the downstream reservoir.
    """
    floor = np.array(elevation_m, dtype=float, copy=True)
    area = np.array(area_m2, dtype=float, copy=True)
    if (floor.ndim != 2 or min(floor.shape) < 3 or area.shape != floor.shape
            or not np.all(np.isfinite(floor)) or not np.all(np.isfinite(area))
            or np.any(area <= 0)):
        raise ValueError("invalid lake grid")
    rows, columns = floor.shape
    sy, sx = seed
    if not (0 < sy < rows - 1 and 0 < sx < columns - 1):
        raise ValueError("lake seed must lie inside the grid")
    if any(floor[ny, nx] < floor[sy, sx] for ny, nx in (
        (sy-1, sx), (sy+1, sx), (sy, sx-1), (sy, sx+1),
    )):
        raise ValueError("lake seed must be a local minimum")

    # Raise the connected water surface to the lowest available face sill.
    # Stop before any separate lower pocket begins to receive discharge.
    reaches = np.full(floor.shape, np.inf)
    reaches[seed] = floor[seed]
    pending = [(float(floor[seed]), sy, sx)]
    while pending:
        sill, y, x = heapq.heappop(pending)
        if sill != reaches[y, x]:
            continue
        if y in (0, rows-1) or x in (0, columns-1):
            break
        neighbors = ((y-1, x), (y+1, x), (y, x-1), (y, x+1))
        if any(floor[ny, nx] < sill <= reaches[ny, nx] for ny, nx in neighbors):
            break
        for ny, nx in neighbors:
            edge = max(sill, floor[ny, nx])
            if edge < reaches[ny, nx]:
                reaches[ny, nx] = edge
                heapq.heappush(pending, (edge, ny, nx))

    # Cells whose access requires reaching the spill height are outside the
    # undrained depression, even if they are individually below the sill.
    mask = reaches < sill
    capacity = float((np.maximum(0., sill - floor[mask]) * area[mask]).sum())
    if not capacity:
        return None
    for values in (floor, area, mask):
        values.setflags(write=False)
    return LakeBasin(sill, capacity, floor, area, mask)


def spill_receiver(source: LakeBasin) -> LakeBasin | None:
    """Find one bounded, initially empty depression across the first face sill.

    Reject forks, outlets to the grid boundary and nested pockets. Once both
    sides reach the sill, further filling requires a merged catchment model.
    """
    from scipy.ndimage import label

    floor = source.floor_m
    labels, _ = label(floor <= source.sill_m)  # four-connected, including flat saddles
    component = labels == labels[source.connected][0]
    if component[[0, -1], :].any() or component[:, [0, -1]].any():
        return None
    other = component & (floor < source.sill_m) & ~source.connected
    if not other.any():
        return None
    seed = np.unravel_index(np.argmin(np.where(other, floor, np.inf)), floor.shape)
    receiver = connected_lake_basin(floor, source.area_m2, seed)
    if (receiver is None or receiver.sill_m != source.sill_m
            or not np.array_equal(receiver.connected, other)):
        return None
    return receiver
