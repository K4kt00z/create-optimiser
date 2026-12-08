import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import texturesJson from '../../data/textures.json';
import { blockDef } from '../../engine/data';
import { axisOf, clockwise, rotationAxis, type Axis, type Direction } from '../../engine/kinetics/faces';
import { posKey, type BlockReport, type NetworkReport, type Vec3 } from '../../engine/types';

export type ViewMode = 'texture' | 'network' | 'status' | 'flow';

/**
 * What the 'flow' mode draws: the (0-based) item line of each block by posKey, the lines' limiting blocks, and one
 * arrow per moving belt range pointing where items travel.
 */
export interface FlowView { lineOf: Map<string, number>; limiting: Vec3[]; arrows: { pos: Vec3; dir: Direction }[] }

/** A block to draw: kinetic data from the report when it has any; `props` (block state) orients shafts, cogs and belts. */
export type ViewerBlock = BlockReport & { props?: Record<string, string> };

export interface ViewerScene {
  /**
   * Draws `blocks` in `mode`. `networks` (the report's) drives the status colours and bottleneck outlines.
   * Calling again with the same blocks (same ids at the same positions) only recolours; anything else rebuilds
   * the meshes and refits the camera. `flow` drives the 'flow' mode (absent: every block grey).
   */
  setBlocks(blocks: ViewerBlock[], mode: ViewMode, networks?: NetworkReport[], flow?: FlowView): void;
  setSelected(key?: string): void;
  /** Outlines the blocks at these posKeys (an Improve suggestion's blocks) in the highlight colour; [] clears. */
  setHighlight(keys: string[]): void;
  /** Called with the clicked block's posKey, or undefined when the click hit nothing. */
  onPick(cb: (key?: string) => void): void;
  dispose(): void;
}

type Shape = 'cube' | 'shaft' | 'cog' | 'large_cog' | 'belt';
interface TextureEntry { top?: string; side?: string; bottom?: string; color: string }
const TEXTURES = texturesJson as Record<string, TextureEntry>;

const PX = 1 / 16;
/** Blocks drawn as cubes that do not hide what is behind them. Only used for culling and translucency. */
const NON_OPAQUE = /glass|pane|water|lava|leaves|slab|stairs|fence|wall|door|bars|torch|rail|carpet|button|lever|sign|ladder|chain|lantern|pressure_plate|flower|sapling|vine|short_grass|tall_grass|scaffolding|ice$/;
const TRANSLUCENT = /glass|pane|water|ice$/;

const STATUS_COLOUR = { bad: '#d93a3a', idle: '#8a8f96', ok: '#3aa856' } as const;
const NON_KINETIC = '#9aa0a8';
const BOTTLENECK = '#f2c200';
const SELECTED = '#ff3fb4';
const HIGHLIGHT = '#00c8e6';
const ARROW = '#1d2433';

/** Deterministic, well-spread colour for a network id. */
export function networkColour(id: number): THREE.Color {
  return new THREE.Color().setHSL(((id * 0.61803398875) % 1 + 1) % 1, 0.7, 0.5, THREE.SRGBColorSpace);
}

/** Deterministic colour for block ids without a texture entry. */
function hashColour(id: string): THREE.Color {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const u = (h >>> 0) / 4294967296;
  return new THREE.Color().setHSL(u, 0.35, 0.55, THREE.SRGBColorSpace);
}

const DIRS = new Set(['north', 'south', 'east', 'west', 'up', 'down']);
const dir = (s: string | undefined): Direction | undefined => (s && DIRS.has(s) ? (s as Direction) : undefined);

/** Shape and the axis the shape's local Y maps to (rotation axis; for belts the thin axis). */
function shapeOf(b: ViewerBlock): { shape: Shape; axis: Axis } {
  const def = blockDef(b.id);
  if (!def) return { shape: 'cube', axis: 'y' };
  const props = b.props ?? {};
  if (def.kind === 'belt') {
    const f = dir(props.horizontal_facing);
    if (f && props.slope === 'vertical') return { shape: 'belt', axis: axisOf(f) };
    if (f && props.slope === 'sideways') return { shape: 'belt', axis: axisOf(clockwise(f)) };
    return { shape: 'belt', axis: 'y' };
  }
  const shape: Shape | undefined =
    def.kind === 'cog' ? 'cog'
    : def.kind === 'large_cog' ? 'large_cog'
    : b.id === 'create:shaft' || b.id === 'create:powered_shaft' ? 'shaft'
    : undefined;
  if (!shape) return { shape: 'cube', axis: 'y' };
  return { shape, axis: rotationAxis({ pos: b.pos, id: b.id, props }, def) ?? 'y' };
}

function makeGeometry(shape: Shape): THREE.BufferGeometry {
  switch (shape) {
    case 'cube': return new THREE.BoxGeometry(1, 1, 1);
    case 'shaft': return new THREE.BoxGeometry(4 * PX, 1, 4 * PX);
    case 'belt': return new THREE.BoxGeometry(1, 4 * PX, 1);
    case 'cog':
    case 'large_cog': {
      const r = shape === 'cog' ? 6 * PX : 1;
      const disc = new THREE.CylinderGeometry(r, r, 4 * PX, shape === 'cog' ? 16 : 24).toNonIndexed();
      const shaft = new THREE.BoxGeometry(4 * PX, 1, 4 * PX).toNonIndexed();
      const g = mergeGeometries([disc, shaft]);
      disc.dispose();
      shaft.dispose();
      return g;
    }
  }
}

/** Rotation taking local +Y to the given direction (arrows). */
const ARROW_ROT: Record<Direction, THREE.Matrix4> = {
  east: new THREE.Matrix4().makeRotationZ(-Math.PI / 2),
  west: new THREE.Matrix4().makeRotationZ(Math.PI / 2),
  south: new THREE.Matrix4().makeRotationX(Math.PI / 2),
  north: new THREE.Matrix4().makeRotationX(-Math.PI / 2),
  up: new THREE.Matrix4(),
  down: new THREE.Matrix4().makeRotationX(Math.PI),
};

/** Rotation taking local +Y to the given axis. */
const ROT: Record<Axis, THREE.Matrix4> = {
  x: new THREE.Matrix4().makeRotationZ(-Math.PI / 2),
  y: new THREE.Matrix4(),
  z: new THREE.Matrix4().makeRotationX(Math.PI / 2),
};

interface Group {
  id: string;
  shape: Shape;
  /** indices into the current blocks array, in instance order */
  idx: number[];
  axes: Axis[];
  mesh?: THREE.InstancedMesh;
  colours?: THREE.InstancedBufferAttribute;
  kinetic: boolean;
}

function parseKey(key: string): [number, number, number] | undefined {
  const p = key.split(',').map(Number);
  return p.length === 3 && p.every(Number.isFinite) ? [p[0], p[1], p[2]] : undefined;
}

export function createScene(canvas: HTMLCanvasElement): ViewerScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor('#eef1f5');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 1000);
  camera.position.set(8, 8, 8);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(0.5, 1, 0.3);
  scene.add(sun);

  const world = new THREE.Group();
  const outlines = new THREE.Group();
  scene.add(world, outlines);

  let disposed = false;
  let frame = 0;
  const render = () => {
    if (disposed) return;
    renderer.render(scene, camera);
  };
  const requestRender = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(() => { frame = 0; render(); });
  };
  controls.addEventListener('change', requestRender);

  // --- shared GPU resources ---------------------------------------------------------------------------------------
  const geometries = new Map<Shape, THREE.BufferGeometry>();
  const geometry = (s: Shape) => {
    let g = geometries.get(s);
    if (!g) geometries.set(s, (g = makeGeometry(s)));
    return g;
  };
  const textures = new Map<string, THREE.Texture>();
  const loader = new THREE.TextureLoader();
  const base = (import.meta.env.BASE_URL ?? '/').replace(/\/?$/, '/');
  /** Callbacks waiting for a texture; an entry stays (empty, never run) when the file failed to load. */
  const pending = new Map<string, ((t: THREE.Texture) => void)[]>();
  /** Calls `apply` with the texture once loaded; the material keeps its flat colour until then (or for good on error). */
  function withTexture(path: string, apply: (t: THREE.Texture) => void) {
    const have = textures.get(path);
    if (have) {
      const queue = pending.get(path);
      if (queue) queue.push(apply);
      else apply(have);
      return;
    }
    pending.set(path, [apply]);
    const t = loader.load(base + 'textures/' + path, (tex) => {
      if (disposed) return;
      for (const f of pending.get(path) ?? []) f(tex);
      pending.delete(path);
      requestRender();
    }, undefined, () => pending.set(path, []));
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.SRGBColorSpace;
    textures.set(path, t);
  }

  function texMaterial(colour: THREE.Color, path: string | undefined, translucent: boolean): THREE.MeshLambertMaterial {
    const m = new THREE.MeshLambertMaterial({ color: colour });
    if (translucent) {
      m.transparent = true;
      m.opacity = 0.55;
      m.depthWrite = false;
    }
    if (path) {
      withTexture(path, (t) => {
        m.map = t;
        m.color.set(0xffffff);
        if (translucent) { m.opacity = 1; m.alphaTest = 0.02; m.depthWrite = true; }
        m.needsUpdate = true;
      });
    }
    return m;
  }

  /** Texture-mode material(s) per `${id}|${shape}`: an array matching BoxGeometry's groups for boxes with distinct faces. */
  const texMaterials = new Map<string, THREE.Material | THREE.Material[]>();
  function textureMaterial(id: string, shape: Shape): THREE.Material | THREE.Material[] {
    const k = `${id}|${shape}`;
    let m = texMaterials.get(k);
    if (m) return m;
    const e = TEXTURES[id];
    const colour = e ? new THREE.Color(e.color) : hashColour(id);
    const translucent = TRANSLUCENT.test(id);
    if (e && (shape === 'cube' || shape === 'shaft') && (e.top || e.bottom)) {
      const side = texMaterial(colour, e.side, translucent);
      const top = texMaterial(colour, e.top ?? e.side, translucent);
      const bottom = e.bottom ? texMaterial(colour, e.bottom, translucent) : top;
      // BoxGeometry groups: +x, -x, +y, -y, +z, -z
      m = [side, side, top, bottom, side, side];
    } else {
      m = texMaterial(colour, e?.side ?? e?.top, translucent);
    }
    texMaterials.set(k, m);
    return m;
  }
  const colourMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const greyMat = new THREE.MeshLambertMaterial({ color: NON_KINETIC, transparent: true, opacity: 0.2, depthWrite: false });

  const outlineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.06, 1.06, 1.06));
  const bottleneckMat = new THREE.LineBasicMaterial({ color: BOTTLENECK, depthTest: false, transparent: true });
  const selectedMat = new THREE.LineBasicMaterial({ color: SELECTED, depthTest: false, transparent: true });
  const selectedBox = new THREE.LineSegments(outlineGeo, selectedMat);
  selectedBox.renderOrder = 11;
  selectedBox.visible = false;
  scene.add(selectedBox);
  const highlightMat = new THREE.LineBasicMaterial({ color: HIGHLIGHT, depthTest: false, transparent: true });
  // Flow-mode belt arrows: one instanced cone mesh, outside `world` so clicks pass through them.
  const arrowGeo = new THREE.ConeGeometry(0.16, 0.55, 12);
  const arrowMat = new THREE.MeshBasicMaterial({ color: ARROW });
  let arrowMesh: THREE.InstancedMesh | undefined;
  function setArrows(arrows: { pos: Vec3; dir: Direction }[]) {
    if (arrowMesh) { scene.remove(arrowMesh); arrowMesh.dispose(); arrowMesh = undefined; }
    if (!arrows.length) return;
    const mesh = new THREE.InstancedMesh(arrowGeo, arrowMat, arrows.length);
    const m = new THREE.Matrix4();
    arrows.forEach((a, i) => {
      // the cone points +Y; lie it flat along the travel direction, just above the belt (belt top at +0.625)
      m.copy(ARROW_ROT[a.dir]).setPosition(a.pos[0] + 0.5, a.pos[1] + 0.8, a.pos[2] + 0.5);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    arrowMesh = mesh;
    scene.add(mesh);
  }
  const highlights = new THREE.Group();
  scene.add(highlights);

  // --- layout -----------------------------------------------------------------------------------------------------
  let blocks: ViewerBlock[] = [];
  let groups: Group[] = [];
  const meshGroup = new Map<THREE.Object3D, Group>();

  function sameLayout(a: ViewerBlock[], b: ViewerBlock[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const p = a[i], q = b[i];
      if (p.id !== q.id || p.props !== q.props) return false;
      if (p.pos !== q.pos && (p.pos[0] !== q.pos[0] || p.pos[1] !== q.pos[1] || p.pos[2] !== q.pos[2])) return false;
    }
    return true;
  }

  function clearLayout() {
    for (const g of groups) {
      if (g.mesh) { world.remove(g.mesh); g.mesh.dispose(); }
    }
    groups = [];
    meshGroup.clear();
  }

  function build(next: ViewerBlock[]) {
    clearLayout();
    const n = next.length;
    if (n === 0) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const b of next) {
      const [x, y, z] = b.pos;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const dx = maxX - minX + 3, dy = maxY - minY + 3, dz = maxZ - minZ + 3; // 1-block margin each side
    const cell = (x: number, y: number, z: number) => ((x - minX + 1) * dy + (y - minY + 1)) * dz + (z - minZ + 1);
    const volume = dx * dy * dz;
    const dense = volume <= 64_000_000 ? new Uint8Array(volume) : undefined;
    const sparse = dense ? undefined : new Set<number>();

    // pass 1: shapes and opaque cells
    const shapes: Shape[] = new Array(n);
    const axes: Axis[] = new Array(n);
    const kinetic = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const b = next[i];
      const s = shapeOf(b);
      shapes[i] = s.shape;
      axes[i] = s.axis;
      const isKinetic = !!blockDef(b.id);
      kinetic[i] = isKinetic ? 1 : 0;
      if (!isKinetic && s.shape === 'cube' && !NON_OPAQUE.test(b.id)) {
        const c = cell(b.pos[0], b.pos[1], b.pos[2]);
        if (dense) dense[c] = 1;
        else sparse!.add(c);
      }
    }
    const opaque = dense ? (c: number) => dense[c] === 1 : (c: number) => sparse!.has(c);
    const step = [dy * dz, dz, 1];

    // pass 2: group visible blocks per (id, shape)
    const byKey = new Map<string, Group>();
    for (let i = 0; i < n; i++) {
      const b = next[i];
      if (!kinetic[i]) {
        const c = cell(b.pos[0], b.pos[1], b.pos[2]);
        if (opaque(c - step[0]) && opaque(c + step[0]) && opaque(c - step[1]) && opaque(c + step[1])
          && opaque(c - step[2]) && opaque(c + step[2])) continue;
      }
      const k = b.id + '|' + shapes[i];
      let g = byKey.get(k);
      if (!g) byKey.set(k, (g = { id: b.id, shape: shapes[i], idx: [], axes: [], kinetic: kinetic[i] === 1 }));
      g.idx.push(i);
      g.axes.push(axes[i]);
    }

    const m = new THREE.Matrix4();
    for (const g of byKey.values()) {
      const mesh = new THREE.InstancedMesh(geometry(g.shape), textureMaterial(g.id, g.shape), g.idx.length);
      const arr = mesh.instanceMatrix.array as Float32Array;
      for (let j = 0; j < g.idx.length; j++) {
        const p = next[g.idx[j]].pos;
        m.copy(ROT[g.axes[j]]).setPosition(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
        m.toArray(arr, j * 16);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox();
      g.mesh = mesh;
      world.add(mesh);
      meshGroup.set(mesh, g);
      groups.push(g);
    }
    fitCamera(minX, minY, minZ, maxX + 1, maxY + 1, maxZ + 1);
  }

  function fitCamera(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const centre = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const r = Math.max(1, 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0));
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * camera.aspect));
    const dist = (r / Math.sin(fit / 2)) * 1.05;
    const view = new THREE.Vector3(1, 0.8, 1.2).normalize();
    camera.position.copy(centre).addScaledVector(view, dist);
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    // The bounding sphere is conservative: pull in until the box's projected corners fill ~90% of the view.
    let extent = 0;
    const v = new THREE.Vector3();
    for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) {
      v.set(x, y, z).project(camera);
      extent = Math.max(extent, Math.abs(v.x), Math.abs(v.y));
    }
    if (extent > 0 && extent < 0.9) {
      const d = Math.max(r * 1.2, dist * (extent / 0.9));
      camera.position.copy(centre).addScaledVector(view, d);
    }
    const d = camera.position.distanceTo(centre);
    camera.near = Math.max(0.05, d / 2000);
    camera.far = d + r * 4 + 100;
    camera.updateProjectionMatrix();
    controls.target.copy(centre);
    controls.maxDistance = d * 6;
    controls.update();
  }

  // --- colouring --------------------------------------------------------------------------------------------------
  function outline(p: Vec3) {
    const box = new THREE.LineSegments(outlineGeo, bottleneckMat);
    box.position.set(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
    box.renderOrder = 10;
    outlines.add(box);
  }

  function applyMode(mode: ViewMode, networks: NetworkReport[] | undefined, flow: FlowView | undefined) {
    for (const g of outlines.children.slice()) outlines.remove(g);
    setArrows(mode === 'flow' ? flow?.arrows ?? [] : []);
    if (mode === 'texture') {
      for (const g of groups) {
        g.mesh!.material = textureMaterial(g.id, g.shape);
        g.mesh!.instanceColor = null;
      }
      return;
    }
    if (mode === 'flow') {
      applyFlow(flow);
      return;
    }
    const status = new Map<number, THREE.Color>();
    for (const net of networks ?? []) {
      const c = net.status === 'conflict' || net.overstressed ? STATUS_COLOUR.bad
        : net.status === 'no_source' ? STATUS_COLOUR.idle : STATUS_COLOUR.ok;
      status.set(net.id, new THREE.Color(c));
    }
    const netColours = new Map<number, THREE.Color>();
    const fallback = new THREE.Color(NON_KINETIC);
    const bad = new THREE.Color(STATUS_COLOUR.bad);
    for (const g of groups) {
      const mesh = g.mesh!;
      const anyNet = g.kinetic && g.idx.some((i) => blocks[i].network !== undefined);
      if (!anyNet) {
        mesh.material = greyMat;
        mesh.instanceColor = null;
        continue;
      }
      if (!g.colours) g.colours = new THREE.InstancedBufferAttribute(new Float32Array(g.idx.length * 3), 3);
      const arr = g.colours.array as Float32Array;
      for (let j = 0; j < g.idx.length; j++) {
        const b = blocks[g.idx[j]];
        let c = fallback;
        if (b.network !== undefined) {
          if (mode === 'network') {
            c = netColours.get(b.network) ?? networkColour(b.network);
            netColours.set(b.network, c);
          } else {
            c = b.overMax ? bad : (status.get(b.network) ?? fallback);
          }
        }
        c.toArray(arr, j * 3);
      }
      g.colours.needsUpdate = true;
      mesh.instanceColor = g.colours;
      mesh.material = colourMat;
    }
    if (mode === 'status') {
      for (const net of networks ?? []) if (net.bottleneck) outline(net.bottleneck);
    }
  }

  /** Each item line its colour (like networks), blocks in no line grey and translucent, limiting blocks outlined. */
  function applyFlow(flow: FlowView | undefined) {
    const lineOf = flow?.lineOf ?? new Map<string, number>();
    const colours = new Map<number, THREE.Color>();
    const fallback = new THREE.Color(NON_KINETIC);
    for (const g of groups) {
      const mesh = g.mesh!;
      const lines = g.idx.map((i) => lineOf.get(posKey(blocks[i].pos)));
      if (lines.every((l) => l === undefined)) {
        mesh.material = greyMat;
        mesh.instanceColor = null;
        continue;
      }
      if (!g.colours) g.colours = new THREE.InstancedBufferAttribute(new Float32Array(g.idx.length * 3), 3);
      const arr = g.colours.array as Float32Array;
      lines.forEach((l, j) => {
        let c = fallback;
        if (l !== undefined) {
          // by the line's displayed number (Line 1 = id 0), so Line N has Network N's hue
          c = colours.get(l) ?? networkColour(l + 1);
          colours.set(l, c);
        }
        c.toArray(arr, j * 3);
      });
      g.colours.needsUpdate = true;
      mesh.instanceColor = g.colours;
      mesh.material = colourMat;
    }
    for (const p of flow?.limiting ?? []) outline(p);
  }

  // --- picking ----------------------------------------------------------------------------------------------------
  let pickCb: ((key?: string) => void) | undefined;
  const raycaster = new THREE.Raycaster();
  const down = { x: 0, y: 0, id: -1 };
  const onDown = (e: PointerEvent) => { down.x = e.clientX; down.y = e.clientY; down.id = e.pointerId; };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== down.id || e.button !== 0) return;
    down.id = -1;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return; // a drag, not a click
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    // In network/status/flow modes grey blocks (non-kinetic; in flow mode: in no item line) are translucent: clicks
    // go through them.
    const hit = raycaster.intersectObjects(world.children, false)
      .find((h) => h.instanceId !== undefined && (h.object as THREE.Mesh).material !== greyMat);
    const g = hit && meshGroup.get(hit.object);
    pickCb?.(g ? posKey(blocks[g.idx[hit.instanceId!]].pos) : undefined);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);

  // --- sizing -----------------------------------------------------------------------------------------------------
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  return {
    setBlocks(next, mode, networks, flow) {
      if (disposed) return;
      if (next !== blocks && !sameLayout(blocks, next)) {
        blocks = next;
        build(next);
      } else {
        blocks = next;
      }
      applyMode(mode, networks, flow);
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      render();
    },
    setSelected(key) {
      const p = key ? parseKey(key) : undefined;
      selectedBox.visible = !!p;
      if (p) selectedBox.position.set(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
      requestRender();
    },
    setHighlight(keys) {
      for (const o of highlights.children.slice()) highlights.remove(o);
      for (const k of keys) {
        const p = parseKey(k);
        if (!p) continue;
        const box = new THREE.LineSegments(outlineGeo, highlightMat);
        box.position.set(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
        box.renderOrder = 10;
        highlights.add(box);
      }
      requestRender();
    },
    onPick(cb) {
      pickCb = cb;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      controls.dispose();
      clearLayout();
      for (const g of geometries.values()) g.dispose();
      for (const m of texMaterials.values()) for (const x of Array.isArray(m) ? m : [m]) x.dispose();
      for (const t of textures.values()) t.dispose();
      colourMat.dispose();
      greyMat.dispose();
      outlineGeo.dispose();
      bottleneckMat.dispose();
      selectedMat.dispose();
      highlightMat.dispose();
      setArrows([]);
      arrowGeo.dispose();
      arrowMat.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      pickCb = undefined;
    },
  };
}
