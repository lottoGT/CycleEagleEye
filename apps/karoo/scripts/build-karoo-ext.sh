#!/usr/bin/env bash
# 從原始碼建置 karoo-ext 並發佈到 ~/.m2（mavenLocal），省去 GitHub Packages 權杖。
#
# 用法：apps/karoo/scripts/build-karoo-ext.sh [karoo-ext 原始碼目錄]
#   沒給目錄時依序找：$KAROO_EXT_SRC、<repo>/vendor/karoo-ext；都沒有就從官方 GitHub clone 固定的 commit。
# 需要：JDK 17+（JAVA_HOME）、Android SDK（ANDROID_HOME 或 apps/karoo/local.properties 的 sdk.dir）。
# 原始碼目錄不會被修改：先複製到暫存目錄再建置。
set -euo pipefail

KAROO_EXT_REPO="https://github.com/hammerheadnav/karoo-ext.git"
KAROO_EXT_COMMIT="f79f103"   # 對應 lib/build.gradle.kts libVersion = "1.1.9"

here="$(cd "$(dirname "$0")/.." && pwd)"          # apps/karoo
repo_root="$(cd "$here/../.." && pwd)"
src="${1:-${KAROO_EXT_SRC:-}}"
if [[ -z "$src" ]]; then
  for c in "$repo_root/vendor/karoo-ext" "$(git -C "$repo_root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null | sed 's|/.git$||')/vendor/karoo-ext"; do
    [[ -d "$c/lib" ]] && { src="$c"; break; }
  done
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/karoo-ext-build.XXXXXX")"
if [[ -n "$src" ]]; then
  echo "karoo-ext 原始碼：$src"
  rsync -a --exclude build --exclude .gradle "$src/" "$work/"
else
  echo "找不到本機原始碼，從 $KAROO_EXT_REPO clone $KAROO_EXT_COMMIT"
  git clone --quiet "$KAROO_EXT_REPO" "$work"
  git -C "$work" checkout --quiet "$KAROO_EXT_COMMIT"
fi

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$sdk" && -f "$here/local.properties" ]]; then
  sdk="$(sed -n 's/^sdk.dir=//p' "$here/local.properties")"
fi
[[ -n "$sdk" ]] || { echo "找不到 Android SDK：設定 ANDROID_HOME 或在 apps/karoo/local.properties 寫 sdk.dir" >&2; exit 1; }
echo "sdk.dir=$sdk" > "$work/local.properties"

cd "$work"
# karoo-ext 的 settings 會讀 USERNAME/TOKEN 環境變數設定 GitHub Packages；只建 lib 不會用到，給空值避免 null
USERNAME="${USERNAME:-}" TOKEN="${TOKEN:-}" ./gradlew --no-daemon -q :lib:publishToMavenLocal
version="$(sed -n 's/^val libVersion = "\(.*\)"/\1/p' lib/build.gradle.kts)"
echo "已發佈 io.hammerhead:karoo-ext:$version 到 ~/.m2/repository"
ls ~/.m2/repository/io/hammerhead/karoo-ext/
rm -rf "$work"
