/**
 * Products that warn the customer when the zone cuts part of their photo off (asked 2026-12-31 for n06-POD-588, whose
 * photo is a cut-out figure: a missing hat is a mistake there; zones filled edge to edge always cut something).
 * Shared with the storefront: no server imports.
 */
const CT_CUT_WARNING_PRODUCTS: readonly string[] = [
  "368e4700-626c-4935-95ab-a3835c098c0d", // n06-POD-588
];

export function warnsPhotoCut(productId: string): boolean {
  return CT_CUT_WARNING_PRODUCTS.includes(productId);
}
