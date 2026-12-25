/**
 * 替換 .app 的獨立小程式（/bin/sh）。主行程啟動它之後就結束；所有值都用引數傳，不拼接進腳本。
 * 流程：等舊程式結束 → 舊版改名備份 → 新版就位 → 開啟新版 → 等它寫 started-ok。
 * 新版結束、寫 start-failed 或逾時 → 關掉它、換回舊版與資料庫、開啟舊版。結果寫 apply-result.json。
 *
 * 和新版的約定（以後的版本都要遵守）：主視窗與 server 就緒後寫 <workDir>/started-ok；
 * 確定起不來時寫 <workDir>/start-failed。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const STARTED_OK_FILE = 'started-ok';
export const START_FAILED_FILE = 'start-failed';
export const APPLY_RESULT_FILE = 'apply-result.json';
export const STAGED_PREFIX = '.cgel-update-';
export const BACKUP_PREFIX = '.cgel-backup-';

export const APPLY_SCRIPT = `#!/bin/sh
# CycleEagleEye 更新替換程式（由主程式產生，勿手動執行）
old_pid=$1
app=$2
staged=$3
backup=$4
new_exe=$5
old_exe=$6
work=$7
data=$8
dbbak=$9
exit_timeout=\${10}
start_timeout=\${11}

result() {
  printf '%s\\n' "$1" > "$work/${APPLY_RESULT_FILE}.tmp" && mv -f "$work/${APPLY_RESULT_FILE}.tmp" "$work/${APPLY_RESULT_FILE}"
}
fail() {
  echo "失敗：$1"
  result "{\\"ok\\":false,\\"reason\\":\\"$1\\"}"
}
launch() {
  # 不用 nohup：macOS 在沒有終端機的行程裡 nohup 會直接失敗
  "$app/Contents/MacOS/$1" </dev/null >/dev/null 2>&1 &
  launched=$!
  echo "啟動 $1 pid=$launched"
}
# 只允許動 app 旁邊、名稱是自己產生的那兩個資料夾
own_path() {
  case "$(basename "$1")" in
    ${STAGED_PREFIX}*.app | ${BACKUP_PREFIX}*.app) ;;
    *) return 1 ;;
  esac
  [ "$(dirname "$1")" = "$(dirname "$app")" ]
}

case "$app" in
  /*.app) ;;
  *) fail bad_path; exit 1 ;;
esac
if ! own_path "$staged" || ! own_path "$backup"; then
  fail bad_path
  exit 1
fi

i=0
while kill -0 "$old_pid" 2>/dev/null; do
  if [ "$i" -ge $((exit_timeout * 5)) ]; then
    rm -rf "$staged"
    fail old_still_running
    exit 1
  fi
  i=$((i + 1))
  sleep 0.2
done

rm -f "$work/${STARTED_OK_FILE}" "$work/${START_FAILED_FILE}"
if [ ! -x "$staged/Contents/MacOS/$new_exe" ] || [ -e "$backup" ] || ! mv "$app" "$backup"; then
  rm -rf "$staged"
  fail swap_failed
  launch "$old_exe"
  exit 1
fi
if ! mv "$staged" "$app"; then
  mv "$backup" "$app"
  rm -rf "$staged"
  fail swap_failed
  launch "$old_exe"
  exit 1
fi

launch "$new_exe"
new_pid=$launched
kids=""
reason=new_timeout
i=0
while [ "$i" -lt "$start_timeout" ]; do
  if [ -f "$work/${STARTED_OK_FILE}" ]; then
    rm -rf "$backup"
    result '{"ok":true}'
    echo "更新完成"
    exit 0
  fi
  if [ -f "$work/${START_FAILED_FILE}" ]; then
    reason=new_reported_failure
    break
  fi
  if ! kill -0 "$new_pid" 2>/dev/null; then
    reason=new_exited
    break
  fi
  kids="$kids $(pgrep -P "$new_pid" 2>/dev/null | tr '\\n' ' ')"
  i=$((i + 1))
  sleep 1
done

echo "新版沒有啟動成功：\${reason}，換回舊版"
kids="$kids $(pgrep -P "$new_pid" 2>/dev/null | tr '\\n' ' ')"
kill "$new_pid" 2>/dev/null
i=0
while kill -0 "$new_pid" 2>/dev/null && [ "$i" -lt 100 ]; do
  i=$((i + 1))
  sleep 0.1
done
kill -9 "$new_pid" 2>/dev/null
# 新版留下的 server／路由引擎子行程（只停記錄到的 PID，而且要還在用新版安裝位置或已成孤兒）
for k in $kids; do
  parent=$(ps -o ppid= -p "$k" 2>/dev/null | tr -d ' ')
  if [ "$parent" = 1 ] || [ "$parent" = "$new_pid" ]; then
    kill "$k" 2>/dev/null
    # 等它真的結束再還原資料庫；server 收尾時還會動 -wal
    i=0
    while kill -0 "$k" 2>/dev/null && [ "$i" -lt 100 ]; do
      i=$((i + 1))
      sleep 0.1
    done
    kill -9 "$k" 2>/dev/null
  fi
done

if ! mv "$app" "$staged"; then
  fail rollback_failed
  exit 1
fi
if ! mv "$backup" "$app"; then
  fail rollback_failed
  exit 1
fi
rm -rf "$staged"

if [ -d "$dbbak" ]; then
  for f in "$dbbak"/*.sqlite; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    rm -f "$data/$name" "$data/$name-wal" "$data/$name-shm"
    cp -p "$f" "$data/$name"
    [ -f "$f-wal" ] && cp -p "$f-wal" "$data/$name-wal"
    [ -f "$f-shm" ] && cp -p "$f-shm" "$data/$name-shm"
  done
fi
fail "$reason"
launch "$old_exe"
exit 1
`;

export interface ApplyArgs {
  oldPid: number;
  appPath: string;
  stagedPath: string;
  backupPath: string;
  newExecutable: string;
  oldExecutable: string;
  workDir: string;
  dataDir: string;
  dbBackupDir: string;
  exitTimeoutS: number;
  startTimeoutS: number;
}

/** 寫出腳本並以獨立行程啟動（主行程結束後它繼續跑）；輸出記在 <workDir>/apply.log */
export function launchApplyHelper(a: ApplyArgs, env: NodeJS.ProcessEnv): ChildProcess {
  fs.mkdirSync(a.workDir, { recursive: true });
  const script = path.join(a.workDir, 'apply.sh');
  fs.writeFileSync(script, APPLY_SCRIPT, { mode: 0o700 });
  fs.rmSync(path.join(a.workDir, APPLY_RESULT_FILE), { force: true });
  const log = fs.openSync(path.join(a.workDir, 'apply.log'), 'w');
  const child = spawn(
    '/bin/sh',
    [
      script,
      String(a.oldPid),
      a.appPath,
      a.stagedPath,
      a.backupPath,
      a.newExecutable,
      a.oldExecutable,
      a.workDir,
      a.dataDir,
      a.dbBackupDir,
      String(a.exitTimeoutS),
      String(a.startTimeoutS),
    ],
    { detached: true, stdio: ['ignore', log, log], env },
  );
  fs.closeSync(log);
  child.unref();
  return child;
}

export function readApplyResult(workDir: string): { ok: boolean; reason?: string } | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workDir, APPLY_RESULT_FILE), 'utf8')) as {
      ok?: unknown;
      reason?: unknown;
    };
    if (typeof data.ok !== 'boolean') return null;
    return data.ok ? { ok: true } : { ok: false, reason: String(data.reason ?? 'unknown') };
  } catch {
    return null;
  }
}
