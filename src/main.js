import { mount } from "svelte";
import App from "./App.svelte";
import { startCorduroy } from "./lib/harness.js";
import wasmUrl from "./lib/corduroy/corduroy_web_bg.wasm?url&inline";
import "./styles.css";

// Corduroy's WebAssembly is compiled before the workbench opens: each session holds an agent.
const target = document.getElementById("app");
startCorduroy(wasmUrl).then(
  () => mount(App, { target }),
  (error) => {
    target.textContent = "Could not load Corduroy's WebAssembly: " + error.message;
  },
);
