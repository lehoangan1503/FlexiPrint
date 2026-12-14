"""Headless three.js shot of a studio GLB with a camera in Blender numbers (check of the viewer ↔ Blender match).

  python shoot.py <dir with index.html + bundle.js + studio.glb> <cam.json> <out.png> [width height]
"""
import base64, json, sys, functools, threading, http.server
from playwright.sync_api import sync_playwright

root, cam_file, out = sys.argv[1], sys.argv[2], sys.argv[3]
w = int(sys.argv[4]) if len(sys.argv) > 4 else 480
h = int(sys.argv[5]) if len(sys.argv) > 5 else 600
cam = json.load(open(cam_file, encoding="utf8"))

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
    from urllib.parse import quote
    pg.goto(f"http://127.0.0.1:{port}/index.html?cam={quote(json.dumps(cam))}&w={w}&h={h}")
    pg.wait_for_function("window.__shot || window.__err", timeout=180000)
    err = pg.evaluate("window.__err || ''")
    if err:
        raise SystemExit("viewer error: " + err)
    data = pg.evaluate("window.__shot")
    open(out, "wb").write(base64.b64decode(data.split(",", 1)[1]))
    print("cam back (Blender numbers):", json.dumps(pg.evaluate("window.__cam()")))
    b.close()
srv.shutdown()
