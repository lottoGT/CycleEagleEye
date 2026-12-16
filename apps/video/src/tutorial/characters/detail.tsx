import { createContext, useContext, type ReactNode } from 'react';

interface Segments {
  sphere: [number, number];
  eye: [number, number];
  capsule: [number, number];
  torus: [number, number];
  wheel: [number, number];
}

// 球面是經緯分段；膠囊是端蓋、圓周；圓環是管徑、環周。
const close: Segments = {
  sphere: [32, 24], eye: [16, 12], capsule: [8, 24], torus: [12, 32], wheel: [12, 64],
};
const wide: Segments = {
  sphere: [20, 14], eye: [12, 8], capsule: [4, 12], torus: [6, 32], wheel: [8, 40],
};
const DetailContext = createContext(close);

export function CharacterDetail({ distant, children }: { distant: boolean; children: ReactNode }) {
  return <DetailContext.Provider value={distant ? wide : close}>{children}</DetailContext.Provider>;
}

export function useCharacterDetail() {
  return useContext(DetailContext);
}
