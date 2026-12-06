<script lang="ts">
  import { app, select } from './state.svelte';
  import { fmtRpm, fmtOps, fmtPos, shortId } from './format';
  import { posKey } from '../engine/types';

  const machines = $derived(app.report!.machines);
  function toggle(k: string) { select(app.selected === k ? undefined : k); }
</script>

{#if machines.length === 0}
  <p>No processing machines found.</p>
{:else}
  <table>
    <thead>
      <tr><th scope="col">Machine</th><th scope="col">Position</th><th scope="col">RPM</th><th scope="col">Ops/min</th><th scope="col"><span title="Bottleneck">★</span></th></tr>
    </thead>
    <tbody>
      {#each machines as m (posKey(m.pos))}
        {@const k = posKey(m.pos)}
        <tr
          class:sel={app.selected === k}
          tabindex="0"
          aria-current={app.selected === k ? "true" : undefined}
          onclick={() => toggle(k)}
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(k); } }}
        >
          <td>{shortId(m.id)}</td>
          <td>{fmtPos(m.pos)}</td>
          <td class="n">{fmtRpm(Math.abs(m.rpm))}{#if m.assumed}<span class="badge assumed">assumed</span>{/if}</td>
          <td class="n">
            {#if m.stopped === 'overstressed'}<span class="stop">stopped (overstressed)</span>
            {:else if m.stopped === 'conflict'}<span class="stop">would break (conflict)</span>
            {:else if m.rate}
              {m.rate.approximate ? '≈' : ''}{fmtOps(m.rate.opsPerMin)}
              {#if m.assumed}<span class="badge assumed">assumed</span>{/if}
              <small title={m.rate.basis}>{m.rate.basis}</small>
            {:else if m.rpm === 0}0 (no power)
            {:else}rate not modelled{/if}
          </td>
          <td>{#if m.bottleneck}<span aria-label="Bottleneck">★</span>{/if}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
  th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid #eef; }
  .n { font-variant-numeric: tabular-nums; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: #f0f2f6; }
  tbody tr:focus-visible { outline: 2px solid #26c; }
  tr.sel, tr.sel:hover { background: #fff3b8; }
  .stop { color: #a00; font-weight: 600; }
  .badge { font-size: 0.75rem; padding: 0.1rem 0.45rem; border-radius: 10px; margin-left: 0.3rem; }
  .badge.assumed { background: #e6e6f6; color: #335; }
  small { color: #667; margin-left: 0.3rem; }
</style>
