// Run Vitest serially within V2 allowed ports (3920-3934).
// Relocates dynamic port 0 and desktop mock port 3960 inside 3920-3934, and blocks 3300/17777.
const net = require('node:net');
const listen = net.Server.prototype.listen;
let offset = 0;
net.Server.prototype.listen = function (...args) {
  const options = typeof args[0] === 'object' ? args[0] : null;
  const port = options ? options.port : args[0];
  if (typeof port !== 'number') return listen.apply(this, args);
  const mapped = port === 0 ? 3920 + (offset++ % 13) : port === 3960 ? 3933 : port;
  if (mapped < 3920 || mapped > 3934) throw Error('Unexpected V2 test port ' + port);
  args[0] = options ? { ...options, port: mapped } : mapped;
  return listen.apply(this, args);
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options && typeof options === 'object' && ['127.0.0.1', 'localhost', '::1'].includes(options.host)) {
    if (Number(options.port) === 3960) options.port = 3933;
    if (Number(options.port) === 17777 || Number(options.port) === 3300) throw Error('Production port blocked');
  }
  return connect.apply(this, args);
};
