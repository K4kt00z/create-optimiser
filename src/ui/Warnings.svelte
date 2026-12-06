<script lang="ts">
  import { app, select } from './state.svelte';
  import { fmtPos } from './format';
  import { posKey } from '../engine/types';

  const report = $derived(app.report!);
  const overMax = $derived(report.blocks.filter((b) => b.overMax));
  const conflicts = $derived(
    report.conflicts.map((c) => ({ c, blocks: c.nodes.map((i) => report.blocks[i]).filter(Boolean) })),
  );
  const empty = $derived(
    !report.unknownBlocks.length && !report.warnings.length && !conflicts.length && !overMax.length,
  );
</script>

{#if empty}<p>No warnings.</p>{/if}

{#if conflicts.length}
  <h3>Conflicts</h3>
  <ul>
    {#each conflicts as { c, blocks }}
      <li>
        {c.message}
        {#each blocks.slice(0, 8) as b}
          <button type="button" class="pos" onclick={() => select(posKey(b.pos))}>{fmtPos(b.pos)}</button>
        {/each}
        {#if blocks.length > 8}<span>and {blocks.length - 8} more</span>{/if}
      </li>
    {/each}
  </ul>
{/if}

{#if overMax.length}
  <h3>Over the 256 RPM limit</h3>
  <ul>
    {#each overMax as b}
      <li>{b.id} at <button type="button" class="pos" onclick={() => select(posKey(b.pos))}>{fmtPos(b.pos)}</button>{#if b.rpm !== undefined} ({Math.abs(b.rpm)} RPM){/if}</li>
    {/each}
  </ul>
{/if}

{#if report.unknownBlocks.length}
  <h3>Unknown blocks</h3>
  <p class="hint">Not recognised; treated as non-kinetic.</p>
  <ul>
    {#each report.unknownBlocks as u}<li>{u.id} × {u.count.toLocaleString('en-US')}</li>{/each}
  </ul>
{/if}

{#if report.warnings.length}
  <h3>Warnings</h3>
  <ul>
    {#each report.warnings as w}
      <li>
        {w.message}
        {#if w.pos}<button type="button" class="pos" onclick={() => select(posKey(w.pos!))}>{fmtPos(w.pos)}</button>{/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  h3 { font-size: 1rem; margin: 0.75rem 0 0.25rem; }
  ul { margin: 0; padding-left: 1.2rem; }
  li { margin: 0.2rem 0; }
  .hint { color: #566; margin: 0; }
  .pos { font: inherit; font-size: 0.85rem; border: 1px solid #ccd; background: #f6f7fa; border-radius: 4px; cursor: pointer; padding: 0 0.3rem; margin-left: 0.25rem; }
</style>
