import { Cartesian2, Cartesian3, Cartographic, SceneMode, type Cesium3DTileset, type Scene } from 'cesium';
import { placeLabel, type LabelBox } from './labelPlacement.js';
import type { RiderMotion } from './riderMotion.js';

/** 跟光點用同一條內插軌跡。每幀只移動現有標籤，不觸發 React 更新。 */
export function createLabelProjector(scene: Scene, motion: RiderMotion, nodes: Map<string, HTMLButtonElement>) {
  const geo = new Cartographic();
  const world = new Cartesian3();
  const screen = new Cartesian2();
  const markers = new Map<string, LabelBox>();
  const busy: LabelBox[] = [];
  const placements = new Map<HTMLButtonElement, LabelBox>();
  // Google 3D Tiles 的射線取高比投影昂貴，移動數公尺或圖磚更新後再重取。
  const heights = new Map<string, { at: number; height: number }>();
  return (tiles: Cesium3DTileset | null, focusedId: string | null) => {
    if (!nodes.size) return;
    const now = performance.now();
    const { clientWidth: width, clientHeight: height } = scene.canvas;
    if (!tiles || heights.size > 500) heights.clear();
    busy.length = 0;
    placements.clear();
    markers.clear();
    for (const id of motion.ids()) {
      const sample = motion.sample(id, now);
      if (!sample) continue;
      Cartographic.fromDegrees(sample.lng, sample.lat, 0, geo);
      if (tiles) {
        const key = `${sample.lat.toFixed(5)},${sample.lng.toFixed(5)}`;
        const hit = heights.get(key);
        if (hit && now - hit.at < 1000) geo.height = hit.height;
        else {
          geo.height = tiles.getHeight(geo, scene) ?? hit?.height ?? 0;
          heights.set(key, { at: now, height: geo.height });
        }
      } else if (scene.mode === SceneMode.SCENE3D) {
        geo.height = scene.globe.getHeight(geo) ?? 0;
      }
      Cartesian3.fromRadians(geo.longitude, geo.latitude, geo.height, undefined, world);
      const point = scene.cartesianToCanvasCoordinates(world, screen);
      if (!point || point.x < 0 || point.y < 0 || point.x > width || point.y > height) continue;
      const marker = { x: Math.round(point.x) - 15, y: Math.round(point.y) - 15, width: 30, height: 30 };
      markers.set(id, marker);
      busy.push(marker);
    }

    // 先排跟隨的車手，再按標籤加入順序，避免排名互換時搶位置。
    const place = (node: HTMLButtonElement, id: string) => {
      const dot = markers.get(id);
      const box = dot && placeLabel(dot.x + 15, dot.y + 15, node.offsetWidth, node.offsetHeight, width, height, busy);
      if (!box) return;
      busy.push(box);
      placements.set(node, box);
    };
    const focused = focusedId && nodes.get(focusedId);
    if (focusedId && focused) place(focused, focusedId);
    for (const [id, node] of nodes) if (id !== focusedId) place(node, id);

    // 讀完所有尺寸才寫入樣式，避免在同一幀反覆排版。
    for (const node of nodes.values()) {
      const box = placements.get(node);
      node.toggleAttribute('data-placed', !!box);
      if (box) node.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
    }
  };
}
