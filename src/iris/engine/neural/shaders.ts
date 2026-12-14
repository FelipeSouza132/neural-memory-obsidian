import { ENERGY_GLSL, NOISE_GLSL } from '../shaders/chunks';

/**
 * Trecho comum a todos os materiais da rede.
 * Estados de neurônios e arestas vivem em duas DataTextures (lidas por texelFetch):
 *   uNeuronTex  (N×1): x = ativação, y = destaque, z = esmaecimento, w = hover
 *   uEdgeTex    (E×3): linha 0/1 = impulsos (cabeça, cauda, amplitude, sentido); linha 2 = brilho residual, destaque, esmaecimento, crescimento
 * `place()` aplica a montagem (mola de nascimento) e o balanço orgânico — o mesmo campo existe na CPU (NeuralMemoryEngine.sway).
 */
export const NEURAL_COMMON = /* glsl */ `
uniform float uTime, uAssemble, uSway, uBloomPass, uFogNear, uFogK, uNucleus;
uniform sampler2D uNeuronTex;
uniform sampler2D uEdgeTex;
// NM: compensação de densidade (0 = fator global do v0.1 em uLegacy; 1 = local, por vértice), profundidade de foco
uniform float uDensComp, uDof, uFocusD, uDofRange;
uniform vec2 uLegacy;   // brilho, espessura (fator global antigo: 4/grau e 5/grau)
uniform vec2 uCrowdK;   // ganho da aglomeração no brilho e na espessura
vec3 swayField(vec3 p){
  return uSway * 0.16 * vec3(
    sin(p.y * 0.9 + uTime * 0.55 + p.z * 0.4),
    sin(p.z * 0.8 - uTime * 0.47 + p.x * 0.5),
    sin(p.x * 0.85 + uTime * 0.6 + p.y * 0.3));
}
vec3 place(vec3 rest){ vec3 q = rest * uAssemble; return q + swayField(q); }
vec4 nState(int i){ return texelFetch(uNeuronTex, ivec2(i, 0), 0); }
// linha 1: x = nascimento (0 = ainda não existe … 1 = formado)
vec4 nState2(int i){ return texelFetch(uNeuronTex, ivec2(i, 1), 0); }
// NM: linha 2 (fixa): posição de repouso + aglomeração em volta do corpo
vec4 nState3(int i){ return texelFetch(uNeuronTex, ivec2(i, 2), 0); }
vec4 eTex(int e, int row){ return texelFetch(uEdgeTex, ivec2(e, row), 0); }
// NM: profundidade de foco — esmaece o que está longe do plano do alvo da câmera (uDof 0 = Íris)
float dofK(float d){ return 1.0 - uDof * 0.8 * smoothstep(0.12, 1.0, abs(d - uFocusD) / uDofRange); }
float fogD(float d){ return exp(-max(d - uFogNear, 0.0) * uFogK) * dofK(d); }
float fogOf(vec3 wp){ return fogD(length(wp - cameraPosition)); }
// NM: brilho e espessura de repouso pela aglomeração local, misturados com o fator global antigo
float compG(float crowd){ return mix(uLegacy.x, inversesqrt(1.0 + crowd * uCrowdK.x), uDensComp); }
float compT(float crowd){ return mix(uLegacy.y, clamp(pow(1.0 + crowd * uCrowdK.y, -0.25), 0.5, 1.0), uDensComp); }
`;

// ───────────── filamentos (axônios + ramos laterais) ─────────────

export const FILAMENT_VERT = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 aInfo;      // u, aresta, tipo (0 axônio / 1 ramo), t do ramo
attribute vec3 aColA;
attribute vec3 aColB;
attribute float aWeight;
attribute vec3 aExtra;     // NM: aglomeração, inferida (0/1), comprimento da aresta
uniform float uThickness, uDash;
varying float vW;
varying vec3 vN;
varying vec3 vV;
varying vec4 vInfo;
varying vec3 vCol;
varying vec4 vLv;
varying float vFog;
varying vec3 vEx;          // NM: aglomeração, inferida, comprimento
varying float vTwigK;      // NM: presença do ramo lateral (densidade, inferida tracejada)
${NEURAL_COMMON}
void main(){
  float u = aInfo.x;
  int e = int(aInfo.y + 0.5);
  float kind = aInfo.z;
  float tt = aInfo.w;
  vec4 lv = eTex(e, 2);
  float g = lv.w;
  float prof;
  if (kind < 0.5) {
    // engrossa perto dos corpos, afina no meio, com "contas" de mielina
    prof = 0.55 + 0.95 * pow(abs(2.0 * u - 1.0), 2.4);
    prof *= 1.0 + 0.2 * sin(u * 70.0 + aInfo.y * 2.7);
  } else {
    prof = 0.9 * pow(1.0 - tt, 0.85);
  }
  float reveal = 1.0 - smoothstep(g - 0.04, g, u);
  // NM: ramos rareiam onde há muitas fibras e somem das inferidas quando elas ficam tracejadas
  float twigK = kind > 0.5 ? mix(1.0, 1.0 / (1.0 + aExtra.x * 0.35), uDensComp) * (1.0 - uDash * aExtra.y) : 1.0;
  // força da relação → espessura
  float rad = prof * reveal * uThickness * compT(aExtra.x) * (0.5 + 0.5 * aWeight) * (1.0 + lv.y * 0.4) * (1.0 - lv.z * 0.55) * step(0.04, twigK);
  vW = aWeight;
  vec3 off = (position - aCenter) * rad;
  vec3 c = place(aCenter);
  vec4 wp = modelMatrix * vec4(c + off, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vN = normalize(mat3(modelMatrix) * normal);
  vV = cameraPosition - wp.xyz;
  vInfo = aInfo;
  vLv = lv;
  vCol = mix(aColA, aColB, clamp(u, 0.0, 1.0));
  vFog = fogOf(wp.xyz);
  vEx = aExtra;
  vTwigK = twigK;
}
`;

export const FILAMENT_FRAG = /* glsl */ `
uniform float uConnGlow, uPulseGlow, uDash, uPulseSize;
varying float vW;
varying vec3 vN;
varying vec3 vV;
varying vec4 vInfo;
varying vec3 vCol;
varying vec4 vLv;
varying float vFog;
varying vec3 vEx;
varying float vTwigK;
${NEURAL_COMMON}
void main(){
  int e = int(vInfo.y + 0.5);
  float u = vInfo.x;
  float kind = vInfo.z;
  float tt = vInfo.w;
  vec4 s0 = eTex(e, 0);
  vec4 s1 = eTex(e, 1);
  float ndv = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  float core = pow(ndv, 2.4);            // fibra óptica: o eixo é o mais brilhante
  float rimv = pow(1.0 - ndv, 1.6);
  float twigFade = kind > 0.5 ? (1.0 - tt * 0.65) * vTwigK : 1.0;

  // brilho de repouso: a conexão é sempre visível, mesmo sem sinal
  float base = (0.2 + 0.5 * core + 0.1 * rimv) * twigFade;
  base *= mix(1.0, 0.1, uBloomPass);
  base *= (1.0 + vLv.y * 0.6) * (0.75 + 0.25 * vW);

  float pulse = 0.0;
  float lit = 0.0;
  for (int s = 0; s < 2; s++) {
    vec4 q = s == 0 ? s0 : s1;
    if (q.z > 0.001) {
      float dist = q.w > 0.0 ? (q.x - u) : (u - q.x);   // distância atrás da cabeça do impulso
      float head = exp(-pow(dist / (0.022 * uPulseSize), 2.0));
      float tail = dist >= 0.0 ? pow(max(1.0 - dist / q.y, 0.0), 2.2) : 0.0;
      float behind = dist >= 0.0 ? exp(-dist * 1.8) : 0.0;
      pulse += q.z * (head * 1.7 + tail * 0.75) * twigFade;
      lit += q.z * 0.55 * behind;                          // a conexão acende progressivamente
    }
  }
  float g = vLv.w;
  float tip = (g < 1.0 && kind < 0.5) ? exp(-pow((u - g) / 0.035, 2.0)) * 2.2 : 0.0;

  float shade = 0.3 + 0.7 * core;                       // brilho cilíndrico: eixo mais forte que a borda
  // NM: inferida tracejada (só o brilho de repouso; o impulso atravessa as falhas)
  float dash = 1.0;
  if (uDash > 0.5 && vEx.y > 0.5 && kind < 0.5) {
    float ph = fract(u * vEx.z / 0.34);
    dash = smoothstep(0.0, 0.06, ph) * (1.0 - smoothstep(0.52, 0.58, ph));
  }
  // NM: a compensação de densidade vale para o repouso, o aceso e o residual; impulsos ficam intactos
  float I = uConnGlow * compG(vEx.x) * dash * (base + lit * 0.35 * shade + vLv.x * 0.35 * (0.6 + 0.4 * core)) + (pulse + tip) * uPulseGlow * shade;
  I *= (1.0 - vLv.z) * vFog;
  // NM: face de trás do tubo some com a compensação (no Íris o tubo era desenhado dos dois lados)
  if (!gl_FrontFacing) I *= 1.0 - uDensComp;
  vec3 hot = vec3(1.0, 0.78, 0.36);
  vec3 c = mix(vCol, hot, clamp(pulse * 0.5 + tip * 0.5 + vLv.y * 0.15, 0.0, 0.8));
  gl_FragColor = vec4(c * I, 1.0);
}
`;

// ───────────── dendritos ─────────────

export const DENDRITE_VERT = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 aInfo;      // neurônio, t, sub-ramo, -
attribute vec3 aCol;
attribute vec4 aRot;       // NM: eixo + ângulo que afasta o dendrito das ligações (× morfologia)
uniform float uThickness, uNeuronSize, uMorph;
varying vec3 vN;
varying vec3 vV;
varying vec3 vCol;
varying vec4 vNs;
varying float vT;
varying float vFog;
varying float vCg;
${NEURAL_COMMON}
vec3 rotA(vec3 v, vec3 k, float a){ float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }
void main(){
  int i = int(aInfo.x + 0.5);
  float t = aInfo.y;
  float sub = aInfo.z;
  vec4 ns = nState(i);
  float birth = nState2(i).x;
  vec4 n3 = nState3(i);
  float taper = pow(1.0 - t, 0.75) * (sub > 0.5 ? 0.9 : 1.0) * smoothstep(t * 0.6, t * 0.6 + 0.4, birth);
  float rad = taper * uThickness * mix(uLegacy.y, 1.0, uDensComp) * uNeuronSize * (1.0 + ns.x * 0.5 + ns.y * 0.4) * (1.0 - ns.z * 0.5);
  // NM: o dendrito gira em torno do corpo (morfologia), encurta onde há muitas fibras e acompanha o tamanho do neurônio
  vec3 cc = aCenter - n3.xyz;
  vec3 o0 = position - aCenter;
  vec3 nrm = normal;
  float ang = aRot.w * uMorph;
  if (ang > 1e-4) { cc = rotA(cc, aRot.xyz, ang); o0 = rotA(o0, aRot.xyz, ang); nrm = rotA(nrm, aRot.xyz, ang); }
  float shorten = mix(1.0, 1.0 / (1.0 + n3.w * 0.1), uDensComp) * uNeuronSize;
  vec3 center = n3.xyz + cc * shorten;
  vec3 off = o0 * rad;
  vec4 wp = modelMatrix * vec4(place(center) + off, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vN = normalize(mat3(modelMatrix) * nrm);
  vCg = compG(n3.w);
  vV = cameraPosition - wp.xyz;
  vCol = aCol;
  vNs = ns;
  vT = t;
  vFog = fogOf(wp.xyz);
}
`;

export const DENDRITE_FRAG = /* glsl */ `
uniform float uConnGlow;
varying vec3 vN;
varying vec3 vV;
varying vec3 vCol;
varying vec4 vNs;
varying float vT;
varying float vFog;
varying float vCg;
${NEURAL_COMMON}
void main(){
  float ndv = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  float core = pow(ndv, 2.0);
  float base = (0.1 + 0.34 * core) * (1.0 - vT * 0.5);
  base *= mix(1.0, 0.1, uBloomPass);
  base *= 1.0 + 0.4 * vNs.y;
  float front = vNs.x * smoothstep(0.0, 1.0, 1.25 - vT * 0.9);     // o sinal sobe pelo dendrito
  float tip = vNs.x * pow(vT, 3.0) * 1.3;
  float I = uConnGlow * vCg * base + front * 0.32 + tip * 0.4;
  I *= (1.0 - vNs.z) * vFog;
  vec3 c = mix(vCol, vec3(1.0, 0.84, 0.5), clamp(vNs.x * 0.6, 0.0, 0.8));
  gl_FragColor = vec4(c * I, 1.0);
}
`;

// ───────────── corpo celular (soma) ─────────────

export const SOMA_VERT = /* glsl */ `
attribute vec3 iPos;
attribute float iScale;
attribute vec3 iCol;
attribute float iSeed;
attribute vec3 iAxis;      // NM: eixo das ligações (fusiforme / ápice piramidal)
attribute float iShape;    // NM: percentil do grau: folha < ~0,4 < piramidal < ~0,85 < estrelado
uniform float uBlack, uMorph, uRough, uNeuronSize;
varying vec3 vN;
varying vec3 vV;
varying vec3 vCol;
varying vec4 vNs;
varying float vFog;
varying float vSeed;
varying vec3 vLocal;
${NOISE_GLSL}
${NEURAL_COMMON}
float lump(vec3 n, float sd, float t){
  return uRough * (0.24 * snoise(n * 1.5 + vec3(sd, sd * 0.7, t)) + 0.07 * snoise(n * 3.6 + vec3(t * 1.3, sd, 2.0)));
}
// NM: superfície do corpo; com morfologia > 0 a forma segue a hierarquia (folha fusiforme, média piramidal, hub estrelado)
vec3 gLobe[5];   // direções dos lóbulos do hub, calculadas uma vez por vértice
vec3 shapeP(vec3 n, float sd, float t){
  vec3 p = n * (1.0 + lump(n, sd, t));
  if (uMorph > 0.0) {
    float wl = 1.0 - smoothstep(0.3, 0.55, iShape);
    float ws = smoothstep(0.8, 0.93, iShape);
    float wp = max(0.0, 1.0 - wl - ws);
    float al = dot(n, iAxis);
    vec3 par = iAxis * dot(p, iAxis);
    vec3 per = p - par;
    float sPar = 1.0 + uMorph * (wl * (0.5 + 0.4 * abs(al)) + wp * (0.7 * max(al, 0.0) * max(al, 0.0) - 0.22 * max(-al, 0.0)));
    float sPer = (1.0 - uMorph * wl * 0.3) * (1.0 - uMorph * wp * 0.5 * smoothstep(-0.3, 1.0, al));
    p = par * sPar + per * sPer;
    if (ws > 0.0) {
      float lobes = 0.0;
      for (int k = 0; k < 5; k++) lobes += pow(max(dot(n, gLobe[k]), 0.0), 7.0);
      p *= 1.0 + uMorph * ws * 0.55 * lobes;
    }
  }
  return p;
}
void main(){
  int id = gl_InstanceID;
  vec4 ns = nState(id);
  float birth = nState2(id).x;
  float grow = (1.0 + ns.y * 0.22 + ns.w * 0.18 + ns.x * 0.1) * birth;
  vec3 n = normalize(position);
  float sd = iSeed * 17.0;
  float t = uTime * 0.28;
  if (uMorph > 0.0 && iShape > 0.8) {
    for (int k = 0; k < 5; k++) {
      float fk = float(k);
      gLobe[k] = normalize(vec3(sin(sd * 1.7 + fk * 2.1), cos(sd * 2.3 + fk * 1.3), sin(sd * 0.9 + fk * 3.7)));
    }
  }
  vec3 p0 = shapeP(n, sd, t);
  vec3 lp = p0 * iScale * uNeuronSize * grow;
  vec3 nn = n;
  if (uBlack < 0.5) {
    // normal da superfície deformada por diferenças finitas no plano tangente
    vec3 tA = normalize(cross(n, abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 tB = cross(n, tA);
    vec3 n1 = normalize(n + tA * 0.06);
    vec3 n2 = normalize(n + tB * 0.06);
    vec3 p1 = shapeP(n1, sd, t);
    vec3 p2 = shapeP(n2, sd, t);
    nn = normalize(cross(p1 - p0, p2 - p0));
    if (dot(nn, n) < 0.0) nn = -nn;
  }
  vec3 center = place(iPos);
  vec4 wp = modelMatrix * vec4(center + lp, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vN = normalize(mat3(modelMatrix) * nn);
  vV = cameraPosition - wp.xyz;
  vCol = iCol;
  vNs = ns;
  vFog = fogOf(wp.xyz);
  vSeed = iSeed;
  vLocal = n;
}
`;

export const SOMA_FRAG = /* glsl */ `
uniform float uBlack;
varying vec3 vN;
varying vec3 vV;
varying vec3 vCol;
varying vec4 vNs;
varying float vFog;
varying float vSeed;
varying vec3 vLocal;
${NEURAL_COMMON}
void main(){
  float ndv = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  float dim = vNs.z;
  if (dim > 0.5 && ndv > 0.42) discard;            // memória esmaecida vira só um contorno fantasma
  if (uBlack > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float act = vNs.x, hl = vNs.y, hov = vNs.w;
  float fres = pow(1.0 - ndv, 2.2);
  float core = pow(ndv, 2.6);
  float vein = 0.5 + 0.5 * sin(dot(vLocal, vec3(7.0, 5.0, 9.0)) + vSeed * 10.0 + uTime * 0.6);
  vec3 hot = vec3(1.0, 0.84, 0.5);
  vec3 c = vCol * (0.05 + 0.8 * fres)                                            // membrana: borda luminosa
         + mix(vCol, hot, 0.55) * core * (0.34 + 1.1 * min(act, 1.2) + 0.25 * hl + 0.3 * hov) * uNucleus   // núcleo
         + vCol * vein * 0.07;
  float alpha = clamp(0.6 + 0.4 * fres, 0.0, 1.0);
  c *= (1.0 - dim * 0.9) * vFog;
  alpha *= 1.0 - dim * 0.6;
  gl_FragColor = vec4(c, alpha);
}
`;

// ───────────── brilhos (billboards) ─────────────

export const GLOW_VERT = /* glsl */ `
attribute vec3 iPos;
attribute float iScale;
attribute vec3 iCol;
uniform float uNeuronSize;
varying vec2 vUv;
varying vec3 vCol;
varying float vI;
${NEURAL_COMMON}
void main(){
  int id = gl_InstanceID;
  vec4 ns = nState(id);
  float birth = nState2(id).x;
  vec4 mv = viewMatrix * modelMatrix * vec4(place(iPos), 1.0);
  float sc = iScale * uNeuronSize;             // NM: tamanho do neurônio (ao vivo)
  mv.z += sc * 1.15;                           // à frente da superfície do corpo: o núcleo "aparece"
  float size = sc * (1.6 + ns.x * 1.1 + ns.y * 0.3) * birth;
  mv.xy += position.xy * size;
  gl_Position = projectionMatrix * mv;
  vUv = position.xy;
  vCol = iCol;
  vI = (0.05 + 0.34 * min(ns.x, 1.2) + 0.1 * ns.y + 0.15 * ns.w) * (1.0 - ns.z) * uNucleus * birth * fogD(-mv.z);
}
`;

export const GLOW_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vCol;
varying float vI;
void main(){
  float r2 = dot(vUv, vUv);
  float g = exp(-r2 * 5.0) * 0.8 + exp(-r2 * 26.0) * 0.9;
  vec3 c = mix(vCol, vec3(1.0, 0.86, 0.55), clamp(g * 0.55, 0.0, 1.0));
  gl_FragColor = vec4(c * g * vI, 1.0);
}
`;

export const PULSE_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec2 iPar;       // tamanho, intensidade
attribute vec3 iDir;       // NM: direção do movimento (mundo)
uniform float uPulseSize, uPulseSprite, uComet, uTailLen;
varying vec2 vUv;
varying float vI;
varying float vTail;
${NEURAL_COMMON}
void main(){
  vec4 mv = viewMatrix * modelMatrix * vec4(place(iPos), 1.0);
  float S = iPar.x * uPulseSize;
  if (uComet > 0.0) {
    // NM: cometa — o quadrado se estica para trás, na direção projetada do movimento (encurta de frente para a câmera)
    vec3 dv = mat3(viewMatrix) * iDir;
    float dl = length(dv.xy);
    vec2 d2 = dl > 1e-4 ? dv.xy / dl : vec2(1.0, 0.0);
    vec2 n2 = vec2(-d2.y, d2.x);
    float T = uComet * uTailLen * min(dl, 1.0) * 3.2;
    float along = position.x > 0.0 ? 1.0 : -1.0 - T;
    mv.xy += (d2 * along + n2 * position.y) * S;
    vUv = vec2(along, position.y);
    vTail = T;
  } else {
    mv.xy += position.xy * S;
    vUv = position.xy;
    vTail = 0.0;
  }
  gl_Position = projectionMatrix * mv;
  // NM: impulsos sentem metade da profundidade de foco
  float fog = exp(-max(-mv.z - uFogNear, 0.0) * uFogK) * mix(1.0, dofK(-mv.z), 0.5);
  vI = iPar.y * uPulseSprite * fog;
}
`;

export const PULSE_FRAG = /* glsl */ `
varying vec2 vUv;
varying float vI;
varying float vTail;
void main(){
  float r2 = dot(vUv, vUv);
  float g = exp(-r2 * 6.5) * 0.75 + exp(-r2 * 38.0) * 1.7;
  if (vTail > 0.0 && vUv.x < 0.0) {
    // NM: cauda do cometa: afina e apaga até a ponta
    float b = clamp(-vUv.x / (vTail + 1.0), 0.0, 1.0);
    float w = mix(0.5, 0.1, b);
    g += exp(-vUv.y * vUv.y / (w * w)) * pow(1.0 - b, 1.7) * 0.6;
  }
  gl_FragColor = vec4(vec3(1.0, 0.8, 0.42) * g * vI, 1.0);
}
`;

export const NEBULA_VERT = /* glsl */ `
attribute vec3 iPos;
attribute float iSize;
attribute vec3 iCol;
attribute float iInt;
varying vec2 vUv;
varying vec3 vCol;
varying float vI;
${NEURAL_COMMON}
void main(){
  vec4 mv = viewMatrix * modelMatrix * vec4(place(iPos), 1.0);
  mv.xy += position.xy * iSize;
  gl_Position = projectionMatrix * mv;
  vUv = position.xy;
  vCol = iCol;
  vI = iInt;
}
`;

export const NEBULA_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vCol;
varying float vI;
void main(){
  float r2 = dot(vUv, vUv);
  float g = exp(-r2 * 3.2) * smoothstep(1.0, 0.7, sqrt(r2));
  gl_FragColor = vec4(vCol * g * vI, 1.0);
}
`;

export const DUST_VERT = /* glsl */ `
attribute vec4 aSeed;
uniform float uTime, uExtent, uPx, uBloomPass;
varying float vE;
${NOISE_GLSL}
void main(){
  vec3 rest = (aSeed.xyz * 2.0 - 1.0) * uExtent * 1.15;
  vec3 p = rest + snoise3(rest * 0.22 + vec3(0.0, uTime * 0.05, aSeed.w * 9.0)) * 1.6;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uPx * (0.6 + 1.3 * aSeed.w) * (14.0 / -mv.z);
  vE = (0.25 + 0.6 * aSeed.w) * (0.6 + 0.4 * sin(uTime * 1.3 + aSeed.x * 40.0)) * mix(1.0, 0.0, uBloomPass);
}
`;

export const DUST_FRAG = /* glsl */ `
varying float vE;
${ENERGY_GLSL}
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(energy(0.5) * a * vE * 0.35, 1.0);
}
`;
