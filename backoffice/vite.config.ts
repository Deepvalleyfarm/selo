import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// The public website (index.html at /: partner landing page and application form), the back office (admin.html, at /admin and its pages), and (business/index.html is the Business Logistics portal at /business): the back office (index.html), the public developer portal (developers.html, at /developers) and the
// restaurant headquarters portal (merchant/index.html, at /merchant and on restaurant subdomains).
// server.fs.allow: the banner template catalogue is shared with the server (functions/src/banners/templates.json).
export default defineConfig({ plugins: [react()], server: { fs: { allow: [".."] } }, build: { sourcemap: false, chunkSizeWarningLimit: 900,
  rollupOptions: { input: { site: resolve(__dirname, "index.html"), main: resolve(__dirname, "admin.html"), developers: resolve(__dirname, "developers.html"), merchant: resolve(__dirname, "merchant/index.html"), business: resolve(__dirname, "business/index.html"), buy: resolve(__dirname, "buy/index.html"), deleteAccount: resolve(__dirname, "delete-account/index.html") } } } });
