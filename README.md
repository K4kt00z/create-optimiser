# Create Optimiser

Create Optimiser reads a Minecraft Create schematic and tells you how its kinetic network behaves: how much stress it uses, how fast each machine turns, roughly how many operations per minute each machine can do, and which machine holds the line back.

Everything runs in your browser. Your file never leaves your computer: there is no upload and no server.

## How to use

1. In Minecraft, save your build with Create's Schematic and Quill. This gives you a `.nbt` file.
2. Open the app and drop the `.nbt` file onto the page (or click to pick it).
3. Read the report next to the 3D view: Overview, Machines, Item flow, Materials, Warnings and Assumptions. The Improve tab is described below. Click a row, or a block in the 3D view, to highlight it and see its RPM, stress and network below the viewer.

## What the numbers mean

- **Stress units (SU)**: a network shows used / capacity. Capacity comes from the power sources, used is the sum of the stress of everything attached. Going over capacity is shown as "Overstressed": as in Create, the whole network stops, so its machines are listed as stopped.
- **RPM**: the rotation speed at a block after gearing (shown without direction).
- **Ops/min**: operations per minute a machine could do at its RPM. A leading "≈" means the figure is approximate.
- **Bottleneck (★)**: the machine in a chain that limits throughput.
- **assumed**: the schematic does not store the value (for example water wheel flow or steam engine efficiency), so a default was used. Change it in the Assumptions tab and the report is recomputed.

## Item flow

The Item flow tab follows your item lines (belts, funnels, tunnels, chutes, mechanical arms, basins, presses and other machines, chests, barrels and item vaults) and shows how many items per minute each line can move. A line is a path from a source (a chest, trapped chest, barrel or item vault, or an open belt end) to wherever it ends. Each line has a headline such as "At most 150 items/min" and names the block that limits it. In the 3D view, "By item flow" colours blocks by line, outlines the limiting blocks and puts an arrow on each belt pointing the way items travel. Click a line's name in the Item flow tab to outline its blocks in the 3D view, and click it again to clear the outline.

These are "at most" numbers, not what your build will actually do. They assume full stacks of 64 (unless the file says otherwise, for example a brass funnel's stack size), standard recipe times and 1 item per operation. Those assumptions are marked assumed. Values the file does store, such as a brass funnel's amount, are used as they are and are not marked assumed. Belt speed follows the network's RPM, so a slow or stopped belt gives a lower number or 0.

Some figures worth knowing, all from Create 6.0.10:

- An andesite funnel moves 1 item at a time, which is 150 items/min at the default timer.
- A mechanical arm's best case is roughly 1,370 items/min at 64 RPM. Arms pause to search between moves, so a real arm is often slower.

When a line splits, the tool follows Create's own modes. Brass tunnels set to forced split or forced round-robin, and mechanical arms set to forced round-robin, give each output an even share and wait for a full output, so an even split is limited by its slowest share and the slow machine behind it is the one named. All other brass tunnel modes (split, round-robin, prefer nearest, randomize, synchronize) and arm modes (round-robin, prefer first) skip a full output, so items overflow to whichever side has room. An andesite tunnel takes 1 item from each passing stack for each side flap and lets the rest continue, so with full stacks each side gets 1 of every 64 items (marked assumed). If a side can't take its item the stack waits, so a blocked side stops the tunnel.

A chest, trapped chest, barrel or item vault in the middle of a path splits it into two lines. The later line can't go faster than the earlier one fills the chest. Only those four are followed as storage. Other containers (creative crates, furnaces, smokers, blast furnaces, shulker boxes, toolboxes, crates, decorated pots, chiseled bookshelves, mechanical crafters, crafters, composters and brewing stands) are not, so a line fed from one shows "fed by … (not followed)", and a line that ends in one shows "continues into … (not followed)". Blocks the tool doesn't follow are counted as feeding without limit, so a number that relies on them is marked "if fed fully". When such a line also has sources the tool does follow, its headline gives the number from those sources alone, for example "At most 150 items/min from followed sources", and the fed-by note gives the "if fed fully" number.

Not followed: packagers and the stock network, frogports and postboxes, chain conveyors, weighted ejectors, deployers, spouts and drains, drills and harvesters, vanilla hoppers and droppers, trains, moving contraptions and addon blocks. Where a line reaches one of these it shows "continues into … (not followed)" or "fed by … (not followed)". A belt loop or arm cycle is reported as not analysed. This includes a mechanical arm that both puts items onto a depot under a press and takes the pressed items off it again: that depot is shown as a loop.

## Improve

The Improve tab suggests changes that keep your build exactly where it is: it only changes blocks in place. Tick the ones you want and download the result. The suggestions are:

- **Raise a rotation speed controller's speed**, as far as the network's stress budget allows.
- **Raise a creative motor's speed.** This is creative-only, since a survival build can't just turn a motor up.
- **Lower a speed controller** so an overstressed network runs again.
- **Swap brass-encased shafts and cogwheels for andesite-encased ones.**
- **Replace a gearbox that only passes rotation straight through** with an andesite-encased shaft. This is only offered when the gearbox is turning and nothing affected cares about rotation direction.
- **Remove unused shafts, cogwheels, gearboxes, clutches and chain drives** that lead nowhere. Speedometers and stressometers are always kept. The parts may be decorative, so check before ticking.
- **Trim empty layers** around the build. The placement point moves when you do this.

Every suggestion is re-checked with the analyzer, and so is every combination you tick, so the summary shows the result of your whole selection. Changes that turn out unsafe are listed as rejected. When a network's capacity is assumed rather than stored in the file, speed raises stop at 90% of that capacity to leave a margin. A suggestion may show an "Also faster" warning: belts, fans and other speed-sensitive blocks attached to the network will run faster too, and so may blocks from other mods and whatever a shaft leaving the structure drives. The analyzer can't model all of them.

The download is your original file with only the ticked changes applied. Values you edited in the Assumptions tab are used for the suggestions, but they are not stored in the file, so enter them again after re-loading it.

## Limitations

- It only makes in-place changes. It does not move or add blocks, so there is no compacting and no extra machines at the bottleneck.
- Speed changes need a rotation speed controller or a creative motor.
- Item flow gives "at most" capacities from the assumptions above, not simulated throughput. It does not follow recipes, item types, or the blocks listed under Item flow as not followed.
- Contraptions, trains and fluids are not modelled, and item flow stops at them.
- Item flow is worked out in the page itself. On very large builds with many forced splits (brass tunnels set to forced split or forced round-robin, arms set to forced round-robin) it can take a second or more, and the page doesn't respond meanwhile.
- Blocks from addons are listed as unknown.
- Only Create 6.x on Minecraft 1.21.1 `.nbt` files are supported.
- All values are Create 6.0.10 defaults. Servers with changed configs will differ.
- Belt and chain conveyor links between conveyors are not modelled.
- Sloped belts are drawn flat.
- Windmill rotation direction is not modelled. Two windmills, or a windmill and another source, on one network may show a false direction conflict.
- Steam engine efficiency is not read from the blaze burners. It defaults to 1 (full power), is marked assumed, and can be changed in the Assumptions tab.

## Development

```
npm install
npm run dev        # start the dev server
npm run build      # production build into dist/
npm test           # unit tests (vitest)
npm run test:e2e   # end-to-end tests (Playwright, Chromium)
npm run check      # svelte-check + tsc
npm run fixtures   # regenerate test fixtures
npm run textures   # fetch block textures
```

The e2e tests build the app and serve it with `vite preview`. The browser is expected to be pre-installed; the deploy workflow does not run them, it only runs `npm test` and the build.

## Deploying to GitHub Pages

The workflow in `.github/workflows/pages.yml` builds and deploys on every push to `main`. To enable it, open the repository's Settings, then Pages, and set Source to "GitHub Actions". The site is served under `/create-optimiser/`; set `VITE_BASE` to change that.

## Contributing data

Game data lives in `src/data/*.json`. Each entry has a `ref` pointing at the Create source file the value comes from. Please keep that when adding or fixing entries.

## Credits

- Textures: Create: World of Color by gracedatgirl (MIT) and Bray's World by brays-packs (MIT). Licences are in `public/textures/woc/LICENSE.woc.txt` and `public/textures/bw/LICENSE.bw.txt`.
- Create is made by the Create team. This project is not affiliated with them.

## License

AGPL-3.0, see [LICENSE](LICENSE).
