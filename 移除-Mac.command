#!/bin/bash
# 點兩下這個檔案就會打開終端機，執行 CycleEagleEye 移除精靈：一步一步問，只移除本程式裝的東西。
# 第一次被 macOS 擋下時：到「系統設定 → 隱私權與安全性」按「強制打開」（詳見 README）。
# 只想看會刪什麼：在終端機執行 ./移除-Mac.command --dry-run
cd "$(dirname "$0")" || exit 1
# 移除精靈會先把自己複製到暫存資料夾再執行（最後一步會把這個專案資料夾移到垃圾桶）
CGEL_FROM_COMMAND=1 exec /bin/bash scripts/install/uninstall-mac.sh "$@"
