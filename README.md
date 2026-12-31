# Corduroy workbench

A page that runs the Corduroy harness, compiled to WebAssembly, with a model and a Linux shell. Nothing is installed: open the page, choose a model, and start.

1. **Choose where the model runs.** _OpenRouter_ gives hundreds of hosted models with one key. _Kilo_ has free ones that need no key and no account. _In this tab_ runs a small model on your GPU or CPU, and nothing leaves the browser.
2. **Select Start**, then send a message, or try a command yourself: `!uname -a`.

Everything the agent does happens inside the tab. Its shell has files of its own, in memory, and no way to your computer's. With a hosted model your messages, and what the tools return, go to the gateway (OpenRouter or Kilo) and the model's provider. [What leaves the page](#what-leaves-the-page) says the rest.

Serve `dist/` from any static host that uses HTTPS and answers range requests, as GitHub Pages does. `dist/index.html` also opens directly from disk, without Linux and without signing in to OpenRouter (paste a key instead).

## Use hosted models

**Connect OpenRouter** sends you there to approve a key, and back. The page suggests a $5 limit and 30 days, which you can change. You can also paste a key. The key is kept in this tab until it closes, or in this browser if you ask to have it remembered. Corduroy hands it out for `https://openrouter.ai` alone, and it is never in the agent file, the workspace, the shell or the journal. **Credentials → Forget** removes it.

**Kilo** answers its free models without a key, up to a number of requests for your network address. Its list then holds those alone; a Kilo key adds the paid ones. `kilo-auto/free` chooses among the free models that are up. Kilo's catalogue marks every free model as one that may train on your prompts, and other gateways' free models may do the same: **give them nothing private**.

OpenRouter's list opens with a starting set: one small or cheap model from each of ten families, several of them free, led by LFM3 1.7B, the model the harness was tuned with. A failure that all of them share is the harness's to fix. A failure of one is that model's. Search finds every model in the catalogue that takes tools. **New session** keeps the model and the key, so the same prompt can be tried on one model after another.

A hosted model is shown the whole conversation and up to 8,192 tokens of a tool's result. The model in the tab is shown the last three chat turns and up to 1,024. A request that is rate limited or breaks off is made again up to three times, each recorded as `model/retry`. The **Model** panel adds up what the session has cost.

Any other endpoint in the chat-completions shape works if it lets a web page call it. In `corduroy.toml`, give a provider `kind = "openai-compatible"`, a `base_url`, and the name of a `secret`. The native harness reads the same tables. A server on your own machine can use plain HTTP, for example `http://localhost:11434/v1`, if it allows this page's origin.

### Which gateways a page can call

The harness's [guide to gateways](https://github.com/AJayClauGermany/corduroy-harness/blob/main/docs/how-to/use-a-model-gateway.md) lists more, but a browser only reaches those that allow it (CORS). Asked on 31 December 2026 with a made-up key, as a page would:

| Gateway                            | From a page                                            | `base_url`                                                                 |
| ---------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| OpenRouter, Kilo                   | Yes, built in                                          |                                                                            |
| Groq                               | Yes                                                    | `https://api.groq.com/openai/v1`                                           |
| Gemini                             | Yes                                                    | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| Mistral                            | Yes                                                    | `https://api.mistral.ai/v1`                                                |
| Hugging Face                       | Yes                                                    | `https://router.huggingface.co/v1`                                         |
| Cerebras, Vercel                   | Allowed, but the page cannot read why a key is refused | `https://api.cerebras.ai/v1`, `https://ai-gateway.vercel.sh/v1`            |
| OpenCode Zen, Ollama Cloud, NVIDIA | No. Use the native harness                             |                                                                            |

Of these only Kilo has been asked for a whole task from the page. The others got as far as refusing the key.

## What leaves the page

The page has no server. A web page cannot read your files, environment variables or other sites' logins, so none of that can leak. What does go out:

- **To the gateway and the model's maker:** your messages, the files and command output the model is shown, the page's address, and, as with any site, your IP address and browser version.
- **To package archives:** which packages the shell installs. `network = "none"` stops it.

When a session starts, the page closes itself. It adds a Content-Security-Policy that lets it connect to the gateways, the APIs and secrets' hosts the session has by then, the package archives, and, if the model runs in the tab, its download. The browser holds the page and its workers to that, and only a reload lifts it. So **add another API or secret before you select Start**. One added later is refused with a message that says to reload; the secret is kept over the reload, an edited agent file is not. The journal's `page.close` lists the hosts.

The built page also runs only its own scripts, named by digest, and the pinned model runtime. It shows no picture from another host, which is how a model's answer could otherwise carry something out. `pnpm dev` has the first policy left out.

What this does not do:

- A key is in the browser's storage while the page is open, so code that did run in the page could read it. An allowed host could still be sent it, and a policy does not stop a page from navigating elsewhere. Give a key a limit and an end.
- **Remember the key in this browser** stores it for the whole origin. On `<name>.github.io` that is every Pages site of that account. Browser extensions can read either storage.

## The shell

`bash` runs in a real Linux: [unkernel](https://github.com/pithings/unkernel), a Linux kernel compiled to WebAssembly, with Alpine. It is about 18 MB, starts in under a second, and then installs bash, git and Python (10 to 20 seconds). `packages` under `[workbench]` chooses others. Programs are emulated, so heavy work is slow: `npm install` of one small package takes about 15 seconds.

- **Network.** The guest reaches the Alpine, PyPI and npm archives, to read packages, and the hosts of the [keys you lend it](#lend-the-shell-a-key). Nothing else. `network = "none"` removes the archives.
- **Limits.** A command ends after 120 seconds, or with **Stop**, together with everything it started. Files over 64 KiB and binary files stay in the workspace, and the file panel only names them.
- **Browsers.** It needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27. Elsewhere the page uses Just Bash, a simulated shell with no network and no other programs, which is part of the page. **File system** says which is in use, and the journal records a fallback with its reason. `shell` under `[workbench]` can insist on either.

## Lend the shell a key

**Credentials** keeps secrets: a name, a value, and the one host the value goes to. Corduroy's own secret store decides each use, by the whole address of the request. By default the shell has none of them.

Tick **Let the shell use it, masked** and programs find a stand-in in a variable, `$OPENROUTER_API_KEY` for `openrouter`. When a program sends the stand-in to the secret's host, the page puts the real value in on the way out, and takes it out of the answer if the host repeats it. To see it with your own key, for nothing:

```text
!echo $OPENROUTER_API_KEY
!wget -qO- --header "Authorization: Bearer $OPENROUTER_API_KEY" https://openrouter.ai/api/v1/key
!wget -qO- --header "Authorization: Bearer $OPENROUTER_API_KEY" https://example.com/
```

The first shows the stand-in, the second is answered with your key's limits, and the third finds no such host. **Session log** has a `secret.send` for each use and a `secret.refuse` for each request kept back.

A value goes out only over HTTPS, only to its host, and only in a header that carries credentials (`Authorization`, `X-Api-Key` and the like, `git`'s and `curl -u`'s form included). In an address or another header the request is refused, since others may read those. In a body the stand-in stays a stand-in. A request with a value in it follows no redirect.

What this does not do:

- It hides the key, not what the key can do. The agent can spend it at its own host, and send that host anything in the workspace. Give the key a limit.
- A host that repeats the key in another encoding is not caught.
- The host has to let web pages call it, as OpenRouter and `api.github.com` do. github.com does not, so `git push` there does not work.

## Run a model in the tab

The first **Load model** or model chat turn downloads Transformers.js, its ONNX runtime, and the 4-bit **LFM2.5-350M** model. Budget about 294 MB for the weights plus the tokenizer and runtime. The browser can reuse cached assets on later visits. First use needs internet access, and cache retention depends on the browser. **Auto** tries WebGPU, then WebAssembly on the CPU if GPU initialization or generation fails. Select **CPU** to use it directly. [Quantized model and usage](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX)

### Load a model from your computer

In **Model**, choose a folder or drop it onto the panel. If the model files are together in one directory you can also use **Choose files** and select them all. Select **Load model** or send a chat message to start inference. Expand the panel to inspect the architecture, context window, weight size and available weight variants. **Use default** switches back to LFM2.5-350M. **New session** keeps the model, weight variant, runtime, and any loaded weights in the current tab. Reloading or closing the tab releases them.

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

Every session starts with `/workspace/corduroy.toml`. Expand **Corduroy harness** to read the active document alongside the file produced by `corduroy init ollama` at the embedded harness revision. Open **Configuration** to edit each browser setting with its TOML key, description and default. Change the system prompt, select or create a provider, import a model, set run and model limits, or adjust the browser runtime there. **File viewer** and the harness panel also let you edit the active document. A valid save applies to the next run. **Model** updates the model name in the file, and **New session** restores the initial configuration for the selected model. [Browser agent file](src/lib/corduroy.toml) · [Upstream agent-file reference](https://github.com/AJayClauGermany/corduroy-harness/blob/c716f83786dc124db4046149337daa6e804aa60b/docs/reference/agent-file.md)

| Agent-file setting                  | Browser behavior                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system`, `provider`, `model`       | Sets the system prompt prefix, selects the named provider table, and identifies the selected ONNX model. A model in the tab uses `kind = "browser"`, one behind an API `kind = "openai-compatible"`. The system prefix can use `{workspace}` for `/workspace`.                                                                                                                        |
| `max_turns`                         | The initialized file sets 50 model requests per chat message, matching native init. Omitting the key uses Corduroy’s default of 25. Zero stops before the first request.                                                                                                                                                                                                              |
| `max_seconds`, `max_output_tokens`  | Optional time and total generated-token budgets per run. Corduroy checks both before each model request, counting output from the token usage the browser reports, and records `time-limit` or `output-limit` as the run's end. The browser's timer also cancels a pending request at the deadline. Tools from a completed response finish before the next request checks the budget. |
| `[providers.main]`                  | `temperature`, `streaming` and `max_tokens` control generation. The initialized temperature is 0.1. Omitting it uses the model’s sampling settings.                                                                                                                                                                                                                                   |
| `[providers.main.models."<model>"]` | `context_tokens` and `output_tokens` supply model-specific budgets. The loaded model’s physical context bounds generation.                                                                                                                                                                                                                                                            |
| `[secrets.<name>]`                  | Names a key the browser keeps. The table is empty: a value written here is refused.                                                                                                                                                                                                                                                                                                   |
| `log`                               | Where the browser keeps this session’s live JSON Lines journal. The default is `{data}/log.jsonl`, which resolves to `/workspace/.corduroy/log.jsonl`.                                                                                                                                                                                                                                |
| `[workbench]`                       | Browser-specific options for planning, attaching a file, the secrets lent to the shell (`masked`), selecting the runtime, choosing a weight variant, and the shell with its `packages` and `network`. These controls write through to TOML.                                                                                                                                           |

**Max tokens per response** accepts a positive whole number. Clear it for **Automatic**. For example, a local model with a 32,768-token context and no declared output limit gets an 8,192-token response budget. An explicit `max_tokens` takes priority, followed by the model entry’s `output_tokens`, then the loaded model’s `max_new_tokens`. When none is set, the browser uses a quarter of the context with a 1,024-token floor, or 4,096 if the context is unknown. Each pass fits its output into the space left after tokenizing the messages and tools. **Corduroy harness → Model calls** shows that effective budget.

The active file lists native-only options as commented examples, including other providers, kernels, MCP servers, extensions, add-ons, grants and experimental settings. Activating an unsupported key produces a validation error. The browser supplies its own shell and tools. File attachment and the optional planning pass belong to the workbench. A valid manual shell edit also updates the configuration. Model tool calls cannot change the active agent file.

## Inspect the session journal

Select `.corduroy/log.jsonl` in **File system**, click the path in **Session log**, or enter `!cat .corduroy/log.jsonl` in chat. The journal exists as soon as the session opens. It starts with Corduroy’s version 4 header. Each subsequent line is a JSON array containing one commit, as Corduroy’s own store writes it, starting with the harness’s `session/start`. The embedded harness writes whole event batches, including messages, tool calls and run outcomes. The journal is the conversation: each chat turn shows the model what Corduroy recorded, the last three chat turns of it for a model in the tab. Browser events are recorded through the same harness under `workbench/` topics, with the source `plugin:workbench`. Text the model is still writing is shown live and never recorded; the reply is the `message` event.

Change **Configuration → Agent and run limits → Session log path** to move the journal with its complete history. An occupied destination is rejected. The active journal is append-only and stays in this tab’s workspace. **New session** starts a fresh journal. [Upstream event format](https://github.com/AJayClauGermany/corduroy-harness/blob/c716f83786dc124db4046149337daa6e804aa60b/docs/reference/events.md)

## Trace a tool call

**Configuration → Plan before acting** gives a model in the tab one extra pass at the start of a model turn. It drafts up to three steps before the harness enables tool execution. The worker uses a separate budget of up to 96 tokens for this pass. Expand **Action plan** in chat to read the proposed steps once planning finishes. Each turn keeps intermediate replies and tool calls in order. Expand a tool to inspect its input and result. Enable **Debug** in the chat header to reveal context assembly, model loading, model requests, and links to the corresponding session log events. The option defaults to off. Liquid AI publishes a separate checkpoint for native reasoning. [350M chat template](https://huggingface.co/onnx-community/LFM2.5-350M-ONNX/blob/main/chat_template.jinja) · [Liquid AI Thinking model](https://docs.liquid.ai/lfm/models/lfm25-1.2b-thinking)

Chat formats Markdown as replies arrive, including lists, tables, links and fenced code. Expanded reasoning and plans use the same formatting. Tool inputs, results and session log events retain their original text.

Type `!ls -la` in chat to list the example files before loading the model. Try `!echo hello > hello.txt` followed by `!cat hello.txt`. Direct commands use the same shell as the model’s `bash` tool. Output and errors appear under **Workspace shell** and in **Session log**. These manual checks stay out of model history.

1. Send `Create greeting.txt containing Hello from Corduroy. Use the write tool.`
2. Select `greeting.txt` in **File system** to inspect the result. Try `Use bash to count the words in greeting.txt.`
3. Open **Session log**. Inspect `workbench/request/send` to see the tool definitions and messages. Corduroy's `tool/start` and `tool/result` events trace execution. The next model request includes the result.
4. **Stop** cancels a download or generation. **New session** resets the workspace.

Expand **Corduroy harness** after a tool call to compare prompt and output token counts across passes in the latest turn. Select **Harness request** on a pass to inspect the messages and tool definitions Corduroy supplied. To keep a trace across a session reset, expand **Session log** and select **Download log (.json)**. The export includes every event.

The browser exposes four tools to Corduroy's standard loop. `read` reads a workspace text file, `write` creates or replaces one, and `edit` replaces a unique literal match. The `bash` tool runs a command in [the session’s shell](#the-shell). Commands start in `/workspace`. Try `!find . -name '*.md'` or `!mkdir -p reports && grep -in corduroy *.md > reports/matches.txt`. Shell changes appear in the file viewer, including nested files. The model and session log receive the command’s exit code, stdout and stderr. A command that exits non-zero still counts as a call that ran: its `tool/result` is `ok`, with the exit status recorded as `returned`, and chat shows it as **Exit 1** rather than **Failed**. A call that could not run (a refused write, a missing file) is **Failed**, and the journal says why as `error`. Just Bash, where it is the shell, is built into the page and runs with its hardened limits. [Just Bash](https://github.com/vercel-labs/just-bash)

## Development

Use Node.js 24 and pnpm 10.16.0. Run `pnpm install` followed by `pnpm dev` for development. Both first run `scripts/linux.mjs`, which puts the kernel and the Alpine image in `public/linux/`, checked against a digest. `pnpm build` writes `dist/`: the page as one HTML file, and `linux/` beside it.

- `src/lib/session.svelte.js` connects the panels, session settings, event log, and cancellation.
- `src/lib/HarnessTrace.svelte` displays each model call's token counts, time and cost. `src/lib/PanelDetails.svelte` contains the expanded panel statistics and log export.
- `src/lib/corduroy/` is the harness's own build for a web page, `corduroy-web`: the core and the loop bound to JavaScript as `Agent`. The workbench adds nothing to it in Rust.
- `src/lib/harness.js` hooks the workbench into that `Agent`: the browser model as its provider, the agent file's run limits as its budgets, and the workspace tools as an extension. Each tool is marked `errand: true`, so the call waits in the journal while the browser does the work, and the agent carries the calls out one at a time and in order, records a thrown error as a failed call, and cuts a long result to the tool's budget. One agent serves the whole session; it is made again over the journal's events when the run limits change. `src/lib/workspace-tools.js` implements the workspace operations.
- `src/lib/hosted-model.js` asks a model behind an API: streaming, retries, and reasoning sent back as it came. `src/lib/gateways.js` holds the gateways of the start screen, with their catalogues and starting sets, `src/lib/openrouter.js` the sign-in, and `src/lib/keys.js` keeps the keys.
- `src/lib/reach.js` says where the page may connect: the built page's policy, which `scripts/standalone.mjs` writes into it, and the narrower one of a session. A new version of the model runtime has to be named there.
- `src/lib/linux-worker.js` runs the guest in a worker and answers its requests to the package archives. `src/lib/linux.js` is the page's side of it, with the same shape as Just Bash.
- `src/lib/masked.js` puts a secret's value in place of its stand-in, and back. `src/lib/guest-gateway.js` is the guest's way to the hosts of its secrets, and `src/lib/guest-tls.js` the page's end of HTTPS for it: a TLS 1.3 server with certificates that only the guest trusts. It protects nothing, since both ends are in the tab. The browser's own HTTPS carries the request on.
- `src/lib/model-worker.js` uses Transformers.js 4.0.0 for the default and 4.3.2 for local ONNX imports in a dedicated worker. `src/lib/model-protocol.js` decodes tool calls as data.
- `pnpm test` exercises the compiled harness with a scripted provider, including tool dispatch, follow-up requests, cancellation and turn limits. `node tests/browser.mjs` drives the built page in Chromium from the start screen to an answer, with OpenRouter played by the test, then lends the shell a key and tries to get it out, and tries to reach a host the page is closed to. It also asks Kilo without a key, and opens the page from disk. It needs Playwright, and is not part of the workflow. `pnpm check` runs the repository's format, lint and Svelte checks.

### Publish to GitHub Pages

In the repository, select **Settings → Pages → Build and deployment → Source → GitHub Actions**. Each push to `main` then runs the checks, tests, and production build. After they pass, the workflow publishes `dist/` to Pages. Open the deployment link in the workflow run to visit the workbench. [Publishing workflow](.github/workflows/pages.yml) · [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

Commit source and dependency lockfile changes to Git. The build generates the site from those inputs and the checked-in `src/lib/corduroy/`. To move to a newer harness, rebuild and commit that directory using the steps below. The published HTML includes the Svelte interface, model worker, and harness. Visitors download Linux when a session starts, and Transformers.js, ONNX Runtime and the default model when a model is loaded in the tab. The Linux kernel is under the GPL, version 2: `dist/linux/` carries its licence and `THIRD-PARTY.md`, which says where its source is.

### Rebuild the harness

`src/lib/corduroy/` holds `corduroy-web` as wasm-bindgen bound it, and `REVISION` names the harness commit it was built from (`f0f140298ba403bbfe360ba53f864f66ba581798`). Rebuilding it needs a sibling checkout named `corduroy-harness` (or `CORDUROY_HARNESS` naming one), Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen` of the version the harness's `Cargo.lock` holds, and `wasm-opt` (or `npx`, which fetches binaryen). [Corduroy source at the build revision](https://github.com/AJayClauGermany/corduroy-harness/tree/f0f140298ba403bbfe360ba53f864f66ba581798) · [corduroy-web](https://github.com/AJayClauGermany/corduroy-harness/blob/f0f140298ba403bbfe360ba53f864f66ba581798/web/README.md)

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
scripts/corduroy-web.sh
pnpm test
pnpm build
```
