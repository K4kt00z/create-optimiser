import type { FlowLine, FlowReport } from '../engine/flow/analyze';
import { posKey, type Vec3 } from '../engine/types';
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

/**
 * The line's headline: how much it can carry and what limits it. When not-followed feeds raise the bound of a line that
 * also has followed sources, the headline gives the followed bound ("… from followed sources"); the "if fed fully"
 * bound is on the fed-by note (partialTexts), or appended here when the feeds sit upstream of a storage.
 */
export function flowHeadline(l: FlowLine): string {
  if (l.atMost === null) return 'Contains a loop — not analysed';
  if (l.followed) {
    const s = limitText(l.followed.atMost, ' from followed sources', l.followed.limitedBy, l.followed.limitedByBlocks);
    if (l.partial.some((p) => p.kind === 'fed_by')) return s;
    const full = Number.isFinite(l.atMost) ? `at most ${fmtRate(l.atMost)}/min` : 'no limit found';
    return `${s}; ${full} if the not-followed blocks feeding it upstream are fed fully`;
  }
  if (!Number.isFinite(l.atMost)) return 'No limit found among followed blocks';
  return limitText(l.atMost, '', l.limitedBy, l.limitedByBlocks);
}

function limitText(atMost: number, from: string, limitedBy: FlowLine['limitedBy'], limitedByBlocks: FlowLine['limitedByBlocks']): string {
  if (!Number.isFinite(atMost)) return `No limit found among followed blocks${from}`;
  const head = `At most ${fmtRate(atMost)} items/min${from}`;
  const blocks = limitedByBlocks ?? [];
  if (!limitedBy || blocks.length === 0) return head;
  if (atMost === 0) {
    const why = blocks.find((b) => b.reason);
    if (why) return `${head} — ${at(why)}: ${why.reason}`;
  }
  const share = limitedBy.share;
  let s = `${head} — limited by ${groupText(blocks)}${shareNote(blocks.length, share)}`;
  if (share || blocks.length > 1) s += `, together at most ${fmtRate(limitedBy.combined)}/min`;
  return s;
}

function shareNote(n: number, share: { of: number; part?: number; den?: number } | undefined): string {
  if (!share) return '';
  if (share.part !== undefined && share.den !== undefined) {
    return n === 1 ? ` (gets ${share.part} of every ${share.den} items)` : ` (each gets ${share.part} of every ${share.den} items)`;
  }
  return n === 1 ? ` (1 of ${share.of} equal shares)` : ` (each 1 of ${share.of} equal shares)`;
}

/**
 * "Other limits: andesite belt funnel at 1, 1, 1: 150/min · 2 belts at … and …: together 10,240/min", or undefined
 * when there are none. Unbounded limits are left out.
 */
export function otherLimitsText(l: FlowLine): string | undefined {
  const parts = l.otherLimits.filter((o) => o.blocks.length > 0 && Number.isFinite(o.combined)).map((o) =>
    o.blocks.length === 1 && !o.share
      ? `${at(o.blocks[0])}: ${fmtRate(o.combined)}/min`
      : `${groupText(o.blocks)}${shareNote(o.blocks.length, o.share)}: together ${fmtRate(o.combined)}/min`);
  return parts.length ? `Other limits: ${parts.join(' · ')}` : undefined;
}

/**
 * Where a line is only partly followed (loops are covered by the headline). The "if fed fully" bound is said once,
 * on the last fed-by note.
 */
export function partialTexts(l: FlowLine): string[] {
  const out: string[] = [];
  const lastFed = l.partial.map((p) => p.kind).lastIndexOf('fed_by');
  l.partial.forEach((p, i) => {
    if (p.kind === 'continues') out.push(`continues into ${at(p)} (not followed)`);
    else if (p.kind === 'fed_by') {
      const full = i === lastFed && l.ifFedFully && l.atMost !== null && Number.isFinite(l.atMost)
        ? ` — at most ${fmtRate(l.atMost)}/min if fed fully` : '';
      out.push(`fed by ${at(p)} (not followed)${full}`);
    }
  });
  return out;
}

/**
 * "fed from chest at x, y, z, which receives at most 150/min from Line 2"; unbounded supply:
 * "fed from chest at x, y, z, filled by Line 2 (no limit found)".
 */
export function fedFromText(l: FlowLine, id: (pos: Vec3) => string | undefined): string | undefined {
  const f = l.fedFrom;
  if (!f) return undefined;
  const name = id(f.storage);
  const where = name ? `${blockName(name)} at ${fmtPos(f.storage)}` : `storage at ${fmtPos(f.storage)}`;
  const lines = f.lines.length > 1
    ? `Lines ${joinWords(f.lines.map((n) => String(n + 1)))}`
    : lineLabel(f.line);
  if (!Number.isFinite(f.atMost)) return `fed from ${where}, filled by ${lines} (no limit found)`;
  return `fed from ${where}, which receives at most ${fmtRate(f.atMost)}/min from ${lines}`;
}

const joinWords = (w: string[]) => (w.length <= 1 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);

/** Whether a line's numbers rest on assumptions (the line's own flag, or a storage supply it is limited by). */
export const lineAssumed = (l: FlowLine) => l.assumed || (l.limitedByBlocks ?? []).some((b) => b.source === 'assumed');

/**
 * For the selection panel, per line the block is in: "Items: at most ≈38.7/min (Line 1)" ("Items: no limit found
 * (Line 1)" if unbounded), and "Items: not analysed (loop, Line 2)" for a loop line whose path names the block.
 */
export function blockRateTexts(r: FlowReport, key: (pos: Vec3) => string, k: string): string[] {
  const out = r.blockRates
    .filter((b) => key(b.pos) === k)
    .map((b) => Number.isFinite(b.itemsPerMin)
      ? `Items: at most ${fmtRate(b.itemsPerMin)}/min${b.ifFedFully ? ' if fed fully' : ''} (${lineLabel(b.line)})`
      : `Items: no limit found (${lineLabel(b.line)})`);
  for (const l of r.lines) {
    if (l.atMost === null && l.path.some((p) => key(p.pos) === k)) out.push(`Items: not analysed (loop, ${lineLabel(l.id)})`);
  }
  return out;
}

/**
 * The blocks of line `id` for the 3D highlight: every block with a rate on the line (all blocks of belt ranges, double
 * chests, vaults), then the path's steps (storages between lines, lines that carry nothing or are not analysed), once
 * each. Outside steps have no block and are left out.
 */
export function lineBlocks(r: FlowReport, id: number): Vec3[] {
  const seen = new Set<string>();
  const out: Vec3[] = [];
  const add = (p: Vec3) => {
    const k = posKey(p);
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  };
  for (const b of r.blockRates) if (b.line === id) add(b.pos);
  for (const s of r.lines.find((l) => l.id === id)?.path ?? []) if (s.kind !== 'outside') add(s.pos);
  return out;
}
