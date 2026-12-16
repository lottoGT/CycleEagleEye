/**
 * 手繪水彩／油彩感後製濾鏡（T-20261125-09）：
 * 使用 three 內建的 `three/examples/jsm/postprocessing/`（EffectComposer + RenderPass + ShaderPass）
 * 實作四象限 Kuwahara 油彩濾鏡與細微水彩紙紋，讓草浪、樹冠、山巒與積雲呈現柔和筆觸感，
 * 並以適中混合權重保留遠方車手與公路車輪廓可讀性。
 */
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

const KUWAHARA_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1080, 1920) },
    uStrength: { value: 0.72 },
    uPaperGrain: { value: 0.025 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uStrength;
    uniform float uPaperGrain;
    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(127.1, 311.7));
      p += dot(p, p + 34.53);
      return fract(p.x * p.y);
    }

    float paperNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
        mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    void main() {
      vec2 texel = 1.0 / uResolution;
      vec4 orig = texture2D(tDiffuse, vUv);

      // 四象限 Kuwahara 油彩濾鏡（取樣步距 1.5 px、每象限 3x3 = 9 點，共 36 次取樣，兼顧筆觸感與渲染速度）
      vec3 mean[4];
      vec3 sqMean[4];
      for (int k = 0; k < 4; k++) {
        mean[k] = vec3(0.0);
        sqMean[k] = vec3(0.0);
      }

      float stepPx = 1.65;
      for (int j = -2; j <= 0; j++) {
        for (int i = -2; i <= 0; i++) {
          vec3 c0 = texture2D(tDiffuse, vUv + vec2(float(i), float(j)) * texel * stepPx).rgb;
          mean[0] += c0;
          sqMean[0] += c0 * c0;

          vec3 c1 = texture2D(tDiffuse, vUv + vec2(float(-i), float(j)) * texel * stepPx).rgb;
          mean[1] += c1;
          sqMean[1] += c1 * c1;

          vec3 c2 = texture2D(tDiffuse, vUv + vec2(float(i), float(-j)) * texel * stepPx).rgb;
          mean[2] += c2;
          sqMean[2] += c2 * c2;

          vec3 c3 = texture2D(tDiffuse, vUv + vec2(float(-i), float(-j)) * texel * stepPx).rgb;
          mean[3] += c3;
          sqMean[3] += c3 * c3;
        }
      }

      float invN = 1.0 / 9.0;
      float minVar = 1e6;
      vec3 bestCol = orig.rgb;
      for (int k = 0; k < 4; k++) {
        vec3 m = mean[k] * invN;
        vec3 s = abs(sqMean[k] * invN - m * m);
        float v = s.r + s.g + s.b;
        if (v < minVar) {
          minVar = v;
          bestCol = m;
        }
      }

      // 柔和融合油彩筆觸與原始細節（保持柔和、不把小面積車手抹糊）
      vec3 col = mix(orig.rgb, bestCol, uStrength);

      // 細微手繪水彩紙纖維質感（固定螢幕座標，零閃爍）
      float grain = paperNoise(vUv * uResolution * 0.16) * 0.65
                  + paperNoise(vUv * uResolution * 0.42 + vec2(17.3, 9.1)) * 0.35;
      col *= (1.0 + (grain - 0.5) * uPaperGrain * 2.0);

      // 柔和暖亮高光微調（仿動畫手繪水彩溫潤調性）
      col = pow(max(col, vec3(0.0)), vec3(0.985));

      gl_FragColor = vec4(col, orig.a);
    }
  `,
};

export function PainterlyPostProcess() {
  const { gl, scene, camera, size } = useThree();

  const composer = useMemo(() => {
    const rt = new THREE.WebGLRenderTarget(size.width, size.height, {
      type: THREE.UnsignedByteType,
      colorSpace: THREE.SRGBColorSpace,
    });
    const comp = new EffectComposer(gl, rt);
    comp.setSize(size.width, size.height);
    const renderPass = new RenderPass(scene, camera);
    const kuwaharaPass = new ShaderPass(KUWAHARA_SHADER);
    kuwaharaPass.uniforms.uResolution!.value.set(size.width, size.height);
    comp.addPass(renderPass);
    comp.addPass(kuwaharaPass);
    return { comp, rt, renderPass, kuwaharaPass };
  }, [gl, scene, camera, size.width, size.height]);

  useEffect(() => {
    composer.comp.setSize(size.width, size.height);
    composer.kuwaharaPass.uniforms.uResolution!.value.set(size.width, size.height);
    return () => {
      composer.rt.dispose();
      composer.comp.dispose();
    };
  }, [composer, size.width, size.height]);

  // priority = 1 接管 R3F 預設繪製，確保 Remotion 每一格都經過 Kuwahara 油彩後製管線
  useFrame(() => {
    composer.comp.render();
  }, 1);

  return null;
}
