import { RequestError } from '../fake-rider/client.js';
import { resolveSupportHostCookie, SupportClient } from './client.js';
import { help, options } from './options.js';
import { runSupport } from './run.js';

async function main(args: string[]) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  const opts = options(args);
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  try {
    const client = new SupportClient(opts.origin);
    const hostCookie = await resolveSupportHostCookie(client, opts);
    if (!hostCookie) {
      throw new Error('須提供主辦人憑證以輪詢快照（--host-cookie 或環境變數 HOST_COOKIE_FILE / HOST_COOKIE / ADMIN_PASSCODE）');
    }

    const inviteToken = opts.inviteToken ?? await client.ensureInviteToken(opts.eventId!, opts.name, hostCookie);
    const joined = await client.join(inviteToken);
    if (joined.endsAt <= Date.now()) {
      throw new Error('活動已結束');
    }

    const log = (message: string) => {
      const ts = new Date().toLocaleTimeString('zh-TW', { hour12: false });
      console.log(`${ts} [${joined.name}] ${message}`);
    };

    await runSupport({
      client,
      joined,
      hostCookie,
      role: opts.role,
      maxSpeedKmh: opts.maxSpeedKmh,
      pollMs: opts.pollMs,
      reportMs: opts.reportMs,
      seed: opts.seed,
      offlineTest: opts.offlineTest,
      afterEndProbe: opts.afterEndProbe,
      signal: abort.signal,
      log,
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

main(process.argv.slice(2)).catch(e => {
  const safe = e instanceof RequestError || (e?.constructor === Error && /^[\u3400-\u9fff-]/u.test(e.message));
  console.error(safe ? e.message : '執行失敗，請檢查參數、測試伺服器與活動路線。');
  process.exitCode = 1;
});
