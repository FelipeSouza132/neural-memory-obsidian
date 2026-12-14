import type { GraphData } from '../neural/graph';
import { Rng } from '../math/rng';

export interface Pulse {
  alive: boolean;
  edge: number;
  /** +1: a→b, −1: b→a */
  dir: 1 | -1;
  /** progresso 0‥1 a partir do neurônio de origem */
  p: number;
  /** velocidade em unidades de mundo / s */
  speed: number;
  amp: number;
  hops: number;
  branch: number;
  from: number;
  to: number;
}

export interface FireOptions {
  amp?: number;
  hops?: number;
  branch?: number;
  speedMul?: number;
  /** aresta a ignorar (a de chegada) */
  exclude?: number;
  delay?: number;
}

interface Scheduled {
  at: number;
  neuron: number;
  opts: Required<Omit<FireOptions, 'delay'>>;
}

export const MAX_PULSES = 640;
const BASE_SPEED = 3.4;
const ARRIVE_DECAY = 0.74;

/**
 * SignalPropagationEngine — propagação de sinais num grafo.
 *
 * Um neurônio que dispara emite impulsos pelos filamentos; ao chegar, o neurônio de destino
 * ativa (núcleo acende), entra em período refratário e — se ainda houver "saltos" — repassa o
 * sinal aos vizinhos, com amplitude atenuada. É isso que forma as reações em cadeia.
 * Não conhece Three.js: só estados numéricos que o motor visual lê.
 */
export class SignalPropagationEngine {
  readonly pulses: Pulse[] = [];
  readonly act: Float32Array;
  readonly refractory: Float32Array;
  readonly edgeGlow: Float32Array;
  /** vestígio de "memória recuperada": decai devagar, usado no modo Recall */
  readonly recalled: Float32Array;
  speed = 1;
  /** comprimento das caudas (Procedural Lab) */
  tailScale = 1;
  /** NM: no máximo quantos vizinhos cada disparo acende (Infinity = sem limite, como no Íris) */
  maxFanout = Infinity;
  /** filtro opcional (modo Focus): só neurônios permitidos participam */
  allowed: ((i: number) => boolean) | null = null;
  onArrive?: (neuron: number, amp: number, via: number) => void;
  onEmit?: (neuron: number) => void;
  alive = 0;
  firedCount = 0;
  private queue: Scheduled[] = [];
  private clock = 0;
  private rng: Rng;
  private edgeLen: Float32Array;
  private g: GraphData;

  constructor(graph: GraphData, edgeLen: Float32Array, seed = 3) {
    this.g = graph;
    this.edgeLen = edgeLen;
    this.act = new Float32Array(graph.notes.length);
    this.refractory = new Float32Array(graph.notes.length);
    this.recalled = new Float32Array(graph.notes.length);
    this.edgeGlow = new Float32Array(graph.edges.length);
    this.rng = new Rng(seed);
    for (let i = 0; i < MAX_PULSES; i++) {
      this.pulses.push({ alive: false, edge: 0, dir: 1, p: 0, speed: 1, amp: 0, hops: 0, branch: 0, from: 0, to: 0 });
    }
  }

  /** Atualiza referência quando a lista de arestas muda (aprendizado). */
  resizeEdges(edgeLen: Float32Array) {
    this.edgeLen = edgeLen;
  }

  reset() {
    this.act.fill(0);
    this.refractory.fill(0);
    this.recalled.fill(0);
    this.edgeGlow.fill(0);
    this.queue.length = 0;
    for (const p of this.pulses) p.alive = false;
    this.alive = 0;
  }

  private spawn(edge: number, from: number, to: number, o: Required<Omit<FireOptions, 'delay'>>): boolean {
    const e = this.g.edges[edge];
    for (let i = 0; i < MAX_PULSES; i++) {
      const p = this.pulses[i];
      if (p.alive) continue;
      p.alive = true;
      p.edge = edge;
      p.dir = e.a === from ? 1 : -1;
      p.p = 0;
      p.speed = BASE_SPEED * o.speedMul * (0.88 + this.rng.next() * 0.24);
      p.amp = o.amp;
      p.hops = o.hops;
      p.branch = o.branch;
      p.from = from;
      p.to = to;
      this.edgeGlow[edge] = Math.max(this.edgeGlow[edge], o.amp);
      return true;
    }
    return false;
  }

  /** Dispara um neurônio: acende o núcleo e emite impulsos nas conexões ativas. */
  fire(neuron: number, opts: FireOptions = {}) {
    const o: Required<Omit<FireOptions, 'delay'>> = {
      amp: opts.amp ?? 1,
      hops: opts.hops ?? 3,
      branch: opts.branch ?? 0.85,
      speedMul: opts.speedMul ?? 1,
      exclude: opts.exclude ?? -1,
    };
    if (opts.delay && opts.delay > 0) {
      this.queue.push({ at: this.clock + opts.delay, neuron, opts: o });
      return;
    }
    this.act[neuron] = Math.min(1.8, this.act[neuron] + o.amp);
    this.refractory[neuron] = 0.45;
    this.firedCount++;
    this.onEmit?.(neuron);
    const nb = this.g.adj[neuron];
    let emitted = 0;
    const order = nb.map((_, i) => i);
    const limit = this.maxFanout;
    if (nb.length > limit) {
      // NM: com teto, os vizinhos são sorteados sem reposição com peso pela força da relação (Efraimidis–Spirakis)
      const key = new Float32Array(nb.length);
      for (let i = 0; i < nb.length; i++) key[i] = Math.pow(Math.max(this.rng.next(), 1e-6), 1 / Math.max(0.2, this.g.edges[nb[i].edge].w));
      order.sort((a, b) => key[b] - key[a]);
    } else this.rng.shuffle(order);
    for (const k of order) {
      if (emitted >= limit) break;
      const { to, edge } = nb[k];
      if (edge === o.exclude) continue;
      if (this.allowed && !this.allowed(to)) continue;
      const w = this.g.edges[edge].w;
      if (this.rng.next() < Math.min(1, o.branch * (0.65 + 0.35 * w)) || (emitted === 0 && k === order[order.length - 1])) {
        if (this.spawn(edge, neuron, to, o)) emitted++;
      }
    }
  }

  update(dt: number) {
    this.clock += dt;
    // fila de disparos atrasados (disparo em cadeia com latência sináptica)
    if (this.queue.length) {
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const s = this.queue[i];
        if (s.at <= this.clock) {
          this.queue.splice(i, 1);
          this.fire(s.neuron, s.opts);
        }
      }
    }
    const decayAct = Math.exp(-dt * 2.2);
    const decayRec = Math.exp(-dt * 0.18);
    const decayGlow = Math.exp(-dt * 0.8);
    for (let i = 0; i < this.act.length; i++) {
      this.act[i] *= decayAct;
      if (this.refractory[i] > 0) this.refractory[i] = Math.max(0, this.refractory[i] - dt);
      this.recalled[i] *= decayRec;
    }
    for (let e = 0; e < this.edgeGlow.length; e++) this.edgeGlow[e] *= decayGlow;

    let alive = 0;
    for (let i = 0; i < MAX_PULSES; i++) {
      const p = this.pulses[i];
      if (!p.alive) continue;
      const len = Math.max(0.2, this.edgeLen[p.edge]);
      p.p += (p.speed * this.speed * dt) / len;
      if (p.p >= 1) {
        p.alive = false;
        this.arrive(p);
        continue;
      }
      alive++;
    }
    this.alive = alive;
  }

  private arrive(p: Pulse) {
    const t = p.to;
    this.act[t] = Math.min(1.8, this.act[t] + p.amp);
    this.onArrive?.(t, p.amp, p.edge);
    if (this.refractory[t] > 0 || p.hops <= 0) return;
    this.refractory[t] = 0.5;
    this.fire(t, {
      amp: p.amp * ARRIVE_DECAY,
      hops: p.hops - 1,
      branch: p.branch,
      speedMul: p.speed / BASE_SPEED,
      exclude: p.edge,
      delay: 0.05 + this.rng.next() * 0.08,
    });
  }

  /** Escreve slots de impulso (linhas 0 e 1) e o brilho residual (linha 2, canal x) na textura de arestas. */
  writeEdgeTexture(data: Float32Array, edgeCount: number) {
    const rowStride = edgeCount * 4;
    data.fill(0, 0, rowStride * 2);
    const used = new Uint8Array(edgeCount);
    for (let i = 0; i < MAX_PULSES; i++) {
      const p = this.pulses[i];
      if (!p.alive || p.edge >= edgeCount) continue;
      const slot = used[p.edge]++;
      if (slot > 1) continue;
      const u = p.dir > 0 ? p.p : 1 - p.p;
      const len = Math.max(0.2, this.edgeLen[p.edge]);
      const tail = Math.min(0.92, Math.max(0.08, (2.4 * this.tailScale) / len));
      const o = slot * rowStride + p.edge * 4;
      data[o] = u;
      data[o + 1] = tail;
      data[o + 2] = p.amp;
      data[o + 3] = p.dir;
    }
    for (let e = 0; e < edgeCount; e++) data[2 * rowStride + e * 4] = Math.min(1.2, this.edgeGlow[e]);
  }
}
