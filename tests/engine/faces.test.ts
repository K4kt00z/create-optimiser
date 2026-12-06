import { describe, it, expect } from 'vitest';
import { blockDef, type BlockDef } from '../../src/engine/data';
import { shaftFaces, rotationAxis, opposite, clockwise, directionOf } from '../../src/engine/kinetics/faces';
import type { BlockInstance } from '../../src/engine/types';

const blk = (id: string, props: Record<string, string> = {}): [BlockInstance, BlockDef] => [
  { pos: [0, 0, 0], id, props },
  blockDef(id)!,
];
const faces = (id: string, props: Record<string, string> = {}) => [...shaftFaces(...blk(id, props))].sort();
const axis = (id: string, props: Record<string, string> = {}) => rotationAxis(...blk(id, props));

describe('direction helpers', () => {
  it('opposite, clockwise and directionOf', () => {
    expect(opposite('up')).toBe('down');
    expect(opposite('east')).toBe('west');
    expect(clockwise('north')).toBe('east');
    expect(clockwise('west')).toBe('north');
    expect(directionOf([0, 0, -1])).toBe('north');
    expect(directionOf([1, 1, 0])).toBeUndefined();
  });
});

describe('rotationAxis', () => {
  it('prop_axis', () => expect(axis('create:shaft', { axis: 'z' })).toBe('z'));
  it('facing', () => expect(axis('create:creative_motor', { facing: 'up' })).toBe('y'));
  it('horizontal_facing', () => expect(axis('create:mechanical_press', { horizontal_facing: 'east' })).toBe('x'));
  it('horizontal_facing_cw', () => expect(axis('create:hose_pulley', { horizontal_facing: 'north' })).toBe('x'));
  it('horizontal_axis', () => expect(axis('create:rotation_speed_controller', { horizontal_axis: 'z' })).toBe('z'));
  it('y', () => expect(axis('create:mechanical_mixer')).toBe('y'));
  it('directional_axis', () => {
    expect(axis('create:deployer', { facing: 'east', axis_along_first: 'true' })).toBe('y');
    expect(axis('create:deployer', { facing: 'east', axis_along_first: 'false' })).toBe('z');
    expect(axis('create:deployer', { facing: 'up', axis_along_first: 'true' })).toBe('x');
    expect(axis('create:deployer', { facing: 'down', axis_along_first: 'false' })).toBe('z');
    expect(axis('create:deployer', { facing: 'south', axis_along_first: 'true' })).toBe('x');
    expect(axis('create:deployer', { facing: 'north', axis_along_first: 'false' })).toBe('y');
  });
  it('facing_if_horizontal', () => {
    expect(axis('create:mechanical_saw', { facing: 'north', axis_along_first: 'true' })).toBe('z');
    expect(axis('create:mechanical_saw', { facing: 'up', axis_along_first: 'true' })).toBe('x');
  });
  it('belt', () => {
    expect(axis('create:belt', { horizontal_facing: 'east', slope: 'horizontal' })).toBe('z');
    expect(axis('create:belt', { horizontal_facing: 'east', slope: 'sideways' })).toBe('y');
  });
  it('horizontal_axis_or_vertical', () => {
    expect(axis('create:sequenced_gearshift', { horizontal_axis: 'x', vertical: 'false' })).toBe('x');
    expect(axis('create:sequenced_gearshift', { horizontal_axis: 'x', vertical: 'true' })).toBe('y');
  });
  it('undefined without an axis source or with missing props', () => {
    expect(axis('create:steam_engine')).toBeUndefined();
    expect(axis('create:shaft')).toBeUndefined();
  });
});

describe('shaftFaces', () => {
  it('axis', () => expect(faces('create:shaft', { axis: 'x' })).toEqual(['east', 'west']));
  it('axis_if_props', () => {
    const id = 'create:andesite_encased_cogwheel';
    expect(faces(id, { axis: 'y', top_shaft: 'true', bottom_shaft: 'false' })).toEqual(['up']);
    expect(faces(id, { axis: 'y', top_shaft: 'false', bottom_shaft: 'true' })).toEqual(['down']);
    expect(faces(id, { axis: 'z', top_shaft: 'true', bottom_shaft: 'true' })).toEqual(['north', 'south']);
    expect(faces(id, { axis: 'z', top_shaft: 'false', bottom_shaft: 'false' })).toEqual([]);
  });
  it('axis_if_pulley', () => {
    expect(faces('create:belt', { horizontal_facing: 'east', slope: 'horizontal', part: 'start' })).toEqual(['north', 'south']);
    expect(faces('create:belt', { horizontal_facing: 'east', slope: 'horizontal', part: 'middle' })).toEqual([]);
  });
  it('facing', () => expect(faces('create:creative_motor', { facing: 'west' })).toEqual(['west']));
  it('facing_back', () => {
    expect(faces('create:hand_crank', { facing: 'up' })).toEqual(['down']);
    expect(faces('create:cuckoo_clock', { horizontal_facing: 'north' })).toEqual(['south']);
  });
  it('facing_back_or_axis', () => {
    expect(faces('create:mechanical_saw', { facing: 'north', axis_along_first: 'false' })).toEqual(['south']);
    expect(faces('create:mechanical_saw', { facing: 'up', axis_along_first: 'true' })).toEqual(['east', 'west']);
  });
  it('facing_cw', () => expect(faces('create:hose_pulley', { horizontal_facing: 'north' })).toEqual(['east']));
  it('perpendicular', () => expect(faces('create:gearbox', { axis: 'y' })).toEqual(['east', 'north', 'south', 'west']));
  it('down / up', () => {
    expect(faces('create:millstone')).toEqual(['down']);
    expect(faces('create:copper_backtank')).toEqual(['up']);
  });
  it('none', () => expect(faces('create:mechanical_mixer')).toEqual([]));
});
