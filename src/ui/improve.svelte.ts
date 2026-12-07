import { combine, COMBINE_REASON, type CombinedResult, type Rejection, type Suggestion } from '../engine/improve/suggest';
import { applyRawEdits, readRaw, writeRaw } from '../engine/improve/rawfile';
import type { RunMessage, WorkerReply } from '../engine/improve/worker';
import { posKey, type AnalysisReport } from '../engine/types';
import { app } from './state.svelte';

export interface ImproveState {
  running: boolean;
  /** candidates processed so far (suggested or rejected) */
  checked: number;
  /** candidates found (some no-benefit speed raises are dropped silently, so `checked` may stop short of this) */
  total: number;
  suggestions: Suggestion[];
  rejections: Rejection[];
  chosen: Set<string>;
  combined?: CombinedResult;
  /** set when the run failed; the run is over */
  error?: string;
  /** set when writing the improved file failed */
  downloadError?: string;
  /** posKeys outlined in the 3D view: the hovered suggestion's blocks, else the last clicked one's */
  readonly highlight: string[];
  hovered?: string;
  pinned?: string;
}

// Results replace whole arrays/sets (never mutated in place), so plain $state.raw is enough and nothing is proxied.
let running = $state(false);
let checked = $state(0);
let total = $state(0);
let suggestions = $state.raw<Suggestion[]>([]);
let rejections = $state.raw<Rejection[]>([]);
let chosen = $state.raw<Set<string>>(new Set());
let combined = $state.raw<CombinedResult | undefined>(undefined);
let error = $state<string | undefined>(undefined);
let downloadError = $state<string | undefined>(undefined);
let hovered = $state<string | undefined>(undefined);
let pinned = $state<string | undefined>(undefined);

const highlight = $derived.by(() => {
  const key = hovered ?? pinned;
  const s = key === undefined ? undefined : suggestions.find((x) => x.key === key);
  return s ? s.blocks.map(posKey) : [];
});

export const improve: ImproveState = {
  get running() { return running; },
  get checked() { return checked; },
  get total() { return total; },
  get suggestions() { return suggestions; },
  get rejections() { return rejections; },
  get chosen() { return chosen; },
  get combined() { return combined; },
  get error() { return error; },
  get downloadError() { return downloadError; },
  get highlight() { return highlight; },
  get hovered() { return hovered; },
  set hovered(v) { hovered = v; },
  get pinned() { return pinned; },
  set pinned(v) { pinned = v; },
};

let worker: Worker | undefined;
let runId = 0;

function reset() {
  running = false;
  checked = 0;
  total = 0;
  suggestions = [];
  rejections = [];
  chosen = new Set();
  combined = undefined;
  error = undefined;
  downloadError = undefined;
  hovered = undefined;
  pinned = undefined;
}

function onReply(e: MessageEvent<WorkerReply>) {
  const { runId: id, event } = e.data;
  if (id !== runId) return; // a superseded run
  switch (event.type) {
    case 'total': total = event.count; break;
    case 'suggestion': suggestions = [...suggestions, event.suggestion]; checked++; break;
    case 'rejected': rejections = [...rejections, event.rejection]; checked++; break;
    case 'done': running = false; break;
    case 'error': running = false; error = event.message; break;
  }
}

/**
 * Starts checking the loaded file with the current assumptions, cancelling any earlier run (the worker drops a run
 * once a newer runId arrives). Without a loaded file it only clears the results.
 */
export function startImprove(): void {
  reset();
  const id = ++runId;
  const bytes = app.bytes;
  if (!bytes || !app.schematic) return;
  try {
    worker ??= new Worker(new URL('../engine/improve/worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = onReply;
    worker.onerror = (e) => {
      if (runId !== id) return;
      e.preventDefault();
      running = false;
      error = e.message || 'the checker could not start';
    };
    // a copy, transferred: the main thread keeps the original for the download
    const copy = bytes.slice();
    const msg: RunMessage = { type: 'run', bytes: copy, overrides: $state.snapshot(app.overrides), runId: id };
    running = true;
    worker.postMessage(msg, [copy.buffer]);
  } catch (e) {
    running = false;
    error = e instanceof Error ? e.message : String(e);
  }
}

function recombine() {
  const s = app.schematic;
  const picked = suggestions.filter((x) => chosen.has(x.key));
  if (!s || picked.length === 0) {
    combined = undefined;
    return;
  }
  try {
    // app.report is analyze(app.schematic, app.overrides): reuse it rather than analysing the build again
    const report = app.report ? ($state.snapshot(app.report) as AnalysisReport) : undefined;
    combined = combine(s, $state.snapshot(app.overrides), picked, report);
  } catch {
    combined = { ok: false, reasons: [COMBINE_REASON], involved: picked.map((x) => x.key), effect: { machines: [], networks: [], materials: [], alsoFaster: [], alsoSlower: [] }, edits: [] };
  }
}

/** Ticks or unticks a suggestion; ticking one unticks the others in its exclusive group. Re-combines. */
export function toggle(key: string): void {
  const s = suggestions.find((x) => x.key === key);
  if (!s) return;
  const next = new Set(chosen);
  if (next.has(key)) next.delete(key);
  else {
    if (s.exclusiveGroup) {
      for (const o of suggestions) if (o.key !== key && o.exclusiveGroup === s.exclusiveGroup) next.delete(o.key);
    }
    next.add(key);
  }
  chosen = next;
  recombine();
}

/** Clears the 3D highlight (the Improve tab is closing). */
export function clearHighlight(): void {
  hovered = undefined;
  pinned = undefined;
}

/** `<name>-improved.nbt` for the loaded file name. */
export function improvedName(fileName: string | undefined): string {
  return `${(fileName ?? 'schematic').replace(/\.nbt$/i, '')}-improved.nbt`;
}

/** Writes the original file with the combined edits applied and offers it as a download. */
export async function download(): Promise<void> {
  const c = combined;
  const bytes = app.bytes;
  const name = improvedName(app.fileName);
  if (!c?.ok || !bytes) return;
  downloadError = undefined;
  let out: Uint8Array;
  try {
    out = await writeRaw(applyRawEdits(await readRaw(bytes), c.edits));
  } catch (e) {
    downloadError = e instanceof Error ? e.message : String(e);
    return;
  }
  const url = URL.createObjectURL(new Blob([out as BlobPart], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
