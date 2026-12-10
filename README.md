# Corduroy workbench

Open the built `dist/index.html` directly in a modern browser, or put it on an HTTPS static host. The HTML includes the interface, the model worker, and the compiled Corduroy harness. Prompts, tool calls, credentials, and the example files stay in the tab.

The first **Load model** or model chat turn downloads Transformers.js, its ONNX runtime, and the 4-bit **LFM2.5-350M** model. Budget about 294 MB for the weights plus the tokenizer and runtime. The browser can reuse cached assets on later visits. First use needs internet access, and cache retention depends on the browser. **Auto** tries WebGPU, then WebAssembly on the CPU if GPU initialization or generation fails. Select **CPU** to use it directly. [Quantized model and usage](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX)

## Trace a tool call

**Configuration → Plan before acting** gives the same 350M model one extra local pass at the start of a model turn. It drafts up to three steps before the harness enables tool execution. The worker uses a separate budget of up to 96 tokens for this pass. Chat shows the resulting action or answer, and the log records when planning starts and finishes. The option defaults to off. Liquid AI publishes a separate checkpoint for native reasoning. [350M chat template](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX/blob/main/chat_template.jinja) · [Liquid AI Thinking model](https://docs.liquid.ai/lfm/models/lfm25-1.2b-thinking)

Type `!ls` in chat to list the example files immediately, even before loading the model. Try `!echo hello > hello.txt` followed by `!cat hello.txt`. Direct commands use the same in-memory Bash tool the model calls. Output and errors appear under **Workspace shell** and in **Session log**. These manual checks stay out of model history.

1. Send `Create greeting.txt containing Hello from Corduroy. Use the write tool.`
2. Select `greeting.txt` in **File system** to inspect the result. Try `Use bash to count the words in greeting.txt.`
3. Open **Session log**. Inspect `request.send` to see the tool definitions and messages. Corduroy's `tool/start` and `tool/result` events trace execution. The next model request includes the result.
4. Try **Require session token** in **Configuration** to inspect the workbench's local credential check. **Stop** cancels a download or generation. **New session** resets the workspace.

Expand **Corduroy harness** after a tool call to compare prompt and output token counts across passes in the latest turn. Select **Harness request** on a pass to inspect the messages and tool definitions Corduroy supplied. To keep a trace across a session reset, expand **Session log** and select **Download log (.json)**. The export includes events hidden by the stream filter.

The browser exposes four tools to Corduroy's standard loop. `read` reads a workspace text file, `write` creates or replaces one, and `edit` replaces a unique literal match. The `bash` tool implements a small shell for the flat example filesystem with `pwd`, `ls`, `cat`, `echo`, and `wc -l/-w/-c`, quoting, pipelines, and a final `<`, `>`, or `>>` redirection. For example, `cat greeting.txt | wc -w` reads the same file the viewer displays. Tools can access only the tab's in-memory workspace.

## Development

Use Node.js 24 and pnpm 10.16.0. Run `pnpm install` followed by `pnpm dev` for development. `pnpm build` produces the standalone HTML. End users need only that file and a browser.

- `src/lib/session.svelte.js` connects the panels, session settings, event log, and cancellation.
- `src/lib/HarnessTrace.svelte` displays token counts measured in the model worker. `src/lib/PanelDetails.svelte` contains the expanded panel statistics and log export.
- `harness-wasm/src/lib.rs` embeds the upstream Rust harness, registers the browser tools and provider, and forwards native tool events. Each chat turn gets a fresh WASM instance, the recent chat history, and up to six model requests.
- `src/lib/harness.js` passes model requests and tool results across the WASM boundary. `src/lib/workspace-tools.js` implements the workspace operations.
- `src/lib/model-worker.js` runs pinned Transformers.js 4.0.0 and LFM2.5-350M inference in a dedicated worker. `src/lib/model-protocol.js` decodes tool calls as data.
- `pnpm test` exercises the compiled WASM with a scripted provider, including tool dispatch, follow-up requests, cancellation and turn limits. `pnpm check` runs the repository's format, lint and Svelte checks.

### Rebuild the harness

The compiled module is included in `src/lib/wasm/corduroy.wasm`. Rebuilding it requires a sibling checkout named `corduroy-harness` at revision `c716f83786dc124db4046149337daa6e804aa60b` and Rust with the `wasm32-unknown-unknown` target. The shipped module was built with Rust 1.100.0. [Corduroy source at the build revision](https://github.com/AJayClauGermany/corduroy-harness/tree/c716f83786dc124db4046149337daa6e804aa60b)

```sh
cargo build --manifest-path harness-wasm/Cargo.toml --locked --target wasm32-unknown-unknown --release
cp harness-wasm/target/wasm32-unknown-unknown/release/corduroy_browser.wasm src/lib/wasm/corduroy.wasm
pnpm test
pnpm build
```
