<script lang="ts">
  import { app, select } from './state.svelte';
  import { fmtSU, fmtRpm, fmtPos, shortId } from './format';
  import { posKey } from '../engine/types';

  const STATUS = { ok: 'OK', no_source: 'No power source', conflict: 'Conflict' } as const;
  const report = $derived(app.report!);
</script>

{#if report.networks.length === 0}
  <p>No kinetic networks found in this schematic.</p>
{/if}
{#each report.networks as n (n.id)}
  {@const pct = n.capacity > 0 ? Math.min(100, (n.used / n.capacity) * 100) : n.used > 0 ? 100 : 0}
  <section class="net">
    <h3>
      Network {n.id}
      {#if n.status !== 'ok' || !n.overstressed}<span class="badge" class:bad={n.status !== 'ok'}>{STATUS[n.status]}</span>{/if}
      {#if n.overstressed}<span class="badge red">Overstressed</span>{/if}
      {#if n.assumed}<span class="badge assumed">assumed</span>{/if}
    </h3>
    <div class="bar" role="meter" aria-label="Stress used" aria-valuemin="0" aria-valuemax={n.capacity} aria-valuenow={n.used}>
      <div class="fill" class:red={n.overstressed} style="width: {pct}%"></div>
    </div>
    <p class="nums">{fmtSU(n.used)} / {fmtSU(n.capacity)} SU</p>
    {#if n.sources.length}
      <ul class="sources">
        {#each n.sources as s}
          {@const k = posKey(s.pos)}
          <li>
            <button type="button" class="row" class:sel={app.selected === k} onclick={() => select(app.selected === k ? undefined : k)}>
              {shortId(s.id)} at {fmtPos(s.pos)}: {fmtRpm(Math.abs(s.rpm))} RPM
              {#if s.assumed}<span class="badge assumed">assumed</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/each}
<p class="note">Values from Create 6.0.10 defaults (Minecraft 1.21.1). Servers with changed stress settings will differ.</p>

<style>
  .net { border: 1px solid #dde; border-radius: 6px; padding: 0.5rem 0.75rem; margin-bottom: 0.75rem; }
  h3 { margin: 0 0 0.4rem; font-size: 1rem; display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
  .badge { font-size: 0.75rem; font-weight: 600; padding: 0.1rem 0.45rem; border-radius: 10px; background: #dff3e6; color: #164; }
  .badge.bad { background: #fde8c8; color: #741; }
  .badge.red { background: #fbd5d5; color: #a00; }
  .badge.assumed { background: #e6e6f6; color: #335; }
  .bar { height: 12px; background: #e8eaee; border-radius: 6px; overflow: hidden; }
  .fill { height: 100%; background: #3a8; }
  .fill.red { background: #c33; }
  .nums { margin: 0.25rem 0; font-variant-numeric: tabular-nums; }
  .sources { list-style: none; margin: 0; padding: 0; }
  .row { all: unset; display: block; cursor: pointer; padding: 0.2rem 0.3rem; border-radius: 4px; width: calc(100% - 0.6rem); }
  .row:hover { background: #f0f2f6; }
  .row:focus-visible { outline: 2px solid #26c; }
  .row.sel, .row.sel:hover { background: #fff3b8; }
  .note { color: #566; font-size: 0.85rem; }
</style>
