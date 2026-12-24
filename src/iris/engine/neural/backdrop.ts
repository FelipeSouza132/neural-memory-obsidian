import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/chunks';

/**
 * Fundo em volta da rede. O desenho procedural é caro, então roda uma vez só, para um cubo de 6 faces;
 * a cada quadro a tela lê duas camadas desse cubo, girando devagar em sentidos opostos.
 * Nada aqui segura a janela: o shader compila em paralelo e as faces saem uma por quadro.
 */
export type BackdropKind = 'tecido' | 'nebulosa';

/** Lado de cada face. O fundo é visto desfocado, então mais que isso não apareceria. */
const SIZE = 512;
/** Brilho de cada desenho com a intensidade em 100%: apagado o bastante para os neurônios ficarem na frente. */
const GAIN: Record<BackdropKind, number> = { tecido: 0.58, nebulosa: 0.5 };
/** Desfoque, em níveis de mip. */
const BLUR: Record<BackdropKind, number> = { tecido: 0.6, nebulosa: 0.5 };

const COMMON = /* glsl */ `
precision highp float;
varying vec3 vDir;
${NOISE_GLSL}
float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * snoise(p); p = p * 2.03 + vec3(7.1, 3.7, 5.3); a *= 0.5; } return s; }
vec3 hash3(vec3 p){ p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6))); return fract(sin(p) * 43758.5453); }
// células espalhadas num volume: cada uma é um corpo suave com halo; some antes da borda da vizinhança (sem corte)
vec2 cells(vec3 p, float keep){
  vec3 c = floor(p); vec2 s = vec2(0.0);
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 q = c + vec3(x, y, z), h = hash3(q);
    if (h.x > keep) continue;
    vec3 o = p - (q + 0.25 + 0.5 * hash3(q + 19.0));
    float d2 = dot(o, o), cut = smoothstep(0.56, 0.1, d2), k = 0.10 + 0.10 * h.y;
    s += (0.4 + 0.6 * h.z) * cut * vec2(exp(-d2 / (k * k)), exp(-d2 / 0.14));
  }
  return s;
}
// fio: linha onde o ruído cruza o zero; w = largura (maior = mais fora de foco)
float thread(vec3 p, float w){ float n = snoise(p); return exp(-n * n / (w * w)); }
`;

const PAINT: Record<BackdropKind, string> = {
  // tecido neural ao longe, fora de foco: a rede é o pedaço nítido de algo muito maior
  tecido: /* glsl */ `
vec3 paint(vec3 d){
  vec3 w = d + 0.13 * snoise3(d * 1.6);
  float zone = smoothstep(-0.7, 0.6, snoise(d * 1.05 + 4.0));
  float a = thread(w * 2.3 + 11.0, 0.075) * smoothstep(-0.5, 0.5, snoise(d * 1.7 - 9.0));
  float b = thread(w * 3.1 - 3.0, 0.060) * smoothstep(-0.3, 0.6, snoise(d * 1.9 + 17.0));
  float e = thread(w * 4.4 + 23.0, 0.050) * smoothstep(-0.1, 0.7, snoise(d * 2.3 + 31.0));
  float soft = thread(w * 1.7 - 5.0, 0.22);
  vec2 cell = cells(w * 3.1 + 40.0, 0.42);
  float haze = 0.5 + 0.5 * fbm(d * 1.2);
  vec3 c = vec3(0.34, 0.095, 0.013) * (0.10 + 0.42 * haze * haze);
  c += vec3(0.80, 0.24, 0.035) * (soft * 0.06 + a * 0.22 + b * 0.19 + e * 0.13) * (0.35 + 0.8 * zone);
  c += vec3(1.0, 0.44, 0.09) * (cell.x * 0.34 + cell.y * 0.10) * (0.35 + 0.8 * zone);
  return c;
}`,
  // nuvens de brasa em camadas, com veios escuros; as estrelas são pontos à parte, para ficarem nítidas
  nebulosa: /* glsl */ `
vec3 paint(vec3 d){
  vec3 q = vec3(fbm(d * 1.1), fbm(d * 1.1 + 5.2), fbm(d * 1.1 - 8.1));
  float n = fbm(d * 1.0 + q * 0.9 + 2.0);
  float f = fbm(d * 2.6 + q * 2.2 - 6.0);
  float cloud = smoothstep(-0.55, 0.65, n + 0.22 * f);
  float dark = smoothstep(-0.12, 0.38, fbm(d * 1.9 + q * 1.6 + 13.0) + 0.18);
  float hot = smoothstep(0.42, 1.0, cloud) * smoothstep(-0.5, 0.6, f);
  vec3 c = vec3(0.13, 0.026, 0.005) * 0.5;
  c += mix(vec3(0.34, 0.055, 0.008), vec3(0.85, 0.25, 0.035), cloud) * cloud * cloud * 0.42 * (0.22 + 0.78 * dark);
  c += vec3(1.0, 0.50, 0.12) * hot * hot * dark * 0.34;
  return c;
}`,
};

const BOX_VERT = /* glsl */ `
varying vec3 vDir;
void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const SCREEN_VERT = /* glsl */ `
varying vec3 vRay;
void main(){
  vec4 v = inverse(projectionMatrix) * vec4(position.xy, 1.0, 1.0);
  vRay = transpose(mat3(viewMatrix)) * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;
const SCREEN_FRAG = /* glsl */ `
uniform samplerCube uSky; uniform float uTime, uGain, uBlur;   // uBlur: níveis de desfoque
varying vec3 vRay;
vec3 rotY(vec3 d, float a){ float c = cos(a), s = sin(a); return vec3(c * d.x + s * d.z, d.y, c * d.z - s * d.x); }
void main(){
  vec3 d = normalize(vRay);
  vec3 a = textureLod(uSky, rotY(d, uTime * 0.006), uBlur).rgb;
  vec3 b = textureLod(uSky, rotY(vec3(d.x, -d.y, d.z), 2.1 - uTime * 0.010), uBlur).rgb;
  a *= a; b *= b;   // guardado em raiz: mais degraus nos tons escuros
  gl_FragColor = vec4((a + b * 0.45) * vec3(0.93, 1.24, 1.05) * uGain, 1.0);   // a composição avermelha os escuros: compensa para âmbar
}`;

const STAR_VERT = /* glsl */ `
attribute vec3 aStar; uniform float uTime, uPx, uGain;
varying float vS;
void main(){
  float a = uTime * -0.006, c = cos(a), s = sin(a);
  vec3 d = vec3(c * position.x + s * position.z, position.y, c * position.z - s * position.x);
  vec4 v = projectionMatrix * vec4(mat3(viewMatrix) * d, 1.0);
  gl_Position = v.xyww;
  gl_PointSize = uPx * (2.2 + 4.2 * pow(aStar.x, 7.0));
  vS = uGain * (0.30 + 1.6 * aStar.x * aStar.x) * (0.75 + 0.25 * sin(uTime * (0.4 + aStar.y) + aStar.z * 6.3));
}`;
const STAR_FRAG = /* glsl */ `
varying float vS;
void main(){ float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vec3(1.0, 0.66, 0.32) * exp(-r * r * 2.6) * vS, 1.0); }`;

/** Um desenho em andamento: primeiro compila, depois pinta uma face por quadro. */
interface Painting {
  kind: BackdropKind;
  rt: THREE.WebGLCubeRenderTarget;
  cam: THREE.CubeCamera;
  scene: THREE.Scene;
  box: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  face: number;
  compiling: boolean;
}

export class Backdrop {
  readonly group = new THREE.Group();
  private sky: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private wanted: BackdropKind | null = null;
  private shown: { kind: BackdropKind; rt: THREE.WebGLCubeRenderTarget } | null = null;
  private painting: Painting | null = null;
  /** 0‥1: entra e sai aos poucos */
  private fade = 0;

  constructor(time: THREE.IUniform) {
    this.sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: SCREEN_VERT,
      fragmentShader: SCREEN_FRAG,
      uniforms: { uSky: { value: null }, uTime: time, uGain: { value: 0 }, uBlur: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    }));
    this.sky.renderOrder = -10;

    const N = 2600;
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N * 3);
    let r = 7;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < N; i++) {
      const y = rnd() * 2 - 1;
      const a = rnd() * Math.PI * 2;
      const k = Math.sqrt(1 - y * y);
      pos.set([k * Math.cos(a), y, k * Math.sin(a)], i * 3);
      seed.set([rnd(), rnd(), rnd()], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aStar', new THREE.BufferAttribute(seed, 3));
    this.stars = new THREE.Points(g, new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: { uTime: time, uPx: { value: 1 }, uGain: { value: 0 } },
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    }));
    this.stars.renderOrder = -9;
    for (const o of [this.sky, this.stars]) {
      o.frustumCulled = false;
      o.visible = false;
      this.group.add(o);
    }
  }

  /** A cada quadro: qual fundo se quer e com que força. */
  update(dt: number, kind: BackdropKind | null, level: number, pixelRatio: number) {
    this.wanted = kind;
    // o fundo atual só começa a sair quando o próximo já está pintado, para a tela não apagar no meio
    const next = this.painting && this.painting.face === 6;
    const goal = this.shown && (this.shown.kind === kind || (kind && !next)) ? 1 : 0;
    this.fade += (goal - this.fade) * (1 - Math.exp(-dt * (goal ? 2.5 : 9)));
    if (!goal && this.fade < 0.02) {
      this.fade = 0;
      this.shown?.rt.dispose();
      this.shown = null;
      this.sky.material.uniforms.uSky.value = null;
      if (next && this.painting!.kind === kind) {
        const p = this.painting!;
        this.painting = null;
        this.release(p, true);
        this.shown = { kind: p.kind, rt: p.rt };
        this.sky.material.uniforms.uSky.value = p.rt.texture;
        this.sky.material.uniforms.uBlur.value = BLUR[p.kind];
      }
    }
    const gain = this.shown ? GAIN[this.shown.kind] * level * this.fade : 0;
    this.sky.visible = gain > 0;
    this.stars.visible = gain > 0 && this.shown!.kind === 'nebulosa';
    this.sky.material.uniforms.uGain.value = gain;
    this.stars.material.uniforms.uGain.value = gain;
    this.stars.material.uniforms.uPx.value = pixelRatio;
  }

  /** Antes de cada quadro desenhado: adianta o desenho do fundo pedido, se faltar. */
  prepare(renderer: THREE.WebGLRenderer) {
    const kind = this.wanted;
    if (this.painting && this.painting.kind !== kind) {
      this.release(this.painting, false);
      this.painting = null;
    }
    if (!kind || this.shown?.kind === kind) return;
    const p = (this.painting ??= this.begin(kind));
    if (p.face === 6) return;
    const back = renderer.getRenderTarget();
    renderer.setRenderTarget(p.rt, p.face);
    const cam = p.cam.children[p.face] as THREE.PerspectiveCamera;
    if (!p.compiling) {
      p.compiling = true;
      p.cam.coordinateSystem = renderer.coordinateSystem;
      p.cam.updateCoordinateSystem();
      p.cam.updateMatrixWorld(true);
      renderer.compile(p.scene, cam);
    } else {
      // enquanto o driver compila, desenhar esperaria por ele: tenta de novo no próximo quadro
      const { currentProgram } = renderer.properties.get(p.box.material) as { currentProgram?: { isReady(): boolean } };
      if (!currentProgram || currentProgram.isReady()) {
        p.rt.texture.generateMipmaps = p.face === 5;
        renderer.render(p.scene, cam);
        p.face++;
      }
    }
    renderer.setRenderTarget(back);
  }

  dispose() {
    if (this.painting) this.release(this.painting, false);
    this.painting = null;
    this.shown?.rt.dispose();
    this.shown = null;
    for (const o of [this.sky, this.stars]) {
      o.geometry.dispose();
      o.material.dispose();
    }
  }

  private begin(kind: BackdropKind): Painting {
    const rt = new THREE.WebGLCubeRenderTarget(SIZE, { minFilter: THREE.LinearMipmapLinearFilter, depthBuffer: false });
    const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
      vertexShader: BOX_VERT,
      fragmentShader: `${COMMON}${PAINT[kind]}\nvoid main(){ gl_FragColor = vec4(sqrt(clamp(paint(normalize(vDir)), 0.0, 1.0)), 1.0); }`,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    }));
    return { kind, rt, box, scene: new THREE.Scene().add(box), cam: new THREE.CubeCamera(0.1, 10, rt), face: 0, compiling: false };
  }

  private release(p: Painting, keepTexture: boolean) {
    p.box.geometry.dispose();
    p.box.material.dispose();
    if (!keepTexture) p.rt.dispose();
  }
}
