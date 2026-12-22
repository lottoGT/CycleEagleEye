// Run Vitest serially. Its network tests ask for port 0 and desktop mocks start at 3960.
// Keep the real TCP exchanges while relocating both ends to the V4 sandbox.
const net = require('node:net');
const listen = net.Server.prototype.listen;
let offset = 0;
net.Server.prototype.listen = function (...args) {
  const options = typeof args[0] === 'object' ? args[0] : null;
  const port = options ? options.port : args[0];
  if (typeof port !== 'number') return listen.apply(this, args);
  const mapped = port === 0 ? 3920 + (offset++ % 18) : port === 3960 ? 3938 : port;
  if (mapped < 3920 || mapped > 3949) throw Error('Unexpected test port ' + port);
  args[0] = options ? { ...options, port: mapped } : mapped;
  return listen.apply(this, args);
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options && typeof options === 'object' && ['127.0.0.1', 'localhost', '::1'].includes(options.host)) {
    if (Number(options.port) === 3960) options.port = 3938;
    if (Number(options.port) === 17777 || Number(options.port) === 3300) throw Error('Production port');
  }
  return connect.apply(this, args);
};
