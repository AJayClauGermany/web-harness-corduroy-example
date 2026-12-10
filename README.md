# Corduroy workbench

Open the built `dist/index.html` directly in a modern browser, or put it on an HTTPS static host. The HTML includes the interface, the model worker, and the compiled Corduroy harness. Prompts, tool calls, credentials, and the example files stay in the tab.

The first **Load model** or model chat turn downloads Transformers.js, its ONNX runtime, and the 4-bit **LFM2.5-350M** model. Budget about 294 MB for the weights plus the tokenizer and runtime. The browser can reuse cached assets on later visits. First use needs internet access, and cache retention depends on the browser. **Auto** tries WebGPU, then WebAssembly on the CPU if GPU initialization or generation fails. Select **CPU** to use it directly. [Quantized model and usage](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX)

## Load a model from your computer

In **Local model**, choose a folder or drop it onto the panel. If the model files are together in one directory you can also use **Choose files** and select them all. Select **Load model** or send a chat message to start inference. Expand the panel to inspect the architecture, context window, weight size and available weight variants. **Use default** switches back to LFM2.5-350M. **New session** keeps the model, weight variant, runtime, and any loaded weights in the current tab. Reloading or closing the tab releases them.

Use a **Transformers.js-compatible ONNX chat model**. The browser needs the model configuration, tokenizer, chat template (embedded or separate), ONNX graph and any external weight data. GGUF and safetensors need a different runtime. The selected files stay on your device. First use still needs internet access for Transformers.js and ONNX Runtime.

For **LFM3-1.7B**, the published WebGPU example uses **q4f16**. Download the root JSON files and chat template, plus just the q4f16 graph and its matching data file (about 1.09 GB of weights). With the Hugging Face CLI, this downloads that subset into a folder you can select directly. [Model card](https://huggingface.co/onnx-community/LFM3-1.7B-ONNX#inference) · [Weight files](https://huggingface.co/onnx-community/LFM3-1.7B-ONNX/tree/main/onnx)

```sh
hf download onnx-community/LFM3-1.7B-ONNX \
  --include '*.json' 'chat_template.jinja' 'onnx/model_q4f16.onnx*' \
  --local-dir LFM3-1.7B-ONNX
```

Leave **Runtime** on **Auto** to try WebGPU. Device memory and backend support determine which variants can run. Temperature, output tokens and optional planning use the existing **Configuration** controls. The workbench understands the LFM2 and LFM3 tool-call formats.

## Configure the turn limit

**Configuration → Max model turns per run** sets Corduroy’s `max_turns` for each chat message. The workbench starts at **6**. Enter a larger whole number for longer tasks. A value of **0** stops the run before the first model request. A request can produce several tool calls. Asking the model again with their results uses one more turn.

The WebAssembly bridge applies the value with `Harness::with_max_turns` and passes the selected model name to `Harness::with_model`. **Temperature** and **Max tokens per response** are browser-provider settings corresponding to `temperature` and `max_tokens`. Planning, file attachment, and the session token are workbench features. The optional planning pass runs inside the first provider request and shares that harness turn.

## Trace a tool call

**Configuration → Plan before acting** gives the selected model one extra local pass at the start of a model turn. It drafts up to three steps before the harness enables tool execution. The worker uses a separate budget of up to 96 tokens for this pass. Chat shows the resulting action or answer, and the log records when planning starts and finishes. The option defaults to off. Liquid AI publishes a separate checkpoint for native reasoning. [350M chat template](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX/blob/main/chat_template.jinja) · [Liquid AI Thinking model](https://docs.liquid.ai/lfm/models/lfm25-1.2b-thinking)

Type `!ls -la` in chat to list the example files before loading the model. The first shell command loads Just Bash 3.6.2 from esm.sh and needs an internet connection. Try `!echo hello > hello.txt` followed by `!cat hello.txt`. Direct commands use the same in-memory Bash tool the model calls. Output and errors appear under **Workspace shell** and in **Session log**. These manual checks stay out of model history.

1. Send `Create greeting.txt containing Hello from Corduroy. Use the write tool.`
2. Select `greeting.txt` in **File system** to inspect the result. Try `Use bash to count the words in greeting.txt.`
3. Open **Session log**. Inspect `request.send` to see the tool definitions and messages. Corduroy's `tool/start` and `tool/result` events trace execution. The next model request includes the result.
4. Try **Require session token** in **Configuration** to inspect the workbench's local credential check. **Stop** cancels a download or generation. **New session** resets the workspace.

Expand **Corduroy harness** after a tool call to compare prompt and output token counts across passes in the latest turn. Select **Harness request** on a pass to inspect the messages and tool definitions Corduroy supplied. To keep a trace across a session reset, expand **Session log** and select **Download log (.json)**. The export includes events hidden by the stream filter.

The browser exposes four tools to Corduroy's standard loop. `read` reads a workspace text file, `write` creates or replaces one, and `edit` replaces a unique literal match. The `bash` tool runs the Just Bash browser interpreter with a session-local virtual filesystem. Commands start in `/workspace`. Try `!find . -name '*.md'` or `!mkdir -p reports && grep -in corduroy *.md > reports/matches.txt`. Shell changes appear in the file viewer, including nested files. The model and session log receive the command’s exit code, stdout and stderr. Shell execution uses Just Bash’s built-in hardened limits. Network commands are disabled. [Just Bash](https://github.com/vercel-labs/just-bash)

## Development

Use Node.js 24 and pnpm 10.16.0. Run `pnpm install` followed by `pnpm dev` for development. `pnpm build` produces the standalone HTML. End users need only that file and a browser.

- `src/lib/session.svelte.js` connects the panels, session settings, event log, and cancellation.
- `src/lib/HarnessTrace.svelte` displays token counts measured in the model worker. `src/lib/PanelDetails.svelte` contains the expanded panel statistics and log export.
- `harness-wasm/src/lib.rs` embeds the upstream Rust harness, registers the browser tools and provider, and forwards native tool events. Each chat turn gets a fresh WASM instance, the recent chat history, and its configured model-turn budget.
- `src/lib/harness.js` passes model requests and tool results across the WASM boundary. `src/lib/workspace-tools.js` implements the workspace operations.
- `src/lib/model-worker.js` uses Transformers.js 4.0.0 for the default and 4.3.2 for local ONNX imports in a dedicated worker. `src/lib/model-protocol.js` decodes tool calls as data.
- `pnpm test` exercises the compiled WASM with a scripted provider, including tool dispatch, follow-up requests, cancellation and turn limits. The Just Bash integration test uses a locally installed `just-bash/browser` or a browser module supplied via `JUST_BASH_MODULE`. `pnpm check` runs the repository's format, lint and Svelte checks.

### Rebuild the harness

The compiled module is included in `src/lib/wasm/corduroy.wasm`. Rebuilding it requires a sibling checkout named `corduroy-harness` at revision `c716f83786dc124db4046149337daa6e804aa60b` and Rust with the `wasm32-unknown-unknown` target. The shipped module was built with Rust 1.100.0. [Corduroy source at the build revision](https://github.com/AJayClauGermany/corduroy-harness/tree/c716f83786dc124db4046149337daa6e804aa60b)

```sh
cargo build --manifest-path harness-wasm/Cargo.toml --locked --target wasm32-unknown-unknown --release
cp harness-wasm/target/wasm32-unknown-unknown/release/corduroy_browser.wasm src/lib/wasm/corduroy.wasm
pnpm test
pnpm build
```
