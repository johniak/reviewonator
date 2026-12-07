import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The public page about Reviewonator. A relative base lets it be served from any path, such as GitHub Pages.
export default defineConfig({
  root: "site",
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../site-dist",
    emptyOutDir: true,
  },
});
