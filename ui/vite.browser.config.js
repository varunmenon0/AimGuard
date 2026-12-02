import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { renameSync } from "node:fs";
export default defineConfig({
  plugins: [
    react(),
    {
      name: "browser-index",
      closeBundle() {
        renameSync("../website/app/browser.html", "../website/app/index.html");
      },
    },
  ],
  base: "/app/",
  build: {
    assetsInlineLimit: 0,
    outDir: "../website/app",
    emptyOutDir: true,
    rollupOptions: { input: "browser.html" },
  },
});
