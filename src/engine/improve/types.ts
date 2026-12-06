import type { AnalysisReport, Vec3 } from '../types';

/** A position-addressed change to a schematic. Positions refer to the schematic as it is when the edit applies. */
export type Edit =
  | { kind: 'set-block'; pos: Vec3; id: string; props: Record<string, string>; keepNbt: boolean }
  | { kind: 'remove-block'; pos: Vec3 }
  | { kind: 'set-nbt-int'; pos: Vec3; tag: string; value: number }
  | { kind: 'trim'; offset: Vec3; size: Vec3 }; // new pos = old pos − offset; new size = size

/**
 * What an edit list does, from the before/after analyses. Every `pos` is in the BEFORE schematic's coordinates
 * (the build the user loaded). Lists hold only entries that changed.
 */
export interface Effect {
  /** opsBefore/After: opsPerMin, 0 when the machine is stopped (overstress/conflict), null when not modelled or rpm 0. */
  machines: { pos: Vec3; id: string; rpmBefore: number; rpmAfter: number; opsBefore: number | null; opsAfter: number | null; approximate: boolean }[];
  /** fill = used / capacity (capacity 0: 0 if used 0, else Infinity); `pos` is the network's first block in posKey order. */
  networks: { pos: Vec3; fillBefore: number; fillAfter: number; assumed: boolean }[];
  /** block count changes, sorted by id */
  materials: { id: string; delta: number }[];
  /** unmodelled speed-sensitive blocks whose |rpm| increased; sorted desc by count, then id */
  alsoFaster: { id: string; count: number }[];
  size?: { before: Vec3; after: Vec3; offset: Vec3 };
}

export interface VerifyOptions { allowSlower?: boolean; fixesOverstress?: boolean; trimOffset?: Vec3 }

export interface VerifyResult { ok: boolean; reasons: string[]; effect: Effect; after: AnalysisReport }
