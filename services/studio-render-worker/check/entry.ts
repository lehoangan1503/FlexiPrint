// Check page for the viewer ↔ Blender camera match (plan step 3–4): bundled with esbuild, opened headless with
// ?glb=&cam=<json>&w=&h=, sets the camera in BLENDER numbers through the same viewer the dashboard uses, and leaves
// window.__shot = PNG data url when the scene has loaded.
import { createStudioViewer } from "../../../customize-tool/lib/studio-viewer";

const q = new URLSearchParams(location.search);
const cam = JSON.parse(q.get("cam") ?? "{}");
const w = Number(q.get("w") ?? 480);
const h = Number(q.get("h") ?? 600);
const canvas = document.createElement("canvas");
document.body.style.margin = "0";
document.body.appendChild(canvas);
const v = createStudioViewer(canvas);
v.resize(w, h);
v.setCamera(cam);
v.load(q.get("glb") ?? "studio.glb").then(
  () => setTimeout(() => ((window as unknown as { __shot: string }).__shot = v.snapshot()), 500),
  (e: Error) => ((window as unknown as { __err: string }).__err = e.message),
);
(window as unknown as { __cam: () => unknown }).__cam = () => v.getCamera();
