import * as THREE from 'three';
import { vaults, vaultOrder, rgb, type VaultId } from '../../design/DesignSystem';
import type { Note } from '../../data/notes';
import type { Input } from '../core/Input';
import { OrbitRig } from '../core/OrbitRig';
import { t } from '../../../i18n';
import { Backdrop } from './backdrop';
import { LAYER_BLOOM, LAYER_OCCLUDER, type FrameContext, type NeuralSettings, type QualityTier, type SceneEngine } from '../core/types';
import { clamp, damp, easeInOutCubic, easeOutCubic } from '../math/ease';
import { Rng } from '../math/rng';
import { Spring } from '../math/spring';
import { SignalPropagationEngine, MAX_PULSES } from '../signal/SignalPropagationEngine';
import { VisualStateController } from '../state/VisualStateController';
import type { NetworkBuild, NetworkInput } from './build';
import { rebuildAdjacency, type GraphData } from './graph';
import type { Clustering } from './layout';
import * as SH from './shaders';
import { SAMPLES, STAT_W, type StrandSet } from './tissue';

export type NeuralMode = 'idle' | 'focus';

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
  focus: { rate: 0.6, branch: 0.8, hops: 2, speed: 1.2, amp: 0.8, sway: 0.5, autoRot: 0, bloom: 0.95, glow: 0.85 },
};

export interface ClusterInfo {
  index: number;
  label: string;
  vault: VaultId;
  size: number;
}

/** Pedido de montagem: o que mudou desde a última rede. */
export interface LoadRequest {
  notes: Note[];
  settings: NeuralSettings;
  /** notas recém-criadas (nascem animadas) */
  bornIds?: string[];
  /** notas editadas (recebem um impulso) */
  pulseIds?: string[];
  /** caminho antigo → novo, para a seleção acompanhar */
  renamed?: Map<string, string>;
}

/** Quem calcula a rede: o worker do plugin, ou a própria página se não houver worker. */
export type Builder = (input: NetworkInput) => Promise<NetworkBuild>;

export interface LabelPoint {
  x: number;
  y: number;
  visible: boolean;
  depth: number;
}

const GROWN = 1.12;

/** valor do painel com padrão (configurações antigas ou modo sintético podem não trazer o campo). */
const num = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

interface GrowAnim {
  edge: number;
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
  /** o agrupamento corrente mudou (navegação, seleção, visão geral ou reconstrução). */
  onCluster?: (c: ClusterInfo | null) => void;
  /** uma rede nova entrou em cena */
  onLoaded?: () => void;

  graph!: GraphData;
  pos!: Float32Array;
  clusters!: Clustering;
  selected: number | null = null;
  hovered: number | null = null;

  private group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];
  private edgeSamples!: Float32Array;
  private prop!: SignalPropagationEngine;
  private radii!: Float32Array;
  private neuronTex!: THREE.DataTexture;
  private edgeTex!: THREE.DataTexture;
  private neuronData!: Float32Array;
  private edgeData!: Float32Array;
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
  private spawnAcc = 0;
  private cumulative!: Float32Array;
  private born!: Float32Array;
  private births: { i: number; t: number }[] = [];
  private focusSet: Set<number> | null = null;
  private bloomSetting = 1;
  private clusterNames: ClusterInfo[] = [];
  private clusterCursor = -1;
  private dustMat: THREE.ShaderMaterial | null = null;
  private motionReduced = false;
  setReducedMotion(value: boolean) { this.motionReduced = value; }
  /** fator global de densidade do v0.1 (brilho 4/grau, espessura 5/grau), usado com densityComp < 1 */
  private legacyGlow = 1;
  private legacyThick = 1;
  private filamentMats: THREE.ShaderMaterial[] = [];
  private pulseDir!: THREE.InstancedBufferAttribute;

  /** no modo real, impulsos ambientes leves percorrem as conexões existentes */
  ambient = true;
  /** esmaecimento de repouso das conexões inferidas (0 = igual às confirmadas) */
  inferredDim = 0.5;
  private resultSet = new Set<number>();
  private detail = 1;
  private wanted: LoadRequest | null = null;
  private loading: Promise<void> | null = null;
  private disposed = false;
  private backdrop: Backdrop;
  /** materiais sobrevivem às reconstruções: os shaders são compilados uma vez só */
  private mats = new Map<string, THREE.ShaderMaterial>();
  private hubs: number[] = [];
  /** tempo de cada etapa da última montagem (ms), para diagnóstico */
  buildProfile: Record<string, number> = {};
  private clock = 0;
  private viewW = 1;
  private viewH = 1;
  private rng = new Rng(404);
  private swayAmp = 1;
  /** "Tamanho" do neurônio (ao vivo), para o picking acompanhar o desenho */
  private neuronScale = 1;
  private tmpV = new THREE.Vector3();
  private tmpRay = new THREE.Ray();
  private projV = new THREE.Vector3();

  constructor(bloomPass: { value: number }, private builder: Builder) {
    this.states = new VisualStateController<NeuralMode, NeuralParams>(NEURAL_TABLE, 'idle');
    this.states.defaultTau = 0.7;
    this.uniforms = {
      uTime: { value: 0 },
      uAssemble: { value: 0 },
      uSway: { value: 1 },
      uBloomPass: bloomPass,
      uFogNear: { value: 14 },
      uFogK: { value: 0.035 },
      uStatic: { value: null },
      uCount: { value: new THREE.Vector2() },
      uNeuronTex: { value: null },
      uEdgeTex: { value: null },
      uThickness: { value: 1 },
      uConnGlow: { value: 1 },
      uPulseGlow: { value: 1 },
      uNucleus: { value: 1 },
      // ajustes do painel (ver src/visual.ts)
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
    this.backdrop = new Backdrop(this.uniforms.uTime);
    this.scene.add(this.backdrop.group, this.group);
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

  get mode(): NeuralMode {
    return this.states.state;
  }
  get count(): number {
    return this.graph?.notes.length ?? 0;
  }
  /** Pede uma rede nova. O cálculo pesado roda fora da linha principal; pedidos em rajada viram um só. */
  load(req: LoadRequest): Promise<void> {
    const w = this.wanted;
    this.wanted = w
      ? { ...req, bornIds: [...(w.bornIds ?? []), ...(req.bornIds ?? [])], pulseIds: [...(w.pulseIds ?? []), ...(req.pulseIds ?? [])], renamed: new Map([...(w.renamed ?? []), ...(req.renamed ?? [])]) }
      : req;
    return (this.loading ??= this.pump().finally(() => { this.loading = null; }));
  }

  /** a rede está sendo calculada agora? */
  get busy(): boolean {
    return this.loading !== null;
  }

  private async pump() {
    while (this.wanted && !this.disposed) {
      const req = this.wanted;
      this.wanted = null;
      const s = req.settings;
      const t0 = performance.now();
      const built = await this.builder({
        notes: req.notes,
        bornIds: req.bornIds ?? [],
        detail: this.detail,
        settings: {
          repulsion: s.repulsion, minGap: s.minGap, separation: s.separation, clustering: s.clustering, spread: s.spread, sizeContrast: s.sizeContrast,
          curvature: s.curvature, bundling: s.bundling, twigs: s.twigs, dendrites: s.dendrites, dendriteLength: s.dendriteLength, morphology: s.morphology, organic: s.organic,
        },
      });
      if (this.disposed) return;
      const t1 = performance.now();
      this.commit(req, built);
      this.buildProfile = { espera: t1 - t0, ...built.ms, cena: performance.now() - t1 };
    }
  }

  /** Troca a cena pela rede calculada: poucos milissegundos, preservando câmera e seleção. */
  private commit(req: LoadRequest, b: NetworkBuild) {
    const first = !this.graph;
    const prevId = this.selected !== null ? this.graph.notes[this.selected]?.id ?? null : null;
    const focused = this.states.state === 'focus';
    const notes = req.notes;
    const n = notes.length;
    const E = b.edges.length;
    this.clearScene();
    const g: GraphData = { notes, index: new Map(notes.map((x, i) => [x.id, i])), edges: b.edges, adj: [], degree: [], importance: b.importance, vault: b.vault };
    rebuildAdjacency(g);
    this.graph = g;
    this.pos = b.pos;
    this.radii = b.radii;
    this.clusters = b.clusters;
    this.layoutRadius = b.layoutRadius;
    this.edgeSamples = b.tissue.edgeSamples;
    this.hubs = [...g.importance.keys()].sort((x, y) => g.importance[y] - g.importance[x]).slice(0, 5);

    const newborn = new Set(req.bornIds ?? []);
    this.born = new Float32Array(n).fill(1);
    this.births = [];
    if (newborn.size) notes.forEach((x, i) => { if (newborn.has(x.id)) { this.born[i] = 0; this.births.push({ i, t: 0 }); } });

    // fator global de densidade da 0.1 (afinado para ~4 ligações por neurônio), usado com densityComp < 1
    const avgDeg = n ? (2 * E) / n : 0;
    this.legacyGlow = Math.max(0.4, Math.min(1, 4 / Math.max(1, avgDeg)));
    this.legacyThick = Math.max(0.6, Math.min(1, 5 / Math.max(1, avgDeg)));

    this.prop = new SignalPropagationEngine(g, b.tissue.edgeLen, 3);
    this.prop.allowed = (i) => this.allowedNow(i);

    // texturas: a estática (neurônios, braços, curvas) sobe uma vez; as de estado, a cada quadro
    const stat = this.makeTex(b.tissue.stat, STAT_W);
    this.neuronData = this.dynData(n * 2);
    this.edgeData = this.dynData(E * 3);
    this.neuronTex = this.makeTex(this.neuronData, SH.DYN_W);
    this.edgeTex = this.makeTex(this.edgeData, SH.DYN_W);
    this.uniforms.uStatic.value = stat;
    this.uniforms.uNeuronTex.value = this.neuronTex;
    this.uniforms.uEdgeTex.value = this.edgeTex;
    (this.uniforms.uCount.value as THREE.Vector2).set(n, E);
    this.disposables.push(stat, this.neuronTex, this.edgeTex);
    // a cópia da CPU não serve para mais nada depois de subir para a GPU (num contexto perdido a view refaz tudo)
    stat.onUpdate = () => { (stat.image as unknown as { data: Float32Array | null }).data = null; stat.onUpdate = null; };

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
    for (let e = 0; e < E; e++) {
      this.growth[e] = g.edges[e].latent ? 0 : GROWN;
      this.edgeDim[e] = g.edges[e].inferred ? this.inferredDim : 0;
    }
    this.grow = [];
    this.selected = null;
    this.hovered = null;
    this.focusSet = null;
    this.resultSet.clear();

    // distribuição acumulada para sortear neurônios (hubs disparam mais)
    this.cumulative = new Float32Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += 0.15 + Math.pow(g.importance[i], 1.6);
      this.cumulative[i] = acc;
    }
    this.nameClusters();
    this.buildMeshes(b, req.settings.organic);

    if (first) {
      this.assemble.value = 0;
      this.assemble.velocity = 0;
      this.assemble.target = 1;
      this.rig.goalTarget.copy(this.homeTarget());
      this.rig.goalDist = this.baseDistance();
    }
    this.onHover?.(null);
    const keep = prevId ? this.indexOf(req.renamed?.get(prevId) ?? prevId) : null;
    if (keep !== null) {
      this.select(keep, { fly: false, silent: true });
      if (focused) this.setFocus(keep);
    } else {
      if (prevId) this.overview(); // a nota selecionada foi apagada
      this.onSelect?.(null);
    }
    this.pulseIds(req.pulseIds ?? []);
    this.onLoaded?.();
  }

  /** Dispara impulsos nos neurônios das notas informadas (nota editada). */
  pulseIds(ids: string[]) {
    if (!this.graph) return;
    let fired = 0;
    for (const id of ids) {
      const i = this.indexOf(id);
      if (i === null || !this.allowedNow(i)) continue;
      this.prop.recalled[i] = Math.max(this.prop.recalled[i], 0.85);
      this.prop.fire(i, { amp: 0.95, hops: 2, branch: 0.85, speedMul: 1.2 });
      if (++fired >= 4) break;
    }
  }

  /** Nome de cada agrupamento espacial: cofre dominante + tema mais frequente. */
  private nameClusters() {
    const g = this.graph;
    const K = this.clusters.k;
    const out: ClusterInfo[] = [];
    for (let c = 0; c < K; c++) {
      const members: number[] = [];
      for (let i = 0; i < g.notes.length; i++) if (this.clusters.assign[i] === c && this.born[i] > 0.5) members.push(i);
      if (!members.length) continue;
      const votes = [0, 0, 0];
      const folders = new Map<string, number>();
      const tags = new Map<string, number>();
      for (const i of members) {
        votes[g.vault[i] % 3]++;
        const folder = g.notes[i].folder;
        // nome pela subpasta ("wiki/projetos" → "projetos"; "area/wiki" → "area"); notas soltas → "raiz"
        const parts = folder ? folder.split('/') : [];
        const name = !parts.length ? t('raiz') : parts[0] === 'wiki' && parts[1] ? parts[1] : parts[0];
        folders.set(name, (folders.get(name) ?? 0) + 1);
        for (const t of g.notes[i].tags) if (t !== 'hub' && t.length > 2) tags.set(t, (tags.get(t) ?? 0) + 1);
      }
      const v = vaultOrder[votes.indexOf(Math.max(...votes))];
      const domFolder = [...folders].sort((a, b) => b[1] - a[1])[0];
      const tag = [...tags].sort((a, b) => b[1] - a[1])[0]?.[0];
      const topic = domFolder && domFolder[1] >= Math.max(2, members.length * 0.4) ? domFolder[0] : tag ?? t('geral');
      out.push({ index: c, label: topic, vault: v, size: members.length }); // um cofre só; o rótulo é o tema
    }
    out.sort((a, b) => vaultOrder.indexOf(a.vault) - vaultOrder.indexOf(b.vault) || b.size - a.size);
    // mantém o agrupamento corrente quando a lista é refeita (nascimento de nota, acesso)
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
    // a partir da visão geral, "próximo" é o primeiro e "anterior" é o último
    if (target === 'next') pos = pos < 0 ? 0 : (pos + 1) % list.length;
    else if (target === 'prev') pos = pos < 0 ? list.length - 1 : (pos - 1 + list.length) % list.length;
    if (pos < 0) return null;
    // sai da seleção e do foco antes de voar, senão o card fica aberto num neurônio fora de cena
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
    return info;
  }

  /** visão geral — sem seleção, sem agrupamento, câmera em casa. Sempre funciona. */
  overview() {
    this.clusterCursor = -1;
    if (this.selected !== null) this.select(null);
    else {
      this.setFocus(null);
      this.states.setState('idle');
      this.rig.flyTo(this.homeTarget(), this.baseDistance());
    }
    this.onCluster?.(null);
  }

  get currentCluster(): ClusterInfo | null {
    return this.clusterCursor >= 0 ? this.clusterNames[this.clusterCursor] ?? null : null;
  }

  isBorn(i: number): boolean {
    return (this.born?.[i] ?? 0) > 0.5;
  }

  private allowedNow(i: number): boolean {
    return this.born[i] > 0.5 && (!this.focusSet || this.focusSet.has(i));
  }

  /** Com foco, sinais só circulam entre a seleção e os vizinhos dela. */
  private setFocus(sel: number | null) {
    this.focusSet = sel === null ? null : new Set<number>([sel, ...this.graph.adj[sel].map((x) => x.to)]);
  }

  /** textura RGBA em ponto flutuante, com a altura que os dados pedirem */
  private makeTex(data: Float32Array, w: number): THREE.DataTexture {
    const t = new THREE.DataTexture(data, w, data.length / 4 / w, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  private dynData(texels: number): Float32Array {
    return new Float32Array(Math.max(1, Math.ceil(texels / SH.DYN_W)) * SH.DYN_W * 4);
  }

  private mat(key: string, vert: string, frag: string, extra: Record<string, THREE.IUniform> = {}, opts: Partial<THREE.ShaderMaterialParameters> = {}) {
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.ShaderMaterial({
        vertexShader: vert,
        fragmentShader: frag,
        uniforms: { ...this.uniforms, ...extra },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        ...opts,
      });
      this.mats.set(key, m);
    }
    return m;
  }

  /** Molde de tubo repetido pela GPU sobre cada curva do conjunto: (anel, cos, sen) + atributos por fibra. */
  private strandMesh(s: StrandSet, key: string, vert: string, frag: string, defines: Record<string, number>, side: THREE.Side): THREE.Mesh {
    const { segs, radial } = s;
    const ring = new Float32Array((segs + 1) * radial * 3);
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      for (let j = 0; j < radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        ring.set([i, Math.cos(a), Math.sin(a)], (i * radial + j) * 3);
        if (i === segs) continue;
        const k = (j + 1) % radial;
        const p = i * radial + j, q = i * radial + k, r = p + radial, t = q + radial;
        idx.push(p, q, r, q, t, r);
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(ring, 3));
    geo.setIndex(idx);
    geo.setAttribute('iA', new THREE.InstancedBufferAttribute(s.a, 4));
    geo.setAttribute('iB', new THREE.InstancedBufferAttribute(s.b, 4));
    if (s.c) geo.setAttribute('iC', new THREE.InstancedBufferAttribute(s.c, 4));
    geo.instanceCount = s.count;
    this.disposables.push(geo);
    return new THREE.Mesh(geo, this.mat(`${key}${segs}`, vert, frag, { uRings: { value: segs } }, { depthTest: true, side, defines }));
  }

  /** Esfera de triângulos quase iguais com vértices compartilhados: normais contínuas, sem facetas. */
  private bodyGeometry(n: number, detail: number): THREE.InstancedBufferGeometry {
    const ico = new THREE.IcosahedronGeometry(1, detail);
    const src = ico.getAttribute('position');
    const seen = new Map<string, number>();
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < src.count; i++) {
      const x = src.getX(i), y = src.getY(i), z = src.getZ(i);
      const k = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
      let v = seen.get(k);
      if (v === undefined) {
        seen.set(k, (v = pos.length / 3));
        pos.push(x, y, z);
      }
      idx.push(v);
    }
    ico.dispose();
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.instanceCount = n;
    return geo;
  }

  private add(mesh: THREE.Object3D, order: number, bloom: boolean) {
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    if (bloom) mesh.layers.enable(LAYER_BLOOM);
    this.group.add(mesh);
    return mesh;
  }

  private buildMeshes(b: NetworkBuild, organic: boolean) {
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
    this.add(new THREE.Mesh(nebGeo, this.mat('nebula', SH.NEBULA_VERT, SH.NEBULA_FRAG)), 0, false);

    const defines: Record<string, number> = organic ? { ORGANIC: 1 } : {};
    const tag = organic ? 'o' : 'c';

    // corpos celulares: esferas instanciadas, modeladas na GPU (membrana + braços na direção de dendritos e fibras)
    const somaGeo = this.bodyGeometry(n, n > 600 ? 4 : n > 200 ? 6 : 8);
    const occGeo = this.bodyGeometry(n, n > 600 ? 2 : 4); // só faz sombra num passe borrado: dispensa detalhe
    this.disposables.push(somaGeo, occGeo);
    const somaMat = this.mat(`soma-${tag}`, SH.SOMA_VERT, SH.SOMA_FRAG, { uBlack: { value: 0 } }, { blending: THREE.NormalBlending, premultipliedAlpha: true, depthWrite: true, depthTest: true, defines });
    this.add(new THREE.Mesh(somaGeo, somaMat), 1, false);
    // gêmeo preto: só existe no passe do bloom, para ocultar filamentos atrás dos corpos
    const occ = new THREE.Mesh(occGeo, this.mat(`sombra-${tag}`, SH.SOMA_VERT, SH.SOMA_FRAG, { uBlack: { value: 1 } }, { transparent: false, blending: THREE.NoBlending, depthWrite: true, defines }));
    occ.renderOrder = 1;
    occ.frustumCulled = false;
    occ.layers.set(LAYER_OCCLUDER);
    this.group.add(occ);

    // dendritos e filamentos
    // (os raminhos finos ficam fora do passe do brilho, onde não somam nada visível)
    b.tissue.dendrites.forEach((s, k) => this.add(this.strandMesh(s, `dendrito-${tag}`, SH.DENDRITE_VERT, SH.DENDRITE_FRAG, defines, THREE.FrontSide), 2, k === 0));
    this.filamentMats = [];
    for (const s of b.tissue.filaments) {
      const m = this.strandMesh(s, 'fibra', SH.FILAMENT_VERT, SH.FILAMENT_FRAG, {}, THREE.FrontSide);
      this.filamentMats.push(m.material as THREE.ShaderMaterial);
      this.add(m, 3, s.segs > 8);
    }

    // brilho do núcleo (billboard à frente de cada corpo)
    const glowGeo = new THREE.InstancedBufferGeometry();
    const gq = new THREE.PlaneGeometry(2, 2);
    glowGeo.index = gq.index;
    glowGeo.setAttribute('position', gq.getAttribute('position'));
    glowGeo.instanceCount = n;
    this.disposables.push(glowGeo, gq);
    this.add(new THREE.Mesh(glowGeo, this.mat('nucleo', SH.GLOW_VERT, SH.GLOW_FRAG, {}, { depthTest: true })), 5, true);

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
    this.add(new THREE.Mesh(this.pulseGeo, this.mat('pulso', SH.PULSE_VERT, SH.PULSE_FRAG, {}, { depthTest: true })), 6, true);

    // poeira flutuante
    const N = 1300;
    const dg = new THREE.BufferGeometry();
    const seeds = new Float32Array(N * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = this.rng.next();
    dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    dg.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.disposables.push(dg);
    const dustMat = this.mat('poeira', SH.DUST_VERT, SH.DUST_FRAG, { uExtent: { value: 1 }, uPx: { value: 3 } });
    dustMat.uniforms.uExtent.value = this.layoutRadius;
    this.dustMat = dustMat;
    this.add(new THREE.Points(dg, dustMat), 7, false);
  }

  private clearScene() {
    this.filamentMats = [];
    for (const o of [...this.group.children]) this.group.remove(o);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  // ───────────────────────── ciclo de vida ─────────────────────────

  prepare(renderer: THREE.WebGLRenderer) {
    this.backdrop.prepare(renderer);
  }

  setQuality(q: QualityTier) {
    this.detail = q.neuralDetail;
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
        this.states.setState('focus');
        this.setFocus(i);
        this.flyForSelection();
      } else {
        this.overview();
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

  select(i: number | null, opts: { fly?: boolean; silent?: boolean; stay?: boolean } = {}) {
    if (i !== null && (!this.graph?.notes[i] || !this.allowedNow(i))) return;
    if (i === this.selected) {
      if (i !== null) { this.flyForSelection(); this.onSelect?.(i); }
      return;
    }
    this.selected = i;
    if (i !== null) {
      // o agrupamento corrente acompanha o neurônio escolhido
      const ci = this.clusterNames.findIndex((c) => c.index === this.clusters.assign[i]);
      if (ci !== this.clusterCursor) { this.clusterCursor = ci; this.onCluster?.(this.currentCluster); }
      if (this.states.state === 'focus') this.setFocus(i);
      if (opts.fly !== false) this.flyForSelection();
      if (!opts.silent) {
        // um impulso curto mostra as relações imediatas da memória escolhida
        this.prop.fire(i, { amp: 0.95, hops: 1, branch: 1, speedMul: 1.1 });
      }
    } else {
      this.setFocus(null);
      if (this.states.state === 'focus') {
        this.states.setState('idle');
      }
      if (!opts.stay) this.rig.flyTo(this.homeTarget(), this.baseDistance());
    }
    this.onSelect?.(i);
  }

  private flyForSelection() {
    if (this.selected === null) return;
    this.rig.flyTo(this.restPos(this.selected), Math.min(17, this.focusDistance(this.selected)));
    if (this.motionReduced) { this.rig.target.copy(this.rig.goalTarget); this.rig.dist = this.rig.goalDist; }
  }

  /** Resultados da busca: o resto da rede esmaece. */
  setResults(indices: number[]) {
    this.resultSet.clear();
    for (const i of indices) if (this.allowedNow(i)) this.resultSet.add(i);
  }

  /** Neurônios que merecem rótulo na visão geral (os mais importantes). */
  get topNeurons(): readonly number[] {
    return this.hubs;
  }

  /** a aresta entre dois neurônios é inferida? */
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
      if (this.dim[i] > 0.8 || this.born[i] < 0.5) continue;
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

  // ───────────────────────── frame ─────────────────────────

  update(dt: number, t: number, ctx: FrameContext) {
    const s = ctx.settings.neural;
    this.clock = t;
    this.bloomSetting = s.bloom;
    if (!this.graph) return; // a primeira rede ainda está sendo calculada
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
    this.rig.update(dt, this.camera, dolly / Math.max(0.3, s.zoom), (this.selected !== null ? 0 : P.autoRot * anim * s.rotation));

    // disparos espontâneos (e modos)
    this.prop.speed = s.pulseSpeed * P.speed;
    this.prop.tailScale = s.tail;
    // 12 ramificações = sem limite (o Íris)
    const fan = num(s.maxFanout, 12);
    this.prop.maxFanout = fan >= 12 ? Infinity : Math.max(1, Math.round(fan));
    this.tickBirths(dt);
    // impulsos ambientes sobre as conexões reais (decorativos, sem criar nem apagar nada)
    if (this.ambient && !this.motionReduced) this.tickSpontaneous(dt, s, P);
    this.tickGrowth(dt);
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
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      this.neuronData[o] = Math.min(1.5, this.prop.act[i] + this.prop.recalled[i] * 0.35);
      this.neuronData[o + 1] = this.hl[i];
      this.neuronData[o + 2] = this.dim[i];
      this.neuronData[o + 3] = this.hov[i];
      this.neuronData[n * 4 + o] = this.born[i];
    }
    this.neuronTex.needsUpdate = true;
    if (E > 0) this.prop.writeEdgeTexture(this.edgeData, E);
    const row2 = E * 4 * 2;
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
    // ajustes ao vivo do painel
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
    // com a compensação de densidade inteira só a face da frente é desenhada
    const side = dc >= 0.999 ? THREE.FrontSide : THREE.DoubleSide;
    for (const m of this.filamentMats) {
      if (m.side === side) continue;
      m.side = side;
      m.needsUpdate = true;
    }
    this.backdrop.update(dt, s.background === 'nenhum' ? null : s.background, num(s.backgroundLevel, 1), ctx.pixelRatio);
    if (this.dustMat) this.dustMat.uniforms.uPx.value = (this.selected === null ? 1.2 : 0.65) * ctx.pixelRatio;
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
      }
      if (!this.allowedNow(src)) continue;
      // intensidade da propagação: mais ramos e mais saltos por cadeia
      this.prop.fire(src, { amp: P.amp, hops: Math.max(0, Math.round(P.hops * (0.4 + 0.6 * s.propagation))), branch: Math.min(1, P.branch * s.propagation), speedMul: 1 });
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
        for (let e = 0; e < this.graph.edges.length; e++) {
          const ed = this.graph.edges[e];
          if (!ed.birth || !ed.latent) continue;
          const other = ed.a === b.i ? ed.b : ed.b === b.i ? ed.a : -1;
          if (other < 0 || this.born[other] < 0.5) continue;
          if (this.grow.some((g) => g.edge === e)) continue;
          this.grow.push({ edge: e, t: -0.25 * Math.min(grown, 6) }); // escalonamento com teto
          grown++;
        }
        this.prop.act[b.i] = 1.2;
        this.nameClusters();
      }
    }
  }

  /** As ligações de uma nota recém-criada crescem como axônios até os vizinhos. */
  private tickGrowth(dt: number) {
    for (let i = this.grow.length - 1; i >= 0; i--) {
      const a = this.grow[i];
      a.t += dt / 1.6;
      if (a.t < 0) continue;
      const k = clamp(a.t);
      this.growth[a.edge] = easeInOutCubic(k) * GROWN;
      if (k < 1) continue;
      this.grow.splice(i, 1);
      const ed = this.graph.edges[a.edge];
      ed.latent = false;
      this.graph.adj[ed.a].push({ to: ed.b, edge: a.edge });
      this.graph.adj[ed.b].push({ to: ed.a, edge: a.edge });
      this.prop.fire(ed.b, { amp: 1, hops: 2, branch: 0.8, speedMul: 1.1 });
    }
  }

  private computeGoals() {
    const g = this.graph;
    const n = g.notes.length;
    const E = g.edges.length;
    const sel = this.selected;
    const focus = sel !== null;
    const search = this.resultSet.size > 0;
    this.dimGoal.fill(0);
    this.hlGoal.fill(0);
    for (let e = 0; e < E; e++) {
      this.edgeDimGoal[e] = 0;
      this.edgeHlGoal[e] = 0;
    }
    const nbSet = new Set<number>();
    if (sel !== null) for (const x of g.adj[sel]) nbSet.add(x.to);

    for (let i = 0; i < n; i++) {
      let d = 0;
      if (focus) d = i === sel || nbSet.has(i) ? 0 : 0.94;
      else if (search) d = this.resultSet.has(i) ? 0 : 0.8;
      this.dimGoal[i] = d;
      if (this.resultSet.has(i)) this.hlGoal[i] = 0.55;
      if (this.prop.recalled[i] > 0.05) this.hlGoal[i] = Math.max(this.hlGoal[i], this.prop.recalled[i] * 0.8);
    }
    if (sel !== null) {
      this.hlGoal[sel] = 1;
      for (const j of nbSet) this.hlGoal[j] = Math.max(this.hlGoal[j], 0.5);
    }
    for (let e = 0; e < E; e++) {
      const { a, b } = g.edges[e];
      let d = Math.max(this.dimGoal[a], this.dimGoal[b]);
      let h = 0;
      if (sel !== null && (a === sel || b === sel)) {
        h = 1;
        d = 0;
      } else if (focus) {
        d = nbSet.has(a) && nbSet.has(b) ? 0.55 : 0.98;
      }
      if (search && this.resultSet.has(a) && this.resultSet.has(b)) h = Math.max(h, 0.7);
      // conexão inferida fica mais apagada que a confirmada, salvo quando ligada à seleção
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
    const samples = this.edgeSamples;
    const dir = this.pulseDir.array as Float32Array;
    // no v0.1 o filamentGlow que chegava aqui já vinha multiplicado pelo fator global de densidade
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
      // direção do movimento (cauda do cometa)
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
      if (c >= MAX_PULSES) continue;
      const u = clamp(this.growth[a.edge] / GROWN);
      const f = u * S;
      const k0 = Math.min(S - 1, Math.floor(f));
      const fr = f - k0;
      const o0 = (a.edge * (S + 1) + k0) * 3;
      const o1 = o0 + 3;
      pos[c * 3] = samples[o0] + (samples[o1] - samples[o0]) * fr;
      pos[c * 3 + 1] = samples[o0 + 1] + (samples[o1 + 1] - samples[o0 + 1]) * fr;
      pos[c * 3 + 2] = samples[o0 + 2] + (samples[o1 + 2] - samples[o0 + 2]) * fr;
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
    this.disposed = true;
    this.backdrop.dispose();
    this.clearScene();
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }
}
