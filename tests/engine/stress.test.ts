import { describe, it, expect } from 'vitest';
import { buildGraph } from '../../src/engine/kinetics/graph';
import { resolveSources } from '../../src/engine/kinetics/sources';
import { solveKinetics } from '../../src/engine/kinetics/solve';
import { computeStress } from '../../src/engine/kinetics/stress';
import type { BlockInstance, Schematic, Vec3 } from '../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[]): Schematic => ({
  size: [16, 8, 8],
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});
const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const cog = (pos: Vec3, axis: string): B => ({ pos, id: 'create:cogwheel', props: { axis } });
const large = (pos: Vec3, axis: string): B => ({ pos, id: 'create:large_cogwheel', props: { axis } });
const motor = (pos: Vec3, facing: string, rpm: number): B => ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });
const press = (pos: Vec3, facing = 'east'): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: facing } });

function run(blocks: B[]) {
  const s = sch(blocks);
  const g = buildGraph(s);
  const { sources } = resolveSources(g, s);
  const sol = solveKinetics(g, sources);
  return { g, sol, st: computeStress(g, sol, sources) };
}

describe('computeStress', () => {
  it('motor 64 + press: capacity 1048576, used 512', () => {
    const { st } = run([motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), press([2, 0, 0])]);
    expect(st).toEqual([{ network: 0, capacity: 1048576, used: 512, overstressed: false, assumed: false }]);
  });

  it('small water wheel + 5 presses is overstressed and assumed', () => {
    const wheel: B = { pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' } };
    const blocks: B[] = [wheel];
    for (let i = 1; i <= 5; i++) blocks.push(press([2 * i - 1, 0, 0]), shaft([2 * i, 0, 0], 'x'));
    const { st } = run(blocks);
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ capacity: 256, used: 320, overstressed: true, assumed: true });
  });

  it('capacity uses each source\'s own generated speed, not the network speed', () => {
    // Create: getActualCapacityOf = capacity × |getGeneratedSpeed()|. Motor 16 RPM drives the line at 16; the
    // water wheel (FlowScore 1) still only generates 8 RPM → 16384×16 + 32×8.
    const wheel: B = { pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' }, nbt: { FlowScore: 1 } };
    // ScrollValue −16 facing west turns the same way as the wheel (+16 would be a direction conflict).
    const { st, sol } = run([wheel, shaft([1, 0, 0], 'x'), motor([2, 0, 0], 'west', -16)]);
    expect(sol.networks[0].status).toBe('ok');
    expect(Math.abs(sol.rpm[0])).toBe(16);
    expect(st[0].capacity).toBe(16384 * 16 + 32 * 8);
  });

  it('no-source network is never overstressed', () => {
    const { st } = run([shaft([0, 0, 0], 'x'), press([1, 0, 0])]);
    expect(st[0].capacity).toBe(0);
    expect(st[0].overstressed).toBe(false);
  });

  it('speed controller pools the cog side into the controller network', () => {
    const ctrl: B = { pos: [1, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: 128 } };
    const { g, sol, st } = run([
      motor([0, 0, 0], 'east', 64), ctrl, large([1, 1, 0], 'z'), cog([2, 2, 0], 'z'), shaft([2, 2, 1], 'z'), press([2, 2, 2], 'south'),
    ]);
    const c = g.byPos.get('1,0,0')!;
    const cogNet = sol.controllerLinks[0].cogNode;
    const a = st[sol.networkOf[c]];
    const b = st[sol.networkOf[cogNet]];
    expect(a.capacity).toBe(16384 * 64);
    const pressRpm = Math.abs(sol.rpm[g.byPos.get('2,2,2')!]);
    expect(pressRpm).toBeGreaterThan(0);
    expect(a.used).toBe(8 * pressRpm);
    expect(b).toMatchObject({ capacity: a.capacity, used: a.used, overstressed: a.overstressed, assumed: a.assumed });
  });
});
