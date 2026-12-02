import type { Metadata, Viewport } from "next";
import { SwRegister } from "@/components/sw-register";
import { ThemeProvider } from "@/components/theme-provider";
import { ImportWatcher } from "../../customize-tool/components/char/import-status";
import "./globals.css";

export const metadata: Metadata = {
  title: "FlexiPrint",
  description: "FlexiPrint — personalized product builder for Shopify",
  appleWebApp: { capable: true, title: "FlexiPrint", statusBarStyle: "black" },
};

export const viewport: Viewport = {
  themeColor: "#18181B",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="antialiased min-h-screen">
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
          {children}
          <ImportWatcher />
          <SwRegister />
        </ThemeProvider>
      </body>
    </html>
  );
}
