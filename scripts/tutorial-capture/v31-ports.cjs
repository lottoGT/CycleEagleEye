// The recap worker inherits --require. Keep even its internal Remotion static server in the capture range.
const path = require('node:path');
const ports = require(path.join(path.dirname(require.resolve('@remotion/renderer')), 'get-port.js'));
const choose = ports.getDesiredPort;
ports.getDesiredPort = (opts) => choose({ ...opts, from: 3950, to: 3999, desiredPort: undefined });
