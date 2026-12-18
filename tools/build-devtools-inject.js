/* eslint-env node */
// 產生「可直接貼進 DevTools」的單檔版本（不連任何外部網址、不依賴 Tampermonkey）。
//
// 用法：
//   node tools/build-devtools-inject.js                     # 只建 NTUH-diagcertificate-filler
//   node tools/build-devtools-inject.js scripts/foo.user.js # 指定單一腳本
//   node tools/build-devtools-inject.js --all               # 全部 scripts/*.user.js，並產生清單 README.md 與 manifest.json
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPTS_DIR = path.join(REPO_ROOT, 'scripts');
const OUT_DIR = path.join(SCRIPTS_DIR, 'devtools-snippets');
const SHIM_FILE = path.join(__dirname, 'devtools-shim.js');
const MANIFEST_FILE = path.join(OUT_DIR, 'manifest.json');
const DEFAULT_SCRIPT = 'NTUH-diagcertificate-filler.user.js';
const LOCAL_RAW_RE = /^https:\/\/(?:github\.com\/Twb06\/NTUH-helper\/raw\/(?:refs\/heads\/)?main|raw\.githubusercontent\.com\/Twb06\/NTUH-helper\/(?:refs\/heads\/)?main)\/(.+)$/;

const banner = (name, notes) => `/* NTUH-helper — DevTools 單檔版（自動產生，請勿手改）
 * 來源：scripts/${name}
 * 用法：於對應頁面開啟 DevTools → Sources → Snippets → 貼上本檔 → Ctrl+Enter
 * 特性：不載入外部資源、不需 Tampermonkey；GM_* 由相容層以 fetch／localStorage 實作。
 * 限制：跨來源 GM_xmlhttpRequest 會遭 CORS 阻擋${notes ? '\n * 注意：' + notes : ''}
 */
`;

const stripMetadata = source => source.replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');

function parseMetadata(source) {
    const blockMatch = source.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/);
    const block = blockMatch ? blockMatch[0] : '';
    const requires = [...block.matchAll(/^\s*\/\/\s*@require\s+(\S+)/gm)].map(m => m[1]);
    const resources = [...block.matchAll(/^\s*\/\/\s*@resource\s+(\S+)\s+(\S+)/gm)].map(m => ({ name: m[1], url: m[2] }));
    const matches = [...block.matchAll(/^\s*\/\/\s*@(?:match|include)\s+(\S+)/gm)].map(m => m[1]);
    return { requires, resources, matches };
}

function resolveLocalRepoPath(url) {
    const match = url.match(LOCAL_RAW_RE);
    if (!match) {
        throw new Error(`無法對應為本地檔案的外部資源：${url}`);
    }
    const rel = match[1].replace(/[?#].*$/, '');
    const full = path.resolve(REPO_ROOT, rel);
    const relFromRoot = path.relative(REPO_ROOT, full);
    if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
        throw new Error(`資源路徑超出專案根目錄：${url}`);
    }
    if (!fs.existsSync(full)) {
        throw new Error(`找不到本地相依檔案：${rel}`);
    }
    return { rel: relFromRoot.replace(/\\/g, '/'), full };
}

function sanitizeInlinedRequire(code) {
    return code
        .replace(/^[ \t]*\/\/[^\n]*@require[^\n]*\r?\n?/gm, '')
        .replace(/(\/\/[^\n]*?)@require/g, '$1require');
}

function buildResourcesBlock(resources) {
    if (!resources.length) return '';
    const entries = resources.map(({ name, url }) => {
        const { rel, full } = resolveLocalRepoPath(url);
        const text = fs.readFileSync(full, 'utf8');
        const safeJson = JSON.stringify(text).replace(/<\/script>/gi, '<\\/script>');
        return `/* ── 內嵌資源：${rel} ── */\nwindow.__NTUH_DEVTOOLS_RESOURCES__ = Object.assign(window.__NTUH_DEVTOOLS_RESOURCES__ || {}, {\n    ${JSON.stringify(name)}: ${safeJson}\n});\n`;
    });
    return entries.join('\n') + '\n';
}

function buildRequiresBlock(requires) {
    if (!requires.length) return '';
    const parts = requires.map(url => {
        const { rel, full } = resolveLocalRepoPath(url);
        const raw = fs.readFileSync(full, 'utf8');
        const cleaned = sanitizeInlinedRequire(raw).replace(/\s*$/, '');
        return `/* ── 內嵌相依：${rel} ── */\n${cleaned}\n`;
    });
    return parts.join('\n') + '\n';
}

// 只在腳本本身會做跨來源請求時提出警告
function crossOriginHosts(source, matches, resources) {
    const matchHosts = new Set(
        (matches || [])
            .map(m => {
                const hit = m.match(/^https?:\/\/([^/]+)/i);
                return hit ? hit[1].toLowerCase() : '';
            })
            .filter(Boolean)
    );
    const hasInlinedPdfWorker = (resources || []).some(r => r.name === 'pdfWorker');
    const alwaysCrossFromHis = /^(?:hch)?(?:ehisaw|eformaw)\.ntuh\.gov\.tw$/i;
    return [...source.matchAll(/@connect\s+(\S+)/g)]
        .map(match => match[1].toLowerCase())
        .filter(host => {
            if (host === '*') return true;
            if (hasInlinedPdfWorker && (host === 'github.com' || host === 'raw.githubusercontent.com')) return false;
            if (alwaysCrossFromHis.test(host)) return true;
            if (matchHosts.size === 0) return !/^(hchhisaw|hisaw|hchihisaw|ihisaw)\.ntuh\.gov\.tw$/.test(host);
            return !matchHosts.has(host);
        });
}

function buildOne(fileName, shim) {
    const source = fs.readFileSync(path.join(SCRIPTS_DIR, fileName), 'utf8');
    const { requires, resources, matches } = parseMetadata(source);
    const body = stripMetadata(source);
    const resourcesBlock = buildResourcesBlock(resources);
    const requiresBlock = buildRequiresBlock(requires);
    const risky = [...new Set(crossOriginHosts(source, matches, resources))].sort();
    const usesGmRequest = /GM_xmlhttpRequest/.test(requiresBlock + '\n' + body);
    const notes = risky.length && usesGmRequest
        ? `本腳本會做跨來源 GM_xmlhttpRequest（${risky.join(', ')}），DevTools 模式下該功能會被 CORS 阻擋。`
        : '';
    const output = banner(fileName, notes) + shim + '\n' + resourcesBlock + requiresBlock + body;
    const outName = fileName.replace(/\.user\.js$/, '') + '.devtools.js';
    fs.writeFileSync(path.join(OUT_DIR, outName), output, 'utf8');
    return {
        fileName,
        outName,
        sizeKb: (Buffer.byteLength(output) / 1024).toFixed(1),
        risky,
        usesGmRequest,
        matches
    };
}

function readExistingManifest() {
    if (!fs.existsSync(MANIFEST_FILE)) return [];
    try {
        const parsed = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function main() {
    const args = process.argv.slice(2);
    const all = args.includes('--all');
    const explicit = args.find(arg => !arg.startsWith('--'));
    const shim = fs.readFileSync(SHIM_FILE, 'utf8');
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const files = all
        ? fs.readdirSync(SCRIPTS_DIR).filter(name => name.endsWith('.user.js')).sort()
        : [path.basename(explicit || DEFAULT_SCRIPT)];

    const results = files.map(fileName => {
        try {
            return buildOne(fileName, shim);
        } catch (error) {
            console.error(`✗ ${fileName}: ${error.message}`);
            process.exitCode = 1;
            return { fileName, error: error.message };
        }
    });

    const builtEntries = results.filter(result => !result.error).map(result => ({
        file: result.outName,
        source: result.fileName,
        sizeKb: Number(result.sizeKb),
        crossOriginHosts: result.risky.length && result.usesGmRequest ? result.risky : [],
        matches: result.matches
    }));

    let manifest;
    if (all) {
        const expectedFiles = new Set(builtEntries.map(item => item.file));
        for (const existing of fs.readdirSync(OUT_DIR)) {
            if (existing.endsWith('.devtools.js') && existing !== '_manager.devtools.js' && !expectedFiles.has(existing)) {
                fs.unlinkSync(path.join(OUT_DIR, existing));
                console.log(`已移除過時產物：${existing}`);
            }
        }
        manifest = builtEntries.sort((a, b) => a.file.localeCompare(b.file));
    } else {
        const merged = new Map(readExistingManifest().map(item => [item.file, item]));
        builtEntries.forEach(item => merged.set(item.file, item));
        manifest = [...merged.values()].sort((a, b) => a.file.localeCompare(b.file));
    }
    fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    results.forEach(result => {
        if (result.error) return;
        const flag = result.risky.length && result.usesGmRequest ? '  ⚠ 跨來源限制' : '';
        console.log(`${result.outName}  ${result.sizeKb} KB${flag}`);
    });

    if (all) {
        const lines = [
            '# DevTools 單檔版（自動產生，請勿手改）',
            '',
            '由建置工具產生並發布至 `devtools-latest` Release，不進 git；要改請改 `scripts/*.user.js`。使用方式見主 README「方法二：DevTools Snippet」，建置流程見 `CONTRIBUTING.md`。',
            '',
            '| 檔案 | 大小 | 跨來源 GM_xmlhttpRequest |',
            '|---|---|---|',
            ...results.filter(result => !result.error).map(result =>
                `| ${result.outName} | ${result.sizeKb} KB | ${result.risky.length && result.usesGmRequest ? '⚠ ' + result.risky.join(', ') : '—'} |`),
            '',
            '> ⚠ 的跨來源請求在 DevTools 模式會被 CORS 阻擋（腳本應跳過並提示）；網域取自 `@connect`，可能含選用資源（如 PDF worker）。'
        ];
        fs.writeFileSync(path.join(OUT_DIR, 'README.md'), lines.join('\n') + '\n', 'utf8');
        console.log(`\n已寫入 ${path.join(OUT_DIR, 'README.md')}`);
    }
}

main();
