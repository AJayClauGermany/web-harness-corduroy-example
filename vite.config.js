import { defineConfig } from "vite-plus";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  fmt: { ignorePatterns: [".codex/**"] },
  plugins: [svelte()],
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
});
