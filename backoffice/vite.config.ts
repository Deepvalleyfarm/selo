import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Four pages (business/index.html is the Business Logistics portal at /business): the back office (index.html), the public developer portal (developers.html, at /developers) and the
// restaurant headquarters portal (merchant/index.html, at /merchant and on restaurant subdomains).
export default defineConfig({ plugins: [react()], build: { sourcemap: false, chunkSizeWarningLimit: 900,
  rollupOptions: { input: { main: resolve(__dirname, "index.html"), developers: resolve(__dirname, "developers.html"), merchant: resolve(__dirname, "merchant/index.html"), business: resolve(__dirname, "business/index.html") } } } });
