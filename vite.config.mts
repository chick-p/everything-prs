import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  build: {
    // Reproduces the former `wrangler deploy --minify`.
    minify: true,
  },
});
