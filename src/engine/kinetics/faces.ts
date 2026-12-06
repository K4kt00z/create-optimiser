import type { BlockDef } from '../data';
import type { BlockInstance, Vec3 } from '../types';

export type Axis = 'x' | 'y' | 'z';
export type Direction = 'up' | 'down' | 'north' | 'south' | 'east' | 'west';

export const DIRECTIONS: readonly Direction[] = ['down', 'up', 'north', 'south', 'west', 'east'];

export const DIR_VEC: Record<Direction, Vec3> = {
  down: [0, -1, 0],
  up: [0, 1, 0],
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
};

const OPPOSITE: Record<Direction, Direction> = {
  down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west',
};

/** Minecraft `Direction.getClockWise()` (around Y); vertical directions are returned unchanged. */
const CLOCKWISE: Record<Direction, Direction> = {
  north: 'east', east: 'south', south: 'west', west: 'north', up: 'up', down: 'down',
};

const AXIS_OF: Record<Direction, Axis> = {
  down: 'y', up: 'y', north: 'z', south: 'z', west: 'x', east: 'x',
};

export const opposite = (d: Direction): Direction => OPPOSITE[d];
export const clockwise = (d: Direction): Direction => CLOCKWISE[d];
export const axisOf = (d: Direction): Axis => AXIS_OF[d];
export const isPositive = (d: Direction): boolean => d === 'up' || d === 'south' || d === 'east';
export const axisIndex = (a: Axis): 0 | 1 | 2 => (a === 'x' ? 0 : a === 'y' ? 1 : 2);

/** Direction of a unit face offset, or undefined if `v` is not one. */
export function directionOf(v: Vec3): Direction | undefined {
  return DIRECTIONS.find((d) => DIR_VEC[d][0] === v[0] && DIR_VEC[d][1] === v[1] && DIR_VEC[d][2] === v[2]);
}

function toDirection(s: string | undefined): Direction | undefined {
  return s !== undefined && s in OPPOSITE ? (s as Direction) : undefined;
}

function toAxis(s: string | undefined): Axis | undefined {
  return s === 'x' || s === 'y' || s === 'z' ? s : undefined;
}

/** Both directions along an axis: [negative, positive]. */
function along(a: Axis): [Direction, Direction] {
  return a === 'x' ? ['west', 'east'] : a === 'y' ? ['down', 'up'] : ['north', 'south'];
}

/** DirectionalAxisKineticBlock.getRotationAxis (`axis_along_first`). */
function directionalAxis(props: Record<string, string>): Axis | undefined {
  const f = toDirection(props.facing);
  if (!f) return undefined;
  const first = props.axis_along_first === 'true';
  switch (axisOf(f)) {
    case 'x': return first ? 'y' : 'z';
    case 'y': return first ? 'x' : 'z';
    case 'z': return first ? 'x' : 'y';
  }
}

/** The block's rotation axis (`IRotate.getRotationAxis`), per `BlockDef.axis`. undefined when it has none or the state lacks the property. */
export function rotationAxis(block: BlockInstance, def: BlockDef): Axis | undefined {
  const p = block.props;
  const axisOfDir = (s: string | undefined) => {
    const d = toDirection(s);
    return d && axisOf(d);
  };
  switch (def.axis) {
    case undefined: return undefined;
    case 'prop_axis': return toAxis(p.axis);
    case 'facing': return axisOfDir(p.facing);
    case 'horizontal_facing': return axisOfDir(p.horizontal_facing);
    case 'horizontal_facing_cw': {
      const d = toDirection(p.horizontal_facing);
      return d && axisOf(clockwise(d));
    }
    case 'horizontal_axis': return toAxis(p.horizontal_axis);
    case 'y': return 'y';
    case 'directional_axis': return directionalAxis(p);
    case 'facing_if_horizontal': {
      const d = toDirection(p.facing);
      if (!d) return undefined;
      return axisOf(d) !== 'y' ? axisOf(d) : directionalAxis(p);
    }
    case 'belt': {
      if (p.slope === 'sideways') return 'y';
      const d = toDirection(p.horizontal_facing);
      return d && axisOf(clockwise(d));
    }
    case 'horizontal_axis_or_vertical':
      return p.vertical === 'true' ? 'y' : toAxis(p.horizontal_axis);
  }
}

/** Faces with a shaft (`IRotate.hasShaftTowards`), per `BlockDef.shaftFaces`. */
export function shaftFaces(block: BlockInstance, def: BlockDef): Direction[] {
  const p = block.props;
  const ax = () => {
    const a = rotationAxis(block, def);
    return a ? along(a) : [];
  };
  switch (def.shaftFaces) {
    case 'axis': return ax();
    case 'axis_if_props': {
      const a = rotationAxis(block, def);
      if (!a) return [];
      const [neg, pos] = along(a);
      const out: Direction[] = [];
      if (p.bottom_shaft === 'true') out.push(neg);
      if (p.top_shaft === 'true') out.push(pos);
      return out;
    }
    case 'axis_if_pulley': return p.part === 'middle' ? [] : ax();
    case 'facing': {
      const f = toDirection(p.facing);
      return f ? [f] : [];
    }
    case 'facing_back': {
      const f = toDirection(p.facing ?? p.horizontal_facing);
      return f ? [opposite(f)] : [];
    }
    case 'facing_back_or_axis': {
      const f = toDirection(p.facing);
      if (!f) return [];
      return axisOf(f) !== 'y' ? [opposite(f)] : ax();
    }
    case 'facing_cw': {
      const f = toDirection(p.horizontal_facing);
      return f ? [clockwise(f)] : [];
    }
    case 'perpendicular': {
      const a = rotationAxis(block, def);
      return a ? DIRECTIONS.filter((d) => axisOf(d) !== a) : [];
    }
    case 'down': return ['down'];
    case 'up': return ['up'];
    case 'none': return [];
  }
}
