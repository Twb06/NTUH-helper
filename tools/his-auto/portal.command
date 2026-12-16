#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
bash "$DIR/update.sh" --quiet || true

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ ! -x "$CHROME" ]; then
    echo "找不到 Google Chrome（$CHROME），請確認已安裝 Chrome。"
    exit 1
fi

"$CHROME" --user-data-dir="$DIR/Profile" --auto-open-devtools-for-tabs "https://portal.ntuh.gov.tw/" >/dev/null 2>&1 &
