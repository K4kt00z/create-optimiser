# Create Optimiser

Create Optimiser reads a Minecraft Create schematic and tells you how its kinetic network behaves: how much stress it uses, how fast each machine turns, roughly how many operations per minute each machine can do, and which machine holds the line back.

Everything runs in your browser. Your file never leaves your computer: there is no upload and no server.

## How to use

1. In Minecraft, save your build with Create's Schematic and Quill. This gives you a `.nbt` file.
2. Open the app and drop the `.nbt` file onto the page (or click to pick it).
3. Read the report next to the 3D view: Overview, Machines, Materials, Warnings and Assumptions. Click a row, or a block in the 3D view, to highlight it and see its RPM, stress and network below the viewer.

## What the numbers mean

- **Stress units (SU)**: a network shows used / capacity. Capacity comes from the power sources, used is the sum of the stress of everything attached. Going over capacity is shown as "Overstressed": as in Create, the whole network stops, so its machines are listed as stopped.
- **RPM**: the rotation speed at a block after gearing (shown without direction).
- **Ops/min**: operations per minute a machine could do at its RPM. A leading "≈" means the figure is approximate.
- **Bottleneck (★)**: the machine in a chain that limits throughput.
- **assumed**: the schematic does not store the value (for example water wheel flow or steam engine efficiency), so a default was used. Change it in the Assumptions tab and the report is recomputed.

## Limitations (v1)

- It does not produce an optimised schematic.
- It does not model item flow or whole-line throughput.
- Contraptions, trains and fluids are not modelled.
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
