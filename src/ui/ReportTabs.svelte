<script lang="ts">
  import Overview from './Overview.svelte';
  import Machines from './Machines.svelte';
  import ItemFlow from './ItemFlow.svelte';
  import Materials from './Materials.svelte';
  import Warnings from './Warnings.svelte';
  import Assumptions from './Assumptions.svelte';
  import Improve from './Improve.svelte';
  import { app } from './state.svelte';

  const tabs = ['Overview', 'Machines', 'Item flow', 'Materials', 'Warnings', 'Assumptions', 'Improve'] as const;
  /** element-id-safe tab name ("Item flow" → "Item-flow") */
  const slug = (t: string) => t.replace(/ /g, '-');
  let active = $state<(typeof tabs)[number]>('Overview');

  const warnCount = $derived(
    app.report
      ? app.report.warnings.length + app.report.conflicts.length + app.report.unknownBlocks.length +
        app.report.blocks.filter((b) => b.overMax).length
      : 0,
  );

  function onKey(e: KeyboardEvent) {
    const i = tabs.indexOf(active);
    let n = i;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') n = (i + tabs.length - 1) % tabs.length;
    else return;
    e.preventDefault();
    active = tabs[n];
    document.getElementById(`tab-${slug(tabs[n])}`)?.focus();
  }
</script>

<div class="tabs" role="tablist" aria-label="Report sections">
  {#each tabs as t}
    <button
      role="tab"
      id="tab-{slug(t)}"
      aria-selected={active === t}
      aria-controls="panel-{slug(t)}"
      tabindex={active === t ? 0 : -1}
      class:active={active === t}
      onclick={() => (active = t)}
      onkeydown={onKey}
    >{t}{#if t === 'Warnings' && warnCount > 0} ({warnCount}){/if}</button>
  {/each}
</div>
<div role="tabpanel" id="panel-{slug(active)}" aria-labelledby="tab-{slug(active)}" class="panel">
  {#if active === 'Overview'}<Overview />
  {:else if active === 'Machines'}<Machines />
  {:else if active === 'Item flow'}<ItemFlow />
  {:else if active === 'Materials'}<Materials />
  {:else if active === 'Warnings'}<Warnings />
  {:else if active === 'Assumptions'}<Assumptions />
  {:else}<Improve />{/if}
</div>

<style>
  .tabs { display: flex; gap: 0.15rem; border-bottom: 1px solid #ccd; flex-wrap: wrap; }
  [role='tab'] { border: 1px solid transparent; border-bottom: none; background: none; padding: 0.4rem 0.6rem; white-space: nowrap; cursor: pointer; font: inherit; font-size: 0.95rem; border-radius: 4px 4px 0 0; }
  [role='tab'].active { background: #fff; border-color: #ccd; font-weight: 600; margin-bottom: -1px; }
  .panel { padding: 0.75rem 0; overflow: auto; }
</style>
