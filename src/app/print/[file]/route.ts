// /print/<id>.png — the link of a print file the server draws (customize-tool/server/cart-print.ts), good from the
// moment the order is made: the file when it is there, a "being made" page until then.
import { servePrint } from "../../../../customize-tool/server/cart-print";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  return servePrint((await ctx.params).file);
}
