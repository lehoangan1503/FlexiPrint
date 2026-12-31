/**
 * Image route kind "apimart" (image-routes.ts): the picture is a task — posted once, then polled. A task that was
 * accepted is never posted again (it is paid either way): it is waited for, then given up.
 */

import { randomUUID } from "node:crypto";
import { ImageRouteError, type ImageAdapter } from "./image-routes";

interface Task {
  status?: string;
  error?: unknown;
  result?: { images?: Array<{ url?: string | string[] }> };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const drawApimart: ImageAdapter = async (route, key, ask, deadline) => {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-APIMart-Response-Version": "2026-07-27" };
  const res = await fetch(`${route.baseUrl}/images/generations`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      model: route.model,
      quality: route.quality,
      prompt: ask.prompt,
      size: ask.size,
      n: 1,
      output_format: "png",
      ...(ask.transparent ? { background: "transparent" } : {}),
      ...(ask.images.length ? { image_urls: ask.images } : {}),
    }),
    signal: AbortSignal.timeout(Math.max(1000, Math.min(45_000, deadline - Date.now()))),
  });
  const text = await res.text();
  let data: { id?: string } | Array<{ task_id?: string }> | undefined;
  try {
    data = (JSON.parse(text) as { data?: typeof data }).data;
  } catch {
    // not JSON: reported below
  }
  const id = Array.isArray(data) ? data[0]?.task_id : data?.id;
  if (!res.ok || !id) throw new ImageRouteError(`${res.status}: ${text.slice(0, 300)}`, res.ok ? 0 : res.status);

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    // A poll that drops is only asked again: the task goes on either way.
    const task = await fetch(`${route.baseUrl}/tasks/${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(15_000) })
      .then(async (r) => ((await r.json()) as { data?: Task }).data)
      .catch(() => undefined);
    if (!task) continue;
    if (/fail|cancel|error/i.test(task.status ?? "")) throw new ImageRouteError(`task ${id}: ${JSON.stringify(task.error ?? task.status).slice(0, 300)}`, 0);
    if (task.status !== "completed") continue;
    const u = task.result?.images?.[0]?.url;
    const url = Array.isArray(u) ? u[0] : u;
    if (!url) throw new ImageRouteError(`task ${id}: không có ảnh`, 0);
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`tải ảnh ${r.status}`);
        return Buffer.from(await r.arrayBuffer());
      } catch (e) {
        if (i >= 2) throw new ImageRouteError(`task ${id}: ${errText(e)}`, 0);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  throw new ImageRouteError(`task ${id}: quá giờ`, 0);
};
