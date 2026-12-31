/**
 * Products whose print file is drawn by OUR server after Add to cart (server/cart-print.ts) instead of on the
 * customer's phone (~60 MB made and uploaded while the button spins; every such upload of 29–31/12/2026 was lost).
 * Pilot, asked 2026-12-31: only n06-POD-588. Shared with the storefront, so keep it free of server imports.
 */
export const CT_SERVER_PRINT_PRODUCTS: readonly string[] = [
  "368e4700-626c-4935-95ab-a3835c098c0d", // n06-POD-588
];

export function serverPrints(productId: string): boolean {
  return CT_SERVER_PRINT_PRODUCTS.includes(productId);
}
