/**
 * 3D 地圖版的著色器與共用 uniform。
 * 所有顏色都直接用顯示（sRGB）空間計算與輸出，貼圖不做色彩空間轉換，所以畫出來就是寫的顏色。
 * 白天的底色存在貼圖與頂點色（day palette），夜景與黃昏由著色器依太陽高度權重推導，
 * 這樣同一份貼圖可以在一支影片裡平滑地從白天過渡到夜景。
 */
import * as THREE from 'three';
import {
  COMET_DIMMED_OPACITY,
  COMET_HEAD_FULL_M,
  COMET_HEAD_MIN_PX,
  COMET_HISTORY_MIN_PX,
  COMET_HISTORY_OPACITY,
  COMET_OVERVIEW_MIN_PX,
  COMET_TAIL_DECAY_POWER,
  COMET_TAIL_LEN_M,
  COMET_TAIL_MIN_PX,
} from './cometTrails.js';
import { MAP3D_ROUTE_OVERVIEW_WIDTH_FACTOR, MAP3D_ROUTE_WIDTH_MAX_M, MAP3D_ROUTE_WIDTH_MIN_M, MAP3D_ROUTE_WIDTH_RATIO } from './constants.js';
import type { Map3dLook } from './sun.js';
import { WORLD_PER_PX_PER_M } from './overviewMap.js';
import { MOON_DRAW_RADIUS_RAD, STAR_FIELD } from './sky.js';
import { WATER_FRAG_GLSL, createEmptyWaterTexture } from './water.js';

/** 水面在白天貼圖的識別色：著色器靠它加水面反光，其他區域顏色都離它夠遠 */
export const WATER_KEY_RGB: readonly [number, number, number] = [74, 163, 223];

export interface LookUniforms {
  uLightDir: THREE.IUniform<THREE.Vector3>;
  uLightColor: THREE.IUniform<THREE.Vector3>;
  uAmbient: THREE.IUniform<THREE.Vector3>;
  uFogColor: THREE.IUniform<THREE.Vector3>;
  uWDay: THREE.IUniform<number>;
  uWDusk: THREE.IUniform<number>;
  uWNight: THREE.IUniform<number>;
  /** 0 白天 … 1 夜景：窗光與軌跡增強 */
  uNight: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
  uFogNear: THREE.IUniform<number>;
  uFogFar: THREE.IUniform<number>;
  /** 載入範圍中心與水平淡出（超出載入範圍的地面淡進霧色，不會看到圖塊的硬邊） */
  uCenter: THREE.IUniform<THREE.Vector3>;
  uFadeNear: THREE.IUniform<number>;
  uFadeFar: THREE.IUniform<number>;
  uHeadDist: THREE.IUniform<number>;
  uWaterKey: THREE.IUniform<THREE.Vector3>;
  /** 全程俯瞰的大範圍底圖（T-30-05）：貼圖、西北角局部座標、大小（公尺）、顯示權重 0–1（0 = 沒有底圖，分塊地面淡出到霧色） */
  uBaseMap: THREE.IUniform<THREE.Texture>;
  uBaseMin: THREE.IUniform<THREE.Vector2>;
  uBaseSize: THREE.IUniform<THREE.Vector2>;
  uBaseOn: THREE.IUniform<number>;
  /** 海平面的局部高度（= -originEleM）：地面低於它就是海 */
  uSeaY: THREE.IUniform<number>;
  /** 月光強度 0..1（MoonLook.light；地平線下為 0）：夜景的地面、建物、樹稍微亮一點 */
  uMoonLight: THREE.IUniform<number>;
}

function placeholderTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([200, 205, 200, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

export function createLookUniforms(): LookUniforms {
  return {
    uLightDir: { value: new THREE.Vector3(0.3, 0.8, -0.4) },
    uLightColor: { value: new THREE.Vector3(1, 1, 1) },
    uAmbient: { value: new THREE.Vector3(0.6, 0.65, 0.75) },
    uFogColor: { value: new THREE.Vector3(0.8, 0.86, 0.94) },
    uWDay: { value: 1 },
    uWDusk: { value: 0 },
    uWNight: { value: 0 },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uFogNear: { value: 600 },
    uFogFar: { value: 1400 },
    uCenter: { value: new THREE.Vector3(0, 0, 0) },
    uFadeNear: { value: 1000 },
    uFadeFar: { value: 1400 },
    uHeadDist: { value: -1 },
    uWaterKey: { value: new THREE.Vector3(WATER_KEY_RGB[0] / 255, WATER_KEY_RGB[1] / 255, WATER_KEY_RGB[2] / 255) },
    uBaseMap: { value: placeholderTexture() },
    uBaseMin: { value: new THREE.Vector2(0, 0) },
    uBaseSize: { value: new THREE.Vector2(1, 1) },
    uBaseOn: { value: 0 },
    uSeaY: { value: 0 },
    uMoonLight: { value: 0 },
  };
}

export function applyLook(u: LookUniforms, look: Map3dLook, timeSec: number, fogNear: number, fogFar: number, center: readonly [number, number, number], fadeNear: number, fadeFar: number): void {
  u.uCenter.value.set(center[0], center[1], center[2]);
  u.uFadeNear.value = fadeNear;
  u.uFadeFar.value = fadeFar;
  u.uLightDir.value.set(look.lightDir[0], look.lightDir[1], look.lightDir[2]);
  u.uLightColor.value.set(look.lightColor[0], look.lightColor[1], look.lightColor[2]);
  u.uAmbient.value.set(look.ambientColor[0], look.ambientColor[1], look.ambientColor[2]);
  u.uFogColor.value.set(look.fogColor[0], look.fogColor[1], look.fogColor[2]);
  u.uWDay.value = look.weights.day;
  u.uWDusk.value = look.weights.dusk;
  u.uWNight.value = look.weights.night;
  u.uNight.value = look.night;
  u.uMoonLight.value = look.moon ? look.moon.light : 0;
  u.uTime.value = timeSec;
  u.uFogNear.value = fogNear;
  u.uFogFar.value = fogFar;
}

/** 夜景時霧的濃度減少的比例（0 = 不變、1 = 沒有霧）：uWNight 為 1 時，霧最多只剩 (1 − 這個值) */
export const MAP3D_NIGHT_FOG_THIN = 0.5;

const COMMON_FRAG = /* glsl */ `
#define NIGHT_FOG_THIN ${MAP3D_NIGHT_FOG_THIN.toFixed(3)}
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform float uWDay;
uniform float uWDusk;
uniform float uWNight;
uniform float uNight;
uniform float uTime;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uCenter;
uniform float uFadeNear;
uniform float uFadeFar;
uniform sampler2D uBaseMap;
uniform vec2 uBaseMin;
uniform vec2 uBaseSize;
uniform float uBaseOn;
uniform float uSeaY;
uniform float uMoonLight;
// 路線與軌跡在全程俯瞰時不受「離鏡頭目標太遠就淡出」的限制（分塊地面才需要這個淡出）
uniform float uFadeOff;

float lumaOf(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 白天底色 → 目前時刻的底色（白天原色、黃昏偏暖、夜景偏紫藍且保留明暗層次）
vec3 gradeColor(vec3 dayCol) {
  float l = lumaOf(dayCol);
  vec3 duskCol = dayCol * vec3(1.04, 0.84, 0.74);
  vec3 nightBase = mix(vec3(0.105, 0.085, 0.25), vec3(0.34, 0.37, 0.64), smoothstep(0.30, 0.96, l));
  vec3 nightCol = nightBase + (dayCol - vec3(l)) * 0.34 * vec3(0.5, 0.8, 0.9);
  return dayCol * uWDay + duskCol * uWDusk + nightCol * uWNight;
}

// 受光：白天與黃昏有太陽明暗，夜景幾乎平光（底色已經帶明暗）
float lightFactor(vec3 n) {
  float ndl = max(dot(normalize(n), normalize(uLightDir)), 0.0);
  float dayLit = (0.62 + 0.52 * ndl) * mix(1.0, clamp(dot(uAmbient, vec3(0.3333)) / 0.69, 0.55, 1.0), uWDusk);
  // 月光（T-20261202-01）：依月相與高度，夜景的受光最多亮 14%（地平線下的月亮與新月為 0）
  float nightLit = (0.86 + ndl * 0.26) * (1.0 + 0.14 * uMoonLight);
  return mix(dayLit, nightLit, uWNight);
}

vec3 tintLight(vec3 col, float lit) {
  vec3 tint = mix(vec3(1.0), uLightColor, 0.55 * (1.0 - uWNight));
  return col * lit * tint;
}

// 大範圍底圖在這個位置、調色與受光後的顏色（底圖材質與分塊地面的淡出共用，兩邊才接得起來）
vec3 baseShaded(vec2 xz) {
  vec2 uv = clamp((xz - uBaseMin) / uBaseSize, 0.0, 1.0);
  vec3 c = gradeColor(texture2D(uBaseMap, uv).rgb);
  return tintLight(c, mix(0.95, lightFactor(vec3(0.0, 1.0, 0.0)), 0.6));
}

// 分塊地面／建物／樹在載入範圍外的淡出係數（0 = 完全可見）
float tileFadeAmount(vec3 wp) {
  return smoothstep(uFadeNear, uFadeFar, length(wp.xz - uCenter.xz)) * (1.0 - uFadeOff);
}

vec3 applyFog(vec3 col, float dist, vec3 wp) {
  // 夜景的霧變淡（T-20261202-01）：遠處的地面與路線不被濃霧吃掉；霧色本身也比以前亮一點（見 sun.ts）。白天、黃昏不變
  float f = smoothstep(uFogNear, uFogFar, dist) * (1.0 - NIGHT_FOG_THIN * uWNight);
  float g = tileFadeAmount(wp);
  // 有底圖時（全程俯瞰）：載入範圍外淡出到「底圖在那裡的顏色」，不是霧色——夜景時霧色比地面亮，會變成一圈淡色圓盤
  vec3 farCol = mix(mix(uFogColor, baseShaded(wp.xz), uBaseOn), uFogColor, f);
  vec3 nearCol = mix(col, uFogColor, f);
  return uBaseOn > 0.001 ? mix(nearCol, farCol, g) : mix(col, uFogColor, max(f, g));
}
`;

// ───────────────────────── 地面（含水面波紋、岸邊與菲涅耳反光） ─────────────────────────

/** plain = 這塊地面沒有地圖資料（貼圖是純色）：全程俯瞰時改用底圖的顏色，海上與走廊外的圖塊才不會是一塊淡色圓盤 */
export function createGroundMaterial(u: LookUniforms, map: THREE.Texture, plain = false, waterMap?: THREE.Texture): THREE.ShaderMaterial {
  const wm = waterMap ?? createEmptyWaterTexture();
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uMap: { value: map }, uWaterMap: { value: wm }, uPlain: { value: plain ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vN = normal;
        vWorld = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uWaterMap;
      uniform vec3 uWaterKey;
      uniform float uPlain;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      ${WATER_FRAG_GLSL}
      void main() {
        vec3 tex = texture2D(uMap, vUv).rgb;
        float dist = distance(cameraPosition, vWorld);
        float pxM = max(length(fwidth(vWorld.xz)), 0.25);
        // 陸地與道路色距 uWaterKey 皆 ≥ 0.43，放寬抗鋸齒窗口讓水陸交界自然柔邊、不硬切
        float osmWater = 1.0 - smoothstep(0.06, 0.22, distance(tex, uWaterKey));
        float macro = 0.94 + 0.1 * vnoise(vWorld.xz * 0.012) + 0.03 * vnoise(vWorld.xz * 0.09);
        vec3 landCol = tintLight(gradeColor(tex * mix(macro, 1.0, osmWater)), lightFactor(vN));
        // 沒有 OSM 水域的海上區域（貼圖為純陸地底色、海拔落至海平面，且不在市區道路／建物保護區內）
        // 不對離散的 uPlain（每塊 0/1）做整塊色階硬切，避免沿海無資料分塊與相鄰陸地分塊在 512 m 格線上出現筆直楔形色差；
        // 海面統一走連續的 seaWater 著色，載入範圍外緣與拉遠俯瞰統一由 applyFog 的平滑 tileFadeAmount 過渡到底圖。
        vec4 wf = texture2D(uWaterMap, vUv);
        float plainGround = 1.0 - smoothstep(0.03, 0.07, distance(tex, vec3(0.9098, 0.9255, 0.8627)));
        float seaElev = vWorld.y - uSeaY;
        float seaAllow = smoothstep(0.35, 0.65, wf.a);
        float seaMaskLow = (1.0 - smoothstep(-0.08, 0.06, seaElev)) * plainGround * seaAllow;
        float seaMaskHigh = (1.0 - smoothstep(0.05, 0.72, seaElev)) * plainGround * seaAllow;
        float seaWater = max(seaMaskLow, seaMaskHigh * smoothstep(0.0, 0.20, uBaseOn));

        float waterMask = clamp(max(osmWater, seaWater), 0.0, 1.0);
        vec3 col = landCol;
        if (waterMask > 0.002) {
          vec2 flowDir = (wf.gb * 255.0 - 128.0) / 127.0;
          float osmShoreM = wf.r * WATER_SHORE_MAX_M;
          // 海岸斜坡過渡帶呈現淺水與微浪；進入平坦 0 m 近海後轉為開闊深海，避免整片近海發白
          float seaShoreM = mix(1.0, 22.0, smoothstep(0.12, 0.96, seaWater)) + max(0.0, -seaElev) * 1.5;
          float useSea = smoothstep(0.05, 0.65, seaWater) * (1.0 - smoothstep(0.15, 0.65, osmWater));
          float shoreM = mix(osmShoreM, seaShoreM, useSea);
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float foamStrength = mix(1.0, 1.0 - smoothstep(0.75, 0.97, seaWater), useSea);
          vec3 waterCol = shadeWaterSurface(vWorld, viewDir, flowDir, shoreM, foamStrength, pxM);
          col = mix(landCol, waterCol, waterMask);
        }
        col = applyFog(col, dist, vWorld);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.FrontSide,
  });
}

// ───────────────────────── 建物（牆、屋頂、窗光） ─────────────────────────

export function createBuildingMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute float aWall;
      attribute float aU;
      attribute float aH;
      attribute float aSeed;
      varying vec3 vColor;
      varying float vWall;
      varying float vU;
      varying float vH;
      varying float vSeed;
      varying vec3 vN;
      varying vec3 vWorld;
      void main() {
        vColor = color;
        vWall = aWall;
        vU = aU;
        vH = aH;
        vSeed = aSeed;
        vN = normal;
        vWorld = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vWall;
      varying float vU;
      varying float vH;
      varying float vSeed;
      varying vec3 vN;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float dist = distance(cameraPosition, vWorld);
        // 全程俯瞰：載入範圍邊緣的建物以網點淡出（不是整棟蓋一層霧色），看不到硬邊的剪影
        if (uBaseOn > 0.001 && tileFadeAmount(vWorld) > hash21(gl_FragCoord.xy * 0.73)) discard;
        vec2 cell = vec2(vU / 3.1, vH / 3.2);
        vec2 id = floor(cell);
        vec2 f = fract(cell);
        float inWin = step(0.2, f.x) * step(f.x, 0.8) * step(0.26, f.y) * step(f.y, 0.78) * step(1.4, vH) * vWall;
        float fade = 1.0 - smoothstep(450.0, 1000.0, dist);
        float rnd = hash21(id + vSeed * 91.0);
        float on = step(0.58, rnd);

        vec3 col = gradeColor(vColor);
        // 白天：窗玻璃稍深偏藍；黃昏到夜晚：亮燈的窗（暖黃）與熄燈的窗（更暗）
        vec3 glass = mix(col * 0.86, vec3(0.42, 0.52, 0.64) * (0.7 + 0.3 * (1.0 - uWNight)), 0.5);
        col = mix(col, glass, inWin * fade * (1.0 - uWNight * 0.55));
        float lit = lightFactor(vN);
        col = tintLight(col, lit);
        float glow = inWin * fade * on * clamp(uNight * 1.25, 0.0, 1.0);
        vec3 lamp = vec3(1.0, 0.82, 0.48) * (0.75 + 0.5 * hash21(id * 1.7 + vSeed * 13.0));
        col = mix(col, lamp, glow);
        col = applyFog(col, dist, vWorld);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

// ───────────────────────── 樹（實例化） ─────────────────────────

export function createTreeMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vN;
      varying vec3 vWorld;
      void main() {
        vec4 wp = instanceMatrix * vec4(position, 1.0);
        vColor = instanceColor;
        vN = normalize(mat3(instanceMatrix) * normal);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vN;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float dist = distance(cameraPosition, vWorld);
        if (uBaseOn > 0.001 && tileFadeAmount(vWorld) > hash21(gl_FragCoord.xy * 0.73)) discard;
        vec3 col = gradeColor(vColor);
        col = tintLight(col, lightFactor(vN) * (0.82 + 0.3 * clamp(vN.y, 0.0, 1.0)));
        col = applyFog(col, dist, vWorld);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.FrontSide,
  });
}

// ───────────────────────── 路線與發光軌跡 ─────────────────────────

const ROUTE_VERT = /* glsl */ `
  attribute vec2 aPerp;
  attribute float aSide;
  attribute float aDist;
  uniform float uWidthScale;
  varying float vSide;
  varying float vDist;
  varying float vCamDist;
  varying vec3 vWorld;
  void main() {
    float camDist = distance(cameraPosition, position);
    // 一般鏡高：夾在 MIN–MAX 公尺；全程俯瞰（鏡距數萬公尺）時 MAX 會細到看不見，所以再取「鏡距 × 比例 × OVERVIEW 係數」的下限
    float width = max(clamp(camDist * ${MAP3D_ROUTE_WIDTH_RATIO.toFixed(4)}, ${MAP3D_ROUTE_WIDTH_MIN_M.toFixed(1)}, ${MAP3D_ROUTE_WIDTH_MAX_M.toFixed(1)}), camDist * ${(MAP3D_ROUTE_WIDTH_RATIO * MAP3D_ROUTE_OVERVIEW_WIDTH_FACTOR).toFixed(5)}) * uWidthScale;
    float hw = width * 0.5;
    vec3 p = position + vec3(aPerp.x, 0.0, aPerp.y) * aSide * hw;
    // 貼地：只抬高一點避免與地面搶深度，寬度大時多抬一些，斜坡上不會被地面蓋住
    p.y += hw * 0.22;
    vSide = aSide;
    vDist = aDist;
    vCamDist = camDist;
    vWorld = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

/** 完整路線：深色描邊 + 亮色線芯，白天夜景各一組顏色 */
export function createRouteMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uWidthScale: { value: 1 }, uFadeOff: { value: 0 } },
    vertexShader: ROUTE_VERT,
    fragmentShader: /* glsl */ `
      varying float vSide;
      varying float vDist;
      varying float vCamDist;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float s = abs(vSide);
        float edge = smoothstep(0.55, 0.8, s);
        float outer = 1.0 - smoothstep(0.9, 1.0, s);
        vec3 coreDay = vec3(0.36, 0.30, 0.98);
        vec3 coreNight = vec3(0.62, 0.58, 1.0);
        vec3 core = coreDay * (uWDay + uWDusk * 0.9) + coreNight * (uWNight + uWDusk * 0.1);
        vec3 casingDay = vec3(0.98, 0.98, 1.0);
        vec3 casingNight = vec3(0.12, 0.10, 0.34);
        vec3 casing = casingDay * (uWDay + uWDusk) + casingNight * uWNight;
        vec3 col = mix(core, casing, edge);
        col = applyFog(col, vCamDist, vWorld);
        gl_FragColor = vec4(col, outer);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}

/** 發光軌跡：只畫到 uHeadDist，離車頭越遠越淡，白青色芯加光暈 */
export function createTrailMaterial(u: LookUniforms, fullLenM: number, fadeLenM: number, minIntensity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uWidthScale: { value: 1.9 }, uOverview: { value: 0 }, uFadeOff: { value: 0 } },
    vertexShader: ROUTE_VERT,
    fragmentShader: /* glsl */ `
      varying float vSide;
      varying float vDist;
      varying float vCamDist;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      uniform float uHeadDist;
      uniform float uOverview;
      void main() {
        float behind = uHeadDist - vDist;
        if (behind < -2.0) discard;
        float s = abs(vSide);
        float fadeHead = smoothstep(-2.0, 6.0, behind);
        float k = mix(1.0, ${minIntensity.toFixed(3)}, smoothstep(${fullLenM.toFixed(1)}, ${fadeLenM.toFixed(1)}, behind));
        k = mix(k, 1.0, uOverview); // 全程俯瞰時整條軌跡都要清楚
        float pulse = 1.0 + 0.10 * sin(behind * 0.045 - uTime * 7.0);
        float core = 1.0 - smoothstep(0.10, 0.34, s);
        float halo = exp(-s * s * 3.4);
        vec3 cyan = vec3(0.12, 0.86, 1.0);
        vec3 white = vec3(1.0, 1.0, 1.0);
        vec3 col = mix(cyan, white, core);
        // 白天：光暈外圈壓暗一點才看得出發光；夜景：加亮
        col = mix(col, col * 0.78 + vec3(0.0, 0.06, 0.12), (1.0 - uWNight) * (1.0 - core) * 0.5);
        float alpha = clamp((core * 0.95 + halo * (0.55 + 0.35 * uWNight)) * k * pulse * fadeHead, 0.0, 1.0);
        col = applyFog(col, vCamDist, vWorld);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    side: THREE.DoubleSide,
  });
}

// ───────────────────────── 車手光點 ─────────────────────────

export function createRiderDotMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vSize;
      varying float vSubject;
      void main() {
        vColor = aColor;
        vSubject = step(1.2, aSize);
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mv.z);
        float px = clamp(5400.0 / dist, 18.0, 52.0) * aSize;
        vSize = px;
        gl_PointSize = px;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vAlpha;
      varying float vSize;
      varying float vSubject;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q);
        if (r > 1.0) discard;
        float ring = smoothstep(0.62, 0.7, r);
        float core = 1.0 - smoothstep(0.55, 0.62, r);
        float halo = exp(-r * r * 2.6) * (0.5 + 0.4 * vSubject);
        vec3 col = mix(vColor, vec3(1.0), ring * 0.95);
        col = mix(col, vec3(0.45, 0.95, 1.0), (1.0 - core) * (1.0 - ring) * vSubject);
        float a = (core + ring * (1.0 - smoothstep(0.88, 1.0, r)) + halo * (1.0 - core - ring)) * vAlpha;
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
}

// ───────────────────────── 天空 ─────────────────────────

export function createSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uHorizon: { value: new THREE.Vector3(0.8, 0.86, 0.94) },
      uZenith: { value: new THREE.Vector3(0.35, 0.6, 0.92) },
      /** 天球地平線比畫面方向低的角度（弧度；sky.ts skyHorizonDipDeg），星空與月亮用 */
      uDip: { value: 0 },
      /** 星與月的可見度 0..1（白天 0、黃昏淡入） */
      uStars: { value: 0 },
      /** 月亮方向（世界座標單位向量）、是否在地平線上（0／1）、被照亮比例、太陽的真實方向（決定亮面朝哪） */
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonOn: { value: 0 },
      uMoonIllum: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0, -1, 0) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uHorizon;
      uniform vec3 uZenith;
      uniform float uDip;
      uniform float uStars;
      uniform vec3 uMoonDir;
      uniform float uMoonOn;
      uniform float uMoonIllum;
      uniform vec3 uSunDir;
      varying vec3 vDir;

      const float STAR_CELLS = ${STAR_FIELD.cellsPerUnit.toFixed(1)};
      const float STAR_DENSITY = ${STAR_FIELD.density.toFixed(4)};
      const float MOON_R = ${MOON_DRAW_RADIUS_RAD.toFixed(5)};

      float hash13(vec3 p3) {
        p3 = fract(p3 * 0.1031);
        p3 += dot(p3, p3.zyx + 31.32);
        return fract((p3.x + p3.y) * p3.z);
      }
      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float vnoise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
      }

      // 畫面方向 → 真實天球方向：地平線下移 uDip（弧度），方位不變
      vec3 liftDir(vec3 d) {
        float e = asin(clamp(d.y, -1.0, 1.0)) + uDip;
        e = min(e, 1.5);
        vec2 h = d.xz;
        float hl = length(h);
        vec2 hn = hl > 1e-5 ? h / hl : vec2(1.0, 0.0);
        return vec3(hn.x * cos(e), sin(e), hn.y * cos(e));
      }

      // 固定種子的星空：3D 分格雜湊，每格最多一顆，位置、亮度與大小只由格子座標決定（沒有時間，不閃爍）
      vec3 starColorAt(vec3 d, float px) {
        vec3 p = d * STAR_CELLS;
        vec3 c = floor(p);
        float h = hash13(c);
        if (h > STAR_DENSITY) return vec3(0.0);
        vec3 jitter = vec3(hash13(c + 11.1), hash13(c + 23.7), hash13(c + 37.3));
        vec3 sp = c + 0.22 + 0.56 * jitter;
        float ang = length(d - normalize(sp));
        float mag = h / STAR_DENSITY;                 // 0..1 均勻
        float bright = 0.45 + 0.55 * mag * mag;       // 暗星多、亮星少
        float rad = px * (0.95 + 0.9 * mag * mag);
        float a = 1.0 - smoothstep(rad * 0.3, rad, ang);
        float temp = hash13(c + 53.9);
        vec3 tint = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.9, 0.74), temp);
        return tint * a * bright;
      }

      void main() {
        vec3 d = normalize(vDir);
        vec3 w = liftDir(d);
        // 天空漸層：夜景時地平線對齊視覺地平線（日間 uStars 為 0，與以前完全相同）
        float eSky = mix(d.y, w.y, uStars);
        float t = smoothstep(-0.05, 0.55, eSky);
        vec3 col = mix(uHorizon, uZenith, t);

        if (uStars > 0.001) {
          float px = length(fwidth(d));
          // 靠近地平線的星被霧氣吃掉
          float haze = smoothstep(0.0, 0.2, w.y);
          vec3 stars = starColorAt(w, px) * haze * uStars;
          float moonMask = 0.0;
          if (uMoonOn > 0.5) {
            float cosA = clamp(dot(w, uMoonDir), -1.0, 1.0);
            float ang = acos(cosA);
            // 月暈
            float glow = exp(-ang / (MOON_R * 4.0)) * 0.22 * (0.25 + 0.75 * uMoonIllum);
            col += vec3(0.55, 0.6, 0.85) * glow * uStars;
            // 圓面：以月亮方向為中心的局部座標，x 軸朝太陽（亮面），z 朝觀察者
            vec3 q = w - uMoonDir * cosA;
            vec3 xAxis = uSunDir - uMoonDir * dot(uSunDir, uMoonDir);
            float xl = length(xAxis);
            xAxis = xl > 1e-4 ? xAxis / xl : normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.001)));
            vec3 yAxis = cross(uMoonDir, xAxis);
            vec2 m = vec2(dot(q, xAxis), dot(q, yAxis)) / MOON_R;
            float r2 = dot(m, m);
            float edge = fwidth(sqrt(r2)) + 0.02;
            float disc = 1.0 - smoothstep(1.0 - edge, 1.0, sqrt(r2));
            if (disc > 0.0) {
              float nz = sqrt(max(0.0, 1.0 - r2));
              // 太陽方向在月面的局部分量：sinψ 朝亮面、−cosψ 朝觀察者（ψ = 月日角距）
              float cosPsi = dot(uMoonDir, uSunDir);
              float sinPsi = sqrt(max(0.0, 1.0 - cosPsi * cosPsi));
              float lit = smoothstep(-0.04, 0.04, m.x * sinPsi + nz * (-cosPsi));
              float maria = vnoise2(m * 3.2 + 7.0) * 0.5 + vnoise2(m * 7.5 + 1.0) * 0.25;
              vec3 surface = mix(vec3(0.97, 0.95, 0.86), vec3(0.66, 0.66, 0.64), maria * 0.6);
              vec3 moonCol = surface * lit + vec3(0.07, 0.08, 0.12) * (1.0 - lit);
              col = mix(col, moonCol, disc * uStars);
              moonMask = disc;
            }
          }
          col += stars * (1.0 - moonMask);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
  });
}

// ───────────────────────── 粒子（花粉／夜景光點） ─────────────────────────

export function createParticleMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aFade;
      attribute float aKind;
      varying float vFade;
      varying float vKind;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mv.z);
        float nearFade = smoothstep(18.0, 70.0, dist);
        float farFade = 1.0 - smoothstep(380.0, 640.0, dist);
        vFade = aFade * nearFade * farFade;
        vKind = aKind;
        gl_PointSize = clamp(aSize * 520.0 / dist, 2.0, 12.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWNight;
      uniform float uWDusk;
      uniform float uNight;
      varying float vFade;
      varying float vKind;
      void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q);
        if (r > 1.0) discard;
        float soft = 1.0 - smoothstep(0.0, 1.0, r);
        // kind 0：白天花粉；kind 1：夜景暖色光點（少量）
        vec3 pollen = vec3(1.0, 0.97, 0.82);
        vec3 lamp = vec3(1.0, 0.86, 0.5);
        float dayVis = (1.0 - uWNight) * 0.55;
        float nightVis = clamp(uNight * 1.3, 0.0, 1.0) * 0.95;
        float vis = mix(dayVis, nightVis, vKind);
        vec3 col = mix(pollen, lamp, vKind);
        gl_FragColor = vec4(col, soft * soft * vFade * vis);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

// ───────────────────────── 雲（面向鏡頭的柔光面片） ─────────────────────────

export function createCloudMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vCamDist;
      varying float vSeed;
      void main() {
        vUv = uv;
        vec3 center = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float size = length(vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]));
        vSeed = instanceMatrix[3][0] * 0.013 + instanceMatrix[3][2] * 0.007;
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 p = center + (right * position.x + up * position.y) * size;
        vCamDist = distance(cameraPosition, center);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vCamDist;
      varying float vSeed;
      ${COMMON_FRAG}
      void main() {
        vec2 q = vUv * 2.0 - 1.0;
        float r = length(q);
        float body = 1.0 - smoothstep(0.25, 1.0, r);
        float n = vnoise(q * 2.4 + vSeed * 17.0 + uTime * 0.02);
        float a = body * body * (0.55 + 0.45 * n);
        float nearFade = smoothstep(120.0, 420.0, vCamDist);
        float farFade = 1.0 - smoothstep(1100.0, 1800.0, vCamDist);
        vec3 dayCloud = vec3(1.0, 1.0, 1.0);
        vec3 duskCloud = vec3(1.0, 0.78, 0.68);
        vec3 nightCloud = vec3(0.16, 0.15, 0.34);
        vec3 col = dayCloud * uWDay + duskCloud * uWDusk + nightCloud * uWNight;
        gl_FragColor = vec4(col, a * nearFade * farFade * (0.62 - 0.32 * uWNight));
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

// ───────────────────────── 全程俯瞰的大範圍底圖（T-30-05） ─────────────────────────

/**
 * 鏡頭拉到數千公尺以上時，走廊外沒有地圖資料，分塊地面只剩一小塊。這張底圖（overviewMap.ts 烘的貼圖＋粗網格）鋪在最底下：
 * 貼圖是白天底色，這裡套同一套 gradeColor 與光線，所以白天、黃昏、夜景都對得上分塊地面；再依鏡距混入霧色（空氣透視）。
 * 打開深度測試與深度寫入（網格自己會遮擋自己，山脈不會前後穿插），網格比分塊地面低一點，近處由分塊地面蓋過去。
 * 透明度 = uBaseOn（升到一定高度才漸漸出現）× 貼圖範圍邊緣的淡出（範圍外沒有資料，不補，淡成天空）。
 */
export function createBaseMapMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float dist = distance(cameraPosition, vWorld);
        vec3 col = baseShaded(vWorld.xz);
        col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, dist));
        // 範圍邊緣淡出：寬度取範圍短邊的 15%（以公尺算，細長的範圍兩側與上下才一樣柔和，不是一塊硬邊矩形）
        vec2 uv = (vWorld.xz - uBaseMin) / uBaseSize;
        float edgeM = min(min(uv.x * uBaseSize.x, (1.0 - uv.x) * uBaseSize.x), min(uv.y * uBaseSize.y, (1.0 - uv.y) * uBaseSize.y));
        gl_FragColor = vec4(col, uBaseOn * smoothstep(0.0, 0.15 * min(uBaseSize.x, uBaseSize.y), edgeM));
      }
    `,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });
}

/**
 * 全程俯瞰的道路（國道、快速道路、省道）：帶狀網格，寬度 = 鏡距 × 畫面像素比例（任何高度都是同樣粗細的清楚線條）。
 * 載入範圍內（分塊地面有自己的路）透明，範圍外才顯示，所以與分塊地面的路不會疊成兩條。
 */
export function createOverviewRoadMaterial(u: LookUniforms): THREE.ShaderMaterial {
  const px = (k: number) => (k * WORLD_PER_PX_PER_M).toFixed(6);
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute vec2 aPerp;
      attribute float aSide;
      attribute float aKind;
      varying float vSide;
      varying float vKind;
      varying vec3 vWorld;
      void main() {
        float camDist = distance(cameraPosition, position);
        float pxW = aKind < 0.5 ? ${px(5.2)} : (aKind < 1.5 ? ${px(4.2)} : ${px(3.2)});
        float hw = max(camDist * pxW, 4.0) * 0.5;
        vec3 p = position + vec3(aPerp.x, 0.0, aPerp.y) * aSide * hw;
        p.y += hw * 0.3;
        vSide = aSide;
        vKind = aKind;
        vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vSide;
      varying float vKind;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float s = abs(vSide);
        vec3 fillDay = vKind < 0.5 ? vec3(1.0, 0.667, 0.235) : (vKind < 1.5 ? vec3(1.0, 0.808, 0.361) : vec3(1.0, 0.941, 0.659));
        // 夜景：道路改成暖黃路燈色，不然會暗得和地形混在一起
        vec3 fillCol = mix(gradeColor(fillDay), vec3(1.0, 0.78, 0.45) * (vKind < 1.5 ? 0.95 : 0.8), uWNight);
        vec3 casing = gradeColor(vec3(0.42, 0.30, 0.12)) * 0.8;
        vec3 col = mix(fillCol, casing, smoothstep(0.55, 0.8, s));
        float dist = distance(cameraPosition, vWorld);
        col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, dist));
        float edge = 1.0 - smoothstep(0.88, 1.0, s);
        float outside = smoothstep(0.35, 0.95, tileFadeAmount(vWorld));
        gl_FragColor = vec4(col, edge * outside * uBaseOn);
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
}

// ───────────────────────── 彗星軌跡、發光頭與粒子拖尾（無路線與有路線共用） ─────────────────────────

/**
 * 單一車手的彗星軌跡帶材質：
 * - uRiderHeadDist 前方直接 discard（只畫已走過的軌跡）；
 * - 彗頭（0..COMET_HEAD_FULL_M）加粗加亮，高空鏡頭下以 WORLD_PER_PX_PER_M 保底畫面像素寬度；
 * - 往後 COMET_TAIL_LEN_M 平滑衰減：
 *   - 保留軌跡車手（uRetainHistory = 1）：衰減後維持 COMET_HISTORY_OPACITY 清楚軌跡線，終點俯瞰進一步提亮；
 *   - 其他車友（uRetainHistory = 0）：拖尾淡出至 0 後直接 discard，不留任何歷史線（俯瞰亦不留線）；
 * - 個人版非主角（uDimmed = 1）：較細較淡的短彗星，拖尾過後不留線。
 */
export function createCometTrailMaterial(
  u: LookUniforms,
  colorHex: string,
  opts: { retainHistory?: boolean; isDimmed?: boolean; isSubject?: boolean } = {},
): THREE.ShaderMaterial {
  const c = new THREE.Color(colorHex);
  const retainHistory = opts.retainHistory ?? true;
  const headFull = COMET_HEAD_FULL_M.toFixed(1);
  const tailLen = COMET_TAIL_LEN_M.toFixed(1);
  const decayPow = COMET_TAIL_DECAY_POWER.toFixed(2);
  const histAlpha = COMET_HISTORY_OPACITY.toFixed(3);
  const dimAlpha = COMET_DIMMED_OPACITY.toFixed(3);
  const pxScale = (px: number) => (px * WORLD_PER_PX_PER_M).toFixed(6);
  return new THREE.ShaderMaterial({
    uniforms: {
      ...u,
      uColor: { value: new THREE.Vector3(c.r, c.g, c.b) },
      uRiderHeadDist: { value: -1e6 },
      uRiderOpacity: { value: 1 },
      uOverview: { value: 0 },
      uFadeOff: { value: 0 },
      uRetainHistory: { value: retainHistory ? 1 : 0 },
      uDimmed: { value: opts.isDimmed ? 1 : 0 },
      uSubjectBoost: { value: opts.isSubject ? 1.18 : 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aPerp;
      attribute float aSide;
      attribute float aDist;
      uniform float uRiderHeadDist;
      uniform float uOverview;
      uniform float uRetainHistory;
      uniform float uDimmed;
      uniform float uSubjectBoost;
      varying float vSide;
      varying float vDist;
      varying float vCamDist;
      varying vec3 vWorld;
      void main() {
        float camDist = distance(cameraPosition, position);
        float baseW = max(
          clamp(camDist * ${MAP3D_ROUTE_WIDTH_RATIO.toFixed(4)}, ${MAP3D_ROUTE_WIDTH_MIN_M.toFixed(1)}, ${MAP3D_ROUTE_WIDTH_MAX_M.toFixed(1)}),
          camDist * ${(MAP3D_ROUTE_WIDTH_RATIO * MAP3D_ROUTE_OVERVIEW_WIDTH_FACTOR).toFixed(5)}
        );
        float behind = max(0.0, uRiderHeadDist - aDist);
        float tailU = clamp((behind - ${headFull}) / (${tailLen} - ${headFull}), 0.0, 1.0);
        float taper = pow(tailU, 0.7);
        // 世界寬度：彗頭粗飽滿、往尾端收窄
        float worldW = baseW * mix(2.7, mix(0.85, 1.25, uRetainHistory), taper) * uSubjectBoost;
        // 螢幕保底像素寬度：高空鏡頭下彗頭與拖尾依然粗亮清楚，不縮成細絲
        float tailEndMinPx = mix(${pxScale(COMET_TAIL_MIN_PX)}, ${pxScale(COMET_HISTORY_MIN_PX)}, uRetainHistory);
        float pxW = camDist * mix(${pxScale(COMET_HEAD_MIN_PX)}, tailEndMinPx, taper) * uSubjectBoost;
        float fullW = max(worldW, pxW);
        // 個人版非主角：較細的淡彗星
        float dimW = max(baseW * mix(1.3, 0.48, taper), camDist * mix(${pxScale(COMET_HEAD_MIN_PX * 0.58)}, ${pxScale(COMET_TAIL_MIN_PX * 0.5)}, taper));
        float width = mix(fullW, dimW, uDimmed);
        // 終點拉遠俯瞰：保留軌跡維持醒目粗度
        float overviewW = max(baseW * 1.45, camDist * ${pxScale(COMET_OVERVIEW_MIN_PX)});
        width = mix(width, mix(width, overviewW, uRetainHistory), uOverview);
        float hw = width * 0.5;
        vec3 p = position + vec3(aPerp.x, 0.0, aPerp.y) * aSide * hw;
        p.y += hw * 0.24;
        vSide = aSide;
        vDist = aDist;
        vCamDist = camDist;
        vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uRiderHeadDist;
      uniform float uRiderOpacity;
      uniform float uOverview;
      uniform float uRetainHistory;
      uniform float uDimmed;
      varying float vSide;
      varying float vDist;
      varying float vCamDist;
      varying vec3 vWorld;
      ${COMMON_FRAG}
      void main() {
        float behind = uRiderHeadDist - vDist;
        if (behind < -3.0 || uRiderOpacity <= 0.005) discard;
        if (uRetainHistory < 0.5 && behind > ${tailLen}) discard;

        float s = abs(vSide);
        float fadeHead = smoothstep(-3.0, 8.0, behind);
        float tailU = clamp((behind - ${headFull}) / (${tailLen} - ${headFull}), 0.0, 1.0);
        float decay = pow(1.0 - tailU, ${decayPow});
        vec3 vividCol = min(vec3(1.0), uColor * 1.18 + vec3(0.05));

        if (uDimmed > 0.5) {
          // 個人版非主角：只留淡彗星，不留歷史線
          float core = 1.0 - smoothstep(0.10, 0.42, s);
          float halo = exp(-s * s * 2.6);
          vec3 col = mix(vividCol, vec3(1.0), core * 0.55 * decay);
          col = applyFog(col, vCamDist, vWorld);
          float a = (core * 0.9 + halo * 0.55) * decay * ${dimAlpha} * (1.0 - uOverview * 0.6) * fadeHead * uRiderOpacity;
          if (a <= 0.004) discard;
          gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
          return;
        }

        float histBase = uRetainHistory > 0.5 ? ${histAlpha} : 0.0;
        float intensity = mix(histBase, 1.0, decay);
        float vis = uRetainHistory > 0.5
          ? mix(intensity, max(intensity, 0.96), uOverview)
          : intensity * (1.0 - uOverview * 0.55);

        // 彗頭白亮內芯＋高飽和車手色中帶＋寬柔外暈
        float hotness = pow(1.0 - clamp(behind / (${tailLen} * 0.62), 0.0, 1.0), 1.35);
        float core = 1.0 - smoothstep(0.08, 0.34, s);
        float body = 1.0 - smoothstep(0.24, 0.60, s);
        float halo = exp(-s * s * 2.0);
        float pulse = 1.0 + 0.10 * hotness * sin(behind * 0.04 - uTime * 8.5);

        vec3 white = vec3(1.0, 1.0, 1.0);
        vec3 col = mix(vividCol, white, core * (0.28 + 0.72 * hotness));
        col = min(vec3(1.0), col * (1.0 + 0.25 * hotness + 0.15 * uWNight));

        float historyShape = core * 0.98 + body * 0.78 + halo * 0.32;
        float cometShape = core * 1.0 + body * 0.92 + halo * (0.72 + 0.28 * uWNight);
        float shape = mix(historyShape, cometShape, decay);
        float alpha = clamp(shape * vis * pulse * fadeHead * uRiderOpacity, 0.0, 1.0);
        if (alpha <= 0.004) discard;
        col = applyFog(col, vCamDist, vWorld);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: retainHistory ? -6 : opts.isSubject ? -5 : -3,
    polygonOffsetUnits: retainHistory ? -6 : opts.isSubject ? -5 : -3,
    side: THREE.DoubleSide,
  });
}

/** 彗星頭發光光暈材質（加法混合，每位活躍車手 1 點，提供高空一眼可見的彗頭發光感） */
export function createCometHeadGlowMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mv.z);
        gl_PointSize = clamp(aSize * 12000.0 / dist, 38.0, 96.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWNight;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        if (vAlpha <= 0.005) discard;
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q);
        if (r > 1.0) discard;
        float inner = exp(-r * r * 9.5);
        float outer = exp(-r * r * 2.8) * (1.0 - smoothstep(0.65, 1.0, r));
        vec3 col = mix(vColor, vec3(1.0), inner * 0.85);
        float strength = (inner * 0.55 + outer * 0.45) * (0.72 + 0.45 * uWNight) * vAlpha;
        gl_FragColor = vec4(col * strength, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
}

/** 彗星拖尾粒子材質：高空鏡頭下依然大而醒目的閃耀粒子（每顆獨立顏色、大小與衰減透明度） */
export function createCometParticleMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mv.z);
        gl_PointSize = clamp(aSize * 9600.0 / dist, 7.0, 28.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWNight;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        if (vAlpha <= 0.005) discard;
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float r = length(q);
        if (r > 1.0) discard;
        float core = 1.0 - smoothstep(0.0, 0.42, r);
        float ring = 1.0 - smoothstep(0.32, 0.72, r);
        float glow = exp(-r * r * 2.8);
        vec3 vivid = min(vec3(1.0), vColor * 1.15 + vec3(0.06));
        vec3 col = mix(vivid, vec3(1.0), core * 0.82);
        float boost = 1.0 + 0.28 * uWNight;
        float a = clamp((core * 1.0 + ring * 0.72 + glow * 0.58) * vAlpha * boost, 0.0, 1.0);
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}
