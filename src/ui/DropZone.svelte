<script lang="ts">
  import { loadFile, app } from './state.svelte';
  let over = $state(false);
  let input: HTMLInputElement;

  function onDrop(e: DragEvent) {
    e.preventDefault();
    over = false;
    const f = e.dataTransfer?.files[0];
    if (f) loadFile(f);
  }
  function onPick(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const f = el.files?.[0];
    if (f) loadFile(f);
    el.value = '';
  }
</script>

<div
  class="drop"
  class:over
  class:compact={!!app.report}
  role="group"
  aria-label="Schematic upload"
  ondragover={(e) => { e.preventDefault(); over = true; }}
  ondragleave={() => (over = false)}
  ondrop={onDrop}
>
  <button type="button" class="pick" onclick={() => input.click()}>
    <strong>Drop a Create schematic (.nbt)</strong>
    <span>Your file never leaves your computer.</span>
  </button>
  <input bind:this={input} type="file" accept=".nbt" onchange={onPick} aria-label="Choose schematic file" hidden />
  {#if app.error}<p class="error" role="alert">{app.error}</p>{/if}
</div>

<style>
  .drop { border: 2px dashed #9aa; border-radius: 8px; padding: 0.5rem; text-align: center; background: #fafbfb; }
  .drop.over { border-color: #2a7; background: #eefaf3; }
  .pick { all: unset; cursor: pointer; display: flex; flex-direction: column; gap: 0.25rem; padding: 1.5rem; width: calc(100% - 3rem); }
  .compact .pick { padding: 0.5rem; width: calc(100% - 1rem); flex-direction: row; justify-content: center; gap: 1rem; }
  .pick:focus-visible { outline: 2px solid #26c; }
  .pick span { color: #566; }
  .error { color: #b00; margin: 0.5rem 0 0; }
</style>
