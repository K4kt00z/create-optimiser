import type { MachineRate } from './machines/rates';
import type { Conflict } from './kinetics/solve';
import type { Source } from './kinetics/sources';

export type Vec3 = [number, number, number];

export interface BlockInstance {
  pos: Vec3;
  id: string;
  props: Record<string, string>;
  nbt?: Record<string, unknown>;
}

export interface Schematic {
  size: Vec3;
  blocks: BlockInstance[];
  dataVersion?: number;
  /** Block entries the parser dropped because they were malformed (bad pos, state outside the palette). */
  skipped?: number;
  /** Entity positions only (absent when the file has none); not used by the analysis, kept for edits such as trim. */
  entities?: { pos: [number, number, number]; blockPos: Vec3 }[];
}

export interface Warning {
  code: string;
  message: string;
  pos?: Vec3;
}

export const posKey = (p: Vec3) => `${p[0]},${p[1]},${p[2]}`;

/**
 * One entry per kinetic block (graph node), in graph node order, so `Conflict.nodes` index into `blocks`.
 * `rpm` is signed relative to the block's positive axis direction; `stress` is impact × |rpm| in SU.
 * `network` is undefined for blocks that cannot rotate in v1 (unsupported blocks, the steam engine block).
 */
export interface BlockReport { pos: Vec3; id: string; network?: number; rpm?: number; stress?: number; overMax?: boolean }

/** `id` is the solver's network id (ids are not contiguous when inert blocks were left out). */
export interface NetworkReport {
  id: number;
  status: 'ok' | 'no_source' | 'conflict';
  capacity: number;
  used: number;
  overstressed: boolean;
  assumed: boolean;
  /** `rpm` is what the source generates (signed). */
  sources: { pos: Vec3; id: string; rpm: number; assumed: boolean }[];
  /** Only for status ok, not overstressed, with ≥2 modelled machines: the one with the lowest opsPerMin. */
  bottleneck?: Vec3;
}

/**
 * `rpm` / `rate` are what the machine would run at if its network worked. `stopped` says it does not: the network is
 * overstressed (Create stops it) or has a speed/direction conflict (Create breaks a block). `assumed` is the network's
 * stress `assumed` flag (its speed depends on an assumed source input).
 */
export interface MachineReport {
  pos: Vec3; id: string; network: number; rpm: number; rate: MachineRate | null; bottleneck: boolean;
  assumed: boolean;
  stopped?: 'overstressed' | 'conflict';
}

export interface AnalysisReport {
  size: Vec3;
  /** sorted desc by count, then by id */
  materials: { id: string; count: number }[];
  networks: NetworkReport[];
  machines: MachineReport[];
  blocks: BlockReport[];
  /** ids neither in the kinetics table nor known non-kinetic (e.g. other mods' blocks); sorted like materials */
  unknownBlocks: { id: string; count: number }[];
  /** assumptions behind sources that are still assumed (not overridden, no NBT value) */
  assumptions: NonNullable<Source['assumption']>[];
  /**
   * Every editable source input (water wheels, powered shafts, windmill bearings, hand cranks / valve handles, the
   * latter even when manualCranks is off), whether assumed or not. `value` is the effective value used.
   */
  inputs: { kind: NonNullable<Source['assumption']>['kind']; key: string; pos: Vec3; id: string; value: number; origin: 'default' | 'nbt' | 'override' }[];
  warnings: Warning[];
  conflicts: Conflict[];
  createVersion: '6.0.10';
  maxRpm: 256;
}
