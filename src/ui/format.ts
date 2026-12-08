const int = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const fmtSU = (n: number) => int.format(Math.round(n));
export const fmtRpm = (n: number) => dec1.format(n);
export const fmtOps = (n: number) => dec1.format(n);
export const fmtPos = (p: [number, number, number]) => `${p[0]}, ${p[1]}, ${p[2]}`;
export const shortId = (id: string) => id.replace(/^minecraft:/, '');
/** "create:mechanical_press" → "mechanical press", "minecraft:chest" → "chest" (item-flow copy) */
export const blockName = (id: string) => id.slice(id.indexOf(':') + 1).replace(/_/g, ' ');

/** Network status as shown to the player: Create stops an overstressed network, so that wins over "OK". */
export function netStatusLabel(n: { status: 'ok' | 'no_source' | 'conflict'; overstressed: boolean }): string {
  if (n.status === 'conflict') return 'Conflict';
  if (n.status === 'no_source') return 'No power source';
  return n.overstressed ? 'Overstressed' : 'OK';
}

/** "create:mechanical_press" → "Press", "create:crushing_wheel" → "Crushing wheel" */
export function machineName(id: string): string {
  const n = id.slice(id.indexOf(':') + 1).replace(/^mechanical_/, '').replace(/_/g, ' ');
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/** A stress fill (used / capacity) as a whole percentage. */
export const fmtFill = (f: number) => (Number.isFinite(f) ? `${int.format(Math.round(f * 100))}%` : 'over capacity');

const signed = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);

interface EffectLike {
  machines: { pos: [number, number, number]; id: string; rpmBefore: number; rpmAfter: number; opsBefore: number | null; opsAfter: number | null; approximate: boolean }[];
  networks: { fillBefore: number; fillAfter: number; assumed: boolean }[];
  materials: { id: string; delta: number }[];
  size?: { before: [number, number, number]; after: [number, number, number] };
}

/** "press" → "presses", "mixer" → "mixers" */
export const plural = (w: string) => (/(s|sh|ch|x|z)$/.test(w) ? `${w}es` : `${w}s`);

/**
 * The parts of an Improve effect line: up to `maxMachines` machine changes, identical ones grouped ("Press ≈9.9 →
 * ≈19.8/min", "2 presses ≈19.7 → ≈38.7/min"), "N more machines", the network whose stress changes most ("Network
 * stress 12% → 49%", left out when it rounds to the same percentage), block count changes and the size change.
 * `assumed` says whether a machine's rate rests on an assumed source value (marked like v1).
 */
export function effectParts(e: EffectLike, assumed: (pos: [number, number, number]) => boolean, maxMachines = 3): string[] {
  const out: string[] = [];
  const groups = new Map<string, { id: string; change: string; count: number }>();
  for (const m of e.machines) {
    const mark = assumed(m.pos) ? ' (assumed)' : '';
    const a = m.approximate ? '≈' : '';
    const change = m.opsBefore !== null && m.opsAfter !== null
      ? `${a}${fmtOps(m.opsBefore)} → ${a}${fmtOps(m.opsAfter)}/min${mark}`
      : `${fmtRpm(Math.abs(m.rpmBefore))} → ${fmtRpm(Math.abs(m.rpmAfter))} RPM${mark}`;
    const k = `${m.id}|${change}`;
    const g = groups.get(k);
    if (g) g.count++;
    else groups.set(k, { id: m.id, change, count: 1 });
  }
  const list = [...groups.values()];
  for (const g of list.slice(0, maxMachines)) {
    const name = machineName(g.id);
    out.push(g.count === 1 ? `${name} ${g.change}` : `${g.count} ${plural(name.toLowerCase())} ${g.change}`);
  }
  const rest = list.slice(maxMachines).reduce((n, g) => n + g.count, 0);
  if (rest) out.push(`${rest} more machine${rest === 1 ? '' : 's'}`);
  if (e.networks.length) {
    const n = e.networks.reduce((a, b) => (Math.abs(b.fillAfter - b.fillBefore) > Math.abs(a.fillAfter - a.fillBefore) ? b : a));
    const before = fmtFill(n.fillBefore), after = fmtFill(n.fillAfter);
    if (before !== after) out.push(`Network stress ${before} → ${after}${n.assumed ? ' (assumed)' : ''}`);
  }
  if (e.materials.length) out.push(e.materials.map((m) => `${signed(m.delta)} ${shortId(m.id)}`).join(', '));
  if (e.size) out.push(`Size ${e.size.before.join('×')} → ${e.size.after.join('×')}`);
  return out;
}
