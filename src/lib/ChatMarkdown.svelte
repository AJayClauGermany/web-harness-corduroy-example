<script>
  import { Streamdown } from "svelte-streamdown";

  let { content, streaming = false } = $props();
</script>

<div class="chat-markdown">
  <Streamdown
    {content}
    class="markdown-content"
    static={!streaming}
    renderHtml={false}
    allowedLinkPrefixes={["https://", "http://", "mailto:"]}
    allowedImagePrefixes={[]}
    blockedLink="label"
    controls={false}
  >
    {#snippet code({ token })}
      <pre><code>{token.text}</code></pre>
    {/snippet}
  </Streamdown>
</div>

<style>
  .chat-markdown {
    min-width: 0;
    overflow-x: auto;
    margin-top: 4px;
    color: var(--ink);
    font-size: 13px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .chat-markdown :global(.markdown-content > * + *) { margin-top: 0.55em; }
  .chat-markdown :global(p) { margin: 0; color: inherit; white-space: normal; }
  .chat-markdown :global(:is(h1, h2, h3, h4, h5, h6)) { margin: 0; line-height: 1.25; font-size: 1.05em; }
  .chat-markdown :global(h1) { font-size: 1.3em; }
  .chat-markdown :global(h2) { font-size: 1.15em; }
  .chat-markdown :global(:is(ul, ol)) { margin: 0; padding-left: 1.6em; }
  .chat-markdown :global(li + li), .chat-markdown :global(li > p + p) { margin-top: 0.2em; }
  .chat-markdown :global(blockquote) { margin: 0; padding-left: 0.75em; border-left: 3px solid var(--line); color: var(--muted); }
  .chat-markdown :global(code) { font: 0.92em var(--mono); background: var(--code-bg); border-radius: 3px; padding: 0.1em 0.25em; }
  .chat-markdown :global(pre) { margin: 0; padding: 8px; overflow-x: auto; white-space: pre; background: var(--code-bg); color: var(--ink); }
  .chat-markdown :global(pre code) { padding: 0; }
  .chat-markdown :global(a) { color: var(--link); text-decoration: underline; }
  .chat-markdown :global(table) { border-collapse: collapse; font-size: inherit; }
  .chat-markdown :global(:is(th, td)) { border: 1px solid var(--line); padding: 3px 6px; }
</style>
