import * as THREE from 'three';
import { vaults, vaultOrder, rgb, type VaultId } from '../../design/DesignSystem';
import type { Note } from '../../data/notes';
import type { Input } from '../core/Input';
import { OrbitRig } from '../core/OrbitRig';
import { LAYER_BLOOM, LAYER_OCCLUDER, type EngineStat, type FrameContext, type NeuralSettings, type QualityTier, type SceneEngine } from '../core/types';
import { clamp, damp, easeInOutCubic, easeOutCubic } from '../math/ease';
import { Rng } from '../math/rng';
import { Spring } from '../math/spring';
import { SignalPropagationEngine, MAX_PULSES } from '../signal/SignalPropagationEngine';
import { VisualStateController } from '../state/VisualStateController';
import { addLatentEdges, adjustDensity, buildGraph, rebuildAdjacency, type GraphData } from './graph';
import { communities, forceLayout, type Clustering } from './layout';
import * as SH from './shaders';
import { buildTissue, SAMPLES, type Tissue } from './tissue';

export type NeuralMode = 'idle' | 'recall' | 'thinking' | 'learning' | 'focus';
export const NEURAL_MODES: NeuralMode[] = ['idle', 'recall', 'thinking', 'learning', 'focus'];

interface NeuralParams extends Record<string, number> {
  rate: number; // disparos espontâneos por segundo
  branch: number;
  hops: number;
  speed: number;
  amp: number;
  sway: number;
  autoRot: number;
  bloom: number;
  glow: number;
}

const NEURAL_TABLE: Record<NeuralMode, NeuralParams> = {
  idle: { rate: 0.9, branch: 0.55, hops: 2, speed: 1, amp: 0.7, sway: 1, autoRot: 1, bloom: 1, glow: 1 },
  recall: { rate: 0.2, branch: 0.95, hops: 3, speed: 1.3, amp: 1, sway: 0.8, autoRot: 0.45, bloom: 1.2, glow: 1.1 },
  thinking: { rate: 3.4, branch: 0.72, hops: 5, speed: 1.7, amp: 0.95, sway: 1.4, autoRot: 1.6, bloom: 1.25, glow: 1.12 },
  learning: { rate: 0.5, branch: 0.5, hops: 2, speed: 1, amp: 0.8, sway: 1, autoRot: 0.8, bloom: 1.15, glow: 1.1 },
  focus: { rate: 0.6, branch: 0.8, hops: 2, speed: 1.2, amp: 0.8, sway: 0.5, autoRot: 0, bloom: 0.95, glow: 0.85 },
};

export interface ClusterInfo {
  index: number;
  label: string;
  vault: VaultId;
  size: number;
}

export type NoteSource = (count: number) => Note[];

export interface LabelPoint {
  x: number;
  y: number;
  visible: boolean;
  depth: number;
}

const GROWN = 1.12;

/** NM: valor do painel com padrão (configurações antigas ou modo sintético podem não trazer o campo). */
const num = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

interface GrowAnim {
  edge: number;
  dir: 1 | -1;
  t: number;
}

export class NeuralMemoryEngine implements SceneEngine {
  readonly id = 'memory';
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  readonly states: VisualStateController<NeuralMode, NeuralParams>;
  readonly rig = new OrbitRig();

  // callbacks para a interface
  onSelect?: (i: number | null) => void;
  onHover?: (i: number | null) => void;
  onFeed?: (text: string) => void;
  /** NM: o agrupamento corrente mudou (navegação, seleção, visão geral ou reconstrução). */
  onCluster?: (c: ClusterInfo | null) => void;
  onStats?: (s: { neurons: number; edges: number; learned: number }) => void;
  onBuilding?: (b: boolean) => void;
  onMode?: (m: NeuralMode) => void;

  graph!: GraphData;
  pos!: Float32Array;
  clusters!: Clustering;
  selected: number | null = null;
  hovered: number | null = null;

  private group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];
  private tissue!: Tissue;
  private prop!: SignalPropagationEngine;
  private radii!: Float32Array;
  private colors!: Float32Array;
  private neuronTex!: THREE.DataTexture;
  private edgeTex!: THREE.DataTexture;
  private neuronData!: Float32Array;
  private edgeData!: Float32Array;
  private baseEdges = 0;
  private uniforms: Record<string, THREE.IUniform>;
  private pulseGeo!: THREE.InstancedBufferGeometry;
  private pulsePos!: THREE.InstancedBufferAttribute;
  private pulsePar!: THREE.InstancedBufferAttribute;
  private nebulaInt!: THREE.InstancedBufferAttribute;
  private clusterAct: Float32Array = new Float32Array(0);
  private assemble = new Spring(0, 38, 7.5);
  private layoutRadius = 6;

  // estados suavizados (atual) e metas
  private dim!: Float32Array;
  private dimGoal!: Float32Array;
  private hl!: Float32Array;
  private hlGoal!: Float32Array;
  private hov!: Float32Array;
  private edgeDim!: Float32Array;
  private edgeDimGoal!: Float32Array;
  private edgeHl!: Float32Array;
  private edgeHlGoal!: Float32Array;
  private growth!: Float32Array;
  private grow: GrowAnim[] = [];
  private learned: number[] = [];
  private learnTimer = 1.2;
  private learnedCount = 0;
  private spawnAcc = 0;
  private recallTimer = 0;
  private cumulative!: Float32Array;
  private buildDelay = 0;
  private builtKey = '';
  private wantedKey = '';
  private wantedSettings: NeuralSettings | null = null;
  private born!: Float32Array;
  private births: { i: number; t: number }[] = [];
  private veiled = new Uint8Array(0);
  private accessFn: (i: number) => boolean = () => true;
  private focusSet: Set<number> | null = null;
  private learnStart = 0;
  private bloomSetting = 1;
  private clusterNames: ClusterInfo[] = [];
  private clusterCursor = -1;
  private dustMat: THREE.ShaderMaterial | null = null;
  private exactNotes = false;
  private motionReduced = false;
  setReducedMotion(value: boolean) { this.motionReduced = value; }
  private dataVersion = 0;
  /** NM: fator global de densidade do v0.1 (brilho 4/grau, espessura 5/grau), usado com densityComp < 1 */
  private legacyGlow = 1;
  private legacyThick = 1;
  private filamentMat: THREE.ShaderMaterial | null = null;
  private pulseDir!: THREE.InstancedBufferAttribute;

  related = true;
  /** NM: no modo real, impulsos ambientes leves percorrem as conexões existentes */
  ambient = true;
  /** NM: esmaecimento de repouso das conexões inferidas (0 = igual às confirmadas) */
  inferredDim = 0.5;
  private vaultFilter: VaultId | null = null;
  private resultSet = new Set<number>();
  private tier!: QualityTier;
  private wantedSince = 0;
  private clock = 0;
  private viewW = 1;
  private viewH = 1;
  private rng = new Rng(404);
  private swayAmp = 1;
  /** NM: "Tamanho" do neurônio (ao vivo), para o picking acompanhar o desenho */
  private neuronScale = 1;
  private tmpV = new THREE.Vector3();
  private tmpRay = new THREE.Ray();
  private projV = new THREE.Vector3();

  constructor(bloomPass: { value: number }, private source: NoteSource) {
    this.states = new VisualStateController<NeuralMode, NeuralParams>(NEURAL_TABLE, 'idle');
    this.states.defaultTau = 0.7;
    this.states.onChange = (next) => this.onModeEntered(next);
    this.uniforms = {
      uTime: { value: 0 },
      uAssemble: { value: 0 },
      uSway: { value: 1 },
      uBloomPass: bloomPass,
      uFogNear: { value: 14 },
      uFogK: { value: 0.035 },
      uNeuronTex: { value: null },
      uEdgeTex: { value: null },
      uThickness: { value: 1 },
      uConnGlow: { value: 1 },
      uPulseGlow: { value: 1 },
      uNucleus: { value: 1 },
      // NM: ajustes do painel (ver src/visual.ts)
      uDensComp: { value: 0 },
      uLegacy: { value: new THREE.Vector2(1, 1) },
      uCrowdK: { value: new THREE.Vector2(0.13, 0.45) },
      uDof: { value: 0 },
      uFocusD: { value: 17 },
      uDofRange: { value: 8 },
      uDash: { value: 0 },
      uPulseSize: { value: 1 },
      uPulseSprite: { value: 1 },
      uComet: { value: 0 },
      uTailLen: { value: 1 },
      uNeuronSize: { value: 1 },
      uMorph: { value: 0 },
      uRough: { value: 1 },
    };
    this.scene.add(this.group);
    this.camera.position.set(0, 2, 17);
    this.rig.goalDist = 17;
    this.rig.dist = 17;
    this.rig.minDist = 3.5;
    this.rig.maxDist = 40;
  }

  // ───────────────────────── construção da rede ─────────────────────────

  get bloomBoost(): number {
    return this.states.params.bloom * this.bloomSetting;
  }

  stats(): EngineStat[] {
    if (!this.graph) return [];
    let born = 0;
    for (let i = 0; i < this.graph.notes.length; i++) if (this.born[i] > 0.5) born++;
    return [
      { label: 'neurônios', value: born },
      { label: 'conexões', value: this.activeEdgeCount() },
      { label: 'sinais', value: this.prop.alive },
      { label: 'grupos', value: this.clusterNames.length },
    ];
  }
  get mode(): NeuralMode {
    return this.states.state;
  }
  get count(): number {
    return this.graph?.notes.length ?? 0;
  }
  get firedCount(): number {
    return this.prop?.firedCount ?? 0;
  }
  get activePulses(): number {
    return this.prop?.alive ?? 0;
  }

  /** NM: tudo o que é "layout" ou "tecido" no painel entra na chave: mudou, reconstrói. */
  private key(ns: NeuralSettings): string {
    const t = [ns.minGap, ns.separation, ns.spread, ns.sizeContrast, ns.curvature, ns.bundling, ns.twigs, ns.dendrites, ns.dendriteLength].join(',');
    return `${this.dataVersion}|${this.exactNotes ? 'real' : ns.neurons}|${ns.connections}|${ns.clustering}|${ns.repulsion}|${t}`;
  }

  /** Alterna entre modo sintético (pré-aloca 8% latentes) e modo Obsidian real (renderiza todas as notas reais). */
  setExactMode(exact: boolean) {
    if (this.exactNotes !== exact) {
      this.exactNotes = exact;
      this.dataVersion++;
    }
  }

  /** Recarrega imediatamente a rede com novos dados (ex.: sincronização ou watcher do Obsidian). */
  reloadNotes(
    ns: NeuralSettings,
    opts: { preserveCamera?: boolean; newlyBornIds?: string[]; pulseIds?: string[]; selectedId?: string | null } = {},
  ) {
    this.dataVersion++;
    const prevTarget = this.rig.goalTarget.clone();
    const prevDist = this.rig.goalDist;
    const prevSelectedId = opts.selectedId !== undefined ? opts.selectedId : this.selected !== null && this.graph ? this.graph.notes[this.selected]?.id ?? null : null;
    this.rebuild(ns, { newlyBornIds: opts.newlyBornIds });
    if (opts.preserveCamera && this.graph.notes.length > 0) {
      this.rig.goalTarget.copy(prevTarget);
      this.rig.goalDist = prevDist;
      this.assemble.value = 1;
      this.assemble.target = 1;
      this.assemble.velocity = 0;
    }
    if (prevSelectedId) {
      const idx = this.indexOf(prevSelectedId);
      if (idx !== null && !this.veiled[idx] && this.born[idx] > 0.5) {
        this.select(idx, { fly: false, silent: true });
      } else if (this.exactNotes) {
        this.states.setState('idle'); this.onMode?.('idle');
        this.rig.flyTo(this.homeTarget(), this.baseDistance());
      }
    }
    if (opts.pulseIds?.length) this.pulseIds(opts.pulseIds);
  }

  /** Dispara impulsos luminosos nos neurônios correspondentes aos IDs informados (consulta/modificação real). */
  pulseIds(ids: string[]) {
    if (!this.prop || !this.graph) return;
    let fired = 0;
    for (const id of ids) {
      const i = this.indexOf(id);
      if (i === null || !this.allowedNow(i)) continue;
      this.prop.recalled[i] = Math.max(this.prop.recalled[i], 0.85);
      this.prop.fire(i, { amp: 0.95, hops: 2, branch: 0.85, speedMul: 1.2 });
      if (++fired >= 4) break;
    }
  }

  /**
   * Gera dados, layout 3D por forças, geometria do tecido e texturas de estado. Síncrono (~0,1–0,9 s).
   * No modo sintético, uma parcela nasce oculta para o modo Learning; no modo Obsidian real,
   * todas as notas autorizadas aparecem imediatamente (e arquivos recém-criados animam o nascimento).
   */
  /** NM: tempo de cada etapa da última reconstrução (ms), para diagnóstico */
  buildProfile: Record<string, number> = {};

  rebuild(ns: NeuralSettings, opts: { newlyBornIds?: string[] } = {}) {
    const t0 = performance.now();
    this.onBuilding?.(true);
    this.buildDelay = 0;
    this.clearScene();
    const detail = this.tier ? this.tier.neuralDetail : 1;
    const latentN = this.exactNotes ? 0 : Math.max(3, Math.round(ns.neurons * 0.08));
    const notes = this.source(this.exactNotes ? 0 : ns.neurons + latentN);
    const g = buildGraph(notes, this.exactNotes);
    const n = notes.length;
    const newlyBornSet = new Set(opts.newlyBornIds ?? []);
    const unborn = (i: number) => (this.exactNotes ? newlyBornSet.has(notes[i].id) : i >= n - latentN);
    const radius = 6.4 + Math.sqrt(Math.max(1, n)) * 0.2;
    // NM: "tamanho da rede" afasta os neurônios sem mudar o tamanho deles (a câmera acompanha o raio)
    const spread = num(ns.spread, 1);
    this.layoutRadius = radius * spread;
    const k = radius / 6.4;
    const radii = this.computeRadii(g, k, num(ns.sizeContrast, 1));
    const separation = num(ns.separation, 1);
    const { pos, clusters } = forceLayout(g, {
      radius: radius * spread,
      iterations: n > 200 ? 220 : 280,
      seed: 11,
      clustering: ns.clustering,
      repulsion: ns.repulsion,
      separation,
      community: separation > 1 ? communities(g) : undefined,
      minGap: num(ns.minGap, 0),
      radii,
    });
    const t1 = performance.now();
    // arestas de neurônios por nascer ficam latentes até o nascimento
    for (const e of g.edges) {
      if (unborn(e.a) || unborn(e.b)) {
        e.latent = true;
        e.birth = true;
      }
    }
    rebuildAdjacency(g);
    if (!this.exactNotes && n > 2 && g.edges.length > 0) {
      adjustDensity(g, pos, ns.connections, (i) => !unborn(i));
    }
    this.learnStart = g.edges.length;
    if (!this.exactNotes && n > 2) {
      addLatentEdges(g, pos, Math.max(6, Math.round(g.edges.length * 0.15)), () => this.rng.next(), (i) => !unborn(i));
    }
    this.baseEdges = this.learnStart;
    this.graph = g;
    this.pos = pos;
    this.clusters = clusters;
    this.born = new Float32Array(n);
    for (let i = 0; i < n; i++) this.born[i] = unborn(i) ? 0 : 1;
    this.births = [];
    if (this.exactNotes && newlyBornSet.size > 0) {
      for (let i = 0; i < n; i++) {
        if (newlyBornSet.has(notes[i].id)) this.births.push({ i, t: 0 });
      }
    }

    this.radii = radii;
    this.colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const c = rgb(vaults[vaultOrder[g.vault[i]]].color);
      this.colors.set(c, i * 3);
    }
    // NM: o fator global que a view aplicava no v0.1 (o Íris foi afinado para ~4 ligações por neurônio)
    let edgesNow = 0;
    for (const e of g.edges) if (!e.pruned && !e.learnable) edgesNow++;
    const avgDeg = n ? (2 * edgesNow) / n : 0;
    this.legacyGlow = this.exactNotes ? Math.max(0.4, Math.min(1, 4 / Math.max(1, avgDeg))) : 1;
    this.legacyThick = this.exactNotes ? Math.max(0.6, Math.min(1, 5 / Math.max(1, avgDeg))) : 1;

    this.tissue = buildTissue(g, pos, this.radii, this.colors, detail, 31, {
      curvature: num(ns.curvature, 0.5),
      bundling: num(ns.bundling, 0),
      twigs: num(ns.twigs, 1),
      dendrites: num(ns.dendrites, 1),
      dendriteLength: num(ns.dendriteLength, 1),
      clusters,
      layoutRadius: this.layoutRadius,
    });
    const t2 = performance.now();
    const E = g.edges.length;
    const texN = Math.max(1, n);
    const texE = Math.max(1, E);
    this.prop = new SignalPropagationEngine(g, this.tissue.edgeLen, 3);
    this.prop.onArrive = (neuron) => {
      if (this.states.state === 'recall') this.prop.recalled[neuron] = 1;
    };

    // texturas de estado (neurônios em 3 linhas: estado dinâmico, nascimento e — NM — posição de repouso + aglomeração)
    this.neuronData = new Float32Array(texN * 3 * 4);
    for (let i = 0; i < n; i++) {
      const o = (2 * texN + i) * 4;
      this.neuronData[o] = pos[i * 3];
      this.neuronData[o + 1] = pos[i * 3 + 1];
      this.neuronData[o + 2] = pos[i * 3 + 2];
      this.neuronData[o + 3] = this.tissue.neuronCrowd[i];
    }
    this.neuronTex = this.makeTex(this.neuronData, texN, 3);
    this.edgeData = new Float32Array(texE * 3 * 4);
    this.edgeTex = this.makeTex(this.edgeData, texE, 3);
    this.uniforms.uNeuronTex.value = this.neuronTex;
    this.uniforms.uEdgeTex.value = this.edgeTex;
    this.disposables.push(this.neuronTex, this.edgeTex);

    this.dim = new Float32Array(n);
    this.dimGoal = new Float32Array(n);
    this.hl = new Float32Array(n);
    this.hlGoal = new Float32Array(n);
    this.hov = new Float32Array(n);
    this.edgeDim = new Float32Array(E);
    this.edgeDimGoal = new Float32Array(E);
    this.edgeHl = new Float32Array(E);
    this.edgeHlGoal = new Float32Array(E);
    this.growth = new Float32Array(E);
    for (let e = 0; e < E; e++) this.growth[e] = g.edges[e].latent ? 0 : GROWN;
    this.grow = [];
    this.learned = [];
    this.learnedCount = 0;
    this.selected = null;
    this.hovered = null;
    this.focusSet = null;
    this.resultSet.clear();
    this.veiled = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.veiled[i] = this.accessFn(i) ? 0 : 1;
    this.refreshAllowed();

    // distribuição acumulada para sortear neurônios (hubs disparam mais)
    this.cumulative = new Float32Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += 0.15 + Math.pow(g.importance[i], 1.6);
      this.cumulative[i] = acc;
    }
    this.nameClusters();

    const t3 = performance.now();
    this.buildMeshes();
    this.buildProfile = { graphLayout: t1 - t0, tissue: t2 - t1, state: t3 - t2, meshes: performance.now() - t3 };
    this.assemble.value = 0;
    this.assemble.velocity = 0;
    this.assemble.target = 1;
    this.builtKey = this.key(ns);
    this.wantedKey = this.builtKey;
    this.rig.goalTarget.copy(this.homeTarget());
    this.rig.goalDist = this.baseDistance();
    this.onSelect?.(null);
    this.onHover?.(null);
    this.emitStats();
    this.onBuilding?.(false);
  }

  /**
   * NM: raio do corpo pela importância. "Contraste de tamanho" afasta hubs e folhas de um raio de referência
   * (1 = a fórmula do Íris, intacta).
   */
  private computeRadii(g: GraphData, k: number, contrast: number): Float32Array {
    const n = g.notes.length;
    const out = new Float32Array(n);
    const scale = Math.max(0.8, k);
    const ref = 0.17 + 0.3 * Math.pow(0.35, 0.8);
    for (let i = 0; i < n; i++) {
      const r0 = 0.17 + 0.3 * Math.pow(g.importance[i], 0.8);
      out[i] = (contrast === 1 ? r0 : Math.max(0.07, ref * Math.pow(r0 / ref, contrast))) * scale;
    }
    return out;
  }

  /**
   * NM: forma de cada neurônio — percentil do grau (folha, piramidal, hub) e eixo das ligações:
   * a direção média quando as ligações apontam para um lado, senão o eixo principal (iteração de potência).
   */
  private morphology(): { axis: Float32Array; shape: Float32Array } {
    const g = this.graph;
    const n = g.notes.length;
    const axis = new Float32Array(n * 3);
    const shape = new Float32Array(n);
    const deg = g.adj.map((l) => l.length);
    const order = deg.map((_, i) => i).sort((a, b) => deg[a] - deg[b]);
    for (let r = 0; r < n; ) {
      let q = r;
      while (q + 1 < n && deg[order[q + 1]] === deg[order[r]]) q++;
      const pct = n > 1 ? (r + q) / 2 / (n - 1) : 0.5;
      for (let t = r; t <= q; t++) shape[order[t]] = pct;
      r = q + 1;
    }
    const v = new THREE.Vector3();
    const m = new THREE.Vector3();
    const e = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      m.set(0, 0, 0);
      const dirs: THREE.Vector3[] = [];
      for (const { to } of g.adj[i]) {
        e.set(this.pos[to * 3] - this.pos[i * 3], this.pos[to * 3 + 1] - this.pos[i * 3 + 1], this.pos[to * 3 + 2] - this.pos[i * 3 + 2]);
        if (e.lengthSq() < 1e-8) continue;
        e.normalize();
        dirs.push(e.clone());
        m.add(e);
      }
      if (!dirs.length) v.set(Math.sin(i * 1.7), Math.cos(i * 2.3), Math.sin(i * 0.7 + 1)).normalize();
      else if (m.length() > 0.35 * dirs.length) v.copy(m).normalize();
      else {
        v.copy(dirs[0]);
        for (let it = 0; it < 6; it++) {
          m.set(0, 0, 0);
          for (const d of dirs) m.addScaledVector(d, d.dot(v));
          if (m.lengthSq() < 1e-10) break;
          v.copy(m).normalize();
        }
      }
      axis[i * 3] = v.x;
      axis[i * 3 + 1] = v.y;
      axis[i * 3 + 2] = v.z;
    }
    return { axis, shape };
  }

  /** Nome de cada agrupamento espacial: cofre dominante + tema mais frequente. */
  private nameClusters() {
    const g = this.graph;
    const K = this.clusters.k;
    const out: ClusterInfo[] = [];
    for (let c = 0; c < K; c++) {
      const members: number[] = [];
      // só entram neurônios nascidos e legíveis no contexto atual: agrupamento velado não é navegável
      for (let i = 0; i < g.notes.length; i++) if (this.clusters.assign[i] === c && this.born[i] > 0.5 && !this.veiled[i]) members.push(i);
      if (!members.length) continue;
      const votes = [0, 0, 0];
      const folders = new Map<string, number>();
      const tags = new Map<string, number>();
      for (const i of members) {
        votes[g.vault[i] % 3]++;
        const folder = g.notes[i].folder;
        // NM: nome pela subpasta ("wiki/projetos" → "projetos"; "area/wiki" → "area"); notas soltas → "raiz"
        const parts = folder ? folder.split('/') : [];
        const name = !parts.length ? 'raiz' : parts[0] === 'wiki' && parts[1] ? parts[1] : parts[0];
        folders.set(name, (folders.get(name) ?? 0) + 1);
        for (const t of g.notes[i].tags) if (t !== 'hub' && t.length > 2) tags.set(t, (tags.get(t) ?? 0) + 1);
      }
      const v = vaultOrder[votes.indexOf(Math.max(...votes))];
      const domFolder = [...folders].sort((a, b) => b[1] - a[1])[0];
      const tag = [...tags].sort((a, b) => b[1] - a[1])[0]?.[0];
      const topic = domFolder && domFolder[1] >= Math.max(2, members.length * 0.4) ? domFolder[0] : tag ?? 'geral';
      out.push({ index: c, label: topic, vault: v, size: members.length }); // NM: um cofre só; o rótulo é o tema
    }
    out.sort((a, b) => vaultOrder.indexOf(a.vault) - vaultOrder.indexOf(b.vault) || b.size - a.size);
    // NM: mantém o agrupamento corrente quando a lista é refeita (nascimento de nota, acesso)
    const keep = this.clusterCursor >= 0 ? this.clusterNames[this.clusterCursor]?.index : undefined;
    this.clusterNames = out;
    this.clusterCursor = keep === undefined ? -1 : out.findIndex((c) => c.index === keep);
    this.onCluster?.(this.currentCluster);
  }

  /** Agrupamentos navegáveis (ordem estável: cofre, depois tamanho). */
  clusterList(): ClusterInfo[] {
    return this.clusterNames;
  }

  /** Voa até um agrupamento. `step` ±1 navega em relação ao atual. */
  goToCluster(target: number | 'next' | 'prev'): ClusterInfo | null {
    const list = this.clusterNames;
    if (!list.length) return null;
    let pos = typeof target === 'number' ? list.findIndex((c) => c.index === target) : this.clusterCursor;
    // NM: a partir da visão geral, "próximo" é o primeiro e "anterior" é o último
    if (target === 'next') pos = pos < 0 ? 0 : (pos + 1) % list.length;
    else if (target === 'prev') pos = pos < 0 ? list.length - 1 : (pos - 1 + list.length) % list.length;
    if (pos < 0) return null;
    // NM: sai da seleção e do foco antes de voar, senão o card fica aberto num neurônio fora de cena
    if (this.selected !== null) this.select(null, { stay: true });
    this.clusterCursor = pos;
    this.onCluster?.(list[pos]);
    const info = list[pos];
    const c = info.index;
    const cen = new THREE.Vector3(this.clusters.centroids[c * 3], this.clusters.centroids[c * 3 + 1], this.clusters.centroids[c * 3 + 2]);
    let spread = 1.5;
    for (let i = 0; i < this.graph.notes.length; i++) {
      if (this.clusters.assign[i] !== c) continue;
      spread = Math.max(spread, this.restPos(i).distanceTo(cen));
    }
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.rig.flyTo(cen, clamp((spread * 1.6) / Math.min(halfH, halfH * Math.max(0.3, this.camera.aspect)), 8, 30));
    // o grupo "acorda": um impulso parte do membro mais importante
    let best = -1;
    for (let i = 0; i < this.graph.notes.length; i++) {
      if (this.clusters.assign[i] !== c || !this.allowedNow(i)) continue;
      if (best < 0 || this.graph.importance[i] > this.graph.importance[best]) best = i;
    }
    if (best >= 0) this.prop.fire(best, { amp: 0.9, hops: 2, branch: 0.9 });
    this.feed(`agrupamento: ${info.label} (${info.size})`);
    return info;
  }

  /** NM: visão geral — sem seleção, sem agrupamento, câmera em casa. Sempre funciona. */
  overview() {
    this.clusterCursor = -1;
    if (this.selected !== null) this.select(null);
    else {
      this.setFocus(null);
      if (this.states.state === 'focus') { this.states.setState('idle'); this.onMode?.('idle'); }
      this.rig.flyTo(this.homeTarget(), this.baseDistance());
    }
    this.onCluster?.(null);
  }

  get currentCluster(): ClusterInfo | null {
    return this.clusterCursor >= 0 ? this.clusterNames[this.clusterCursor] ?? null : null;
  }

  // ───────────────────────── política de acesso, nascimento, filtros ─────────────────────────

  /** Máscara de leitura vinda do MemoryProvider: o que não pode ser lido fica velado. */
  setAccess(readable: (i: number) => boolean) {
    this.accessFn = readable;
    if (!this.graph) return;
    for (let i = 0; i < this.graph.notes.length; i++) this.veiled[i] = readable(i) ? 0 : 1;
    if (this.selected !== null && this.veiled[this.selected]) this.select(null);
    this.refreshAllowed();
    this.nameClusters();
    this.emitStats();
  }

  isVeiled(i: number): boolean {
    return this.veiled[i] === 1;
  }

  isBorn(i: number): boolean {
    return (this.born?.[i] ?? 0) > 0.5;
  }

  private allowedNow(i: number): boolean {
    return this.born[i] > 0.5 && !this.veiled[i] && (!this.focusSet || this.focusSet.has(i));
  }

  /** Sinais só circulam entre neurônios nascidos, legíveis e — no Focus — vizinhos da seleção. */
  private refreshAllowed() {
    if (!this.prop) return;
    this.prop.allowed = (i) => this.allowedNow(i);
  }

  private setFocus(sel: number | null) {
    this.focusSet = sel === null ? null : new Set<number>([sel, ...this.graph.adj[sel].map((x) => x.to)]);
    this.refreshAllowed();
  }

  private makeTex(data: Float32Array, w: number, h: number): THREE.DataTexture {
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  private mat(vert: string, frag: string, extra: Record<string, THREE.IUniform> = {}, opts: Partial<THREE.ShaderMaterialParameters> = {}) {
    const m = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { ...this.uniforms, ...extra },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      ...opts,
    });
    this.disposables.push(m);
    return m;
  }

  private add(mesh: THREE.Object3D, order: number, bloom: boolean) {
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    if (bloom) mesh.layers.enable(LAYER_BLOOM);
    this.group.add(mesh);
    return mesh;
  }

  private buildMeshes() {
    const g = this.graph;
    const n = g.notes.length;
    if (n === 0) return;

    // nebulosas por agrupamento espacial: volume atmosférico de fundo (fora do bloom)
    const K = this.clusters.k;
    const nebGeo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    nebGeo.index = quad.index;
    nebGeo.setAttribute('position', quad.getAttribute('position'));
    const nPos = new Float32Array(K * 3);
    const nSize = new Float32Array(K);
    const nCol = new Float32Array(K * 3);
    const spread = new Float32Array(K);
    const vaultVotes = Array.from({ length: K }, () => [0, 0, 0]);
    for (let i = 0; i < n; i++) vaultVotes[this.clusters.assign[i]][g.vault[i] % 3]++;
    for (let i = 0; i < n; i++) {
      const c = this.clusters.assign[i];
      const dx = this.pos[i * 3] - this.clusters.centroids[c * 3];
      const dy = this.pos[i * 3 + 1] - this.clusters.centroids[c * 3 + 1];
      const dz = this.pos[i * 3 + 2] - this.clusters.centroids[c * 3 + 2];
      spread[c] += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    for (let c = 0; c < K; c++) {
      nPos.set(this.clusters.centroids.subarray(c * 3, c * 3 + 3), c * 3);
      const cnt = Math.max(1, this.clusters.sizes[c]);
      nSize[c] = 2.6 + (spread[c] / cnt) * 2.4;
      const best = vaultVotes[c].indexOf(Math.max(...vaultVotes[c]));
      nCol.set(rgb(vaults[vaultOrder[best]].color), c * 3);
    }
    this.nebulaInt = new THREE.InstancedBufferAttribute(new Float32Array(K).fill(0.02), 1);
    this.nebulaInt.setUsage(THREE.DynamicDrawUsage);
    nebGeo.setAttribute('iPos', new THREE.InstancedBufferAttribute(nPos, 3));
    nebGeo.setAttribute('iSize', new THREE.InstancedBufferAttribute(nSize, 1));
    nebGeo.setAttribute('iCol', new THREE.InstancedBufferAttribute(nCol, 3));
    nebGeo.setAttribute('iInt', this.nebulaInt);
    nebGeo.instanceCount = K;
    this.clusterAct = new Float32Array(K);
    this.disposables.push(nebGeo, quad);
    this.add(new THREE.Mesh(nebGeo, this.mat(SH.NEBULA_VERT, SH.NEBULA_FRAG)), 0, false);

    // corpos celulares: esferas orgânicas instanciadas (deformadas por simplex noise na GPU)
    const ico = new THREE.IcosahedronGeometry(1, 3);
    const somaGeo = new THREE.InstancedBufferGeometry();
    somaGeo.setAttribute('position', ico.getAttribute('position'));
    somaGeo.setAttribute('normal', ico.getAttribute('normal'));
    const iPos = new Float32Array(n * 3);
    const iSeed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      iPos.set(this.pos.subarray(i * 3, i * 3 + 3), i * 3);
      iSeed[i] = this.rng.next();
    }
    somaGeo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
    somaGeo.setAttribute('iScale', new THREE.InstancedBufferAttribute(this.radii, 1));
    somaGeo.setAttribute('iCol', new THREE.InstancedBufferAttribute(this.colors, 3));
    somaGeo.setAttribute('iSeed', new THREE.InstancedBufferAttribute(iSeed, 1));
    const morph = this.morphology();
    somaGeo.setAttribute('iAxis', new THREE.InstancedBufferAttribute(morph.axis, 3));
    somaGeo.setAttribute('iShape', new THREE.InstancedBufferAttribute(morph.shape, 1));
    somaGeo.instanceCount = n;
    this.disposables.push(somaGeo, ico);
    const somaMat = this.mat(SH.SOMA_VERT, SH.SOMA_FRAG, { uBlack: { value: 0 } }, {
      blending: THREE.NormalBlending,
      depthWrite: true,
      depthTest: true,
    });
    this.add(new THREE.Mesh(somaGeo, somaMat), 1, false);
    // gêmeo preto: só existe no passe do bloom, para ocultar filamentos atrás dos corpos
    const occMat = this.mat(SH.SOMA_VERT, SH.SOMA_FRAG, { uBlack: { value: 1 } }, {
      transparent: false,
      blending: THREE.NoBlending,
      depthWrite: true,
    });
    const occ = new THREE.Mesh(somaGeo, occMat);
    occ.renderOrder = 1;
    occ.frustumCulled = false;
    occ.layers.set(LAYER_OCCLUDER);
    this.group.add(occ);

    // dendritos e filamentos
    this.add(new THREE.Mesh(this.tissue.dendrite, this.mat(SH.DENDRITE_VERT, SH.DENDRITE_FRAG, {}, { depthTest: true })), 2, true);
    // NM: com a compensação de densidade inteira só a face da frente é desenhada (o Íris desenhava as duas)
    this.filamentMat = this.mat(SH.FILAMENT_VERT, SH.FILAMENT_FRAG, {}, { depthTest: true, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(this.tissue.filament, this.filamentMat), 3, true);
    this.disposables.push(this.tissue.dendrite, this.tissue.filament);

    // brilho do núcleo (billboard à frente de cada corpo)
    const glowGeo = new THREE.InstancedBufferGeometry();
    const gq = new THREE.PlaneGeometry(2, 2);
    glowGeo.index = gq.index;
    glowGeo.setAttribute('position', gq.getAttribute('position'));
    glowGeo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
    glowGeo.setAttribute('iScale', new THREE.InstancedBufferAttribute(this.radii, 1));
    glowGeo.setAttribute('iCol', new THREE.InstancedBufferAttribute(this.colors, 3));
    glowGeo.instanceCount = n;
    this.disposables.push(glowGeo, gq);
    this.add(new THREE.Mesh(glowGeo, this.mat(SH.GLOW_VERT, SH.GLOW_FRAG, {}, { depthTest: true })), 5, true);

    // cabeças dos impulsos (billboards instanciados, posicionados pela CPU sobre as curvas)
    const pq = new THREE.PlaneGeometry(2, 2);
    this.pulseGeo = new THREE.InstancedBufferGeometry();
    this.pulseGeo.index = pq.index;
    this.pulseGeo.setAttribute('position', pq.getAttribute('position'));
    this.pulsePos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PULSES * 3), 3);
    this.pulsePar = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PULSES * 2), 2);
    this.pulseDir = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PULSES * 3), 3);
    this.pulsePos.setUsage(THREE.DynamicDrawUsage);
    this.pulsePar.setUsage(THREE.DynamicDrawUsage);
    this.pulseDir.setUsage(THREE.DynamicDrawUsage);
    this.pulseGeo.setAttribute('iPos', this.pulsePos);
    this.pulseGeo.setAttribute('iPar', this.pulsePar);
    this.pulseGeo.setAttribute('iDir', this.pulseDir);
    this.pulseGeo.instanceCount = 0;
    this.disposables.push(this.pulseGeo, pq);
    this.add(new THREE.Mesh(this.pulseGeo, this.mat(SH.PULSE_VERT, SH.PULSE_FRAG, {}, { depthTest: true })), 6, true);

    // poeira flutuante
    const N = 1300;
    const dg = new THREE.BufferGeometry();
    const seeds = new Float32Array(N * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = this.rng.next();
    dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    dg.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.disposables.push(dg);
    const dustMat = this.mat(SH.DUST_VERT, SH.DUST_FRAG, { uExtent: { value: this.layoutRadius }, uPx: { value: 3 } });
    this.dustMat = dustMat;
    this.add(new THREE.Points(dg, dustMat), 7, false);
  }

  private clearScene() {
    this.filamentMat = null;
    for (const o of [...this.group.children]) this.group.remove(o);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  // ───────────────────────── ciclo de vida ─────────────────────────

  setQuality(q: QualityTier) {
    this.tier = q;
  }

  resize(w: number, h: number) {
    this.viewW = w;
    this.viewH = h;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  activate(input: Input) {
    input.onDragStart = () => this.rig.beginDrag();
    input.onDrag = (dx, dy) => this.rig.drag(dx, dy);
    input.onDragEnd = () => this.rig.endDrag();
    input.onPinch = (r) => this.rig.zoomBy(r);
    input.onWheel = (d) => this.rig.wheel(d);
    input.onTap = (x, y) => {
      const i = this.pickAt(x, y);
      this.select(i, { fly: this.states.state === 'focus' });
    };
    input.onDoubleTap = (x, y) => {
      const i = this.pickAt(x, y);
      if (i !== null) {
        this.select(i);
        this.setMode('focus');
      } else {
        this.select(null);
        if (this.states.state === 'focus') this.setMode('idle');
        this.rig.flyTo(this.homeTarget(), this.baseDistance());
      }
    };
    input.onHover = (x, y) => {
      const i = this.pickAt(x, y);
      if (i !== this.hovered) {
        this.hovered = i;
        this.onHover?.(i);
      }
    };
  }

  deactivate() {
    if (this.hovered !== null) {
      this.hovered = null;
      this.onHover?.(null);
    }
  }

  // ───────────────────────── API pública ─────────────────────────

  setMode(m: NeuralMode) {
    if (m === 'focus' && this.selected === null && this.graph?.notes.length) {
      // sem seleção: isola o neurônio mais importante
      let best = 0;
      for (let i = 1; i < this.graph.importance.length; i++) if (this.graph.importance[i] > this.graph.importance[best]) best = i;
      this.select(best, { fly: true, silent: true });
    }
    this.states.setState(m);
    if (m !== 'focus') {
      this.setFocus(null);
      if (this.selected !== null) this.flyForSelection(false);
    }
    this.onMode?.(m);
  }

  private onModeEntered(m: NeuralMode) {
    if (!this.prop) return;
    this.recallTimer = 0;
    if (m === 'focus') {
      if (this.selected !== null) {
        const sel = this.selected;
        this.setFocus(sel);
        this.flyForSelection(true);
        this.prop.fire(sel, { amp: 1, hops: 1, branch: 1 });
        this.feed(`foco em «${this.graph.notes[sel].title}»: ${(this.focusSet?.size ?? 1) - 1} conexões isoladas`);
      }
    } else if (this.exactNotes) {
      this.feed(`modo visual: ${m} (sem atividade simulada)`);
    } else if (m === 'recall') {
      this.feed('recall: recuperando memórias relacionadas');
    } else if (m === 'thinking') {
      this.feed('thinking: propagação intensa de informações');
    } else if (m === 'learning') {
      this.learnTimer = 0.4;
      this.feed('learning: formando memórias e conexões novas');
    }
  }

  private feed(text: string) {
    this.onFeed?.(text);
  }

  select(i: number | null, opts: { fly?: boolean; silent?: boolean; stay?: boolean } = {}) {
    if (i !== null && (!this.graph?.notes[i] || !this.allowedNow(i))) return;
    if (i === this.selected) {
      if (i !== null && (opts.fly || this.exactNotes)) { this.flyForSelection(true); this.onSelect?.(i); }
      return;
    }
    this.selected = i;
    if (i !== null) {
      // NM: o agrupamento corrente acompanha o neurônio escolhido
      const ci = this.clusterNames.findIndex((c) => c.index === this.clusters.assign[i]);
      if (ci !== this.clusterCursor) { this.clusterCursor = ci; this.onCluster?.(this.currentCluster); }
      if (this.states.state === 'focus') this.setFocus(i);
      this.flyForSelection(this.exactNotes || !!opts.fly || this.states.state === 'focus');
      if (!opts.silent) {
        // um impulso curto mostra as relações imediatas da memória escolhida
        this.prop.fire(i, { amp: 0.95, hops: 1, branch: 1, speedMul: 1.1 });
      }
    } else {
      this.setFocus(null);
      if (this.states.state === 'focus') {
        this.states.setState('idle');
        this.onMode?.('idle');
      }
      if (!opts.stay) this.rig.flyTo(this.homeTarget(), this.baseDistance());
    }
    this.onSelect?.(i);
  }

  private flyForSelection(full: boolean) {
    if (this.selected === null) return;
    const p = this.restPos(this.selected);
    if (full) this.rig.flyTo(p, this.exactNotes ? Math.min(17, this.focusDistance(this.selected)) : this.focusDistance(this.selected));
    else this.rig.flyTo(p.multiplyScalar(0.4).add(this.homeTarget().multiplyScalar(0.6)), Math.min(this.rig.goalDist, this.baseDistance()));
    if (this.exactNotes && this.motionReduced) { this.rig.target.copy(this.rig.goalTarget); this.rig.dist = this.rig.goalDist; }
  }

  setRelated(v: boolean) {
    this.related = v;
  }

  setVaultFilter(v: VaultId | null) {
    this.vaultFilter = v;
  }

  /** Resultados da busca (calculados pelo MemoryProvider, que aplica a política de acesso). */
  setResults(indices: number[]) {
    this.resultSet.clear();
    for (const i of indices) if (this.allowedNow(i) && this.born[i] > 0.5) this.resultSet.add(i);
  }

  /** Recall: dispara a recuperação a partir de um conjunto de memórias (resultado de busca ou seleção). */
  recallFrom(indices: number[]) {
    if (!this.prop || !indices.length) return;
    this.setMode('recall');
    for (const i of indices.slice(0, 4)) {
      this.prop.recalled[i] = 1;
      this.prop.fire(i, { amp: 1, hops: 3, branch: 1, speedMul: 1.3 });
    }
    this.feed(`recall: ${indices.length} memória(s) de origem`);
  }

  /** Dispara um impulso manual (no neurônio dado, no selecionado, ou num hub aleatório). */
  fire(i?: number | null) {
    if (!this.prop) return;
    const target = i ?? this.selected ?? this.pickWeighted();
    if (!this.allowedNow(target)) return;
    this.prop.fire(target, { amp: 1.1, hops: 3, branch: 0.85, speedMul: 1.15 });
    this.feed(`impulso manual em «${this.graph.notes[target].title}»`);
  }

  /** NM: a aresta entre dois neurônios é inferida? */
  isInferred(i: number, j: number): boolean {
    for (const x of this.graph.adj[i]) if (x.to === j) return !!this.graph.edges[x.edge].inferred;
    return false;
  }

  /** Vizinhos ativos de um neurônio (para a prévia listar as conexões). */
  neighbors(i: number): number[] {
    return this.graph.adj[i].map((x) => x.to).filter((j) => this.born[j] > 0.5);
  }

  noteAt(i: number): Note {
    return this.graph.notes[i];
  }

  indexOf(id: string): number | null {
    return this.graph?.index.get(id) ?? null;
  }

  // ───────────────────────── geometria de apoio ─────────────────────────

  /** Alvo "de repouso": um pouco abaixo do centro, para a rede subir e liberar espaço aos controles. */
  private homeTarget(): THREE.Vector3 {
    return new THREE.Vector3(0, -this.layoutRadius * 0.12, 0);
  }

  private baseDistance(): number {
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const hFov = halfH * Math.max(0.3, this.camera.aspect);
    // retrato (celular): a largura limita; aceita um pouco de corte nas pontas para a rede não ficar minúscula
    const need = (this.layoutRadius * (this.camera.aspect < 0.9 ? 1.02 : 1.3)) / Math.min(halfH, hFov);
    return Math.max(10, need);
  }

  /** Distância que enquadra o neurônio e toda a sua vizinhança imediata. */
  private focusDistance(i: number): number {
    let maxD = 2;
    for (const nb of this.graph.adj[i]) maxD = Math.max(maxD, Math.hypot(this.pos[nb.to * 3] - this.pos[i * 3], this.pos[nb.to * 3 + 1] - this.pos[i * 3 + 1], this.pos[nb.to * 3 + 2] - this.pos[i * 3 + 2]));
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const fit = (maxD * 1.25) / Math.min(halfH, halfH * Math.max(0.3, this.camera.aspect));
    return clamp(fit, 9, 26);
  }

  private restPos(i: number): THREE.Vector3 {
    return new THREE.Vector3(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
  }

  /** Mesmo campo de balanço do GLSL (NEURAL_COMMON.swayField), para picking e rótulos coincidirem com a tela. */
  private swayAt(x: number, y: number, z: number, t: number, out: THREE.Vector3) {
    const a = this.swayAmp * 0.16;
    out.set(a * Math.sin(y * 0.9 + t * 0.55 + z * 0.4), a * Math.sin(z * 0.8 - t * 0.47 + x * 0.5), a * Math.sin(x * 0.85 + t * 0.6 + y * 0.3));
  }

  private worldPos(i: number, out: THREE.Vector3): THREE.Vector3 {
    const s = this.assemble.value;
    const x = this.pos[i * 3] * s, y = this.pos[i * 3 + 1] * s, z = this.pos[i * 3 + 2] * s;
    this.swayAt(x, y, z, this.clock, this.tmpV);
    return out.set(x + this.tmpV.x, y + this.tmpV.y, z + this.tmpV.z);
  }

  /** Projeta um neurônio para pixels CSS do canvas (rótulos HTML seguem os neurônios). */
  project(i: number, out: LabelPoint): LabelPoint {
    this.worldPos(i, this.projV);
    this.projV.project(this.camera);
    out.x = (this.projV.x * 0.5 + 0.5) * this.viewW;
    out.y = (-this.projV.y * 0.5 + 0.5) * this.viewH;
    out.depth = this.projV.z;
    out.visible = this.projV.z < 1 && Math.abs(this.projV.x) < 1.1 && Math.abs(this.projV.y) < 1.1;
    return out;
  }

  /** Raycast CPU: neurônio mais próximo da câmera cujo corpo (com folga) é cruzado pelo raio. */
  pickAt(px: number, py: number): number | null {
    if (!this.graph) return null;
    const ndc = new THREE.Vector2((px / this.viewW) * 2 - 1, -((py / this.viewH) * 2 - 1));
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    this.tmpRay.copy(rc.ray);
    const p = new THREE.Vector3();
    let best: number | null = null;
    let bestT = Infinity;
    for (let i = 0; i < this.graph.notes.length; i++) {
      if (this.dim[i] > 0.8 || this.born[i] < 0.5 || this.veiled[i]) continue;
      this.worldPos(i, p);
      const t = p.clone().sub(this.tmpRay.origin).dot(this.tmpRay.direction);
      if (t <= 0) continue;
      const d = this.tmpRay.distanceToPoint(p);
      // folga cresce com a distância: toque no celular é impreciso
      const tol = this.radii[i] * this.neuronScale * 1.5 + 0.1 + t * 0.012;
      if (d < tol && t < bestT) {
        bestT = t;
        best = i;
      }
    }
    return best;
  }

  /** Sorteia um neurônio pela importância, entre os que podem disparar agora. */
  private pickWeighted(): number {
    let k = this.pickRaw();
    for (let tries = 0; tries < 12 && !this.allowedNow(k); tries++) k = this.pickRaw();
    return k;
  }

  private pickRaw(): number {
    if (!this.cumulative.length) return 0;
    const total = this.cumulative[this.cumulative.length - 1];
    const x = this.rng.next() * total;
    let lo = 0;
    let hi = this.cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cumulative[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private emitStats() {
    let born = 0;
    for (let i = 0; i < this.graph.notes.length; i++) if (this.born[i] > 0.5) born++;
    this.onStats?.({ neurons: born, edges: this.activeEdgeCount(), learned: this.learnedCount });
  }

  private activeEdgeCount(): number {
    let c = 0;
    for (const e of this.graph.edges) if (!e.latent) c++;
    return c;
  }

  // ───────────────────────── frame ─────────────────────────

  update(dt: number, t: number, ctx: FrameContext) {
    const s = ctx.settings.neural;
    this.clock = t;
    this.bloomSetting = s.bloom;
    if (!this.graph) this.rebuild(s);
    // parâmetros estruturais mudaram: reconstrói depois de um instante estável (o usuário ainda arrasta o controle)
    const key = this.key(s);
    if (key !== this.wantedKey) {
      this.wantedKey = key;
      this.wantedSettings = { ...s };
      this.wantedSince = t;
    } else if (this.wantedKey !== this.builtKey && t - this.wantedSince > 0.45 && this.wantedSettings) {
      // avisa a interface e reconstrói alguns quadros depois, para o aviso "gerando tecido" chegar a ser desenhado
      if (this.buildDelay === 0) {
        this.onBuilding?.(true);
        this.buildDelay = 3;
      } else if (--this.buildDelay === 0) this.rebuild(this.wantedSettings);
    }

    this.states.update(dt);
    const P = this.states.params;
    const anim = ctx.settings.animation;
    this.swayAmp = P.sway * anim;
    this.assemble.step(dt);

    // câmera
    this.camera.fov = s.fov;
    this.camera.updateProjectionMatrix();
    const halfH = Math.tan(THREE.MathUtils.degToRad(s.fov / 2));
    const dolly = Math.tan(THREE.MathUtils.degToRad(25)) / halfH; // mantém o enquadramento ao mudar o FOV
    this.rig.autoRotate = 0.07;
    this.rig.update(dt, this.camera, dolly / Math.max(0.3, s.zoom), (this.exactNotes && this.selected !== null ? 0 : P.autoRot * anim * s.rotation));

    // disparos espontâneos (e modos)
    this.prop.speed = s.pulseSpeed * P.speed;
    this.prop.tailScale = s.tail;
    // NM: 12 ramificações = sem limite (o Íris)
    const fan = num(s.maxFanout, 12);
    this.prop.maxFanout = fan >= 12 ? Infinity : Math.max(1, Math.round(fan));
    this.tickBirths(dt);
    if (!this.exactNotes) {
      this.tickSpontaneous(dt, s, P);
      this.tickRecall(dt);
      this.tickLearning(dt, s);
    } else {
      // NM: impulsos ambientes sobre as conexões reais (decorativos, sem criar nem apagar nada)
      if (this.ambient && !this.motionReduced) this.tickSpontaneous(dt, s, P);
      // NM: anima o crescimento das conexões de uma nota recém-criada (no modo real nada é "aprendido")
      this.tickLearning(dt, s);
    }
    this.prop.update(dt);

    // metas de brilho/esmaecimento e suavização
    this.computeGoals();
    const k = 1 - Math.exp(-dt * 7);
    const n = this.graph.notes.length;
    for (let i = 0; i < n; i++) {
      this.dim[i] += (this.dimGoal[i] - this.dim[i]) * k;
      this.hl[i] += (this.hlGoal[i] - this.hl[i]) * k;
      this.hov[i] += ((this.hovered === i ? 1 : 0) - this.hov[i]) * k;
    }
    const E = this.graph.edges.length;
    for (let e = 0; e < E; e++) {
      this.edgeDim[e] += (this.edgeDimGoal[e] - this.edgeDim[e]) * k;
      this.edgeHl[e] += (this.edgeHlGoal[e] - this.edgeHl[e]) * k;
    }

    // texturas de estado
    const texN = Math.max(1, n);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      this.neuronData[o] = Math.min(1.5, this.prop.act[i] + this.prop.recalled[i] * 0.35);
      this.neuronData[o + 1] = this.hl[i];
      this.neuronData[o + 2] = this.dim[i];
      this.neuronData[o + 3] = this.hov[i];
      this.neuronData[texN * 4 + o] = this.born[i];
    }
    this.neuronTex.needsUpdate = true;
    const texE = Math.max(1, E);
    if (E > 0) this.prop.writeEdgeTexture(this.edgeData, E);
    const row2 = texE * 4 * 2;
    for (let e = 0; e < E; e++) {
      const o = row2 + e * 4;
      this.edgeData[o + 1] = this.edgeHl[e];
      this.edgeData[o + 2] = this.edgeDim[e];
      this.edgeData[o + 3] = this.growth[e];
    }
    this.edgeTex.needsUpdate = true;

    this.updatePulseSprites(ctx);
    this.updateNebulae(dt);

    // uniforms
    const u = this.uniforms;
    u.uTime.value = t;
    u.uAssemble.value = this.assemble.value;
    u.uSway.value = this.swayAmp;
    u.uThickness.value = s.thickness;
    u.uConnGlow.value = s.filamentGlow * P.glow;
    u.uNucleus.value = s.nucleus;
    u.uPulseGlow.value = 1.0 * P.glow * num(s.pulseGlow, 1);
    const dist = this.camera.position.distanceTo(this.rig.target);
    u.uFogNear.value = dist * 0.82;
    u.uFogK.value = 1.3 / Math.max(8, this.layoutRadius * 2.4);
    // NM: ajustes ao vivo do painel
    const dc = clamp(num(s.densityComp, 0));
    u.uDensComp.value = dc;
    (u.uLegacy.value as THREE.Vector2).set(this.legacyGlow, this.legacyThick);
    u.uDof.value = clamp(num(s.depthFocus, 0));
    u.uFocusD.value = dist;
    u.uDofRange.value = Math.max(3, this.layoutRadius * 0.9);
    u.uDash.value = s.inferredDash ? 1 : 0;
    u.uPulseSize.value = num(s.pulseSize, 1);
    u.uPulseSprite.value = num(s.pulseGlow, 1);
    u.uComet.value = clamp(num(s.comet, 1));
    u.uTailLen.value = s.tail;
    this.neuronScale = num(s.neuronSize, 1);
    u.uNeuronSize.value = this.neuronScale;
    u.uMorph.value = clamp(num(s.morphology, 0));
    u.uRough.value = num(s.roughness, 1);
    if (this.filamentMat) {
      const side = dc >= 0.999 ? THREE.FrontSide : THREE.DoubleSide;
      if (this.filamentMat.side !== side) {
        this.filamentMat.side = side;
        this.filamentMat.needsUpdate = true;
      }
    }
    if (this.dustMat) this.dustMat.uniforms.uPx.value = (this.exactNotes ? this.selected === null ? 1.2 : 0.65 : 3) * ctx.pixelRatio;
  }

  private tickSpontaneous(dt: number, s: NeuralSettings, P: NeuralParams) {
    const scale = Math.sqrt(Math.max(30, this.graph.notes.length) / 100);
    this.spawnAcc += dt * P.rate * s.frequency * scale;
    let guard = 0;
    while (this.spawnAcc >= 1 && guard++ < 6) {
      this.spawnAcc -= 1;
      let src = this.pickWeighted();
      if (this.states.state === 'focus' && this.selected !== null) {
        const nb = this.graph.adj[this.selected];
        const pool = [this.selected, ...nb.map((x) => x.to)];
        src = pool[this.rng.int(pool.length)];
      } else if (this.resultSet.size && this.states.state === 'recall') {
        const pool = [...this.resultSet];
        src = pool[this.rng.int(pool.length)];
      }
      if (!this.allowedNow(src)) continue;
      // intensidade da propagação: mais ramos e mais saltos por cadeia
      this.prop.fire(src, { amp: P.amp, hops: Math.max(0, Math.round(P.hops * (0.4 + 0.6 * s.propagation))), branch: Math.min(1, P.branch * s.propagation), speedMul: 1 });
    }
  }

  private tickRecall(dt: number) {
    if (this.states.state !== 'recall') return;
    this.recallTimer -= dt;
    if (this.recallTimer > 0) return;
    this.recallTimer = 3.2;
    const origins = this.resultSet.size ? [...this.resultSet].slice(0, 4) : this.selected !== null ? [this.selected] : [this.pickWeighted()];
    for (const o of origins) {
      if (!this.allowedNow(o)) continue;
      this.prop.recalled[o] = 1;
      this.prop.fire(o, { amp: 1, hops: 3, branch: 1, speedMul: 1.3 });
    }
  }

  /** Nascimento: o corpo cresce do zero (com leve ultrapassagem), depois as conexões dele crescem até os vizinhos. */
  private tickBirths(dt: number) {
    for (let k = this.births.length - 1; k >= 0; k--) {
      const b = this.births[k];
      b.t += dt / 1.8;
      const x = clamp(b.t);
      this.born[b.i] = x < 1 ? easeOutCubic(x) * (1 + 0.12 * Math.sin(x * Math.PI)) : 1;
      if (x >= 1) {
        this.births.splice(k, 1);
        let grown = 0;
        // NM: no modo real, todas as conexões da nota nova crescem (no Íris, 3 por nascimento)
        const maxGrow = this.exactNotes ? Infinity : 3;
        for (let e = 0; e < this.graph.edges.length && grown < maxGrow; e++) {
          const ed = this.graph.edges[e];
          if (!ed.birth || !ed.latent || ed.pruned) continue;
          const other = ed.a === b.i ? ed.b : ed.b === b.i ? ed.a : -1;
          if (other < 0 || this.born[other] < 0.5) continue;
          if (this.grow.some((g) => g.edge === e)) continue;
          this.grow.push({ edge: e, dir: 1, t: -0.25 * Math.min(grown, 6) }); // NM: escalonamento com teto
          grown++;
        }
        this.prop.act[b.i] = 1.2;
        this.nameClusters();
        this.emitStats();
      }
    }
  }

  /** Learning: neurônios co-ativados ("disparam juntos") ganham uma nova conexão que cresce como um axônio. */
  private tickLearning(dt: number, s: NeuralSettings) {
    const E = this.graph.edges.length;
    // animações de crescimento / retração
    for (let i = this.grow.length - 1; i >= 0; i--) {
      const a = this.grow[i];
      a.t += dt / (a.dir > 0 ? 1.6 : 1.1);
      if (a.t < 0) continue;
      const k = clamp(a.t);
      const e = a.edge;
      this.growth[e] = a.dir > 0 ? easeInOutCubic(k) * GROWN : (1 - easeInOutCubic(k)) * GROWN;
      if (k >= 1) {
        this.grow.splice(i, 1);
        const ed = this.graph.edges[e];
        if (a.dir > 0) {
          ed.latent = false;
          this.graph.adj[ed.a].push({ to: ed.b, edge: e });
          this.graph.adj[ed.b].push({ to: ed.a, edge: e });
          if (ed.learnable) this.learned.push(e);
          this.learnedCount++;
          this.prop.fire(ed.b, { amp: 1, hops: 2, branch: 0.8, speedMul: 1.1 });
          this.feed(`nova conexão: ${this.graph.notes[ed.a].title} ↔ ${this.graph.notes[ed.b].title}`);
          this.emitStats();
        } else {
          ed.latent = true;
          this.growth[e] = 0;
          this.emitStats();
        }
      }
    }
    if (this.states.state !== 'learning') return;
    this.learnTimer -= dt * Math.max(0.3, s.frequency);
    if (this.learnTimer > 0 || this.grow.length >= 2) return;
    this.learnTimer = 1.7;
    const growing = new Set(this.grow.map((g) => g.edge));
    const candidates: number[] = [];
    for (let e = this.baseEdges; e < E; e++) {
      const ed = this.graph.edges[e];
      if (ed.latent && ed.learnable && !growing.has(e) && this.allowedNow(ed.a) && this.allowedNow(ed.b)) candidates.push(e);
    }
    // memórias novas: neurônios ainda não nascidos e legíveis no contexto atual
    const unborn: number[] = [];
    for (let i = 0; i < this.graph.notes.length; i++) if (this.born[i] === 0 && !this.veiled[i] && !this.births.some((b) => b.i === i)) unborn.push(i);
    if (unborn.length && (this.rng.chance(0.4) || !candidates.length)) {
      const i = unborn[this.rng.int(unborn.length)];
      this.births.push({ i, t: 0 });
      this.feed(`nova memória: «${this.graph.notes[i].title}»`);
    } else if (candidates.length) {
      const e = candidates[this.rng.int(candidates.length)];
      const { a, b } = this.graph.edges[e];
      // aprendizado hebbiano: os dois disparam quase juntos, então a ligação nasce
      this.prop.fire(a, { amp: 1, hops: 0 });
      this.prop.fire(b, { amp: 1, hops: 0, delay: 0.25 });
      this.grow.push({ edge: e, dir: 1, t: 0 });
      this.feed(`co-ativação: «${this.graph.notes[a].title}» + «${this.graph.notes[b].title}»`);
    } else if (this.learned.length) {
      // sem candidatos: poda a conexão aprendida mais antiga para abrir espaço (plasticidade)
      const e = this.learned.shift()!;
      const ed = this.graph.edges[e];
      this.graph.adj[ed.a] = this.graph.adj[ed.a].filter((x) => x.edge !== e);
      this.graph.adj[ed.b] = this.graph.adj[ed.b].filter((x) => x.edge !== e);
      this.grow.push({ edge: e, dir: -1, t: 0 });
      this.feed('poda sináptica: conexão antiga enfraqueceu');
    }
  }

  private computeGoals() {
    const g = this.graph;
    const n = g.notes.length;
    const E = g.edges.length;
    const sel = this.selected;
    const focus = sel !== null && (this.exactNotes || this.states.state === 'focus');
    const search = this.resultSet.size > 0;
    const vf = this.vaultFilter;
    this.dimGoal.fill(0);
    this.hlGoal.fill(0);
    for (let e = 0; e < E; e++) {
      this.edgeDimGoal[e] = 0;
      this.edgeHlGoal[e] = 0;
    }
    const nbSet = new Set<number>();
    if (sel !== null) for (const x of g.adj[sel]) nbSet.add(x.to);

    for (let i = 0; i < n; i++) {
      // velado: silhueta visível (a memória existe), sem nome, sem conteúdo, sem sinal
      let d = this.veiled[i] ? 0.72 : 0;
      if (focus) d = Math.max(d, i === sel || nbSet.has(i) ? 0 : 0.94);
      else {
        if (search) d = Math.max(d, this.resultSet.has(i) ? 0 : 0.8);
        if (vf) d = Math.max(d, vaultOrder[g.vault[i]] === vf ? 0 : 0.86);
      }
      this.dimGoal[i] = d;
      if (this.resultSet.has(i)) this.hlGoal[i] = 0.55;
      if (this.prop.recalled[i] > 0.05) this.hlGoal[i] = Math.max(this.hlGoal[i], this.prop.recalled[i] * 0.8);
    }
    if (sel !== null) {
      this.hlGoal[sel] = 1;
      if (this.related) for (const j of nbSet) this.hlGoal[j] = Math.max(this.hlGoal[j], 0.5);
    }
    for (let e = 0; e < E; e++) {
      const { a, b } = g.edges[e];
      let d = Math.max(this.dimGoal[a], this.dimGoal[b]);
      let h = 0;
      if (sel !== null && (a === sel || b === sel)) {
        h = this.related || focus ? 1 : 0.4;
        d = focus ? 0 : Math.min(d, 0.2);
      } else if (focus) {
        d = nbSet.has(a) && nbSet.has(b) ? 0.55 : 0.98;
      } else if (sel !== null && this.related) {
        d = Math.max(d, 0.42);
      }
      if (search && this.resultSet.has(a) && this.resultSet.has(b)) h = Math.max(h, 0.7);
      // NM: conexão inferida fica mais apagada que a confirmada, salvo quando ligada à seleção
      if (g.edges[e].inferred && h < 1) d = Math.max(d, this.inferredDim);
      this.edgeDimGoal[e] = d;
      this.edgeHlGoal[e] = h;
    }
  }

  private updatePulseSprites(ctx: FrameContext) {
    if (!this.pulsePos || !this.pulsePar || !this.pulseGeo) return;
    const pos = this.pulsePos.array as Float32Array;
    const par = this.pulsePar.array as Float32Array;
    const S = SAMPLES;
    let c = 0;
    const samples = this.tissue.edgeSamples;
    const dir = this.pulseDir.array as Float32Array;
    // NM: no v0.1 o filamentGlow que chegava aqui já vinha multiplicado pelo fator global de densidade
    const ns = ctx.settings.neural;
    const glow = ns.filamentGlow * (this.legacyGlow + (1 - this.legacyGlow) * clamp(num(ns.densityComp, 0)));
    for (let i = 0; i < MAX_PULSES; i++) {
      const p = this.prop.pulses[i];
      if (!p.alive) continue;
      const u = clamp(p.dir > 0 ? p.p : 1 - p.p);
      const f = u * S;
      const k0 = Math.min(S - 1, Math.floor(f));
      const fr = f - k0;
      const o0 = (p.edge * (S + 1) + k0) * 3;
      const o1 = o0 + 3;
      pos[c * 3] = samples[o0] + (samples[o1] - samples[o0]) * fr;
      pos[c * 3 + 1] = samples[o0 + 1] + (samples[o1 + 1] - samples[o0 + 1]) * fr;
      pos[c * 3 + 2] = samples[o0 + 2] + (samples[o1 + 2] - samples[o0 + 2]) * fr;
      // NM: direção do movimento (cauda do cometa)
      dir[c * 3] = (samples[o1] - samples[o0]) * p.dir;
      dir[c * 3 + 1] = (samples[o1 + 1] - samples[o0 + 1]) * p.dir;
      dir[c * 3 + 2] = (samples[o1 + 2] - samples[o0 + 2]) * p.dir;
      this.normDir(dir, c);
      const dim = 1 - this.edgeDim[p.edge];
      par[c * 2] = (0.2 + 0.16 * p.amp) * (0.8 + 0.2 * glow);
      par[c * 2 + 1] = (0.55 + 0.7 * p.amp) * dim;
      c++;
    }
    // ponta de crescimento das conexões aprendidas
    for (const a of this.grow) {
      if (a.dir < 0 || c >= MAX_PULSES) continue;
      const u = clamp(this.growth[a.edge] / GROWN);
      const f = u * S;
      const k0 = Math.min(S - 1, Math.floor(f));
      const fr = f - k0;
      const o0 = (a.edge * (S + 1) + k0) * 3;
      const o1 = o0 + 3;
      pos[c * 3] = this.tissue.edgeSamples[o0] + (this.tissue.edgeSamples[o1] - this.tissue.edgeSamples[o0]) * fr;
      pos[c * 3 + 1] = this.tissue.edgeSamples[o0 + 1] + (this.tissue.edgeSamples[o1 + 1] - this.tissue.edgeSamples[o0 + 1]) * fr;
      pos[c * 3 + 2] = this.tissue.edgeSamples[o0 + 2] + (this.tissue.edgeSamples[o1 + 2] - this.tissue.edgeSamples[o0 + 2]) * fr;
      dir[c * 3] = samples[o1] - samples[o0];
      dir[c * 3 + 1] = samples[o1 + 1] - samples[o0 + 1];
      dir[c * 3 + 2] = samples[o1 + 2] - samples[o0 + 2];
      this.normDir(dir, c);
      par[c * 2] = 0.3;
      par[c * 2 + 1] = 1.1;
      c++;
    }
    this.pulseGeo.instanceCount = c;
    this.pulsePos.needsUpdate = true;
    this.pulsePar.needsUpdate = true;
    this.pulseDir.needsUpdate = true;
  }

  private normDir(d: Float32Array, c: number) {
    const l = Math.hypot(d[c * 3], d[c * 3 + 1], d[c * 3 + 2]) || 1;
    d[c * 3] /= l;
    d[c * 3 + 1] /= l;
    d[c * 3 + 2] /= l;
  }

  private updateNebulae(dt: number) {
    const K = this.clusters.k;
    if (K === 0 || !this.nebulaInt) return;
    this.clusterAct.fill(0);
    const cnt = new Float32Array(K);
    for (let i = 0; i < this.graph.notes.length; i++) {
      const c = this.clusters.assign[i];
      this.clusterAct[c] += this.prop.act[i] + this.prop.recalled[i] * 0.4;
      cnt[c]++;
    }
    const arr = this.nebulaInt.array as Float32Array;
    for (let c = 0; c < K; c++) {
      const goal = 0.02 + (this.clusterAct[c] / Math.max(1, cnt[c])) * 0.3;
      arr[c] = damp(arr[c], Math.min(0.1, goal), 3, dt);
    }
    this.nebulaInt.needsUpdate = true;
  }

  dispose() {
    this.clearScene();
  }
}
