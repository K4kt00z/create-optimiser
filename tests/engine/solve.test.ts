import { describe, it, expect } from 'vitest';
import { buildGraph, type KGraph } from '../../src/engine/kinetics/graph';
import { resolveSources } from '../../src/engine/kinetics/sources';
import { solveKinetics } from '../../src/engine/kinetics/solve';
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

function solve(blocks: B[], maxRpm?: number) {
  const s = sch(blocks);
  const g = buildGraph(s);
  const { sources } = resolveSources(g, s);
  return { g, r: solveKinetics(g, sources, maxRpm) };
}
const at = (g: KGraph, p: Vec3) => {
  const i = g.byPos.get(p.join(','));
  if (i === undefined) throw new Error(`no node at ${p}`);
  return i;
};

describe('solveKinetics', () => {
  it('motor drives shaft line', () => {
    const { r } = solve([motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x'), shaft([3, 0, 0], 'x')]);
    expect(Array.from(r.rpm, Math.abs)).toEqual([64, 64, 64, 64]);
    expect(r.networks).toHaveLength(1);
    expect(r.networks[0].status).toBe('ok');
    expect(r.networks[0].nodes).toHaveLength(4);
    expect(r.networks[0].sources).toEqual([0]);
    expect(Array.from(r.networkOf)).toEqual([0, 0, 0, 0]);
    expect(r.conflicts).toEqual([]);
  });

  it('cog step-up doubles', () => {
    const { g, r } = solve([motor([0, 0, 0], 'east', 32), large([1, 0, 0], 'x'), cog([1, 1, 1], 'x')]);
    expect(Math.abs(r.rpm[at(g, [1, 0, 0])])).toBe(32);
    expect(Math.abs(r.rpm[at(g, [1, 1, 1])])).toBe(64);
    expect(r.networks[0].status).toBe('ok');
  });

  it('network without source', () => {
    const { r } = solve([shaft([0, 0, 0], 'x'), shaft([1, 0, 0], 'x'), { pos: [2, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } }]);
    expect(Array.from(r.rpm)).toEqual([0, 0, 0]);
    expect(r.networks).toHaveLength(1);
    expect(r.networks[0].status).toBe('no_source');
    expect(r.networks[0].sources).toEqual([]);
  });

  it('opposite motors conflict', () => {
    const { r } = solve([motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x'), motor([3, 0, 0], 'west', 64)]);
    expect(r.networks).toHaveLength(1);
    expect(r.networks[0].status).toBe('conflict');
    expect(r.conflicts.map((c) => c.kind)).toContain('opposite_direction');
  });

  it('over max speed flagged', () => {
    const { g, r } = solve([motor([0, 0, 0], 'east', 256), large([1, 0, 0], 'x'), cog([1, 1, 1], 'x')]);
    const small = at(g, [1, 1, 1]);
    expect(Math.abs(r.rpm[small])).toBe(512);
    const over = r.conflicts.find((c) => c.kind === 'over_max_speed');
    expect(over?.nodes).toContain(small);
    expect(over?.nodes).not.toContain(at(g, [1, 0, 0]));
    expect(r.networks[0].status).toBe('ok');
  });

  it('gearbox reverses side outputs', () => {
    // Motor feeds the gearbox from the west, so its source face is west.
    // Create's GearboxBlockEntity axis modifier (RotationPropagator.getAxisModifier): same axis → the opposite
    // face is -1; other axis → -1 when the face points the same axis-direction as the source face, else 1.
    // Speeds are signed relative to each block's positive axis direction, so the straight-through east shaft
    // turns the same physical way as the input while its signed rpm flips.
    const { g, r } = solve([
      motor([0, 0, 0], 'east', 64),
      { pos: [1, 0, 0], id: 'create:gearbox', props: { axis: 'y' } },
      shaft([2, 0, 0], 'x'), shaft([1, 0, -1], 'z'), shaft([1, 0, 1], 'z'),
    ]);
    expect(r.rpm[at(g, [1, 0, 0])]).toBe(64);
    expect(r.rpm[at(g, [2, 0, 0])]).toBe(-64); // east: same axis as source, other face → -1
    expect(r.rpm[at(g, [1, 0, -1])]).toBe(-64); // north: negative like west → -1
    expect(r.rpm[at(g, [1, 0, 1])]).toBe(64); // south: positive vs west → 1
    expect(r.networks[0].status).toBe('ok');
    expect(r.conflicts).toEqual([]);
  });

  it('powered gearshift reverses its output; powered clutch blocks it', () => {
    const { g, r } = solve([
      motor([0, 0, 0], 'east', 64), { pos: [1, 0, 0], id: 'create:gearshift', props: { axis: 'x', powered: 'true' } }, shaft([2, 0, 0], 'x'),
      motor([0, 2, 0], 'east', 64), { pos: [1, 2, 0], id: 'create:clutch', props: { axis: 'x', powered: 'true' } }, shaft([2, 2, 0], 'x'),
    ]);
    expect(r.rpm[at(g, [1, 0, 0])]).toBe(64);
    expect(r.rpm[at(g, [2, 0, 0])]).toBe(-64);
    expect(r.rpm[at(g, [1, 2, 0])]).toBe(64);
    expect(r.rpm[at(g, [2, 2, 0])]).toBe(0);
    expect(r.networkOf[at(g, [2, 2, 0])]).toBe(r.networkOf[at(g, [0, 2, 0])]);
  });

  it('a square of gearboxes is consistent', () => {
    const gb = (pos: Vec3): B => ({ pos, id: 'create:gearbox', props: { axis: 'y' } });
    const { r } = solve([
      motor([0, 0, 0], 'east', 16),
      gb([1, 0, 0]), shaft([2, 0, 0], 'x'), gb([3, 0, 0]),
      shaft([1, 0, 1], 'z'), gb([1, 0, 2]), shaft([2, 0, 2], 'x'), gb([3, 0, 2]), shaft([3, 0, 1], 'z'),
    ]);
    expect(r.networks).toHaveLength(1);
    expect(r.conflicts).toEqual([]);
    expect(r.networks[0].status).toBe('ok');
  });

  it('a loop whose ratios multiply to 2 is a ratio loop', () => {
    // Powered adjustable chain gearshift (x2) to a chain drive, closed by an unpowered chain pair above.
    const drive = (pos: Vec3, part: string, id = 'create:encased_chain_drive', extra: Record<string, string> = {}): B => ({
      pos, id, props: { axis: 'y', part, axis_along_first: 'true', ...extra },
    });
    const { r } = solve([
      motor([0, -1, 0], 'up', 16),
      drive([0, 0, 0], 'start', 'create:adjustable_chain_gearshift', { powered: 'true' }), drive([1, 0, 0], 'end'),
      drive([0, 1, 0], 'start'), drive([1, 1, 0], 'end'),
    ]);
    expect(r.networks).toHaveLength(1);
    expect(r.conflicts.map((c) => c.kind)).toContain('ratio_loop');
    expect(r.networks[0].status).toBe('conflict');
  });

  it('faster source takes over a slower same-direction one', () => {
    const { r } = solve([motor([0, 0, 0], 'east', 32), shaft([1, 0, 0], 'x'), motor([2, 0, 0], 'west', -64)]);
    expect(Array.from(r.rpm)).toEqual([64, 64, 64]);
    expect(r.conflicts.map((c) => c.kind)).toEqual(['sources_disagree']);
    expect(r.conflicts[0].nodes).toEqual([2, 0]); // existing source, new source (it is also the contested node)
    expect(r.networks[0].status).toBe('ok');
    expect(r.networks[0].sources).toEqual([0, 2]);
  });

  it('a faster source re-sources a gearbox through a reversing face', () => {
    // Slow side: motor 64 → small cog → large cog (-32) → shaft → gearbox entered from the west.
    // Fast side: motor 48 north of the gearbox facing south. Under the old (west) source the north face reverses,
    // so it conveys -48: same sign as -32, faster → takes over. Re-sourced to the north face, the gearbox is +48
    // and its west output reverses again to -48 (Create's propagateNewSource sets the source before the speed).
    const { g, r } = solve([
      motor([0, 0, 0], 'east', 64), cog([1, 0, 0], 'x'), large([1, 1, 1], 'x'), shaft([2, 1, 1], 'x'),
      { pos: [3, 1, 1], id: 'create:gearbox', props: { axis: 'y' } }, motor([3, 1, 0], 'south', 48),
    ]);
    expect(r.rpm[at(g, [3, 1, 1])]).toBe(48);
    expect(r.rpm[at(g, [2, 1, 1])]).toBe(-48);
    expect(r.rpm[at(g, [3, 1, 0])]).toBe(48);
    expect(r.conflicts.filter((c) => c.kind !== 'sources_disagree')).toEqual([]);
    expect(r.networks[0].status).toBe('ok');
  });

  it('isolated nodes are singleton networks', () => {
    const { r } = solve([shaft([0, 0, 0], 'x'), shaft([0, 3, 0], 'z')]);
    expect(r.networks).toHaveLength(2);
    expect(r.networks.every((n) => n.status === 'no_source' && n.nodes.length === 1)).toBe(true);
  });

  describe('rotation speed controller', () => {
    const ctrl = (scroll: number): B => ({ pos: [1, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: scroll } });
    const rig = (scroll: number, rpm: number) => [
      motor([0, 0, 0], 'east', rpm), ctrl(scroll), large([1, 1, 0], 'z'), shaft([1, 1, 1], 'z'),
    ];

    it('drives the cog side at the target speed as a separate network', () => {
      const { g, r } = solve(rig(-100, 16));
      const c = at(g, [1, 0, 0]);
      const cogI = at(g, [1, 1, 0]);
      expect(r.rpm[c]).toBe(16);
      expect(r.rpm[cogI]).toBe(-100);
      expect(r.rpm[at(g, [1, 1, 1])]).toBe(-100);
      expect(r.networkOf[c]).not.toBe(r.networkOf[cogI]);
      expect(r.networks).toHaveLength(2);
      expect(r.networks[r.networkOf[cogI]].status).toBe('ok');
      expect(r.networks[r.networkOf[cogI]].sources).toEqual([cogI]);
      expect(r.controllerLinks).toEqual([{ controllerNode: c, cogNode: cogI }]);
    });

    it('gives the cog side no source when the controller is idle or set to 0', () => {
      for (const [scroll, rpm] of [[0, 16], [100, 0]]) {
        const { g, r } = solve(rig(scroll, rpm));
        const cogI = at(g, [1, 1, 0]);
        expect(r.rpm[cogI]).toBe(0);
        expect(r.networks[r.networkOf[cogI]].status).toBe('no_source');
        expect(r.controllerLinks).toHaveLength(1);
      }
    });
  });
});
