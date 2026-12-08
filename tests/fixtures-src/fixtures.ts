/**
 * Hand-built schematic fixtures for `analyze()`. Importing this module only exports the specs; running it
 * (`npm run fixtures`) writes `tests/fixtures/<name>.nbt`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStructureNbt, type StructureSpec } from '../helpers/structure';
import type { NetworkReport, Vec3 } from '../../src/engine/types';
import type { Category } from '../../src/engine/improve/types';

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
  /** v2: suggestions `runSuggestions` must yield, per category (categories not listed: none). */
  suggestions?: { category: Category; count: number }[];
  /**
   * v3a: `analyzeFlow` lines, in line order (compared index-wise, same length). `atMost` to 2 decimal places;
   * `limitedBy` = the limiting blocks (`limitedByBlocks` id + pos); `partial` = kind + id of each partial marker.
   */
  flow?: {
    lines: {
      atMost: number | null;
      limitedBy?: { id: string; pos: Vec3 }[];
      share?: number;
      assumed?: boolean;
      partial?: { kind: 'continues' | 'fed_by' | 'loop'; id: string }[];
      /** block ids along the line's path, in display order */
      path?: string[];
    }[];
  };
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
const brassShaft = (pos: Vec3, axis: string): Block => ({ pos, id: 'create:brass_encased_shaft', props: { axis } });
const wheel = (pos: Vec3, flow: number): Block =>
  ({ pos, id: 'create:water_wheel', props: { facing: 'east' }, nbt: { FlowScore: flow } });
const controller = (pos: Vec3, rpm: number): Block =>
  ({ pos, id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: rpm } });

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

const STEP: Record<string, Vec3> = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };
/** Horizontal belt from `start` along `facing` (Controller = absolute position of segment 0, see WORLD_ORIGIN). */
function belt(start: Vec3, length: number, facing: string): Block[] {
  const d = STEP[facing];
  const controller = [start[0] + WORLD_ORIGIN[0], start[1] + WORLD_ORIGIN[1], start[2] + WORLD_ORIGIN[2]];
  const out: Block[] = [];
  for (let k = 0; k < length; k++) {
    const part = length === 1 ? 'pulley' : k === 0 ? 'start' : k === length - 1 ? 'end' : 'middle';
    out.push({
      pos: [start[0] + d[0] * k, start[1], start[2] + d[2] * k],
      id: 'create:belt',
      props: { horizontal_facing: facing, slope: 'horizontal', part, casing: 'false' },
      nbt: { Controller: controller, IsController: k === 0 ? 1 : 0, Length: length, Index: k },
    });
  }
  return out;
}
const chest = (pos: Vec3): Block => ({ pos, id: 'minecraft:chest', props: { facing: 'north', type: 'single' } });
/** Belt funnel on a belt; `facing` = horizontal_facing (an extracting one faces away from its inventory). */
const beltFunnel = (pos: Vec3, facing: string, brass = false): Block =>
  ({ pos, id: brass ? 'create:brass_belt_funnel' : 'create:andesite_belt_funnel', props: { horizontal_facing: facing, shape: 'retracted', powered: 'false' } });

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
  // ---- v2 (improve) fixtures ----
  {
    name: 'controller_headroom',
    // 4 small water wheels (FlowScore 1: 1024 SU) → shaft → speed controller 16 → large cog → small cog (×2) → 2 presses
    spec: {
      size: [7, 3, 3],
      blocks: [
        wheel([0, 0, 0], 1), wheel([1, 0, 0], 1), wheel([2, 0, 0], 1), wheel([3, 0, 0], 1),
        shaft([4, 0, 0], 'x'), controller([5, 0, 0], 16), large([5, 1, 0], 'z'), cog([6, 2, 0], 'z'),
        press([6, 2, 1], 'south'), press([6, 2, 2], 'south'),
      ],
    },
    expected: {
      assumptions: [],
      machines: [
        { pos: [6, 2, 1], id: 'create:mechanical_press', speed: 32 },
        { pos: [6, 2, 2], id: 'create:mechanical_press', speed: 32 },
      ],
      suggestions: [{ category: 'speed', count: 1 }],
    },
  },
  {
    name: 'brass_casings',
    // creative motor 256 → 2 brass-encased shafts → press (motor already at the cap: no speed suggestion)
    spec: {
      size: [4, 1, 1],
      blocks: [motor([0, 0, 0], 'east', 256), brassShaft([1, 0, 0], 'x'), brassShaft([2, 0, 0], 'x'), press([3, 0, 0])],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      machines: [{ pos: [3, 0, 0], id: 'create:mechanical_press', speed: 256 }],
      suggestions: [{ category: 'cost', count: 1 }],
    },
  },
  {
    name: 'gearbox_straight',
    // creative motor 64 → shaft → gearbox (straight through on x) → shaft → press; on z = 1 so the gearbox's side
    // faces and the press's far shaft face stay inside the structure (a face leaving it could drive something outside,
    // and the swap is not offered)
    spec: {
      size: [6, 1, 3],
      blocks: [motor([0, 0, 1], 'east', 64), shaft([1, 0, 1], 'x'), gearbox([2, 0, 1], 'y'), shaft([3, 0, 1], 'x'), press([4, 0, 1])],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      machines: [{ pos: [4, 0, 1], id: 'create:mechanical_press', speed: 64 }],
      suggestions: [{ category: 'cost', count: 1 }, { category: 'size', count: 1 }, { category: 'speed', count: 1 }],
    },
  },
  {
    name: 'gearbox_to_belt',
    // creative motor 64 → shaft → gearbox (straight through on z) → shaft → 2-long belt: the swap would reverse the belt.
    // Padded so no shaft face (gearbox sides, belt pulleys) leaves the structure, else the swap is not even offered.
    spec: {
      size: [4, 1, 6],
      blocks: [
        motor([1, 0, 0], 'south', 64), shaft([1, 0, 1], 'z'), gearbox([1, 0, 2], 'y'), shaft([1, 0, 3], 'z'), ...beltX([1, 0, 4], 2),
      ],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      machines: [],
      suggestions: [{ category: 'size', count: 1 }, { category: 'speed', count: 1 }],
    },
  },
  {
    name: 'dangling_shafts',
    // creative motor 256 → gearbox → press; a 2-shaft spur leaves the gearbox southwards and ends at a stone block
    spec: {
      size: [3, 1, 4],
      blocks: [
        motor([0, 0, 0], 'east', 256), gearbox([1, 0, 0], 'y'), press([2, 0, 0]),
        shaft([1, 0, 1], 'z'), shaft([1, 0, 2], 'z'), { pos: [1, 0, 3], id: 'minecraft:stone' },
      ],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      machines: [{ pos: [2, 0, 0], id: 'create:mechanical_press', speed: 256 }],
      suggestions: [{ category: 'tidy', count: 1 }],
    },
  },
  {
    name: 'padded_with_entity',
    // creative motor 256 → brass-encased shaft → press at y=1, x=1..3: one empty layer at x=0 and one at y=0;
    // an armor stand stands inside the used area
    spec: {
      size: [4, 2, 1],
      blocks: [motor([1, 1, 0], 'east', 256), brassShaft([2, 1, 0], 'x'), press([3, 1, 0])],
      entities: [{ pos: [2.5, 1, 0.5], blockPos: [2, 1, 0], nbt: { id: 'minecraft:armor_stand' } }],
    },
    expected: {
      networks: [{ status: 'ok', overstressed: false }],
      machines: [{ pos: [3, 1, 0], id: 'create:mechanical_press', speed: 256 }],
      suggestions: [{ category: 'cost', count: 1 }, { category: 'size', count: 1 }],
    },
  },
  {
    name: 'motor_and_controller',
    // creative motor 16 → gearbox (press on its south face) → speed controller 16 → large cog → small cog (×2) → press.
    // Both the motor and the controller can be raised; they share one stress pool.
    spec: {
      size: [4, 3, 2],
      blocks: [
        motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0], 'y'), press([1, 0, 1], 'south'), controller([2, 0, 0], 16),
        large([2, 1, 0], 'z'), cog([3, 2, 0], 'z'), press([3, 2, 1], 'south'),
      ],
    },
    expected: {
      machines: [
        { pos: [1, 0, 1], id: 'create:mechanical_press', speed: 16 },
        { pos: [3, 2, 1], id: 'create:mechanical_press', speed: 32 },
      ],
      suggestions: [{ category: 'speed', count: 2 }],
    },
  },
  // ---- v3a (item flow) fixtures ----
  {
    name: 'flow_press_line',
    // chest → andesite belt funnel (1 item per extraction: 150/min) → belt (64 RPM) → press (64 RPM: 1200/31 ≈ 38.71/min,
    // 1 item per operation assumed) → belt → andesite belt funnel → item vault
    spec: {
      size: [7, 3, 2],
      blocks: [
        ...belt([1, 0, 1], 5, 'east'), motor([1, 0, 0], 'south', -64),
        chest([0, 1, 1]), beltFunnel([1, 1, 1], 'east'),
        press([3, 2, 1], 'north'), motor([3, 2, 0], 'south', 64),
        beltFunnel([5, 1, 1], 'west'), { pos: [6, 1, 1], id: 'create:item_vault', props: { axis: 'x' } },
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 38.71, limitedBy: [{ id: 'create:mechanical_press', pos: [3, 2, 1] }], assumed: true, partial: [],
          path: ['minecraft:chest', 'create:andesite_belt_funnel', 'create:belt', 'create:mechanical_press', 'create:belt', 'create:andesite_belt_funnel', 'create:item_vault'],
        }],
      },
    },
  },
  {
    name: 'flow_funnel_vault',
    // chest → brass belt funnel (FilterAmount 16: 1200/8 × 16 = 2400/min, from the file) → belt (64 RPM: 10240/min)
    // → andesite belt funnel → 2-block item vault
    spec: {
      size: [7, 2, 2],
      blocks: [
        ...belt([1, 0, 1], 4, 'east'), motor([1, 0, 0], 'south', -64),
        chest([0, 1, 1]), { ...beltFunnel([1, 1, 1], 'east', true), nbt: { FilterAmount: 16 } },
        beltFunnel([4, 1, 1], 'west'),
        { pos: [5, 1, 1], id: 'create:item_vault', props: { axis: 'x' }, nbt: { LastKnownPos: [105, 65, -199] } },
        { pos: [6, 1, 1], id: 'create:item_vault', props: { axis: 'x' }, nbt: { Controller: [105, 65, -199] } },
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 2400, limitedBy: [{ id: 'create:brass_belt_funnel', pos: [1, 1, 1] }], assumed: false, partial: [],
          path: ['minecraft:chest', 'create:brass_belt_funnel', 'create:belt', 'create:andesite_belt_funnel', 'create:item_vault'],
        }],
      },
    },
  },
  {
    name: 'flow_chute_fan',
    // chest → brass belt funnel (no filter: 9600/min) → belt (64 RPM) → pulling belt funnel → bottom of a chute stack;
    // a fan below at 32 RPM pushes the chute up: motion (32/64)/20 = 0.025 blocks/tick → 1920/min → chest above
    spec: {
      size: [5, 6, 2],
      blocks: [
        ...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64),
        chest([0, 2, 1]), beltFunnel([1, 2, 1], 'east', true), beltFunnel([3, 2, 1], 'west'),
        { pos: [4, 0, 1], id: 'create:creative_motor', props: { facing: 'up' }, nbt: { ScrollValue: 32 } },
        { pos: [4, 1, 1], id: 'create:encased_fan', props: { facing: 'up' } },
        ...[2, 3, 4].map((y): Block => ({ pos: [4, y, 1], id: 'create:chute', props: { facing: 'down', shape: 'normal' } })),
        chest([4, 5, 1]),
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 1920, limitedBy: [{ id: 'create:chute', pos: [4, 2, 1] }], assumed: false, partial: [],
          path: ['minecraft:chest', 'create:brass_belt_funnel', 'create:belt', 'create:andesite_belt_funnel', 'create:chute', 'minecraft:chest'],
        }],
      },
    },
  },
  {
    name: 'flow_arm_depot',
    // chest → brass funnel (facing down, no filter: 9600/min) → depot → mechanical arm at 8 RPM → andesite funnel → chest.
    // Arm: T = ceil(1024/8) = 128 ticks, cycle 3T + ceil(T/2) = 448 ticks → 1200/448 × 64 ≈ 171.43/min
    spec: {
      size: [5, 3, 3],
      blocks: [
        chest([1, 2, 1]),
        { pos: [1, 1, 1], id: 'create:brass_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
        { pos: [1, 0, 1], id: 'create:depot' },
        { pos: [3, 0, 2], id: 'create:creative_motor', props: { facing: 'up' }, nbt: { ScrollValue: 8 } },
        cog([3, 1, 2], 'y'),
        {
          pos: [2, 1, 2], id: 'create:mechanical_arm', props: { ceiling: 'false' },
          nbt: {
            ScrollValue: 0,
            InteractionPoints: [
              { Type: 'create:depot', Pos: [-1, -1, -1], Mode: 'TAKE' },
              { Type: 'create:funnel', Pos: [1, -1, -1], Mode: 'DEPOSIT' },
            ],
          },
        },
        { pos: [3, 0, 1], id: 'create:andesite_funnel', props: { facing: 'west', extracting: 'false', powered: 'false' } },
        chest([4, 0, 1]),
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 171.43, limitedBy: [{ id: 'create:mechanical_arm', pos: [2, 1, 2] }], assumed: false, partial: [],
          path: ['minecraft:chest', 'create:brass_funnel', 'create:depot', 'create:mechanical_arm', 'create:andesite_funnel', 'minecraft:chest'],
        }],
      },
    },
  },
  {
    name: 'flow_tunnel_split',
    // chest → brass belt funnel (9600/min) → belt → brass tunnel (FORCED_SPLIT, 7680/min) on the last segment → two side belts,
    // each under a press at 64 RPM (≈38.71/min) → out of the structure. Equal shares: 2 × 38.71 ≈ 77.42/min.
    spec: {
      size: [5, 3, 8],
      blocks: [
        ...belt([1, 0, 3], 3, 'east'), motor([1, 0, 2], 'south', -64),
        chest([0, 1, 3]), beltFunnel([1, 1, 3], 'east', true),
        { pos: [3, 1, 3], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'cross' }, nbt: { ScrollValue: 1 } },
        { pos: [4, 0, 3], id: 'minecraft:stone' },
        ...belt([3, 0, 4], 4, 'south'), motor([2, 0, 4], 'east', 64),
        press([3, 2, 5], 'north'), motor([3, 2, 6], 'north', 64),
        ...belt([3, 0, 2], 3, 'north'), motor([2, 0, 2], 'east', -64),
        press([3, 2, 1], 'north'), motor([3, 2, 0], 'south', 64),
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 77.42, share: 2, assumed: true, partial: [],
          limitedBy: [{ id: 'create:mechanical_press', pos: [3, 2, 5] }, { id: 'create:mechanical_press', pos: [3, 2, 1] }],
        }],
      },
    },
  },
  {
    name: 'flow_unsupported_end',
    // chest → andesite belt funnel (150/min) → belt → weighted ejector (not followed: the line continues into it)
    spec: {
      size: [5, 2, 2],
      blocks: [
        ...belt([1, 0, 1], 3, 'east'), motor([1, 0, 0], 'south', -64),
        chest([0, 1, 1]), beltFunnel([1, 1, 1], 'east'),
        { pos: [4, 0, 1], id: 'create:weighted_ejector', props: { horizontal_facing: 'east' } },
      ],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 150, limitedBy: [{ id: 'create:andesite_belt_funnel', pos: [1, 1, 1] }], assumed: false,
          partial: [{ kind: 'continues', id: 'create:weighted_ejector' }],
        }],
      },
    },
  },
  {
    name: 'flow_leaves_structure',
    // chest → andesite belt funnel (150/min) → belt ending at the structure edge: items leave the structure
    spec: {
      size: [4, 2, 2],
      blocks: [...belt([1, 0, 1], 3, 'east'), motor([1, 0, 0], 'south', -64), chest([0, 1, 1]), beltFunnel([1, 1, 1], 'east')],
    },
    expected: {
      flow: {
        lines: [{
          atMost: 150, limitedBy: [{ id: 'create:andesite_belt_funnel', pos: [1, 1, 1] }], assumed: false, partial: [],
          path: ['minecraft:chest', 'create:andesite_belt_funnel', 'create:belt', 'outside'],
        }],
      },
    },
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
