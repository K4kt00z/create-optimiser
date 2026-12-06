# Create Optimiser v1 — Schematic Analyzer: Design

## Intent

A free, open-source (AGPL-3.0) website for the Create community. A player drops in a
Create schematic and learns, without installing anything, whether their build works and
what holds it back: stress used vs. available, RPM at every machine, how fast each
processing machine runs, and which one is the slowest.

v1 only analyses. It never writes a modified schematic (that is v2).

## Goals

- Load a Create 6.x / Minecraft 1.21.1 schematic (`.nbt`) entirely in the browser.
- Show a materials list (block counts).
- Build every kinetic network and report, per network: sources, stress capacity, stress
  used, overstressed yes/no, and RPM at every kinetic block.
- For each processing machine, report its rate (items/min or ticks per operation) at its
  RPM, and mark the slowest machine per network.
- Show a 3D view of the build with coloured blocks; clicking a block shows its RPM, stress
  and network; overstressed networks and the bottleneck machine are highlighted.

## Non-goals (v1)

- Producing a modified or optimized schematic.
- Whole-line throughput (following items along belts, funnels, chutes, arms).
- Contraptions in motion, trains, fluids, logistics/stock network.
- Addon mods (their blocks are listed as "unknown" and ignored in calculations).
- Other Create/Minecraft versions.

## Anti-goals (failure even if it "works")

- Showing a confident number that is wrong. Anything based on an assumption is labelled
  as such; unknown blocks are listed, never guessed.
- Uploading the player's file anywhere. Everything stays on their machine.
- Bundling Mojang or Create assets (textures, models — not redistributable). Only
  openly licensed third-party textures (see UI) are bundled.

## Constraints

- Static site, hostable on GitHub Pages. No backend.
- Values come from Create 6.0.10 (tag `mc1.21.1-6.0.10`) defaults. Servers with changed
  stress config will see different in-game numbers; the page says so.
- Schematic format: vanilla structure NBT (gzipped): `size`, `palette` (block name +
  properties), `blocks` (pos, state index, optional block-entity `nbt`), `entities`.
  Create writes this format for its schematics.

## Approaches considered

1. **TypeScript + Vite + Svelte, pure analysis engine, three.js viewer — chosen.**
   Engine is UI-free and unit-testable; data tables are JSON so contributors can add
   values without touching the engine. Fast enough for builds up to a few hundred
   thousand blocks.
2. Rust → WebAssembly engine: faster on huge builds, but far fewer Create players could
   contribute. Rejected.
3. Plain JavaScript, no build step: simplest hosting, but the engine would be hard to
   maintain. Rejected.

The user picked option 1.

## Design

### Architecture

```
src/
  engine/            pure TypeScript, no DOM
    nbt/             parse gzipped structure NBT -> Schematic {size, blocks[]}
    blocks/          lookup from block id + properties -> kinetic behaviour
    kinetics/        connectivity graph, RPM propagation, stress solve
    machines/        processing-rate formulas
    analyze.ts       Schematic -> AnalysisReport
  data/              JSON tables (stress impacts, capacities, block kinetics, machines)
  ui/                Svelte components (upload, report panels, 3D viewer)
tests/
  fixtures/          generated test schematics
  fixtures-src/      scripts that build those fixtures
```

`AnalysisReport` is plain JSON-serializable data so the UI, tests and any future v2 share it.

### Parsing

- Accept `.nbt` (gzipped or not). Reject with a clear message: litematica `.litematic`,
  WorldEdit `.schem` (v1 reads Create/vanilla structure files only — note as possible future).
- Resolve each block to `{pos, id, props, nbt?}`. Air and structure voids dropped.

### Kinetic model

Each Create kinetic block is described in `data/blocks.json`:
- which faces connect by shaft/axis, which by cog teeth (small/large cog), belts
  (via block-entity controller/link data), gearbox, encased chain drive / gearshift /
  clutch (state-dependent), adjustable chain gearshift, rotation speed controller
  (target speed from block-entity NBT), etc.
- speed ratio across each connection (e.g. large↔small cog = ×2 / ×0.5, direction flips).

Steps:
1. Build a graph of kinetic blocks with edges carrying a speed ratio.
2. Find connected components = networks.
3. Sources (creative motor, water wheel, large water wheel, windmill bearing + sails,
   steam engine, hand crank, valve handle, etc.) set speed. Propagate through ratios.
   Conflicts (two sources disagreeing, or a ratio loop that contradicts) are reported as
   "network would break/lock in game" rather than solved.
4. Stress: capacity = Σ source capacity × source RPM-scaling as Create does it;
   used = Σ |RPM| × impact over consumers. Overstressed if used > capacity.
   Values from `data/stress.json` extracted from Create 6.0.10 `AllBlocks.java` /
   `CStress`.
5. RPM limits: report blocks outside Create's max speed (256 RPM default) as invalid.

### Sources that depend on the world

The schematic may not capture what drives these, so each uses an **assumption** the
player can change in the UI, and every affected number shows an "assumed" badge:
- Water wheels: assume fully driven (flow from the water blocks present if any; otherwise
  default to full) — editable per wheel.
- Windmills: sail count read from the structure attached to the bearing.
- Steam engines: boiler heat level assumed from blaze burners present; editable.
- Creative motor: speed from block-entity NBT.
- Hand crank / valve handle: shown as manual, not continuous.

### Machine rates

`data/machines.json` holds, per processing machine (mechanical press, mixer, millstone,
crushing wheels, saw, deployer, drill, fan processing, etc.), the formula Create uses to
turn RPM into operation time, taken from the 6.0.10 block-entity code. Output per machine:
ticks per operation and operations/min at its RPM. Where duration depends on the recipe
(millstone, crushing, mixing), show the rate for the recipe's base duration with a note,
and if the block entity holds an input item, use that recipe when known.
The **slowest machine per network** is flagged. No cross-machine item flow.

### UI

- Landing: drop zone, short note "your file never leaves your computer".
- After load: left side 3D view (three.js, instanced coloured cubes; colour by block type
  or by network; overstressed networks red; bottleneck outlined). Right side tabs:
  **Overview** (networks list with stress bar used/capacity, status), **Machines**
  (table: machine, RPM, rate, bottleneck flag), **Materials** (block counts),
  **Warnings** (unknown blocks, assumptions, conflicts).
- Clicking a block in 3D or a row selects the other.
- Textures (user decision, 2026-12-06): Create blocks use textures from
  **Create: World of Color** (MIT, by gracedatgirl,
  github.com/soapinamicrowave/createworldofcolor) with its licence notice and credit shipped
  in the site and repo. Create's own models are All Rights Reserved, so shapes are our own
  simple geometry (full cubes, thin shafts, flat cog discs, etc.) with those textures
  applied. Vanilla blocks use textures from **Bray's World** (MIT, brays-packs,
  github.com/brays-packs/brays-world) where that pack has them (161 block textures; it is a
  partial Vanilla+ pack, so e.g. stone, planks, dirt are absent). Everything else uses flat
  colours (Mojang and PACP textures are not redistributable). A colour-only mode stays available (colour by
  network / status). Loading the player's own resource pack is a later feature.

### Testing

- Fixture schematics generated by scripts in `tests/fixtures-src/` (since no real
  community files are available yet): single motor + press; cog ratio chain; overstressed
  network; gearbox + belt; water-wheel network; conflicting sources; unknown addon block.
- Engine unit tests per step (parse, graph, RPM, stress, rates) with hand-checked
  expected numbers. Known limitation: fixtures are synthetic; validate against real
  in-game builds when community files are available.
- One browser smoke test (Playwright): load fixture, see network and bottleneck.

### Deployment

GitHub Actions builds and deploys to GitHub Pages on push to the main branch (left for
the user to enable).

## Calls made by the builder (Claude), not the user

- Tech stack details: Svelte, Vite, three.js, Vitest, Playwright, an NBT library
  (`nbtify` or a small own reader).
- Only `.nbt` structure files in v1.
- Assumption-with-override approach for world-dependent sources.
- 256 RPM max from Create's default config.

## Left to the builder

- Exact data table schema; extraction of values from Create source (script or manual,
  with source line references in the JSON).
- Visual styling.
