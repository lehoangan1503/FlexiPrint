"""Light .glb of a studio for the web viewer (Studio 3D step 3) — never used for the final picture.

  blender -b <studio>.blend -P export_glb.py -- <out.glb> [--tex 512]

Takes the .blend that studio_room.py --save-blend writes (cloth frozen, every object in place), drops cameras and
lights, shrinks every texture to --tex px (long side) and writes a GLB with +Y up (glTF). Prints one line
`STUDIO_JSON {...}` with the blanket's centre and size in BLENDER coordinates (Z up), so the viewer can aim at it.

Axes: glTF/three (x, y, z) = Blender (x, z, -y); back: Blender (x, y, z) = three (x, -z, y).
"""
import bpy, sys, json, os
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
out = os.path.abspath(argv[0])
tex = int(argv[argv.index("--tex") + 1]) if "--tex" in argv else 512
# The print face object (an uploaded / agent .blend may name it otherwise; migration 051).
print_object = argv[argv.index("--print-object") + 1] if "--print-object" in argv else "blanket"

sc = bpy.context.scene
for o in list(sc.objects):
    if o.type in {"CAMERA", "LIGHT"}:
        bpy.data.objects.remove(o, do_unlink=True)

for im in bpy.data.images:
    if im.size[0] > tex or im.size[1] > tex:
        w, h = im.size
        k = tex / max(w, h)
        try:
            im.scale(max(1, int(w * k)), max(1, int(h * k)))
        except Exception as e:  # packed / generated images that cannot be scaled stay as they are
            print("skip image", im.name, e)

info = {}
bl = sc.objects.get(print_object)
if bl:
    dg = bpy.context.evaluated_depsgraph_get()
    ev = bl.evaluated_get(dg)
    pts = [ev.matrix_world @ Vector(c) for c in ev.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    info["blanket"] = {"center": [round(v, 4) for v in (lo + hi) / 2], "size": [round(v, 4) for v in hi - lo]}

# The scene's objects (migration 050): what an agent / the Studio 3D page names in an edit.
objs = []
for o in sc.objects:
    if o.type not in {"MESH", "EMPTY", "CURVE"} or len(objs) >= 300:
        continue
    # Centre of the world bounding box: room objects have their transforms applied, so their origin is (0,0,0).
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    centre = [(min(p[i] for p in pts) + max(p[i] for p in pts)) / 2 for i in range(3)]
    objs.append({
        "name": o.name,
        "type": o.type,
        "location": [round(v, 3) for v in centre],
        "size": [round(v, 3) for v in o.dimensions],
        **({"parent": o.parent.name} if o.parent else {}),
    })
info["objects"] = objs

bpy.ops.export_scene.gltf(
    filepath=out,
    export_format="GLB",
    export_yup=True,
    export_apply=True,
    export_cameras=False,
    export_lights=False,
    export_image_format="JPEG",
    export_jpeg_quality=80,
)
info["glb_bytes"] = os.path.getsize(out)
print("STUDIO_JSON " + json.dumps(info))
