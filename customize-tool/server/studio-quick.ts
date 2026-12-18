/**
 * «Làm cho xong» (asked 2026-12-16): one product (id or its Shopify link) + a few shot names in plain words
 * («giường», «giá treo», «sofa») → a Studio 3D mockup for each shot, AI-drawn from the Blender frame (relight default true since 18/12/2026), and when
 * video a montage of those shots (push_in 3 s each, soft cross-fades).
 *   POST studios/quick-mockups  { product, shots: string[], relight?, video?, trial? (default true) }
 *     → { product, jobs: [{ shot, studio, job_id }], missing: string[], video? }
 * Same paths as the UI: studioMockup (studio-mockups.ts) and makeStudioVideo (studio-videos.ts).
 * MCP: studio_quick_mockups.
 */
import { NextResponse } from "next/server";
import type { CtSession } from "./supabase";
const jsonError = (error: string, status: number) => NextResponse.json({ error }, { status });
import { CT_TABLES } from "../config";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/\s+/g, " ").trim();

type Shot = { id: string; name: string; status: string; studio_id: string; studio: { id: string; name: string } | null };

/** A product id, or a Shopify product link (…/products/<handle>, or the admin link with the numeric id). */
async function productOf(s: CtSession, ref: string): Promise<{ id: string; name: string } | null> {
  const t = ref.trim();
  const db = s.supabase.from(CT_TABLES.products);
  if (UUID.test(t)) return (await db.select("id, name").eq("id", t).maybeSingle<{ id: string; name: string }>()).data;
  const handle = /\/products\/([^/?#]+)/.exec(t)?.[1];
  if (handle) {
    const { data } = await s.supabase.from(CT_TABLES.products).select("id, name").eq("shopify->>handle", decodeURIComponent(handle)).order("updated_at", { ascending: false }).limit(1).returns<Array<{ id: string; name: string }>>();
    if (data?.[0]) return data[0];
  }
  const gid = /\/products\/(\d+)/.exec(t)?.[1];
  if (gid) {
    const { data } = await s.supabase.from(CT_TABLES.products).select("id, name").eq("shopify->>productId", `gid://shopify/Product/${gid}`).limit(1).returns<Array<{ id: string; name: string }>>();
    if (data?.[0]) return data[0];
  }
  const { data } = await s.supabase.from(CT_TABLES.products).select("id, name").eq("shopify->>url", t).limit(1).returns<Array<{ id: string; name: string }>>();
  return data?.[0] ?? null;
}

function pick(list: Shot[], q: string): Shot | undefined {
  const f = fold(q);
  const words = f.split(" ");
  const full = (x: Shot) => fold(`${x.studio?.name ?? ""} ${x.name}`);
  return list.find((x) => fold(x.name) === f) ?? list.find((x) => fold(x.name).includes(f)) ?? list.find((x) => words.every((w) => full(x).includes(w)));
}

export async function quickMockups(s: CtSession, raw: unknown): Promise<NextResponse> {
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const product = await productOf(s, String(b.product ?? b.product_id ?? ""));
  if (!product) return jsonError("Không tìm thấy sản phẩm (cần product_id, hoặc link Shopify của sản phẩm đã đẩy lên)", 404);
  const names = (Array.isArray(b.shots) ? b.shots : String(b.shots ?? "").split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
  if (!names.length) return jsonError("Cần tên vài góc chụp (vd «giường», «sofa»)", 400);
  const { productShots, listReadyShots } = await import("./studios");
  const own = (await (await productShots(s, product.id)).json()) as { base?: Shot[]; pinned?: Shot[] };
  const mine = [...(own.pinned ?? []), ...(own.base ?? [])].filter((x) => x.status === "ready");
  const all = ((await (await listReadyShots(s)).json()) as { shots?: Shot[] }).shots ?? [];
  const { studioMockup } = await import("./studio-mockups");
  const jobs: Array<{ shot: string; studio: string; job_id: string }> = [];
  const missing: string[] = [];
  const used: Shot[] = [];
  for (const n of names) {
    const sh = pick(mine, n) ?? pick(all, n);
    if (!sh || used.some((u) => u.id === sh.id)) {
      if (!sh) missing.push(n);
      continue;
    }
    const r = await studioMockup(s, sh.studio_id, sh.id, { product_id: product.id, relight: b.relight !== false, trial: b.trial !== false });
    const j = (await r.json()) as { job?: { id: string }; error?: string };
    if (!j.job) return jsonError(`Góc «${sh.name}»: ${j.error ?? "lỗi"}`, r.status);
    used.push(sh);
    jobs.push({ shot: sh.name, studio: sh.studio?.name ?? "", job_id: j.job.id });
  }
  if (!jobs.length) return jsonError(`Không góc nào khớp sẵn sàng: ${missing.join(", ")}`, 404);
  let video: unknown = null;
  if (b.video === true) {
    const { makeStudioVideo } = await import("./studio-videos");
    const r = await makeStudioVideo(s, { product_id: product.id, scenes: used.map((x) => ({ studio_id: x.studio_id, shot: x.id, kind: "push_in", seconds: 3 })) });
    const j = (await r.json()) as { job?: { id: string }; seconds?: number; error?: string };
    video = j.job ? { job_id: j.job.id, seconds: j.seconds } : { error: j.error };
  }
  return NextResponse.json({ product, jobs, missing, video }, { status: 201 });
}
