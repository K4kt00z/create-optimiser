const int = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const fmtSU = (n: number) => int.format(Math.round(n));
export const fmtRpm = (n: number) => dec1.format(n);
export const fmtOps = (n: number) => dec1.format(n);
export const fmtPos = (p: [number, number, number]) => `${p[0]}, ${p[1]}, ${p[2]}`;
export const shortId = (id: string) => id.replace(/^minecraft:/, '');

/** Network status as shown to the player: Create stops an overstressed network, so that wins over "OK". */
export function netStatusLabel(n: { status: 'ok' | 'no_source' | 'conflict'; overstressed: boolean }): string {
  if (n.status === 'conflict') return 'Conflict';
  if (n.status === 'no_source') return 'No power source';
  return n.overstressed ? 'Overstressed' : 'OK';
}
