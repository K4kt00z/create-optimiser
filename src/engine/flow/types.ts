import type { Direction } from '../kinetics/faces';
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
  /**
   * A fixed split with unequal shares (andesite tunnel): integer parts per output, `out` aligned with FlowGraph.out[id]
   * and `cont` with this node's entries in FlowGraph.continues (in order). Each output carries part / Σparts of the
   * node's flow. Absent: every output gets an equal share.
   */
  parts?: { out: number[]; cont: number[] };
  /** belt ranges that carry items: the direction items travel (horizontal part for a sloped belt) */
  dir?: Direction;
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
