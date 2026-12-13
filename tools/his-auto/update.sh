#!/usr/bin/env bash
set -euo pipefail

QUIET=0
if [ "${1:-}" = "--quiet" ]; then QUIET=1; fi

DIR="$(cd "$(dirname "$0")" && pwd)"
GH_URL="https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/_manager.devtools.js"
HIS_URL="https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js"
HIS_DIR="$DIR/Overrides/hisaw.ntuh.gov.tw/WebApplication/scripts"
IHIS_DIR="$DIR/Overrides/ihisaw.ntuh.gov.tw/WebApplication/InPatient/scripts"
ORIG="$DIR/mainmenu.orig.js"
TARGET="$HIS_DIR/mainmenu.js"
IHIS_TARGET="$IHIS_DIR/mainmenu.js"
TMP_MGR="$DIR/_manager.devtools.js.tmp"
TMP_ORIG="$DIR/mainmenu.orig.js.tmp"

mkdir -p "$HIS_DIR" "$IHIS_DIR"

if [ ! -f "$IHIS_TARGET" ]; then
    cat > "$IHIS_TARGET" <<'EOF'
(function() {
    var s = document.createElement('script');
    s.src = 'https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js';
    (document.head || document.documentElement).appendChild(s);
})();
EOF
fi

if [ ! -f "$ORIG" ]; then
    [ "$QUIET" -eq 0 ] && echo "正在從院內伺服器抓取原始 mainmenu.js ..."
    if curl -fsSL --connect-timeout 3 --max-time 10 "$HIS_URL" -o "$TMP_ORIG" 2>/dev/null \
        && grep -qiE "ShowMenu|MenuItem" "$TMP_ORIG"; then
        mv -f "$TMP_ORIG" "$ORIG"
    else
        rm -f "$TMP_ORIG"
        [ "$QUIET" -eq 0 ] && echo "[提示] 無法直接抓取院內 mainmenu.js，改用動態載入後備檔頭。"
        cat > "$ORIG" <<'EOF'
(function() {
    var s = document.createElement('script');
    s.src = 'https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js?ntuh_orig=1';
    (document.head || document.documentElement).appendChild(s);
})();
EOF
    fi
fi

[ "$QUIET" -eq 0 ] && echo "正在從 GitHub 下載最新 _manager.devtools.js ..."
if ! curl -fsSL --connect-timeout 3 --max-time 20 "$GH_URL" -o "$TMP_MGR" 2>/dev/null; then
    rm -f "$TMP_MGR"
    [ "$QUIET" -eq 0 ] && echo "[提示] 下載失敗（可能無外網、被防火牆阻擋或 Release 尚未建立），維持目前本地版本。"
    exit 0
fi

if ! grep -q "__NTUH_SNIPPET_REGISTRY__" "$TMP_MGR"; then
    rm -f "$TMP_MGR"
    [ "$QUIET" -eq 0 ] && echo "[警告] 下載內容非有效的管理器腳本，已放棄覆蓋。"
    exit 0
fi

{ cat "$ORIG"; printf '\n'; cat "$TMP_MGR"; } > "$TARGET"
rm -f "$TMP_MGR"
[ "$QUIET" -eq 0 ] && echo "[完成] 已建立／更新至最新版 Overrides 與 Snippet 管理器！重新整理 HIS 頁面即可生效。"
