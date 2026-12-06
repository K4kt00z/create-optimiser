<script lang="ts">
  import DropZone from './DropZone.svelte';
  import ReportTabs from './ReportTabs.svelte';
  import Credits from './Credits.svelte';
  import { app } from './state.svelte';
</script>

<main>
  <header>
    <h1>Create Optimiser</h1>
    {#if app.fileName && app.report}<span class="file">{app.fileName}</span>{/if}
  </header>
  <DropZone />
  {#if app.report}
    <div class="layout">
      <!-- VIEWER SLOT: Task 12 mounts Viewer.svelte here -->
      <div class="viewer" id="viewer-slot" aria-label="3D viewer placeholder">3D viewer placeholder</div>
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
  .viewer { min-height: 360px; border: 1px dashed #ccd; border-radius: 6px; display: grid; place-items: center; color: #889; background: #f8f9fb; }
  .report { min-width: 0; }
  @media (max-width: 800px) { .layout { grid-template-columns: 1fr; } }
</style>
