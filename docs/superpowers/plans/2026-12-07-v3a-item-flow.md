# Create Optimiser v3a Item Flow Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Item flow tab and 3D mode that show, for each item line in a schematic, the most items per minute it can handle and the group of blocks that limits it.

**Architecture:** A new engine area `src/engine/flow/` builds a directed item graph from the schematic plus v1's `AnalysisReport` (RPM per block), gives each node a capacity in items/min from Create 6.0.10 rules, splits it into lines (cutting at storage), and solves each line with fixed-share split capacities folded into node capacities followed by max-flow (Dinic) and a min cut for the limiting group. Analysis only; the file is never changed.

**Tech Stack:** existing: TypeScript strict, Svelte 5, three.js, Vitest, Playwright 1.63.0 (pre-installed Chromium, `--trace off`, never `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-07-v3a-item-flow-design.md`

**Reference source:** Create `mc1.21.1-6.0.10` at `/tmp/claude-0/s/431024054520/scratchpad/ref/create/src/main/java/com/simibubi/create/` (re-clone with `git clone --depth 1 --branch mc1.21.1-6.0.10 https://github.com/Creators-of-Create/Create.git` if missing). Every capacity formula cites its Java file in a `ref`.

## Global Constraints

- Capacity model: items/min, item identity ignored; full stacks of **64** assumed unless the file says otherwise (brass funnel amount, filter item); every line headline is "at most N items/min".
- No recipe table: processing nodes use v1 `machineRate(...).opsPerMin` × **1 item per operation** (assumed); item counts conserved through machines (assumed).
- Every capacity carries a source: `'file' | 'assumed' | 'default_config'`.
- Create 6.0.10 values: belt speed = `rpm / 480` blocks/tick, item spacing 1 block (`BeltBlockEntity.getBeltMovementSpeed`, `BeltInventory`); funnel `defaultExtractionTimer` = **8** ticks (`CLogistics`); brass tunnel `brassTunnelTimer` = **10** ticks; chute motion (blocks/tick) = `(clamp((push+pull)/64, −20, 20) + (motion ≤ 0 ? −4 : 0)) / 20` (`ChuteBlockEntity.getItemMotion`); arm move progress per tick = `min(256, |rpm|) / 1024` (`ArmBlockEntity`); arm interaction points in NBT `InteractionPoints` (each `{Type, Pos (relative to the arm), Mode: DEPOSIT|TAKE}`); arm and brass tunnel selection mode = `ScrollValue` index into their `SelectionMode` enums (arm: ROUND_ROBIN, FORCED_ROUND_ROBIN, PREFER_FIRST; tunnel: SPLIT, FORCED_SPLIT, ROUND_ROBIN, FORCED_ROUND_ROBIN, PREFER_NEAREST, RANDOMIZE, SYNCHRONIZE — verify order in source).
- Split behaviour: fixed share = andesite tunnel, brass tunnel SPLIT/FORCED_SPLIT/ROUND_ROBIN/FORCED_ROUND_ROBIN/SYNCHRONIZE, arm ROUND_ROBIN/FORCED_ROUND_ROBIN; overflow = brass tunnel PREFER_NEAREST/RANDOMIZE, arm PREFER_FIRST, any other multi-output node (e.g. funnels pulling off a belt's side). Missing mode → Create default (index 0), source `assumed`.
- Not followed (become "continues into / fed by … (not followed)"): packagers, stock network, frogports, redstone requesters, chain conveyors, weighted ejectors, deployers, trains, contraptions, drains/spouts, vanilla hoppers/droppers, drills, harvesters, and any unknown/addon block.
- Storage (chest, trapped chest, barrel, item vault) that both receives and is emptied splits the path into two lines; the later line's supply there is what the earlier line delivers into it.
- v1/v2 behaviour and tests unchanged; client-side only; performance: ≈2,000 logistics blocks within a 200k-block build analysed in < 2 s in Node.
- Commit messages end with the session's attribution lines.

## Review Focus

1. **A belt loop or arm cycle** (items can circle back) → that line is reported "contains a loop — not analysed", no hang. Test: Task 4.
2. **Unpowered or stopped belt/arm** (rpm 0) → capacity 0, line "at most 0 items/min — limited by belt at … (not moving)". Test: Task 1 + Task 4.
3. **Incomplete belt** (v1 `belt-incomplete` warning) or an arm point at an unsupported block / outside the structure → line marked partial, no crash. Test: Task 3.
4. **Storage chain** (line A fills a chest, line B empties it) → B's headline never exceeds A's delivery. Test: Task 4.
5. **Large build** → analysis < 2 s. Test: Task 5.

---

## File Structure

```
src/engine/flow/
  types.ts     FlowNode, FlowGraph, LineResult, FlowReport
  rates.ts     capacity functions (belt, funnel, tunnel, chute, arm, machine)
  graph.ts     buildFlowGraph(): nodes + directed edges from the schematic
  arms.ts      arm interaction-point edges
  chutes.ts    chute/fan edges and motion
  solve.ts     lines, loops, storage cuts, fixed-share folding, Dinic, min cut
  analyze.ts   analyzeFlow(): FlowReport
src/data/logistics.json   block id → flow kind, ref
src/ui/ItemFlow.svelte; modify ReportTabs.svelte, Selection.svelte, Viewer.svelte, viewer/scene.ts
tests/engine/flow/*.test.ts, tests/e2e/flow.spec.ts, fixtures in tests/fixtures-src/fixtures.ts
```

---

### Task 1: Flow types, block table and capacities

**Files:**
- Create: `src/engine/flow/types.ts`, `src/engine/flow/rates.ts`, `src/data/logistics.json`
- Test: `tests/engine/flow/rates.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type FlowKind = 'belt' | 'depot' | 'funnel' | 'tunnel' | 'chute' | 'arm' | 'machine' | 'basin' | 'storage' | 'outside' | 'not_followed';
  export type CapSource = 'file' | 'assumed' | 'default_config';
  export interface FlowNode { id: number; kind: FlowKind; blockId: string; blocks: Vec3[]; capacity: number /* items/min; Infinity = no limit */; source: CapSource; split: 'overflow' | 'fixed'; reason?: string /* e.g. 'not moving' */ }
  export interface FlowGraph {
    nodes: FlowNode[]; out: number[][]; in: number[][];
    entries: number[];        // unlimited supply (storage emptied by funnel/arm, open ends)
    feeds: { node: number; pos: Vec3; id: string }[];        // fed only by not-followed blocks
    continues: { node: number; pos: Vec3; id: string }[];    // flows into not-followed blocks
    warnings: Warning[];
  }
  ```
- Produces (`rates.ts`), all items/min, `stack` default 64:
  `beltCapacity(rpm)` = `|rpm|/480 × 1200 × stack` (64 RPM → 10240);
  `funnelCapacity(amount?: number, timer = 8)` = `1200/timer × (amount ?? stack)` (→ 9600);
  `brassTunnelCapacity(timer = 10)` = `1200/timer × stack` (→ 7680);
  `chuteCapacity(motionBlocksPerTick)` = `|motion| × 1200 × stack` (gravity only, motion 0.2 → 15360);
  `armCapacity(rpm)`: ticks per move = `ceil(1024 / min(256, |rpm|))`, cycle = 2 moves (+ the search ticks Create adds — read `ArmBlockEntity.tick` and pin the constant), capacity = `1200 / cycle × stack` (64 RPM: moves of 16 ticks; with no extra ticks this is 2400 — the test computes the expected value from the pinned constant);
  `machineCapacity(machine, rpm)` = `machineRate(machine, rpm)?.opsPerMin ?? 0` (× 1 item/op).
  rpm 0 → 0 for belt/arm/machine.
- `logistics.json`: `{ id, kind: FlowKind, ref }` for every covered id (belt, depot, andesite/brass funnel, andesite/brass tunnel, chute, smart_chute, mechanical_arm, basin, chest, trapped_chest, barrel, item_vault) and `kind: 'not_followed'` for every id in Global Constraints' not-followed list that has a block id.

- [ ] **Step 1: Failing tests** — each formula at the values above; rpm 0 gives 0; every `logistics.json` entry has a `ref` naming an existing Java file under the reference path; andesite funnel amount: read `FunnelBlockEntity.getAmountToExtract` and assert the rule you find (andesite: full stack vs one item) — document in a test comment.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test && npm run check`.
- [ ] **Step 5:** Commit `feat(flow): item capacity rules from Create 6.0.10`.

---

### Task 2: Flow graph — belts, depots, funnels, tunnels, machines, storage

**Files:**
- Create: `src/engine/flow/graph.ts`
- Test: `tests/engine/flow/graph.test.ts`

**Interfaces:**
- Consumes: Task 1; v1 `analyze()` report (`blocks[].rpm` by posKey), `buildGraph` belt groups (`graph.ts` belt grouping via Controller; reuse `beltWorldOffset`/`readBlockPos`).
- Produces: `buildFlowGraph(s: Schematic, report: AnalysisReport): FlowGraph` (Task 3 extends it via `addArmEdges` / `addChuteEdges`, called from here).

Rules:
- One `belt` node per complete belt group (all segments in `blocks`); direction from the controller's rpm sign and belt facing (`getDirectionAwareBeltMovementSpeed`); capacity `beltCapacity(rpm)`; `reason: 'not moving'` when rpm 0. Incomplete groups → `not_followed` node + warning reused from v1.
- Funnel: input side/output side from its `facing` and `extracting`/block state; a funnel facing into storage/depot/belt moves items between them (edge direction from state); brass `FilterAmount` (check the real NBT key) → `funnelCapacity(amount)` source `file`.
- Tunnels sit on belts: node in the belt path; brass tunnel split mode from `ScrollValue`; outputs = belt continuation + side belts/funnels.
- Press over belt or depot, saw beside belt, crushing wheel pair (input from above), millstone (input from top), basin with mixer or press above → `machine`/`basin` nodes with `machineCapacity`.
- Storage: `storage` node, capacity Infinity; an entry if it has an outgoing funnel/arm edge and no incoming edge; an exit if incoming only.
- A belt end or funnel facing outside the structure → `outside` node (entry if pointing in, exit if out).

- [ ] **Step 1: Failing tests** (in-memory schematics, belts with absolute Controller and a non-zero world origin as in v1 fixtures): straight belt from chest-funnel → press → funnel → vault gives nodes [storage, funnel, belt, machine, funnel, storage] with the right edge directions; reversing the motor reverses the belt edges; brass funnel with FilterAmount 16 → capacity `1200/8×16`, source `file`; andesite tunnel splitting onto two belts → tunnel `split: 'fixed'`; incomplete belt → `not_followed` + warning.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test && npm run check`.
- [ ] **Step 5:** Commit `feat(flow): item graph for belts, funnels, tunnels, machines, storage`.

---

### Task 3: Flow graph — chutes, fans, arms, not-followed blocks

**Files:**
- Create: `src/engine/flow/chutes.ts`, `src/engine/flow/arms.ts`
- Modify: `src/engine/flow/graph.ts`
- Test: `tests/engine/flow/chutes.test.ts`, `tests/engine/flow/arms.test.ts`, `tests/engine/flow/notfollowed.test.ts`

**Interfaces:**
- Produces: `addChuteEdges(ctx)`, `addArmEdges(ctx)` (ctx = the graph builder's internal state; keep it a small exported type in graph.ts).

Rules:
- Chute stacks: vertical runs; motion from gravity and encased fans pushing/pulling at either end (fan airflow from its rpm — read `EncasedFanBlockEntity`/`AirCurrent` for push/pull magnitude and pin it); smart chute filter → source `file`.
- Arm: one `arm` node; edges from each TAKE point's block node to the arm, arm to each DEPOSIT point's block node; points resolved by `arm.pos + Pos`; split = arm mode (`ScrollValue`); capacity `armCapacity(rpm)`.
- Not-followed: any edge target/source that is a `not_followed` kind or an unknown/addon block → `continues` / `feeds` entries; points outside the structure → `outside`.

- [ ] **Step 1: Failing tests:** chute of 3 under a belt end, no fan → capacity `chuteCapacity(0.2)`; fan pushing up reverses direction and changes capacity per the pinned formula; arm taking from depot A and depositing to belt B at 64 RPM → edges depot→arm→belt, capacity per Task 1; arm with ROUND_ROBIN to two depots → `split: 'fixed'`; arm point at a weighted ejector → `continues` entry; arm point outside the structure → `outside`; belt fed only by a mechanical drill → `feeds` entry.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test && npm run check`.
- [ ] **Step 5:** Commit `feat(flow): chutes, fans, mechanical arms and not-followed blocks`.

---

### Task 4: Solver — lines, loops, storage chains, limits

**Files:**
- Create: `src/engine/flow/solve.ts`
- Test: `tests/engine/flow/solve.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Limit { nodes: number[]; combined: number }   // items/min
  export interface LineResult {
    id: number; nodes: number[];
    atMost: number | null;          // null when not analysed (loop)
    limitedBy?: Limit; otherLimits: Limit[];   // up to 3
    partial: { kind: 'continues' | 'fed_by' | 'loop'; pos: Vec3; id: string }[];
    fedFrom?: { storage: Vec3; line: number; atMost: number };
    ifFedFully: boolean;            // true when the line's only supply is not-followed feeds
    assumed: boolean;               // any node capacity with source 'assumed' on the path
  }
  export function solveFlow(g: FlowGraph): LineResult[];
  ```

Algorithm (decided):
1. Lines = weakly connected components after removing storage nodes that have both in- and out-edges (each such storage becomes an exit of the upstream line and an entry of the downstream line).
2. Cycle check per line (DFS); a cycle → `atMost: null`, partial `loop`.
3. Reverse topological pass: `D(n) = min(cap(n), split==='fixed' ? k·min D(outs) : Σ D(outs))`, exits/`outside`/`continues` = Infinity. For fixed-share nodes set effective capacity = `D(n)`.
4. Dinic max-flow on node-split graph (in→out edge = effective capacity), super-source → entries (Infinity; storage-fed entries capped by the upstream line's flow into that storage; `feeds` entries Infinity and `ifFedFully = true`), exits → super-sink.
5. Limiting group = nodes whose in→out edge crosses the min cut (source side reachable in the residual graph); `combined` = sum of their effective capacities.
6. Other limits: up to 3 times, set the current cut nodes' capacity to Infinity and re-solve; record each new cut while its value is finite.
7. Lines processed in dependency order so storage-fed caps are known.

- [ ] **Step 1: Failing tests** with hand-built `FlowGraph`s (no schematic needed): chain 100 → 40 → 200 → limit [40-node], atMost 40; two parallel 30-presses after an overflow splitter fed by a 200 belt → limit group both presses, combined 60; same with a fixed splitter where one branch is 10 → atMost 20 (2×10); merge of two entries into one 50 node → 50; loop → atMost null + partial loop; storage chain where line A delivers 25 into a chest and line B could do 100 → B.atMost 25, B.fedFrom set; rpm-0 belt (capacity 0, reason 'not moving') → atMost 0, limitedBy that belt; otherLimits for 100 → 40 → 60 → [60-node].
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test && npm run check`.
- [ ] **Step 5:** Commit `feat(flow): line solver with max-flow and limiting groups`.

---

### Task 5: analyzeFlow, fixtures, performance

**Files:**
- Create: `src/engine/flow/analyze.ts`
- Modify: `tests/fixtures-src/fixtures.ts` (+ generated .nbt). The v1 `AnalysisReport` stays unchanged; `FlowReport` is a separate object.
- Test: `tests/engine/flow/analyze.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FlowReport {
    lines: (LineResult & { path: { kind: FlowKind; id: string; pos: Vec3 }[] /* display order */; limitedByBlocks?: { id: string; pos: Vec3; capacity: number; source: CapSource }[] })[];
    blockRates: { pos: Vec3; line: number; itemsPerMin: number }[];   // flow through each block in the max-flow solution
    warnings: Warning[];
  }
  export function analyzeFlow(s: Schematic, report: AnalysisReport): FlowReport;
  ```
- Fixtures (`expected.flow`): `flow_press_line` (chest → funnel → belt → press → funnel → vault, 64 RPM → atMost ≈ 38.71, limited by the press, assumed), `flow_funnel_vault`, `flow_chute_fan`, `flow_arm_depot` (arm-limited at low RPM), `flow_tunnel_split` (brass tunnel SPLIT into two presses → group of 2), `flow_unsupported_end` (line continues into a weighted ejector), `flow_leaves_structure`.

- [ ] **Step 1: Failing tests:** each fixture's headline, limiting block ids/positions and partial markers; `large build is fast`: 200,000 stone + 2,000 logistics blocks in 20 press lines → `analyzeFlow` < 2000 ms (per-test timeout 20000 ms).
- [ ] **Step 2:** `npm run fixtures` then tests → FAIL.
- [ ] **Step 3:** Implement (compose Tasks 2–4; path order = topological order along the max-flow).
- [ ] **Step 4:** `npm test && npm run check` → PASS.
- [ ] **Step 5:** Commit `feat(flow): analyzeFlow report with fixtures`.

---

### Task 6: Item flow tab and 3D mode

**Files:**
- Create: `src/ui/ItemFlow.svelte`
- Modify: `src/ui/state.svelte.ts` (`app.flow?: FlowReport`, computed with the report), `src/ui/ReportTabs.svelte` (tab "Item flow" after Machines), `src/ui/Selection.svelte` (item rate line), `src/ui/Viewer.svelte` + `src/ui/viewer/scene.ts` (mode `'flow'`, label "By item flow")
- Test: `tests/e2e/flow.spec.ts`

Copy (exact): line header `Line N`; headline `At most ≈X items/min — limited by <short id> at x, y, z` (group: `limited by N <plural> at …, together at most ≈X/min`); `assumed` marker as v1 when `assumed`; `Other limits: <short id> X/min · …`; partial lines: `(partial) … continues into <short id> at x, y, z (not followed)` / `fed by <short id> at x, y, z (not followed) — at most X/min if fed fully`; loops: `Contains a loop — not analysed`; storage-fed: `fed from <short id> at x, y, z, which receives at most X/min from Line M`; empty: `No item lines found in this build.`
3D mode: each line a colour (golden-ratio hues like network mode), non-flow blocks grey 20%, limiting blocks outlined in the bottleneck yellow. Selection panel: `Items: at most X/min (Line N)` when the block is in `blockRates`.

- [ ] **Step 1: e2e tests (fail first):** `flow_press_line.nbt` → Item flow tab shows `Line 1` and `limited by mechanical press at`; `flow_tunnel_split.nbt` → `limited by 2 mechanical presses`; `flow_unsupported_end.nbt` → `(not followed)`; `no_kinetics.nbt` → empty copy; selecting the press in Machines then checking the selection panel shows `Items: at most`; no page errors.
- [ ] **Step 2–4:** FAIL → implement → `npm run test:e2e && npm test && npm run check && npm run build` green; scratch Playwright screenshots of the tab and the 3D mode (deviceScaleFactor 1) checked by eye.
- [ ] **Step 5:** Commit `feat(ui): Item flow tab and 3D mode`.

---

### Task 7: Docs

**Files:** Modify `README.md`

- [ ] **Step 1:** Add an "Item flow" section: what it shows, "at most" meaning (full stacks, standard recipe times, 1 item per operation, all assumed), splits follow Create's modes, chests in the middle split lines, what isn't followed (the Global Constraints list in plain words). Update Limitations.
- [ ] **Step 2:** `npm test && npm run build` → green.
- [ ] **Step 3:** Commit `docs: describe item flow analysis`.
