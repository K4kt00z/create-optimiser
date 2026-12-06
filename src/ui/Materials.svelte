<script lang="ts">
  import { app } from './state.svelte';
  const mats = $derived(app.report!.materials);
</script>

<table>
  <thead><tr><th scope="col">Block</th><th scope="col">Count</th></tr></thead>
  <tbody>
    {#each mats as m}
      <tr><td>{m.id}</td><td class="n">{m.count.toLocaleString('en-US')}</td></tr>
    {/each}
  </tbody>
</table>

<style>
  table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
  th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid #eef; }
  .n { font-variant-numeric: tabular-nums; }
</style>
