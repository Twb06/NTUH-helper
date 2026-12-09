// ==============================================================
// NTUH EMR 共用層（全科通用）：身分核對、EMR TreeView、簡明病歷、
// 住院病程（Notes.asmx / PAP.asmx）與 PDF 文字擷取/結構化解析
// --------------------------------------------------------------
// 不含任何特定科別規則；科別篩選由呼叫端透過 options 傳入（如 deptRe / drugFilter）。
//
// 用法（Tampermonkey）：
//   // @require https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-asmx.js
//   // @require https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-emr.js
//   之後用全域的 NTUHEmr；node 測試則 require('./ntuh-emr.js')（HTML 解析需要 DOMParser）。
//
// 注意：@require 會被 Tampermonkey 快取，更新這支後需在 Tampermonkey
//       「外部資源」手動更新，並同步 bump 使用腳本的 @version。
// ==============================================================

/* global module, require */
(function (root) {
    'use strict';

    if (typeof module === 'undefined' && root.NTUHEmr) return;

    const VERSION = '1.4.0';
    const FETCH_TIMEOUT_MS = 15000;
    const PDF_TIMEOUT_MS = 20000;

    const NOTE_TABLE_PATH = '/WebApplication/InPatient/Ward/ProgressNoteControl/Service/Notes.asmx/GetNoteTableContent';
    const PAP_PATH = '/WebApplication/InPatient/Ward/ProgressNoteControl/Service/PAP.asmx/GetProgressNotePAP';
    const WARD_SERVICE_BASE = '/WebApplication/InPatient/Ward/ProgressNoteControl/Service';
    const ER_SERVICE_BASE = '/WebApplication/Emergency/ProgressNoteControl/Service';
    const ADMISSION_EMR_DOC_CODE = 'A00014';

    const KNOWN_VS_KEYS = new Set([
        'PatPersonID', 'ChartNo', 'AccountNo', 'CallOnIDSE', 'NotSubDeptIDSE',
        'PatClassCode', 'PatHospCode', 'NotTypeCode', 'NotStatus',
        'NotifyEnterWardCode', 'byDrOp',
    ]);

    const PDF_NOISE_PATTERNS = [
        /^西元\d{3,4}年.*(?:委員會|審核通過|電子病歷版本)/,
        /文件編號|MR\d{2}-\d{3}|^版次/,
        /^時間[:：]/,
        /^病歷號[:：]/,
        /^姓名[:：]/,
        /^生日[:：]|^出生日期[:：]/,
        /國立臺灣大學醫學院附設醫院|National\s*Taiwan\s*University\s*Hospital/i,
        /^電子病歷$/,
        /^第\d+頁(?:\s*\/\s*共\d+頁)?$/,
        /^\d{1,3}(?:\.\d{1,3}){3}$/,
        /^\d{4}\/\d{1,2}\/\d{1,2}(?:\s*\d{1,2}:\d{2})?$/,
        /^\d{5,8}$/,
    ];

    // 伺服器將部分特殊字元存為「A + 8 位二進位」代碼，讀取時需還原（取自 InsertProgressNoteContent DeCodingRecordValue）
    const REC_CODES = [
        ['A0010 0111', "'"],
        ['A0011 1100', '<'],
        ['A0011 1110', '>'],
        ['A0010 0110', '&'],
        ['A0101 1111', '_'],
        ['A0000 0000', ','],
        ['A0000 0001', '+'],
    ];

    function getAsmx() {
        if (root.NTUHAsmx) return root.NTUHAsmx;
        if (typeof require === 'function') {
            try { return require('./ntuh-asmx.js'); } catch { return null; }
        }
        return null;
    }

    // ═════════════════════════════════════════════
    // 1. 基礎文字、日期與 URL 工具
    // ═════════════════════════════════════════════

    // HIS date.js 會覆寫 Date.now 為回傳 Date 物件，時間戳一律取 new Date().getTime()
    function nowMs() {
        return new Date().getTime();
    }

    function cleanText(value) {
        return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => (
            { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
        ));
    }

    function formatValidYmd(y, m, d) {
        if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
        if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
        const dt = new Date(y, m - 1, d);
        if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
        return `${String(y).padStart(4, '0')}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
    }

    function parseCompactDateDigits(digits) {
        const s = String(digits || '').trim();
        let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
        if (m) {
            return formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
        }
        m = s.match(/^(\d{4})(\d)(\d)(\d)$/);
        if (m) {
            const y = Number(m[1]);
            const c1 = formatValidYmd(y, Number(m[2]), Number(m[3] + m[4]));
            const c2 = formatValidYmd(y, Number(m[2] + m[3]), Number(m[4]));
            if (c1 && !c2) return c1;
            if (c2 && !c1) return c2;
            if (c1 && c2 && c1 === c2) return c1;
            return '';
        }
        m = s.match(/^(\d{4})(\d)(\d)$/);
        if (m) {
            const a = Number(m[2]);
            const b = Number(m[3]);
            // 避免將合法 YYYYMM（01..12，如 202407、202412）誤判為年月日
            if (a >= 2 && a <= 9 && b >= 1 && b <= 9) {
                return formatValidYmd(Number(m[1]), a, b);
            }
        }
        return '';
    }

    function normalizeDateStr(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        let m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)/);
        if (m) {
            return formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
        }
        m = s.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
        if (m) {
            return formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
        }
        if (/^\d{6,8}$/.test(s)) {
            return parseCompactDateDigits(s);
        }
        return '';
    }

    function normalizeRocDateStr(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        const m = s.match(/^(\d{2,3})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)/);
        if (!m) return '';
        const rocYear = Number(m[1]);
        if (rocYear <= 0 || rocYear >= 300) return '';
        return formatValidYmd(rocYear + 1911, Number(m[2]), Number(m[3]));
    }

    function normalizeRocOrAdDate(raw) {
        return normalizeDateStr(raw) || normalizeRocDateStr(raw);
    }

    function extractDateFromText(text) {
        const s = String(text || '');
        if (!s) return '';
        for (const m of s.matchAll(/(?:^|[^\d])((?:19|20)\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)/g)) {
            const norm = formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
            if (norm) return norm;
        }
        for (const m of s.matchAll(/((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
            const norm = formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
            if (norm) return norm;
        }
        for (const m of s.matchAll(/(?:^|[^\d])((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/g)) {
            const norm = formatValidYmd(Number(m[1]), Number(m[2]), Number(m[3]));
            if (norm) return norm;
        }
        for (const m of s.matchAll(/(?:^|[^\dA-Za-z])((?:19|20)\d{2}\d{2,3})(?![\dA-Za-z])/g)) {
            const norm = parseCompactDateDigits(m[1]);
            if (norm) return norm;
        }
        return '';
    }

    function compactDateStr(dateStr) {
        const norm = normalizeDateStr(dateStr);
        return norm ? norm.replace(/\//g, '') : '';
    }

    function todayDateStr() {
        const d = new Date(nowMs());
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}/${m}/${day}`;
    }

    function dateDiffDays(dateA, dateB) {
        const a = normalizeDateStr(dateA);
        const b = normalizeDateStr(dateB);
        if (!a || !b) return Infinity;
        const [ya, ma, da] = a.split('/').map(Number);
        const [yb, mb, db] = b.split('/').map(Number);
        const msA = new Date(ya, ma - 1, da).getTime();
        const msB = new Date(yb, mb - 1, db).getTime();
        return Math.round(Math.abs(msA - msB) / 86400000);
    }

    function normalizeChartNo(raw) {
        return String(raw || '').trim().replace(/^0+(?=\d)/, '').toUpperCase();
    }

    function normalizeName(raw) {
        return cleanText(raw).replace(/\s+/g, '');
    }

    function formatDoctorTitle(rawDoctor) {
        const docName = cleanText(rawDoctor).replace(/^Dr\.?\s*/i, '');
        return docName ? `Dr. ${docName}` : '';
    }

    function qGet(search, name) {
        const want = String(name || '').toLowerCase();
        for (const [k, v] of new URLSearchParams(search || '')) {
            if (k.toLowerCase() === want && v) return v.trim();
        }
        return '';
    }

    function safeSameOriginUrl(rawUrl, origin) {
        if (!rawUrl) return '';
        try {
            const parsed = new URL(String(rawUrl).replace(/&amp;/gi, '&'), origin);
            if (parsed.origin !== origin) return '';
            return parsed.href;
        } catch {
            return '';
        }
    }

    function withQueryParams(rawUrl, origin, updates) {
        try {
            const parsed = new URL(String(rawUrl).replace(/&amp;/gi, '&'), origin);
            if (parsed.origin !== origin) return '';
            for (const [key, val] of Object.entries(updates || {})) {
                if (val === null || val === undefined) {
                    for (const existingKey of [...parsed.searchParams.keys()]) {
                        if (existingKey.toLowerCase() === key.toLowerCase()) {
                            parsed.searchParams.delete(existingKey);
                        }
                    }
                } else {
                    for (const existingKey of [...parsed.searchParams.keys()]) {
                        if (existingKey.toLowerCase() === key.toLowerCase() && existingKey !== key) {
                            parsed.searchParams.delete(existingKey);
                        }
                    }
                    parsed.searchParams.set(key, String(val));
                }
            }
            return parsed.href;
        } catch {
            return '';
        }
    }

    function buildPlaceHolderUrl(origin, session, queryObj) {
        const params = new URLSearchParams();
        if (session) params.set('SESSION', session);
        for (const [k, v] of Object.entries(queryObj || {})) {
            if (v !== undefined && v !== null) params.set(k, String(v));
        }
        return `${origin}/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?${params.toString()}`;
    }

    function buildEmrTreeUrl(origin, session, personId, hosp = 'T0') {
        return `${origin}/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleShowiframePage.aspx?SESSION=${encodeURIComponent(session)}&PersonID=${encodeURIComponent(personId)}&Func=Y&ServiceIDSE=&Hosp=${encodeURIComponent(hosp || 'T0')}&Ward=`;
    }

    function parseHtmlDoc(html) {
        return new DOMParser().parseFromString(String(html || ''), 'text/html');
    }

    function noteHtmlToText(html) {
        const cr = new RegExp(String.fromCharCode(13), 'g');
        const decoded = String(html || '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<\s*br\s*\/?>/gi, '\n')
            .replace(/<\/(?:td|th)>/gi, ' ')
            .replace(/<\/(?:tr|div|p|li|table|h[1-6])>/gi, '\n')
            .replace(/<[^>]*>/g, '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#0*39;|&apos;/gi, "'")
            .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
            .replace(/&#x([0-9a-f]+);/gi, (_m, h2) => String.fromCharCode(parseInt(h2, 16)))
            .replace(/&amp;/gi, '&')
            .replace(cr, '')
            .replace(/\u00a0/g, ' ');
        return decoded
            .split('\n')
            .map((line) => line.replace(/[ \t]+$/, ''))
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function extractElementLines(el) {
        if (!el) return [];
        const rawHtml = typeof el.innerHTML === 'string' && el.innerHTML
            ? el.innerHTML
            : String(el.textContent || '');
        return noteHtmlToText(rawHtml)
            .split('\n')
            .map((line) => cleanText(line))
            .filter(Boolean);
    }

    function getDirectTableRows(table) {
        if (!table) return [];
        const direct = [];
        for (const child of table.children || []) {
            if (child.tagName === 'TR') {
                direct.push(child);
            } else if (child.tagName === 'THEAD' || child.tagName === 'TBODY' || child.tagName === 'TFOOT') {
                for (const sub of child.children || []) {
                    if (sub.tagName === 'TR') direct.push(sub);
                }
            }
        }
        if (direct.length) return direct;
        return table.rows ? [...table.rows] : [];
    }

    function getDirectRowCells(tr) {
        if (!tr) return [];
        if (tr.children && tr.children.length) {
            const cells = [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
            if (cells.length) return cells;
        }
        return tr.cells ? [...tr.cells] : [];
    }

    function extractTableRowsText(table) {
        if (!table) return [];
        return getDirectTableRows(table).map((r) => getDirectRowCells(r).map((c) => cleanText(c.textContent)));
    }

    function findSectionTable(doc, headingRe) {
        for (const table of doc.querySelectorAll('table')) {
            if (!table.rows.length) continue;
            const firstRowText = cleanText(table.rows[0].textContent);
            if (headingRe.test(firstRowText)) return table;
        }
        return null;
    }

    function unwrapAspNetJson(payload) {
        let value = payload;
        if (value && typeof value === 'object' && !Array.isArray(value) && 'd' in value) {
            value = value.d;
        }
        if (typeof value === 'string') {
            value = JSON.parse(value);
        }
        return value;
    }

    // ═════════════════════════════════════════════
    // 2. 病人身分識別與 ViewState 解析
    // ═════════════════════════════════════════════

    function parseBannerInfo(text) {
        const s = cleanText(text);
        if (!s) return { patClass: '', name: '', sex: '', dob: '', age: '', chartNo: '' };
        const full = s.match(/^([急住門])?\s*([^(]+?)\(\s*([MFU])\s*,\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*,\s*([^)]+)\)\s+病\s*[:：]\s*([A-Za-z0-9]+)/);
        if (full) {
            return {
                patClass: full[1] || '',
                name: cleanText(full[2]),
                sex: full[3] || '',
                dob: normalizeDateStr(full[4]),
                age: cleanText(full[5]),
                chartNo: full[6] || '',
            };
        }
        const chartMatch = s.match(/病\s*[:：]\s*([A-Za-z0-9]+)/);
        return {
            patClass: '',
            name: '',
            sex: '',
            dob: '',
            age: '',
            chartNo: chartMatch ? chartMatch[1] : '',
        };
    }

    function decodeBase64ToBytes(base64) {
        const cleaned = String(base64 || '').replace(/\s+/g, '');
        if (!cleaned) return new Uint8Array(0);
        const binary = atob(cleaned);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    /**
     * ASP.NET 2.0 #__VIEWSTATE 未加密時，前段依序保存 PatPersonID / ChartNo / AccountNo 等 key-value；
     * 以可列印 ASCII token 流解析，避免二進位控制碼或空值造成誤抓相鄰鍵名。
     */
    function parseViewStateFields(base64) {
        const out = {};
        if (!base64) return out;
        try {
            const bytes = decodeBase64ToBytes(base64);
            const tokens = [];
            let cur = '';
            for (let i = 0; i < bytes.length; i += 1) {
                const b = bytes[i];
                if (b >= 0x20 && b <= 0x7e) {
                    cur += String.fromCharCode(b);
                } else if (cur) {
                    tokens.push(cur);
                    cur = '';
                }
            }
            if (cur) tokens.push(cur);

            const rules = {
                PatPersonID: /^[A-Z][0-9A-Z]{7,11}$/i,
                ChartNo: /^(?:\d{5,10}|[A-Za-z]{1,3}\d{4,8})$/,
                AccountNo: /^[A-Za-z0-9_-]{6,24}$/,
                CallOnIDSE: /^[A-Za-z0-9_-]{6,24}$/,
                NotSubDeptIDSE: /^[A-Za-z0-9]{1,8}$/,
                PatClassCode: /^[IEO]$/i,
                PatHospCode: /^[A-Z0-9]{2,4}$/,
                byDrOp: /^[A-Za-z]{2,15}$/,
            };

            for (let i = 0; i < tokens.length; i += 1) {
                const key = tokens[i];
                if (!rules[key] || out[key]) continue;
                for (let j = i + 1; j < tokens.length && j <= i + 3; j += 1) {
                    const cand = tokens[j].trim();
                    if (KNOWN_VS_KEYS.has(cand) || /^System\./.test(cand)) break;
                    if (rules[key].test(cand)) {
                        out[key] = cand;
                        break;
                    }
                }
            }
        } catch {
            // ViewState 非合法 Base64 時維持空物件，由其他來源接手
        }
        return out;
    }

    function formatAgeSex(ageRaw, sexRaw) {
        const sexUpper = String(sexRaw || '').trim().toUpperCase();
        const validSex = (sexUpper === 'M' || sexUpper === 'F') ? sexUpper : '';
        const raw = cleanText(ageRaw);
        let age = '';
        if (raw) {
            const yrMatch = raw.match(/(\d+)\s*(?:y(?:rs?|\/o)?|歲)/i);
            if (yrMatch) {
                age = yrMatch[1];
            } else {
                const infMatch = raw.match(/^(\d+\s*m(?:\s*\d+\s*d)?|\d+\s*d)$/i);
                if (infMatch) {
                    age = infMatch[1].replace(/\s+/g, '').toLowerCase();
                } else {
                    const numMatch = raw.match(/^(\d{1,3})$/);
                    if (numMatch) age = numMatch[1];
                }
            }
        }
        if (age && validSex) return `${age}${validSex}`;
        if (validSex) return validSex;
        if (age) return `${age}y/o`;
        return '';
    }

    function parseTitleIdentity(titleText) {
        const m = cleanText(titleText).match(/^EMR\s+([^(]+?)\(\s*([MFU])\s*,\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*,\s*([^)]+)\)/);
        if (!m) return { name: '', sex: '', dob: '', age: '' };
        return { name: cleanText(m[1]), sex: m[2] || '', dob: normalizeDateStr(m[3]), age: cleanText(m[4] || '') };
    }

    function verifyIdentityMatch(banner, candidate) {
        if (!banner || !candidate) return '';
        if (banner.chartNo && candidate.chartNo && normalizeChartNo(banner.chartNo) !== normalizeChartNo(candidate.chartNo)) {
            return `病歷號不符（畫面 ${banner.chartNo} ≠ 回傳 ${candidate.chartNo}）`;
        }
        if (banner.dob && candidate.dob && normalizeDateStr(banner.dob) !== normalizeDateStr(candidate.dob)) {
            return `生日不符（畫面 ${banner.dob} ≠ 回傳 ${candidate.dob}）`;
        }
        if (banner.name && candidate.name && normalizeName(banner.name) !== normalizeName(candidate.name)) {
            return `姓名不符（畫面 ${banner.name} ≠ 回傳 ${candidate.name}）`;
        }
        return '';
    }

    // ═════════════════════════════════════════════
    // 3. EMR TreeView 解析（SimpleShowiframePage.aspx）
    // ═════════════════════════════════════════════

    function extractTreeHrefUrl(href, origin) {
        if (!href) return '';
        let decoded = String(href).replace(/&amp;/gi, '&');
        if (/^\s*javascript:/i.test(decoded)) {
            decoded = decoded.replace(/\\\\/g, '\\').replace(/\\'/g, "'").replace(/\\"/g, '"');
            const absMatches = decoded.match(/https?:\/\/[^'"\\\s)]+/gi);
            if (absMatches && absMatches.length) {
                return safeSameOriginUrl(absMatches[absMatches.length - 1], origin);
            }
            const relMatches = decoded.match(/(?:\/WebApplication\/|SimpleInfoShowUsingPlaceHolder\.aspx)[^'"\\\s)]+/gi);
            if (relMatches && relMatches.length) {
                return safeSameOriginUrl(relMatches[relMatches.length - 1], origin);
            }
            return '';
        }
        return safeSameOriginUrl(decoded, origin);
    }

    function getTreeAncestorsText(anchor) {
        const texts = [];
        let node = anchor;
        for (let depth = 0; depth < 6 && node; depth += 1) {
            const parentNodesDiv = node.closest ? node.closest('div[id]') : null;
            if (!parentNodesDiv || !parentNodesDiv.previousElementSibling) break;
            const prev = parentNodesDiv.previousElementSibling;
            const prevAnchor = prev.querySelector ? prev.querySelector('a') : null;
            const label = cleanText(prevAnchor ? prevAnchor.textContent : prev.textContent);
            if (label) texts.unshift(label);
            node = prev;
        }
        return texts;
    }

    /**
     * 解析 SimpleShowiframePage.aspx 的 TreeView HTML。
     * options.deptRe 若未指定，則保留所有科別的門診、住院與照會紀錄。
     */
    function parseEmrTreeHtml(html, origin, session, personId, defaultHosp = 'T0', todayOverride = '', options = {}) {
        const deptRe = options && options.deptRe ? options.deptRe : null;
        const doc = parseHtmlDoc(html);
        const today = todayOverride || todayDateStr();
        const titleMeta = parseTitleIdentity(doc.title || '');
        const rootNode = doc.getElementById('TreeViewItem') || doc.body || doc;
        const anchors = rootNode ? [...rootNode.querySelectorAll('a')] : [];

        const opdMap = new Map();
        const upcomingMap = new Map();
        const olderOpdMap = new Map();
        const surgeries = [];
        const admissions = [];
        const olderAdmissions = [];
        const consults = [];
        const deptClinicAccountIds = [];

        let currentSection = '';
        let currentEncounterContext = '';
        let lastDateNodeText = '';
        let currentAdmission = null;
        let currentOlderAdmissionDate = '';
        let pendingOpdNode = null;

        for (const a of anchors) {
            const text = cleanText(a.textContent);
            const href = a.getAttribute('href') || '';
            const urlStr = extractTreeHrefUrl(href, origin);
            const ancestors = getTreeAncestorsText(a);
            const pathText = [...ancestors, text].join(' > ');

            if (/^四年以上門診資料$/.test(text)) { currentSection = 'older_opd'; pendingOpdNode = null; continue; }
            if (/^四年以上住院資料$/.test(text)) { currentSection = 'older_ipd'; currentAdmission = null; pendingOpdNode = null; continue; }
            if (/^門診$/.test(text)) { currentSection = 'opd'; pendingOpdNode = null; continue; }
            if (/^手術$/.test(text)) { currentSection = 'op'; pendingOpdNode = null; continue; }
            if (/^住院$/.test(text)) { currentSection = 'ipd'; currentAdmission = null; pendingOpdNode = null; continue; }
            if (/^急診$/.test(text)) { currentSection = 'er'; currentAdmission = null; pendingOpdNode = null; continue; }

            if (ancestors.some((t) => t === '四年以上門診資料')) currentSection = 'older_opd';
            else if (ancestors.some((t) => t === '四年以上住院資料')) currentSection = 'older_ipd';
            else if (ancestors.some((t) => t === '住院')) currentSection = 'ipd';
            else if (ancestors.some((t) => t === '門診')) currentSection = 'opd';
            else if (ancestors.some((t) => t === '手術')) currentSection = 'op';
            else if (ancestors.some((t) => t === '急診')) currentSection = 'er';

            if (/^(急診|住院)\s+\d{4}\/\d{1,2}\/\d{1,2}/.test(text)) {
                currentEncounterContext = text;
            }
            if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(text)) {
                lastDateNodeText = text;
            }

            let parsedUrl = null;
            if (urlStr) {
                try { parsedUrl = new URL(urlStr); } catch { parsedUrl = null; }
            }
            const func = parsedUrl ? qGet(parsedUrl.search, 'Func') : '';
            const emrRecord = parsedUrl ? qGet(parsedUrl.search, 'EMRRecord') : '';
            const accountIdse = parsedUrl ? qGet(parsedUrl.search, 'AccountIDSE') : '';
            const emrIdse = parsedUrl ? qGet(parsedUrl.search, 'EMRIDSE') : '';
            const hosp = (parsedUrl ? qGet(parsedUrl.search, 'Hosp') : '') || defaultHosp;

            if (func === 'DeptClinicPDF' && (!deptRe || deptRe.test(text)) && parsedUrl) {
                const listRaw = qGet(parsedUrl.search, 'AccountList');
                for (const id of listRaw.split(',').map((x) => x.trim()).filter(Boolean)) {
                    if (!deptClinicAccountIds.includes(id)) deptClinicAccountIds.push(id);
                }
                continue;
            }

            const isTargetConsult = !deptRe
                || deptRe.test(text)
                || (/^(?:會診單|照會紀錄)$/.test(text) && deptRe.test(ancestors[ancestors.length - 1] || ''));
            if (emrRecord === 'A00040' && isTargetConsult) {
                const dm = text.match(/(\d{4}\/\d{1,2}\/\d{1,2})/) || ancestors.join(' ').match(/(\d{4}\/\d{1,2}\/\d{1,2})/);
                const date = dm ? normalizeDateStr(dm[1]) : '';
                const dept = text.replace(/^\d{4}\/\d{1,2}\/\d{1,2}\s*/, '').trim() || cleanText(ancestors[ancestors.length - 1] || '');
                const encFromAnc = ancestors.find((t) => /\d{4}\/\d{1,2}\/\d{1,2}/.test(t) && t !== text) || '';
                const rootSource = ancestors.includes('急診') ? '急診'
                    : (ancestors.includes('住院') ? '住院' : (currentSection === 'er' ? '急診' : (currentSection === 'ipd' ? '住院' : '')));
                const contextLabel = encFromAnc
                    ? `${rootSource && !encFromAnc.startsWith(rootSource) ? rootSource + ' ' : ''}${encFromAnc}`
                    : (currentEncounterContext || rootSource);
                const pdfUrl = buildPlaceHolderUrl(origin, session, {
                    Func: 'EMRRecordSeries',
                    EMRIDSE: emrIdse,
                    EMRRecord: 'A00040',
                    WinPup: 'True',
                });
                const isDupConsult = consults.some((c) => (
                    (emrIdse && c.emrIdse)
                        ? c.emrIdse === emrIdse
                        : (c.date === date && c.dept === dept && c.contextLabel === contextLabel)
                ));
                if (!isDupConsult) {
                    consults.push({ date, dept, contextLabel: cleanText(contextLabel), emrIdse, pdfUrl });
                }
                continue;
            }

            if (emrRecord === 'A00015') {
                const parentLabel = ancestors.slice().reverse().find((t) => /\d{4}\/\d{1,2}\/\d{1,2}/.test(t))
                    || (/\d{4}\/\d{1,2}\/\d{1,2}/.test(text) ? text : lastDateNodeText);
                const dm = parentLabel.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s*(.*)$/);
                const date = dm ? normalizeDateStr(dm[1]) : '';
                const procedure = dm ? cleanText(dm[2]) : cleanText(parentLabel);
                const pdfUrl = buildPlaceHolderUrl(origin, session, {
                    Func: 'EMRRecordSeries',
                    EMRIDSE: emrIdse,
                    EMRRecord: 'A00015',
                    WinPup: 'True',
                });
                const isDupSurgery = surgeries.some((s) => (
                    (emrIdse && s.emrIdse)
                        ? s.emrIdse === emrIdse
                        : (s.date === date && s.procedure === procedure)
                ));
                if (!isDupSurgery) {
                    surgeries.push({ date, procedure, emrIdse, pdfUrl, doctor: '' });
                }
                continue;
            }

            if (currentSection === 'older_opd' && accountIdse && (func === 'ClinicsSummaryEMR' || func === 'HistoryClinics' || /^\d{4}\/\d{1,2}\/\d{1,2}/.test(text))) {
                const dm = text.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s*(.*)$/);
                const date = dm ? normalizeDateStr(dm[1]) : '';
                const dx = dm ? cleanText(dm[2]) : '';
                const htmlUrl = buildPlaceHolderUrl(origin, session, {
                    Func: 'HistoryClinics',
                    AccountIDSE: accountIdse,
                    PersonID: personId,
                    PatClass: 'O',
                    Hosp: hosp,
                    WinPup: 'True',
                });
                if (!olderOpdMap.has(accountIdse)) {
                    olderOpdMap.set(accountIdse, { date, dx, accountIdse, hosp, htmlUrl });
                }
                continue;
            }

            // 4 年內門診（同時保留已完成診次與未來預約）
            if (currentSection === 'opd' && !/各科門診記錄整合/.test(pathText)) {
                const opdMatch = text.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s+([^\s]+)\s+(\S+)(?:\s+(.*))?$/);
                if (opdMatch && !/^(?:出院病摘|入院紀錄|病程紀錄|照會紀錄|門診紀錄)$/.test(opdMatch[2]) && (!deptRe || deptRe.test(opdMatch[2]))) {
                    const date = normalizeDateStr(opdMatch[1]);
                    const isFuture = !!(date && date > today);
                    const entry = {
                        date,
                        dept: opdMatch[2],
                        doctor: cleanText(opdMatch[3]),
                        dx: cleanText(opdMatch[4] || ''),
                        accountIdse,
                        hosp,
                        htmlUrl: accountIdse ? buildPlaceHolderUrl(origin, session, {
                            Func: 'Clinics',
                            AccountIDSE: accountIdse,
                            PersonID: personId,
                            PatClass: 'O',
                            Hosp: hosp,
                            WinPup: 'True',
                        }) : '',
                        isFuture,
                    };
                    if (isFuture) {
                        const upKey = accountIdse || `${date}|${entry.doctor}|${entry.dx}`;
                        upcomingMap.set(upKey, entry);
                        pendingOpdNode = null;
                    } else if (accountIdse) {
                        opdMap.set(accountIdse, entry);
                        pendingOpdNode = null;
                    } else {
                        pendingOpdNode = entry;
                    }
                    continue;
                }
                if (func === 'Clinics' && accountIdse) {
                    const cleanHtmlUrl = withQueryParams(urlStr, origin, { SESSION: session || null, NewPDF: null });
                    if (opdMap.has(accountIdse)) {
                        opdMap.get(accountIdse).htmlUrl = cleanHtmlUrl;
                    } else if (upcomingMap.has(accountIdse)) {
                        upcomingMap.get(accountIdse).htmlUrl = cleanHtmlUrl;
                    } else if (pendingOpdNode) {
                        opdMap.set(accountIdse, { ...pendingOpdNode, accountIdse, hosp, htmlUrl: cleanHtmlUrl });
                        pendingOpdNode = null;
                    }
                    continue;
                }
            }

            if (currentSection === 'ipd') {
                const admMatch = text.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s+([^\s]+)(?:\s+([^\s]+)(?:\s+(.*))?)?$/);
                if (admMatch && !/^(出院病摘|入院紀錄|病程紀錄|照會紀錄)$/.test(text)) {
                    if (!deptRe || deptRe.test(admMatch[2])) {
                        currentAdmission = {
                            date: normalizeDateStr(admMatch[1]),
                            dept: admMatch[2],
                            doctor: admMatch[3] || '',
                            dx: cleanText(admMatch[4] || ''),
                            accountIdse,
                            hosp,
                            dischargeHtmlUrl: '',
                            admissionHtmlUrl: '',
                        };
                        admissions.push(currentAdmission);
                    } else {
                        currentAdmission = null;
                    }
                    continue;
                }
                if (currentAdmission && parsedUrl && (func === 'DischargeSummary' || func === 'AdmissionNote')) {
                    const htmlUrl = withQueryParams(urlStr, origin, {
                        SESSION: session || null,
                        NewPDF: null,
                    });
                    if (func === 'DischargeSummary') currentAdmission.dischargeHtmlUrl = htmlUrl;
                    if (func === 'AdmissionNote') currentAdmission.admissionHtmlUrl = htmlUrl;
                    if (!currentAdmission.accountIdse && accountIdse) currentAdmission.accountIdse = accountIdse;
                    continue;
                }
            }

            if (currentSection === 'older_ipd') {
                if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(text)) {
                    currentOlderAdmissionDate = normalizeDateStr(text);
                    continue;
                }
                if (emrRecord === 'A00008') {
                    const dm = text.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s*(.*)$/);
                    const dateFromAnc = ancestors.find((t) => /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(t)) || currentOlderAdmissionDate;
                    const date = dm ? normalizeDateStr(dm[1]) : normalizeDateStr(dateFromAnc);
                    const detail = dm ? cleanText(dm[2]) : text;
                    const pdfUrl = buildPlaceHolderUrl(origin, session, {
                        Func: 'EMRRecordSeries',
                        EMRIDSE: emrIdse,
                        EMRRecord: 'A00008',
                        WinPup: 'True',
                    });
                    const isDupOlderAdm = olderAdmissions.some((a) => (
                        (emrIdse && a.emrIdse)
                            ? a.emrIdse === emrIdse
                            : (a.date === date && a.label === detail)
                    ));
                    if (!isDupOlderAdm) {
                        olderAdmissions.push({
                            date,
                            label: detail,
                            emrIdse,
                            pdfUrl,
                            suspectedOph: false,
                            suspectReason: '',
                        });
                    }
                }
            }
        }

        const opdVisits = [...opdMap.values()].sort((a, b) => b.date.localeCompare(a.date));
        const upcomingOpdVisits = [...upcomingMap.values()].sort((a, b) => a.date.localeCompare(b.date));
        const olderOpdVisits = [...olderOpdMap.values()].sort((a, b) => b.date.localeCompare(a.date));

        surgeries.sort((a, b) => b.date.localeCompare(a.date));
        admissions.sort((a, b) => b.date.localeCompare(a.date));
        olderAdmissions.sort((a, b) => b.date.localeCompare(a.date));
        consults.sort((a, b) => b.date.localeCompare(a.date) || String(b.emrIdse || '').localeCompare(String(a.emrIdse || '')));

        return {
            titleMeta,
            opdVisits,
            upcomingOpdVisits,
            upcomingOpdCount: upcomingOpdVisits.length,
            olderOpdVisits,
            deptClinicAccountIds,
            surgeries,
            admissions,
            olderAdmissions,
            consults,
        };
    }

    // ═════════════════════════════════════════════
    // 4. FirstClinicsRecord / BriefMedicalRecord / 單頁病歷解析
    // ═════════════════════════════════════════════

    function parseFirstClinicsHtml(html, options = {}) {
        const deptRe = options && options.deptRe ? options.deptRe : null;
        const doc = parseHtmlDoc(html);
        const records = [];
        for (const table of doc.querySelectorAll('table')) {
            const rows = [...table.rows];
            if (rows.length < 2) continue;
            const headerIndex = rows.findIndex((r) => /科別/.test(r.textContent || '') && /初診/.test(r.textContent || ''));
            if (headerIndex < 0) continue;
            const headers = [...rows[headerIndex].cells].map((c) => cleanText(c.textContent));
            const deptCol = headers.findIndex((h) => /科別/.test(h));
            const firstCol = headers.findIndex((h) => /初診/.test(h));
            const lastCol = headers.findIndex((h) => /最近|末診|最後/.test(h));
            const countCol = headers.findIndex((h) => /次數|就診/.test(h));
            const hospCol = headers.findIndex((h) => /院區/.test(h));

            for (const tr of rows.slice(headerIndex + 1)) {
                const cells = [...tr.cells].map((c) => cleanText(c.textContent));
                if (deptCol < 0 || cells.length <= deptCol || !cells[deptCol]) continue;
                if (deptRe && !deptRe.test(cells[deptCol])) continue;
                const dates = cells.join(' ').match(/\d{4}\/\d{1,2}\/\d{1,2}/g) || [];
                const firstDate = firstCol >= 0 ? normalizeDateStr(cells[firstCol]) : (dates[0] || '');
                const lastDate = lastCol >= 0 ? normalizeDateStr(cells[lastCol]) : (dates[1] || dates[0] || '');
                const countMatch = countCol >= 0 ? cells[countCol].match(/\d+/) : null;
                const count = countMatch ? Number(countMatch[0]) : 0;
                records.push({
                    hospital: hospCol >= 0 ? cells[hospCol] : '',
                    dept: cells[deptCol],
                    firstDate,
                    lastDate,
                    count,
                });
            }
        }
        const firstDates = records.map((r) => r.firstDate).filter(Boolean).sort();
        const lastDates = records.map((r) => r.lastDate).filter(Boolean).sort();
        return {
            hasHistory: records.length > 0,
            firstDate: firstDates[0] || '',
            lastDate: lastDates[lastDates.length - 1] || '',
            totalVisits: records.reduce((sum, r) => sum + (r.count || 0), 0),
            records,
        };
    }

    function parseBriefIdentity(doc) {
        const table = doc.getElementById('TablePatientBasic');
        const text = cleanText(table ? table.textContent : (doc.body ? doc.body.textContent : ''));
        const chartMatch = text.match(/病歷號\s*[:：]?\s*([A-Za-z0-9]+)/);
        const nameMatch = text.match(/姓\s*名\s*[:：]?\s*([^\s(]+)/);
        const dobMatch = text.match(/(?:生日|出生日期)\s*[:：]?\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);
        const metaA = text.match(/\(\s*([MFU])\s*,\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*,\s*([^)]+)\)/i);
        const metaB = !metaA ? text.match(/\(\s*([MFU])\s*,\s*([^,)]+)\s*,\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*\)/i) : null;
        return {
            chartNo: chartMatch ? chartMatch[1] : '',
            name: nameMatch ? nameMatch[1] : '',
            dob: dobMatch ? normalizeDateStr(dobMatch[1]) : (metaA ? normalizeDateStr(metaA[2]) : (metaB ? normalizeDateStr(metaB[3]) : '')),
            sex: metaA ? metaA[1].toUpperCase() : (metaB ? metaB[1].toUpperCase() : ''),
            age: metaA ? cleanText(metaA[3]) : (metaB ? cleanText(metaB[2]) : ''),
        };
    }

    const NEGATIVE_ALLERGY_RE = /^(?:無|無過敏|nka|nkda|nil|none)$/i;

    function parseAllergiesFromBrief(doc) {
        const medNoteText = cleanText(doc.getElementById('TablePatMedNote')?.textContent || '')
            .replace(/^醫療特殊注意事項\s*/, '').trim();
        const table = doc.getElementById('GenerateHtmlForAllergic');
        const hasTable = Boolean(table);
        let hasExplicitNegative = NEGATIVE_ALLERGY_RE.test(medNoteText);
        const map = new Map();
        if (table) {
            const rows = extractTableRowsText(table);
            for (const cells of rows) {
                if (cells.length < 4) continue;
                if (cells[0] === '類別' && cells[1] === '內容') continue;
                const category = cells[0];
                const content = cells[1];
                const reaction = cells[2];
                const confirmedDate = normalizeDateStr(cells[3]);
                if (!content) continue;
                if (NEGATIVE_ALLERGY_RE.test(content)) {
                    hasExplicitNegative = true;
                    continue;
                }

                const key = `${category}|${content}`;
                const existing = map.get(key);
                if (!existing) {
                    map.set(key, { category, content, reaction, confirmedDate });
                } else {
                    if (confirmedDate && (!existing.confirmedDate || confirmedDate > existing.confirmedDate)) {
                        existing.confirmedDate = confirmedDate;
                    }
                    if (!existing.reaction && reaction) {
                        existing.reaction = reaction;
                    }
                }
            }
        }
        return {
            available: true,
            hasTable,
            hasExplicitNegative,
            note: medNoteText,
            items: [...map.values()].sort((a, b) => (b.confirmedDate || '').localeCompare(a.confirmedDate || '')),
        };
    }

    function parseBriefDrugTable(table, sourceLabel, options = {}) {
        if (!table) return [];
        const drugFilter = options && typeof options.drugFilter === 'function' ? options.drugFilter : null;
        const out = [];
        for (const cells of extractTableRowsText(table)) {
            if (cells.length < 2) continue;
            if (/^最近[三六]月內/.test(cells[0]) || cells[0] === '組合商品名' || cells[0] === '商品名') continue;
            const name = cells[0];
            const detail = cells[1];
            if (drugFilter && !drugFilter(name, detail)) continue;
            const entries = [];
            for (const match of detail.matchAll(/\(([^)]+)\)/g)) {
                const parts = match[1].split(',').map((p) => p.trim());
                const date = normalizeDateStr(parts[0] || '');
                if (!date) continue;
                entries.push({
                    date,
                    dose: parts[1] || '',
                    freq: parts[2] || '',
                    days: parts[3] || '',
                });
            }
            entries.sort((a, b) => b.date.localeCompare(a.date));
            out.push({
                source: sourceLabel,
                name,
                latestDate: entries[0]?.date || '',
                entries,
                route: '',
                rawDetail: detail,
            });
        }
        return out;
    }

    function parseBriefSurgeryRows(doc) {
        const table = findSectionTable(doc, /^手術史$/);
        if (!table) return [];
        const out = [];
        for (const cells of extractTableRowsText(table)) {
            const line = cells.join(' ').trim();
            if (!line || /^手術史$/.test(line)) continue;
            const dm = line.match(/^(\d{4}\/\d{1,2}\/\d{1,2})\s*(.*)$/);
            if (!dm) continue;
            const body = dm[2].replace(/^Operative\s*Method\s*[:：]\s*/i, '').trim();
            const drMatch = body.match(/\(([^()\d]{2,10})\)\s*$/);
            out.push({
                date: normalizeDateStr(dm[1]),
                procedure: cleanText(body),
                doctor: drMatch ? cleanText(drMatch[1]) : '',
            });
        }
        return out;
    }

    function parseBriefAdmissionRows(doc) {
        const table = findSectionTable(doc, /^住院史$/);
        if (!table) return [];
        const out = [];
        for (const cells of extractTableRowsText(table)) {
            const line = cells.join(' ').trim();
            if (!line || /^住院史$/.test(line)) continue;
            const deptMatch = line.match(/科部\s*[:：]\s*([^\s]+)/);
            const inMatch = line.match(/入\s*[:：]\s*(\d{4}\/\d{1,2}\/\d{1,2})/);
            const outMatch = line.match(/出\s*[:：]\s*(\d{4}\/\d{1,2}\/\d{1,2})/);
            const dxMatch = line.match(/診斷\s*[:：]\s*(.+)$/);
            if (deptMatch || inMatch) {
                out.push({
                    dept: deptMatch ? deptMatch[1] : '',
                    admitDate: inMatch ? normalizeDateStr(inMatch[1]) : '',
                    dischargeDate: outMatch ? normalizeDateStr(outMatch[1]) : '',
                    dx: dxMatch ? cleanText(dxMatch[1]) : '',
                });
            }
        }
        return out;
    }

    function parseBriefMedicalRecordHtml(html, options = {}) {
        const doc = parseHtmlDoc(html);
        const identity = parseBriefIdentity(doc);
        const allergies = parseAllergiesFromBrief(doc);
        const opdMeds = parseBriefDrugTable(doc.getElementById('TableOutPatientDrug'), 'OPD', options);
        const erMeds = parseBriefDrugTable(doc.getElementById('TableEmerPatientDrug'), 'ER', options);
        const meds = [...opdMeds, ...erMeds].sort((a, b) => b.latestDate.localeCompare(a.latestDate));
        const surgeries = parseBriefSurgeryRows(doc);
        const admissions = parseBriefAdmissionRows(doc);
        const nursingHistoryText = cleanText(doc.getElementById('TableNursingHistory')?.textContent || '');
        return { identity, allergies, meds, opdMeds, erMeds, surgeries, admissions, nursingHistoryText };
    }

    function parseFutureScheduleFromDoc(doc, options = {}) {
        if (!doc) return [];
        const deptRe = options && options.deptRe ? options.deptRe : null;
        let table = doc.getElementById('TableFutureSchedule');
        if (!table) {
            for (const cand of doc.querySelectorAll('table')) {
                const rows = extractTableRowsText(cand);
                if (rows.some((r) => r.some((c) => /^日期$/.test(c)) && r.some((c) => /^(?:科別|科部)$/.test(c)) && r.some((c) => /^醫師$/.test(c)))) {
                    table = cand;
                    break;
                }
            }
        }
        if (!table) return [];
        const rows = extractTableRowsText(table);
        const headerIdx = rows.findIndex((r) => r.some((c) => /^日期$/.test(c)) && r.some((c) => /科別|科部/.test(c)) && r.some((c) => /^醫師$/.test(c)));
        if (headerIdx < 0) return [];
        const headers = rows[headerIdx];
        const dateIdx = headers.findIndex((h) => /^日期$/.test(h));
        const periodIdx = headers.findIndex((h) => /時段/.test(h));
        const deptIdx = headers.findIndex((h) => /^(?:科別|科部)$/.test(h) || /科別|科部/.test(h));
        const subDeptIdx = headers.findIndex((h) => /次專科/.test(h));
        const clinicIdx = headers.findIndex((h) => /診別/.test(h));
        const seqIdx = headers.findIndex((h) => /診號/.test(h));
        const doctorIdx = headers.findIndex((h) => /^醫師$/.test(h) || /醫師/.test(h));

        const out = [];
        const seen = new Set();
        for (const cells of rows.slice(headerIdx + 1)) {
            if (cells.length < 3 || dateIdx < 0) continue;
            const date = normalizeDateStr(cells[dateIdx] || '');
            if (!date) continue;
            const dept = deptIdx >= 0 ? cleanText(cells[deptIdx] || '') : '';
            const subDept = subDeptIdx >= 0 ? cleanText(cells[subDeptIdx] || '') : '';
            if (deptRe && !deptRe.test(dept) && !deptRe.test(subDept)) continue;
            const period = periodIdx >= 0 ? cleanText(cells[periodIdx] || '') : '';
            const clinicNo = clinicIdx >= 0 ? cleanText(cells[clinicIdx] || '') : '';
            const seqNo = seqIdx >= 0 ? cleanText(cells[seqIdx] || '') : '';
            const doctor = doctorIdx >= 0 ? cleanText(cells[doctorIdx] || '') : '';
            const key = `${date}|${doctor.replace(/^Dr\.?\s*/i, '')}|${period}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const dx = [period, subDept, clinicNo ? `${clinicNo}診` : '', seqNo ? `${seqNo}號` : ''].filter(Boolean).join(' ');
            out.push({
                date,
                period,
                dept,
                subDept,
                clinicNo,
                seqNo,
                doctor,
                dx,
                isFuture: true,
            });
        }
        out.sort((a, b) => a.date.localeCompare(b.date) || a.doctor.localeCompare(b.doctor));
        return out;
    }

    function parseFutureScheduleHtml(html, options = {}) {
        return parseFutureScheduleFromDoc(parseHtmlDoc(html), options);
    }

    const DISCHARGE_DX_HEADING_RE = /^出院診斷(?:\s*[（(]\s*Discharge\s*Diagnosis\s*[）)])?$/i;
    const DISCHARGE_SECTION_STOP_RE = /^(?:轉出加護病房診斷|Diagnosis\s+for\s+ICU|主\s*訴|Chief\s+Complaint|病\s*史|Patient\s+History|身體診察|Physical\s+Examination|手\s*術|Operation|住院治療經過|Course\s+and\s+Treatment|併發症|Complication|檢驗紀錄|Laboratory\s+Report|檢查紀錄|Examination\s+Report|影像報告|Imaging\s+Report|轉出\/出院情況|Transfer\/Discharge\s+Status|病理報告|Pathology\s+Report|轉出\/出院指示|Follow-up\s+Instructions|其\s*他|Others)(?:\s*[（(].*[）)])?/i;

    function extractDischargeDiagnosesFromText(text) {
        const lines = String(text || '').replace(/\r/g, '').split('\n');
        const out = [];
        let inDx = false;
        for (const rawLine of lines) {
            const line = cleanText(rawLine);
            if (!line) continue;
            if (!inDx) {
                if (DISCHARGE_DX_HEADING_RE.test(line)) {
                    inDx = true;
                } else {
                    const inline = line.match(/^出院診斷(?:\s*[（(]\s*Discharge\s*Diagnosis\s*[）)])?\s*[:：]\s*(.+)$/i);
                    if (inline) {
                        inDx = true;
                        if (cleanText(inline[1])) out.push(cleanText(inline[1]));
                    }
                }
                continue;
            }
            if (DISCHARGE_SECTION_STOP_RE.test(line)) break;
            out.push(line);
        }
        return out;
    }

    function parseDischargeSummaryHtml(html) {
        const doc = parseHtmlDoc(html);
        const basicText = cleanText(doc.getElementById('DischargeNotePatBasic')?.textContent || '');
        const admitMatch = basicText.match(/入院日\s*[:：]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);
        const dischMatch = basicText.match(/出院日\s*[:：]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);

        const allTables = [...doc.querySelectorAll('table')];
        const prioritized = [
            ...allTables.filter((t) => /^TableDischargeSummary/i.test(t.id || '')),
            ...allTables.filter((t) => !/^TableDischargeSummary/i.test(t.id || '')),
        ];

        let dischargeDiagnoses = [];
        for (const table of prioritized) {
            const rows = getDirectTableRows(table);
            for (let i = 0; i < rows.length - 1; i += 1) {
                const headingText = cleanText(rows[i].textContent);
                if (!DISCHARGE_DX_HEADING_RE.test(headingText)) continue;
                const nextRow = rows[i + 1];
                const divs = nextRow.querySelectorAll ? [...nextRow.querySelectorAll('div')] : [];
                const targetDiv = divs.find((d) => /^PanelDischargeContent/i.test(d.id || '')) || divs[0] || getDirectRowCells(nextRow)[0] || nextRow;
                const lines = extractElementLines(targetDiv);
                if (lines.length) {
                    dischargeDiagnoses = lines;
                    break;
                }
            }
            if (dischargeDiagnoses.length) break;
        }

        const text = parseSimpleNoteBodyText(html);
        if (!dischargeDiagnoses.length && text) {
            dischargeDiagnoses = extractDischargeDiagnosesFromText(text);
        }

        return {
            admitDate: admitMatch ? normalizeDateStr(admitMatch[1]) : '',
            dischargeDate: dischMatch ? normalizeDateStr(dischMatch[1]) : '',
            dischargeDiagnoses,
            dischargeDiagnosisText: dischargeDiagnoses.join('\n'),
            text,
        };
    }

    function parseOpdPrescriptions(doc) {
        const items = [];
        for (const table of doc.querySelectorAll('table')) {
            const rows = extractTableRowsText(table);
            if (rows.length < 2) continue;
            const headerIdx = rows.findIndex((r) => r.includes('商品名') && r.includes('途徑'));
            if (headerIdx < 0) continue;
            const headers = rows[headerIdx];
            const nameIdx = headers.indexOf('商品名');
            const doseIdx = headers.indexOf('劑量');
            const freqIdx = headers.indexOf('頻率');
            const routeIdx = headers.indexOf('途徑');
            const daysIdx = headers.indexOf('天數');
            for (const row of rows.slice(headerIdx + 1)) {
                if (row.length < headers.length) continue;
                const name = cleanText(row[nameIdx] || '');
                if (!name || /^重複原因/.test(name)) continue;
                items.push({
                    name,
                    dose: doseIdx >= 0 ? cleanText(row[doseIdx] || '') : '',
                    freq: freqIdx >= 0 ? cleanText(row[freqIdx] || '') : '',
                    route: routeIdx >= 0 ? cleanText(row[routeIdx] || '') : '',
                    days: daysIdx >= 0 ? cleanText(row[daysIdx] || '') : '',
                });
            }
        }
        return items;
    }

    function parseOpdNoteHtml(html) {
        const doc = parseHtmlDoc(html);
        const basicText = cleanText(doc.getElementById('TablePatientBasic')?.textContent || '');
        const deptMatch = basicText.match(/科部\s*[:：]\s*([^\s]+)/);
        const dateMatch = basicText.match(/看診日期\s*[:：]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);
        const doctorMatch = basicText.match(/主治醫師\s*[:：]\s*([^\s]+)/);
        const nameMatch = basicText.match(/姓\s*名\s*[:：]\s*([^\s(]+)/);
        const accMatch = basicText.match(/(?:^|\s)([A-Za-z0-9]{2,20})\s+(?:總院區|新竹|竹東|雲林|金山|癌醫|北護)/)
            || basicText.match(/\b(\d{2}[A-Z]\d{6,10})\b/);
        const visitDate = dateMatch ? normalizeDateStr(dateMatch[1]) : '';
        const dept = deptMatch ? deptMatch[1] : '';

        const subjectLines = extractElementLines(doc.getElementById('TableSubjectContent'));
        const objectLines = extractElementLines(doc.getElementById('TableObjectContent'));
        const planLines = extractElementLines(doc.getElementById('TablePlanningContent'));
        const hasClinicalContent = objectLines.length > 0 || subjectLines.length > 0 || planLines.length > 0;

        const subjectText = subjectLines.join('\n');
        const objectText = objectLines.join('\n');
        const planText = planLines.join('\n');
        const fullText = [subjectText, objectText, planText].filter(Boolean).join('\n\n')
            || noteHtmlToText(doc.body ? (doc.body.innerHTML || doc.body.textContent) : html);

        return {
            meta: {
                dept,
                visitDate,
                doctor: doctorMatch ? doctorMatch[1] : '',
                name: nameMatch ? nameMatch[1] : '',
                accountIdse: accMatch ? accMatch[1] : '',
            },
            hasClinicalContent,
            prescriptions: parseOpdPrescriptions(doc),
            futureSchedule: parseFutureScheduleFromDoc(doc),
            subjectLines,
            objectLines,
            planLines,
            subjectText,
            objectText,
            planText,
            fullText,
        };
    }

    function parseSimpleNoteBodyText(html) {
        const doc = parseHtmlDoc(html);
        const container = doc.getElementById('UpdatePlaceHolderShowContent') || doc.body || doc;
        const raw = typeof container.innerHTML === 'string' && container.innerHTML
            ? container.innerHTML
            : String(container.textContent || html || '');
        return noteHtmlToText(raw);
    }

    function isSameOriginUrl(url) {
        try {
            const base = root.location?.origin || '';
            if (!base) return true;
            return new URL(String(url), base).origin === base;
        } catch {
            return true;
        }
    }

    function gmRequest(opts) {
        return new Promise((resolve, reject) => {
            if (root.__NTUH_DEVTOOLS_SHIM__ || typeof root.GM_xmlhttpRequest !== 'function') {
                reject(new Error('跨網域請求需要 Tampermonkey（GM_xmlhttpRequest）'));
                return;
            }
            try {
                root.GM_xmlhttpRequest({
                    method: opts.method || 'GET',
                    url: opts.url,
                    headers: opts.headers || {},
                    data: opts.data,
                    timeout: opts.timeoutMs || FETCH_TIMEOUT_MS,
                    anonymous: false,
                    onload: (r) => {
                        if (isLoginRedirect(r?.finalUrl)) {
                            reject(new Error('登入或 SESSION 已逾時，請重新整理或登入'));
                            return;
                        }
                        if (!r || r.status < 200 || r.status >= 300) {
                            reject(new Error(`HTTP ${r?.status || 0}`));
                            return;
                        }
                        resolve(r.responseText || '');
                    },
                    onerror: () => reject(new Error('跨網域請求失敗')),
                    ontimeout: () => reject(new Error('請求逾時')),
                });
            } catch (err) {
                reject(err);
            }
        });
    }

    async function requestText(url, init = {}, timeoutMs = FETCH_TIMEOUT_MS) {
        if (isSameOriginUrl(url)) {
            const res = await fetchWithTimeout(url, init, timeoutMs);
            return res.text();
        }
        return gmRequest({
            method: init.method || 'GET',
            url,
            headers: init.headers,
            data: init.body,
            timeoutMs,
        });
    }

    function isLoginRedirect(url) {
        return /\/Login\.aspx/i.test(String(url || ''));
    }

    async function fetchWithTimeout(url, init = {}, timeoutMs = FETCH_TIMEOUT_MS) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, {
                credentials: 'same-origin',
                ...init,
                signal: ctrl.signal,
            });
            if (isLoginRedirect(res.url)) {
                throw new Error('登入或 SESSION 已逾時，請重新整理或登入');
            }
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            return res;
        } catch (err) {
            if (err && err.name === 'AbortError') throw new Error('請求逾時');
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    let pdfWorkerReadyPromise = null;
    function ensurePdfWorker(options = {}) {
        if (pdfWorkerReadyPromise) return pdfWorkerReadyPromise;
        const resourceName = options.resourceName || 'pdfWorker';
        const fallbackUrl = options.fallbackUrl
            || 'https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/vendor/pdf.worker.min.js';
        pdfWorkerReadyPromise = (async () => {
            if (typeof root.pdfjsLib === 'undefined') {
                throw new Error('PDF 解析元件未載入（DevTools 模式請直接點「PDF ↗」開啟檢視）');
            }
            if (root.pdfjsLib.GlobalWorkerOptions.workerSrc) return;
            let workerText = '';
            try {
                if (typeof root.GM_getResourceText === 'function') {
                    workerText = root.GM_getResourceText(resourceName) || '';
                }
            } catch {
                workerText = '';
            }
            if (!workerText && !root.__NTUH_DEVTOOLS_SHIM__ && typeof root.GM_xmlhttpRequest === 'function') {
                workerText = await new Promise((resolve) => {
                    try {
                        root.GM_xmlhttpRequest({
                            method: 'GET',
                            url: fallbackUrl,
                            timeout: 15000,
                            onload: (r) => resolve((r && r.responseText) || ''),
                            onerror: () => resolve(''),
                            ontimeout: () => resolve(''),
                        });
                    } catch {
                        resolve('');
                    }
                });
            }
            if (!workerText) {
                throw new Error('無法載入 PDF Worker（請改用 Tampermonkey 或直接點「PDF ↗」）');
            }
            const blob = new Blob([workerText], { type: 'application/javascript' });
            root.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob);
        })().catch((err) => {
            pdfWorkerReadyPromise = null;
            throw err;
        });
        return pdfWorkerReadyPromise;
    }

    async function extractPdfTextFromBytes(bytes) {
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const header = new TextDecoder('ascii').decode(u8.slice(0, 5));
        if (header !== '%PDF-') {
            throw new Error('回傳內容非 PDF（可能無權限或登入逾時）');
        }
        const pdf = await root.pdfjsLib.getDocument({ data: u8, isEvalSupported: false }).promise;
        const pageTexts = [];
        for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
            const page = await pdf.getPage(pageNo);
            const content = await page.getTextContent();
            const rows = new Map();
            for (const item of content.items) {
                const y = Math.round(Number(item.transform?.[5] || 0) / 3) * 3;
                if (!rows.has(y)) rows.set(y, []);
                rows.get(y).push({ x: Number(item.transform?.[4] || 0), text: item.str || '' });
            }
            const pageText = [...rows.entries()]
                .sort((a, b) => b[0] - a[0])
                .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.text).join(' '))
                .join('\n');
            pageTexts.push(pageText);
        }
        return pageTexts.join('\n');
    }

    async function fetchPdfText(url, timeoutMs = PDF_TIMEOUT_MS) {
        await ensurePdfWorker();
        const res = await fetchWithTimeout(url, { method: 'GET' }, timeoutMs);
        const buf = await res.arrayBuffer();
        return extractPdfTextFromBytes(new Uint8Array(buf));
    }

    function cleanPdfLines(text) {
        return String(text || '')
            .replace(/\r/g, '')
            .split('\n')
            .map((line) => cleanText(line))
            .filter(Boolean)
            .filter((line) => {
                const compact = line.replace(/\s+/g, '');
                return !PDF_NOISE_PATTERNS.some((re) => re.test(compact) || re.test(line));
            });
    }

    function extractLabeledSections(lines, defs, multilineKeys = new Set()) {
        const out = {};
        for (const d of defs) out[d.key] = '';
        let activeKey = '';
        for (const line of lines) {
            let matched = false;
            for (const def of defs) {
                const m = line.match(def.re);
                if (m) {
                    activeKey = def.key;
                    const inlineVal = cleanText(m[1] || '');
                    if (inlineVal) {
                        const joiner = multilineKeys.has(activeKey) ? '\n' : ' ';
                        out[activeKey] = out[activeKey] ? `${out[activeKey]}${joiner}${inlineVal}` : inlineVal;
                    }
                    matched = true;
                    break;
                }
            }
            if (matched) continue;
            if (/^(?:簽章|醫師簽名|主治醫師簽章)/.test(line)) {
                activeKey = '';
                continue;
            }
            if (/^列印時間/.test(line)) {
                continue;
            }
            if (activeKey) {
                const joiner = multilineKeys.has(activeKey) ? '\n' : ' ';
                out[activeKey] = out[activeKey] ? `${out[activeKey]}${joiner}${line}` : line;
            }
        }
        for (const key of Object.keys(out)) {
            if (multilineKeys.has(key)) {
                out[key] = out[key].split('\n').map(cleanText).filter(Boolean).join('\n');
            } else {
                out[key] = cleanText(out[key]);
            }
        }
        return out;
    }

    function parseSurgeryPdfText(text) {
        const lines = cleanPdfLines(text);
        const sections = extractLabeledSections(lines, [
            { key: 'surgeon', re: /^主治醫師\s*\(?VS\)?\s*[:：](.*)$/i },
            { key: 'assistant', re: /^助\s*手\s*[:：](.*)$/ },
            { key: 'anesthesia', re: /^麻醉方式\s*[:：](.*)$/ },
            { key: 'preOpDx', re: /^術前診斷\s*[:：](.*)$/ },
            { key: 'postOpDx', re: /^術後診斷\s*[:：](.*)$/ },
            { key: 'pathology', re: /^病\s*理\s*[:：](.*)$/ },
            { key: 'specimen', re: /^檢\s*體\s*[:：](.*)$/ },
            { key: 'method', re: /^Operative\s*Method\s*[:：](.*)$/i },
            { key: 'findings', re: /^Operative\s*Findings\s*[:：](.*)$/i },
            { key: 'procedures', re: /^Operative\s*Procedures?\s*[:：](.*)$/i },
        ], new Set(['findings', 'procedures']));
        return {
            surgeon: sections.surgeon,
            preOpDx: sections.preOpDx,
            postOpDx: sections.postOpDx,
            method: sections.method,
            findings: sections.findings.slice(0, 320),
            fullFindings: sections.findings,
        };
    }

    function parseConsultPdfText(text) {
        const lines = cleanPdfLines(text);
        const headerDefs = [
            { key: 'requestDept', re: /^申請科部\s*[:：](.*)$/ },
            { key: 'requestDoctor', re: /^申請醫師\s*[:：](.*)$/ },
            { key: 'consultDept', re: /^會診科部\s*[:：](.*)$/ },
            { key: 'consultDoctor', re: /^會診醫師\s*[:：](.*)$/ },
            { key: 'consultType', re: /^會診類別\s*[:：](.*)$/ },
            { key: 'subject', re: /^主\s*旨\s*[:：](.*)$/ },
            { key: 'requestContent', re: /^內\s*容\s*[:：](.*)$/ },
        ];
        const out = {
            requestDept: '',
            requestDoctor: '',
            consultDept: '',
            consultDoctor: '',
            consultType: '',
            subject: '',
            requestContent: '',
            visitTime: '',
            reply: '',
            condition: '',
            diagnosis: '',
            suggestion: '',
        };
        const multilineKeys = new Set(['requestContent', 'reply', 'condition', 'diagnosis', 'suggestion']);
        const appendVal = (key, rawVal) => {
            const val = cleanText(rawVal || '');
            if (!key || !val) return;
            const joiner = multilineKeys.has(key) ? '\n' : ' ';
            out[key] = out[key] ? `${out[key]}${joiner}${val}` : val;
        };

        let inReply = false;
        let skipPageHeader = false;
        let activeKey = '';
        let lastReplySubKey = 'reply';

        for (const line of lines) {
            if (!inReply) {
                const replyStart = line.match(/^回覆內容結果\s*[:：](.*)$/);
                if (replyStart) {
                    inReply = true;
                    skipPageHeader = false;
                    activeKey = 'reply';
                    lastReplySubKey = 'reply';
                    appendVal('reply', replyStart[1]);
                    continue;
                }
                let matchedHeader = false;
                for (const def of headerDefs) {
                    const m = line.match(def.re);
                    if (m) {
                        activeKey = def.key;
                        appendVal(activeKey, m[1]);
                        matchedHeader = true;
                        break;
                    }
                }
                if (matchedHeader) continue;
                if (/^(?:申請時間|預計照會時間|會診者|簽章|醫師簽名|主治醫師簽章|列印時間)\s*[:：]?/.test(line)
                    || /^(?:會診單|年齡\s*[:：].*性別\s*[:：])$/.test(line)) {
                    activeKey = '';
                    continue;
                }
                if (activeKey) appendVal(activeKey, line);
                continue;
            }

            if (/^\*{2,}\s*下頁接續\s*\*{2,}$/.test(line)) {
                skipPageHeader = true;
                continue;
            }
            const contMatch = line.match(/^(回覆內容結果|病\s*情(?:\s*描\s*述)?|(?:臨\s*床\s*)?診\s*斷|建\s*議(?:\s*事\s*項)?)\s*[（(]\s*接續上頁\s*[）)]\s*[:：]?(.*)$/);
            if (contMatch) {
                skipPageHeader = false;
                const label = contMatch[1].replace(/\s+/g, '');
                if (/^病情/.test(label)) {
                    activeKey = 'condition';
                    lastReplySubKey = 'condition';
                } else if (/診斷$/.test(label)) {
                    activeKey = 'diagnosis';
                    lastReplySubKey = 'diagnosis';
                } else if (/^建議/.test(label)) {
                    activeKey = 'suggestion';
                    lastReplySubKey = 'suggestion';
                } else {
                    activeKey = lastReplySubKey || 'reply';
                }
                appendVal(activeKey, contMatch[2]);
                continue;
            }
            if (/^(?:會診單|年齡\s*[:：].*性別\s*[:：]|(?:申請科部|申請醫師|會診科部|會診醫師|申請時間|預計照會時間)\s*[:：])/.test(line)) {
                skipPageHeader = true;
                continue;
            }
            if (skipPageHeader) continue;

            const visitMatch = line.match(/^醫師訪視時間\s*[:：](.*)$/);
            if (visitMatch) {
                if (!out.visitTime) out.visitTime = cleanText(visitMatch[1] || '');
                continue;
            }
            const condMatch = line.match(/^病\s*情(?:\s*描\s*述)?\s*[:：](.*)$/);
            if (condMatch) {
                activeKey = 'condition';
                lastReplySubKey = 'condition';
                appendVal('condition', condMatch[1]);
                continue;
            }
            const dxMatch = line.match(/^(?:臨\s*床\s*)?診\s*斷\s*[:：](.*)$/);
            if (dxMatch) {
                activeKey = 'diagnosis';
                lastReplySubKey = 'diagnosis';
                appendVal('diagnosis', dxMatch[1]);
                continue;
            }
            const sugMatch = line.match(/^建\s*議(?:\s*事\s*項)?\s*[:：](.*)$/);
            if (sugMatch) {
                activeKey = 'suggestion';
                lastReplySubKey = 'suggestion';
                appendVal('suggestion', sugMatch[1]);
                continue;
            }
            if (/^(?:回覆者|確認者|確認日期|簽章|醫師簽名|主治醫師簽章)\s*[:：]?/.test(line)) {
                activeKey = '';
                continue;
            }
            if (/^列印時間\s*[:：]?/.test(line)) {
                continue;
            }
            if (activeKey) appendVal(activeKey, line);
        }

        for (const key of Object.keys(out)) {
            if (multilineKeys.has(key)) {
                out[key] = out[key].split('\n').map(cleanText).filter(Boolean).join('\n');
            } else {
                out[key] = cleanText(out[key]);
            }
        }

        const fullCondition = out.condition || out.reply;
        const fullReply = fullCondition;
        const fullDiagnosis = out.diagnosis;
        const fullSuggestion = out.suggestion;

        return {
            requestDept: out.requestDept,
            consultDoctor: out.consultDoctor,
            consultType: out.consultType,
            subject: out.subject,
            visitTime: out.visitTime,
            condition: fullCondition.slice(0, 400),
            fullCondition,
            diagnosis: fullDiagnosis,
            fullDiagnosis,
            suggestion: fullSuggestion.slice(0, 400),
            fullSuggestion,
            reply: fullReply.slice(0, 400),
            fullReply,
        };
    }

    function formatConsultImportText(consult, titlePrefix = 'Prior Consult') {
        if (!consult) return '';
        const header = `[${titlePrefix} - ${consult.date || '?'}${consult.contextLabel ? ` (${consult.contextLabel})` : ''}]`;
        const s = consult.pdfSummary || {};
        const lines = [header];
        if (s.requestDept) lines.push(`申請科部: ${s.requestDept}${s.consultType ? ` (${s.consultType})` : ''}`);
        if (s.subject) lines.push(`主旨: ${s.subject}`);
        const replyBody = s.fullCondition || s.fullReply || s.reply;
        if (replyBody) lines.push(`回覆內容:\n${replyBody}`);
        if (s.fullDiagnosis || s.diagnosis) lines.push(`診斷: ${s.fullDiagnosis || s.diagnosis}`);
        if (s.fullSuggestion || s.suggestion) lines.push(`建議:\n${s.fullSuggestion || s.suggestion}`);
        return lines.join('\n');
    }

    // ═════════════════════════════════════════════
    // 6. 住院／急診 Progress / Admission Note 直抓（Notes.asmx + PAP.asmx）
    // ═════════════════════════════════════════════

    function deriveEmergencyOrigin(origin) {
        const raw = String(origin || '').trim();
        if (!raw) return '';
        try {
            const parsed = new URL(raw);
            parsed.hostname = parsed.hostname.replace(/^([a-z0-9-]*)ihisaw\./i, '$1ehisaw.');
            return parsed.origin;
        } catch {
            return raw.replace(/(\/\/[a-z0-9-]*)ihisaw\./i, '$1ehisaw.');
        }
    }

    function buildProgressNoteUrl(ctx) {
        if (!ctx || !ctx.accountIdse || ctx.patClass === 'O') return '';
        if (ctx.patClass === 'E') {
            const erOrigin = deriveEmergencyOrigin(ctx.origin);
            return `${erOrigin}/WebApplication/Emergency/InsertProgressNoteContent.aspx?SESSION=${encodeURIComponent(ctx.session || '')}&PersonID=${encodeURIComponent(ctx.personId || '')}&Seed=&AccountIDSE=${encodeURIComponent(ctx.accountIdse)}`;
        }
        return `${ctx.origin}/WebApplication/InPatient/Ward/InsertProgressNoteContent.aspx?SESSION=${encodeURIComponent(ctx.session || '')}&PatClass=${encodeURIComponent(ctx.patClass || 'I')}&AccountIDSE=${encodeURIComponent(ctx.accountIdse)}&PersonID=${encodeURIComponent(ctx.personId || '')}&Hosp=${encodeURIComponent(ctx.hosp || 'T0')}&Seed=&EMRPop=Y`;
    }

    function decodeRec(v) {
        return REC_CODES.reduce(
            (t, [code, ch]) => t.split(code).join(ch),
            String(Array.isArray(v) ? v[0] : (v === null || v === undefined ? '' : v))
        ).replace(/\r\n?/g, '\n');
    }

    function parseProgressNoteRows(html, accountIdse) {
        const doc = parseHtmlDoc(html);
        const allRows = [];
        for (const tr of doc.querySelectorAll('tr')) {
            const noteType = (tr.getAttribute('notetype') || '').trim().toLowerCase();
            if (!noteType) continue;
            let insertDateTime = cleanText(tr.getAttribute('insertdatetime') || '');
            if (!insertDateTime && tr.querySelectorAll) {
                const spans = [...tr.querySelectorAll('span')];
                const fullSpan = spans.find((s) => /_InsertDateTimeFull$/i.test(s.id || ''))
                    || spans.find((s) => /_InsertDateTime$/i.test(s.id || ''));
                if (fullSpan) insertDateTime = cleanText(fullSpan.textContent || '');
            }
            if (!insertDateTime || !/^(?:19|20)\d{2}/.test(insertDateTime)) {
                const titleTargets = [tr, ...(tr.querySelectorAll ? [...tr.querySelectorAll('td, span, a')] : [])];
                for (const el of titleTargets) {
                    const title = String(el.getAttribute?.('title') || '');
                    if (!title) continue;
                    const tm = title.match(/紀錄時間\s*[:：]\s*((?:19|20)\d{2}[/-]\d{1,2}[/-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/)
                        || title.match(/((?:19|20)\d{2}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?)/);
                    if (tm) {
                        insertDateTime = cleanText(tm[1]);
                        break;
                    }
                }
            }
            let noteName = '';
            if (tr.querySelectorAll) {
                const links = [...tr.querySelectorAll('a')];
                const nameLink = links.find((a) => /_NoteName$/i.test(a.id || '')) || links[0];
                if (nameLink) noteName = cleanText(nameLink.textContent || '');
            }
            allRows.push({
                noteType,
                accountNo: cleanText(tr.getAttribute('accountno') || ''),
                seqNo: cleanText(tr.getAttribute('caseseqno') || ''),
                version: cleanText(tr.getAttribute('version') || '') || '1',
                isLastVersion: cleanText(tr.getAttribute('islastverion') || '').toLowerCase() === 'true',
                insertDateTime,
                completeFlag: cleanText(tr.getAttribute('completeflag') || '') || 'V',
                viewerType: cleanText(tr.getAttribute('viewertype') || ''),
                noteName,
                vsEmpNo: cleanText(tr.getAttribute('vsempno') || ''),
                crEmpNo: cleanText(tr.getAttribute('crempno') || ''),
                loginEmpNo: cleanText(tr.getAttribute('loginempno') || ''),
                emrDocCode: cleanText(tr.getAttribute('emrdoccode') || ''),
            });
        }
        if (!accountIdse) return allRows;
        return allRows.filter((r) => r.accountNo && r.accountNo === accountIdse);
    }

    const NHI_MED_NOTE_TITLE_RE = /(?:健保|藥歷|雲端|\bNHI\b|\bmeds?\b|medication|mediation|用藥|藥物)/i;
    const PHOTO_NOTE_TITLE_RE = /(?:^|\b)photo\s*note(?:\b|$)/i;

    function isNhiMedNoteRow(row) {
        if (!row || !row.seqNo) return false;
        if (String(row.viewerType || '').toUpperCase() === 'PDF') return false;
        if (row.noteType === 'admission') return false;
        const name = String(row.noteName || '');
        if (!name || PHOTO_NOTE_TITLE_RE.test(name)) return false;
        return NHI_MED_NOTE_TITLE_RE.test(name);
    }

    function sortNoteRowsLatestFirst(rows) {
        return rows.slice().sort((a, b) => {
            if (a.isLastVersion !== b.isLastVersion) return a.isLastVersion ? -1 : 1;
            const ta = Date.parse((a.insertDateTime || '').replace(/-/g, '/')) || 0;
            const tb = Date.parse((b.insertDateTime || '').replace(/-/g, '/')) || 0;
            return tb - ta;
        });
    }

    function pickLatestNoteRow(rows, noteType) {
        const filtered = (rows || []).filter((r) => r.noteType === noteType && r.seqNo);
        if (!filtered.length) return null;
        if (noteType === 'progress') {
            const nonSpecial = filtered.filter((r) => !isNhiMedNoteRow(r) && !PHOTO_NOTE_TITLE_RE.test(r.noteName || ''));
            return nonSpecial.length ? sortNoteRowsLatestFirst(nonSpecial)[0] : null;
        }
        return sortNoteRowsLatestFirst(filtered)[0];
    }

    function pickLatestNhiMedRow(rows) {
        const matched = (rows || []).filter(isNhiMedNoteRow);
        if (!matched.length) return null;
        return sortNoteRowsLatestFirst(matched)[0];
    }

    function parsePapResponse(payload) {
        const inner = unwrapAspNetJson(payload);
        const rows = Array.isArray(inner) ? inner : (inner ? [inner] : []);
        const collectField = (field) => {
            const parts = [];
            for (const row of rows) {
                if (!row || !row[field]) continue;
                const val = row[field];
                if (Array.isArray(val)) {
                    for (const item of val) {
                        const t = decodeRec(item).trim();
                        if (t) parts.push(t);
                    }
                } else {
                    const t = decodeRec(val).trim();
                    if (t) parts.push(t);
                }
            }
            return parts.join('\n').trim();
        };
        return {
            problem: collectField('Problem'),
            assessment: collectField('Assessment'),
            plan: collectField('Plan'),
        };
    }

    function formatProgressNoteSummaryText(pn) {
        if (!pn || !pn.available) return '';
        const lines = [];
        if (pn.latestProgress) {
            const p = pn.latestProgress;
            const titleLabel = p.noteName || 'Progress Note';
            const bodyLines = [];
            if (p.pap?.problem) bodyLines.push(`Problem:\n${p.pap.problem}`);
            if (p.pap?.assessment) bodyLines.push(`Assessment:\n${p.pap.assessment}`);
            if (p.pap?.plan) bodyLines.push(`Plan:\n${p.pap.plan}`);
            if (!bodyLines.length && p.text) {
                bodyLines.push(p.text.slice(0, 1200));
            }
            if (bodyLines.length) {
                lines.push(`[${titleLabel} ${p.date || ''}]`, ...bodyLines);
            }
        }
        if (pn.admission && pn.admission.text) {
            lines.push(`[Admission Note ${pn.admission.date || ''}]`);
            lines.push(pn.admission.text.slice(0, 1200));
        }
        return lines.join('\n\n').trim();
    }

    function formatNhiMedNoteText(pn) {
        const med = pn && pn.nhiMedNote;
        if (!med || !med.text) return '';
        const title = med.noteName || '健保藥歷';
        const tag = [title, med.date || ''].filter(Boolean).join(' ');
        return `[${tag}]\n${med.text.slice(0, 1500)}`.trim();
    }

    function inferNhiMedEye(diagnosis, name) {
        const src = `${diagnosis || ''} ${name || ''}`;
        const hasOd = /右側|右眼|\b(?:OD|RE|right\s+eye)\b/i.test(src);
        const hasOs = /左側|左眼|\b(?:OS|LE|left\s+eye)\b/i.test(src);
        const hasOu = /雙側|雙眼|\b(?:OU|BE|bilateral)\b/i.test(src);
        if (hasOu || (hasOd && hasOs)) return 'OU';
        if (hasOd) return 'OD';
        if (hasOs) return 'OS';
        return '';
    }

    function parseNhiMedNoteText(text) {
        const lines = String(text || '')
            .replace(/\r\n?/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
        const out = [];
        let i = 0;
        while (i < lines.length) {
            if (lines[i].includes('\t')) {
                const cols = lines[i].split('\t').map((c) => cleanText(c));
                const singleDate = cols.length >= 8 ? normalizeRocOrAdDate(cols[0]) : '';
                if (singleDate && cols[7]) {
                    const diagnosis = cols[4] || '';
                    const name = cols[7] || '';
                    out.push({
                        date: singleDate,
                        rawDate: cols[0],
                        facility: cols[1] || '',
                        visitType: cols[2] || '',
                        facilityCode: cols[3] || '',
                        diagnosis,
                        icd10: cols[5] || '',
                        generic: cols[6] || '',
                        name,
                        freq: cols[8] || '',
                        days: cols[9] || '',
                        eye: inferNhiMedEye(diagnosis, name),
                    });
                    i += 1;
                    continue;
                }
            }

            if (i + 3 < lines.length) {
                const p0 = lines[i].split('\t').map((c) => cleanText(c));
                const date = p0.length >= 2 ? normalizeRocOrAdDate(p0[0]) : '';
                const visitType = cleanText(lines[i + 1]);
                const p2 = lines[i + 2].split('\t').map((c) => cleanText(c));
                const p3 = lines[i + 3].split('\t').map((c) => cleanText(c));
                if (date && !lines[i + 1].includes('\t') && !normalizeRocOrAdDate(visitType) && p2.length >= 1 && p3.length >= 3) {
                    const diagnosis = cleanText(p2.slice(1).join(' '));
                    const name = p3[2] || '';
                    out.push({
                        date,
                        rawDate: p0[0],
                        facility: p0[1] || '',
                        visitType,
                        facilityCode: p2[0] || '',
                        diagnosis,
                        icd10: p3[0] || '',
                        generic: p3[1] || '',
                        name,
                        freq: p3[3] || '',
                        days: p3[4] || '',
                        eye: inferNhiMedEye(diagnosis, name),
                    });
                    i += 4;
                    continue;
                }
            }

            i += 1;
        }
        return out;
    }

    async function postAsmxJson(url, body, timeoutMs = FETCH_TIMEOUT_MS) {
        const asmx = getAsmx();
        const headers = {
            'Content-Type': 'application/json; charset=UTF-8',
            'Accept': 'application/json, text/javascript, */*; q=0.01',
        };
        if (isSameOriginUrl(url)) {
            if (asmx && typeof asmx.call === 'function') {
                try {
                    return await asmx.call({ url, body, headers, timeoutMs });
                } catch (err) {
                    if (err && err.name === 'AbortError') throw new Error('請求逾時');
                    throw err;
                }
            }
            const res = await fetchWithTimeout(url, {
                method: 'POST',
                headers: { ...headers, 'X-Requested-With': 'XMLHttpRequest' },
                body: JSON.stringify(body),
            }, timeoutMs);
            return unwrapAspNetJson(await res.json());
        }
        const text = await gmRequest({
            method: 'POST',
            url,
            headers: { ...headers, 'X-Requested-With': 'XMLHttpRequest' },
            data: JSON.stringify(body),
            timeoutMs,
        });
        return unwrapAspNetJson(JSON.parse(text));
    }

    function extractNoteTableText(inner) {
        if (!inner || typeof inner !== 'object') return '';
        const candidates = [
            inner.HTMLTable ? noteHtmlToText(inner.HTMLTable) : '',
            inner.HTMLTableCompareContent ? noteHtmlToText(inner.HTMLTableCompareContent) : '',
            inner.HTMLTableSpellingCheck ? noteHtmlToText(inner.HTMLTableSpellingCheck) : '',
            inner.Content ? decodeRec(inner.Content).trim() : '',
        ];
        return candidates.find(Boolean) || '';
    }

    function buildNoteServicePayload(req) {
        return {
            jsonstring: JSON.stringify({
                AccountIdse: req.accountIdse,
                CaseSeqNo: req.seqNo,
                Version: req.version,
                EmpNo: req.empNo,
                EmrDocCode: req.emrDocCode || ADMISSION_EMR_DOC_CODE,
                CompleteFlag: req.completeFlag || 'V',
            }),
            notetype: req.noteType,
        };
    }

    async function requestNoteTableContent(origin, req) {
        const serviceBase = req.serviceBasePath || WARD_SERVICE_BASE;
        const inner = await postAsmxJson(`${origin}${serviceBase}/Notes.asmx/GetNoteTableContent`, buildNoteServicePayload(req));
        return extractNoteTableText(inner);
    }

    async function requestNoteContent(origin, req) {
        const serviceBase = req.serviceBasePath || WARD_SERVICE_BASE;
        const inner = await postAsmxJson(`${origin}${serviceBase}/Notes.asmx/GetNoteContent`, buildNoteServicePayload(req));
        if (!inner || typeof inner !== 'object') return { text: '', dateTime: '', noteTitle: '' };
        const contentText = inner.Content ? decodeRec(inner.Content).trim() : '';
        const text = contentText || extractNoteTableText(inner);
        const dateTime = cleanText(inner.InsertDateTimeFullString || inner.StrInsertDateTime || inner.InsertDateTimeString || '');
        const noteTitle = cleanText(inner.NoteTitle || '');
        return { text, dateTime, noteTitle };
    }

    async function fetchNoteBody(origin, req) {
        const primaryIsContent = req.noteType === 'blank';
        const tryContent = () => requestNoteContent(origin, req);
        const tryTable = async () => ({
            text: await requestNoteTableContent(origin, req),
            dateTime: '',
            noteTitle: '',
        });
        const first = primaryIsContent ? tryContent : tryTable;
        const second = primaryIsContent ? tryTable : tryContent;

        let firstErr = null;
        let firstRes = { text: '', dateTime: '', noteTitle: '' };
        try {
            firstRes = await first();
            if (firstRes && firstRes.text) return firstRes;
        } catch (err) {
            firstErr = err;
        }

        try {
            const secondRes = await second();
            if (secondRes && secondRes.text) {
                return {
                    text: secondRes.text,
                    dateTime: secondRes.dateTime || firstRes.dateTime || '',
                    noteTitle: secondRes.noteTitle || firstRes.noteTitle || '',
                };
            }
            if (firstErr) return secondRes;
            return firstRes;
        } catch {
            if (firstErr) throw firstErr;
            return firstRes;
        }
    }

    async function requestProgressPap(origin, accountIdse, row, serviceBasePath = WARD_SERVICE_BASE) {
        const inner = await postAsmxJson(`${origin}${serviceBasePath}/PAP.asmx/GetProgressNotePAP`, {
            jsonstring: JSON.stringify({
                AccountNo: accountIdse,
                SeqNo: row.seqNo,
                Version: row.version,
            }),
            notetype: 'progress',
        });
        return parsePapResponse(inner);
    }

    function dedupeLatestRowsBySeqNo(rows) {
        const bySeq = new Map();
        for (const r of sortNoteRowsLatestFirst(rows || [])) {
            if (!r || !r.seqNo) continue;
            if (!bySeq.has(r.seqNo)) bySeq.set(r.seqNo, r);
        }
        return [...bySeq.values()];
    }

    function hasNoteBodyContent(note) {
        if (!note) return false;
        return Boolean(
            note.pap?.problem
            || note.pap?.assessment
            || note.pap?.plan
            || note.text
        );
    }

    async function fetchProgressNoteInfo(ctx) {
        const isEmergency = ctx?.patClass === 'E';
        const pnUrl = buildProgressNoteUrl(ctx);
        if (!pnUrl) {
            return { available: false, patClass: ctx?.patClass || '', isEmergency, url: '', admission: null, latestProgress: null, otherNotes: [], nhiMedNote: null, partialErrors: [], error: '' };
        }
        const targetOrigin = isEmergency ? deriveEmergencyOrigin(ctx.origin) : ctx.origin;
        const serviceBasePath = isEmergency ? ER_SERVICE_BASE : WARD_SERVICE_BASE;

        try {
            const html = await requestText(pnUrl);
            const allRows = parseProgressNoteRows(html);
            const rows = ctx.accountIdse ? parseProgressNoteRows(html, ctx.accountIdse) : allRows;
            if (ctx.accountIdse && allRows.length > 0 && !rows.length) {
                return {
                    available: false,
                    patClass: ctx.patClass || 'I',
                    isEmergency,
                    url: pnUrl,
                    admission: null,
                    latestProgress: null,
                    otherNotes: [],
                    nhiMedNote: null,
                    partialErrors: [],
                    error: '病程清單就醫帳號與當前照會不符，已拒用',
                };
            }
            if (!rows.length) {
                return { available: false, patClass: ctx.patClass || 'I', isEmergency, url: pnUrl, admission: null, latestProgress: null, otherNotes: [], nhiMedNote: null, partialErrors: [], error: '' };
            }

            const empNo = ctx.empNo || rows.find((r) => r.loginEmpNo)?.loginEmpNo || '';
            const admRow = pickLatestNoteRow(rows, 'admission');
            let progRow = pickLatestNoteRow(rows, 'progress');
            if (!progRow && isEmergency) {
                const blankTextRows = rows.filter((r) => (
                    r.noteType === 'blank'
                    && r.seqNo
                    && String(r.viewerType || '').toUpperCase() !== 'PDF'
                    && !isNhiMedNoteRow(r)
                    && !PHOTO_NOTE_TITLE_RE.test(r.noteName || '')
                ));
                if (blankTextRows.length) {
                    progRow = sortNoteRowsLatestFirst(blankTextRows)[0];
                }
            }
            const nhiMedRow = pickLatestNhiMedRow(rows);

            const excludedSeqs = new Set([admRow?.seqNo, progRow?.seqNo, nhiMedRow?.seqNo].filter(Boolean));
            const additionalRows = dedupeLatestRowsBySeqNo(
                rows.filter((r) => (
                    r.seqNo
                    && !excludedSeqs.has(r.seqNo)
                    && r.noteType !== 'admission'
                    && String(r.viewerType || '').toUpperCase() !== 'PDF'
                    && !isNhiMedNoteRow(r)
                    && !PHOTO_NOTE_TITLE_RE.test(r.noteName || '')
                ))
            ).slice(0, 2);

            const fetchNoteDetail = async (row) => {
                if (!row) return null;
                const [papRes, bodyRes] = await Promise.allSettled([
                    row.noteType === 'progress'
                        ? requestProgressPap(targetOrigin, ctx.accountIdse, row, serviceBasePath)
                        : Promise.resolve(null),
                    empNo
                        ? fetchNoteBody(targetOrigin, {
                            accountIdse: ctx.accountIdse,
                            seqNo: row.seqNo,
                            version: row.version,
                            empNo,
                            emrDocCode: row.emrDocCode,
                            completeFlag: row.completeFlag || 'V',
                            noteType: row.noteType,
                            serviceBasePath,
                        })
                        : Promise.resolve({ text: '', dateTime: '', noteTitle: '' }),
                ]);
                const papError = papRes.status === 'rejected' ? (papRes.reason?.message || String(papRes.reason)) : '';
                const textError = bodyRes.status === 'rejected' ? (bodyRes.reason?.message || String(bodyRes.reason)) : '';
                const errorParts = [
                    papError ? `PAP: ${papError}` : '',
                    textError ? `內容: ${textError}` : '',
                ].filter(Boolean);
                const bodyVal = bodyRes.status === 'fulfilled' ? bodyRes.value : { text: '', dateTime: '', noteTitle: '' };
                const rowHasYear = /^(?:19|20)\d{2}/.test(row.insertDateTime || '');
                const fullDateTime = rowHasYear ? row.insertDateTime : (bodyVal.dateTime || row.insertDateTime);
                const noteDate = normalizeDateStr(String(fullDateTime || '').slice(0, 10));
                return {
                    date: noteDate,
                    dateTime: fullDateTime,
                    noteType: row.noteType,
                    noteName: row.noteName || bodyVal.noteTitle || '',
                    pap: papRes.status === 'fulfilled' ? papRes.value : null,
                    text: bodyVal.text || '',
                    error: errorParts.join('；'),
                };
            };

            const [admRes, latestProgDetail, nhiMedRes, ...extraDetails] = await Promise.all([
                admRow && empNo
                    ? fetchNoteBody(targetOrigin, {
                        accountIdse: ctx.accountIdse,
                        seqNo: admRow.seqNo,
                        version: admRow.version,
                        empNo,
                        emrDocCode: admRow.emrDocCode || ADMISSION_EMR_DOC_CODE,
                        completeFlag: admRow.completeFlag || 'V',
                        noteType: 'admission',
                        serviceBasePath,
                    }).then(
                        (value) => ({ status: 'fulfilled', value }),
                        (reason) => ({ status: 'rejected', reason })
                    )
                    : Promise.resolve({ status: 'fulfilled', value: { text: '', dateTime: '', noteTitle: '' } }),
                fetchNoteDetail(progRow),
                nhiMedRow && empNo
                    ? fetchNoteBody(targetOrigin, {
                        accountIdse: ctx.accountIdse,
                        seqNo: nhiMedRow.seqNo,
                        version: nhiMedRow.version,
                        empNo,
                        emrDocCode: nhiMedRow.emrDocCode,
                        completeFlag: nhiMedRow.completeFlag || 'V',
                        noteType: nhiMedRow.noteType,
                        serviceBasePath,
                    }).then(
                        (value) => ({ status: 'fulfilled', value }),
                        (reason) => ({ status: 'rejected', reason })
                    )
                    : Promise.resolve({ status: 'fulfilled', value: { text: '', dateTime: '', noteTitle: '' } }),
                ...additionalRows.map((row) => fetchNoteDetail(row)),
            ]);

            const admVal = admRes.status === 'fulfilled' ? admRes.value : { text: '', dateTime: '' };
            const admText = admVal?.text || '';
            const admError = admRes.status === 'rejected' ? (admRes.reason?.message || String(admRes.reason)) : '';
            const nhiMedVal = nhiMedRes.status === 'fulfilled' ? nhiMedRes.value : { text: '', dateTime: '', noteTitle: '' };
            const nhiMedText = nhiMedVal?.text || '';
            const nhiMedError = nhiMedRes.status === 'rejected' ? (nhiMedRes.reason?.message || String(nhiMedRes.reason)) : '';
            const otherNotes = extraDetails.filter(Boolean);

            const admDateTime = /^(?:19|20)\d{2}/.test(admRow?.insertDateTime || '')
                ? admRow.insertDateTime
                : (admVal?.dateTime || admRow?.insertDateTime || '');
            const nhiMedDateTime = /^(?:19|20)\d{2}/.test(nhiMedRow?.insertDateTime || '')
                ? nhiMedRow.insertDateTime
                : (nhiMedVal?.dateTime || nhiMedRow?.insertDateTime || '');

            const partialErrors = [];
            if (admError) partialErrors.push(`Admission Note（${admError}）`);
            if (latestProgDetail?.error) partialErrors.push(`${latestProgDetail.noteName || 'Progress Note'}（${latestProgDetail.error}）`);
            for (const note of otherNotes) {
                if (note.error) partialErrors.push(`${note.noteName || note.noteType || '病程紀錄'}（${note.error}）`);
            }
            if (nhiMedError) partialErrors.push(`${nhiMedRow?.noteName || '健保藥歷'}（${nhiMedError}）`);

            const hasAnyBody = Boolean(
                admText
                || nhiMedText
                || hasNoteBodyContent(latestProgDetail)
                || otherNotes.some(hasNoteBodyContent)
            );

            return {
                available: !!(admRow || progRow || nhiMedRow || otherNotes.length),
                patClass: ctx.patClass || 'I',
                isEmergency,
                url: pnUrl,
                admission: admRow ? {
                    date: normalizeDateStr(String(admDateTime || '').slice(0, 10)),
                    text: admText,
                    error: admError,
                } : null,
                latestProgress: latestProgDetail,
                otherNotes,
                nhiMedNote: nhiMedRow ? {
                    date: normalizeDateStr(String(nhiMedDateTime || '').slice(0, 10)),
                    dateTime: nhiMedDateTime,
                    noteType: nhiMedRow.noteType,
                    noteName: nhiMedRow.noteName || nhiMedVal?.noteTitle || '健保藥歷',
                    text: nhiMedText,
                    error: nhiMedError,
                } : null,
                partialErrors,
                error: !hasAnyBody && partialErrors.length ? partialErrors.join('；') : '',
            };
        } catch (err) {
            return {
                available: false,
                patClass: ctx.patClass || 'I',
                isEmergency,
                url: pnUrl,
                admission: null,
                latestProgress: null,
                otherNotes: [],
                nhiMedNote: null,
                partialErrors: [],
                error: err?.message || String(err),
            };
        }
    }

    const api = {
        VERSION,
        FETCH_TIMEOUT_MS,
        PDF_TIMEOUT_MS,
        NOTE_TABLE_PATH,
        PAP_PATH,
        ADMISSION_EMR_DOC_CODE,
        KNOWN_VS_KEYS,
        PDF_NOISE_PATTERNS,
        REC_CODES,
        NHI_MED_NOTE_TITLE_RE,
        PHOTO_NOTE_TITLE_RE,
        nowMs,
        cleanText,
        escapeHtml,
        formatValidYmd,
        normalizeDateStr,
        normalizeRocDateStr,
        normalizeRocOrAdDate,
        extractDateFromText,
        compactDateStr,
        todayDateStr,
        dateDiffDays,
        normalizeChartNo,
        normalizeName,
        formatDoctorTitle,
        formatAgeSex,
        qGet,
        safeSameOriginUrl,
        withQueryParams,
        buildPlaceHolderUrl,
        buildEmrTreeUrl,
        parseHtmlDoc,
        noteHtmlToText,
        extractElementLines,
        extractTableRowsText,
        findSectionTable,
        unwrapAspNetJson,
        parseBannerInfo,
        decodeBase64ToBytes,
        parseViewStateFields,
        parseTitleIdentity,
        verifyIdentityMatch,
        extractTreeHrefUrl,
        getTreeAncestorsText,
        parseEmrTreeHtml,
        parseFirstClinicsHtml,
        parseBriefIdentity,
        parseAllergiesFromBrief,
        parseBriefDrugTable,
        parseBriefSurgeryRows,
        parseBriefAdmissionRows,
        parseBriefMedicalRecordHtml,
        parseFutureScheduleHtml,
        extractDischargeDiagnosesFromText,
        parseDischargeSummaryHtml,
        parseOpdPrescriptions,
        parseOpdNoteHtml,
        parseSimpleNoteBodyText,
        isLoginRedirect,
        fetchWithTimeout,
        ensurePdfWorker,
        extractPdfTextFromBytes,
        fetchPdfText,
        cleanPdfLines,
        extractLabeledSections,
        parseSurgeryPdfText,
        parseConsultPdfText,
        formatConsultImportText,
        deriveEmergencyOrigin,
        buildProgressNoteUrl,
        decodeRec,
        parseProgressNoteRows,
        isNhiMedNoteRow,
        pickLatestNoteRow,
        pickLatestNhiMedRow,
        parsePapResponse,
        formatProgressNoteSummaryText,
        formatNhiMedNoteText,
        parseNhiMedNoteText,
        requestNoteTableContent,
        requestNoteContent,
        requestProgressPap,
        fetchProgressNoteInfo,
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else if (!root.NTUHEmr) root.NTUHEmr = api;
}(typeof window !== 'undefined' ? window : globalThis));
