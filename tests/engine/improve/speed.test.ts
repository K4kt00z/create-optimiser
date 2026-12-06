import { describe, it, expect } from 'vitest';
import { speedCheck } from '../../../src/engine/improve/checks/speed';
import { analyze } from '../../../src/engine/analyze';
import { applyEdits } from '../../../src/engine/improve/edits';
import { verify, fill } from '../../../src/engine/improve/verify';
import { posKey, type AnalysisReport, type Schematic, type Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[]): Schematic => ({
  size: [16, 8, 8],
  blocks: blocks.map((b) => ({ pos: b.pos, id: b.id, props: b.props ?? {}, ...(b.nbt ? { nbt: b.nbt } : {}) })),
});
const wheel = (pos: Vec3, flow?: number): B =>
  ({ pos, id: 'create:water_wheel', props: { facing: 'east' }, ...(flow === undefined ? {} : { nbt: { FlowScore: flow } }) });
const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const ctrl = (pos: Vec3, scroll: number): B =>
  ({ pos, id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: scroll } });
const large = (pos: Vec3, axis: string): B => ({ pos, id: 'create:large_cogwheel', props: { axis } });
const small = (pos: Vec3, axis: string): B => ({ pos, id: 'create:cogwheel', props: { axis } });
const press = (pos: Vec3, facing: string): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: facing } });
const motor = (pos: Vec3, facing: string, rpm: number): B =>
  ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });

const CTRL: Vec3 = [5, 0, 0];
/** 4 small water wheels → shaft → controller → large cog → small cog (×2) → 2 presses. */
const wheelRig = (scroll: number, flow?: number) => sch([
  wheel([0, 0, 0], flow), wheel([1, 0, 0], flow), wheel([2, 0, 0], flow), wheel([3, 0, 0], flow),
  shaft([4, 0, 0], 'x'), ctrl(CTRL, scroll), large([5, 1, 0], 'z'), small([6, 2, 0], 'z'),
  press([6, 2, 1], 'south'), press([6, 2, 2], 'south'),
]);

const withScroll = (s: Schematic, pos: Vec3, v: number) => applyEdits(s, [{ kind: 'set-nbt-int', pos, tag: 'ScrollValue', value: v }]);
const netOf = (r: AnalysisReport, pos: Vec3) => {
  const b = r.blocks.find((x) => posKey(x.pos) === posKey(pos))!;
  return r.networks.find((n) => n.id === b.network)!;
};

/** Largest integer v ≤ 256 with pool used(v) ≤ margin × capacity, from v1 analyses at v and v+1 (used linear in v). */
function expectedBound(s: Schematic, pos: Vec3, v: number, margin: number): number {
  const n0 = netOf(analyze(withScroll(s, pos, v)), pos);
  const n1 = netOf(analyze(withScroll(s, pos, v + 1)), pos);
  const b = n1.used - n0.used;
  const a = n0.used - b * v;
  expect(b).toBeGreaterThan(0);
  expect(n1.capacity).toBe(n0.capacity);
  return Math.min(256, Math.floor((margin * n0.capacity - a) / b + 1e-9));
}

describe('speedCheck', () => {
  it('raises to the 100% bound when capacity comes from the file', () => {
    const s = wheelRig(16, 1);
    const r = analyze(s);
    expect(netOf(r, CTRL).capacity).toBe(1024);
    const want = expectedBound(s, CTRL, 16, 1);
    expect(want).toBeGreaterThan(16);
    const c = speedCheck(s, r);
    expect(c).toHaveLength(1);
    expect(c[0].category).toBe('speed');
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: CTRL, tag: 'ScrollValue', value: want }]);
    expect(c[0].title).toBe(`Raise speed controller at 5, 0, 0 from 16 to ${want} RPM`);
    expect(c[0].warnings ?? []).toEqual([]);
    expect(c[0].exclusiveGroup).toBe('pool:0,0,0');
    const v = verify(s, r, c[0].edits, undefined, c[0].opts);
    expect(v.ok).toBe(true);
    expect(fill(netOf(v.after, CTRL))).toBeLessThanOrEqual(1);
    // one more RPM would overstress
    expect(netOf(analyze(withScroll(s, CTRL, want + 1)), CTRL).overstressed).toBe(true);
  });

  it('keeps 10% spare when capacity is assumed', () => {
    const s = wheelRig(16);
    const r = analyze(s);
    expect(netOf(r, CTRL).assumed).toBe(true);
    const want = expectedBound(s, CTRL, 16, 0.9);
    expect(want).toBeLessThan(expectedBound(s, CTRL, 16, 1));
    const c = speedCheck(s, r);
    expect(c).toHaveLength(1);
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: CTRL, tag: 'ScrollValue', value: want }]);
    expect(c[0].warnings).toContain("Kept 10% spare because this network's capacity is assumed.");
    const v = verify(s, r, c[0].edits, undefined, c[0].opts);
    expect(v.ok).toBe(true);
    expect(fill(netOf(v.after, CTRL))).toBeLessThanOrEqual(0.9);
  });

  it('never exceeds 256 RPM', () => {
    const s = sch([motor([0, 0, 0], 'east', 64), large([1, 0, 0], 'x'), small([1, 1, 1], 'x'), press([2, 1, 1], 'east')]);
    const r = analyze(s);
    expect(Math.abs(r.blocks.find((b) => posKey(b.pos) === '1,1,1')!.rpm!)).toBe(128);
    const c = speedCheck(s, r);
    expect(c).toHaveLength(1);
    expect(c[0].category).toBe('speed');
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: [0, 0, 0], tag: 'ScrollValue', value: 128 }]);
    expect(c[0].title).toBe('Raise creative motor at 0, 0, 0 from 64 to 128 RPM (creative-only)');
    expect(c[0].exclusiveGroup).toBe('pool:0,0,0');
    expect(verify(s, r, c[0].edits, undefined, c[0].opts).ok).toBe(true);
  });

  it('fixes an overstressed network', () => {
    const s = wheelRig(64, 1);
    const r = analyze(s);
    expect(netOf(r, CTRL).overstressed).toBe(true);
    const want = expectedBound(s, CTRL, 16, 1);
    const c = speedCheck(s, r);
    expect(c).toHaveLength(1);
    expect(c[0].category).toBe('fix');
    expect(c[0].opts).toEqual({ allowSlower: true, fixesOverstress: true });
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: CTRL, tag: 'ScrollValue', value: want }]);
    expect(c[0].title).toBe(`Lower speed controller at 5, 0, 0 from 64 to ${want} RPM so the network runs`);
    const v = verify(s, r, c[0].edits, undefined, c[0].opts);
    expect(v.ok).toBe(true);
    expect(netOf(v.after, CTRL).overstressed).toBe(false);
    expect(netOf(v.after, [6, 2, 1]).overstressed).toBe(false);
  });

  it('keeps the sign of a negative setting', () => {
    const s = wheelRig(-16, 1);
    const want = expectedBound(wheelRig(16, 1), CTRL, 16, 1);
    const c = speedCheck(s, analyze(s));
    expect(c).toHaveLength(1);
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: CTRL, tag: 'ScrollValue', value: -want }]);
  });

  it('no candidate when already at the bound', () => {
    const want = expectedBound(wheelRig(16, 1), CTRL, 16, 1);
    const s = wheelRig(want, 1);
    expect(speedCheck(s, analyze(s))).toEqual([]);
  });

  it('skips controllers at 0', () => {
    const s = wheelRig(0, 1);
    expect(speedCheck(s, analyze(s))).toEqual([]);
  });

  it('a creative motor and the controller it drives share one exclusive group', () => {
    const s = sch([
      motor([3, 0, 0], 'east', 16), shaft([4, 0, 0], 'x'), ctrl(CTRL, 16), large([5, 1, 0], 'z'), small([6, 2, 0], 'z'),
      press([6, 2, 1], 'south'),
    ]);
    const c = speedCheck(s, analyze(s));
    expect(c.map((x) => x.title)).toEqual([
      'Raise creative motor at 3, 0, 0 from 16 to 256 RPM (creative-only)',
      'Raise speed controller at 5, 0, 0 from 16 to 128 RPM',
    ]);
    expect(c.map((x) => x.exclusiveGroup)).toEqual(['pool:3,0,0', 'pool:3,0,0']);
  });

  it('nested controllers share the pool root exclusive group', () => {
    // motor → controller A; A's cog side → controller B; B's cog side → small cog (×2) → press. One stress pool.
    const s = sch([
      motor([0, 0, 0], 'east', 16), shaft([1, 0, 0], 'x'),
      { pos: [2, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: 16 } },
      large([2, 1, 0], 'z'), shaft([2, 1, 1], 'z'),
      { pos: [2, 1, 2], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'z' }, nbt: { ScrollValue: 16 } },
      large([2, 2, 2], 'x'), small([2, 3, 3], 'x'), press([3, 3, 3], 'east'),
    ]);
    const r = analyze(s);
    const nA = r.blocks.find((b) => posKey(b.pos) === '2,0,0')!.network;
    const nB = r.blocks.find((b) => posKey(b.pos) === '2,1,2')!.network;
    expect(nA).not.toBe(nB); // B sits in A's cog-side network
    const c = speedCheck(s, r);
    const ctrls = c.filter((x) => x.title.includes('speed controller'));
    expect(ctrls.map((x) => x.key)).toEqual(['speed:2,0,0', 'speed:2,1,2']);
    expect(c.map((x) => x.exclusiveGroup)).toEqual(c.map(() => 'pool:0,0,0'));
  });

  it('drops a target whose solved bound fails verification (steps down, then gives up)', () => {
    // A slower motor's value changes nothing while a faster motor drives the network, so its linear bound is 256;
    // once it wins, the ×2 gear-up exceeds 256 RPM at every value tried (256 … 248), so it is dropped.
    const s = sch([
      motor([0, 0, 0], 'east', 16), shaft([1, 0, 0], 'x'), large([2, 0, 0], 'x'), small([2, 1, 1], 'x'),
      press([3, 1, 1], 'east'), shaft([3, 0, 0], 'x'), motor([4, 0, 0], 'west', -100),
    ]);
    const r = analyze(s);
    expect(Math.abs(r.blocks.find((b) => posKey(b.pos) === '2,1,1')!.rpm!)).toBe(200);
    const c = speedCheck(s, r);
    expect(c.map((x) => x.key)).toEqual(['speed:4,0,0']);
    expect(c[0].edits).toEqual([{ kind: 'set-nbt-int', pos: [4, 0, 0], tag: 'ScrollValue', value: -128 }]);
  });

  it('skips a controller that is not driven', () => {
    const s = sch([ctrl(CTRL, 16), large([5, 1, 0], 'z'), small([6, 2, 0], 'z'), press([6, 2, 1], 'south')]);
    expect(speedCheck(s, analyze(s))).toEqual([]);
  });
});
