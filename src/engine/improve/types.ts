import type { Vec3 } from '../types';

/** A position-addressed change to a schematic. Positions refer to the schematic as it is when the edit applies. */
export type Edit =
  | { kind: 'set-block'; pos: Vec3; id: string; props: Record<string, string>; keepNbt: boolean }
  | { kind: 'remove-block'; pos: Vec3 }
  | { kind: 'set-nbt-int'; pos: Vec3; tag: string; value: number }
  | { kind: 'trim'; offset: Vec3; size: Vec3 }; // new pos = old pos − offset; new size = size
