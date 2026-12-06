import { parseSchematic, SchematicError } from '../engine/nbt/parse';
import { analyze } from '../engine/analyze';
import type { AnalysisReport, Schematic } from '../engine/types';
import type { Overrides } from '../engine/kinetics/sources';

export interface AppState {
  schematic?: Schematic;
  report?: AnalysisReport;
  overrides: Overrides;
  selected?: string;
  error?: string;
  fileName?: string;
  /** the loaded file's original bytes (the improve worker reads them; the download edits them) */
  bytes?: Uint8Array;
}

// Schematics can be large; keep them out of the deep reactive proxy.
let schematicRaw = $state.raw<Schematic | undefined>(undefined);
let bytesRaw = $state.raw<Uint8Array | undefined>(undefined);
const inner: Omit<AppState, 'schematic' | 'bytes'> = $state({ overrides: {} });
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
};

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

export function select(key?: string): void {
  app.selected = key;
}
