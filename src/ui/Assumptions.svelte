<script lang="ts">
  import { app, setOverride, clearOverride, setManualCranks } from './state.svelte';
  import { fmtPos, shortId } from './format';

  const report = $derived(app.report!);
  const rows = $derived(report.inputs.filter((i) => i.kind !== 'hand_crank'));
  const hasCranks = $derived(report.inputs.some((i) => i.kind === 'hand_crank'));
  const assumedKeys = $derived(new Set(report.assumptions.map((a) => `${a.kind}:${a.key}`)));

  const RANGE = {
    water_wheel: { min: -1, max: 1, step: 1, label: 'Flow' }, // Create's FlowScore is an int: -1, 0 or 1
    steam_engine: { min: 0, max: 1, step: 0.05, label: 'Efficiency' },
    windmill: { min: 1, max: 16, step: 1, label: 'RPM' },
    hand_crank: { min: 0, max: 0, step: 1, label: '' },
  } as const;
  const ORIGIN = { default: 'default', nbt: 'from file', override: 'edited' } as const;

  function onInput(e: Event, kind: (typeof rows)[number]['kind'], key: string) {
    const el = e.currentTarget as HTMLInputElement;
    const r = RANGE[kind];
    const v = el.valueAsNumber;
    const cur = report.inputs.find((i) => i.kind === kind && i.key === key)?.value ?? 0;
    let next = Number.isNaN(v) ? cur : Math.min(r.max, Math.max(r.min, v));
    if (kind === 'water_wheel') next = Math.round(next);
    if (next !== cur) setOverride(kind, key, next);
    // write the effective value back: Svelte will not re-set an unchanged value attribute
    el.value = String(next);
  }
</script>

{#if rows.length === 0 && !hasCranks}
  <p>No adjustable power sources in this schematic.</p>
{/if}

{#if hasCranks}
  <label class="cranks">
    <input type="checkbox" checked={!!app.overrides.manualCranks} onchange={(e) => setManualCranks(e.currentTarget.checked)} />
    Count hand cranks / valve handles as running (32 RPM)
  </label>
{/if}

{#if rows.length}
  <table>
    <thead>
      <tr><th scope="col">Source</th><th scope="col">Position</th><th scope="col">Value</th><th scope="col">Origin</th><th scope="col"><span class="sr">Reset</span></th></tr>
    </thead>
    <tbody>
      {#each rows as r (r.kind + r.key)}
        {@const range = RANGE[r.kind]}
        <tr>
          <td>{shortId(r.id)}</td>
          <td>{fmtPos(r.pos)}</td>
          <td>
            <label>
              <span class="sr">{range.label} for {shortId(r.id)} at {fmtPos(r.pos)}</span>
              <input type="number" min={range.min} max={range.max} step={range.step} value={r.value} onchange={(e) => onInput(e, r.kind, r.key)} />
            </label>
          </td>
          <td>
            <span class="badge" class:edited={r.origin === 'override'}>{ORIGIN[r.origin]}</span>
            {#if assumedKeys.has(`${r.kind}:${r.key}`)}<span class="badge assumed">assumed</span>{/if}
          </td>
          <td><button type="button" disabled={r.origin !== 'override'} onclick={() => clearOverride(r.kind, r.key)}>reset</button></td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  .cranks { display: block; margin-bottom: 0.75rem; }
  table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
  th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid #eef; }
  input[type='number'] { width: 5rem; }
  .badge { font-size: 0.75rem; padding: 0.1rem 0.45rem; border-radius: 10px; background: #eceef2; color: #345; margin-right: 0.2rem; }
  .badge.edited { background: #dfeaff; color: #137; }
  .badge.assumed { background: #e6e6f6; color: #335; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
