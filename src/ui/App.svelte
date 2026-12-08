<script lang="ts">
  import DropZone from './DropZone.svelte';
  import ReportTabs from './ReportTabs.svelte';
  import Credits from './Credits.svelte';
  import Viewer from './Viewer.svelte';
  import Selection from './Selection.svelte';
  import { app, syncFlow } from './state.svelte';
  import { startImprove } from './improve.svelte';
  import { untrack } from 'svelte';

  // A new report (new file or an Assumptions edit) restarts the improvement checks, cancelling the previous run.
  $effect(() => {
    void app.report;
    untrack(startImprove);
  });

  // Item flow, once the Item flow tab or the flow 3D mode has been shown (see wantFlow).
  $effect(syncFlow);
</script>

<main>
  <header>
    <h1>Create Optimiser</h1>
    {#if app.fileName && app.report}<span class="file">{app.fileName}</span>{/if}
  </header>
  <DropZone />
  {#if app.report}
    <div class="layout">
      <div class="left"><Viewer /><Selection /></div>
      <div class="report"><ReportTabs /></div>
    </div>
  {/if}
  <Credits />
</main>

<style>
  :global(body) { margin: 0; font-family: system-ui, sans-serif; color: #222; background: #fff; }
  main { max-width: 1400px; margin: 0 auto; padding: 1rem; display: flex; flex-direction: column; gap: 1rem; min-height: 100vh; box-sizing: border-box; }
  header { display: flex; align-items: baseline; gap: 1rem; }
  h1 { margin: 0; font-size: 1.5rem; }
  .file { color: #566; }
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1rem; flex: 1; }
  .left { min-width: 0; display: flex; flex-direction: column; gap: 0.5rem; }
  .report { min-width: 0; }
  @media (max-width: 800px) { .layout { grid-template-columns: 1fr; } }
</style>
