import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The public page about Reviewonator, and the document of the window in it, which runs the workspace itself.
// A relative base lets both be served from any path, such as GitHub Pages.
export default defineConfig({
  root: "site",
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../site-dist",
    emptyOutDir: true,
    rollupOptions: { input: ["site/index.html", "site/workspace/index.html"] },
  },
});
