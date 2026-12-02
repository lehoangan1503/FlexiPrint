import type { MetadataRoute } from "next";

// Cài FlexiPrint thành web app (PWA). Chrome tải file này không kèm cookie,
// nên nó phải đứng ngoài lớp đăng nhập (middleware chỉ chặn /dashboard, /products, /admin).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "FlexiPrint",
    short_name: "FlexiPrint",
    description: "FlexiPrint — personalized product builder for Shopify",
    id: "/dashboard",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#05070d",
    theme_color: "#18181B",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
