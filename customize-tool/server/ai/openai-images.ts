/**
 * Image route kind "openai" (image-routes.ts): OpenAI itself and every seller that copies its images API. The answer
 * comes in the same request, as base64 or as a url.
 */

import { ImageRouteError, type ImageAdapter } from "./image-routes";

function toBlob(uri: string): Blob {
  const m = /^data:([^;,]+);base64,/.exec(uri);
  if (!m) throw new Error("Ảnh tham khảo không phải data URI");
  return new Blob([Buffer.from(uri.slice(m[0].length), "base64")], { type: m[1] });
}

export const drawOpenAi: ImageAdapter = async (route, key, ask, deadline) => {
  const fields: Record<string, string> = {
    model: route.model,
    prompt: ask.prompt,
    size: ask.size,
    quality: route.quality,
    output_format: "png",
    ...(ask.transparent ? { background: "transparent" } : {}),
  };
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  let body: BodyInit;
  if (ask.images.length && route.edits === "form") {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    ask.images.forEach((uri, i) => {
      const blob = toBlob(uri);
      form.append("image[]", blob, `image-${i + 1}.${blob.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png"}`);
    });
    body = form; // fetch writes the multipart Content-Type itself
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ ...fields, n: 1, ...(ask.images.length ? { images: ask.images.map((image_url) => ({ image_url })) } : {}) });
  }
  const left = () => AbortSignal.timeout(Math.max(1000, deadline - Date.now()));
  const res = await fetch(`${route.baseUrl}/images/${ask.images.length ? "edits" : "generations"}`, { method: "POST", headers, body, signal: left() });
  const text = await res.text();
  if (!res.ok) throw new ImageRouteError(`${res.status}: ${text.slice(0, 300)}`, res.status);
  let pic: { b64_json?: string; url?: string } | undefined;
  try {
    pic = (JSON.parse(text) as { data?: Array<typeof pic> }).data?.[0];
  } catch {
    // not JSON: reported below
  }
  if (pic?.b64_json) return Buffer.from(pic.b64_json.replace(/^data:[^,]*,/, ""), "base64");
  if (!pic?.url) throw new ImageRouteError(`không trả ảnh: ${text.slice(0, 200)}`, 0);
  const r = await fetch(pic.url, { signal: left() });
  if (!r.ok) throw new ImageRouteError(`tải ảnh ${r.status}`, 0);
  return Buffer.from(await r.arrayBuffer());
};
