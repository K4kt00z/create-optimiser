import { parseSchematic, SchematicError } from '../engine/nbt/parse';
import { analyze } from '../engine/analyze';
import type { AnalysisReport, Schematic } from '../engine/types';
import type { Overrides } from '../engine/kinetics/sources';
import { analyzeFlow, type FlowReport } from '../engine/flow/analyze';
import { untrack } from 'svelte';

export interface AppState {
  schematic?: Schematic;
  report?: AnalysisReport;
  overrides: Overrides;
  selected?: string;
  error?: string;
  fileName?: string;
  /** the loaded file's original bytes (the improve worker reads them; the download edits them) */
  bytes?: Uint8Array;
  /** item-flow report for the current report; computed only once wanted (see wantFlow) */
  readonly flow?: FlowReport;
  /** "Couldn't analyse item flow: …" when analyzeFlow threw for the current report */
  readonly flowError?: string;
}

// Schematics can be large; keep them out of the deep reactive proxy.
let schematicRaw = $state.raw<Schematic | undefined>(undefined);
let bytesRaw = $state.raw<Uint8Array | undefined>(undefined);
const inner: Omit<AppState, 'schematic' | 'bytes' | 'flow' | 'flowError'> = $state({ overrides: {} });
/** the flow result and the report it was computed for (a stale entry is ignored) */
let flowRaw = $state.raw<{ report: AnalysisReport; flow?: FlowReport; error?: string } | undefined>(undefined);
let flowWanted = $state(false);
const currentFlow = () => (flowRaw && flowRaw.report === inner.report ? flowRaw : undefined);
export const app: AppState = {
  get schematic() { return schematicRaw; },
  set schematic(v) { schematicRaw = v; },
  get report() { return inner.report; },
  set report(v) { inner.report = v; },
  get overrides() { return inner.overrides; },
  set overrides(v) { inner.overrides = v; },
  get selected() { return inner.selected; },
  set selected(v) { inner.selected = v; },
  get error() { return inner.error; },
  set error(v) { inner.error = v; },
  get fileName() { return inner.fileName; },
  set fileName(v) { inner.fileName = v; },
  get bytes() { return bytesRaw; },
  set bytes(v) { bytesRaw = v; },
  get flow() { return currentFlow()?.flow; },
  get flowError() { return currentFlow()?.error; },
};

/**
 * Item flow is computed lazily (analyzeFlow takes ~200 ms on huge builds): from the first time the Item flow tab or
 * the flow 3D mode is shown or a block is selected, and for every report after that.
 */
export function wantFlow(): void {
  flowWanted = true;
}

/** Brings app.flow up to date with app.report once wanted. Run in an effect at the app root. */
export function syncFlow(): void {
  const r = app.report;
  const s = app.schematic;
  if (!flowWanted || !r || !s) return;
  if (untrack(() => flowRaw?.report === r)) return;
  try {
    flowRaw = { report: r, flow: analyzeFlow(s, $state.snapshot(r) as AnalysisReport) };
  } catch (e) {
    flowRaw = { report: r, error: `Couldn't analyse item flow: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const ERRORS: Record<string, string> = {
  litematic: 'This is a Litematica file. v1 reads Create schematics (.nbt) only.',
  worldedit: 'This is a WorldEdit schematic. v1 reads Create schematics (.nbt) only.',
  'not-nbt': "This doesn't look like a Create schematic.",
  'not-structure': "This doesn't look like a Create schematic.",
};

function rerun() {
  if (!app.schematic) return;
  try {
    // $state.snapshot: the engine must not receive reactive proxies
    app.report = analyze(app.schematic, $state.snapshot(app.overrides));
  } catch {
    app.error = 'Analysis failed for this schematic.';
    app.report = undefined;
  }
}

let loadSeq = 0;

export async function loadFile(f: File): Promise<void> {
  const seq = ++loadSeq;
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const schematic = await parseSchematic(bytes);
    if (seq !== loadSeq) return;
    app.schematic = schematic;
    app.bytes = bytes;
    app.overrides = {};
    app.selected = undefined;
    app.error = undefined;
    app.fileName = f.name;
    rerun();
  } catch (e) {
    if (seq !== loadSeq) return;
    app.schematic = undefined;
    app.bytes = undefined;
    app.report = undefined;
    app.selected = undefined;
    app.error = e instanceof SchematicError ? (ERRORS[e.code] ?? ERRORS['not-nbt']) : ERRORS['not-nbt'];
  }
}

type Kind = 'water_wheel' | 'steam_engine' | 'windmill' | 'hand_crank';
type MapField = 'waterWheelFlow' | 'engineEfficiency' | 'windmillRpm';
const FIELD: Partial<Record<Kind, MapField>> = {
  water_wheel: 'waterWheelFlow',
  steam_engine: 'engineEfficiency',
  windmill: 'windmillRpm',
};

export function setOverride(kind: Kind, key: string, value: number): void {
  const f = FIELD[kind];
  if (!f || !Number.isFinite(value)) return;
  app.overrides[f] = { ...(app.overrides[f] ?? {}), [key]: value };
  rerun();
}

export function clearOverride(kind: Kind, key: string): void {
  const f = FIELD[kind];
  if (!f || !app.overrides[f]) return;
  const m = { ...app.overrides[f] };
  delete m[key];
  app.overrides[f] = m;
  rerun();
}

export function setManualCranks(on: boolean): void {
  app.overrides.manualCranks = on;
  rerun();
}

/** Selects a block (posKey); a selection also wants item flow, so the selection panel can show the block's rate. */
export function select(key?: string): void {
  app.selected = key;
  if (key !== undefined) wantFlow();
}

/** The item line picked in the Item flow tab (outlined in 3D), for the flow report it was picked in. */
let flowPick = $state.raw<{ flow: FlowReport; line: number } | undefined>(undefined);
export const flowLine = {
  /** the picked line's id, while the current flow report is the one it was picked in */
  get line(): number | undefined { return flowPick && flowPick.flow === app.flow ? flowPick.line : undefined; },
  /** picks `id` (undefined clears); picking the picked line again clears it */
  toggle(id: number | undefined): void {
    const f = app.flow;
    flowPick = id === undefined || !f || flowLine.line === id ? undefined : { flow: f, line: id };
  },
};
