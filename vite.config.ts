import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    {
      name: "desktop-content-security-policy",
      apply: "build",
      transformIndexHtml: () => [{
        tag: "meta",
        attrs: {
          "http-equiv": "Content-Security-Policy",
          content: "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'",
        },
        injectTo: "head-prepend",
      }],
    },
  ],
  build: { outDir: "dist/renderer" },
});
