import type { Vec3, Warning } from '../types';

export type FlowKind = 'belt' | 'depot' | 'funnel' | 'tunnel' | 'chute' | 'arm' | 'machine' | 'basin' | 'storage' | 'outside' | 'not_followed';
export type CapSource = 'file' | 'assumed' | 'default_config';

export interface FlowNode {
  id: number;
  kind: FlowKind;
  blockId: string;
  /** member blocks; a chute run lists them in travel order (where items enter first) */
  blocks: Vec3[];
  /** items/min; Infinity = no limit */
  capacity: number;
  source: CapSource;
  split: 'overflow' | 'fixed';
  /** e.g. 'not moving' */
  reason?: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  out: number[][];
  in: number[][];
  /** unlimited supply (storage emptied by funnel/arm, open ends) */
  entries: number[];
  /** fed only by not-followed blocks */
  feeds: { node: number; pos: Vec3; id: string }[];
  /** flows into not-followed blocks */
  continues: { node: number; pos: Vec3; id: string }[];
  warnings: Warning[];
}
