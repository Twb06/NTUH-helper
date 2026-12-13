/* eslint-env node */
// 產生 snippet 管理器：把 scripts/devtools-snippets/*.devtools.js 打包成單一檔案，
// 提供啟用／停用與批次執行面板。由 CI 於建置後自動執行。
//
// 用法：
//   node tools/build-snippet-manager.js
//   node tools/build-snippet-manager.js --only NTUH-diagcertificate-filler,lab-summary
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '../scripts/devtools-snippets');
const OUT_FILE = path.join(DIR, '_manager.devtools.js');
const MANIFEST = path.join(DIR, 'manifest.json');

const runtime = `
(function () {
    'use strict';
    const STATE_KEY = 'ntuh_snippet_manager_state_v1';
    const AUTORUN_KEY = 'ntuh_snippet_manager_autorun';
    const MATCH_ONLY_KEY = 'ntuh_snippet_manager_match_only';
    const MINIMIZE_KEY = 'ntuh_snippet_manager_minimized';
    const registry = window.__NTUH_SNIPPET_REGISTRY__ || [];
    const readState = () => {
        try { return JSON.parse(window.localStorage.getItem(STATE_KEY) || '{}'); } catch (e) { return {}; }
    };
    const readAutorun = () => {
        try { return window.localStorage.getItem(AUTORUN_KEY) === '1'; } catch (e) { return false; }
    };
    const readMatchOnly = () => {
        try {
            const v = window.localStorage.getItem(MATCH_ONLY_KEY);
            return v === null ? true : v === '1';
        } catch (e) { return true; }
    };
    const readMinimized = () => {
        try { return window.localStorage.getItem(MINIMIZE_KEY) === '1'; } catch (e) { return false; }
    };
    const writeState = state => {
        try { window.localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    };
    const escapeRe = s => s.replace(/[.+?^\${}()|[\\]\\\\]/g, '\\\\$&');
    const matchPatternToRegex = pattern => {
        if (!pattern) return null;
        if (pattern === '<all_urls>') return /^https?:\\/\\/.*/i;
        const m = pattern.match(/^(\\*|https?):\\/\\/([^/]+)(\\/.*)$/i);
        if (!m) {
            const esc = escapeRe(pattern).replace(/\\*/g, '.*');
            return new RegExp('^' + esc + '$', 'i');
        }
        const scheme = m[1] === '*' ? 'https?' : escapeRe(m[1]);
        let host = m[2];
        if (host === '*') {
            host = '[^/]+';
        } else if (host.startsWith('*.')) {
            host = '(?:[^/]+\\\\.)?' + escapeRe(host.slice(2)).replace(/\\*/g, '[^/]*');
        } else {
            host = escapeRe(host).replace(/\\*/g, '[^/]*');
        }
        const pathRe = escapeRe(m[3]).replace(/\\*/g, '.*');
        return new RegExp('^' + scheme + '://' + host + pathRe + '$', 'i');
    };
    const matchesUrl = (patterns, href) => {
        if (!Array.isArray(patterns) || patterns.length === 0) return true;
        const url = href || (window.location && window.location.href) || '';
        return patterns.some(p => {
            const re = matchPatternToRegex(p);
            return re ? re.test(url) : false;
        });
    };
    const state = readState();
    registry.forEach(item => { if (typeof state[item.id] !== 'boolean') state[item.id] = true; });
    writeState(state);
    const isEnabled = id => state[id] !== false;
    const run = item => {
        try {
            new Function(item.code)();
            console.log('[manager] ▶ 執行', item.label);
            return true;
        } catch (error) {
            console.error('[manager] ✗ 執行失敗', item.label, error);
            return false;
        }
    };
    const runEnabled = () => {
        const matchOnly = readMatchOnly();
        const href = (window.location && window.location.href) || '';
        const enabled = registry.filter(item => isEnabled(item.id));
        const targets = matchOnly ? enabled.filter(item => matchesUrl(item.matches, href)) : enabled;
        const skipped = enabled.length - targets.length;
        const done = targets.map(run);
        const skipNote = skipped > 0 ? \`（略過非本頁 \${skipped} 支）\` : '';
        setStatus(\`已執行 \${done.filter(Boolean).length} / \${done.length} 支腳本\${skipNote}\`);
    };
    const existing = document.getElementById('ntuh-snippet-manager');
    if (existing) existing.remove();
    const existingFab = document.getElementById('ntuh-sm-fab');
    if (existingFab) existingFab.remove();
    const panel = document.createElement('div');
    panel.id = 'ntuh-snippet-manager';
    panel.style.cssText = 'position:fixed;right:20px;bottom:20px;width:320px;max-height:70vh;overflow:auto;background:#141824;border:1px solid #2d3650;border-radius:10px;z-index:2147483647;font-family:Consolas,monospace;font-size:12px;color:#c8d3e8;box-shadow:0 8px 28px rgba(0,0,0,.45)';
    panel.innerHTML = \`
        <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#2a1f3a;border-bottom:1px solid #2d3650;">
            <strong>🧩 Snippet 管理器</strong>
            <div style="display:flex;align-items:center;gap:4px;">
                <button id="ntuh-sm-min" title="最小化" style="background:none;border:none;color:#7a8aaa;cursor:pointer;font-size:14px;padding:0 4px;">－</button>
                <button id="ntuh-sm-close" title="關閉" style="background:none;border:none;color:#7a8aaa;cursor:pointer;font-size:14px;padding:0 4px;">✕</button>
            </div>
        </div>
        <div style="padding:8px 10px;display:flex;gap:6px;flex-wrap:wrap;">
            <button id="ntuh-sm-run" style="flex:1;padding:6px;border:none;border-radius:6px;background:#6a3cac;color:#fff;cursor:pointer;">▶ 執行啟用中</button>
            <button id="ntuh-sm-all" style="padding:6px;border:1px solid #2d3650;border-radius:6px;background:transparent;color:#c8d3e8;cursor:pointer;">全部啟用</button>
            <button id="ntuh-sm-none" style="padding:6px;border:1px solid #2d3650;border-radius:6px;background:transparent;color:#c8d3e8;cursor:pointer;">全部停用</button>
        </div>
        <div id="ntuh-sm-list" style="padding:0 10px 6px;"></div>
        <div style="padding:4px 10px 2px;border-top:1px dashed #232a3d;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="ntuh-sm-match-only">
                <span>僅執行符合目前網址的腳本（依 @match）</span>
            </label>
        </div>
        <div style="padding:2px 10px;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="ntuh-sm-autorun">
                <span>開頁自動執行（僅在自動注入時有效，如 Local Overrides）</span>
            </label>
        </div>
        <div style="padding:2px 10px 6px;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="ntuh-sm-minimize-pref">
                <span>記住目前設定，最小化管理器視窗</span>
            </label>
        </div>
        <div id="ntuh-sm-status" style="padding:6px 10px 10px;color:#7a8aaa;"></div>
    \`;
    document.body.appendChild(panel);
    const fab = document.createElement('button');
    fab.id = 'ntuh-sm-fab';
    fab.type = 'button';
    fab.title = '開啟 Snippet 管理器';
    fab.textContent = '🧩';
    fab.style.cssText = 'position:fixed;left:12px;bottom:12px;width:26px;height:26px;padding:0;border-radius:50%;background:#2a1f3a;border:1px solid #6a3cac;color:#c8d3e8;font-size:13px;line-height:1;display:none;align-items:center;justify-content:center;cursor:pointer;z-index:2147483647;box-shadow:0 3px 10px rgba(0,0,0,.4);';
    document.body.appendChild(fab);
    const setMinimizedView = minimized => {
        panel.style.display = minimized ? 'none' : '';
        fab.style.display = minimized ? 'flex' : 'none';
    };
    const list = panel.querySelector('#ntuh-sm-list');
    const setStatus = message => { panel.querySelector('#ntuh-sm-status').textContent = message; };
    const render = () => {
        list.innerHTML = '';
        const href = (window.location && window.location.href) || '';
        registry.forEach(item => {
            const matched = matchesUrl(item.matches, href);
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px dashed #232a3d;' + (matched ? '' : 'opacity:0.55;');
            const label = document.createElement('label');
            label.style.cssText = 'flex:1;display:flex;align-items:center;gap:6px;cursor:pointer;';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = isEnabled(item.id);
            box.addEventListener('change', () => { state[item.id] = box.checked; writeState(state); });
            const text = document.createElement('span');
            text.textContent = (matched ? '● ' : '') + item.label + (item.crossOrigin ? ' ⚠' : '');
            const tips = [];
            if (matched) tips.push('符合目前網址');
            else tips.push('非此頁面 @match 範圍');
            if (item.crossOrigin) tips.push('跨來源功能在 DevTools 模式會失效');
            text.title = tips.join('；');
            label.appendChild(box); label.appendChild(text);
            const play = document.createElement('button');
            play.textContent = '▶';
            play.style.cssText = 'background:none;border:1px solid #2d3650;border-radius:4px;color:#9a7cdc;cursor:pointer;';
            play.addEventListener('click', () => { run(item); });
            row.appendChild(label); row.appendChild(play);
            list.appendChild(row);
        });
    };
    render();
    const matchBox = panel.querySelector('#ntuh-sm-match-only');
    if (matchBox) {
        matchBox.checked = readMatchOnly();
        matchBox.addEventListener('change', () => {
            try { window.localStorage.setItem(MATCH_ONLY_KEY, matchBox.checked ? '1' : '0'); } catch (e) { /* ignore */ }
        });
    }
    const autoBox = panel.querySelector('#ntuh-sm-autorun');
    if (autoBox) {
        autoBox.checked = readAutorun();
        autoBox.addEventListener('change', () => {
            try { window.localStorage.setItem(AUTORUN_KEY, autoBox.checked ? '1' : '0'); } catch (e) { /* ignore */ }
        });
    }
    const minBox = panel.querySelector('#ntuh-sm-minimize-pref');
    if (minBox) {
        minBox.checked = readMinimized();
        minBox.addEventListener('change', () => {
            try { window.localStorage.setItem(MINIMIZE_KEY, minBox.checked ? '1' : '0'); } catch (e) { /* ignore */ }
            if (minBox.checked) setMinimizedView(true);
        });
    }
    panel.querySelector('#ntuh-sm-run').addEventListener('click', runEnabled);
    panel.querySelector('#ntuh-sm-all').addEventListener('click', () => { registry.forEach(item => state[item.id] = true); writeState(state); render(); });
    panel.querySelector('#ntuh-sm-none').addEventListener('click', () => { registry.forEach(item => state[item.id] = false); writeState(state); render(); });
    panel.querySelector('#ntuh-sm-min').addEventListener('click', () => setMinimizedView(true));
    panel.querySelector('#ntuh-sm-close').addEventListener('click', () => { panel.remove(); fab.remove(); });
    fab.addEventListener('click', () => setMinimizedView(false));
    setMinimizedView(readMinimized());
    const injectIntoChild = (child, href) => {
        const targets = registry.filter(item => isEnabled(item.id) && matchesUrl(item.matches, href));
        if (!targets.length) return 0;
        let ok = 0;
        targets.forEach(item => {
            try {
                new child.Function(item.code)();
                console.log('[manager] ↗ 子視窗自動注入', item.label, href);
                ok++;
            } catch (error) {
                console.error('[manager] ✗ 子視窗注入失敗', item.label, error);
            }
        });
        return ok;
    };
    const watchChildWindow = (child, rawUrl) => {
        if (!child || typeof setInterval !== 'function') return;
        const myOrigin = window.location && window.location.origin;
        if (rawUrl && myOrigin) {
            try {
                const parsed = new URL(String(rawUrl), window.location.href);
                if (parsed.protocol !== 'about:' && parsed.origin !== myOrigin) return;
            } catch (e) { /* ignore */ }
        }
        const started = Date.now();
        const timer = setInterval(() => {
            if (Date.now() - started > 20000) { clearInterval(timer); return; }
            try {
                if (child.closed) { clearInterval(timer); return; }
                const href = child.location && child.location.href;
                if (!href || href === 'about:blank') return;
                if (myOrigin && child.location.origin !== myOrigin) { clearInterval(timer); return; }
                const stateReady = child.document && child.document.readyState === 'complete';
                if (!stateReady) return;
                if (child.__NTUH_SNIPPET_CHILD_INJECTED__ === href) { clearInterval(timer); return; }
                child.__NTUH_SNIPPET_CHILD_INJECTED__ = href;
                clearInterval(timer);
                injectIntoChild(child, href);
            } catch (e) {
                if (e && e.name === 'SecurityError') clearInterval(timer);
            }
        }, 250);
    };
    const origOpen = window.__NTUH_ORIG_WINDOW_OPEN__ || window.open;
    if (typeof origOpen === 'function') {
        if (!window.__NTUH_ORIG_WINDOW_OPEN__) window.__NTUH_ORIG_WINDOW_OPEN__ = origOpen;
        window.open = function () {
            const child = origOpen.apply(window, arguments);
            if (child) watchChildWindow(child, arguments[0]);
            return child;
        };
    }
    // 自動注入情境（Local Overrides／覆寫注入）下才會觸發：頁面載入完成後自動執行啟用中的腳本。
    // 手動執行 snippet 時頁面通常已載入完成，故不排程，避免重複執行同一批腳本。
    if (readAutorun() && document.readyState !== 'complete') {
        window.addEventListener('load', () => setTimeout(runEnabled, 1200), { once: true });
        console.log('[manager] 已啟用開頁自動執行（載入完成後 1.2 秒執行）');
    }
    console.log('[manager] 已載入 ' + registry.length + ' 支腳本；按「▶ 執行啟用中」開始');
    window.__NTUH_SNIPPET_MANAGER__ = { run, runEnabled, matchesUrl, injectIntoChild, registry };
})();
`;

function main() {
    const args = process.argv.slice(2);
    const onlyIdx = args.findIndex(arg => arg === '--only' || arg.startsWith('--only='));
    const onlyRaw = onlyIdx === -1
        ? ''
        : (args[onlyIdx].includes('=') ? args[onlyIdx].slice('--only='.length) : (args[onlyIdx + 1] || ''));
    const only = onlyIdx === -1 ? null : onlyRaw.split(',').filter(Boolean);
    const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : [];
    const entries = manifest
        .filter(item => !item.file.startsWith('_manager'))
        .filter(item => !only || only.some(key => item.file.includes(key)));

    if (entries.length === 0) {
        console.error('✗ 找不到可打包的 snippet，請先執行 node tools/build-devtools-inject.js --all');
        process.exitCode = 1;
        return;
    }

    const registry = entries.map(item => ({
        id: item.source,
        label: item.source.replace(/\.user\.js$/, ''),
        crossOrigin: item.crossOriginHosts.length > 0,
        matches: Array.isArray(item.matches) ? item.matches : [],
        code: fs.readFileSync(path.join(DIR, item.file), 'utf8')
    }));

    const header = `/* NTUH Snippet 管理器（自動產生，請勿手改）
 * 打包 ${registry.length} 支腳本；貼進 DevTools → Sources → Snippets 後 Ctrl+Enter 執行。
 * 面板可個別啟用／停用與批次執行，狀態存於 localStorage（依網域分開）。
 * 注意：snippet 無法自動啟動，每次頁面載入仍需手動執行本管理器一次。
 */
window.__NTUH_SNIPPET_REGISTRY__ = ${JSON.stringify(registry)};
`;
    const output = header + runtime;
    fs.writeFileSync(OUT_FILE, output, 'utf8');
    console.log(`${path.basename(OUT_FILE)}  ${(Buffer.byteLength(output) / 1024).toFixed(1)} KB（${registry.length} 支）`);
}

main();
