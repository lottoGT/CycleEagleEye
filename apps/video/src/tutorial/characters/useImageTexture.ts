/**
 * 讀圖片當 three.js 貼圖；讀完才讓 Remotion 截這一格（delayRender）。
 * 網址每格不同時（觀戰室錄影的逐格 JPG）也可以用：換網址就重新讀、釋放舊貼圖。
 */
import { useLayoutEffect, useState } from 'react';
import { continueRender, delayRender } from 'remotion';
import * as THREE from 'three';

export function useImageTexture(url: string | null): THREE.Texture | null {
  const [state, setState] = useState<{ url: string; tex: THREE.Texture } | null>(null);
  useLayoutEffect(() => {
    if (!url) return undefined;
    let cancelled = false;
    const handle = delayRender(`貼圖 ${url}`);
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        if (cancelled) {
          tex.dispose();
        } else {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 8;
          setState((prev) => {
            prev?.tex.dispose();
            return { url, tex };
          });
        }
        continueRender(handle);
      },
      undefined,
      () => {
        // 讀不到就顯示關掉的螢幕，不讓整支渲染失敗
        continueRender(handle);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [url]);
  return state && url ? state.tex : null;
}
