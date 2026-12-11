<!-- Adapted from the Neobrutalism Svelte card for a labelled workbench region. -->
<script>
  let { children, class: className = '', ...attributes } = $props()
</script>

<section data-slot="card" class={'panel ' + className} {...attributes}>
  {@render children()}
</section>
