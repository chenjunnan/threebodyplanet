"""Build padded terrain atlases from verified scans and the authored phase materials."""

from __future__ import annotations

import hashlib
import json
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


def scan_tile(source: Path, entry: dict, size: int):
    maps = []
    for channel in ("diffuse", "nor_gl", "arm"):
        descriptor = entry["files"][channel]
        path = source / entry["id"] / descriptor["name"]
        if hashlib.sha256(path.read_bytes()).hexdigest() != descriptor["sha256"]:
            raise ValueError(f"source hash mismatch for {path}")
        with Image.open(path) as image:
            resized = image.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
            maps.append(np.array(resized))
    normal = maps[1].astype(np.float32) / 127.5 - 1
    normal /= np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-6)
    maps[1] = np.rint((normal + 1) * 127.5).astype(np.uint8)
    # Silicates, soil and snow are dielectrics. Eliminate JPEG ringing on the zero metallic channel.
    maps[2][:, :, 2] = 0
    return maps


def ice_rock(size: int, ice, rock):
    v, u = np.mgrid[:size, :size] * (2 * np.pi / size)
    patch = (
        np.sin(3 * u + np.cos(v)) * np.cos(2 * v - u)
        + .38 * np.sin(7 * u + 4 * v) + .24 * np.cos(13 * u - 9 * v)
    )
    blend = np.clip((patch + .59) * 1.6, 0, 1)[..., None]
    result = [a * blend + b * (1 - blend) for a, b in zip(ice, rock, strict=True)]
    # Snow roughness stays high while the exposed crust retains specular response.
    result[2][:, :, 1] *= .91 - .26 * blend[:, :, 0]
    return [np.rint(x).astype(np.uint8) for x in result]


def atlases(directory: Path, materials, qualities, toktx: str, source: Path, scans: Path) -> dict:
    result = {}
    sources = json.loads(scans.read_text(encoding="utf-8"))["materials"]
    for quality, size in qualities.items():
        cell = size // 4
        padding = cell // 32
        resolution = cell - padding * 2
        maps = [Image.new("RGB", (size, size)) for _ in range(3)]
        sampled = {kind: scan_tile(source, entry, resolution) for kind, entry in sources.items()}
        sampled["permafrost"] = ice_rock(resolution, sampled["ice"], sampled["basalt"])
        for i, (name, _, color, roughness, seed) in enumerate(materials):
            data = sampled.get(name)
            if data is None:
                data = tile(resolution, name, color, roughness, seed)
            for atlas, channel in zip(maps, data, strict=True):
                gutter = ((padding, padding), (padding, padding), (0, 0))
                wrapped = np.pad(channel, gutter, mode="wrap")
                atlas.paste(Image.fromarray(wrapped), (i % 4 * cell, i // 4 * cell))
        for i, atlas in enumerate(maps):
            # Fill the unused cells so the final mips never pull in an uninitialized region.
            for empty in range(len(materials), 16):
                atlas.paste(atlas.crop((0, 0, cell, cell)), (empty % 4 * cell, empty // 4 * cell))
            name = ["color", "normal", "orm"][i]
            out = directory / f"surface-{quality}-{name}"
            atlas.save(out.with_suffix(".png"), compress_level=6)
            subprocess.run(
                [
                    toktx, "--t2", "--encode", "uastc", "--uastc_quality", "1", "--zcmp", "7",
                    "--threads", "1", "--genmipmap", "--assign_oetf", "linear",
                    str(out.with_suffix(".ktx2")), str(out.with_suffix(".png")),
                ],
                check=True,
            )
            if quality != "low":
                out.with_suffix(".png").unlink()
        result[quality] = {"size": size, "padding_px": padding}
    return result
