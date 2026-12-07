<script lang="ts">
  import { app, select } from './state.svelte';
  import { improve } from './improve.svelte';
  import type { ViewMode, ViewerBlock, ViewerScene } from './viewer/scene';
  import { posKey, type BlockReport } from '../engine/types';

  const MODES: { id: ViewMode; label: string }[] = [
    { id: 'texture', label: 'Textured' },
    { id: 'network', label: 'By network' },
    { id: 'status', label: 'By status' },
  ];

  let mode = $state<ViewMode>('texture');
  let ready = $state(false);
  let failed = $state(false);
  let host: HTMLDivElement;
  let scene = $state.raw<ViewerScene | undefined>(undefined);

  // One scene (and canvas / GL context) per loaded schematic; everything is disposed on a new file or unmount.
  // three.js is loaded on demand so the upload page stays small.
  $effect(() => {
    if (!app.schematic) return;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', '3D view of the schematic. Drag to rotate, scroll to zoom, click a block to select it.');
    host.appendChild(canvas);
    let cancelled = false;
    let sc: ViewerScene | undefined;
    import('./viewer/scene').then(({ createScene }) => {
      if (cancelled) return;
      sc = createScene(canvas);
      sc.onPick((k) => select(k));
      failed = false;
      scene = sc;
    }).catch(() => {
      if (!cancelled) failed = true;
    });
    return () => {
      cancelled = true;
      sc?.dispose();
      canvas.remove();
      scene = undefined;
      ready = false;
    };
  });

  // Every schematic block, with the report's kinetic data where it has some. Recomputed only when the report changes.
  const blocks = $derived.by((): ViewerBlock[] => {
    const s = app.schematic;
    const r = app.report;
    if (!s || !r) return [];
    const kin = new Map<string, BlockReport>();
    for (const b of $state.snapshot(r.blocks)) kin.set(posKey(b.pos), b);
    return s.blocks.map((b) => {
      const k = kin.size ? kin.get(posKey(b.pos)) : undefined;
      return k ? { ...k, pos: b.pos, props: b.props } : { pos: b.pos, id: b.id, props: b.props };
    });
  });

  $effect(() => {
    const sc = scene;
    const r = app.report;
    if (!sc || !r) return;
    sc.setBlocks(blocks, mode, $state.snapshot(r.networks));
    ready = true;
  });

  $effect(() => {
    scene?.setSelected(app.selected);
  });

  $effect(() => {
    scene?.setHighlight(improve.highlight);
  });
</script>

<div class="viewer" bind:this={host} data-ready={ready ? 'true' : undefined} data-mode={mode}>
  <div class="modes" role="group" aria-label="Colour blocks">
    {#each MODES as m (m.id)}
      <button
        type="button"
        aria-pressed={mode === m.id}
        class:on={mode === m.id}
        onclick={() => (mode = m.id)}
      >{m.label}</button>
    {/each}
  </div>
  {#if mode === 'status'}
    <ul class="legend" aria-label="Status colours">
      <li><i style="background:#3aa856"></i>ok</li>
      <li><i style="background:#d93a3a"></i>overstressed / conflict</li>
      <li><i style="background:#8a8f96"></i>no source</li>
      <li><i class="outline"></i>bottleneck</li>
    </ul>
  {/if}
  {#if failed}<p class="fail">3D view unavailable: WebGL could not start in this browser.</p>{/if}
</div>

<style>
  .viewer { position: relative; min-height: 360px; height: min(70vh, 640px); border: 1px solid #ccd; border-radius: 6px; overflow: hidden; background: #eef1f5; }
  .viewer :global(canvas) { display: block; width: 100%; height: 100%; touch-action: none; }
  .modes { position: absolute; top: 0.5rem; left: 0.5rem; display: flex; border: 1px solid #aab; border-radius: 5px; overflow: hidden; background: #fff; z-index: 1; }
  .modes button { border: none; background: none; padding: 0.3rem 0.65rem; font: inherit; font-size: 0.85rem; cursor: pointer; color: #334; }
  .modes button + button { border-left: 1px solid #aab; }
  .modes button.on { background: #2b4c7e; color: #fff; }
  .modes button:focus-visible { outline: 2px solid #26c; outline-offset: -2px; }
  .legend { position: absolute; bottom: 0.5rem; left: 0.5rem; margin: 0; padding: 0.3rem 0.5rem; list-style: none; display: flex; flex-wrap: wrap; gap: 0.6rem; font-size: 0.75rem; background: rgba(255, 255, 255, 0.85); border-radius: 4px; z-index: 1; }
  .legend i { display: inline-block; width: 0.7rem; height: 0.7rem; margin-right: 0.25rem; vertical-align: -0.1rem; border-radius: 2px; }
  .legend i.outline { border: 2px solid #f2c200; box-sizing: border-box; }
  .fail { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; color: #667; }
</style>
