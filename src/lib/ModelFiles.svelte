<script>
  import { pickedFiles } from "./local-model.js";
  let { session } = $props();
  let folderInput = $state();
  let filesInput = $state();
  function pick(event) {
    const entries = pickedFiles(event.currentTarget.files);
    event.currentTarget.value = "";
    if (entries.length) session.importModel(() => entries);
  }
</script>
<div class="model-import">
  <input hidden type="file" multiple webkitdirectory bind:this={folderInput} onchange={pick} />
  <input hidden type="file" multiple bind:this={filesInput} onchange={pick} />
  <button class="small-btn" disabled={session.active} onclick={() => folderInput.click()}>Choose folder</button>
  <button class="small-btn" disabled={session.active} onclick={() => filesInput.click()}>Choose files</button>
  {#if session.localModel}
    <button class="small-btn" disabled={session.active} onclick={() => session.selectModel(null)}>Use default</button>
  {/if}
</div>
{#if session.importError}<div class="error" role="alert">{session.importError}</div>{/if}
