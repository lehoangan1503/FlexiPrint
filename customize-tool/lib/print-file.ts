/**
 * The print file of one design, full size — the ONE way it is made: the storefront (storefront/customizer.ts, on the
 * customer's phone) and our server (server/print-worker) both call this, so the two files are the same picture.
 *
 * On a khuôn in (config.print): the sheet of the size picked in the variant picker (an option value equal to a size
 * name), cut to the khuôn's line. A product with no khuôn in still gets one: the whole edit frame at full size, cut
 * to the frame.
 */

import type { CtRegion, CtRenderAsset, CtSelection, CtTemplate } from "../types";
import { mirrorSheet, printFrame, renderComposite, silhouetteCutOf, withSilhouette } from "./compositor";
import { printSize } from "./print-template";

export interface PrintFileInput {
  config: CtTemplate["config"];
  main: CtRenderAsset;
  assets: CtTemplate["assets"];
  /** Normalized (lib/design normalizeRegion). */
  regions: CtRegion[];
  items: CtTemplate["items"];
  selection: CtSelection;
}

/** The khuôn's size among the picked option values; null = the khuôn has no sizes, or none is picked. */
export function pickedPrintSize(config: CtTemplate["config"], picked: string[]): string | null {
  const sizes = config.print?.spec.sizes ?? [];
  return picked.find((v) => sizes.some((s) => s.name.toLowerCase() === v.toLowerCase())) ?? null;
}

export async function drawPrintFile({ config, main, assets, regions, items, selection }: PrintFileInput, sizeName: string | null): Promise<HTMLCanvasElement> {
  const input = { main, assets, regions, items, selection, layouts: config.layouts, assembly: config.assembly };
  const print = config.print;
  const sil = config.printSilhouette;
  // The silhouette follows the khuôn the file is cut to (its outline + holes), else the print's own shape.
  if (!print) return withSilhouette(await renderComposite({ ...input, scale: 1, cutToFrame: true }), sil, silhouetteCutOf(printFrame(input), false));
  const size = print.spec.sizes.length ? printSize(print.spec, sizeName) : null;
  const sheet = await renderComposite({ ...input, scale: 1, cutToFrame: !size, size: size && size.id ? size : null });
  // A khuôn made as one half (one trouser leg): the other half is its mirror image.
  return withSilhouette(print.spec.mirror ? mirrorSheet(sheet) : sheet, sil, size?.id ? null : silhouetteCutOf(printFrame(input), print.spec.mirror));
}
