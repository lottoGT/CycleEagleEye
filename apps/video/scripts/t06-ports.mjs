// node --import ./apps/video/scripts/t06-ports.mjs — restrict this process only.
// The worker has no CLI port option. Keep its bundle, inputs and renderer unchanged.
import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.includes('/@remotion/renderer/dist/')) return result;
    if (!/\/(index.mjs|serve-static.js|open-browser.js)$/.test(url)) return result;
    const source = String(result.source)
      .replace('from: 3000,', 'from: 3971,')
      .replace('to: 3100,', 'to: 3979,')
      .replace('--remote-debugging-port=0', '--remote-debugging-port=3970');
    return { ...result, source };
  },
});
