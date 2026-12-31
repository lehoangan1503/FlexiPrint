/**
 * Draws ONE print file with the storefront's own compositor, in a separate Node process (server/cart-print.ts
 * starts it): a 12000×9000 sheet takes ~15 s of CPU and ~1.6 GB, which must neither freeze the site nor stay in its
 * memory. Bundled by customize-tool/scripts/build-print-worker.mjs.
 *
 *   node worker.mjs <job.json> <out.png>     job = { template, selection }
 */

import { readFile, writeFile } from "node:fs/promises";
import { createCanvas, type Canvas, Image as NodeImage, Path2D as NodePath2D } from "@napi-rs/canvas";
import { normalizeRegion } from "../../lib/design";
import { printFrame, renderComposite, silhouetteCutOf, withSilhouette } from "../../lib/compositor";
import type { CtSelection, CtTemplate } from "../../types";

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
Object.assign(globalThis, { document: { createElement: () => createCanvas(1, 1) }, Image: FetchedImage, Path2D: NodePath2D });

const [jobFile, outFile] = process.argv.slice(2);
const { template: tpl, selection } = JSON.parse(await readFile(jobFile, "utf8")) as { template: CtTemplate; selection: CtSelection };
const main = tpl.assets.find((a) => a.id === tpl.mainAssetId);
if (!main) throw new Error("Template không có ảnh nền chính");
const input = {
  main: { ...main, width: tpl.width, height: tpl.height },
  assets: tpl.assets,
  regions: tpl.regions.map(normalizeRegion),
  items: tpl.items,
  selection,
  layouts: tpl.config.layouts,
  assembly: tpl.config.assembly,
};
// Same steps as the storefront's printFile() for a product with no khuôn in.
const sheet = await renderComposite({ ...input, scale: 1, cutToFrame: true });
const out = await withSilhouette(sheet, tpl.config.printSilhouette, silhouetteCutOf(printFrame(input), false));
await writeFile(outFile, await (out as unknown as Canvas).encode("png"));
