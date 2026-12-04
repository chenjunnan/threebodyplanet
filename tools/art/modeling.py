"""Blender geometry recipes for meter-scale equipment and terrain dressing."""

from __future__ import annotations

import importlib
import math
import random
from collections import defaultdict
from pathlib import Path

import bpy
from mathutils import Vector

bmesh = importlib.import_module("bmesh")


class Model:
    def __init__(self, lod: int):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.lod = lod
        self.groups = defaultdict(list)
        self.materials = {}
        self.pivot = None
        self.sockets = []

    def material(self, name, color, metal=0.0, rough=0.67, glow=0.0):
        value = bpy.data.materials.new(name)
        value.diffuse_color = (*color, 1.0)
        value.use_nodes = True
        shader = value.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = (*color, 1.0)
        shader.inputs["Metallic"].default_value = metal
        shader.inputs["Roughness"].default_value = rough
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = glow
        self.materials[name] = value

    def add(self, material, moving=False):
        obj = bpy.context.object
        obj.data.materials.append(self.materials[material])
        self.groups[material, moving].append(obj)
        return obj

    def box(self, location, dimensions, material, *, bevel=0.027, moving=False, angle=0.0):
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        obj = bpy.context.object
        obj.dimensions = dimensions
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        if self.lod < 2 and bevel:
            modifier = obj.modifiers.new("machined bevel", "BEVEL")
            modifier.width = min(dimensions) * bevel
            modifier.segments = 2 if self.lod == 0 else 1
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        obj.rotation_euler.z = angle
        return self.add(material, moving)

    def tube(
        self,
        location,
        radius,
        length,
        material,
        *,
        rotation=(0.0, 0.0, 0.0),
        moving=False,
        top_radius=None,
    ):
        bpy.ops.mesh.primitive_cone_add(
            vertices=(16, 10, 6)[self.lod],
            radius1=radius,
            radius2=radius if top_radius is None else top_radius,
            depth=length,
            location=location,
            rotation=rotation,
        )
        return self.add(material, moving)

    def cable(self, path, radius, material):
        if self.lod == 2:
            return
        spline_data = bpy.data.curves.new("routed hose", "CURVE")
        spline_data.dimensions = "3D"
        spline_data.resolution_u = 6
        spline_data.bevel_depth = radius
        spline_data.bevel_resolution = 1
        spline = spline_data.splines.new("BEZIER")
        spline.bezier_points.add(len(path) - 1)
        for point, coordinate in zip(spline.bezier_points, path, strict=True):
            point.co = coordinate
            point.handle_left_type = point.handle_right_type = "AUTO"
        obj = bpy.data.objects.new("hose", spline_data)
        bpy.context.collection.objects.link(obj)
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.convert(target="MESH")
        # Curves have a UV layer when generated as mesh. Map fallback uses an object-plane UV.
        mesh = bpy.context.object.data
        if not mesh.uv_layers:
            uv = mesh.uv_layers.new()
            for loop in mesh.loops:
                co = mesh.vertices[loop.vertex_index].co
                uv.data[loop.index].uv = (co.x, co.z)
        self.add(material)

    def socket(self, name, position):
        obj = bpy.data.objects.new(name, None)
        obj.location = position
        bpy.context.collection.objects.link(obj)
        self.sockets.append(name)
        return obj

    def animate(self, axis, angles):
        self.pivot = self.socket("socket_moving_head", self.pivot)
        bpy.context.scene.render.fps = 24
        for frame, value in zip((1, 29, 57), angles, strict=True):
            self.pivot.rotation_euler[axis] = value
            self.pivot.keyframe_insert(data_path="rotation_euler", frame=frame)
        self.pivot.animation_data.action.name = "device-cycle"
        bpy.context.scene.frame_set(1)

    def finish(self, path: Path):
        bounds = []
        for (material, moving), objects in self.groups.items():
            bpy.ops.object.select_all(action="DESELECT")
            for obj in objects:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = objects[0]
            if len(objects) > 1:
                bpy.ops.object.join()
            obj = bpy.context.object
            obj.name = ("moving-" if moving else "") + material
            if moving and isinstance(self.pivot, bpy.types.Object):
                obj.parent = self.pivot
                obj.matrix_parent_inverse = self.pivot.matrix_world.inverted()
            for co in obj.bound_box:
                p = obj.matrix_world @ Vector(co)
                bounds.append((p.x, p.z, -p.y))
        box = [[round(fn(p[i] for p in bounds), 5) for i in range(3)] for fn in [min, max]]
        bpy.ops.export_scene.gltf(
            filepath=str(path),
            export_format="GLB",
            export_texcoords=True,
            export_normals=True,
            export_vertex_color="ACTIVE",
            export_animations=True,
            export_apply=True,
        )
        return box, self.sockets


def industrial(model: Model, family: str, dimensions, code: int):  # noqa: PLR0915
    w, d, h = dimensions
    accent = (0.78, 0.31, 0.065) if code % 3 else (0.20, 0.37, 0.46)
    for args in [
        ("shell", (0.38, 0.39, 0.37), 0.28, 0.57),
        ("paint", accent, 0.17, 0.52),
        ("bare-metal", (0.14, 0.16, 0.19), 0.82, 0.32),
        ("elastomer", (0.029, 0.035, 0.038), 0.04, 0.95),
        ("screen-glass", (0.022, 0.12, 0.15), 0.52, 0.24, 0.12),
        ("status-glow", (0.035, 0.76, 0.64), 0.1, 0.40, 1.4),
        ("warning-mark", (0.91, 0.60, 0.22), 0.08, 0.65),
    ]:
        model.material(*args)
    box, pipe = model.box, model.tube
    box((0, 0, h * 0.05), (w * 0.96, d * 0.94, h * 0.1), "elastomer")
    if family == "thruster":
        box((0, 0, h * .51), (w * .48, d * .77, h * .78), "shell")
        box((0, -d * .41, h * .65), (w * .32, d * .20, h * .25), "paint")
        for side in [-1, 1]:
            x = side * w * .397
            box((x, 0, h * .60), (w * .19, d * .88, h * .61), "shell")
            pipe((x, -d * .11, h * .51), d * .23, h * .53, "bare-metal")
            pipe((x, -d * .11, h * .15), d * .26, h * .21, "bare-metal", top_radius=d * .18)
            pipe((x, -d * .11, h * .045), d * .15, h * .035, "elastomer")
            pipe((x + side * w * .08, -d * .20, h * .76), d * .13, h * .14,
                 "bare-metal", rotation=(0, math.pi / 2, 0), top_radius=d * .085)
            for j in range((8, 5, 3)[model.lod]):
                box((side * w * .16, -d * .475, (.29 + j * .04) * h),
                    (w * .13, d * .08, h * .015), "bare-metal")
            box((side * w * .11, -d * .54, h * .73), (w * .034, d * .035, h * .023), "status-glow")
            model.cable([(x, -d * .23, h * .44), (side * w * .30, -d * .48, h * .29),
                         (side * w * .17, -d * .52, h * .40)], d * .037, "elastomer")
    elif family in {"mast", "weather", "dish", "sign"}:
        box((0, 0, h * 0.13), (w * 0.68, d * 0.70, h * 0.19), "shell")
        for i in [-1, 1]:
            box((w * 0.34 * i, 0, h * 0.08), (w * 0.18, d * 0.95, h * 0.16), "paint")
        pipe((0, 0, h * 0.48), w * 0.064, h * 0.68, "bare-metal")
        pipe((0, 0, h * 0.36), w * 0.093, h * 0.13, "elastomer")
        model.pivot = (0, 0, h * 0.80)
        if family == "dish":
            pipe(
                (0, 0, h * 0.85),
                w * 0.37,
                h * 0.13,
                "shell",
                top_radius=w * 0.18,
                rotation=(0.64, 0, 0),
                moving=True,
            )
            pipe(
                (0, -d * 0.095, h * 0.92),
                w * 0.12,
                h * 0.11,
                "screen-glass",
                rotation=(0.64, 0, 0),
                moving=True,
            )
            for sign in [-1, 1]:
                box(
                    (sign * w * 0.20, 0, h * 0.785),
                    (w * 0.062, d * 0.40, h * 0.094),
                    "bare-metal",
                    moving=True,
                )
        elif family == "weather":
            box((0, 0, h * 0.87), (w * 0.72, d * 0.16, h * 0.052), "shell", moving=True)
            for sign in [-1, 1]:
                pipe(
                    (w * 0.32 * sign, d * 0.14 * sign, h * 0.91),
                    w * 0.094,
                    h * 0.11,
                    "paint",
                    moving=True,
                    top_radius=w * 0.046,
                )
            pipe((0, 0, h * 0.93), w * 0.022, h * 0.12, "bare-metal", moving=True)
        elif family == "sign":
            box((0, 0, h * 0.78), (w * 0.88, d * 0.17, h * 0.27), "warning-mark")
            for i in range(4 if model.lod < 2 else 2):
                box(
                    (w * (-0.32 + i * 0.18), -d * 0.097, h * 0.81),
                    (w * 0.09, d * 0.018, h * 0.18),
                    "elastomer",
                    angle=0.19,
                )
        else:
            box((0, 0, h * 0.79), (w * 0.52, d * 0.52, h * 0.19), "paint", moving=True)
            box(
                (0, -d * 0.272, h * 0.80),
                (w * 0.40, d * 0.03, h * 0.065),
                "status-glow",
                moving=True,
            )
            pipe((0, 0, h * 0.93), w * 0.035, h * 0.14, "bare-metal", moving=True)
        if family != "sign":
            model.animate(2, (0, 0.95, 0))
    elif family in {"scanner", "terminal", "lamp"}:
        box((0, 0, h * 0.50), (w * 0.88, d * 0.76, h * 0.74), "paint")
        box((0, -d * 0.21, h * 0.61), (w * 0.74, d * 0.40, h * 0.73), "bare-metal")
        box((0, -d * 0.423, h * 0.61), (w * 0.56, d * 0.024, h * 0.49), "screen-glass")
        for index in range(5 if model.lod < 2 else 2):
            box(
                (w * (-0.20 + index * 0.082), -d * 0.449, h * 0.62),
                (w * 0.040, d * 0.018, h * (0.22 + (index % 3) * 0.038)),
                "status-glow",
            )
        for sign in [-1, 1]:
            box((sign * w * 0.444, d * 0.05, h * 0.40), (w * 0.11, d * 0.50, h * 0.54), "elastomer")
            box((sign * w * 0.391, -d * 0.417, h * 0.59), (w * 0.055, d * 0.11, h * 0.66), "shell")
            for k in range((7, 5, 2)[model.lod]):
                box(
                    (sign * w * 0.494, d * 0.115, h * (0.27 + k * 0.058)),
                    (w * 0.028, d * 0.42, h * 0.023),
                    "bare-metal",
                )
        if family == "scanner":
            box((0, d * 0.47, h * 0.26), (w * 0.4, d * 0.29, h * 0.23), "elastomer")
            box((0, d * 0.57, h * 0.38), (w * 0.33, d * 0.085, h * 0.058), "warning-mark")
            pipe((-w * 0.35, d * 0.022, h * 0.89), w * 0.065, h * 0.078, "bare-metal")
            pipe((w * 0.36, d * 0.032, h * 0.90), w * 0.072, h * 0.075, "warning-mark")
            model.cable(
                [
                    (-w * 0.29, d * 0.32, h * 0.78),
                    (-w * 0.45, d * 0.41, h * 0.63),
                    (-w * 0.32, d * 0.36, h * 0.36),
                ],
                w * 0.025,
                "elastomer",
            )
        if family != "terminal":
            model.pivot = (0, d * 0.26, h * 0.70)
            pipe(
                (0, d * 0.31, h * 0.72),
                w * 0.22,
                d * 0.11,
                "bare-metal",
                rotation=(math.pi / 2, 0, 0),
                moving=True,
            )
            pipe(
                (0, d * 0.376, h * 0.72),
                w * 0.16,
                d * 0.055,
                "status-glow",
                rotation=(math.pi / 2, 0, 0),
                moving=True,
            )
            model.animate(0, (0, -0.61, 0))
        model.socket("socket_grip", (0, 0, h * 0.20))
    elif family == "canister":
        pipe((0, 0, h * 0.47), w * 0.46, h * 0.84, "shell")
        for z in [h * 0.19, h * 0.71]:
            pipe((0, 0, z), w * 0.49, h * 0.10, "paint")
        pipe((0, 0, h * 0.94), w * 0.17, h * 0.13, "bare-metal")
    elif family in {"pack", "tank-bank"}:
        box((0, d * 0.12, h * 0.48), (w * 0.85, d * 0.66, h * 0.85), "shell")
        for sign in [-1, 1]:
            pipe((w * 0.38 * sign, -d * 0.19, h * 0.49), w * 0.118, h * 0.86, "paint")
            pipe((w * 0.38 * sign, -d * 0.19, h * 0.86), w * 0.08, h * 0.11, "bare-metal")
            model.cable(
                [
                    (w * 0.38 * sign, -d * 0.2, h * 0.9),
                    (w * 0.41 * sign, d * 0.19, h * 0.99),
                    (w * 0.16 * sign, d * 0.38, h * 0.77),
                ],
                w * 0.028,
                "elastomer",
            )
        box((0, -d * 0.39, h * 0.6), (w * 0.35, d * 0.08, h * 0.52), "bare-metal")
        for index in range(5 if model.lod < 2 else 2):
            box(
                (0, -d * 0.45, h * (0.42 + index * 0.073)), (w * 0.32, d * 0.05, h * 0.028), "shell"
            )
    elif family in {"drill", "sample-rack", "probe"}:
        box((0, 0, h * 0.34), (w * 0.71, d * 0.72, h * 0.43), "paint")
        for sign in [-1, 1]:
            box((sign * w * 0.42, 0, h * 0.15), (w * 0.16, d * 0.9, h * 0.25), "bare-metal")
            box((sign * w * 0.32, d * 0.11, h * 0.65), (w * 0.13, d * 0.18, h * 0.69), "shell")
        box((0, d * 0.12, h * 0.89), (w * 0.74, d * 0.22, h * 0.13), "bare-metal")
        model.pivot = (0, d * 0.15, h * 0.76)
        if family == "probe":
            box(
                (w * 0.17, -d * 0.07, h * 0.65),
                (w * 0.42, d * 0.55, h * 0.12),
                "screen-glass",
                moving=True,
                angle=0.57,
            )
            pipe(
                (-w * 0.21, d * 0.15, h * 0.85),
                w * 0.029,
                h * 0.28,
                "bare-metal",
                moving=True,
                rotation=(0.4, 0, 0.4),
            )
        else:
            pipe((0, 0, h * 0.57), w * 0.12, h * 0.45, "bare-metal", moving=True)
            pipe(
                (0, 0, h * 0.34),
                w * 0.089,
                h * 0.22,
                "warning-mark",
                top_radius=w * 0.043,
                moving=True,
            )
            pipe((0, 0, h * 0.75), w * 0.17, h * 0.091, "status-glow", moving=True)
        model.animate(2, (0, 1.45, 0))
    elif family in {"shelter", "locker", "bench", "deck"}:
        if family == "deck":
            box((0, 0, h * 0.43), (w, d, h * 0.70), "bare-metal")
            for sign in [-1, 1]:
                for x, y, dx, dy in [
                    (w * 0.42 * sign, 0, w * 0.03, d * 0.9),
                    (0, d * 0.42 * sign, w * 0.9, d * 0.03),
                ]:
                    box((x, y, h * 0.81), (dx, dy, h * 0.08), "warning-mark")
        else:
            box((0, 0, h * 0.45), (w * 0.90, d * 0.92, h * 0.82), "shell")
            box((0, 0, h * 0.90), (w * 0.98, d * 0.98, h * 0.16), "bare-metal")
            for sign in [-1, 1]:
                box((sign * w * 0.445, 0, h * 0.53), (w * 0.102, d * 0.94, h * 0.86), "paint")
            if family == "shelter":
                box((0, -d * 0.49, h * 0.44), (w * 0.35, d * 0.07, h * 0.77), "bare-metal")
                box((0, -d * 0.53, h * 0.55), (w * 0.24, d * 0.016, h * 0.11), "screen-glass")
                for sign in [-1, 1]:
                    box(
                        (sign * w * 0.306, -d * 0.49, h * 0.64),
                        (w * 0.22, d * 0.04, h * 0.26),
                        "screen-glass",
                    )
                    box(
                        (sign * w * 0.202, -d * 0.54, h * 0.46),
                        (w * 0.013, d * 0.028, h * 0.55),
                        "status-glow",
                    )
            elif family == "locker":
                for sign in [-1, 1]:
                    box(
                        (sign * w * 0.25, -d * 0.47, h * 0.46),
                        (w * 0.43, d * 0.045, h * 0.79),
                        "paint",
                    )
                    box(
                        (sign * w * 0.075, -d * 0.52, h * 0.52),
                        (w * 0.03, d * 0.055, h * 0.18),
                        "bare-metal",
                    )
            elif family == "bench":
                box((0, -d * 0.31, h * 0.57), (w * 0.75, d * 0.38, h * 0.34), "elastomer")
                box((0, -d * 0.48, h * 0.30), (w * 0.75, d * 0.09, h * 0.17), "bare-metal")
    else:
        box((0, 0, h * 0.46), (w * 0.90, d * 0.89, h * 0.82), "shell")
        for sign in [-1, 1]:
            box((sign * w * 0.369, 0, h * 0.5), (w * 0.164, d * 0.93, h * 0.96), "paint")
        box((0, 0, h * 0.90), (w * 0.83, d * 0.81, h * 0.13), "bare-metal")
        model.pivot = (0, d * 0.36, h * 0.82)
        box((0, -d * 0.421, h * 0.65), (w * 0.58, d * 0.068, h * 0.29), "bare-metal", moving=True)
        box(
            (-w * 0.064, -d * 0.467, h * 0.65),
            (w * 0.30, d * 0.025, h * 0.14),
            "screen-glass",
            moving=True,
        )
        pipe(
            (w * 0.17, -d * 0.484, h * 0.65),
            w * 0.047,
            d * 0.076,
            "status-glow",
            rotation=(math.pi / 2, 0, 0),
            moving=True,
        )
        if family == "power":
            model.animate(0, (0, -0.72, 0))
            for i in range(5 if model.lod < 2 else 2):
                box(
                    (0, d * 0.46, h * (0.24 + i * 0.114)),
                    (w * 0.55, d * 0.05, h * 0.039),
                    "elastomer",
                )
        elif family == "case":
            model.animate(0, (0, -0.49, 0))
    if model.lod < 2 and h > 0.11 and family != "deck":
        for sign in [-1, 1]:
            for side in [-1, 1]:
                pipe(
                    (sign * w * 0.356, -d * 0.47, h * (0.15 + 0.32 * (side + 1))),
                    min(w, h) * 0.022,
                    d * 0.082,
                    "bare-metal",
                    rotation=(math.pi / 2, 0, 0),
                )
        if h > 0.6:
            for i in range(3):
                box(
                    (w * (-0.21 + i * 0.084), -d * 0.493, h * 0.19),
                    (w * 0.05, d * 0.014, h * 0.077),
                    "warning-mark",
                    angle=0.16,
                )
            # Stamped identification is geometry, so it remains crisp at a grazing angle.
            label = bpy.data.curves.new("identification", "FONT")
            label.body = f"X-{code}"
            label.size = w * 0.086
            label.extrude = w * 0.0007
            label_obj = bpy.data.objects.new("identification", label)
            bpy.context.collection.objects.link(label_obj)
            bpy.ops.object.select_all(action="DESELECT")
            label_obj.location = (-w * 0.20, -d * 0.51, h * 0.25)
            label_obj.rotation_euler.x = math.pi / 2
            label_obj.select_set(True)
            bpy.context.view_layer.objects.active = label_obj
            bpy.ops.object.convert(target="MESH")
            model.add("warning-mark")
    model.socket("socket_mount", (0, 0, h * 0.12))
    model.socket("socket_control", (0, -d * 0.50, h * 0.65))


def geology(model: Model, family: str, size, seed: int):
    tint = (0.31, 0.24, 0.19) if seed % 3 else (0.22, 0.21, 0.2)
    if family == "ice":
        tint = (0.36, 0.55, 0.66)
    elif family == "crystal":
        tint = [(0.55, 0.27, 0.075), (0.34, 0.20, 0.59), (0.24, 0.53, 0.60)][seed % 3]
    model.material(
        "geology",
        tint,
        0.22 if family == "crystal" else 0.02,
        0.32 if family in {"ice", "crystal"} else 0.86,
    )
    material = model.materials["geology"]
    count = (
        (11, 7, 4)[model.lod]
        if family == "gravel"
        else (4, 3, 2)[model.lod]
        if family == "crystal"
        else 1
    )
    for i in range(count):
        rng = random.Random(seed * 1021 + i)
        w, d, h = size
        if count > 1:
            w, d, h = (
                w * rng.uniform(0.18, 0.43),
                d * rng.uniform(0.18, 0.43),
                h * rng.uniform(0.45, 1.0),
            )
        origin = (
            (rng.uniform(-0.34, 0.34) * size[0], rng.uniform(-0.35, 0.35) * size[1])
            if count > 1
            else (0.0, 0.0)
        )
        formation = family in {"scarp", "split", "needle", "joint"}
        layered = family in {"slab", "fold"} or formation
        shaped = family in {"ridge", "rounded", "wedge"}
        large = layered or shaped or family == "boulder"
        sides = (13, 8, 6)[model.lod] if large else (7, 6, 5)[model.lod]
        levels = (6, 4, 3)[model.lod] if large else (4, 3, 3)[model.lod]
        if formation:
            sides = (64, 32, 14)[model.lod]
            levels = (36, 19, 9)[model.lod]
        positions = []
        phase = rng.random() * math.tau
        grain_axis = rng.random() * math.tau
        shear = rng.uniform(-.10, .10) if layered else rng.uniform(-.26, .26)
        for layer in range(levels):
            t = layer / (levels - 1)
            if formation:
                ledge = .058 * math.sin(t * 69 + phase) + .085 * math.sin(t * 26 + phase)
                taper = {"scarp": .35, "split": .49, "needle": .93, "joint": .46}[family]
                profile = (1 + ledge) * (1 - taper * t**1.45) + .15 * (1 - t)**8
                if family == "scarp":
                    profile -= .09 * math.tanh((t - .56) * 27) + .065 * math.tanh((t - .78) * 30)
            elif layered:
                ledge = .074 * math.sin(t * 18 + phase) + .069 * math.sin(t * 8 + phase)
                profile = (.96 + ledge) * (1.0 - 0.31 * t)
            elif family == "rounded":
                profile = math.sqrt(1.0 - ((t - .27) / .79) ** 2)
            elif family == "ridge":
                profile = (0.80 + 0.24 * math.sin(math.pi * t)) * (1.0 - .55 * t**2)
            elif family == "wedge":
                profile = (0.85 + 0.18 * math.sin(math.pi * t)) * (1.0 - .37 * t**2)
            elif family in {"column", "crystal", "ice"}:
                profile = 1.0 - 0.80 * t**2.5
            else:
                profile = 0.48 + 0.52 * math.sin(math.pi * (0.13 + 0.83 * t))
            for j in range(sides):
                ang = phase + j * math.tau / sides
                noise = 1 + .16 * math.cos(3 * ang + grain_axis) + .09 * math.sin(5 * ang)
                across = math.cos(ang - grain_axis)
                if large or family == "column":
                    # Facet along the same fracture direction in all three LODs.
                    noise *= 1 - .19 * max(0, across) ** 6
                height = t * .88 + .01 + .038 * math.sin(2 * ang + phase) + .09 * math.cos(ang) * t
                if family in {"wedge", "fold"}:
                    height = t * (.73 + .23 * across) + .035 * math.sin(3 * ang + phase)
                elif shaped:
                    height = t * (.75 + .07 * across) + .027 * math.sin(3 * ang + phase)
                if formation:
                    seam = max(0, math.cos(ang * 5 + phase + .6 * t))**8
                    grain = math.sin(ang * 29 - t * 19) * math.sin(ang * 23 + t * 43)
                    noise *= 1 - seam * .17 + grain * .042
                    if family == "split":
                        noise *= 1 - .33 * max(0, math.cos(2 * (ang - .16 * t)))**14 * t
                    if family == "joint":
                        noise *= 1 + .13 * math.cos(6 * ang)
                    broken_edge = .021 if family == "needle" else .064
                    height += broken_edge * t * math.sin(ang * 3 + grain_axis)
                    shear = -.38 if family == "needle" else .10
                positions.append(
                    (
                        origin[0]
                        + math.cos(ang) * w * 0.5 * profile * noise
                        + w * (t - 0.45) * shear,
                        origin[1]
                        + math.sin(ang) * d * 0.5 * profile * noise
                        + d * (t - 0.39) * 0.14,
                        h * height,
                    )
                )
        if family == "rounded":
            positions.extend([
                (w * .10, -d * .10, h * .95),
                (-w * .13, d * .13, h * .86),
            ])
        elif family == "ridge":
            # The crest stands above broad, offset shoulders on either side.
            positions.extend([
                (-w * .27, d * .06, h * .85),
                (w * .09, d * .09, h),
                (w * .27, -d * .12, h * .91),
            ])
        mesh = bpy.data.meshes.new("fracture rings")
        if layered:
            # Deliberately retain alternating ledge rings instead of convexifying the layers.
            faces = []
            for level in range(levels - 1):
                for j in range(sides):
                    a, b = level * sides + j, level * sides + (j + 1) % sides
                    faces.extend([(a, b, b + sides), (a, b + sides, a + sides)])
            last = (levels - 1) * sides
            faces.append(tuple(reversed(range(sides))))
            if formation:
                crown = len(positions)
                crown_height = h * (1 if family == "needle" else .88)
                positions.append((w * (shear * .55 + .04), d * .10, crown_height))
                faces.extend((last + j, last + (j + 1) % sides, crown) for j in range(sides))
            elif family == "fold":
                crown = len(positions)
                positions.append((w * .13, -d * .14, h * .83))
                faces.extend((last + j, last + (j + 1) % sides, crown) for j in range(sides))
            else:
                faces.append(tuple(range(last, levels * sides)))
            mesh.from_pydata(positions, [], faces)
        else:
            bm = bmesh.new()
            points = [bm.verts.new(co) for co in positions]
            result = bmesh.ops.convex_hull(bm, input=points, use_existing_faces=False)
            for vert in result["geom_interior"] + result["geom_unused"]:
                if isinstance(vert, bmesh.types.BMVert) and vert.is_valid:
                    bm.verts.remove(vert)
            bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
            bm.to_mesh(mesh)
            bm.free()
        mesh.uv_layers.new(name="fracture projection")
        mesh.color_attributes.new(name="weathered", type="FLOAT_COLOR", domain="CORNER")
        # Allocate all CustomData layers before looking up their backing arrays.
        uv_data = [0.0] * (2 * len(mesh.loops))
        rgba_data = [0.0] * (4 * len(mesh.loops))
        diameter = max(size)
        for face in mesh.polygons:
            axes = sorted(range(3), key=lambda a: abs(face.normal[a]))[:2]
            tint_factor = 0.87 + 0.13 * max(0.0, face.normal.z)
            for loop_index in face.loop_indices:
                co = mesh.vertices[mesh.loops[loop_index].vertex_index].co
                offset = 2 * loop_index
                uv_data[offset : offset + 2] = [co[axes[0]] / diameter, co[axes[1]] / diameter]
                decay = 0.76 + 0.24 * max(0.0, min(1.0, co.z / size[2]))
                offset = 4 * loop_index
                rgba_data[offset : offset + 4] = [tint_factor * decay] * 3 + [1.0]
        mesh.uv_layers["fracture projection"].data.foreach_set("uv", uv_data)
        mesh.color_attributes["weathered"].data.foreach_set("color", rgba_data)
        mesh.materials.append(material)
        obj = bpy.data.objects.new(f"fracture-{i}", mesh)
        bpy.context.collection.objects.link(obj)
        if model.lod < 2 and (large or family == "column") and not formation:
            bevel = obj.modifiers.new("fracture edge bevel", "BEVEL")
            bevel.width = min(w, d, h) * .041
            bevel.segments = 2 if model.lod == 0 else 1
            bevel.limit_method = "ANGLE"
            bevel.angle_limit = math.radians(29)
            bevel.harden_normals = True
        model.groups["geology", False].append(obj)
