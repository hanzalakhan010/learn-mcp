import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const widget = process.env.WIDGET;
const widgets = new Set(["orders-table", "sales-chart", "order-form", "task-status"]);

if (!widget || !widgets.has(widget)) {
  throw new Error(`Set WIDGET to one of: ${[...widgets].join(", ")}.`);
}

export default defineConfig({
  root: `widgets/${widget}`,
  plugins: [react(), viteSingleFile()],
  build: {
    emptyOutDir: false,
    outDir: resolve(`dist/widgets/${widget}`),
    rollupOptions: {
      input: "index.html",
    },
  },
});
