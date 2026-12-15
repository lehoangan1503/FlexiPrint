"""Studio 3D camera move → video frames (plan docs/plan/2026-12-14_studio-3d.md step 6). Runs inside Blender on the
studio's saved .blend (studio_room.py --save-blend, cloth already frozen):

  blender -b studio.blend -P video_bl.py -- <moves.json> <out_dir> [--assets <blender_mockup/assets>] [--design <png>]

moves.json: { fps, aspect, resolution (long side px), engine: "EEVEE"|"CYCLES", samples,
              frames: [ {position:[x,y,z], target:[x,y,z], lens}, ... ] }   Blender metres, Z up, one entry per frame.
Out: <out_dir>/f_0001.png … (the worker joins them into an mp4 with ffmpeg). Prints VIDEO_FRAME n/N per frame.
EEVEE by default (~0.3–1 s a frame on an RTX 3060); Cycles only for stills.
"""
import json, os, sys, time
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
spec = json.load(open(argv[0], "r", encoding="utf-8"))
out = os.path.abspath(argv[1])
opt = {argv[i]: argv[i + 1] for i in range(2, len(argv) - 1, 2)}
os.makedirs(out, exist_ok=True)

# Textures are saved relative to where the .blend was made; point them at the assets folder here.
if opt.get("--assets") and os.path.isdir(opt["--assets"]):
    bpy.ops.file.find_missing_files(directory=os.path.abspath(opt["--assets"]))

sc = bpy.context.scene
# The design on the print face when one is given: studio_room.py scenes carry a "white*" image; an uploaded / agent
# studio's print material (--print-material, default "front") has its own Image Texture → that one is swapped.
if opt.get("--design"):
    img = bpy.data.images.load(os.path.abspath(opt["--design"]))
    done = 0
    for m in bpy.data.materials:
        if m.use_nodes:
            for n in m.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image and n.image.name.lower().startswith("white"):
                    n.image = img; done += 1
    if not done:
        pm = bpy.data.materials.get(opt.get("--print-material", "front"))
        if pm and pm.use_nodes:
            for n in pm.node_tree.nodes:
                if n.type == "TEX_IMAGE":
                    n.image = img; done += 1
    print("VIDEO_DESIGN", done, flush=True)

def look(p, t, up):
    """Same as studio_room.py cam_rot: look from p at t with the frame's up (roll); no up → to_track_quat as before."""
    from mathutils import Matrix
    fw = (t - p).normalized()
    if up:
        u = Vector(up); u = u - fw * u.dot(fw)
        if u.length > 1e-6:
            u.normalize()
            return Matrix((fw.cross(u), u, -fw)).transposed().to_quaternion()
    return fw.to_track_quat("-Z", "Y")


frames = spec["frames"]
fps = int(spec.get("fps", 24))
aspect = float(spec.get("aspect", 0.8))
long_side = int(spec.get("resolution", 960))
if aspect >= 1:
    rx, ry = long_side, round(long_side / aspect)
else:
    rx, ry = round(long_side * aspect), long_side
sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = rx - rx % 2, ry - ry % 2, 100
sc.render.fps = fps
sc.frame_start, sc.frame_end = 1, len(frames)

if str(spec.get("engine", "EEVEE")).upper().startswith("EEVEE"):
    sc.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE_NEXT"
    ee = sc.eevee
    ee.taa_render_samples = int(spec.get("samples", 32))
    for k, v in (("use_raytracing", True), ("use_shadows", True), ("use_gtao", True)):
        if hasattr(ee, k):
            setattr(ee, k, v)
else:
    sc.render.engine = "CYCLES"
    sc.cycles.samples = int(spec.get("samples", 64))
    sc.cycles.use_denoising = True

bpy.ops.object.camera_add(location=(0, 0, 0))
cam = bpy.context.object
cam.name = "CAM_video"
cam.data.sensor_width = 36
cam.data.sensor_fit = "AUTO"
cam.rotation_mode = "QUATERNION"
sc.camera = cam
for i, f in enumerate(frames, start=1):
    p, t = Vector(f["position"]), Vector(f["target"])
    cam.location = p
    cam.rotation_quaternion = look(p, t, f.get("up"))
    cam.data.lens = float(f.get("lens", 35))
    cam.keyframe_insert("location", frame=i)
    cam.keyframe_insert("rotation_quaternion", frame=i)
    cam.data.keyframe_insert("lens", frame=i)

sc.render.image_settings.file_format = "PNG"
sc.render.image_settings.color_mode = "RGB"
t0 = time.time()
for i in range(1, len(frames) + 1):
    sc.frame_set(i)
    sc.render.filepath = os.path.join(out, f"f_{i:04d}.png")
    bpy.ops.render.render(write_still=True)
    print(f"VIDEO_FRAME {i}/{len(frames)} {time.time() - t0:.1f}s", flush=True)
print("VIDEO_DONE", len(frames), f"{time.time() - t0:.1f}s", sc.render.engine, rx, ry, flush=True)
