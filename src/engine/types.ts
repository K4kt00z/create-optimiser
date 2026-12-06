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
}

export interface Warning {
  code: string;
  message: string;
  pos?: Vec3;
}

export const posKey = (p: Vec3) => `${p[0]},${p[1]},${p[2]}`;
