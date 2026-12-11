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

LFM3 replies use native thinking. When the selected chat template ends the assistant prompt with `<think>`, chat shows **Reasoning · Thinking** before generation begins. After `</think>`, ordinary text such as a tool preamble appears in the conversation. The optional **Plan before acting** pass still asks for a short action plan. [LFM3 chat template](https://huggingface.co/LiquidAI/LFM3-1.7B/blob/main/chat_template.jinja)

## Configure the harness

Every session starts with `/workspace/corduroy.toml`. Expand **Corduroy harness** to read the active document alongside the file produced by `corduroy init ollama` at the embedded harness revision. Open **Configuration** to edit each browser setting with its TOML key, description and default. Change the system prompt, select or create a provider, import a model, set run and model limits, or adjust the browser runtime there. **File viewer** and the harness panel also let you edit the active document. A valid save applies to the next run. **Local model** updates the model name in the file, and **New session** restores the initial configuration for the selected model. [Browser agent file](src/lib/corduroy.toml) · [Upstream agent-file reference](https://github.com/AJayClauGermany/corduroy-harness/blob/c716f83786dc124db4046149337daa6e804aa60b/docs/reference/agent-file.md)

| Agent-file setting                  | Browser behavior                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system`, `provider`, `model`       | Sets the system prompt prefix, selects the named provider table, and identifies the selected ONNX model. The browser provider uses `kind = "browser"`. The system prefix can use `{workspace}` for `/workspace`.                                                                                                                                                                      |
| `max_turns`                         | The initialized file sets 50 model requests per chat message, matching native init. Omitting the key uses Corduroy’s default of 25. Zero stops before the first request.                                                                                                                                                                                                              |
| `max_seconds`, `max_output_tokens`  | Optional time and total generated-token budgets per run. Corduroy checks both before each model request, counting output from the token usage the browser reports, and records `time-limit` or `output-limit` as the run's end. The browser's timer also cancels a pending request at the deadline. Tools from a completed response finish before the next request checks the budget. |
| `[providers.main]`                  | `temperature`, `streaming` and `max_tokens` control local generation. The initialized temperature is 0.1. Omitting it uses the model’s sampling settings.                                                                                                                                                                                                                             |
| `[providers.main.models."<model>"]` | `context_tokens` and `output_tokens` supply model-specific budgets. The loaded model’s physical context bounds generation.                                                                                                                                                                                                                                                            |
| `log`                               | Where the browser keeps this session’s live JSON Lines journal. The default is `{data}/log.jsonl`, which resolves to `/workspace/.corduroy/log.jsonl`.                                                                                                                                                                                                                                |
| `[workbench]`                       | Browser-specific options for planning, attaching a file, requiring a session token, selecting the runtime and choosing a weight variant. These controls write through to TOML.                                                                                                                                                                                                        |

**Max tokens per response** accepts a positive whole number. Clear it for **Automatic**. For example, a local model with a 32,768-token context and no declared output limit gets an 8,192-token response budget. An explicit `max_tokens` takes priority, followed by the model entry’s `output_tokens`, then the loaded model’s `max_new_tokens`. When none is set, the browser uses a quarter of the context with a 1,024-token floor, or 4,096 if the context is unknown. Each pass fits its output into the space left after tokenizing the messages and tools. **Corduroy harness → Model calls** shows that effective budget.

The active file lists native-only options as commented examples, including HTTP providers, kernels, secrets, MCP servers, extensions, add-ons, grants and experimental settings. Activating an unsupported key produces a validation error. The browser supplies its own in-memory shell and tools. File attachment, the optional planning pass, and the session-token check belong to the workbench. A valid manual shell edit also updates the configuration. Model tool calls cannot change the active agent file.

## Inspect the session journal

Select `.corduroy/log.jsonl` in **File system**, click the path in **Session log**, or enter `!cat .corduroy/log.jsonl` in chat. The journal exists as soon as the session opens. It starts with Corduroy’s version 4 header. Each subsequent line is a JSON array containing one commit, as Corduroy’s own store writes it, starting with the harness’s `session/start`. The embedded harness writes whole event batches, including messages, tool calls and run outcomes. The journal is the conversation: each chat turn shows the model the last three chat turns as Corduroy recorded them. Browser events are recorded through the same harness under `workbench/` topics, with the source `plugin:workbench`. Text the model is still writing is shown live and never recorded; the reply is the `message` event.

Change **Configuration → Agent and run limits → Session log path** to move the journal with its complete history. An occupied destination is rejected. The active journal is append-only and stays in this tab’s workspace. **New session** starts a fresh journal. [Upstream event format](https://github.com/AJayClauGermany/corduroy-harness/blob/c716f83786dc124db4046149337daa6e804aa60b/docs/reference/events.md)

## Trace a tool call

**Configuration → Plan before acting** gives the selected model one extra local pass at the start of a model turn. It drafts up to three steps before the harness enables tool execution. The worker uses a separate budget of up to 96 tokens for this pass. Expand **Action plan** in chat to read the proposed steps once planning finishes. Each turn keeps intermediate replies and tool calls in order. Expand a tool to inspect its input and result. Enable **Debug** in the chat header to reveal context assembly, model loading, model requests, and links to the corresponding session log events. The option defaults to off. Liquid AI publishes a separate checkpoint for native reasoning. [350M chat template](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX/blob/main/chat_template.jinja) · [Liquid AI Thinking model](https://docs.liquid.ai/lfm/models/lfm25-1.2b-thinking)

Chat formats Markdown as replies arrive, including lists, tables, links and fenced code. Expanded reasoning and plans use the same formatting. Tool inputs, results and session log events retain their original text.

Type `!ls -la` in chat to list the example files before loading the model. The first shell command loads Just Bash 3.6.2 from esm.sh and needs an internet connection. Try `!echo hello > hello.txt` followed by `!cat hello.txt`. Direct commands use the same in-memory Bash tool the model calls. Output and errors appear under **Workspace shell** and in **Session log**. These manual checks stay out of model history.

1. Send `Create greeting.txt containing Hello from Corduroy. Use the write tool.`
2. Select `greeting.txt` in **File system** to inspect the result. Try `Use bash to count the words in greeting.txt.`
3. Open **Session log**. Inspect `workbench/request/send` to see the tool definitions and messages. Corduroy's `tool/start` and `tool/result` events trace execution. The next model request includes the result.
4. Try **Require session token** in **Configuration** to inspect the workbench's local credential check. **Stop** cancels a download or generation. **New session** resets the workspace.

Expand **Corduroy harness** after a tool call to compare prompt and output token counts across passes in the latest turn. Select **Harness request** on a pass to inspect the messages and tool definitions Corduroy supplied. To keep a trace across a session reset, expand **Session log** and select **Download log (.json)**. The export includes every event.

The browser exposes four tools to Corduroy's standard loop. `read` reads a workspace text file, `write` creates or replaces one, and `edit` replaces a unique literal match. The `bash` tool runs the Just Bash browser interpreter with a session-local virtual filesystem. Commands start in `/workspace`. Try `!find . -name '*.md'` or `!mkdir -p reports && grep -in corduroy *.md > reports/matches.txt`. Shell changes appear in the file viewer, including nested files. The model and session log receive the command’s exit code, stdout and stderr. A command that exits non-zero still counts as a call that ran: its `tool/result` is `ok`, with the exit status recorded as `returned`, and chat shows it as **Exit 1** rather than **Failed**. A call that could not run (a refused write, a missing file) is **Failed**, and the journal says why as `error`. Shell execution uses Just Bash’s built-in hardened limits. Network commands are disabled. [Just Bash](https://github.com/vercel-labs/just-bash)

## Development

Use Node.js 24 and pnpm 10.16.0. Run `pnpm install` followed by `pnpm dev` for development. `pnpm build` produces the standalone HTML. End users need only that file and a browser.

- `src/lib/session.svelte.js` connects the panels, session settings, event log, and cancellation.
- `src/lib/HarnessTrace.svelte` displays token counts measured in the model worker. `src/lib/PanelDetails.svelte` contains the expanded panel statistics and log export.
- `src/lib/corduroy/` is the harness's own build for a web page, `corduroy-web`: the core and the loop bound to JavaScript as `Agent`. The workbench adds nothing to it in Rust.
- `src/lib/harness.js` hooks the workbench into that `Agent`: the browser model as its provider, the agent file's run limits as its budgets, and the workspace tools as an extension. Each tool is marked `errand: true`, so the call waits in the journal while the browser does the work, and the agent carries the calls out one at a time and in order, records a thrown error as a failed call, and cuts a long result to the tool's budget. One agent serves the whole session; it is made again over the journal's events when the run limits change. `src/lib/workspace-tools.js` implements the workspace operations.
- `src/lib/model-worker.js` uses Transformers.js 4.0.0 for the default and 4.3.2 for local ONNX imports in a dedicated worker. `src/lib/model-protocol.js` decodes tool calls as data.
- `pnpm test` exercises the compiled harness with a scripted provider, including tool dispatch, follow-up requests, cancellation and turn limits. The Just Bash integration test uses a locally installed `just-bash/browser` or a browser module supplied via `JUST_BASH_MODULE`. `pnpm check` runs the repository's format, lint and Svelte checks.

### Publish to GitHub Pages

In the repository, select **Settings → Pages → Build and deployment → Source → GitHub Actions**. Each push to `main` then runs the checks, tests, and production build. After they pass, the workflow publishes `dist/` to Pages. Open the deployment link in the workflow run to visit the workbench. [Publishing workflow](.github/workflows/pages.yml) · [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

Commit source and dependency lockfile changes to Git. The build generates the site from those inputs and the checked-in `src/lib/corduroy/`. To move to a newer harness, rebuild and commit that directory using the steps below. The published HTML includes the Svelte interface, model worker, and harness. Visitors download Transformers.js, ONNX Runtime, and the default model on first model use. Just Bash loads on the first shell command.

### Rebuild the harness

`src/lib/corduroy/` holds `corduroy-web` as wasm-bindgen bound it, and `REVISION` names the harness commit it was built from (`30f7a875425051754d6861f879daf7177be3306f`). Rebuilding it needs a sibling checkout named `corduroy-harness` (or `CORDUROY_HARNESS` naming one), Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen` of the version the harness's `Cargo.lock` holds, and `wasm-opt` (or `npx`, which fetches binaryen). [Corduroy source at the build revision](https://github.com/AJayClauGermany/corduroy-harness/tree/30f7a875425051754d6861f879daf7177be3306f) · [corduroy-web](https://github.com/AJayClauGermany/corduroy-harness/blob/30f7a875425051754d6861f879daf7177be3306f/web/README.md)

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
scripts/corduroy-web.sh
pnpm test
pnpm build
```
