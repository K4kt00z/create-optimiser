import type { FlowLine, FlowReport } from '../engine/flow/analyze';
import type { Vec3 } from '../engine/types';
import { blockName, fmtOps, fmtPos, plural } from './format';

/*
 * Item-flow copy (v3a Task 6). Rates in the report are already rounded to 2 decimals; here they get one decimal,
 * with "≈" when that rounding changed the number (as v1 marks approximate rates). Never prints Infinity/NaN/null:
 * callers handle a line's null / Infinity atMost through `flowHeadline`, and an unbounded number shows as "no limit".
 */

/** Line ids are 0-based in the report; the UI counts from 1. */
export const lineLabel = (id: number) => `Line ${id + 1}`;

/** 38.71 → "≈38.7", 150 → "150", 10240 → "10,240". */
export function fmtRate(n: number): string {
  if (!Number.isFinite(n)) return 'no limit';
  const s = fmtOps(n);
  return Math.round(n * 10) / 10 === n ? s : `≈${s}`;
}

const at = (b: { id: string; pos: Vec3 }) => `${blockName(b.id)} at ${fmtPos(b.pos)}`;

/** "a", "a and b", "a, b and c", "a, b, c and 2 more" */
function joinPositions(ps: Vec3[]): string {
  const shown = ps.slice(0, 3).map(fmtPos);
  const rest = ps.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** A group of blocks: "mechanical press at x, y, z", "2 mechanical presses at … and …", mixed ids listed one by one. */
function groupText(blocks: { id: string; pos: Vec3 }[]): string {
  if (blocks.length === 1) return at(blocks[0]);
  if (blocks.every((b) => b.id === blocks[0].id)) {
    return `${blocks.length} ${plural(blockName(blocks[0].id))} at ${joinPositions(blocks.map((b) => b.pos))}`;
  }
  const shown = blocks.slice(0, 3).map(at);
  const rest = blocks.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** The line's headline: how much it can carry and what limits it. */
export function flowHeadline(l: FlowLine): string {
  if (l.atMost === null) return 'Contains a loop — not analysed';
  if (!Number.isFinite(l.atMost)) return 'No limit found among followed blocks';
  const head = `At most ${fmtRate(l.atMost)} items/min`;
  const blocks = l.limitedByBlocks ?? [];
  if (!l.limitedBy || blocks.length === 0) return head;
  if (l.atMost === 0) {
    const why = blocks.find((b) => b.reason);
    if (why) return `${head} — ${at(why)} is ${why.reason}`;
  }
  const share = l.limitedBy.share;
  let s = `${head} — limited by ${groupText(blocks)}`;
  if (share) s += blocks.length === 1 ? ` (1 of ${share.of} equal shares)` : ` (each 1 of ${share.of} equal shares)`;
  if (share || blocks.length > 1) s += `, together at most ${fmtRate(l.limitedBy.combined)}/min`;
  return s;
}

/** "Other limits: andesite belt funnel 150/min · belt 10,240/min", or undefined when there are none. */
export function otherLimitsText(l: FlowLine): string | undefined {
  const parts = l.otherLimits.filter((o) => o.blocks.length > 0).map((o) => {
    const name = o.blocks.length === 1 || !o.blocks.every((b) => b.id === o.blocks[0].id)
      ? (o.blocks.length === 1 ? blockName(o.blocks[0].id) : `${o.blocks.length} blocks`)
      : `${o.blocks.length} ${plural(blockName(o.blocks[0].id))}`;
    return `${name} ${fmtRate(o.combined)}/min`;
  });
  return parts.length ? `Other limits: ${parts.join(' · ')}` : undefined;
}

/** Where a line is only partly followed (loops are covered by the headline). */
export function partialTexts(l: FlowLine): string[] {
  const out: string[] = [];
  for (const p of l.partial) {
    if (p.kind === 'continues') out.push(`continues into ${at(p)} (not followed)`);
    else if (p.kind === 'fed_by') {
      const full = l.ifFedFully && l.atMost !== null && Number.isFinite(l.atMost)
        ? ` — at most ${fmtRate(l.atMost)}/min if fed fully` : '';
      out.push(`fed by ${at(p)} (not followed)${full}`);
    }
  }
  return out;
}

/** "fed from chest at x, y, z, which receives at most 150/min from Line 2" */
export function fedFromText(l: FlowLine, id: (pos: Vec3) => string | undefined): string | undefined {
  const f = l.fedFrom;
  if (!f) return undefined;
  const name = id(f.storage);
  const where = name ? `${blockName(name)} at ${fmtPos(f.storage)}` : `storage at ${fmtPos(f.storage)}`;
  const lines = f.lines.length > 1
    ? `Lines ${joinWords(f.lines.map((n) => String(n + 1)))}`
    : lineLabel(f.line);
  return `fed from ${where}, which receives at most ${fmtRate(f.atMost)}/min from ${lines}`;
}

const joinWords = (w: string[]) => (w.length <= 1 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);

/** Whether a line's numbers rest on assumptions (the line's own flag, or a storage supply it is limited by). */
export const lineAssumed = (l: FlowLine) => l.assumed || (l.limitedByBlocks ?? []).some((b) => b.source === 'assumed');

/** "Items: at most ≈38.7/min (Line 1)" per line the block is in, for the selection panel. */
export function blockRateTexts(r: FlowReport, key: (pos: Vec3) => string, k: string): string[] {
  return r.blockRates
    .filter((b) => key(b.pos) === k)
    .map((b) => `Items: at most ${fmtRate(b.itemsPerMin)}/min (${lineLabel(b.line)})`);
}
