/**
 * Hand-built schematic fixtures for `analyze()`. Importing this module only exports the specs; running it
 * (`npm run fixtures`) writes `tests/fixtures/<name>.nbt`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStructureNbt, type StructureSpec } from '../helpers/structure';
import type { NetworkReport, Vec3 } from '../../src/engine/types';

type Block = StructureSpec['blocks'][number];

/**
 * What the analysis of a fixture must show. Lists are compared index-wise and must have the same length.
 * Machine `speed` is |rpm| (the report's rpm is signed); `opsPerMin` is compared to 2 decimal places.
 */
export interface FixtureExpectation {
  networks?: Partial<Pick<NetworkReport, 'status' | 'capacity' | 'used' | 'overstressed' | 'assumed'>>[];
  machines?: { pos: Vec3; id: string; speed?: number; opsPerMin?: number; bottleneck?: boolean }[];
  /** pos of the bottleneck machine for each network, in network order (undefined: none). */
  bottlenecks?: (Vec3 | undefined)[];
  assumptions?: string[];
  unknownBlocks?: { id: string; count: number }[];
  materials?: { id: string; count: number }[];
  /** conflict kinds that must be present */
  conflictKinds?: string[];
}

export interface Fixture { name: string; spec: StructureSpec; expected: FixtureExpectation }

/** Belt `Controller` is an absolute world position; fixtures pretend the schematic was saved at this origin. */
export const WORLD_ORIGIN: Vec3 = [100, 64, -200];

const shaft = (pos: Vec3, axis: string): Block => ({ pos, id: 'create:shaft', props: { axis } });
const cog = (pos: Vec3, axis: string): Block => ({ pos, id: 'create:cogwheel', props: { axis } });
const large = (pos: Vec3, axis: string): Block => ({ pos, id: 'create:large_cogwheel', props: { axis } });
const gearbox = (pos: Vec3, axis: string): Block => ({ pos, id: 'create:gearbox', props: { axis } });
const motor = (pos: Vec3, facing: string, rpm: number): Block =>
  ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });
const press = (pos: Vec3, facing = 'east'): Block => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: facing } });

/** Belt running along +x (horizontal_facing east → rotation axis z), all segments pointing at the first one. */
function beltX(start: Vec3, length: number): Block[] {
  const controller = [start[0] + WORLD_ORIGIN[0], start[1] + WORLD_ORIGIN[1], start[2] + WORLD_ORIGIN[2]];
  const out: Block[] = [];
  for (let k = 0; k < length; k++) {
    const part = length === 1 ? 'pulley' : k === 0 ? 'start' : k === length - 1 ? 'end' : 'middle';
    out.push({
      pos: [start[0] + k, start[1], start[2]],
      id: 'create:belt',
      props: { horizontal_facing: 'east', slope: 'horizontal', part, casing: 'false' },
      nbt: { Controller: controller, IsController: k === 0 ? 1 : 0, Length: length, Index: k },
    });
  }
  return out;
}

const overstressedWheel: Block[] = [{ pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' } }];
for (let i = 1; i <= 5; i++) overstressedWheel.push(press([2 * i - 1, 0, 0]), shaft([2 * i, 0, 0], 'x'));

const stoneFloor: Block[] = [];
for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) stoneFloor.push({ pos: [x, 0, z], id: 'minecraft:stone' });

export const fixtures: Fixture[] = [
  {
    name: 'motor_press',
    spec: { size: [3, 1, 1], blocks: [motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), press([2, 0, 0])] },
    expected: {
      networks: [{ status: 'ok', capacity: 1048576, used: 512, overstressed: false, assumed: false }],
      // PressingBehaviour at 64 rpm: step 8 → 31 ticks → 1200/31 ≈ 38.71 ops/min
      machines: [{ pos: [2, 0, 0], id: 'create:mechanical_press', speed: 64, opsPerMin: 38.71, bottleneck: false }],
      assumptions: [],
      unknownBlocks: [],
    },
  },
  {
    name: 'cog_ratio',
    // motor 32 → large cog (axis x) → small cog meshed diagonally (×2) → press on the small cog's axis
    spec: {
      size: [3, 2, 2],
      blocks: [motor([0, 0, 0], 'east', 32), large([1, 0, 0], 'x'), cog([1, 1, 1], 'x'), press([2, 1, 1])],
    },
    expected: {
      networks: [{ status: 'ok' }],
      machines: [{ pos: [2, 1, 1], id: 'create:mechanical_press', speed: 64 }],
    },
  },
  {
    name: 'overstressed_wheel',
    // small water wheel, no FlowScore → assumed full flow: 8 rpm × 32 = 256 SU; 5 presses × 8 × 8 rpm = 320 SU
    spec: { size: [11, 1, 1], blocks: overstressedWheel },
    expected: {
      networks: [{ status: 'ok', capacity: 256, used: 320, overstressed: true, assumed: true }],
      assumptions: ['water_wheel'],
    },
  },
  {
    name: 'gearbox_belt',
    // motor 16 → gearbox → shaft → 3-long belt → shaft → gearbox (axis x) → press (south) and,
    // through its top face, a vertical cogwheel meshing with the mixer beside it.
    spec: {
      size: [5, 2, 6],
      blocks: [
        motor([0, 0, 0], 'east', 16),
        gearbox([1, 0, 0], 'y'),
        shaft([1, 0, 1], 'z'),
        ...beltX([1, 0, 2], 3),
        shaft([3, 0, 3], 'z'),
        gearbox([3, 0, 4], 'x'),
        press([3, 0, 5], 'south'),
        cog([3, 1, 4], 'y'),
        { pos: [4, 1, 4], id: 'create:mechanical_mixer' },
      ],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      // At 16 rpm: press 121 ticks (9.92/min), mixer 116 ticks (10.34/min) → the press is the bottleneck.
      machines: [
        { pos: [3, 0, 5], id: 'create:mechanical_press', speed: 16, opsPerMin: 9.92, bottleneck: true },
        { pos: [4, 1, 4], id: 'create:mechanical_mixer', speed: 16, opsPerMin: 10.34, bottleneck: false },
      ],
      bottlenecks: [[3, 0, 5]],
    },
  },
  {
    name: 'conflicting_motors',
    spec: {
      size: [4, 1, 1],
      blocks: [motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x'), motor([3, 0, 0], 'west', 64)],
    },
    expected: { networks: [{ status: 'conflict' }], conflictKinds: ['opposite_direction'] },
  },
  {
    name: 'unknown_addon',
    spec: {
      size: [3, 1, 1],
      blocks: [{ pos: [0, 0, 0], id: 'createaddition:electric_motor', props: { facing: 'east' } }, shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x')],
    },
    expected: {
      networks: [{ status: 'no_source', capacity: 0, used: 0, overstressed: false }],
      unknownBlocks: [{ id: 'createaddition:electric_motor', count: 1 }],
    },
  },
  {
    name: 'steam_engine',
    // EnginePower 1 → 4× modifier: 64 rpm, 1024 / 4 = 256 SU per rpm → 16384 SU
    spec: {
      size: [2, 2, 1],
      blocks: [
        { pos: [0, 0, 0], id: 'create:steam_engine', props: { facing: 'north', face: 'wall' } },
        { pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' }, nbt: { EnginePower: 1 } },
        press([1, 1, 0]),
      ],
    },
    expected: {
      networks: [{ status: 'ok', capacity: 16384, used: 512, overstressed: false, assumed: false }],
      machines: [{ pos: [1, 1, 0], id: 'create:mechanical_press', speed: 64 }],
      assumptions: [],
    },
  },
  {
    name: 'no_kinetics',
    spec: { size: [3, 1, 3], blocks: stoneFloor },
    expected: { networks: [], machines: [], materials: [{ id: 'minecraft:stone', count: 9 }], unknownBlocks: [] },
  },
];

export const FIXTURE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures');

async function writeAll() {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const f of fixtures) {
    const path = resolve(FIXTURE_DIR, `${f.name}.nbt`);
    writeFileSync(path, await buildStructureNbt(f.spec));
    console.log(`wrote ${path}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await writeAll();
