// Runs once when the server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Print files a restart cut short are drawn without waiting for the next customer.
  const { startPrintTimer } = await import("../customize-tool/server/cart-print");
  startPrintTimer();
}
