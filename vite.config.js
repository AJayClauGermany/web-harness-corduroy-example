import { defineConfig } from "vite-plus";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  // src/lib/corduroy/ is wasm-bindgen's output, written by scripts/corduroy-web.sh.
  fmt: { ignorePatterns: [".codex/**", "src/lib/corduroy/**"] },
  lint: { ignorePatterns: ["src/lib/corduroy/**"] },
  base: "./",
  worker: { format: "es" },
  // One script, which scripts/standalone.mjs writes into the page.
  build: { rolldownOptions: { output: { codeSplitting: false } } },
  plugins: [svelte()],
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
});
