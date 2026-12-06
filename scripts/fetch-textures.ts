/**
 * Fetches the texture packs at pinned commits and copies ONLY the PNGs that
 * src/data/textures.json references (plus each pack's MIT LICENSE) into
 * public/textures/. Never copies anything from a `models/` folder.
 *
 * Run: npm run textures
 * Offline/mirror use: set WOC_ZIP / BW_ZIP to a local zip of the pinned commit.
 */
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';

interface Pack {
  prefix: 'woc' | 'bw';
  url: string;
  env: string;
  texDir: string;
  licenseOut: string;
}

const PACKS: Pack[] = [
  {
    prefix: 'woc',
    url: 'https://codeload.github.com/soapinamicrowave/createworldofcolor/zip/d928cdbccdde781a26f7d741f4c71488486f0c83',
    env: 'WOC_ZIP',
    texDir: 'assets/create/textures/block/',
    licenseOut: 'LICENSE.woc.txt',
  },
  {
    prefix: 'bw',
    url: 'https://codeload.github.com/brays-packs/brays-world/zip/a61922b6f517785f6a4531215e6d406f32141f30',
    env: 'BW_ZIP',
    texDir: 'assets/minecraft/textures/block/',
    licenseOut: 'LICENSE.bw.txt',
  },
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'public', 'textures');

type Entry = { top?: string; side?: string; bottom?: string; color: string };

function referenced(prefix: string): Set<string> {
  const table = JSON.parse(readFileSync(join(root, 'src/data/textures.json'), 'utf8')) as Record<string, Entry>;
  const out = new Set<string>();
  for (const e of Object.values(table)) {
    for (const p of [e.top, e.side, e.bottom]) if (p?.startsWith(prefix + '/')) out.add(p.slice(prefix.length + 1));
  }
  return out;
}

/** Animated textures are stacked frames (taller than wide): keep frame 0. */
function firstFrame(buf: Uint8Array): Uint8Array {
  const png = PNG.sync.read(Buffer.from(buf));
  if (png.height <= png.width) return buf;
  const frame = new PNG({ width: png.width, height: png.width });
  PNG.bitblt(png, frame, 0, 0, png.width, png.width, 0, 0);
  return PNG.sync.write(frame);
}

async function load(pack: Pack): Promise<Record<string, Uint8Array>> {
  const local = process.env[pack.env];
  let zip: Uint8Array;
  if (local) {
    zip = new Uint8Array(readFileSync(local));
  } else {
    const res = await fetch(pack.url);
    if (!res.ok) throw new Error(`${pack.url}: HTTP ${res.status}`);
    zip = new Uint8Array(await res.arrayBuffer());
  }
  // Only inflate what we may need: the licence and block textures (never models/).
  const files = unzipSync(zip, {
    filter: (f) => /\/LICENSE$/.test(f.name) || (f.name.includes('/' + pack.texDir) && f.name.endsWith('.png')),
  });
  const stripped: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) stripped[name.slice(name.indexOf('/') + 1)] = data;
  return stripped;
}

for (const pack of PACKS) {
  const files = await load(pack);
  const dest = join(outRoot, pack.prefix);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  const license = files['LICENSE'];
  if (!license) throw new Error(`${pack.prefix}: LICENSE missing in archive`);
  writeFileSync(join(dest, pack.licenseOut), license);

  let n = 0;
  for (const rel of referenced(pack.prefix)) {
    if (rel.split('/').includes('models')) throw new Error(`refusing models path: ${rel}`);
    const data = files[pack.texDir + rel];
    if (!data) throw new Error(`${pack.prefix}: ${pack.texDir}${rel} not found in pack`);
    const target = join(dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, firstFrame(data));
    n++;
  }
  console.log(`${pack.prefix}: ${n} textures + ${pack.licenseOut}`);
}
