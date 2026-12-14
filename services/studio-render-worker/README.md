# studio-render-worker

Máy dựng cho Studio 3D (kế hoạch: `docs/plan/2026-12-14_studio-3d.md` ở gốc project, bước 2). Chạy trên next-pc-02
(RTX 3060, Blender 5.3 `C:\tools\blender\blender.exe`). Tự đến FlexiPrint lấy job (`/api/customize-tool/render-worker/*`,
Bearer `CT_RENDER_WORKER_TOKEN`), dựng bằng Blender, tải file kết quả lên qua API (Flexi tự ghi R2), báo xong/hỏng.

- **Không đá worker 3d-tool** (`C:\render-worker`, cổng 8080, cùng card): trước mỗi lần nhận job hỏi `GET :8080/health`,
  bên kia đang `busy` thì chờ. Khi Blender chạy giữ file khoá `C:\render-locks\gpu.lock`. Chiều ngược lại (3d-tool
  nhường worker này) cần sửa `C:\render-worker\serve.mjs` cho nó cũng xem file khoá — chưa làm, chờ chủ hệ cho phép.
- Máy tắt: job nằm chờ trong hàng; job đang chạy mà máy chết thì hết hạn giữ chỗ (5 phút không có nhịp) là job được
  nhận lại, tối đa 3 lần.
- Huỷ job trên web/MCP: lần nhịp kế (≤ 60 s) worker giết Blender.

## Cài (chưa cài — chờ chủ hệ gật)

```
C:\studio-worker\worker.mjs          (file này)
C:\studio-worker\worker.env          FLEXI_URL, CT_RENDER_WORKER_TOKEN, SCRIPTS_DIR=C:\studio-worker\blender_mockup\scripts
C:\studio-worker\blender_mockup\     scripts\studio_room.py, ap_design_bl.py + assets\ (ph\, white.png) chép từ project blender_mockup
```

Chạy ẩn bằng Task Scheduler lúc đăng nhập: `node C:\studio-worker\worker.mjs` (không cửa sổ). Thử một job: `ONCE=1`.

## Hợp đồng với studio_room.py (bên blender_mockup thêm)

`--cam-json <file>`: `{name:"shot", position:[x,y,z], target:[x,y,z], lens, aspect}` (mét Blender, trục Z lên trên,
aspect = rộng/cao) thay cho camera có tên; `--res` = cạnh dài. Với `--template --out <dir>/t.png` phải ra
`t_shot.png`, `t_shot_light.png`, `t_shot_uv.png`. Cần thêm `assets/white.png` (ảnh trắng trơn làm mặt in).
