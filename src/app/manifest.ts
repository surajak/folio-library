import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Folio Library",
    short_name: "Folio",
    description: "A small, friendly library management system with AI-powered search and recommendations.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#fbf8f2",
    theme_color: "#1e5b4a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
