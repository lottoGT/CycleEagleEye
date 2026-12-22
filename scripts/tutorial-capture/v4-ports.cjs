// Preload before the renderer. Reserve 3949 for its one shared headless browser.
const child = require('node:child_process');
const path = require('node:path');
const spawn = child.spawn;
child.spawn = function (file, args, options) {
  if (Array.isArray(args) && args.includes('--remote-debugging-port=0')) {
    args = args.map((arg) => (arg === '--remote-debugging-port=0' ? '--remote-debugging-port=3949' : arg));
  }
  return spawn(file, args, options);
};
const ports = require(path.join(path.dirname(require.resolve('@remotion/renderer')), 'get-port.js'));
const choose = ports.getDesiredPort;
ports.getDesiredPort = (opts) => choose({ ...opts, from: 3940, to: 3948, desiredPort: undefined });
