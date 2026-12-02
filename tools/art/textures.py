"""Periodic, procedural PBR surface maps with no downloaded imagery."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
from PIL import Image


def tile(size: int, kind: str, color, roughness: float, seed: int):
    rng = np.random.default_rng(seed)
    v, u = np.mgrid[0:size, 0:size] * (2 * np.pi / size)
    rock = np.zeros_like(u)
    for amplitude, scale in [(1, 3), (0.65, 7), (0.38, 16), (0.19, 34), (0.11, 68)]:
        for _ in range(4):
            a, b = rng.integers(1, scale + 1, 2)
            rock += amplitude * np.cos(a * u + b * v + rng.uniform(0, 2 * np.pi)) / 4
    grain = rng.random(u.shape) - 0.5
    flow = np.sin(3 * u - 2 * v + rock * 2)
    band = np.sin(v * 14 + 1.1 * flow + rock * 0.7)
    crack = np.exp(-12 * np.abs(np.sin(3 * u + v + 1.1 * rock) * np.cos(u - v * 2 - rock * 0.72)))
    if kind == "strata":
        relief = 0.28 * rock + 0.66 * band + 0.1 * grain
    elif kind == "sand":
        relief = 0.20 * rock + 0.18 * np.sin(13 * v + 4 * u + rock * 1.5) + 0.2 * grain
    elif kind in {"fracture", "melt", "permafrost"}:
        relief = 0.52 * rock - 0.65 * crack + 0.1 * grain
    elif kind == "ice":
        relief = 0.18 * rock - 0.45 * crack + 0.04 * grain
    elif kind in {"basalt", "scree"}:
        chips = (
            np.maximum(0, np.sin(17 * u + 11 * v + 3 * rock) * np.cos(13 * v - 9 * u - 3 * rock))
            ** 4
        )
        relief = 0.48 * rock + 0.48 * chips + 0.15 * grain
    else:
        relief = 0.6 * rock + 0.14 * band + 0.16 * grain
    shade = np.clip(1 + relief * 0.40 + 0.08 * flow, 0.50, 1.46)
    base = np.clip(shade[..., None] * np.array(color), 0, 255)
    if kind == "melt":
        base += crack[..., None] * np.array([78, 20, 5])
    dx = (np.roll(relief, 1, axis=1) - np.roll(relief, -1, axis=1)) * 1.18
    dy = (np.roll(relief, 1, axis=0) - np.roll(relief, -1, axis=0)) * 1.18
    z = 1.0 / np.sqrt(1 + dx * dx + dy * dy)
    normal = np.stack((128 + 127 * dx * z, 128 + 127 * dy * z, 128 + 127 * z), axis=-1)
    ao = np.clip(0.66 + 0.62 * relief + 0.23, 0.38, 1.0)
    orm = (
        np.stack(
            (ao, np.clip(roughness + 0.21 * relief, 0.18, 1.0), np.full_like(ao, 0.02)), axis=-1
        )
        * 255
    )
    return [np.rint(np.clip(x, 0, 255)).astype(np.uint8) for x in [base, normal, orm]]


def atlases(directory: Path, materials, qualities, toktx: str) -> dict:
    result = {}
    for quality, size in qualities.items():
        cell = size // 4
        maps = [Image.new("RGB", (size, size)) for _ in range(3)]
        for i, (name, _, color, roughness, seed) in enumerate(materials):
            for atlas, data in zip(maps, tile(cell, name, color, roughness, seed), strict=True):
                atlas.paste(Image.fromarray(data), (i % 4 * cell, i // 4 * cell))
        for i, atlas in enumerate(maps):
            # Fill unused tiles so the mip tail never introduces a black border around the library.
            for empty in range(len(materials), 16):
                atlas.paste(atlas.crop((0, 0, cell, cell)), (empty % 4 * cell, empty // 4 * cell))
            name = ["color", "normal", "orm"][i]
            out = directory / f"surface-{quality}-{name}"
            atlas.save(out.with_suffix(".png"), compress_level=6)
            subprocess.run(
                [
                    toktx,
                    "--t2",
                    "--encode",
                    "uastc",
                    "--uastc_quality",
                    "1",
                    "--zcmp",
                    "7",
                    "--threads",
                    "2",
                    "--genmipmap",
                    "--assign_oetf",
                    "linear",
                    str(out.with_suffix(".ktx2")),
                    str(out.with_suffix(".png")),
                ],
                check=True,
            )
            if quality != "low":
                out.with_suffix(".png").unlink()
        result[quality] = {"size": size}
    return result
