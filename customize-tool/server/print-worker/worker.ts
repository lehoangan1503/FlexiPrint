/**
 * Draws ONE print file with the storefront's own compositor, in a separate Node process (server/cart-print.ts
 * starts it): a 12000×9000 sheet takes ~15 s of CPU and ~1.6 GB, which must neither freeze the site nor stay in its
 * memory. Bundled by customize-tool/scripts/build-print-worker.mjs.
 *
 *   node worker.mjs <job.json> <out.png>     job = { template, selection, size }
 */

import { readFile, writeFile } from "node:fs/promises";
import { createCanvas, GlobalFonts, type Canvas, Image as NodeImage, Path2D as NodePath2D } from "@napi-rs/canvas";
import opentype from "opentype.js";
import { CT_FONTS } from "../../config";
import { drawPlan } from "../../lib/compositor";
import { normalizeRegion, zoneText } from "../../lib/design";
import { drawPrintFile } from "../../lib/print-file";
import type { CtRegion, CtSelection, CtTemplate } from "../../types";

/** The few browser names the compositor uses. */
class FetchedImage extends NodeImage {
  crossOrigin = "";
  // @ts-expect-error the compositor sets a url; the library wants the bytes
  set src(url: string) {
    void this.load(url);
  }
  private async load(url: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        // @ts-expect-error `src` is an accessor in the library, declared as a field
        super.src = bytes;
        return;
      } catch (e) {
        if (attempt >= 3) {
          // The compositor only says which picture; why goes to the job log.
          const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : "";
          console.error(`[why] ${e instanceof Error ? e.message : String(e)}${cause}`);
          (this.onerror as ((err: unknown) => void) | undefined)?.(e);
          return;
        }
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
}
/** Fonts are registered below, before drawing: the compositor's own loading has nothing left to do. */
const noFont = { load: async () => noFont };
Object.assign(globalThis, {
  document: { createElement: () => createCanvas(1, 1), fonts: { load: async () => [], add: () => undefined } },
  FontFace: function FontFace() {
    return noFont;
  },
  Image: FetchedImage,
  Path2D: NodePath2D,
});

async function bytesOf(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

/**
 * The zone's font, as the storefront page has it: its own file (one face, weight 400), else the weights of the Google
 * font the page links (config.ts CT_FONTS). A font that cannot be had STOPS the job: a name in another lettering must
 * never reach the printer.
 */
async function loadZoneFont(r: CtRegion): Promise<opentype.Font[]> {
  const { fontFamily: family, fontUrl } = r.config.text;
  const add = (data: Buffer, weight: number) => {
    if (!GlobalFonts.register(data, family, { weight: String(weight) })) throw new Error(`Phông ${family} không đọc được`);
    return opentype.parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  };
  if (fontUrl) return [add(await bytesOf(fontUrl), 400)];
  const weights = CT_FONTS.find((f) => f.family === family)?.weights ?? [400];
  // Without a browser user agent Google Fonts serves TrueType.
  const css = (await bytesOf(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weights.join(";")}`)).toString();
  const faces = [...css.matchAll(/font-weight:\s*(\d+)[\s\S]*?url\((https:[^)]+)\)/g)];
  if (!faces.length) throw new Error(`Không tải được phông ${family}`);
  return Promise.all(faces.map(async ([, weight, url]) => add(await bytesOf(url), Number(weight))));
}

const [jobFile, outFile] = process.argv.slice(2);
const { template: tpl, selection, size } = JSON.parse(await readFile(jobFile, "utf8")) as { template: CtTemplate; selection: CtSelection; size?: string | null };
const main = tpl.assets.find((a) => a.id === tpl.mainAssetId);
if (!main) throw new Error("Template không có ảnh nền chính");
const regions = tpl.regions.map(normalizeRegion);

const input = { main: { ...main, width: tpl.width, height: tpl.height }, assets: tpl.assets, regions, items: tpl.items, selection };
const fonts = new Map<string, Promise<opentype.Font[]>>();
for (const r of drawPlan({ ...input, layouts: tpl.config.layouts }).regions) {
  if (r.kind !== "text") continue;
  const text = zoneText(r, selection[r.id]);
  if (!text.trim()) continue;
  const key = `${r.config.text.fontFamily}|${r.config.text.fontUrl ?? ""}`;
  if (!fonts.has(key)) fonts.set(key, loadZoneFont(r));
  const faces = await fonts.get(key)!;
  // The browser would borrow the letter from some font of the phone; here it would print as an empty box.
  const drawn = r.config.text.uppercase ? text.toUpperCase() : text;
  const missing = [...new Set([...drawn])].filter((ch) => ch.trim() && !faces.some((f) => f.charToGlyphIndex(ch) > 0));
  if (missing.length) throw new Error(`Phông ${r.config.text.fontFamily} không có ký tự: ${missing.join(" ")}`);
}

const out = await drawPrintFile({ config: tpl.config, ...input }, size ?? null);
await writeFile(outFile, await (out as unknown as Canvas).encode("png"));
