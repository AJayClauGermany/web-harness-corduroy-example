# Working in this repository

Carry each requested task through implementation and verification in the workspace sandbox. Make routine, reversible decisions independently and preserve unrelated edits.

Use the build and test commands provided by the repository when available. When there is no automated check for a change, run the smallest local check that exercises it and report what you verified.

For public documentation, use the configured web search tool. Search with public API names, package versions, or generic error messages. Keep private project content out of search queries.

If a command fails, diagnose the cause and try a safe, in-scope alternative. If a step stays blocked, work through a simpler case that advances the same task within current permissions, or complete another independent part. Verify what you can. When further progress requires a decision, credentials, or additional permission, tell the user what you completed, what remains blocked, and the smallest action needed to continue.

## Git branches

After creating or switching to a branch, check its upstream with `git branch -vv`. Preserve an existing upstream. For a branch without one, check for the same branch on `origin`. If it exists, fetch it and set it as the upstream. If it is missing, publish the current branch with `git push --set-upstream origin HEAD`. Verify tracking afterward and report any remote operation that failed.

## Git attribution for Codex only

For new commits of Codex's work, use `Codex <codex@agent.invalid>` as both author and committer. When the active session provides the exact model ID used for the work, set `GIT_AUTHOR_NAME` and `GIT_COMMITTER_NAME` to `Codex (<model ID>)` for the committing process. Recheck the ID after a model switch. If it is unavailable, proceed with the default identity.

Check the staged diff and verify `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` in the same environment before committing. Keep the user's terminal and shared Git configuration independent of these settings.

When replaying an existing commit, preserve its original author and use the applicable Codex committer identity. Leave the user's staged work and existing commits intact unless the user requests changes to them.

## Svelte and Vite+

The intended stack is Svelte with Vite+ and pnpm. Once the project has its toolchain installed, use its local `vp` commands and package scripts for development and verification.

When dependencies need restoring and a lockfile exists, try `pnpm install --offline --frozen-lockfile` with the project store. If packages are missing, report the dependency download needed. Run applicable local checks and builds independently of any step that needs a browser preview.

- For Svelte questions, use the Svelte MCP server's `list-sections` and `get-documentation` tools to retrieve the relevant sections. The text index also links to separate Svelte, SvelteKit, CLI, and AI guides. [Svelte documentation index](https://svelte.dev/llms.txt)
- For Vite+ commands and configuration, start with the index and follow the relevant Markdown guide. [Vite+ index](https://viteplus.dev/llms.txt) · [Full text](https://viteplus.dev/llms-full.txt)
- For component APIs, use the shadcn-svelte index and its per-component Markdown pages. For neobrutalism variants, consult the component site and its published registry entries. [shadcn-svelte index](https://www.shadcn-svelte.com/llms.txt) · [Neobrutalism Svelte](https://neobrutalism-svelte.flenze.com/)
- For Tailwind utilities and integration details, consult the docs for the project's installed version. [Tailwind CSS docs](https://tailwindcss.com/docs)

## Reference checkout

Use the local checkout of `AJayClauGermany/corduroy-harness` as a read-only reference. Its location is the `corduroy-harness` read entry in `.codex/config.toml`. If the checkout moves, replace that entry with its new exact path and start a fresh session. Confirm its Git origin before relying on it. [Canonical repository](https://github.com/AJayClauGermany/corduroy-harness)
