import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { light } from "@tishu/tokens";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    VitePWA({
      // Our own service worker, because Step 16 adds push handlers to it.
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // Registered from main.tsx: the plugin's inline script would break the CSP.
      injectRegister: false,
      injectManifest: { globPatterns: ["**/*.{js,css,html,woff2,png}"] },
      manifest: {
        name: "TishU",
        short_name: "TishU",
        description: "Know what your team is doing, in one screen.",
        display: "standalone",
        start_url: "/?from=start",
        scope: "/",
        background_color: light.background.toUpperCase(),
        theme_color: light.background.toUpperCase(),
        // Step 3.09: share a page, some text or pictures from another app into the capture box. src/sw.ts takes the
        // POST; the Worker sends any that slip past it back to /capture.
        share_target: {
          action: "/capture",
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            url: "url",
            files: [
              { name: "files", accept: ["image/png", "image/jpeg", "image/gif", "image/webp"] },
            ],
          },
        },
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icons/maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // No data: URLs in the build: the CSP only allows fonts from this origin.
  build: { assetsInlineLimit: 0 },
  server: {
    port: 5173,
    strictPort: true,
    // xfwd tells the Worker which address the browser is on, so Google sends people back here (local only).
    proxy: {
      // Step 3.08: ws so the live socket (/api/live) reaches the Worker too.
      "/api": { target: "http://127.0.0.1:8787", xfwd: true, ws: true },
      // Step 3.01: the connector's discovery documents and MCP endpoint, so a local MCP client can use this address.
      "/.well-known/oauth-": { target: "http://127.0.0.1:8787", xfwd: true },
      "^/mcp$": { target: "http://127.0.0.1:8787", xfwd: true },
    },
  },
});
