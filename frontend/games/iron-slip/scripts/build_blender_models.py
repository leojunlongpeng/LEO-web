import os
import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(SCRIPT_DIR)
MODELS_DIR = os.path.join(BASE_DIR, "assets", "models")
BLEND_DIR = os.path.join(BASE_DIR, "assets", "blend")
PREVIEWS_DIR = os.path.join(BASE_DIR, "assets", "previews")

for d in (MODELS_DIR, BLEND_DIR, PREVIEWS_DIR):
    os.makedirs(d, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_bsdf(bsdf, names, value):
    if isinstance(names, str):
        names = [names]
    for n in names:
        if n in bsdf.inputs:
            bsdf.inputs[n].default_value = value
            return


def make_material(name, base_color, roughness=0.5, metallic=0.0, coat=0.0, coat_rough=0.1, sss=0.0, ior=1.45, alpha=1.0, transmission=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf:
        set_bsdf(bsdf, "Base Color", (*base_color, 1.0))
        set_bsdf(bsdf, "Roughness", roughness)
        set_bsdf(bsdf, "Metallic", metallic)
        set_bsdf(bsdf, ["Coat Weight", "Clearcoat"], coat)
        set_bsdf(bsdf, ["Coat Roughness", "Clearcoat Roughness"], coat_rough)
        set_bsdf(bsdf, ["Subsurface Weight", "Subsurface"], sss)
        set_bsdf(bsdf, "IOR", ior)
        set_bsdf(bsdf, "Alpha", alpha)
        set_bsdf(bsdf, ["Transmission Weight", "Transmission"], transmission)
    if alpha < 1.0 or transmission > 0.0:
        if hasattr(mat, "blend_method"):
            mat.blend_method = 'BLEND'
    return mat


def make_iris_material():
    mat = make_material("Eye_Iris", (0.14, 0.22, 0.30), roughness=0.22, coat=0.15)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = 'SPHERICAL'
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (-0.5, -0.5, 0.0)
    mapping.inputs["Scale"].default_value = (2.2, 2.2, 2.2)
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.22
    ramp.color_ramp.elements[0].color = (0.02, 0.02, 0.02, 1.0)
    e1 = ramp.color_ramp.elements.new(0.45)
    e1.color = (0.12, 0.24, 0.36, 1.0)
    ramp.color_ramp.elements[1].position = 0.85
    ramp.color_ramp.elements[1].color = (0.86, 0.84, 0.80, 1.0)
    nt.links.new(tex_coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], grad.inputs["Vector"])
    nt.links.new(grad.outputs["Fac"], ramp.inputs["Fac"])
    if bsdf:
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def set_smooth(obj):
    if obj.type != 'MESH':
        return
    mesh = obj.data
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()


def add_subsurf(obj, levels=2):
    mod = obj.modifiers.new("Subsurf", 'SUBSURF')
    mod.levels = min(levels, 2)
    mod.render_levels = levels
    return mod


def create_loft_limb(name, rings, segments=24, cap_ends=True, mat=None):
    """Create a smooth lofted organic mesh from a list of (center_vec, rx, ry, twist_deg, y_bias) rings."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    ring_verts = []
    for cx, cy, cz, rx, ry in rings:
        verts = []
        for i in range(segments):
            ang = 2.0 * math.pi * i / segments
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            vz = cz
            verts.append(bm.verts.new((vx, vy, vz)))
        ring_verts.append(verts)

    for r in range(len(ring_verts) - 1):
        r0 = ring_verts[r]
        r1 = ring_verts[r + 1]
        for i in range(segments):
            ni = (i + 1) % segments
            bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))

    if cap_ends:
        bm.faces.new(list(reversed(ring_verts[0])))
        bm.faces.new(ring_verts[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def create_tube_between(name, p0, p1, radii, segments=20, mat=None):
    p0 = Vector(p0)
    p1 = Vector(p1)
    axis = (p1 - p0)
    length = axis.length
    if length < 1e-5:
        axis = Vector((0, 0, 1))
        length = 0.01
    z_dir = axis.normalized()
    up = Vector((0, 1, 0)) if abs(z_dir.y) < 0.9 else Vector((1, 0, 0))
    x_dir = up.cross(z_dir).normalized()
    y_dir = z_dir.cross(x_dir).normalized()

    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rings = []
    n = len(radii)
    for k, (t, rx, ry) in enumerate(radii):
        c = p0.lerp(p1, t)
        verts = []
        for i in range(segments):
            ang = 2.0 * math.pi * i / segments
            pt = c + x_dir * (math.cos(ang) * rx) + y_dir * (math.sin(ang) * ry)
            verts.append(bm.verts.new(pt))
        rings.append(verts)
    for r in range(n - 1):
        for i in range(segments):
            ni = (i + 1) % segments
            bm.faces.new((rings[r][i], rings[r][ni], rings[r + 1][ni], rings[r + 1][i]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def create_sphere(name, location, scale, mat, segments=32, rings=24):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=1.0, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if mat:
        obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_box_uv(obj):
    if obj.type != 'MESH':
        return
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active.data
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (co.x * 2.0 + 0.5, co.y * 2.0 + 0.5)
            elif ax >= ay:
                uv_layer[li].uv = (co.y * 2.0 + 0.5, co.z * 2.0)
            else:
                uv_layer[li].uv = (co.x * 2.0 + 0.5, co.z * 2.0)


def build_opponent_scene():
    clear_scene()

    # Materials (exact requested names)
    m_skin = make_material("Skin_SSS", (0.58, 0.36, 0.25), roughness=0.42, coat=0.22, coat_rough=0.18, sss=0.32, ior=1.39)
    m_iris = make_iris_material()
    m_cornea = make_material("Eye_Cornea", (1.0, 1.0, 1.0), roughness=0.02, coat=1.0, coat_rough=0.02, ior=1.40, alpha=0.28, transmission=0.92)
    m_shorts = make_material("Shorts_Satin", (0.04, 0.11, 0.30), roughness=0.28, metallic=0.18, coat=0.35, coat_rough=0.22)
    m_gold = make_material("Shorts_Satin", (0.78, 0.58, 0.18), roughness=0.26, metallic=0.82)
    m_gloves = make_material("Gloves_Leather", (0.08, 0.08, 0.09), roughness=0.30, metallic=0.05, coat=0.55, coat_rough=0.18)
    m_wraps = make_material("Wraps_Cotton", (0.86, 0.85, 0.81), roughness=0.88)
    m_boots = make_material("Boots_Leather", (0.07, 0.07, 0.08), roughness=0.38, coat=0.25, coat_rough=0.28)
    m_mouthguard = make_material("Mouthguard", (0.90, 0.94, 0.96), roughness=0.22, coat=0.6)
    m_hair = make_material("Skin_SSS", (0.14, 0.10, 0.08), roughness=0.72, sss=0.05)

    # Note: In Blender Z is up, +Y or +X can be forward. We build facing -Y (or +Y) and export glTF Y-up.
    # For consistent preview + glTF (+Z forward in glTF corresponds to -Y in Blender's default +Y-up glTF export).
    # We'll build facing -Y so glTF export faces +Z directly!

    parts = []  # list of (obj, bone_name)

    # --- Torso (from hips Z=0.88 to neck base Z=1.48) ---
    torso_rings = [
        (0.0,  0.00, 0.86, 0.172, 0.122),  # hips
        (0.0,  0.00, 0.96, 0.160, 0.114),  # waist lower
        (0.0,  0.00, 1.07, 0.156, 0.112),  # waist / abs
        (0.0, -0.01, 1.18, 0.174, 0.124),  # ribcage lower
        (0.0, -0.015,1.29, 0.198, 0.136),  # lats / chest lower
        (0.0, -0.02, 1.38, 0.212, 0.138),  # pectorals
        (0.0, -0.01, 1.44, 0.185, 0.118),  # collarbone / traps
        (0.0,  0.00, 1.49, 0.082, 0.078),  # neck base
    ]
    torso = create_loft_limb("Opp_Torso", torso_rings, segments=32, mat=m_skin)
    add_subsurf(torso, 2)
    parts.append((torso, "Chest"))

    # Sculpted pectoral & abs definition forms (merged subtly into silhouette)
    for sx in (-1, 1):
        pec = create_sphere(f"Opp_Pec_{'L' if sx > 0 else 'R'}", (sx * 0.082, -0.095, 1.335), (0.088, 0.056, 0.068), m_skin, 24, 16)
        add_subsurf(pec, 1)
        parts.append((pec, "Chest"))

        trap = create_sphere(f"Opp_Trap_{'L' if sx > 0 else 'R'}", (sx * 0.118, 0.025, 1.445), (0.092, 0.068, 0.052), m_skin, 20, 14)
        add_subsurf(trap, 1)
        parts.append((trap, "Chest"))

    for row in range(3):
        rz = 1.21 - row * 0.068
        for sx in (-1, 1):
            ab = create_sphere(f"Opp_Ab_{row}_{'L' if sx > 0 else 'R'}", (sx * 0.042, -0.102, rz), (0.042, 0.028, 0.032), m_skin, 16, 12)
            parts.append((ab, "Spine"))

    # --- Neck & Head (top of head ~1.82m) ---
    neck_rings = [
        (0.0,  0.00, 1.46, 0.068, 0.068),
        (0.0,  0.00, 1.52, 0.060, 0.062),
        (0.0, -0.005,1.57, 0.058, 0.060),
    ]
    neck = create_loft_limb("Opp_Neck", neck_rings, segments=24, mat=m_skin)
    add_subsurf(neck, 1)
    parts.append((neck, "Neck"))

    head = create_sphere("Opp_Head", (0.0, -0.01, 1.69), (0.098, 0.112, 0.128), m_skin, 36, 28)
    add_subsurf(head, 2)
    parts.append((head, "Head"))

    # Buzzcut scalp cap
    scalp = create_sphere("Opp_Scalp", (0.0, 0.005, 1.725), (0.096, 0.108, 0.098), m_hair, 28, 20)
    parts.append((scalp, "Head"))

    # Jaw & chin, brow ridge, nose, ears, mouthguard
    jaw = create_sphere("Opp_Jaw", (0.0, -0.058, 1.608), (0.066, 0.058, 0.048), m_skin, 24, 16)
    parts.append((jaw, "Head"))

    brow = create_sphere("Opp_Brow", (0.0, -0.102, 1.716), (0.068, 0.022, 0.016), m_skin, 20, 12)
    parts.append((brow, "Head"))

    nose = create_tube_between("Opp_Nose", (0.0, -0.102, 1.712), (0.0, -0.132, 1.662),
                               [(0.0, 0.012, 0.012), (0.65, 0.016, 0.016), (1.0, 0.014, 0.012)], 16, m_skin)
    parts.append((nose, "Head"))

    mouthguard = create_sphere("Opp_Mouthguard", (0.0, -0.106, 1.622), (0.030, 0.012, 0.009), m_mouthguard, 16, 10)
    parts.append((mouthguard, "Head"))

    for sx in (-1, 1):
        side = 'L' if sx > 0 else 'R'
        cheek = create_sphere(f"Opp_Cheek_{side}", (sx * 0.058, -0.088, 1.672), (0.030, 0.026, 0.022), m_skin, 16, 12)
        parts.append((cheek, "Head"))
        ear = create_sphere(f"Opp_Ear_{side}", (sx * 0.098, 0.002, 1.682), (0.014, 0.022, 0.032), m_skin, 14, 10)
        parts.append((ear, "Head"))

        # Dual-layer wet eyes (Inner Iris + Outer Cornea shell)
        iris = create_sphere(f"Opp_Eye_Iris_{side}", (sx * 0.036, -0.099, 1.696), (0.0145, 0.0145, 0.0145), m_iris, 24, 18)
        cornea = create_sphere(f"Opp_Eye_Cornea_{side}", (sx * 0.036, -0.100, 1.696), (0.0156, 0.0156, 0.0156), m_cornea, 24, 18)
        parts.append((iris, "Head"))
        parts.append((cornea, "Head"))

    # --- Arms (natural boxing guard resting pose) ---
    for sx in (-1, 1):
        side = 'L' if sx > 0 else 'R'
        sh = Vector((sx * 0.232, -0.01, 1.40))
        el = Vector((sx * 0.285, -0.09, 1.18))
        wr = Vector((sx * 0.165, -0.26, 1.38))

        delt = create_sphere(f"Opp_Delt_{side}", sh, (0.072, 0.068, 0.072), m_skin, 20, 16)
        parts.append((delt, f"UpperArm.{side}"))

        upper_arm = create_tube_between(
            f"Opp_UpperArm_{side}", sh, el,
            [(0.0, 0.056, 0.056), (0.45, 0.054, 0.052), (1.0, 0.044, 0.044)],
            20, m_skin
        )
        add_subsurf(upper_arm, 1)
        parts.append((upper_arm, f"UpperArm.{side}"))

        forearm = create_tube_between(
            f"Opp_Forearm_{side}", el, wr,
            [(0.0, 0.045, 0.045), (0.35, 0.048, 0.046), (0.82, 0.036, 0.034), (1.0, 0.034, 0.032)],
            20, m_skin
        )
        add_subsurf(forearm, 1)
        parts.append((forearm, f"Forearm.{side}"))

        wrap_cuff = create_tube_between(
            f"Opp_Wraps_{side}", el.lerp(wr, 0.78), wr,
            [(0.0, 0.038, 0.036), (1.0, 0.041, 0.039)],
            20, m_wraps
        )
        parts.append((wrap_cuff, f"Hand.{side}"))

        glove = create_sphere(f"Opp_Glove_{side}", wr + Vector((sx * -0.015, -0.045, 0.04)), (0.072, 0.088, 0.078), m_gloves, 24, 18)
        add_subsurf(glove, 1)
        parts.append((glove, f"Hand.{side}"))

        gold_band = create_tube_between(
            f"Opp_GloveTrim_{side}", el.lerp(wr, 0.90), wr + Vector((0, -0.01, 0.01)),
            [(0.0, 0.046, 0.044), (1.0, 0.050, 0.048)],
            20, m_gold
        )
        parts.append((gold_band, f"Hand.{side}"))

    # --- Royal Navy Satin Shorts + Gold Waistband ---
    shorts_rings = [
        (0.0, 0.0, 0.99, 0.174, 0.128),  # waistband top
        (0.0, 0.0, 0.91, 0.184, 0.136),  # hip flare
        (0.0, 0.0, 0.78, 0.194, 0.144),
        (0.0, 0.0, 0.64, 0.196, 0.140),
    ]
    shorts = create_loft_limb("Opp_Shorts", shorts_rings, segments=32, mat=m_shorts)
    add_subsurf(shorts, 2)
    parts.append((shorts, "Pelvis"))

    belt_rings = [
        (0.0, 0.0, 1.01, 0.176, 0.130),
        (0.0, 0.0, 0.955, 0.178, 0.132),
    ]
    belt = create_loft_limb("Opp_Waistband", belt_rings, segments=32, mat=m_gold)
    parts.append((belt, "Pelvis"))

    # --- Legs & High-Top Boxing Boots (grounded at Z = 0.0) ---
    for sx in (-1, 1):
        side = 'L' if sx > 0 else 'R'
        hip = Vector((sx * 0.105, 0.0, 0.86))
        knee = Vector((sx * 0.118, -0.02, 0.48))
        ankle = Vector((sx * 0.122, 0.01, 0.10))

        thigh = create_tube_between(
            f"Opp_Thigh_{side}", hip, knee,
            [(0.0, 0.092, 0.096), (0.45, 0.088, 0.092), (1.0, 0.064, 0.066)],
            24, m_skin
        )
        add_subsurf(thigh, 1)
        parts.append((thigh, f"Thigh.{side}"))

        shin = create_tube_between(
            f"Opp_Shin_{side}", knee, ankle,
            [(0.0, 0.062, 0.062), (0.35, 0.064, 0.066), (0.85, 0.044, 0.046), (1.0, 0.042, 0.044)],
            20, m_skin
        )
        add_subsurf(shin, 1)
        parts.append((shin, f"Shin.{side}"))

        boot_shaft = create_tube_between(
            f"Opp_BootShaft_{side}", knee.lerp(ankle, 0.56), Vector((sx * 0.122, 0.01, 0.05)),
            [(0.0, 0.056, 0.058), (0.5, 0.050, 0.052), (1.0, 0.048, 0.054)],
            20, m_boots
        )
        parts.append((boot_shaft, f"Shin.{side}"))

        boot_foot = create_sphere(
            f"Opp_BootFoot_{side}", (sx * 0.122, -0.058, 0.048), (0.058, 0.122, 0.048), m_boots, 20, 14
        )
        parts.append((boot_foot, f"Foot.{side}"))

    # Add Box UV to all parts
    for obj, _ in parts:
        add_box_uv(obj)

    # --- Humanoid Armature ---
    arm_data = bpy.data.armatures.new("BoxerArmature")
    arm_obj = bpy.data.objects.new("BoxerArmature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm_data.edit_bones

    def add_bone(bname, head_pt, tail_pt, parent_name=None):
        b = eb.new(bname)
        b.head = head_pt
        b.tail = tail_pt
        if parent_name:
            b.parent = eb[parent_name]
        return b

    add_bone("Pelvis", (0, 0, 0.86), (0, 0, 1.02))
    add_bone("Spine", (0, 0, 1.02), (0, 0, 1.24), "Pelvis")
    add_bone("Chest", (0, 0, 1.24), (0, 0, 1.46), "Spine")
    add_bone("Neck", (0, 0, 1.46), (0, 0, 1.56), "Chest")
    add_bone("Head", (0, 0, 1.56), (0, 0, 1.82), "Neck")

    for sx, side in ((1, "L"), (-1, "R")):
        add_bone(f"Clavicle.{side}", (sx * 0.05, 0, 1.42), (sx * 0.22, -0.01, 1.40), "Chest")
        add_bone(f"UpperArm.{side}", (sx * 0.23, -0.01, 1.40), (sx * 0.285, -0.09, 1.18), f"Clavicle.{side}")
        add_bone(f"Forearm.{side}", (sx * 0.285, -0.09, 1.18), (sx * 0.165, -0.26, 1.38), f"UpperArm.{side}")
        add_bone(f"Hand.{side}", (sx * 0.165, -0.26, 1.38), (sx * 0.145, -0.34, 1.43), f"Forearm.{side}")
        add_bone(f"Thigh.{side}", (sx * 0.105, 0, 0.86), (sx * 0.118, -0.02, 0.48), "Pelvis")
        add_bone(f"Shin.{side}", (sx * 0.118, -0.02, 0.48), (sx * 0.122, 0.01, 0.10), f"Thigh.{side}")
        add_bone(f"Foot.{side}", (sx * 0.122, 0.01, 0.10), (sx * 0.122, -0.14, 0.02), f"Shin.{side}")

    bpy.ops.object.mode_set(mode='OBJECT')

    # Parent meshes cleanly to Armature with explicit vertex group weights
    for obj, bone_name in parts:
        vg = obj.vertex_groups.new(name=bone_name)
        indices = [v.index for v in obj.data.vertices]
        vg.add(indices, 1.0, 'REPLACE')
        obj.parent = arm_obj
        mod = obj.modifiers.new("Armature", 'ARMATURE')
        mod.object = arm_obj

    # --- 8 Boxing Actions ---
    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.animation_data_create()

    def make_action(act_name, duration, keyframes):
        act = bpy.data.actions.new(name=act_name)
        act.use_fake_user = True
        arm_obj.animation_data.action = act
        pb = arm_obj.pose.bones
        for b in pb:
            b.rotation_mode = 'XYZ'
            b.rotation_euler = (0, 0, 0)
            b.location = (0, 0, 0)
        for frame, pose_dict in keyframes.items():
            bpy.context.scene.frame_set(frame)
            for bname, vals in pose_dict.items():
                if bname not in pb:
                    continue
                bone = pb[bname]
                if "rot" in vals:
                    bone.rotation_euler = vals["rot"]
                    bone.keyframe_insert(data_path="rotation_euler", frame=frame)
                if "loc" in vals:
                    bone.location = vals["loc"]
                    bone.keyframe_insert(data_path="location", frame=frame)
        # Push to NLA track so glTF exports every clip
        track = arm_obj.animation_data.nla_tracks.new()
        track.name = act_name
        strip = track.strips.new(act_name, 1, act)
        strip.action_frame_start = 1
        strip.action_frame_end = duration
        arm_obj.animation_data.action = None
        return act

    make_action("Idle", 48, {
        1:  {"Pelvis": {"loc": (0, 0, 0)}, "Chest": {"rot": (0.04, 0.0, 0.0)}, "Head": {"rot": (-0.03, 0, 0)}},
        24: {"Pelvis": {"loc": (0, 0, -0.025)}, "Chest": {"rot": (0.08, 0.04, 0.06)}, "Head": {"rot": (-0.05, -0.03, -0.04)}},
        48: {"Pelvis": {"loc": (0, 0, 0)}, "Chest": {"rot": (0.04, 0.0, 0.0)}, "Head": {"rot": (-0.03, 0, 0)}},
    })
    make_action("Jab", 18, {
        1:  {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}, "Forearm.L": {"rot": (0, 0, 0)}},
        6:  {"Chest": {"rot": (0.05, 0, -0.18)}, "UpperArm.L": {"rot": (-0.65, 0.0, -0.12)}, "Forearm.L": {"rot": (0.55, 0, 0)}},
        18: {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}, "Forearm.L": {"rot": (0, 0, 0)}},
    })
    make_action("Cross", 24, {
        1:  {"Pelvis": {"rot": (0, 0, 0)}, "Chest": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}, "Forearm.R": {"rot": (0, 0, 0)}},
        8:  {"Pelvis": {"rot": (0, 0, 0.16)}, "Chest": {"rot": (0.08, 0, 0.34)}, "UpperArm.R": {"rot": (-0.82, 0, 0.18)}, "Forearm.R": {"rot": (0.68, 0, 0)}},
        24: {"Pelvis": {"rot": (0, 0, 0)}, "Chest": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}, "Forearm.R": {"rot": (0, 0, 0)}},
    })
    make_action("Hook", 26, {
        1:  {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}},
        9:  {"Chest": {"rot": (0.06, 0, -0.32)}, "UpperArm.L": {"rot": (-0.42, -0.58, -0.45)}},
        13: {"Chest": {"rot": (0.08, 0, 0.28)}, "UpperArm.L": {"rot": (-0.52, 0.35, 0.28)}},
        26: {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}},
    })
    make_action("Uppercut", 26, {
        1:  {"Pelvis": {"loc": (0, 0, 0)}, "Chest": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}},
        8:  {"Pelvis": {"loc": (0, 0, -0.10)}, "Chest": {"rot": (0.18, 0, -0.15)}, "UpperArm.R": {"rot": (0.35, 0, 0)}},
        13: {"Pelvis": {"loc": (0, 0, 0.04)}, "Chest": {"rot": (-0.12, 0, 0.22)}, "UpperArm.R": {"rot": (-1.05, 0, 0.12)}},
        26: {"Pelvis": {"loc": (0, 0, 0)}, "Chest": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}},
    })
    make_action("Block", 20, {
        1:  {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}},
        8:  {"Chest": {"rot": (0.12, 0, 0)}, "UpperArm.L": {"rot": (-0.38, 0.28, 0.15)}, "UpperArm.R": {"rot": (-0.38, -0.28, -0.15)}},
        20: {"Chest": {"rot": (0, 0, 0)}, "UpperArm.L": {"rot": (0, 0, 0)}, "UpperArm.R": {"rot": (0, 0, 0)}},
    })
    make_action("Hit", 18, {
        1:  {"Chest": {"rot": (0, 0, 0)}, "Head": {"rot": (0, 0, 0)}},
        5:  {"Chest": {"rot": (-0.18, 0, 0.12)}, "Head": {"rot": (-0.38, 0.15, 0.28)}},
        18: {"Chest": {"rot": (0, 0, 0)}, "Head": {"rot": (0, 0, 0)}},
    })
    make_action("Knockdown", 48, {
        1:  {"Pelvis": {"loc": (0, 0, 0), "rot": (0, 0, 0)}, "Chest": {"rot": (0, 0, 0)}, "Head": {"rot": (0, 0, 0)}},
        16: {"Pelvis": {"loc": (0, 0.15, -0.18), "rot": (-0.35, 0, 0)}, "Chest": {"rot": (-0.32, 0, 0.15)}, "Head": {"rot": (-0.35, 0, 0)}},
        36: {"Pelvis": {"loc": (0, 0.55, -0.78), "rot": (-1.38, 0, 0.12)}, "Chest": {"rot": (-0.15, 0, 0)}, "Head": {"rot": (-0.12, 0, 0.1)}},
        48: {"Pelvis": {"loc": (0, 0.62, -0.82), "rot": (-1.52, 0, 0.14)}, "Chest": {"rot": (-0.06, 0, 0)}, "Head": {"rot": (0, 0, 0.1)}},
    })

    bpy.context.scene.frame_set(1)
    setup_studio_and_render(
        [
            ("opponent_front.png", (0.0, -3.15, 1.18), (0.0, 0.0, 1.02), 48),
            ("opponent_3q.png", (2.05, -2.55, 1.24), (0.0, 0.0, 1.05), 48),
        ]
    )

    blend_path = os.path.join(BLEND_DIR, "opponent.blend")
    glb_path = os.path.join(MODELS_DIR, "opponent.glb")
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format='GLB',
        export_animations=True,
        export_nla_strips=True,
        export_apply=False,
        export_yup=True,
    )
    return blend_path, glb_path


def build_player_gloves_scene():
    clear_scene()

    m_leather = make_material("Player_Glove_Leather", (0.48, 0.04, 0.07), roughness=0.28, coat=0.62, coat_rough=0.16)
    m_wraps = make_material("Player_Wraps", (0.88, 0.87, 0.82), roughness=0.88)
    m_skin = make_material("Player_Forearm_Skin", (0.64, 0.44, 0.34), roughness=0.45, coat=0.18, sss=0.28)

    for sx in (-1, 1):
        side = 'L' if sx < 0 else 'R'
        base_x = sx * 0.18
        # Glove main body
        body = create_sphere(f"Player_Glove_Body_{side}", (base_x, 0.34, -0.02), (0.086, 0.105, 0.088), m_leather, 32, 24)
        body.rotation_euler = (0.18, sx * -0.14, sx * 0.22)
        add_subsurf(body, 2)
        add_box_uv(body)

        # Thumb tucked inward
        thumb = create_sphere(f"Player_Glove_Thumb_{side}", (base_x - sx * 0.068, 0.31, -0.015), (0.036, 0.062, 0.034), m_leather, 20, 16)
        thumb.rotation_euler = (0.1, sx * 0.25, sx * -0.4)
        add_subsurf(thumb, 1)
        add_box_uv(thumb)

        # Velcro wrist cuff
        cuff = create_tube_between(
            f"Player_Glove_Cuff_{side}", (base_x + sx * 0.02, 0.23, -0.055), (base_x + sx * 0.04, 0.15, -0.085),
            [(0.0, 0.056, 0.052), (1.0, 0.052, 0.048)], 24, m_leather
        )
        add_box_uv(cuff)

        # White hand wraps
        wrap = create_tube_between(
            f"Player_Wraps_{side}", (base_x + sx * 0.035, 0.16, -0.082), (base_x + sx * 0.055, 0.10, -0.105),
            [(0.0, 0.048, 0.045), (1.0, 0.046, 0.043)], 24, m_wraps
        )
        add_box_uv(wrap)

        # Connected forearm
        forearm = create_tube_between(
            f"Player_Forearm_{side}", (base_x + sx * 0.055, 0.10, -0.105), (base_x + sx * 0.12, -0.14, -0.18),
            [(0.0, 0.045, 0.043), (0.5, 0.054, 0.051), (1.0, 0.058, 0.055)], 24, m_skin
        )
        add_subsurf(forearm, 1)
        add_box_uv(forearm)

    setup_studio_and_render([
        ("player_gloves.png", (0.0, -0.16, 0.10), (0.0, 0.34, -0.02), 38),
    ])

    blend_path = os.path.join(BLEND_DIR, "player_gloves.blend")
    glb_path = os.path.join(MODELS_DIR, "player_gloves.glb")
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format='GLB',
        export_apply=False,
        export_yup=True,
    )
    return blend_path, glb_path


def setup_studio_and_render(shots):
    scene = bpy.context.scene
    # Render engine selection (Blender 5.x EEVEE / EEVEE_NEXT)
    available = {e.identifier for e in scene.render.bl_rna.properties['engine'].enum_items}
    if 'BLENDER_EEVEE_NEXT' in available:
        scene.render.engine = 'BLENDER_EEVEE_NEXT'
    elif 'BLENDER_EEVEE' in available:
        scene.render.engine = 'BLENDER_EEVEE'
    else:
        scene.render.engine = 'CYCLES'

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'

    # Dark moody arena world
    world = bpy.data.worlds.new("BoxingStudio")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.03, 0.035, 0.045, 1.0)
        bg.inputs[1].default_value = 0.7

    # Three-point cinema studio lighting
    def add_area_light(name, loc, target, energy, color, size):
        ldata = bpy.data.lights.new(name=name, type='AREA')
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        direction = Vector(target) - Vector(loc)
        lobj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        return lobj

    add_area_light("KeyLight", (1.8, -2.2, 2.8), (0, 0, 1.1), 240.0, (1.0, 0.94, 0.86), 1.6)
    add_area_light("FillLight", (-2.2, -1.8, 1.8), (0, 0, 1.1), 110.0, (0.72, 0.86, 1.0), 2.2)
    add_area_light("RimLight", (0.0, 2.4, 2.5), (0, 0, 1.2), 260.0, (1.0, 0.78, 0.56), 1.4)

    # Camera
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    for filename, cam_loc, target, lens in shots:
        cam_obj.location = cam_loc
        cam_data.lens = lens
        direction = Vector(target) - Vector(cam_loc)
        cam_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        out_path = os.path.join(PREVIEWS_DIR, filename)
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)
        print(f"[RENDERED] {out_path}")


if __name__ == "__main__":
    print("=== IRON SLIP 3D Blender Asset Builder ===")
    opp_blend, opp_glb = build_opponent_scene()
    glv_blend, glv_glb = build_player_gloves_scene()
    print(f"[DONE] opponent: {opp_glb} ({os.path.getsize(opp_glb)} bytes)")
    print(f"[DONE] player_gloves: {glv_glb} ({os.path.getsize(glv_glb)} bytes)")
