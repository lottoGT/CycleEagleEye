import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LayerToggles } from './LayerToggles.js';
import { DEFAULT_LAYERS } from './present.js';

describe('LayerToggles', () => {
  it('hides traffic toggle unless trafficAvailable is true', () => {
    const hiddenHtml = renderToStaticMarkup(
      <LayerToggles layers={DEFAULT_LAYERS} onToggle={() => {}} />,
    );
    expect(hiddenHtml).not.toContain('即時車流');

    const shownHtml = renderToStaticMarkup(
      <LayerToggles layers={DEFAULT_LAYERS} onToggle={() => {}} trafficAvailable />,
    );
    expect(shownHtml).toContain('即時車流');
    expect(shownHtml).toContain('aria-pressed="true"');
  });

  it('hides roadAlerts toggle unless roadAlertsAvailable is true and defaults to pressed', () => {
    const hiddenHtml = renderToStaticMarkup(
      <LayerToggles layers={DEFAULT_LAYERS} onToggle={() => {}} />,
    );
    expect(hiddenHtml).not.toContain('道路管制');

    const shownHtml = renderToStaticMarkup(
      <LayerToggles layers={DEFAULT_LAYERS} onToggle={() => {}} roadAlertsAvailable counts={{ roadAlerts: 2 }} />,
    );
    expect(shownHtml).toContain('道路管制');
    expect(shownHtml).toContain('aria-pressed="true"');
  });

  it('shows rider trails toggle only when trailsAvailable is true, and hides route layers in no-route mode', () => {
    const hiddenHtml = renderToStaticMarkup(
      <LayerToggles layers={DEFAULT_LAYERS} onToggle={() => {}} />,
    );
    expect(hiddenHtml).not.toContain('車手軌跡');

    const freeRideHtml = renderToStaticMarkup(
      <LayerToggles
        layers={DEFAULT_LAYERS}
        onToggle={() => {}}
        trailsAvailable
        routeLayersAvailable={false}
        counts={{ trails: 3 }}
      />,
    );
    expect(freeRideHtml).toContain('車手軌跡');
    expect(freeRideHtml).toContain('aria-pressed="true"');
    expect(freeRideHtml).not.toContain('超商');
    expect(freeRideHtml).not.toContain('路名');
  });
});
