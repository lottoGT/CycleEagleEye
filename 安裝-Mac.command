#!/bin/bash
# 點兩下這個檔案就會打開終端機，執行 CycleEagleEye 安裝精靈。
# 第一次被 macOS 擋下時：到「系統設定 → 隱私權與安全性」按「強制打開」（詳見 README）。
cd "$(dirname "$0")" || exit 1
/bin/bash scripts/install/install-mac.sh "$@"
status=$?
echo
echo "（可以關掉這個視窗了）"
exit $status
