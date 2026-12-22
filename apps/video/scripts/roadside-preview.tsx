/** 僅供 render-roadside-stills.ts 驗收，正式入口不註冊此鏡頭。 */
import { NoToneMapping } from 'three';
import { getWeatherPalette } from '../src/toon/weatherMath.js';
import { ThreeCanvas } from '@remotion/three';
import { registerRoot, Still } from 'remotion';
import type { RecapScene } from '@cgel/shared';
import { RemotionRoot } from '../src/Root.js';
import { RECAP_VIDEO_FPS } from '../src/painted/constants.js';
import { buildSyntheticLongRouteSceneFixture } from '../src/painted/fixtures/syntheticLongRouteScene.js';
import { PaintedScene3D } from '../src/painted/PaintedScene3D.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import { adaptRecapScene } from '../src/painted/sceneAdapter.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { sampleRouteAtDistance } from '../src/toon/routeMath.js';

type View = { scene: RecapScene; frame: number; dist: number; side: number; targetY: number; view?: number[] };

function Detail({ scene, frame, dist, side, targetY, view }: View) {
  const adapted = adaptRecapScene(scene);
  const timeline = buildPaintedTimeline(scene, RECAP_VIDEO_FPS, adapted);
  const track = computePaintedCameraTrack(adapted, timeline);
  const p = sampleRouteAtDistance(adapted.route, dist);
  const point = (along: number, offset: number, up: number): [number, number, number] =>
    [p.x + along * p.tx + offset * p.rx, p.y + up, p.z + along * p.tz + offset * p.rz];
  const [along = -12, offset = -side * 11, rise = 11, aim = side * 12, fov = 35] = view ?? [];
  track[frame] = {
    ...track[frame]!, trackingRiders: undefined, position: point(along, offset, targetY + rise), target: point(0, aim, targetY), fov,
  };
  return (
    <ThreeCanvas width={1920} height={1080} dpr={1} gl={{ antialias: true, toneMapping: NoToneMapping }}>
      <color attach="background" args={[getWeatherPalette('sunny').skyMid]} />
      <PaintedScene3D adapted={adapted} timeline={timeline} cameraTrack={track}
        frame={frame} fps={RECAP_VIDEO_FPS} weather="sunny" />
    </ThreeCanvas>
  );
}

registerRoot(() => (
  <>
    <RemotionRoot />
    <Still id="roadside-detail" component={Detail} width={1920} height={1080}
      defaultProps={{ scene: buildSyntheticLongRouteSceneFixture(10), frame: 209, dist: 641, side: 1, targetY: 2 }} />
  </>
));
