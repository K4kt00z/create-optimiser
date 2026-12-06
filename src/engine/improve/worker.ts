import type { Overrides } from '../kinetics/sources';
import { parseSchematic } from '../nbt/parse';
import { runSuggestions, type SuggestEvent } from './suggest';

export interface RunMessage { type: 'run'; bytes: Uint8Array; overrides: Overrides | undefined; runId: number }
/** One event of run `runId`. A run ends with `done` or `error`, unless a newer run superseded it. */
export interface WorkerReply { runId: number; event: SuggestEvent }

let latest = -Infinity;

/**
 * Runs the suggestions for one `run` message, posting each event. A message with a newer `runId` makes the older
 * run stop at its next event without posting anything more (not even `done`). An unreadable file or a failing run
 * posts one `error` event (if the run is still the latest) and nothing after it. `run` is injectable for tests.
 */
export async function handleMessage(
  msg: RunMessage, post: (r: WorkerReply) => void, run: typeof runSuggestions = runSuggestions,
): Promise<void> {
  if (msg.type !== 'run') return;
  const runId = msg.runId;
  latest = runId;
  const fail = (e: unknown) => {
    if (latest === runId) post({ runId, event: { type: 'error', message: e instanceof Error ? e.message : String(e) } });
  };
  try {
    const s = await parseSchematic(msg.bytes);
    if (latest !== runId) return;
    for await (const event of run(s, msg.overrides)) {
      if (latest !== runId) return; // leaving the loop closes the generator
      post({ runId, event });
    }
  } catch (e) {
    fail(e);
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
  scope.onmessage = (e: MessageEvent<RunMessage>) => {
    handleMessage(e.data, (r) => scope.postMessage(r)).catch((err: unknown) => console.error('improve worker', err));
  };
}
