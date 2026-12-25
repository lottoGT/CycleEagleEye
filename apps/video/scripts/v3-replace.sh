#!/bin/sh
# 換素材：只重出指定鏡頭再接回成片。用法（repo 根目錄）：sh apps/video/scripts/v3-replace.sh <D> S05 [S09 …]
set -e
D=$1
shift
[ $# -gt 0 ] || { echo "要指定鏡號，例如 S05"; exit 1; }
node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v3-render.ts "$D" render "$@"
node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v3-render.ts "$D" stills "$@"
node --import tsx apps/video/scripts/v3-export.ts "$D"
