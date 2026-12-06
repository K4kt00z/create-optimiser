import stressJson from '../data/stress.json';
import blocksJson from '../data/blocks.json';

/** Stress units from Create 6.0.10 `CStress.set*` (AllBlocks.java, BuilderTransformers.java). Capacity is per RPM. */
export interface StressTable { impact: Record<string, number>; capacity: Record<string, number> }

export const BLOCK_KINDS = [
  'shaft', 'cog', 'large_cog', 'encased_cog', 'encased_large_cog',
  'gearbox', 'clutch', 'gearshift', 'chain_drive', 'adjustable_chain_gearshift',
  'belt', 'speed_controller', 'source', 'consumer', 'passthrough', 'unsupported',
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/**
 * Faces that accept a shaft, from each block's `hasShaftTowards`.
 * - axis:                both faces along the rotation axis (see `axis`)
 * - axis_if_props:       as `axis`, but the positive end only if `top_shaft=true`, negative end only if `bottom_shaft=true` (EncasedCogwheelBlock)
 * - axis_if_pulley:      as `axis`, only when belt `part` != `middle` (BeltBlockEntity.hasPulley)
 * - facing:              only the face `facing` points to (creative motor)
 * - facing_back:         only the face opposite `facing` (or `horizontal_facing` on horizontal blocks)
 * - facing_back_or_axis: saw: `facing_back` when `facing` is horizontal, else `axis`
 * - facing_cw:           only `horizontal_facing` rotated clockwise (hose pulley)
 * - perpendicular:       the four faces not on the `axis` property (gearbox)
 * - down / up:           only that face
 * - none:                no shaft; connects only as a cog, or not at all
 */
export const SHAFT_FACES = [
  'axis', 'axis_if_props', 'axis_if_pulley', 'facing', 'facing_back', 'facing_back_or_axis',
  'facing_cw', 'perpendicular', 'down', 'up', 'none',
] as const;
export type ShaftFaces = (typeof SHAFT_FACES)[number];

/**
 * Where the rotation axis (`getRotationAxis`) comes from in block state.
 * - prop_axis: `axis`; facing: axis of `facing`; horizontal_facing: axis of `horizontal_facing`;
 *   horizontal_facing_cw: axis of `horizontal_facing` turned clockwise; horizontal_axis: `horizontal_axis`; y: always Y;
 * - directional_axis: DirectionalAxisKineticBlock — facing X → axis_along_first ? Y : Z; facing Y → ? X : Z; facing Z → ? X : Y;
 * - facing_if_horizontal: saw — axis of `facing` if horizontal, else `directional_axis`;
 * - belt: Y if `slope=sideways`, else `horizontal_facing_cw`;
 * - horizontal_axis_or_vertical: sequenced gearshift — Y if `vertical=true`, else `horizontal_axis`.
 */
export const AXIS_SOURCES = [
  'prop_axis', 'facing', 'horizontal_facing', 'horizontal_facing_cw', 'horizontal_axis', 'y',
  'directional_axis', 'facing_if_horizontal', 'belt', 'horizontal_axis_or_vertical',
] as const;
export type AxisSource = (typeof AXIS_SOURCES)[number];

export const SOURCE_KINDS = [
  'creative_motor', 'water_wheel', 'large_water_wheel', 'windmill', 'steam_engine', 'hand_crank', 'valve_handle',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface BlockDef {
  id: string; kind: BlockKind;
  shaftFaces: ShaftFaces;
  cog?: 'small' | 'large';      // meshes as a cog: cogwheels, encased cogwheels, and ICogWheel machines (mixer, millstone, pump, arm, crafter, display board)
  axis?: AxisSource;            // rotation axis source; absent only for the non-rotating steam_engine
  // steam_engine is not IRotate: it only carries the capacity key. The rotating source node is powered_shaft.
  source?: SourceKind;
  machine?: string;             // key into machines.json
  ref: string;                  // Create source file (relative to com/simibubi/create/) defining the shaft/cog behaviour
}

/** DyeColor serialized names, in Create's DyedBlockList order (dyed valve handles). */
export const DYE_COLOURS = [
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
] as const;

const VALVE = 'create:copper_valve_handle';

// Dyed valve handles use the copper valve handle's stress config key (HandCrankBlockEntity.getStressConfigKey).
const stress: StressTable = {
  impact: { ...stressJson.impact },
  capacity: {
    ...stressJson.capacity,
    ...Object.fromEntries(DYE_COLOURS.map((c) => [`create:${c}_valve_handle`, stressJson.capacity[VALVE]])),
  },
};

const defs = new Map<string, BlockDef>();
for (const d of blocksJson as BlockDef[]) defs.set(d.id, d);
const valve = defs.get(VALVE)!;
for (const c of DYE_COLOURS) defs.set(`create:${c}_valve_handle`, { ...valve, id: `create:${c}_valve_handle` });

export function loadStress(): StressTable {
  return stress;
}

/** undefined = not kinetic or unknown */
export function blockDef(id: string): BlockDef | undefined {
  return defs.get(id);
}

export function allBlockDefs(): BlockDef[] {
  return [...defs.values()];
}

/** true for every minecraft:* id and for create:* ids that are not kinetic; false for other namespaces. */
export function isKnownNonKinetic(id: string): boolean {
  if (id.startsWith('minecraft:')) return true;
  return id.startsWith('create:') && !defs.has(id);
}
