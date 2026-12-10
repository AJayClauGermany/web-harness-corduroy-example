# Corduroy workbench

An interactive Svelte workbench for following one agent turn from a chat message to a streamed response. The center cell contains a browser implementation of a small part of the [Corduroy harness](https://github.com/AJayClauGermany/corduroy-harness) loop. It assembles context, checks an optional credential, dispatches a provider request, and records events. SmolLM2-360M-Instruct generates the replies.

## Run locally

Use Node.js 24 and pnpm 10.16.0. From the repository root, run:

```sh
pnpm install
pnpm dev
```

Open the local URL printed by Vite+. To build and serve the production bundle, use `pnpm build` followed by `pnpm preview`. A prebuilt `dist/` can also be served with `python3 -m http.server 5173 --bind 127.0.0.1 --directory dist`.

## Try a turn

1. Choose `notes.md` in **File system**. Its contents appear in **File viewer**.
2. Choose **Summarize this file** in **Chat interface**, then send the message. The default WebGPU runtime downloads the pinned WebLLM module and quantized model assets on first use. Open the workbench on loopback or HTTPS in a WebGPU-capable browser.
3. Select `request.send` in **Session log** to inspect the assembled messages and generation settings. Step forward through `stream.delta` events to see which text appeared in chat.
4. Enable **Require session token** in **Configuration**. Send a message, inspect the credential check, then issue a temporary token in **Credentials** and retry.

The displayed `POST http://localhost/v1/chat/completions` represents an in-process transport. With the browser runtime, inference takes place on the device. The file system, configuration, chat, credentials and events live in memory for the current session. Reloading the tab or starting a new session resets them.

### Use an installed local model

On a machine running Ollama with `smollm2:360m` already installed, choose **Local · Ollama** in **Local model**. The same workbench streams real responses from `127.0.0.1:11434`. Opening the workbench with `?runtime=ollama` selects that runtime immediately. Both runtimes use the same fixed model family.

## Project layout

- `src/App.svelte` lays out the nine panels and hosts the event inspector, file editor, and field guide.
- `src/lib/session.svelte.js` coordinates a turn and owns the session state and event log.
- `src/lib/workbench.js` defines the panel order, initial workspace, and request construction.
- `src/lib/provider.js` loads the browser model and adapts each runtime’s output into streamed text.
- `src/lib/ui/Card.svelte` adapts the [Neobrutalism Svelte card](https://neobrutalism-svelte.flenze.com/docs/components/card) to the labelled grid panels. Its upstream license is alongside the component.

Run `pnpm test` for the request and stream tests, `pnpm check` for formatting, lint, and Svelte diagnostics, and `pnpm fix` to apply formatting and eligible lint fixes. Vite+ supplies oxfmt and oxlint.
