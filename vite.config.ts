import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vite";

const base = process.env.GITHUB_ACTIONS ? "/p2p/" : "/";

export default defineConfig({
  base,
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "vendor", test: /node_modules/ }],
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["p2p-icon.svg"],
      manifest: {
        name: "P2P",
        short_name: "P2P",
        description: "Private peer-to-peer sharing in your browser.",
        start_url: ".",
        scope: ".",
        display: "standalone",
        background_color: "#f8f8f6",
        theme_color: "#f8f8f6",
        icons: [{ src: "p2p-icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      workbox: {
        navigateFallback: "index.html",
        globPatterns: ["**/*.{js,css,html,svg,ttf}"],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
