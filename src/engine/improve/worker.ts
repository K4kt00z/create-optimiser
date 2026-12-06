import type { Overrides } from '../kinetics/sources';
import { parseSchematic } from '../nbt/parse';
import { runSuggestions, type SuggestEvent } from './suggest';

export interface RunMessage { type: 'run'; bytes: Uint8Array; overrides: Overrides | undefined; runId: number }
/** One event of run `runId`. `error` is set (with a `done` event) when the file could not be read. */
export interface WorkerReply { runId: number; event: SuggestEvent; error?: string }

let latest = -Infinity;

/**
 * Runs the suggestions for one `run` message, posting each event. A message with a newer `runId` makes the older
 * run stop at its next event without posting anything more (not even `done`).
 */
export async function handleMessage(msg: RunMessage, post: (r: WorkerReply) => void): Promise<void> {
  if (msg.type !== 'run') return;
  const runId = msg.runId;
  latest = runId;
  let s;
  try {
    s = await parseSchematic(msg.bytes);
  } catch (e) {
    if (latest === runId) post({ runId, event: { type: 'done' }, error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (latest !== runId) return;
  for await (const event of runSuggestions(s, msg.overrides)) {
    if (latest !== runId) return; // leaving the loop closes the generator
    post({ runId, event });
  }
}

// Wire up only inside a worker (no `document`, a global `postMessage`); importing this module elsewhere is inert.
const g = globalThis as { document?: unknown; postMessage?: unknown };
if (typeof g.document === 'undefined' && typeof g.postMessage === 'function') {
  /** the bits of DedicatedWorkerGlobalScope used here (the project's lib is DOM, not WebWorker) */
  const scope = globalThis as unknown as {
    onmessage: ((e: MessageEvent<RunMessage>) => void) | null;
    postMessage(message: WorkerReply): void;
  };
  scope.onmessage = (e: MessageEvent<RunMessage>) => { void handleMessage(e.data, (r) => scope.postMessage(r)); };
}
