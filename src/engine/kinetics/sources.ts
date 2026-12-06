import { loadStress } from '../data';
import { posKey, type Schematic, type Vec3, type Warning } from '../types';
import { DIRECTIONS, DIR_VEC, isPositive, type Direction } from './faces';
import type { KGraph } from './graph';

/** Override keys are `posKey` strings. */
export interface Overrides {
  waterWheelFlow?: Record<string, number>;
  engineEfficiency?: Record<string, number>;
  windmillRpm?: Record<string, number>;
  manualCranks?: boolean;
}

export interface Source {
  node: number;
  rpm: number;
  capacityPerRpm: number;
  assumed: boolean;
  assumption?: { kind: 'water_wheel' | 'steam_engine' | 'windmill' | 'hand_crank'; key: string; value: number };
}

const MAX_FILL = 4096;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const isDir = (v: unknown): v is Direction => typeof v === 'string' && (DIRECTIONS as readonly string[]).includes(v);

/** `convertToDirection`: positive axis directions keep the sign, negative ones negate. */
const convertToDirection = (x: number, facing: unknown): number => (isDir(facing) && !isPositive(facing) ? -x : x);

const isSailish = (id: string) => id === 'create:sail' || id === 'create:sail_frame' || /^minecraft:.+_wool$/.test(id);

/** Counts sail blocks in the face-connected non-air group in front of the bearing (capped). */
function countSails(s: Schematic, pos: Vec3, facing: unknown): number {
  if (!isDir(facing)) return 0;
  const solid = new Map<string, string>();
  for (const b of s.blocks) if (b.id !== 'minecraft:air' && b.id !== 'minecraft:cave_air' && b.id !== 'minecraft:void_air') solid.set(posKey(b.pos), b.id);
  const self = posKey(pos);
  const v = DIR_VEC[facing];
  const start: Vec3 = [pos[0] + v[0], pos[1] + v[1], pos[2] + v[2]];
  const seen = new Set<string>([self]);
  const stack: Vec3[] = [];
  let sails = 0;
  let visited = 0;
  const push = (p: Vec3) => {
    const k = posKey(p);
    if (seen.has(k) || !solid.has(k)) return;
    seen.add(k);
    stack.push(p);
  };
  push(start);
  while (stack.length && visited < MAX_FILL) {
    const p = stack.pop()!;
    visited++;
    if (isSailish(solid.get(posKey(p))!)) sails++;
    for (const d of DIRECTIONS) push([p[0] + DIR_VEC[d][0], p[1] + DIR_VEC[d][1], p[2] + DIR_VEC[d][2]]);
  }
  return sails;
}

/**
 * Resolves every rotation source in the graph to a signed rpm and stress capacity per rpm.
 * `s` is the schematic the graph was built from; it is needed to count windmill sails.
 */
export function resolveSources(g: KGraph, s: Schematic, o: Overrides = {}): { sources: Source[]; warnings: Warning[] } {
  const cap = loadStress().capacity;
  const sources: Source[] = [];
  const warnings: Warning[] = [];

  for (const n of g.nodes) {
    const { block: b, def } = n;
    const key = posKey(b.pos);
    const nbt = b.nbt ?? {};
    switch (def.source) {
      case 'creative_motor':
        sources.push({ node: n.i, rpm: convertToDirection(num(nbt.ScrollValue) ?? 16, b.props.facing), capacityPerRpm: cap['create:creative_motor'], assumed: false });
        break;
      case 'water_wheel':
      case 'large_water_wheel': {
        const size = def.source === 'water_wheel' ? 1 : 2;
        const ov = o.waterWheelFlow?.[key];
        const score = num(nbt.FlowScore);
        const flow = ov ?? score ?? 1;
        sources.push({
          node: n.i,
          rpm: (clamp(flow, -1, 1) * 8) / size,
          capacityPerRpm: cap[def.id],
          assumed: ov === undefined && score === undefined,
          assumption: { kind: 'water_wheel', key, value: flow },
        });
        break;
      }
      case 'windmill': {
        const ov = o.windmillRpm?.[key];
        const last = Math.abs(num(nbt.LastGenerated) ?? 0);
        const rpm = ov ?? (last > 0 ? last : clamp(Math.floor(countSails(s, b.pos, b.props.facing) / 8), 1, 16));
        sources.push({ node: n.i, rpm, capacityPerRpm: cap['create:windmill_bearing'], assumed: ov === undefined, assumption: { kind: 'windmill', key, value: rpm } });
        break;
      }
      case 'steam_engine': {
        if (def.id === 'create:steam_engine') {
          const hasShaft = DIRECTIONS.some((d) => {
            const j = g.byPos.get(posKey([b.pos[0] + DIR_VEC[d][0], b.pos[1] + DIR_VEC[d][1], b.pos[2] + DIR_VEC[d][2]]));
            return j !== undefined && g.nodes[j].def.id === 'create:powered_shaft';
          });
          if (!hasShaft) warnings.push({ code: 'engine-no-shaft', message: `Steam engine at ${key} has no adjacent powered shaft, so it produces nothing.`, pos: b.pos });
          break;
        }
        const ov = o.engineEfficiency?.[key];
        const given = num(nbt.EnginePower);
        const e = ov ?? given ?? 1;
        const modifier = 1 + (e >= 1 ? 3 : Math.min(2, Math.floor(e * 4)));
        const dir = num(nbt.Direction) === -1 ? -1 : 1;
        sources.push({
          node: n.i,
          rpm: e > 0 ? dir * 16 * modifier : 0, // Create: no capacity, no speed
          capacityPerRpm: (cap['create:steam_engine'] * Math.max(0, e)) / modifier,
          assumed: ov === undefined && given === undefined,
          assumption: { kind: 'steam_engine', key, value: e },
        });
        break;
      }
      case 'hand_crank':
      case 'valve_handle':
        if (o.manualCranks === true) {
          sources.push({ node: n.i, rpm: 32, capacityPerRpm: cap[def.source === 'valve_handle' ? 'create:copper_valve_handle' : 'create:hand_crank'], assumed: true, assumption: { kind: 'hand_crank', key, value: 32 } });
        }
        break;
    }
  }
  return { sources, warnings };
}
