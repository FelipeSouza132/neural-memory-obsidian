import * as THREE from 'three';
import { Input } from './Input';
import { QualityManager, TIERS } from './Quality';
import { LAYER_BLOOM, LAYER_OCCLUDER, type EngineSettings, type FrameContext, type QualityMode, type SceneEngine } from './types';

THREE.ColorManagement.enabled = false; // pipeline display-referred: cores do Design System entram "como são"

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Downsample 13-tap (Call of Duty: Advanced Warfare). Na primeira etapa usa média de Karis contra fireflies. */
const DOWN_FRAG = /* glsl */ `
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uKaris;
uniform vec2 uThresh; // limiar suave do bloom (limiar, joelho); 0 = sem limiar, como no Íris
varying vec2 vUv;
vec3 s(vec2 o){ return texture2D(uTex, vUv + o * uTexel).rgb; }
float kw(vec3 c){ return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
void main(){
  vec3 a=s(vec2(-2., 2.)), b=s(vec2(0., 2.)), c=s(vec2(2., 2.));
  vec3 d=s(vec2(-2., 0.)), e=s(vec2(0., 0.)), f=s(vec2(2., 0.));
  vec3 g=s(vec2(-2.,-2.)), h=s(vec2(0.,-2.)), i=s(vec2(2.,-2.));
  vec3 j=s(vec2(-1., 1.)), k=s(vec2(1., 1.)), l=s(vec2(-1.,-1.)), m=s(vec2(1.,-1.));
  vec3 o;
  if (uKaris > 0.5) {
    vec3 g0 = (a+b+d+e)*0.25, g1 = (b+c+e+f)*0.25, g2 = (d+e+g+h)*0.25, g3 = (e+f+h+i)*0.25, g4 = (j+k+l+m)*0.25;
    o = g0*kw(g0)*0.125 + g1*kw(g1)*0.125 + g2*kw(g2)*0.125 + g3*kw(g3)*0.125 + g4*kw(g4)*0.5;
    o /= max(kw(g0)*0.125 + kw(g1)*0.125 + kw(g2)*0.125 + kw(g3)*0.125 + kw(g4)*0.5, 1e-5);
    if (uThresh.x > 0.0) {
      // o brilho de repouso somado (névoa) fica abaixo do limiar; núcleos e pulsos passam
      float br = max(o.r, max(o.g, o.b));
      float sq = clamp(br - uThresh.x + uThresh.y, 0.0, 2.0 * uThresh.y);
      sq = sq * sq / (4.0 * uThresh.y + 1e-5);
      o *= max(sq, br - uThresh.x) / max(br, 1e-5);
    }
  } else {
    o = e*0.125 + (a+c+g+i)*0.03125 + (b+d+f+h)*0.0625 + (j+k+l+m)*0.125;
  }
  gl_FragColor = vec4(o, 1.0);
}
`;

/** Upsample com filtro tenda 3x3, somando o nível correspondente do downsample. */
const UP_FRAG = /* glsl */ `
uniform sampler2D uLow; uniform sampler2D uHigh; uniform vec2 uTexel; uniform float uRadius;
uniform float uLowW, uHighW; // peso de cada nível (raio do bloom); 1 e 1 = Íris
varying vec2 vUv;
vec3 s(vec2 o){ return texture2D(uLow, vUv + o * uTexel * uRadius).rgb; }
void main(){
  vec3 t = s(vec2(-1.,1.)) + s(vec2(0.,1.))*2. + s(vec2(1.,1.))
         + s(vec2(-1.,0.))*2. + s(vec2(0.,0.))*4. + s(vec2(1.,0.))*2.
         + s(vec2(-1.,-1.)) + s(vec2(0.,-1.))*2. + s(vec2(1.,-1.));
  gl_FragColor = vec4(t / 16.0 * uLowW + texture2D(uHigh, vUv).rgb * uHighW, 1.0);
}
`;

/**
 * Composição final: cena + bloom seletivo, mapeamento de tons que preserva matiz
 * e trava o núcleo quente em ouro pálido (nunca branco/azul: a paleta é laranja → dourado).
 */
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D uScene; uniform sampler2D uBloom;
uniform float uBloomStrength, uExposure, uFade, uTime, uGrain, uVignette, uWhiteLock;
uniform vec2 uRes;
varying vec2 vUv;
void main(){
  vec3 col = texture2D(uScene, vUv).rgb + texture2D(uBloom, vUv).rgb * uBloomStrength;
  col *= uExposure;
  float l = max(col.r, max(col.g, col.b));
  float tm = 1.0 - exp(-l * 1.2);
  col = col / max(l, 1e-4) * tm;
  float hot = smoothstep(0.7, 1.0, tm);
  col = mix(col, vec3(1.0, 0.8, 0.4) * tm, hot * uWhiteLock); // 0,5 = Íris
  // rampa quente: tons escuros viram brasa (laranja-avermelhado), claros viram âmbar e ouro — a paleta nunca sai da família
  float wl = smoothstep(0.02, 0.6, tm);
  col.g *= mix(0.52, 1.0, wl);
  col.b *= mix(0.28, 1.0, wl);
  col.b = min(col.b, col.g * 0.7);
  vec2 q = vUv - 0.5; q.x *= uRes.x / uRes.y;
  col *= 1.0 - uVignette * smoothstep(0.38, 1.1, length(q));
  float g = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 91.7, vec2(12.9898, 78.233))) * 43758.5453);
  col += (g - 0.5) * uGrain;
  col *= uFade;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

interface TargetConfig {
  type: THREE.TextureDataType;
  msaa: number;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly input: Input;
  readonly quality: QualityManager;
  /** uniform compartilhado por todos os materiais emissivos: 1 no passe do bloom */
  readonly bloomPass = { value: 0 };
  time = 0;
  paused = false;

  private sceneRT!: THREE.WebGLRenderTarget;
  private down: THREE.WebGLRenderTarget[] = [];
  private up: THREE.WebGLRenderTarget[] = [];
  private fsScene = new THREE.Scene();
  private fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private fsMesh: THREE.Mesh;
  private downMat: THREE.ShaderMaterial;
  private upMat: THREE.ShaderMaterial;
  private compMat: THREE.ShaderMaterial;
  private blackTex: THREE.DataTexture;
  private cfg: TargetConfig = { type: THREE.UnsignedByteType, msaa: 0 };
  private engines = new Map<string, SceneEngine>();
  private active: SceneEngine | null = null;
  private pending: SceneEngine | null = null;
  private fade = 0;
  private fadeGoal = 1;
  private w = 1;
  private h = 1;
  private last = 0;
  private raf = 0;
  private frameCount = 0;
  private ctx: FrameContext;
  private resizeObs: ResizeObserver;
  private lost = false;
  /** deslocamento da imagem (px CSS) para abrir espaço a gavetas e painéis; suavizado a cada quadro */
  private shiftGoal = { x: 0, y: 0 };
  private shift = { x: 0, y: 0 };
  onFrame?: (dt: number) => void;
  /** teto de quadros por segundo (0 = sem teto) */
  private maxFpsValue = 30;
  get maxFps(): number { return this.maxFpsValue; }
  set maxFps(v: number) { this.maxFpsValue = v; this.quality.targetFps = v > 0 ? Math.min(60, v) : 60; }
  /** contexto WebGL recuperado — quem hospeda recria o Stage (no Íris recarregava a página) */
  onContextRestored?: () => void;
  /** estatísticas do último quadro desenhado */
  readonly frameStats = { calls: 0, triangles: 0, points: 0 };
  private lastMode: QualityMode | null = null;

  /** 'auto' = qualidade adaptativa; um nível fixo desliga a adaptação. */
  private applyQualityMode(mode: QualityMode) {
    if (mode === this.lastMode) return;
    this.lastMode = mode;
    if (mode === 'auto') {
      this.quality.auto = true;
      return;
    }
    this.quality.auto = false;
    const level = { ultra: 0, high: 1, medium: 2, low: 3 }[mode];
    this.quality.setLevel(level);
  }

  constructor(readonly canvas: HTMLCanvasElement, private getSettings: () => EngineSettings, startLevel: number) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      stencil: false,
      depth: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.autoClear = true;
    this.quality = new QualityManager(startLevel);
    this.quality.targetFps = this.maxFpsValue;
    this.input = new Input(canvas);
    this.cfg = this.detectTargetConfig();

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    const base = { depthTest: false, depthWrite: false, blending: THREE.NoBlending } as const;
    this.downMat = new THREE.ShaderMaterial({
      ...base,
      vertexShader: FS_VERT,
      fragmentShader: DOWN_FRAG,
      uniforms: { uTex: { value: null }, uTexel: { value: new THREE.Vector2() }, uKaris: { value: 0 }, uThresh: { value: new THREE.Vector2() } },
    });
    this.upMat = new THREE.ShaderMaterial({
      ...base,
      vertexShader: FS_VERT,
      fragmentShader: UP_FRAG,
      uniforms: {
        uLow: { value: null },
        uHigh: { value: null },
        uTexel: { value: new THREE.Vector2() },
        uRadius: { value: 1 },
        uLowW: { value: 1 },
        uHighW: { value: 1 },
      },
    });
    this.blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    this.blackTex.needsUpdate = true;
    this.compMat = new THREE.ShaderMaterial({
      ...base,
      vertexShader: FS_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        uScene: { value: null },
        uBloom: { value: this.blackTex },
        uBloomStrength: { value: 0 },
        uExposure: { value: 0.9 },
        uFade: { value: 0 },
        uTime: { value: 0 },
        uGrain: { value: 0.012 },
        uVignette: { value: 0.55 },
        uWhiteLock: { value: 0.5 },
        uRes: { value: new THREE.Vector2(1, 1) },
      },
    });
    this.fsMesh = new THREE.Mesh(geo, this.downMat);
    this.fsMesh.frustumCulled = false;
    this.fsScene.add(this.fsMesh);

    this.ctx = {
      quality: this.quality.tier,
      settings: getSettings(),
      pointer: this.input.pointer,
      width: 1,
      height: 1,
      pixelRatio: 1,
      bloomPass: this.bloomPass,
    };

    this.quality.onChange = (tier) => {
      this.applyQuality(tier);
    };
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(canvas);
    canvas.addEventListener('webglcontextlost', this.onLost as EventListener);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.resize();
  }

  // ───────────────────────── capacidades / probes ─────────────────────────

  /** Escolhe o melhor formato de alvo que o dispositivo realmente renderiza (Safari/iOS incluído). */
  private detectTargetConfig(): TargetConfig {
    const wantMsaa = this.quality.tier.msaa;
    const ladder: TargetConfig[] = [
      { type: THREE.HalfFloatType, msaa: wantMsaa },
      { type: THREE.HalfFloatType, msaa: 0 },
      { type: THREE.UnsignedByteType, msaa: wantMsaa },
      { type: THREE.UnsignedByteType, msaa: 0 },
    ];
    for (const c of ladder) if (this.probe(c.type, c.msaa)) return c;
    return { type: THREE.UnsignedByteType, msaa: 0 };
  }

  private probe(type: THREE.TextureDataType, samples: number): boolean {
    const gl = this.renderer.getContext();
    const rt = new THREE.WebGLRenderTarget(16, 16, { type, samples, depthBuffer: true, format: THREE.RGBAFormat });
    let ok = false;
    try {
      this.renderer.setRenderTarget(rt);
      this.renderer.clear();
      ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR;
    } catch {
      ok = false;
    }
    this.renderer.setRenderTarget(null);
    rt.dispose();
    return ok;
  }

  // ───────────────────────── alvos de render ─────────────────────────

  private rebuildTargets() {
    this.sceneRT?.dispose();
    this.down.forEach((t) => t.dispose());
    this.up.forEach((t) => t.dispose());
    this.down = [];
    this.up = [];
    const tier = this.quality.tier;
    const msaa = Math.min(this.cfg.msaa, tier.msaa);
    const bw = this.canvas.width;
    const bh = this.canvas.height;
    this.sceneRT = new THREE.WebGLRenderTarget(bw, bh, {
      type: this.cfg.type,
      samples: msaa,
      depthBuffer: true,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    const mk = (w: number, h: number) =>
      new THREE.WebGLRenderTarget(Math.max(2, w), Math.max(2, h), {
        type: this.cfg.type,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
    // o nível 0 precisa de profundidade: é nele que o passe seletivo é desenhado
    const w0 = Math.floor(bw * tier.bloomScale);
    const h0 = Math.floor(bh * tier.bloomScale);
    this.down.push(
      new THREE.WebGLRenderTarget(Math.max(2, w0), Math.max(2, h0), {
        type: this.cfg.type,
        depthBuffer: true,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      }),
    );
    for (let i = 1; i <= tier.bloomMips; i++) {
      this.down.push(mk(Math.floor(w0 / 2 ** i), Math.floor(h0 / 2 ** i)));
    }
    for (let i = 0; i < tier.bloomMips; i++) {
      this.up.push(mk(Math.floor(w0 / 2 ** i), Math.floor(h0 / 2 ** i)));
    }
  }

  private applyQuality(tier: (typeof TIERS)[number]) {
    this.ctx.quality = tier;
    this.cfg = { type: this.cfg.type, msaa: this.probeMsaa(tier.msaa) };
    this.resize(true);
    for (const e of this.engines.values()) e.setQuality(tier);
  }

  private probeMsaa(want: number): number {
    if (want === 0) return 0;
    return this.probe(this.cfg.type, want) ? want : 0;
  }

  resize(force = false) {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality.tier.dprCap);
    const bw = Math.max(2, Math.floor(cssW * dpr));
    const bh = Math.max(2, Math.floor(cssH * dpr));
    if (!force && bw === this.w && bh === this.h && this.sceneRT) return;
    this.w = bw;
    this.h = bh;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cssW, cssH, false);
    this.rebuildTargets();
    this.compMat.uniforms.uRes.value.set(bw, bh);
    this.ctx.width = cssW;
    this.ctx.pixelRatio = dpr;
    this.ctx.height = cssH;
    this.input.refreshRect();
    for (const e of this.engines.values()) e.resize(cssW, cssH);
  }

  // ───────────────────────── motores ─────────────────────────

  /** Desloca a imagem renderizada (sx > 0: para a direita; sy > 0: para cima) sem mexer nos motores. */
  setViewShift(sx: number, sy: number, immediate = false) {
    this.shiftGoal.x = sx;
    this.shiftGoal.y = sy;
    if (immediate) { this.shift.x = sx; this.shift.y = sy; }
  }

  register(engine: SceneEngine) {
    this.engines.set(engine.id, engine);
    engine.setQuality(this.quality.tier);
    engine.resize(this.ctx.width, this.ctx.height);
  }

  get activeEngine(): SceneEngine | null {
    return this.active;
  }

  /** Troca de tela com fade contínuo (sem corte): sai o atual, entra o novo. */
  setEngine(id: string, instant = false) {
    const next = this.engines.get(id);
    if (!next || next === this.active) return;
    if (!this.active || instant) {
      this.swap(next);
      this.fade = instant ? 1 : 0;
      this.fadeGoal = 1;
      return;
    }
    this.pending = next;
    this.fadeGoal = 0;
  }

  private swap(next: SceneEngine) {
    this.active?.deactivate();
    this.active = next;
    this.input.onDragStart = this.input.onDrag = this.input.onDragEnd = undefined;
    this.input.onTap = this.input.onDoubleTap = this.input.onPinch = this.input.onWheel = this.input.onHover = undefined;
    next.activate(this.input);
  }

  /**
   * Compila os shaders antes do primeiro quadro, sem travar a página: o navegador compila em paralelo e a
   * promessa só resolve quando tudo está pronto. Cada material é compilado para o alvo em que vai desenhar.
   */
  async warm(): Promise<void> {
    const r = this.renderer;
    const jobs: Promise<unknown>[] = [];
    if (this.active) {
      r.setRenderTarget(this.sceneRT);
      jobs.push(r.compileAsync(this.active.scene, this.active.camera));
    }
    for (const [m, target] of [[this.downMat, this.down[0]], [this.upMat, this.down[0]], [this.compMat, null]] as const) {
      this.fsMesh.material = m;
      r.setRenderTarget(target);
      jobs.push(r.compileAsync(this.fsScene, this.fsCam));
    }
    r.setRenderTarget(null);
    await Promise.all(jobs);
  }

  // ───────────────────────── loop ─────────────────────────

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      if (this.paused || this.lost) {
        this.last = now;
        return;
      }
      // limite de FPS configurável (economia de bateria); 1 ms de folga para o jitter do vsync
      if (this.maxFps > 0 && now - this.last < 1000 / this.maxFps - 1) return;
      const dt = Math.min(0.05, Math.max(0.0001, (now - this.last) / 1000));
      this.last = now;
      this.step(dt, true);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Avança a simulação por dt; `render=false` permite avançar o tempo sem desenhar (testes/capturas). */
  step(dt: number, render: boolean) {
    this.time += dt;
    const settings = this.getSettings();
    this.ctx.settings = settings;
    this.applyQualityMode(settings.quality);
    // fade
    const rate = this.fadeGoal > this.fade ? 2.2 : 5;
    this.fade += Math.sign(this.fadeGoal - this.fade) * Math.min(Math.abs(this.fadeGoal - this.fade), rate * dt);
    if (this.fade <= 0.001 && this.pending) {
      this.swap(this.pending);
      this.pending = null;
      this.fadeGoal = 1;
    }
    const eng = this.active;
    if (!eng) return;
    eng.update(dt, this.time, this.ctx);
    const k = 1 - Math.exp(-dt * 6);
    this.shift.x += (this.shiftGoal.x - this.shift.x) * k;
    this.shift.y += (this.shiftGoal.y - this.shift.y) * k;
    if (Math.abs(this.shift.x) > 0.3 || Math.abs(this.shift.y) > 0.3) {
      eng.camera.setViewOffset(this.ctx.width, this.ctx.height, -this.shift.x, this.shift.y, this.ctx.width, this.ctx.height);
    } else if (eng.camera.view) eng.camera.clearViewOffset();
    this.onFrame?.(dt);
    if (!render) return;
    this.renderEngine(eng, settings);
    this.frameCount++;
    if (this.frameCount > 120) this.quality.sample(dt);
  }

  /** pesos por nível do bloom. Raio 0,75 = todos 1 (Íris); acima alarga o halo, abaixo concentra. Média sempre 1. */
  private bloomWeights(radius: number, levels: number): number[] {
    const k = (radius - 0.75) / 0.25;
    const w: number[] = [];
    for (let i = 0; i <= levels; i++) w.push(k === 0 ? 1 : Math.pow(2, k * 1.6 * (i / Math.max(1, levels) - 0.5)));
    const mean = w.reduce((a, b) => a + b, 0) / w.length;
    return k === 0 ? w : w.map((x) => x / mean);
  }

  private renderEngine(e: SceneEngine, s: EngineSettings) {
    const r = this.renderer;
    r.info.autoReset = false;
    r.info.reset();
    e.prepare?.(r);
    const cam = e.camera;
    const tier = this.quality.tier;
    const strength = e.bloomBoost;
    const bloomOn = strength > 0.01 && tier.bloomMips > 0 && this.down.length > 1;

    cam.layers.set(0);
    cam.layers.enable(LAYER_BLOOM);
    r.setRenderTarget(this.sceneRT);
    r.setClearColor(0x000000, 1);
    r.clear();
    r.render(e.scene, cam);

    let bloomTex: THREE.Texture = this.blackTex;
    if (bloomOn) {
      // 1) passe seletivo: só o que está em LAYER_BLOOM (+ oclusores pretos)
      this.bloomPass.value = 1;
      cam.layers.set(LAYER_BLOOM);
      cam.layers.enable(LAYER_OCCLUDER);
      r.setRenderTarget(this.down[0]);
      r.clear();
      r.render(e.scene, cam);
      this.bloomPass.value = 0;
      cam.layers.set(0);
      cam.layers.enable(LAYER_BLOOM);

      // 2) cadeia de downsample
      const ns = s.neural;
      const th = Math.max(0, ns?.bloomThreshold ?? 0) * 0.5;
      this.downMat.uniforms.uThresh.value.set(th, th * 0.5);
      this.fsMesh.material = this.downMat;
      for (let i = 1; i < this.down.length; i++) {
        const src = this.down[i - 1];
        this.downMat.uniforms.uTex.value = src.texture;
        this.downMat.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        this.downMat.uniforms.uKaris.value = i === 1 ? 1 : 0;
        r.setRenderTarget(this.down[i]);
        r.render(this.fsScene, this.fsCam);
      }
      // 3) upsample progressivo
      this.fsMesh.material = this.upMat;
      let low: THREE.WebGLRenderTarget = this.down[this.down.length - 1];
      const bw = this.bloomWeights(ns?.bloomRadius ?? 0.75, this.up.length);
      for (let i = this.up.length - 1; i >= 0; i--) {
        this.upMat.uniforms.uLow.value = low.texture;
        this.upMat.uniforms.uHigh.value = this.down[i].texture;
        this.upMat.uniforms.uTexel.value.set(1 / low.width, 1 / low.height);
        this.upMat.uniforms.uRadius.value = 1.0;
        this.upMat.uniforms.uLowW.value = i === this.up.length - 1 ? bw[this.up.length] : 1;
        this.upMat.uniforms.uHighW.value = bw[i];
        r.setRenderTarget(this.up[i]);
        r.render(this.fsScene, this.fsCam);
        low = this.up[i];
      }
      bloomTex = low.texture;
    }

    // 4) composição
    const u = this.compMat.uniforms;
    u.uScene.value = this.sceneRT.texture;
    u.uBloom.value = bloomTex;
    u.uBloomStrength.value = bloomOn ? 0.62 * strength : 0;
    // exposição, vinheta e puxada para o ouro vêm dos ajustes (0,9 / 0,55 / 0,5 = Íris)
    u.uExposure.value = s.neural?.exposure ?? 0.9;
    u.uVignette.value = s.neural?.vignette ?? 0.55;
    u.uWhiteLock.value = s.neural?.whiteLock ?? 0.5;
    u.uFade.value = this.fade * this.fade * (3 - 2 * this.fade);
    u.uTime.value = this.time;
    this.fsMesh.material = this.compMat;
    r.setRenderTarget(null);
    r.render(this.fsScene, this.fsCam);
    this.frameStats.calls = r.info.render.calls;
    this.frameStats.triangles = r.info.render.triangles;
    this.frameStats.points = r.info.render.points;
  }

  // ───────────────────────── ciclo de vida ─────────────────────────

  private onVisibility = () => {
    this.paused = document.hidden;
  };
  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };
  private onRestored = () => {
    // dentro do Obsidian não se recarrega a página; a view recria o Stage
    this.onContextRestored?.();
  };

  dispose() {
    this.stop();
    this.resizeObs.disconnect();
    this.input.dispose();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('webglcontextlost', this.onLost as EventListener);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    for (const e of this.engines.values()) e.dispose();
    this.sceneRT?.dispose();
    this.down.forEach((t) => t.dispose());
    this.up.forEach((t) => t.dispose());
    this.renderer.dispose();
  }
}
