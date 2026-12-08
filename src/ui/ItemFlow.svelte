<script lang="ts">
  import { app, flowLine, wantFlow } from './state.svelte';
  import { onDestroy } from 'svelte';
  import { fedFromText, flowHeadline, lineAssumed, lineLabel, otherLimitsText, partialTexts } from './flowText';
  import { posKey, type Vec3 } from '../engine/types';

  $effect(wantFlow);
  // like the Improve tab's highlight, the picked line's outline goes when the tab closes
  onDestroy(() => flowLine.toggle(undefined));

  const flow = $derived(app.flow);
  /** block id at a position, for storages named only by position (fedFrom) */
  const idAt = $derived.by(() => {
    const m = new Map<string, string>();
    for (const b of app.schematic?.blocks ?? []) m.set(posKey(b.pos), b.id);
    return (p: Vec3) => m.get(posKey(p));
  });
</script>

{#if app.flowError}
  <p class="error">{app.flowError}</p>
{:else if !flow}
  <p class="muted" role="status">Analysing item flow…</p>
{:else if flow.lines.length === 0}
  <p>No item lines found in this build.</p>
{:else}
  <ol class="lines">
    {#each flow.lines as l (l.id)}
      {@const partial = partialTexts(l)}
      {@const fed = fedFromText(l, idAt)}
      {@const other = otherLimitsText(l)}
      <li>
        <h3>
          <button type="button" class="pick" aria-pressed={flowLine.line === l.id} title="Outline this line's blocks in the 3D view"
            onclick={() => flowLine.toggle(l.id)}>{lineLabel(l.id)}</button>{#if partial.length}<span class="partial">(partial)</span>{/if}
        </h3>
        <p class="headline">
          {flowHeadline(l)}{#if lineAssumed(l)}<span class="badge assumed">assumed</span>{/if}
        </p>
        {#if fed}<p>{fed}</p>{/if}
        {#each partial as t}<p class="note">{t}</p>{/each}
        {#if other}<p class="muted">{other}</p>{/if}
      </li>
    {/each}
  </ol>
{/if}
{#if flow && flow.warnings.length}
  <h3>Notes</h3>
  <ul class="warnings">
    {#each flow.warnings as w}<li>{w.message}</li>{/each}
  </ul>
{/if}

<style>
  .lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.75rem; }
  .lines li { border-bottom: 1px solid #eef; padding-bottom: 0.6rem; }
  h3 { margin: 0 0 0.25rem; font-size: 1rem; }
  .pick { font: inherit; font-weight: 600; color: #2b4c7e; background: none; border: 1px solid transparent; border-radius: 4px; padding: 0 0.3rem; margin-left: -0.3rem; cursor: pointer; }
  .pick:hover { border-color: #aac; }
  .pick[aria-pressed='true'] { background: #00c8e6; border-color: #00a5be; color: #023; }
  .pick:focus-visible { outline: 2px solid #26c; outline-offset: 1px; }
  .partial { font-weight: normal; color: #741; margin-left: 0.4rem; font-size: 0.85rem; }
  p { margin: 0.15rem 0; font-size: 0.9rem; }
  .headline { font-weight: 600; font-variant-numeric: tabular-nums; }
  .note { color: #741; }
  .muted { color: #667; }
  .error { color: #a00; }
  .badge { font-size: 0.75rem; font-weight: 600; padding: 0.1rem 0.45rem; border-radius: 10px; margin-left: 0.4rem; }
  .badge.assumed { background: #e6e6f6; color: #335; }
  .warnings { font-size: 0.9rem; padding-left: 1.2rem; }
</style>
