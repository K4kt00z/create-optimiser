<script lang="ts">
  import { app, select } from './state.svelte';
  import { fmtPos, fmtRpm, fmtSU, netStatusLabel, shortId } from './format';
  import { posKey } from '../engine/types';
  import { blockRateTexts } from './flowText';

  // Report blocks cover every kinetic block; anything else is looked up in the schematic.
  const info = $derived.by(() => {
    const k = app.selected;
    const r = app.report;
    if (!k || !r) return undefined;
    const b = r.blocks.find((x) => posKey(x.pos) === k);
    if (b) {
      const net = b.network !== undefined ? r.networks.find((n) => n.id === b.network) : undefined;
      return { id: b.id, pos: b.pos, block: b, net };
    }
    const s = app.schematic?.blocks.find((x) => posKey(x.pos) === k);
    return s ? { id: s.id, pos: s.pos, block: undefined, net: undefined } : undefined;
  });

  // Item rates: selecting a block wants item flow (see select), so they appear once it is computed.
  const items = $derived(app.flow && app.selected ? blockRateTexts(app.flow, posKey, app.selected) : []);
</script>

{#if info}
  <section class="selection" aria-label="Selected block">
    <header>
      <strong>{shortId(info.id)}</strong>
      <span class="pos">at {fmtPos(info.pos)}</span>
      <button type="button" class="close" aria-label="Clear selection" onclick={() => select(undefined)}>×</button>
    </header>
    {#if info.block && info.block.network !== undefined}
      {@const b = info.block}
      <dl>
        <dt>Network</dt>
        <dd>
          {b.network}
          {#if info.net}
            {@const label = netStatusLabel(info.net)}
            <span class="badge" class:bad={label !== 'OK'}>{label}</span>
            {#if info.net.assumed}<span class="badge assumed">assumed</span>{/if}
          {/if}
        </dd>
        <dt>RPM</dt>
        <dd class="n">{fmtRpm(Math.abs(b.rpm ?? 0))}{#if b.overMax}<span class="badge red">over {app.report!.maxRpm} RPM</span>{/if}</dd>
        <dt>Stress</dt>
        <dd class="n">{fmtSU(b.stress ?? 0)} SU</dd>
      </dl>
    {:else if info.block}
      <p class="muted">Kinetic block not modelled in v1: it does not rotate in this analysis.</p>
    {:else}
      <p class="muted">Not a kinetic block.</p>
    {/if}
    {#each items as t}<p class="items">{t}</p>{/each}
  </section>
{/if}

<style>
  .selection { border: 1px solid #ccd; border-radius: 6px; padding: 0.5rem 0.75rem; font-size: 0.9rem; background: #fafbfd; }
  header { display: flex; align-items: baseline; gap: 0.5rem; }
  .pos { color: #566; }
  .close { margin-left: auto; border: none; background: none; font-size: 1.1rem; cursor: pointer; color: #556; line-height: 1; }
  .close:focus-visible { outline: 2px solid #26c; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.15rem 0.75rem; margin: 0.4rem 0 0; }
  dt { color: #566; }
  dd { margin: 0; display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
  .n { font-variant-numeric: tabular-nums; }
  .items { margin: 0.3rem 0 0; font-variant-numeric: tabular-nums; }
  .muted { color: #667; margin: 0.4rem 0 0; }
  .badge { font-size: 0.75rem; font-weight: 600; padding: 0.1rem 0.45rem; border-radius: 10px; background: #dff3e6; color: #164; }
  .badge.bad { background: #fde8c8; color: #741; }
  .badge.red { background: #fbd5d5; color: #a00; }
  .badge.assumed { background: #e6e6f6; color: #335; }
</style>
