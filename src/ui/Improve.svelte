<script lang="ts">
  import { app } from './state.svelte';
  import { improve, toggle, download, clearHighlight } from './improve.svelte';
  import { alsoLines } from '../engine/improve/suggest';
  import { onDestroy } from 'svelte';

  onDestroy(clearHighlight);
  import { effectParts, fmtPos, shortId } from './format';
  import { posKey, type Vec3 } from '../engine/types';
  import type { Category } from '../engine/improve/types';

  const CATEGORY: Record<Category, string> = { speed: 'Speed', fix: 'Fix', cost: 'Cost', tidy: 'Tidy', size: 'Size' };
  const ASSUMPTION_LABEL = { water_wheel: 'flow', steam_engine: 'efficiency', windmill: 'RPM', hand_crank: 'running, RPM' } as const;

  /** machines whose rate rests on an assumed source value, by posKey (v1's "assumed" marker) */
  const assumedAt = $derived(new Set((app.report?.machines ?? []).filter((m) => m.assumed).map((m) => posKey(m.pos))));
  const isAssumed = (p: Vec3) => assumedAt.has(posKey(p));

  const edited = $derived((app.report?.inputs ?? []).filter((i) => i.origin === 'override'));
  const cranks = $derived(!!app.overrides.manualCranks);

  const combined = $derived(improve.combined);
  const n = $derived(improve.chosen.size);
  const summary = $derived.by(() => {
    if (!combined || n === 0) return '';
    const parts = [`Selected: ${n} change${n === 1 ? '' : 's'}`, ...effectParts(combined.effect, isAssumed)];
    // the same "Also faster: …" wording as the rows' warnings
    if (combined.effect.alsoFaster.length) parts.push(...alsoLines({ ...combined.effect, alsoSlower: [] }));
    parts.push(combined.ok ? 'OK' : combined.reasons.join('; '));
    return parts.join(' · ');
  });
  const involved = $derived(new Set(combined && !combined.ok ? combined.involved : []));
  const canDownload = $derived(n > 0 && !!combined?.ok);
  const finished = $derived(!improve.running && !improve.error);
  const r = $derived(improve.rejections.length);
</script>

<div class="improve">
  <div class="head">
    <button type="button" class="dl" disabled={!canDownload} onclick={() => download()}>Download improved .nbt</button>
    {#if summary}<p class="summary" class:bad={!combined?.ok}>{summary}</p>{/if}
  </div>
  {#if improve.downloadError}<p class="err">Couldn't write the improved file: {improve.downloadError}</p>{/if}

  {#if edited.length || cranks}
    <div class="note">
      <p>Suggestions use your edited assumptions (listed below); the downloaded file doesn't store them — re-enter them after re-loading.</p>
      <ul>
        {#each edited as i (i.kind + i.key)}
          <li>{shortId(i.id)} at {fmtPos(i.pos)}: {ASSUMPTION_LABEL[i.kind]} {i.value}</li>
        {/each}
        {#if cranks}<li>Hand cranks / valve handles counted as running</li>{/if}
      </ul>
    </div>
  {/if}

  {#if improve.running}
    <p class="progress" role="status">{#if improve.total}Checking {Math.min(improve.checked + 1, improve.total)} of {improve.total}…{:else}Checking…{/if}</p>
  {/if}
  {#if improve.error}<p class="err">Couldn't check improvements: {improve.error}</p>{/if}

  {#if improve.suggestions.length}
    <ul class="list">
      {#each improve.suggestions as s (s.key)}
        {@const effect = effectParts(s.effect, isAssumed)}
        <!-- hover/click only drive the 3D highlight; keyboard users get it through the checkbox's focus -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <li
          class:chosen={improve.chosen.has(s.key)}
          class:involved={involved.has(s.key)}
          class:lit={improve.pinned === s.key}
          onmouseenter={() => (improve.hovered = s.key)}
          onmouseleave={() => { if (improve.hovered === s.key) improve.hovered = undefined; }}
          onclick={() => (improve.pinned = s.key)}
          onfocusin={() => (improve.pinned = s.key)}
        >
          <label>
            <input type="checkbox" checked={improve.chosen.has(s.key)} onchange={() => toggle(s.key)} />
            <span class="cat {s.category}">{CATEGORY[s.category]}</span>
            <span class="title" title={s.detail}>{s.title}</span>
          </label>
          {#if effect.length}<div class="effect">{effect.join(', ')}</div>{/if}
          {#each s.warnings as w}<div class="warn">{w}</div>{/each}
        </li>
      {/each}
    </ul>
  {:else if finished}
    <p>No in-place improvements found for this build.</p>
    <p class="muted">Speed changes need a rotation speed controller or a creative motor in the network.</p>
  {/if}

  {#if r}
    <details class="rejected">
      <summary>{r} candidate {r === 1 ? 'change was' : 'changes were'} rejected as unsafe</summary>
      <ul>
        {#each improve.rejections as x}<li>{x.title} — {x.reasons.join(', ')}</li>{/each}
      </ul>
    </details>
  {/if}
</div>

<style>
  .improve { display: flex; flex-direction: column; gap: 0.6rem; font-size: 0.9rem; }
  .head { display: flex; flex-direction: column; gap: 0.4rem; }
  .dl { align-self: flex-end; font: inherit; padding: 0.35rem 0.8rem; border: 1px solid #2b4c7e; border-radius: 5px; background: #2b4c7e; color: #fff; cursor: pointer; }
  .dl:disabled { background: #eceef2; border-color: #ccd; color: #889; cursor: default; }
  .summary { margin: 0; padding: 0.4rem 0.6rem; background: #eef6ee; border-radius: 4px; }
  .summary.bad { background: #fbeaea; color: #8a1c1c; }
  .note { padding: 0.4rem 0.6rem; background: #f4f4fb; border-left: 3px solid #889; border-radius: 3px; }
  .note p { margin: 0 0 0.3rem; }
  .note ul { margin: 0; padding-left: 1.2rem; }
  .progress { margin: 0; color: #556; }
  .err { margin: 0; color: #a00; }
  .muted { margin: 0; color: #667; }
  p { margin: 0; }
  .list { list-style: none; margin: 0; padding: 0; }
  .list li { padding: 0.45rem 0.5rem; border-bottom: 1px solid #eef; cursor: pointer; }
  .list li:hover, .list li.lit { background: #e9f9fc; }
  .list li.involved { background: #fbeaea; }
  label { display: flex; align-items: baseline; gap: 0.5rem; cursor: pointer; }
  .cat { flex: none; width: 3rem; font-size: 0.75rem; font-weight: 600; color: #345; }
  .cat.speed, .cat.fix { color: #1b6a2e; }
  .cat.cost { color: #7a4b00; }
  .effect, .warn { margin-left: calc(3rem + 1.5rem + 0.5rem); }
  .effect { font-variant-numeric: tabular-nums; }
  .warn { color: #667; font-size: 0.82rem; }
  .rejected summary { cursor: pointer; color: #556; }
  .rejected ul { margin: 0.3rem 0 0; padding-left: 1.2rem; color: #556; }
</style>
