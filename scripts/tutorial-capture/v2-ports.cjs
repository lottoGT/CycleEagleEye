// Preload before V2 Remotion renderer.
// Restricts ports strictly to 3920-3929 (within task card range 3920-3934).
const child = require('node:child_process');
const path = require('node:path');
const spawn = child.spawn;
child.spawn = function (file, args, options) {
  if (Array.isArray(args) && args.includes('--remote-debugging-port=0')) {
    args = args.map((arg) => (arg === '--remote-debugging-port=0' ? '--remote-debugging-port=3929' : arg));
  }
  return spawn(file, args, options);
};
const ports = require(path.join(path.dirname(require.resolve('@remotion/renderer')), 'get-port.js'));
const choose = ports.getDesiredPort;
ports.getDesiredPort = (opts) => choose({ ...opts, from: 3920, to: 3928, desiredPort: undefined });
