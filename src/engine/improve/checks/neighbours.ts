import { blockDef, isKnownNonKinetic } from '../../data';
import { DIR_VEC, shaftFaces } from '../../kinetics/faces';
import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../../types';

/** the six face neighbours' offsets */
export const FACES: readonly Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/**
 * An addon block (no kinetics entry and not known non-kinetic) or an unsupported (unmodelled) kinetic block: it may
 * take rotation from a neighbour without the analysis seeing it.
 */
export function isOpaque(id: string): boolean {
  const def = blockDef(id);
  return def ? def.kind === 'unsupported' : !isKnownNonKinetic(id);
}

export interface Neighbours {
  /** opaque blocks face-adjacent to `p` (first block per position, as everywhere else) */
  opaqueNear(p: Vec3): BlockInstance[];
  /** true when an opaque block is face-adjacent to `p` */
  opaqueAt(p: Vec3): boolean;
  /** true when one of the block's shaft faces points out of the structure (it may drive something outside it) */
  exitsStructure(b: BlockInstance): boolean;
}

/** Neighbour lookups on `s`; the position index is built once per call. */
export function neighbours(s: Schematic): Neighbours {
  const at = new Map<string, BlockInstance>();
  for (const b of s.blocks) if (!at.has(posKey(b.pos))) at.set(posKey(b.pos), b);
  return neighboursWith(s.size, (p) => at.get(posKey(p)));
}

/**
 * Neighbour lookups through `at` (the block at a position of a structure of `size`, first entry per position). The
 * blocks `at` returns are only read for their id, and `exitsStructure` reads the given block's own `pos`.
 */
export function neighboursWith(size: Vec3, at: (p: Vec3) => BlockInstance | undefined): Neighbours {
  const opaqueNear = (p: Vec3) => {
    const out: BlockInstance[] = [];
    for (const d of FACES) {
      const b = at([p[0] + d[0], p[1] + d[1], p[2] + d[2]]);
      if (b && isOpaque(b.id)) out.push(b);
    }
    return out;
  };
  return {
    opaqueNear,
    opaqueAt: (p) => opaqueNear(p).length > 0,
    exitsStructure: (b) => {
      const def = blockDef(b.id);
      if (!def) return false;
      return shaftFaces(b, def).some((f) => {
        const d = DIR_VEC[f];
        return [b.pos[0] + d[0], b.pos[1] + d[1], b.pos[2] + d[2]].some((v, k) => v < 0 || v >= size[k]);
      });
    },
  };
}
