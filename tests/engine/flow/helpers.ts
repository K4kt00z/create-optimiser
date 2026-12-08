import { expect } from 'vitest';
import { analyze } from '../../../src/engine/analyze';
import { buildFlowGraph } from '../../../src/engine/flow/graph';
import type { FlowGraph, FlowNode } from '../../../src/engine/flow/types';
import type { BlockInstance, Schematic, Vec3 } from '../../../src/engine/types';

/** Shared builders for the v3a Task 3 flow tests (same conventions as graph.test.ts). */
export type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
export const sch = (blocks: B[], size: Vec3 = [10, 8, 8]): Schematic => ({
  size,
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});
export const flow = (s: Schematic): FlowGraph => buildFlowGraph(s, analyze(s));

/** Belt Controller NBT is an ABSOLUTE world position; use a non-zero origin like the v1 fixtures. */
const ORIGIN: Vec3 = [100, 64, -200];
const abs = (p: Vec3): number[] => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]];
const STEP: Record<string, Vec3> = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };

/** Horizontal belt from `start` along `facing`; with a v1 rpm of -64 on an east belt items travel east. */
export function belt(start: Vec3, length: number, facing = 'east'): B[] {
  const d = STEP[facing];
  const out: B[] = [];
  for (let k = 0; k < length; k++) {
    const part = length === 1 ? 'pulley' : k === 0 ? 'start' : k === length - 1 ? 'end' : 'middle';
    out.push({
      pos: [start[0] + d[0] * k, start[1], start[2] + d[2] * k],
      id: 'create:belt',
      props: { horizontal_facing: facing, slope: 'horizontal', part, casing: 'false' },
      nbt: { Controller: abs(start), IsController: k === 0 ? 1 : 0, Length: length, Index: k },
    });
  }
  return out;
}
export const motor = (pos: Vec3, facing: string, rpm: number): B => ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });

export const at = (g: FlowGraph, p: Vec3): FlowNode => {
  const n = g.nodes.find((x) => x.blocks.some((b) => b[0] === p[0] && b[1] === p[1] && b[2] === p[2]));
  if (!n) throw new Error(`no flow node at ${p}`);
  return n;
};
export const hasEdge = (g: FlowGraph, a: FlowNode, b: FlowNode): boolean => g.out[a.id].includes(b.id);
export const consistent = (g: FlowGraph): void => {
  g.out.forEach((os, i) => os.forEach((j) => expect(g.in[j]).toContain(i)));
  g.in.forEach((is, j) => is.forEach((i) => expect(g.out[i]).toContain(j)));
  g.nodes.forEach((n, i) => expect(n.id).toBe(i));
};
