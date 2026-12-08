/* eslint-env node */
// Synthetic fixtures only: no real patient data or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'");
}

function parseAttributes(attrStr) {
    const attrs = {};
    const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const m of String(attrStr || '').matchAll(re)) {
        attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    }
    return attrs;
}

function toFakeNodeList(items) {
    const list = {
        length: items.length,
        item: (idx) => items[idx] || null,
        forEach: (fn, thisArg) => items.forEach((v, i) => fn.call(thisArg, v, i, list)),
        [Symbol.iterator]: () => items[Symbol.iterator](),
    };
    items.forEach((item, idx) => {
        list[idx] = item;
    });
    return list;
}

function createMiniNode(tag, attrs = {}, parent = null) {
    const node = {
        tagName: tag.toUpperCase(),
        attrs,
        id: attrs.id || '',
        parentNode: parent,
        children: [],
        _rawText: '',
        _innerHtml: '',
        getAttribute(name) {
            const key = String(name || '').toLowerCase();
            return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
        },
        get textContent() {
            if (this.tagName === '#TEXT') return this._rawText;
            return this.children.map((c) => c.textContent).join('');
        },
        get innerHTML() {
            return this._innerHtml;
        },
        get previousElementSibling() {
            if (!this.parentNode) return null;
            const siblings = this.parentNode.children.filter((c) => c.tagName !== '#TEXT');
            const idx = siblings.indexOf(this);
            return idx > 0 ? siblings[idx - 1] : null;
        },
        closest(selector) {
            const wantDivId = selector === 'div[id]';
            let cur = this.parentNode;
            while (cur) {
                if (wantDivId && cur.tagName === 'DIV' && cur.id) return cur;
                cur = cur.parentNode;
            }
            return null;
        },
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] || null;
        },
        querySelectorAll(sel) {
            const tags = sel.split(',').map((s) => s.trim().toUpperCase());
            const out = [];
            const walk = (n) => {
                for (const c of n.children) {
                    if (c.tagName !== '#TEXT' && tags.includes(c.tagName)) out.push(c);
                    if (c.children.length) walk(c);
                }
            };
            walk(this);
            return toFakeNodeList(out);
        },
        get rows() {
            return this.querySelectorAll('tr');
        },
        get cells() {
            return toFakeNodeList(this.children.filter((c) => c.tagName === 'TD' || c.tagName === 'TH'));
        },
    };
    return node;
}

class MiniDOMParser {
    parseFromString(html) {
        const str = String(html || '');
        const root = createMiniNode('DOCUMENT', {});
        const stack = [root];
        const voidTags = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);
        const tokenRe = /(<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?>)|([^<]+)/g;
        const openStartPos = [];

        for (const m of str.matchAll(tokenRe)) {
            const tagToken = m[1];
            const textToken = m[2];
            const current = stack[stack.length - 1];
            if (textToken !== undefined) {
                const textNode = createMiniNode('#TEXT', {}, current);
                textNode._rawText = decodeHtmlEntities(textToken);
                current.children.push(textNode);
                continue;
            }
            if (tagToken.startsWith('</')) {
                const closeName = tagToken.slice(2, -1).trim().toUpperCase();
                for (let i = stack.length - 1; i >= 1; i -= 1) {
                    if (stack[i].tagName === closeName) {
                        const closing = stack[i];
                        const startOffset = openStartPos[i];
                        if (typeof startOffset === 'number') {
                            closing._innerHtml = str.slice(startOffset, m.index);
                        }
                        stack.length = i;
                        openStartPos.length = i;
                        break;
                    }
                }
            } else {
                const selfClosing = tagToken.endsWith('/>');
                const inner = tagToken.slice(1, selfClosing ? -2 : -1).trim();
                const spIdx = inner.search(/\s/);
                const name = (spIdx < 0 ? inner : inner.slice(0, spIdx)).toLowerCase();
                const attrs = spIdx < 0 ? {} : parseAttributes(inner.slice(spIdx + 1));
                const el = createMiniNode(name, attrs, current);
                current.children.push(el);
                if (!selfClosing && !voidTags.has(name)) {
                    stack.push(el);
                    openStartPos[stack.length - 1] = m.index + tagToken.length;
                }
            }
        }

        const findById = (id) => {
            let found = null;
            const walk = (n) => {
                for (const c of n.children) {
                    if (found) return;
                    if (c.tagName !== '#TEXT' && c.id === id) { found = c; return; }
                    if (c.children.length) walk(c);
                }
            };
            walk(root);
            return found;
        };
        const titleEl = root.querySelector('title');
        const bodyEl = root.querySelector('body') || root;
        return {
            title: titleEl ? titleEl.textContent : '',
            body: bodyEl,
            getElementById: findById,
            querySelector: (s) => root.querySelector(s),
            querySelectorAll: (s) => root.querySelectorAll(s),
        };
    }
}

const asmxSource = fs.readFileSync(path.join(__dirname, '../scripts/lib/ntuh-asmx.js'), 'utf8');
const emrSource = fs.readFileSync(path.join(__dirname, '../scripts/lib/ntuh-emr.js'), 'utf8');
const ophSource = fs.readFileSync(path.join(__dirname, '../scripts/lib/oph-clinical.js'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../scripts/consult-oph.user.js'), 'utf8');

// A. 直接在 Node 環境透過 require() 驗證共用模組本身（含 NTUHAsmx / NTUHEmr / NTUHOph）
globalThis.DOMParser = MiniDOMParser;
const NTUHAsmx = require('../scripts/lib/ntuh-asmx.js');
const NTUHEmr = require('../scripts/lib/ntuh-emr.js');
const NTUHOph = require('../scripts/lib/oph-clinical.js');

{
    const origDateNow = Date.now;
    Date.now = () => new Date(); // 模擬 HIS date.js 覆寫 Date.now 回傳 Date 物件
    try {
        assert.equal(typeof NTUHAsmx.nowMs(), 'number');
        assert(NTUHAsmx.nowMs() > 0);
    } finally {
        Date.now = origDateNow;
    }
    assert.deepEqual(NTUHAsmx.unwrap({ d: '{"ok":true}' }), { ok: true });
    assert.equal(NTUHAsmx.isLoginRedirect('https://ihisaw.ntuh.gov.tw/Login.aspx'), true);
    assert.equal(NTUHAsmx.isLoginRedirect('https://ihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx'), false);
    assert.equal(NTUHEmr.decodeRec('A0000 0000A0000 0001A0010 0110'), ',+&');
}

const elements = new Map();
const headChildren = [];
const bodyChildren = [];
const createMockElement = (tag = 'DIV', targetMap = elements) => {
    const classSet = new Set();
    const el = {
        tagName: tag.toUpperCase(),
        id: '',
        style: {},
        children: [],
        listeners: {},
        options: [],
        value: '',
        textContent: '',
        disabled: false,
        classList: {
            toggle(name, force) {
                if (force === undefined) {
                    if (classSet.has(name)) classSet.delete(name);
                    else classSet.add(name);
                } else if (force) {
                    classSet.add(name);
                } else {
                    classSet.delete(name);
                }
            },
            contains: (name) => classSet.has(name),
        },
        appendChild(c) {
            this.children.push(c);
            if (c && c.id) targetMap.set(c.id, c);
            return c;
        },
        addEventListener(type, fn) { this.listeners[type] = fn; },
        querySelector(sel) {
            const m = String(sel || '').match(/#([A-Za-z0-9_-]+)/);
            if (m && targetMap.has(m[1])) return targetMap.get(m[1]);
            const child = createMockElement('DIV', targetMap);
            if (m) {
                child.id = m[1];
                targetMap.set(m[1], child);
            }
            return child;
        },
        querySelectorAll(sel) {
            const out = [];
            const idMatch = String(sel || '').match(/#([A-Za-z0-9_-]+)/);
            if (idMatch && targetMap.has(idMatch[1])) {
                out.push(targetMap.get(idMatch[1]));
            }
            return out;
        },
    };
    let htmlBuf = '';
    Object.defineProperty(el, 'innerHTML', {
        get() { return htmlBuf; },
        set(html) {
            htmlBuf = String(html || '');
            for (const match of htmlBuf.matchAll(/id="([^"]+)"/g)) {
                if (!targetMap.has(match[1])) {
                    const child = createMockElement('DIV', targetMap);
                    child.id = match[1];
                    targetMap.set(match[1], child);
                }
            }
        },
    });
    return el;
};

const documentMock = {
    readyState: 'complete',
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => {
        if (sel.includes('hiddenPersonId')) return elements.get('hiddenPersonId') || null;
        return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(tag),
    head: { appendChild: (el) => headChildren.push(el) },
    body: { appendChild: (el) => { bodyChildren.push(el); if (el && el.id) elements.set(el.id, el); } },
};

const sandbox = {
    document: documentMock,
    location: {
        origin: 'https://ihisaw.ntuh.gov.tw',
        href: 'https://ihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx?SESSION=SYN_SESSION&PatClass=E',
        pathname: '/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx',
        search: '?SESSION=SYN_SESSION&PatClass=E',
    },
    localStorage: { getItem: () => null, setItem() {} },
    DOMParser: MiniDOMParser,
    URL,
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    Event: class { constructor(type, opts) { this.type = type; this.opts = opts; } },
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    AbortController: globalThis.AbortController,
    fetch: async () => { throw new Error('Network disabled in test'); },
    console,
    setTimeout,
    clearTimeout,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
const context = vm.createContext(sandbox);

// B. 模擬 Tampermonkey @require 依序載入共用模組，再載入 consult-oph.user.js
vm.runInContext(asmxSource, context, { filename: 'ntuh-asmx.js' });
vm.runInContext(emrSource, context, { filename: 'ntuh-emr.js' });
vm.runInContext(ophSource, context, { filename: 'oph-clinical.js' });

const entryIndex = source.indexOf("    if (document.readyState === 'loading') {");
assert(entryIndex > 0, 'Entry point marker must exist');
vm.runInContext(
    source.slice(0, entryIndex) + `
    globalThis.consultApi = {
        extractPageContext,
        getEditableFields,
        appendToField,
        importConsultToFields,
        shouldBootOnPage,
        init,
        mountUI,
    };
})();`,
    context,
    { filename: 'consult-oph.user.js' }
);

const api = {
    ...context.NTUHEmr,
    ...context.NTUHOph,
    ...context.consultApi,
    parseEmrTreeHtml: context.NTUHOph.parseOphEmrTreeHtml,
    parseFirstClinicsHtml: context.NTUHOph.parseOphFirstClinicsHtml,
    parseBriefMedicalRecordHtml: context.NTUHOph.parseOphBriefMedicalRecordHtml,
};

// 1. parseBannerInfo (總院純數字與新竹分院英數字、未補零日期正規化)
const b1 = api.parseBannerInfo('急 測試甲(F,1970/1/1,56y4m)   病:01234567');
assert.equal(b1.patClass, '急');
assert.equal(b1.name, '測試甲');
assert.equal(b1.sex, 'F');
assert.equal(b1.dob, '1970/01/01');
assert.equal(b1.chartNo, '01234567');

const b2 = api.parseBannerInfo('住 測試乙(M,1980/12/3,45y11m) 病:HB00001');
assert.equal(b2.dob, '1980/12/03');
assert.equal(b2.chartNo, 'HB00001');

// 2. parseViewStateFields (模擬 ASP.NET 2.0 二進位長度前綴分隔 ViewState)
const vsBytes = Buffer.from(
    '\xff\x01\x0f\x05\x0bPatPersonID\x05\x0aZ199999999'
    + '\x05\x07ChartNo\x05\x070012345'
    + '\x05\x0bPatHospCode\x05\x02T0'
    + '\x05\x09AccountNo\x05\x00' // 空值後緊接另一個鍵名不得誤抓
    + '\x05\x06byDrOp\x05\x05query',
    'latin1'
).toString('base64');
const vs = api.parseViewStateFields(vsBytes);
assert.equal(vs.PatPersonID, 'Z199999999');
assert.equal(vs.ChartNo, '0012345');
assert.equal(vs.PatHospCode, 'T0');
assert.equal(vs.AccountNo, undefined, 'Empty ViewState value must not swallow the next key name');
assert.equal(vs.byDrOp, 'query');

// 3. parseEmrTreeHtml (4年內各醫師門診、保留未來預約清單、4年以上門診、手術A00015、住院去除NewPDF、4年以上住院、照會A00040與隔離他科照會)
const treeHtml = `<!doctype html><html><head><title>EMR 測試甲(F,1970/01/01,56y)</title></head><body>
<div id="TreeViewItem">
  <table><tr><td><a>門診</a></td></tr></table>
  <div id="TreeViewItemn1Nodes">
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\門診\\\\各科門診記錄整合\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=DeptClinicPDF&amp;AccountList=A1,A2')">眼科</a></td></tr></table>
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=Clinics&amp;AccountIDSE=A1&amp;Hosp=T0')">2026/08/03 眼科部 王醫師 Cataract</a></td></tr></table>
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=Clinics&amp;AccountIDSE=A2&amp;Hosp=T0')">2026/05/01 眼科部 王醫師 Older visit</a></td></tr></table>
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=Clinics&amp;AccountIDSE=A3&amp;Hosp=T0')">2026/06/10 眼科部 李醫師 High myopia</a></td></tr></table>
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=Clinics&amp;AccountIDSE=FUT1&amp;Hosp=T0')">2026/12/30 眼科部 王醫師 Scheduled</a></td></tr></table>
    <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\')">2026/12/10 眼科部 林醫師 Follow up</a></td></tr></table>
    <table><tr><td><a>四年以上門診資料</a></td></tr></table>
    <div id="TreeViewItemn2Nodes">
      <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=ClinicsSummaryEMR&amp;NewPDF=Y&amp;AccountIDSE=OLD1&amp;PersonID=Z199999999&amp;Hosp=T0')">2020/03/15 Myopia</a></td></tr></table>
    </div>
  </div>
  <table><tr><td><a>手術</a></td></tr></table>
  <div id="TreeViewItemn3Nodes">
    <table><tr><td><a>2026/08/03 Phacoemulsification and IOL implantation (od)</a></td></tr></table>
    <div id="TreeViewItemn4Nodes">
      <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=OP1&amp;EMRRecord=A00015&amp;NewPDF=Y')">手術紀錄</a></td></tr></table>
    </div>
    <table><tr><td><a>2024/05/01 Laparoscopic appendectomy</a></td></tr></table>
    <div id="TreeViewItemn5Nodes">
      <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=OP2&amp;EMRRecord=A00015&amp;NewPDF=Y')">手術紀錄</a></td></tr></table>
    </div>
  </div>
  <table><tr><td><a>住院</a></td></tr></table>
  <div id="TreeViewItemn6Nodes">
    <table><tr><td><a>2025/02/19 眼科部 王醫師</a></td></tr></table>
    <div id="TreeViewItemn7Nodes">
      <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=DischargeSummary&amp;AccountIDSE=IPD1&amp;PersonID=Z199999999&amp;PatClass=I&amp;NewPDF=Y')">出院病摘</a></td></tr></table>
      <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=C_ENT&amp;EMRRecord=A00040&amp;NewPDF=Y')">2025/02/20耳鼻喉部</a></td></tr></table>
    </div>
    <table><tr><td><a>四年以上住院資料</a></td></tr></table>
    <div id="TreeViewItemn8Nodes">
      <table><tr><td><a>2018/01/15</a></td></tr></table>
      <div id="TreeViewItemn9Nodes">
        <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=OLDIP1&amp;EMRRecord=A00008&amp;NewPDF=Y')">2018/01/15 王醫師 張醫師 12A01</a></td></tr></table>
      </div>
    </div>
  </div>
  <table><tr><td><a>急診</a></td></tr></table>
  <div id="TreeViewItemn10Nodes">
    <table><tr><td><a>2026/01/15</a></td></tr></table>
    <div id="TreeViewItemn11Nodes">
      <table><tr><td><a>照會紀錄</a></td></tr></table>
      <div id="TreeViewItemn12Nodes">
        <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=C_OPH&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/01/15眼科部</a></td></tr></table>
      </div>
    </div>
  </div>
</div></body></html>`;

const tree = api.parseEmrTreeHtml(treeHtml, 'https://ihisaw.ntuh.gov.tw', 'SYN_SES', 'Z199999999', 'T0', '2026/11/23');
assert.equal(tree.titleMeta.name, '測試甲');
assert.equal(tree.titleMeta.dob, '1970/01/01');
assert.equal(tree.titleMeta.age, '56y');
assert.equal(api.formatAgeSex('82y5m', 'F'), '82F');
assert.equal(api.formatAgeSex('34y', 'M'), '34M');
assert.equal(api.formatAgeSex('8m', 'F'), '8mF');
assert.equal(tree.opdVisits.length, 3, 'Completed OPD visits within 4y');
assert.equal(tree.upcomingOpdVisits.length, 2, 'Upcoming appointments must be retained in ascending order');
assert.equal(tree.upcomingOpdVisits[0].date, '2026/12/10');
assert.equal(tree.upcomingOpdVisits[1].date, '2026/12/30');
const opdByDoc = api.summarizeOpdByDoctor(tree.opdVisits, tree.upcomingOpdVisits);
assert.equal(opdByDoc.recentByDoctor.length, 2, 'Keep latest visit per distinct ophthalmologist');
assert.equal(opdByDoc.recentByDoctor[0].doctor, '王醫師');
assert.equal(opdByDoc.recentByDoctor[0].date, '2026/08/03');
assert.equal(opdByDoc.recentByDoctor[1].doctor, '李醫師');
assert.equal(opdByDoc.nextAppointments.length, 2);
assert.equal(tree.olderOpdVisits.length, 1);
assert(tree.olderOpdVisits[0].htmlUrl.includes('Func=HistoryClinics'));
assert.equal(tree.surgeries.length, 2);
assert.equal(tree.admissions.length, 1);
assert(!tree.admissions[0].dischargeHtmlUrl.includes('NewPDF=Y'), 'DischargeSummary HTML URL must strip NewPDF=Y');
assert.equal(tree.consults.length, 1, 'ENT consult during OPH stay must not be misclassified as OPH consult');
assert.equal(tree.consults[0].emrIdse, 'C_OPH');
assert(tree.consults[0].contextLabel.includes('急診'));

const genericTree = NTUHEmr.parseEmrTreeHtml(treeHtml, 'https://ihisaw.ntuh.gov.tw', 'SYN_SES', 'Z199999999', 'T0', '2026/11/23');
assert.equal(genericTree.consults.length, 2, 'NTUHEmr without deptRe must keep both ENT and OPH consults');
const directOphTree = NTUHOph.parseOphEmrTreeHtml(treeHtml, 'https://ihisaw.ntuh.gov.tw', 'SYN_SES', 'Z199999999', 'T0', '2026/11/23');
assert.equal(directOphTree.consults.length, 1, 'NTUHOph.parseOphEmrTreeHtml must keep only OPH consult');

// 3b. parseFutureScheduleHtml & parseOphFutureScheduleHtml (TableFutureSchedule，含 colspan=6 與多科篩選)
const futureScheduleHtml = `<html><body><div class="reportQuery">
  <TABLE class="queryTableDisplay" id="TableFutureSchedule" cellSpacing="1" cellPadding="1" width="100%" border="1">
    <TR><TD colspan =6 bgcolor = "PaleGreen">未來門診預約</TD></TR>
    <TR><TD>日期</TD><TD>時段</TD><TD>科別</TD><TD>次專科</TD><TD>診別</TD><TD>診號</TD><TD>醫師</TD></TR>
    <TR><TD>2026/12/30</TD><TD>上午</TD><TD>眼科部</TD><TD>白內障科</TD><TD>05</TD><TD>12</TD><TD>王醫師</TD></TR>
    <TR><TD>2026/12/07</TD><TD>下午</TD><TD>眼科部</TD><TD>角膜科</TD><TD>02</TD><TD>75</TD><TD>李醫師</TD></TR>
    <TR><TD>2026/12/07</TD><TD>下午</TD><TD>眼科部</TD><TD>角膜科</TD><TD>02</TD><TD>75</TD><TD>李醫師</TD></TR>
    <TR><TD>2026/12/15</TD><TD>上午</TD><TD>內科部</TD><TD>心臟內科</TD><TD>01</TD><TD>03</TD><TD>陳醫師</TD></TR>
  </TABLE>
</div></body></html>`;
const allFuture = NTUHEmr.parseFutureScheduleHtml(futureScheduleHtml);
assert.equal(allFuture.length, 3);
const ophFuture = api.parseOphFutureScheduleHtml(futureScheduleHtml);
assert.equal(ophFuture.length, 2, 'Only OPH future appointments kept and deduplicated');
assert.equal(ophFuture[0].date, '2026/12/07');
assert.equal(ophFuture[0].doctor, '李醫師');
assert(ophFuture[0].dx.includes('下午') && ophFuture[0].dx.includes('角膜科') && ophFuture[0].dx.includes('02診') && ophFuture[0].dx.includes('75號'));
assert.equal(ophFuture[1].date, '2026/12/30');

// 4. classifySurgeries & enrichAdmissions
const classified = api.classifySurgeries(
    tree.surgeries,
    [{ date: '2018/01/16', procedure: 'Rc+Rs (王醫師)', doctor: '王醫師' }],
    tree.opdVisits,
    tree.admissions
);
assert.equal(classified.ophSurgeries.length, 2);
assert.equal(classified.otherSurgeries.length, 1);
assert.equal(classified.otherSurgeries[0].procedure, 'Laparoscopic appendectomy');

const admResult = api.enrichAdmissions(
    tree.admissions,
    [{ dept: '眼科部', admitDate: '2025/02/19', dischargeDate: '2025/02/22', dx: 'Retinal detachment' }],
    tree.olderAdmissions,
    tree.opdVisits,
    classified.ophSurgeries
);
assert.equal(admResult.admissions[0].dx, 'Retinal detachment');
assert.equal(admResult.olderAdmissions[0].suspectedOph, true);
assert(admResult.olderAdmissions[0].suspectReason.includes('12A01'));
assert(admResult.olderAdmissions[0].suspectReason.includes('眼科手術同日'));

// 5. parseOphReportJson (剝 d 外殼、病歷號核對、單眼合併、DS 球面格式、移除 refraction)
const ophPayload = {
    d: JSON.stringify({
        meta: { chartNo: '01234567', patientName: '測試甲', birthDate: '1970/01/01' },
        sections: {
            vision: [
                {
                    date: '2026/11/13 09:30:00',
                    mode: 'CVA',
                    od: { acuity: '0.9', sphere: '-0.25', cylinder: '', axis: '' },
                    os: { acuity: '0.8', sphere: '-0.50', cylinder: '-0.50', axis: '15' },
                    note: '',
                },
            ],
            iop: [
                { date: '2026/11/13 09:20:00', method: 'NCT', od: '20.8', os: '18.1', note: '' },
            ],
            refraction: [
                {
                    date: '2026/11/13 09:15:00',
                    mode: 'Auto',
                    od: { sphere: '-0.50', cylinder: '-0.75', axis: '65', kAvg: '45.75' },
                    os: { sphere: 'ERR', cylinder: 'ERR', axis: 'ERR', kAvg: '45.50' },
                },
            ],
        },
    }),
};
const ophParsed = api.parseOphReportJson(ophPayload, '1234567');
assert.equal(ophParsed.refraction, undefined, 'Auto-Ref/K should be removed');
assert.equal(
    api.formatVaSummaryLine(ophParsed.va),
    'Last VA: 【20261113】CVA: (od) 0.9 x -0.25 DS (os) 0.8 x -0.50 / -0.50 x 15°'
);
assert.equal(
    api.formatIopSummaryLine(ophParsed.iop),
    'Last IOP: 【20261113】NCT: (od) 20.8 (os) 18.1'
);

const ophSingleEyePayload = {
    d: JSON.stringify({
        meta: { chartNo: '01234567', patientName: '測試甲', birthDate: '1970/01/01' },
        sections: {
            vision: [
                { date: '2026/11/02 09:30:00', mode: 'CVA', od: { acuity: 'NA' }, os: { acuity: '1.0', sphere: '0.00' } },
                { date: '2026/10/01 10:00:00', mode: 'BCVA', od: { acuity: '0.6 (+1)', sphere: '-0.50', cylinder: '-0.75', axis: '65' }, os: { acuity: '0.8' } },
            ],
            iop: [
                { date: '2026/11/02 09:20:00', method: 'NCT', od: '13.5', os: 'ERR' },
                { date: '2026/10/01 09:50:00', method: 'NCT', od: '14.0', os: '15.3' },
            ],
        },
    }),
};
const ophSingleParsed = api.parseOphReportJson(ophSingleEyePayload, '1234567');
assert.equal(ophSingleParsed.va.os.acuity, '1.0');
assert.equal(ophSingleParsed.va.os.refraction, 'plano');
assert.equal(ophSingleParsed.va.od.acuity, '0.6 (+1)', 'OD NA in newer row should fall back to earlier valid OD VA');
assert.equal(ophSingleParsed.iop.os.value, '15.3', 'OS ERR in newer row should fall back to earlier valid OS IOP');
assert.throws(() => api.parseOphReportJson(ophPayload, '9999999'), /病歷號不符/);

// 6. parseOpdNoteHtml (copy-forward 多日期排序、兩種世代 IOP 格式、無空白冒號、(註:)、Tp、8欄處方含重複原因巢狀列與內嵌未來預約)
const opdHtml = `<html><body>
<table id="TablePatientBasic">
  <tr><td>基本資料</td></tr>
  <tr><td>測試甲 (F, 56y4m, 1970/01/01)</td></tr>
  <tr><td>A1 總院區 眼科部 主治醫師：王醫師 看診日期：2026/08/03</td></tr>
</table>
<table id="TableSubjectContent"><tr><td>blurred vision</td></tr></table>
<table id="TableObjectContent"><tr><td>
【20240304】IOP (NCT):(od) 17.4 mmHg (os) 18.6 mmHg<br>
【20260922】CVA:(od) 0.6 ((+2)) x -0.75 / -0.50 x 130(註: lens)(os) NA<br>
【20261001】BCVA: (od) 0.8 x -0.50 / -0.50 x 90 (os) 0.9 x plano<br>
Tp: 12/20
</td></tr></table>
<table id="TablePlanningContent">
  <tr><td>Plan</td></tr>
  <tr><td><p>Follow-up 4 weeks</p></td></tr>
  <tr><td><table><tr><td width="10%"></td><td>
    <table>
      <tr><td colspan="8">處方</td></tr>
      <tr><td>商品名</td><td>劑量</td><td>頻率</td><td>途徑</td><td>天數</td><td>總量</td><td>連</td><td>開立</td></tr>
      <tr><td>FUSONE Eye Drops 1 mg/1 mL</td><td>1 gtt</td><td>BID</td><td>OD</td><td>7</td><td>7 btl</td><td></td><td>08-03</td></tr>
      <tr><td></td><td><table><tr><td>重複原因:</td><td>自費買藥</td></tr></table></td></tr>
      <tr><td>FUSONE Eye Drops 1 mg/1 mL</td><td>1 gtt</td><td>BID</td><td>OD</td><td>28</td><td>28 btl</td><td></td><td>08-03</td></tr>
      <tr><td>眼 Cravit Oph Soln 0.5%</td><td>1 gtt</td><td>QID</td><td>OD</td><td>7</td><td>1 btl</td><td></td><td>08-03</td></tr>
      <tr><td>Acetaminophen 500mg/tab</td><td>1 tab</td><td>QID</td><td>PO</td><td>7</td><td>28 tab</td><td></td><td>08-03</td></tr>
    </table>
  </td></tr></table></td></tr>
  <tr><td><table><tr><td width="10%"></td><td>
    <table id="TableFutureSchedule">
      <tr><td colspan =6>未來門診預約</td></tr>
      <tr><td>日期</td><td>時段</td><td>科別</td><td>次專科</td><td>診別</td><td>診號</td><td>醫師</td></tr>
      <tr><td>2026/12/30</td><td>上午</td><td>眼科部</td><td>白內障科</td><td>05</td><td>12</td><td>王醫師</td></tr>
    </table>
  </td></tr></table></td></tr>
</table>
</body></html>`;
const parsedOpd = api.parseOpdNoteHtml(opdHtml);
assert.equal(parsedOpd.meta.accountIdse, 'A1');
assert.equal(parsedOpd.vaEntries[0].date, '2026/10/01');
assert.equal(parsedOpd.vaEntries[0].od.acuity, '0.8');
assert.equal(parsedOpd.vaEntries[1].od.acuity, '0.6 ((+2))');
assert.equal(parsedOpd.vaEntries[1].od.note, 'lens');
assert.equal(parsedOpd.vaEntries[1].os, null);
assert.equal(parsedOpd.iopEntries[0].date, '2026/08/03');
assert.equal(parsedOpd.iopEntries[0].method, 'Tp');
assert.equal(parsedOpd.iopEntries[0].od.value, '12');
assert.equal(parsedOpd.iopEntries[1].method, 'NCT');
assert.equal(parsedOpd.iopEntries[1].od.value, '17.4');
assert.equal(parsedOpd.prescriptions.length, 4, 'Must skip 2-cell nested 重複原因 row and keep 4 Rx rows');
assert.equal(parsedOpd.prescriptions.find((r) => r.name.includes('Cravit')).route, 'OD');
assert.equal(parsedOpd.futureSchedule.length, 1);
assert.equal(parsedOpd.futureSchedule[0].date, '2026/12/30');

// 7. parseBriefMedicalRecordHtml (過敏史去重＋合併反應、門診/急診眼科用藥篩選與側別補齊)
const briefHtml = `<html><body>
<table id="TablePatientBasic"><tr><td>病歷號：01234567 姓名：測試甲 生日：1970/01/01</td></tr></table>
<table id="TablePatMedNote"><tr><td>醫療特殊注意事項</td></tr><tr><td>注意過敏</td></tr></table>
<table id="GenerateHtmlForAllergic">
  <tr><td colspan="4">過敏紀錄</td></tr>
  <tr><td>類別</td><td>內容</td><td>反應</td><td>確認時間</td></tr>
  <tr><td>藥物過敏</td><td>無</td><td></td><td>2026/10/01</td></tr>
  <tr><td>藥物過敏</td><td>Penicillin group</td><td></td><td>2026/10/01</td></tr>
  <tr><td>藥物過敏</td><td>Penicillin group</td><td>Angioedema</td><td>2024/05/01</td></tr>
</table>
<table id="TableOutPatientDrug">
  <tr><td colspan="2">最近六月內開過門診處方</td></tr>
  <tr><td>眼 Cravit Oph Soln 0.5% 5 mL/btl</td><td>(20260922, 1 gtt, QID, 7days)</td></tr>
  <tr><td>Acetaminophen 500mg/tab</td><td>(20260922, 1 tab, QID, 7days)</td></tr>
</table>
<table id="TableEmerPatientDrug">
  <tr><td colspan="2">最近三月內開過急診處方</td></tr>
  <tr><td>Erythromycin Eye Oint 0.5%</td><td>(20261015, apply, BID, 5days)</td></tr>
</table>
</body></html>`;
const brief = api.parseBriefMedicalRecordHtml(briefHtml);
assert.equal(brief.allergies.items.length, 1);
assert.equal(brief.allergies.items[0].confirmedDate, '2026/10/01');
assert.equal(brief.allergies.items[0].reaction, 'Angioedema');
assert.equal(brief.eyeDrops.length, 2, 'Non-ophthalmic oral med must be excluded');
const genericBrief = NTUHEmr.parseBriefMedicalRecordHtml(briefHtml);
assert.equal(genericBrief.meds.length, 3, 'NTUHEmr without drugFilter must retain all 3 medications');
const directOphBrief = NTUHOph.parseOphBriefMedicalRecordHtml(briefHtml);
assert.equal(directOphBrief.eyeDrops.length, 2, 'NTUHOph.parseOphBriefMedicalRecordHtml must filter to ophthalmic meds');
const routedDrops = api.applyEyeDropRoutes(brief.eyeDrops, [parsedOpd]);
assert.equal(routedDrops.find((d) => d.name.includes('Cravit')).route, '', 'Mismatched OPD date must not assign route');
const sameDateBrief = api.parseBriefMedicalRecordHtml(`<html><body>
<table id="TableOutPatientDrug">
  <tr><td>眼 Cravit Oph Soln 0.5% 5 mL/btl</td><td>(20260803, 1 gtt, QID, 7days)</td></tr>
</table>
</body></html>`);
const sameDateRouted = api.applyEyeDropRoutes(sameDateBrief.eyeDrops, [parsedOpd]);
assert.equal(sameDateRouted.find((d) => d.name.includes('Cravit')).route, 'OD', 'Same-date OPD prescription must assign route');

// 8. parseSurgeryPdfText, parseConsultPdfText & formatConsultImportText
const opPdf = api.parseSurgeryPdfText(`
國立臺灣大學醫學院附設醫院
手術紀錄
主治醫師(VS): 王醫師
術前診斷: Cataract, OD
術後診斷: Pseudophakia, OD
Operative Method: Phaco + PCIOL, OD
Operative Findings: Uneventful procedure.
`);
assert.equal(opPdf.surgeon, '王醫師');
assert.equal(opPdf.postOpDx, 'Pseudophakia, OD');
assert.equal(opPdf.method, 'Phaco + PCIOL, OD');

const consultPdf = api.parseConsultPdfText(`
會診單
申請科部: 急診醫學部
會診類別: 急一般
主旨: Blurred vision
回覆內容結果: oph op(phakic IOL ou) trauma(-)
past hx: HTN(-) DM(-) CAD(-) asthma(-) G6PDD(-)
allergy: NKA
. s/p phakic IOL implantation in 2019
Eyelid: (od) n.p. (os) n.p.
Cornea: (od) mild corneal edema (os) clear
回覆內容結果(接續上頁): Fundus: (od) C/D 40% (os) C/D 40%
診斷: Secondary glaucoma, OD
建議: Topical Cravit QID
keep follow up
`);
assert.equal(consultPdf.requestDept, '急診醫學部');
assert(consultPdf.fullReply.includes('\n') && consultPdf.fullReply.includes('Fundus:'));
assert(consultPdf.fullSuggestion.includes('Topical Cravit QID\nkeep follow up'));

const importText = api.formatConsultImportText({
    date: '2026/01/15',
    contextLabel: '急診',
    pdfSummary: consultPdf,
});
assert(importText.startsWith('[Prior OPH Consult - 2026/01/15 (急診)]'));
assert(importText.includes('Cornea: (od) mild corneal edema (os) clear'));
assert(importText.includes('建議:\nTopical Cravit QID\nkeep follow up'));

// 9. s/p 多來源擷取 + 嚴格 YYYY/MM/DD 去重（支援 YYYYMMDD 與月日未補零；無年月日保留重複；不誤判 YYYYMM）
assert.equal(api.normalizeDateStr('20240714'), '2024/07/14');
assert.equal(api.normalizeDateStr('2024-7-14'), '2024/07/14');
assert.equal(api.normalizeDateStr('2024.7.14'), '2024/07/14');
assert.equal(api.normalizeDateStr('2024年7月14日'), '2024/07/14');
assert.equal(api.normalizeDateStr('2024609'), '2024/06/09');
assert.equal(api.normalizeDateStr('2024069'), '2024/06/09');
assert.equal(api.normalizeDateStr('202469'), '2024/06/09');
assert.equal(api.normalizeDateStr('202412'), '', 'Must not misread YYYYMM 202412 as a day');
assert.equal(api.normalizeDateStr('202407'), '', 'Must not misread YYYYMM 202407 as a day');

const opMention1 = api.extractStatusPostOps(
    '. 2019: s/p bilateral iris-clawed phakic IOL\nstatus post Phaco on 2024/7/14\n【20261109】s/p PKP on 2024609',
    'OPD 2026/08/03',
    4,
    'opd:1'
);
const opMention2 = api.extractStatusPostOps(
    's/p bilateral iris-clawed phakic IOL\n20240714 status post Phacoemulsification\n2024/06/09 s/p PKP, OD',
    '照會 2026/01/15',
    3,
    'consult:1'
);
const opMention3 = api.extractStatusPostOps(
    '2024-7-14 s/p Phaco (od)\n2024年7月14日 status post Phaco\n2024069 s/p PKP',
    'OPD 2026/06/10',
    5,
    'opd:2'
);
const mergedOps = api.mergeAndDedupeOps(
    [{ date: '2026/08/03', procedure: 'Phacoemulsification and IOL implantation (od)', pdfUrl: 'https://ihisaw.ntuh.gov.tw/op1', emrIdse: 'OP1' }],
    [...opMention1, ...opMention2, ...opMention3]
);
const dated20240714 = mergedOps.filter((o) => o.exactDate === '2024/07/14');
assert.equal(dated20240714.length, 1, '2024/7/14, 20240714, 2024-7-14, 2024年7月14日 must deduplicate to one item');
assert.equal(dated20240714[0].sourceLabel, '照會 2026/01/15', 'Higher priority consult wins over OPD');
const dated20240609 = mergedOps.filter((o) => o.exactDate === '2024/06/09');
assert.equal(dated20240609.length, 1, '2024609, 2024/06/09, 2024069 must deduplicate to one item');
const undatedOps = mergedOps.filter((o) => !o.exactDate);
assert.equal(undatedOps.length, 2, 'Undated s/p items across different sources must both be preserved');

// 10. Past History 標準範本（支援門診格式與標準格式）
const pastOpdStyle = api.parsePastHistoryFromTexts([
    {
        date: '2026/11/13',
        priority: 3,
        text: 'oph op(phakic IOL ou) trauma(-)\npast hx: HTN(-) DM(-) CAD(-) asthma(-) G6PDD(-)\nallergy: NKA',
    },
], { note: '', items: [] }, mergedOps);
assert.deepEqual([...pastOpdStyle.lines], [
    'Oph Hx: op(phakic IOL ou), trauma(-)',
    'Past Medical History: HTN(-), DM(-), asthma(-), CAD(-), G6PDD(-)',
    'Allergy: NKA',
]);

const pastWithBriefAllergy = api.parsePastHistoryFromTexts([
    {
        date: '2026/11/13',
        priority: 1,
        text: 'Oph Hx: op(+, as above), trauma(-)\nPast Medical History: HTN(+), DM(-), asthma(-), CAD(-), G6PDD(-)\nAllergy: NKA',
    },
], brief.allergies, mergedOps);
assert.equal(pastWithBriefAllergy.pmhLine, 'Past Medical History: HTN(+), DM(-), asthma(-), CAD(-), G6PDD(-)');
assert.equal(pastWithBriefAllergy.allergyLine, 'Allergy: Penicillin group (Angioedema)');
assert.equal(pastWithBriefAllergy.briefAllergyLine, 'Allergy: Penicillin group');

// 10b. parseDischargeSummaryHtml (出院病摘所有「出院診斷」DOM 擷取與純文字備援)
const dischHtml = `<html><body><div class="reportQuery">
  <TABLE id="DischargeNotePatBasic"><TR><TD>測試甲 (F,56y4m,1970/01/01) 01234567 入院日:2025/02/19 出院日:2025/02/22</TD></TR></TABLE>
  <div id="PanelDischarge0">
    <TABLE id="TableDischargeSummary0">
      <TR><TD bgcolor="PaleGreen"><input type="checkbox" checked="checked" />入院診斷(Admission Diagnosis)</TD></TR>
      <TR><TD><div id="PanelDischargeContent0000">. Retinal detachment, OD</div></TD></TR>
      <TR><TD bgcolor="PaleGreen"><input type="checkbox" checked="checked" />出院診斷(Discharge Diagnosis)</TD></TR>
      <TR><TD><div id="PanelDischargeContent0001">
        . Rhegmatogenous retinal detachment, OD, status post PPV<br>
        . Pseudophakia, OD<br><br>
        [Underlying disease]<br>
        . Hypertension
      </div></TD></TR>
      <TR><TD bgcolor="PaleGreen"><input type="checkbox" checked="checked" />轉出加護病房診斷(Diagnosis for ICU)</TD></TR>
      <TR><TD><div id="PanelDischargeContent0002">nil</div></TD></TR>
    </TABLE>
  </div>
</div></body></html>`;
const parsedDisch = NTUHEmr.parseDischargeSummaryHtml(dischHtml);
assert.equal(parsedDisch.admitDate, '2025/02/19');
assert.equal(parsedDisch.dischargeDate, '2025/02/22');
assert.deepEqual(parsedDisch.dischargeDiagnoses, [
    '. Rhegmatogenous retinal detachment, OD, status post PPV',
    '. Pseudophakia, OD',
    '[Underlying disease]',
    '. Hypertension',
]);
const fallbackDischDx = NTUHEmr.extractDischargeDiagnosesFromText('入院診斷(Admission Diagnosis)\nA\n出院診斷(Discharge Diagnosis)\nDx1\nDx2\n轉出加護病房診斷(Diagnosis for ICU)\nnil');
assert.deepEqual(fallbackDischDx, ['Dx1', 'Dx2']);

// 11. Local Findings 解析與多來源彙整
const lfSample = `
eyelid: MGD, cylindrical dandruff+ ou; trichiasis at lower od
conjunctiva: np ou
cornea: clear ou
AC: deep / clear, patent PI at 12 ocl, ou
Iris: iris-claw ACIOL, no iris bombe
gonio: 360 degrees to TM, no PAS
Lens: clear, ou
vitreous: media clear
Fundus: C/D 0.3, macula flat, ou
`;
const lfParsed = api.parseLocalFindings(lfSample);
assert.equal(lfParsed.length, 9);
assert.equal(lfParsed[0].key, 'Eyelid');
assert.equal(lfParsed[3].key, 'Anterior chamber');
assert.equal(lfParsed[5].key, 'Gonioscopy');
assert.equal(lfParsed[8].key, 'Fundus');
assert.equal(api.parseLocalFindings('Pupil: 3mm/3mm').length, 0, 'Pupil-only non-ophthalmic note must not be treated as OPH Local Findings');

const lfCollection = api.collectLocalFindings([
    { date: '2026/10/01', sourceLabel: 'OPD', priority: 2, text: 'Cornea: clear ou\nFundus: C/D 0.4' },
    { date: '2026/11/13', sourceLabel: 'OPD', priority: 2, text: lfSample },
]);
assert.equal(lfCollection.latest.date, '2026/11/13');
assert.equal(lfCollection.snapshots.length, 2);

// 12. Progress Note 解析（tr[notetype]、HTMLTable 轉純文字、PAP.asmx）
const pnPageHtml = `<table>
  <tr notetype="admission" accountno="ACC1" caseseqno="1" version="2" islastverion="true" insertdatetime="2026-11-24 10:00" loginempno="99001" emrdoccode="A00014"></tr>
  <tr notetype="progress" accountno="ACC1" caseseqno="3" version="1" islastverion="true" insertdatetime="2026-11-25 08:30"></tr>
  <tr notetype="progress" accountno="OTHER" caseseqno="9" version="1" islastverion="true" insertdatetime="2026-11-25 09:00"></tr>
</table>`;
const pnRows = api.parseProgressNoteRows(pnPageHtml, 'ACC1');
assert.equal(pnRows.length, 2, 'Other account rows must be filtered out');
assert.equal(api.pickLatestNoteRow(pnRows, 'progress').seqNo, '3');
assert.equal(api.noteHtmlToText('<div>主訴<br/>blurred vision</div>'), '主訴\nblurred vision');
const papParsed = api.parsePapResponse({
    d: JSON.stringify([{ Problem: ['#. High IOP, OD'], Assessment: ['Suspect dislodged IOL'], Plan: ['Consult OPH'] }]),
});
assert.equal(papParsed.problem, '#. High IOP, OD');
assert.equal(papParsed.assessment, 'Suspect dislodged IOL');
assert.equal(papParsed.plan, 'Consult OPH');
const papDecoded = NTUHEmr.parsePapResponse({
    d: JSON.stringify([{ Problem: ['A0000 0001'], Assessment: ['A0000 0000'], Plan: ['A0010 0110'] }]),
});
assert.equal(papDecoded.problem, '+');
assert.equal(papDecoded.assessment, ',');
assert.equal(papDecoded.plan, '&');

// 13. formatSummaryText & recomputeDerivedClinicalData (brief 精簡客製格式與 full 完整格式)
const opdHtmlDoc2 = `<html><body>
<table id="TablePatientBasic"><tr><td>A3 總院區 眼科部 主治醫師：李醫師 看診日期：2026/06/10</td></tr></table>
<table id="TableSubjectContent"><tr><td>myopia</td></tr></table>
<table id="TableObjectContent"><tr><td>IOP normal</td></tr></table>
<table>
  <tr><td>商品名</td><td>劑量</td><td>頻率</td><td>途徑</td><td>天數</td></tr>
  <tr><td>Atropine Oph Soln 0.01%</td><td>1 gtt</td><td>HS</td><td>OU</td><td>28</td></tr>
</table>
</body></html>`;
const parsedOpd2 = api.parseOpdNoteHtml(opdHtmlDoc2);

const model = {
    ctx: { banner: b1, chartNo: '01234567' },
    patientMeta: { name: '測試甲', sex: 'F', age: '56y4m', chartNo: '01234567' },
    firstClinics: { hasHistory: true, firstDate: '2018/01/01', lastDate: '2026/08/03', totalVisits: 8 },
    opdVisits: tree.opdVisits,
    upcomingOpdVisits: tree.upcomingOpdVisits,
    ophSurgeries: classified.ophSurgeries,
    admissions: admResult.admissions.map((a) => ({ ...a })),
    olderAdmissions: admResult.olderAdmissions,
    consults: [{ ...tree.consults[0], pdfSummary: consultPdf }],
    va: ophParsed.va,
    iop: ophParsed.iop,
    eyeDrops: routedDrops,
    allergies: brief.allergies,
    parsedOpdNotes: [parsedOpd, parsedOpd2],
    parsedDischarges: [{ date: '2025/02/19', ...parsedDisch }],
    parsedAdmissions: [],
    progressNote: { available: true, latestProgress: { date: '2026/11/25', pap: papParsed, text: 'Cornea: mild edema od\nLens: clear' }, admission: null },
};
api.recomputeDerivedClinicalData(model);
const briefText = api.formatSummaryText(model, 'brief');
const fullText = api.formatSummaryText(model, 'full');

// 完整摘要驗證：保留 [OPH Hx]、次行 56F、下一行 OPD、IPD 含全部出院診斷、Allergy 含反應
assert(fullText.startsWith('[OPH Hx]\n56F\nOPD: 3 visits within 4y (lifetime 8);'));
assert(fullText.includes('. recent:\n2026/08/03 Dr. 王醫師 (Cataract)\n2026/06/10 Dr. 李醫師 (High myopia)'));
assert(fullText.includes('. next:\n2026/12/10 Dr. 林醫師,\n2026/12/30 Dr. 王醫師'));
assert(fullText.includes('IPD: 2025/02/19-2025/02/22 眼科部\n. Rhegmatogenous retinal detachment, OD, status post PPV\n. Pseudophakia, OD\n[Underlying disease]\n. Hypertension'));
assert(fullText.includes('Last VA: 【20261113】CVA: (od) 0.9 x -0.25 DS (os) 0.8 x -0.50 / -0.50 x 15°'));
assert(fullText.includes('Last IOP: 【20261113】NCT: (od) 20.8 (os) 18.1'));
assert(fullText.includes('Allergy: Penicillin group (Angioedema)'));
assert(fullText.includes('Eye Drops:\n2026/10/15: treated at NTUH ER with Erythromycin ointment BID\n2026/09/22: treated at NTUH OPD with Cravit 1gtt QID'));

// 精簡摘要驗證：6a~6h
assert(briefText.startsWith('56F, with Cataract f/u at Dr. 王醫師 (last visit: 2026/08/03, next visit: 2026/12/30), under FUSONE Eye Drops 1 mg/1 mL (OD BID), Cravit Oph Soln 0.5% (OD QID)'));
assert(!briefText.includes('Acetaminophen'), 'Non-OPH PO med must not appear under OPD drugs');
assert(briefText.includes('\nwith High myopia f/u at Dr. 李醫師 (last visit: 2026/06/10), under Atropine Oph Soln 0.01% (OU HS)'));
assert(briefText.includes('\nf/u at Dr. 林醫師 (next visit: 2026/12/10)'));
assert(briefText.includes('\nAdm (2025/02/19-2025/02/22):\n. Rhegmatogenous retinal detachment, OD, status post PPV\n. Pseudophakia, OD\n[Underlying disease]\n. Hypertension'));
assert(briefText.includes('\n【20261113】CVA: (od) 0.9 x -0.25 DS (os) 0.8 x -0.50 / -0.50 x 15°\n'));
assert(!briefText.includes('Last VA:'), 'Brief summary must omit Last VA: title');
assert(briefText.includes('\n【20261113】NCT: (od) 20.8 (os) 18.1\n'));
assert(!briefText.includes('Last IOP:'), 'Brief summary must omit Last IOP: title');
assert(briefText.includes('Oph Hx: op(phakic IOL ou), trauma(-)\nPast Medical History: HTN(-), DM(-), asthma(-), CAD(-), G6PDD(-)\nAllergy: Penicillin group\n'));
assert(!briefText.includes('Angioedema'), 'Brief summary Allergy must omit reaction');
assert(!briefText.includes('\nOP:'), 'Brief summary omits OP section');
assert(!briefText.includes('\nConsult:'), 'Brief summary omits Consult section');
assert(briefText.includes('Local Findings (2026/11/25 Progress Note):'));
assert(briefText.includes('Cornea: mild edema od'));
assert(briefText.includes('Eye Drops:'));
assert(!briefText.includes('Auto-Ref/K') && !fullText.includes('Auto-Ref/K'));
assert.equal(model.localFindings.snapshots.length, 2);
assert.equal(model.localFindings.snapshots[1].sourceLabel, '眼科照會');

// 14. appendToField & getEditableFields (附加不覆蓋、拒絕 readonly)
const roField = { value: 'existing', readOnly: true, disabled: false, dispatchEvent() {} };
const rwEvents = [];
const rwField = { value: 'Initial rec', readOnly: false, disabled: false, dispatchEvent: (e) => rwEvents.push(e.type) };
elements.set('NTUHWeb1_TextboxSuggestion', rwField);
elements.set('NTUHWeb1_TextboxReplyContent', roField);
assert.equal(api.getEditableFields(documentMock).length, 1);
assert.equal(api.appendToField(roField, 'new text'), false, 'Must never write to readOnly fields');
assert.equal(api.appendToField(rwField, briefText), true);
assert.equal(rwField.value, 'Initial rec\n\n' + briefText);
assert.deepEqual(rwEvents, ['input', 'change']);

// 15. ntuh_token protection (背景分頁不可掛載 UI)
assert.equal(api.shouldBootOnPage({
    pathname: '/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx',
    search: '?SESSION=abc&ntuh_token=worker_123',
}), false);
assert.equal(api.shouldBootOnPage({
    pathname: '/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx',
    search: '?SESSION=abc',
}), true);

api.init();
assert.equal(bodyChildren.some((el) => el.id === 'ntuh-oph-fab'), true, 'FAB should mount on NotifyOtherDoctor.aspx');
assert.equal(elements.get('ntuh-oph-pdfmode-btn').textContent, 'PDF: 按需');
elements.get('ntuh-oph-pdfmode-btn').listeners.click();
assert.equal(elements.get('ntuh-oph-pdfmode-btn').textContent, 'PDF: 自動');
assert.equal(elements.get('ntuh-oph-detail-btn').textContent, '摘要: 精簡');
elements.get('ntuh-oph-detail-btn').listeners.click();
assert.equal(elements.get('ntuh-oph-detail-btn').textContent, '摘要: 完整');

// 16. 面板收起後再打開不清空資料、不重抓，並顯示正確病人標題格式 (OOO 56F 病歷號)
(async () => {
    let fetchCount = 0;
    elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試甲(F,1970/1/1,56y4m)   病:01234567' });
    elements.set('hiddenPersonId', { value: 'Z199999999' });
    sandbox.fetch = async (url) => {
        fetchCount += 1;
        const u = String(url || '');
        if (u.includes('QueryOPHReport')) {
            return { ok: true, url: u, json: async () => ophPayload };
        }
        if (u.includes('SimpleShowiframePage.aspx')) {
            return { ok: true, url: u, text: async () => treeHtml };
        }
        if (u.includes('Func=FirstClinicsRecord')) {
            return { ok: true, url: u, text: async () => '<table><tr><td>院區</td><td>科部</td><td>初診日期</td><td>最後來診</td><td>次數</td></tr><tr><td>總院</td><td>眼科部</td><td>2018/01/01</td><td>2026/08/03</td><td>8</td></tr></table>' };
        }
        if (u.includes('Func=PatientBriefMedicalRecord')) {
            return { ok: true, url: u, text: async () => briefHtml };
        }
        if (u.includes('Func=FutureSchedule')) {
            return { ok: true, url: u, text: async () => futureScheduleHtml };
        }
        if (u.includes('Func=Clinics')) {
            return { ok: true, url: u, text: async () => opdHtml };
        }
        if (u.includes('Func=DischargeSummary')) {
            return { ok: true, url: u, text: async () => dischHtml };
        }
        return { ok: true, url: u, text: async () => '' };
    };

    const fabEl = elements.get('ntuh-oph-fab');
    const panelEl = elements.get('ntuh-oph-panel');
    const bodyEl = elements.get('ntuh-oph-body');
    const closeEl = elements.get('ntuh-oph-close-btn');

    fabEl.listeners.click();
    await new Promise((r) => setTimeout(r, 40));

    const firstFetchCount = fetchCount;
    assert(firstFetchCount > 0, 'Initial open must fetch EMR data');
    const renderedHtml = bodyEl.innerHTML;
    assert(renderedHtml.includes('測試甲 56F 01234567'), 'Patient bar must render OOO 56F ChartNo format');
    assert(renderedHtml.includes('預約 3') && renderedHtml.includes('2026/12/07') && renderedHtml.includes('角膜科'), 'FutureSchedule appointments must populate upcoming count and details');
    assert(renderedHtml.includes('Rhegmatogenous retinal detachment'), 'Discharge diagnoses must appear in IPD card');

    bodyEl.scrollTop = 180;
    closeEl.listeners.click({ preventDefault() {} });
    assert.equal(panelEl.style.display, 'none');
    assert.equal(fabEl.style.display, 'flex');
    assert.equal(bodyEl.innerHTML, renderedHtml, 'Closing panel must not clear body content');

    fabEl.listeners.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchCount, firstFetchCount, 'Reopening panel for same patient must not re-fetch');
    assert.equal(bodyEl.innerHTML, renderedHtml, 'Reopening panel must preserve rendered DOM without reset');
    assert.equal(bodyEl.scrollTop, 180, 'Reopening panel must preserve scrollTop');

    assert(source.includes('ntuh-emr.js?v=1.4.0'), 'consult-oph @require must pin ntuh-emr.js?v=1.4.0');
    assert(source.includes('oph-clinical.js?v=1.4.0'), 'consult-oph @require must pin oph-clinical.js?v=1.4.0');
    assert(source.includes('@connect      ehisaw.ntuh.gov.tw'), 'consult-oph must declare @connect ehisaw.ntuh.gov.tw');
    assert(source.includes('@connect      hchehisaw.ntuh.gov.tw'), 'consult-oph must declare @connect hchehisaw.ntuh.gov.tw');
    assert(!source.includes('GM_openInTab'), 'Must never open background tabs via GM_openInTab');
    assert(!emrSource.includes('GM_openInTab'), 'ntuh-emr.js must never use GM_openInTab');
    assert(!ophSource.includes('GM_openInTab'), 'oph-clinical.js must never use GM_openInTab');

    // 17. 舊版 @require 共用模組（v1.0.0 缺少 formatAgeSex / parseOphFutureScheduleHtml）防呆測試
    const staleElements = new Map();
    staleElements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試丙(F,1990/1/1,36y2m) 病:00000003' });
    staleElements.set('hiddenPersonId', { value: 'Z188888888' });
    const staleDocMock = {
        readyState: 'complete',
        getElementById: (id) => staleElements.get(id) || null,
        querySelector: (sel) => (sel.includes('hiddenPersonId') ? staleElements.get('hiddenPersonId') || null : null),
        querySelectorAll: () => [],
        createElement: (tag) => createMockElement(tag, staleElements),
        head: { appendChild() {} },
        body: { appendChild: (el) => { if (el && el.id) staleElements.set(el.id, el); } },
    };
    const staleSandbox = {
        ...sandbox,
        document: staleDocMock,
        NTUHEmr: {
            VERSION: '1.0.0',
            nowMs: NTUHEmr.nowMs,
            escapeHtml: NTUHEmr.escapeHtml,
            normalizeChartNo: NTUHEmr.normalizeChartNo,
            formatDoctorTitle: NTUHEmr.formatDoctorTitle,
            qGet: NTUHEmr.qGet,
            parseBannerInfo: NTUHEmr.parseBannerInfo,
            parseViewStateFields: NTUHEmr.parseViewStateFields,
            buildEmrTreeUrl: NTUHEmr.buildEmrTreeUrl,
            fetchPdfText: NTUHEmr.fetchPdfText,
            parseSurgeryPdfText: NTUHEmr.parseSurgeryPdfText,
            parseConsultPdfText: NTUHEmr.parseConsultPdfText,
            formatProgressNoteSummaryText: NTUHEmr.formatProgressNoteSummaryText,
        },
        NTUHOph: {
            VERSION: '1.0.0',
            summarizeOpdByDoctor: NTUHOph.summarizeOpdByDoctor,
            formatConsultImportText: NTUHOph.formatConsultImportText,
            formatVaSummaryLine: NTUHOph.formatVaSummaryLine,
            formatIopSummaryLine: NTUHOph.formatIopSummaryLine,
            formatLocalFindingsLines: NTUHOph.formatLocalFindingsLines,
            formatSummaryText: NTUHOph.formatSummaryText,
            recomputeDerivedClinicalData: NTUHOph.recomputeDerivedClinicalData,
            loadPatientOphData: async (ctx) => ({
                ctx,
                firstClinics: { hasHistory: false },
                opdVisits: [],
                upcomingOpdVisits: [],
                mergedOps: [],
                ophSurgeries: [],
                otherSurgeries: [],
                admissions: [],
                olderAdmissions: [],
                consults: [],
                va: { od: null, os: null },
                iop: { od: null, os: null },
                eyeDrops: [],
                localFindings: { latest: null, snapshots: [] },
                errors: [],
                identityWarnings: [],
            }),
        },
    };
    staleSandbox.window = staleSandbox;
    staleSandbox.globalThis = staleSandbox;
    const staleCtx = vm.createContext(staleSandbox);
    vm.runInContext(source, staleCtx, { filename: 'consult-oph.user.js' });
    staleElements.get('ntuh-oph-fab').listeners.click();
    await new Promise((r) => setTimeout(r, 30));
    const staleBodyHtml = staleElements.get('ntuh-oph-body').innerHTML;
    assert(staleBodyHtml.includes('測試丙 36F 00000003'), 'Fallback formatAgeSex must still render patient header without crashing');
    assert(staleBodyHtml.includes('偵測到舊版共用模組') && staleBodyHtml.includes('v1.0.0'), 'Stale shared lib banner must warn user');

    // 18. 多頁 A00040 照會單 PDF 跨頁解析 + 三欄對應帶入
    const multiPageConsultText = [
        '時間:2026/11/27 14:04:59',
        '電子病歷',
        '國立臺灣大學醫學院附設醫院',
        'National Taiwan University Hospital',
        '會診單',
        '病歷號:01234567 姓名:測試甲 生日:1970/01/01 第1頁',
        '年齡:56y 性別:F',
        '申請科部：內科部',
        '申請醫師：林醫師 (99001)',
        '會診科部：眼科部(眼科部)',
        '會診醫師：R陳醫師(99002)/VS王醫師(99003)',
        '申請時間：2026/11/26 21:30 預計照會時間：2026/11/26 21:30',
        '會診類別：急診一般照會',
        '主旨：Blurred vision',
        '內容：Sudden decreased vision',
        '會診者：林醫師住院醫師',
        '回覆內容結果：',
        '醫師訪視時間：2026/11/26 22:08',
        '病情：CC: Blurred vision, OD',
        'Local Findings:',
        'Cornea: mild edema, OD',
        '****下頁接續****',
        '西元2020年08月12日病歷委員會修正通過電子病歷版本MR09-1-1 文件編號 01400-4-600554 版次 03 ②',
        '時間:2026/11/27 14:04:59',
        '電子病歷',
        '國立臺灣大學醫學院附設醫院',
        '會診單',
        '病歷號:01234567 姓名:測試甲 生日:1970/01/01 第2頁',
        '年齡:56y 性別:F',
        '申請科部：內科部',
        '申請醫師：林醫師 (99001)',
        '會診科部：眼科部(眼科部)',
        '會診醫師：R陳醫師(99002)/VS王醫師(99003)',
        '申請時間：2026/11/26 21:30 預計照會時間：2026/11/26 21:30',
        '回覆內容結果 (接續上頁) ：',
        'Corrected V.A.: (od) 0.5 (os) 0.7',
        'IOP: 18/19',
        '診斷：1. Corneal edema, OD',
        '2. Suspect HSV keratitis, OD',
        '建議：1. Topical Acyclovir oint 5x/day, OD',
        '2. Follow up at OPD',
        '回覆者：陳醫師住院醫師',
        '確認者：王醫師主治醫師',
        '確認日期：2026/11/27',
        '西元2020年08月12日病歷委員會修正通過電子病歷版本MR09-1-1 文件編號 01400-4-600554 版次 03 ②',
    ].join('\n');
    const mpParsed = api.parseConsultPdfText(multiPageConsultText);
    assert.equal(mpParsed.requestDept, '內科部', 'Repeated page 2 header must not duplicate requestDept');
    assert.equal(mpParsed.visitTime, '2026/11/26 22:08');
    assert(mpParsed.fullCondition.includes('CC: Blurred vision, OD'));
    assert(mpParsed.fullCondition.includes('Cornea: mild edema, OD'));
    assert(mpParsed.fullCondition.includes('Corrected V.A.: (od) 0.5 (os) 0.7'), 'Page 2 continuation must append to condition');
    assert(!mpParsed.fullCondition.includes('下頁接續'), 'Page break marker must be stripped');
    assert(!mpParsed.fullCondition.includes('醫師訪視時間'), 'Visit time line must not leak into condition');
    assert.equal(mpParsed.fullDiagnosis, '1. Corneal edema, OD\n2. Suspect HSV keratitis, OD');
    assert.equal(mpParsed.fullSuggestion, '1. Topical Acyclovir oint 5x/day, OD\n2. Follow up at OPD');
    assert(!mpParsed.fullSuggestion.includes('回覆者'), 'Signer footer must not leak into suggestion');

    const mapDoc = {
        elements: new Map(),
        getElementById(id) { return this.elements.get(id) || null; },
    };
    const replyBox = { value: 'Existing reply', readOnly: false, disabled: false, dispatchEvent() {} };
    const dxBox = { value: '', readOnly: false, disabled: false, dispatchEvent() {} };
    const sugBox = { value: 'Existing sug', readOnly: true, disabled: false, dispatchEvent() {} };
    mapDoc.elements.set('NTUHWeb1_TextboxReplyContent', replyBox);
    mapDoc.elements.set('NTUHWeb1_TextboxDiagnosis', dxBox);
    mapDoc.elements.set('NTUHWeb1_TextboxSuggestion', sugBox);
    const mapRes = api.importConsultToFields({ date: '2026/11/26', pdfSummary: mpParsed }, mapDoc);
    assert.equal(mapRes.mode, 'mapped');
    assert.deepEqual([...mapRes.filledLabels], ['病情描述', '臨床診斷']);
    assert(replyBox.value.startsWith('Existing reply\n\nCC: Blurred vision, OD'));
    assert.equal(dxBox.value, '1. Corneal edema, OD\n2. Suspect HSV keratitis, OD');
    assert.equal(sugBox.value, 'Existing sug', 'readOnly suggestion field must stay untouched');

    // 19. 最新 VA/IOP 多來源比較（OPHReport / OPD / Consult / Admission，單眼各自取最新，同日平手依優先序）
    const latestVaIopModel = {
        ophReportVa: {
            od: { date: '2026/05/01', mode: 'CVA', acuity: '0.8', refraction: '', note: '', source: 'OPHReport' },
            os: { date: '2026/05/01', mode: 'CVA', acuity: '0.9', refraction: '', note: '', source: 'OPHReport' },
        },
        ophReportIop: {
            od: { date: '2026/05/01', method: 'NCT', value: '14', note: '', source: 'OPHReport' },
            os: { date: '2026/05/01', method: 'NCT', value: '15', note: '', source: 'OPHReport' },
        },
        opdVisits: [],
        upcomingOpdVisits: [],
        ophSurgeries: [],
        admissions: [],
        olderAdmissions: [],
        consults: [{ date: '2026/11/26', pdfSummary: mpParsed }],
        eyeDrops: [],
        allergies: { note: '', items: [] },
        parsedOpdNotes: [{
            meta: { visitDate: '2026/08/03', doctor: '王醫師' },
            vaEntries: [{ date: '2026/08/03', mode: 'BCVA', order: 0, od: { acuity: '0.7', refraction: '', note: '' }, os: { acuity: '0.8', refraction: '', note: '' } }],
            iopEntries: [{ date: '2026/08/03', method: 'Tp', order: 1, od: { value: '16', note: '' }, os: { value: '17', note: '' } }],
            fullText: '',
            objectText: '',
        }],
        parsedDischarges: [],
        parsedAdmissions: [{ date: '2026/11/27', text: 'VA: 0.4/NA\nNCT: 22/NA' }],
    };
    api.recomputeDerivedClinicalData(latestVaIopModel);
    assert.equal(latestVaIopModel.va.od.acuity, '0.4');
    assert.equal(latestVaIopModel.va.od.source, 'Admission', 'Newer 2026/11/27 OD VA from Admission wins');
    assert.equal(latestVaIopModel.va.os.acuity, '0.7');
    assert.equal(latestVaIopModel.va.os.source, 'Consult', 'Newer 2026/11/26 OS VA from Consult wins over older OPD/OPHReport');
    assert.equal(latestVaIopModel.iop.od.value, '22');
    assert.equal(latestVaIopModel.iop.od.source, 'Admission');
    assert.equal(latestVaIopModel.iop.os.value, '19');
    assert.equal(latestVaIopModel.iop.os.source, 'Consult');

    const tieBreaker = api.selectLatestVaIop(
        { od: { date: '2026/11/26', mode: 'CVA', acuity: '0.9', refraction: '', note: '', source: 'OPHReport' }, os: null },
        { od: null, os: null },
        [{ sourceLabel: 'Consult', priority: 3, vaEntries: [{ date: '2026/11/26', mode: 'CVA', order: 0, od: { acuity: '0.6', refraction: '', note: '' }, os: null }], iopEntries: [] }]
    );
    assert.equal(tieBreaker.va.od.source, 'OPHReport', 'Same-date tie must prefer OPHReport > OPD > Consult > Admission');
    assert.equal(api.parseVaLine('VA: 20/40', '2026/11/26', 0), null, 'Must not treat Snellen 20/40 as OD/OS slash pair');

    // 20. 急診 vs 住院 Progress Note 分流網址與急診 #tblNoteList DOM 解析
    assert.equal(
        api.buildProgressNoteUrl({ origin: 'https://ihisaw.ntuh.gov.tw', session: 'S1', personId: 'P1', accountIdse: 'ACC_ER', patClass: 'E', hosp: 'T0' }),
        'https://ehisaw.ntuh.gov.tw/WebApplication/Emergency/InsertProgressNoteContent.aspx?SESSION=S1&PersonID=P1&Seed=&AccountIDSE=ACC_ER'
    );
    assert.equal(
        api.buildProgressNoteUrl({ origin: 'https://hchihisaw.ntuh.gov.tw', session: 'S1', personId: 'P1', accountIdse: 'ACC_ER', patClass: 'E', hosp: 'T0' }),
        'https://hchehisaw.ntuh.gov.tw/WebApplication/Emergency/InsertProgressNoteContent.aspx?SESSION=S1&PersonID=P1&Seed=&AccountIDSE=ACC_ER'
    );
    assert.equal(
        api.buildProgressNoteUrl({ origin: 'https://ihisaw.ntuh.gov.tw', session: 'S1', personId: 'P1', accountIdse: 'ACC_IPD', patClass: 'I', hosp: 'T0' }),
        'https://ihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/InsertProgressNoteContent.aspx?SESSION=S1&PatClass=I&AccountIDSE=ACC_IPD&PersonID=P1&Hosp=T0&Seed=&EMRPop=Y'
    );
    assert.equal(
        api.buildProgressNoteUrl({ origin: 'https://ihisaw.ntuh.gov.tw', session: 'S1', personId: 'P1', accountIdse: 'ACC_OPD', patClass: 'O' }),
        ''
    );

    const erListHtml = `<table id="tblNoteList"><tbody>
      <tr caseseqno="9000003" notetype="blank" islastverion="true" accountno="ACC_ER" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl0_NoteName">Discharge Note</a></td>
        <td><span id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl0_InsertDateTimeFull">2026-11-27 00:52:31</span></td>
      </tr>
      <tr caseseqno="9000001" notetype="blank" islastverion="true" accountno="ACC_ER" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl1_NoteName">Photo Note</a></td>
        <td><span id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl1_InsertDateTimeFull">2026-11-26 20:27:35</span></td>
      </tr>
    </tbody></table>`;
    const erRows = api.parseProgressNoteRows(erListHtml, 'ACC_ER');
    assert.equal(erRows.length, 2);
    assert.equal(erRows[0].insertDateTime, '2026-11-27 00:52:31');
    assert.equal(erRows[0].completeFlag, 'R');
    assert.equal(erRows[0].noteName, 'Discharge Note');
    assert.equal(erRows[1].noteName, 'Photo Note');

    // 21. Local Findings 跨頁、頁尾雜訊不中斷、中文/未知標題停損與照會來源隔離
    const labeledSectionWithPrintTime = NTUHEmr.extractLabeledSections([
        'Operative Findings: Cornea clear OD',
        '列印時間: 2026/11/27 12:00',
        'AC deep OS',
        '簽章: 王醫師',
        'Should not be included',
    ], [{ key: 'findings', re: /^Operative\s*Findings\s*[:：](.*)$/i }], new Set(['findings']));
    assert.equal(labeledSectionWithPrintTime.findings, 'Cornea clear OD\nAC deep OS');

    const crossPageCorneaConsultText = [
        '申請科部：內科部',
        '申請醫師：林醫師',
        '會診科部：眼科部',
        '會診醫師：陳醫師',
        '主旨：Red eye',
        '內容：Eye redness',
        '回覆內容結果：',
        '醫師訪視時間：2026/11/27 09:30',
        '病情：Local Findings:',
        'Cornea:',
        '(od) clear',
        '列印時間: 2026/11/27 09:45',
        '****下頁接續****',
        '會診單',
        '申請科部：內科部',
        '回覆內容結果 (接續上頁) ：',
        '(os) mild edema',
        'Fundus: C/D 0.3',
        '診斷：Corneal edema, OS',
        '建議：1. Cravit QID OS',
        '回覆者：陳醫師',
    ].join('\n');
    const cpParsed = NTUHEmr.parseConsultPdfText(crossPageCorneaConsultText);
    assert(cpParsed.fullCondition.includes('Cornea:\n(od) clear\n(os) mild edema'));
    assert(cpParsed.fullCondition.includes('Fundus: C/D 0.3'));
    assert(!cpParsed.fullCondition.includes('Corneal edema, OS'));
    assert(!cpParsed.fullCondition.includes('Cravit QID OS'));

    const contSubLabelConsult = NTUHEmr.parseConsultPdfText([
        '申請科部：內科部',
        '回覆內容結果：',
        '病情：OD red eye',
        '****下頁接續****',
        '病情 (接續上頁)：OS quiet',
        '建議：1. Keep drops',
        '****下頁接續****',
        '建議（接續上頁）：2. OPD f/u',
        '確認者：王醫師',
    ].join('\n'));
    assert.equal(contSubLabelConsult.fullCondition, 'OD red eye\nOS quiet');
    assert.equal(contSubLabelConsult.fullSuggestion, '1. Keep drops\n2. OPD f/u');

    const isolatedConsultModel = {
        ophReportVa: { od: null, os: null },
        ophReportIop: { od: null, os: null },
        opdVisits: [],
        upcomingOpdVisits: [],
        ophSurgeries: [],
        admissions: [],
        olderAdmissions: [],
        consults: [{ date: '2026/11/27', contextLabel: '急診', pdfSummary: cpParsed }],
        eyeDrops: [],
        allergies: { note: '', items: [] },
        parsedOpdNotes: [],
        parsedDischarges: [],
        parsedAdmissions: [],
        progressNote: {
            available: true,
            latestProgress: null,
            admission: null,
            nhiMedNote: {
                date: '2026/11/27',
                dateTime: '2026-11-27 10:00:00',
                noteType: 'blank',
                noteName: '雲端藥歷',
                text: 'Fundus: C/D 0.99 (fake drug note text)\nAmlodipine 5mg QD',
            },
        },
    };
    api.recomputeDerivedClinicalData(isolatedConsultModel);
    assert.equal(isolatedConsultModel.localFindings.snapshots.length, 1);
    const cpLfItems = isolatedConsultModel.localFindings.latest.items;
    const cpCornea = cpLfItems.find((i) => i.key === 'Cornea');
    const cpFundus = cpLfItems.find((i) => i.key === 'Fundus');
    assert(cpCornea && cpCornea.value.includes('(od) clear') && cpCornea.value.includes('(os) mild edema'), 'Cross-page Cornea OD+OS must merge');
    assert.equal(cpFundus.value, 'C/D 0.3', 'Fundus must not absorb diagnosis, suggestion, or nhiMedNote text');

    const stopCases = [
        '建議：Cravit QID OS',
        '診斷：Corneal edema',
        '處置：Keep drops',
        '1. Corneal edema, OS',
        '#1 Corneal edema',
        '[Plan]',
        'OCT: CMT 250 um',
        'Note: keep drops',
        'Treatment: observe',
        'CustomHeader: unrelated paragraph',
    ];
    for (const stopLine of stopCases) {
        const res = NTUHOph.parseLocalFindings(`Cornea: clear\nFundus: C/D 0.3\n${stopLine}\nshould not leak`);
        const fundus = res.find((i) => i.key === 'Fundus');
        assert.equal(fundus.value, 'C/D 0.3', `Stop rule failed for line: ${stopLine}`);
    }
    const contAllowed = NTUHOph.parseLocalFindings(
        'Cornea: clear\nFundus: C/D 0.3\nDisc: pink\nMacula: flat\n(os) C/D 0.4\nOS: attached'
    );
    const fundusCont = contAllowed.find((i) => i.key === 'Fundus');
    assert(
        fundusCont.value.includes('Disc: pink')
        && fundusCont.value.includes('Macula: flat')
        && fundusCont.value.includes('(os) C/D 0.4')
        && fundusCont.value.includes('OS: attached'),
        'Allowed eye laterality and retinal subkeys must continue under Fundus'
    );

    // 22. Progress Note 健保藥歷（不固定人工名稱）辨識、急診/住院擷取與 UI 呈現
    const medPositiveNames = ['雲端藥歷', '健保藥歷', 'NHI meds', 'Home medication', '目前用藥', '外院藥物整理'];
    for (const name of medPositiveNames) {
        assert.equal(
            NTUHEmr.isNhiMedNoteRow({ seqNo: '1', noteType: 'blank', viewerType: 'HTML', noteName: name }),
            true,
            `Expected NHI med row match for "${name}"`
        );
    }
    const medNegativeRows = [
        { seqNo: '1', noteType: 'blank', viewerType: 'HTML', noteName: 'Discharge Note' },
        { seqNo: '2', noteType: 'blank', viewerType: 'HTML', noteName: 'Photo Note' },
        { seqNo: '3', noteType: 'admission', viewerType: 'HTML', noteName: 'Admission Note (用藥)' },
        { seqNo: '4', noteType: 'progress', viewerType: 'HTML', noteName: 'Progress Note' },
        { seqNo: '5', noteType: 'blank', viewerType: 'PDF', noteName: '健保藥歷' },
    ];
    for (const row of medNegativeRows) {
        assert.equal(NTUHEmr.isNhiMedNoteRow(row), false, `Expected non-match for "${row.noteName}"`);
    }

    const erWithNhiHtml = `<table id="tblNoteList"><tbody>
      <tr caseseqno="9000003" notetype="blank" islastverion="true" accountno="ACC_ER" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl0_NoteName">Discharge Note</a></td>
        <td><span id="ctrl0_InsertDateTimeFull">2026-11-27 00:52:31</span></td>
      </tr>
      <tr caseseqno="9000002" notetype="blank" islastverion="true" accountno="ACC_ER" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl1_NoteName">NHI meds</a></td>
        <td><span id="ctrl1_InsertDateTimeFull">2026-11-26 23:10:00</span></td>
      </tr>
      <tr caseseqno="9000001" notetype="blank" islastverion="true" accountno="ACC_ER" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl2_NoteName">Photo Note</a></td>
        <td><span id="ctrl2_InsertDateTimeFull">2026-11-26 20:27:35</span></td>
      </tr>
    </tbody></table>`;
    const ipdOnlyMedHtml = `<table id="tblNoteList"><tbody>
      <tr caseseqno="6001001" notetype="blank" islastverion="true" accountno="ACC_IPD" completeflag="V" version="1" loginempno="99002" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl0_NoteName">目前用藥</a></td>
        <td><span id="ctrl0_InsertDateTimeFull">2026-11-27 08:30:00</span></td>
      </tr>
    </tbody></table>`;

    const origFetch = sandbox.fetch;
    const origGmReq = sandbox.GM_xmlhttpRequest;
    try {
        sandbox.GM_xmlhttpRequest = ({ method, url, data, onload }) => {
            const u = String(url || '');
            if (method === 'GET' && u.includes('ehisaw.ntuh.gov.tw') && u.includes('InsertProgressNoteContent.aspx')) {
                onload({ status: 200, finalUrl: u, responseText: erWithNhiHtml });
                return;
            }
            if (method === 'POST' && u.includes('ehisaw.ntuh.gov.tw') && u.includes('GetNoteTableContent')) {
                const body = JSON.parse(data || '{}');
                const js = JSON.parse(body.jsonstring || '{}');
                const htmlTable = js.CaseSeqNo === '9000002'
                    ? '<table><tr><td>Metformin 500mg BID<br>Atorvastatin 20mg QD</td></tr></table>'
                    : '<table><tr><td>ER condition stable, discharge home.</td></tr></table>';
                onload({ status: 200, finalUrl: u, responseText: JSON.stringify({ d: JSON.stringify({ HTMLTable: htmlTable }) }) });
                return;
            }
            onload({ status: 404, finalUrl: u, responseText: '' });
        };

        const erPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(erPn.available, true);
        assert.equal(erPn.latestProgress.noteName, 'Discharge Note');
        assert(erPn.latestProgress.text.includes('ER condition stable'));
        assert.equal(erPn.nhiMedNote.noteName, 'NHI meds');
        assert(erPn.nhiMedNote.text.includes('Metformin 500mg BID'));
        assert(api.formatNhiMedNoteText(erPn).includes('[NHI meds 2026/11/26]'));

        sandbox.fetch = async (url, init = {}) => {
            const u = String(url || '');
            if (u.includes('InsertProgressNoteContent.aspx')) {
                return { ok: true, url: u, text: async () => ipdOnlyMedHtml };
            }
            if (u.includes('GetNoteTableContent')) {
                const body = JSON.parse(init.body || '{}');
                const js = JSON.parse(body.jsonstring || '{}');
                assert.equal(js.CaseSeqNo, '6001001');
                return {
                    ok: true,
                    url: u,
                    json: async () => ({ d: JSON.stringify({ HTMLTable: '<table><tr><td>Warfarin 2.5mg QD</td></tr></table>' }) }),
                };
            }
            return { ok: true, url: u, text: async () => '' };
        };

        const ipdPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_IPD',
            patClass: 'I',
            hosp: 'T0',
        });
        assert.equal(ipdPn.available, true);
        assert.equal(ipdPn.latestProgress, null, 'Med-only blank note must not masquerade as latestProgress');
        assert.equal(ipdPn.nhiMedNote.noteName, '目前用藥');
        assert(ipdPn.nhiMedNote.text.includes('Warfarin 2.5mg QD'));

        // UI 呈現健保藥歷（含僅有藥歷無一般 Progress Note 的情形）
        elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '住 測試丁(M,1960/5/5,66y)   病:09876543' });
        elements.set('hiddenPersonId', { value: 'Z177777777' });
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=I&AccountIDSE=ACC_IPD';
        sandbox.fetch = async (url, init = {}) => {
            const u = String(url || '');
            if (u.includes('QueryOPHReport')) return { ok: true, url: u, json: async () => ({ d: '[]' }) };
            if (u.includes('SimpleShowiframePage.aspx')) return { ok: true, url: u, text: async () => '<html><title>測試丁 1960/05/05 66y</title><body></body></html>' };
            if (u.includes('Func=FirstClinicsRecord')) return { ok: true, url: u, text: async () => '' };
            if (u.includes('Func=PatientBriefMedicalRecord')) return { ok: true, url: u, text: async () => '' };
            if (u.includes('Func=FutureSchedule')) return { ok: true, url: u, text: async () => '' };
            if (u.includes('InsertProgressNoteContent.aspx')) return { ok: true, url: u, text: async () => ipdOnlyMedHtml };
            if (u.includes('GetNoteTableContent')) {
                assert(String(init.body || '').includes('6001001'));
                return { ok: true, url: u, json: async () => ({ d: JSON.stringify({ HTMLTable: '<table><tr><td>Warfarin 2.5mg QD</td></tr></table>' }) }) };
            }
            return { ok: true, url: u, text: async () => '' };
        };
        elements.get('ntuh-oph-refresh-btn').listeners.click();
        await new Promise((r) => setTimeout(r, 40));
        const uiHtmlWithNhiMed = elements.get('ntuh-oph-body').innerHTML;
        assert(uiHtmlWithNhiMed.includes('藥歷 1'), 'Pills should show 藥歷 1 when nhiMedNote exists');
        assert(uiHtmlWithNhiMed.includes('健保藥歷（目前用藥'), 'Progress Note card must render nhiMedNote block');
        assert(uiHtmlWithNhiMed.includes('ntuh-oph-copy-nhimed-btn'), 'NHI med copy button must render');
        assert(uiHtmlWithNhiMed.includes('Warfarin 2.5mg QD'), 'NHI med text must render');
        assert(!uiHtmlWithNhiMed.includes('ntuh-oph-copy-pn-btn'), 'Progress copy button should hide when both latestProgress and admission are null');
    } finally {
        sandbox.fetch = origFetch;
        if (origGmReq === undefined) delete sandbox.GM_xmlhttpRequest;
        else sandbox.GM_xmlhttpRequest = origGmReq;
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E';
    }

    // 23. 同日同科多筆照會/手術去重、非 OPHReport IOP/VA 格式、照會建議事項複測與 Progress Note 擴充回歸測試
    const sameDayTreeHtml = `<!doctype html><html><head><title>EMR 測試戊(M,1980/01/01,46y)</title></head><body>
    <div id="TreeViewItem">
      <table><tr><td><a>手術</a></td></tr></table>
      <div id="TreeViewItemn1Nodes">
        <table><tr><td><a>2026/05/10 Trabeculectomy (os)</a></td></tr></table>
        <div id="TreeViewItemn2Nodes">
          <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=OP_A&amp;EMRRecord=A00015&amp;NewPDF=Y')">手術紀錄</a></td></tr></table>
        </div>
        <table><tr><td><a>2026/05/10 Trabeculectomy (os)</a></td></tr></table>
        <div id="TreeViewItemn3Nodes">
          <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=OP_B&amp;EMRRecord=A00015&amp;NewPDF=Y')">手術紀錄</a></td></tr></table>
        </div>
      </div>
      <table><tr><td><a>急診</a></td></tr></table>
      <div id="TreeViewItemn4Nodes">
        <table><tr><td><a>2026/05/10 內科部 張醫師 Glaucoma</a></td></tr></table>
        <div id="TreeViewItemn5Nodes">
          <table><tr><td><a>照會紀錄</a></td></tr></table>
          <div id="TreeViewItemn6Nodes">
            <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=SYN_EMR_0001&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/05/10眼科部</a></td></tr></table>
            <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=SYN_EMR_0002&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/05/10眼科部</a></td></tr></table>
            <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRIDSE=SYN_EMR_0001&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/05/10眼科部</a></td></tr></table>
            <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/05/09眼科部</a></td></tr></table>
            <table><tr><td><a href="javascript:__doPostBack('TreeViewItem','s\\\\https://ihisaw.ntuh.gov.tw/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/SimpleInfoShowUsingPlaceHolder.aspx?Func=EMRRecordSeries&amp;EMRRecord=A00040&amp;NewPDF=Y')">2026/05/09眼科部</a></td></tr></table>
          </div>
        </div>
      </div>
    </div></body></html>`;
    const sameDayTree = api.parseEmrTreeHtml(sameDayTreeHtml, 'https://ihisaw.ntuh.gov.tw', 'SYN_SES', 'P_DUP', 'T0', '2026/05/11');
    assert.equal(sameDayTree.surgeries.length, 2, 'Same-date A00015 surgeries with distinct EMRIDSE must both be retained');
    assert.equal(sameDayTree.consults.length, 3, 'Must retain 2 distinct 05/10 consults (different EMRIDSE) + 1 deduplicated 05/09 consult without EMRIDSE');
    assert.equal(sameDayTree.consults[0].emrIdse, 'SYN_EMR_0002', 'Newer EMRIDSE must sort first on same date');
    assert.equal(sameDayTree.consults[1].emrIdse, 'SYN_EMR_0001');

    const iopBare = api.parseIopLine('20260510 IOP 16/24.5', '2026/05/10', 0);
    assert.equal(iopBare.date, '2026/05/10');
    assert.equal(iopBare.od.value, '16');
    assert.equal(iopBare.os.value, '24.5');

    const iopDual = api.parseIopLine('20250402 IOP 19.5/21.5 icare 20/22 (18:00)', '2026/05/10', 1);
    assert.equal(iopDual.date, '2025/04/02');
    assert.equal(iopDual.od.value, '19.5');
    assert.equal(iopDual.os.value, '21.5');

    const iopRecheck = api.parseIopLine('Recheck IOP: (od) 14.0 (os) 28.0', '2026/05/10', 2);
    assert.equal(iopRecheck.od.value, '14.0');
    assert.equal(iopRecheck.os.value, '28.0');

    const iopTapping = api.parseIopLine('Recheck IOP after AC tapping: (os) 10.5', '2026/05/10', 3);
    assert.equal(iopTapping.od, null);
    assert.equal(iopTapping.os.value, '10.5');

    const iopByIcare = api.parseIopLine('IOP by icare: (od) 17.2 (os) 26.4', '2024/02/07', 4);
    assert.equal(iopByIcare.method, 'icare');
    assert.equal(iopByIcare.od.value, '17.2');
    assert.equal(iopByIcare.os.value, '26.4');

    const iopOsOnly = api.parseIopLine('IOP (os) 18', '2024/02/07', 5);
    assert.equal(iopOsOnly.method, 'IOP');
    assert.equal(iopOsOnly.od, null);
    assert.equal(iopOsOnly.os.value, '18');

    const vaBareDate = api.parseVaLine('20260510 BCVA: (od) 0.9 (os) 0.8', '2026/05/01', 0);
    assert.equal(vaBareDate.date, '2026/05/10');
    assert.equal(vaBareDate.mode, 'BCVA');
    assert.equal(vaBareDate.od.acuity, '0.9');
    assert.equal(vaBareDate.os.acuity, '0.8');

    assert.equal(api.parseIopLine('IOP normal', '2026/05/10', 0), null);
    assert.equal(api.parseIopLine('Recheck IOP: (od) (os)', '2026/05/10', 0), null);
    assert.equal(api.parseIopLine('At 05/10 checked', '2026/05/10', 0), null);

    const consultSuggestionPriorityModel = {
        ophReportVa: { od: null, os: null },
        ophReportIop: { od: null, os: null },
        opdVisits: [],
        upcomingOpdVisits: [],
        ophSurgeries: [],
        admissions: [],
        olderAdmissions: [],
        consults: [
            {
                date: '2026/05/10',
                emrIdse: 'SYN_EMR_0002',
                pdfSummary: {
                    fullCondition: 'IOP: (od) 16.0 (os) 32.0',
                    fullSuggestion: 'Recheck IOP: (os) 21.5',
                },
            },
            {
                date: '2026/05/10',
                emrIdse: 'SYN_EMR_0001',
                pdfSummary: {
                    fullCondition: 'IOP: (od) 19.0 (os) 30.0',
                    fullSuggestion: 'Recheck IOP: (od) 15.0 (os) 25.0',
                },
            },
        ],
        eyeDrops: [],
        allergies: { note: '', items: [] },
        parsedOpdNotes: [],
        parsedDischarges: [],
        parsedAdmissions: [],
        progressNote: null,
    };
    api.recomputeDerivedClinicalData(consultSuggestionPriorityModel);
    assert.equal(consultSuggestionPriorityModel.iop.os.value, '21.5', 'Suggestion Recheck IOP in newer same-date consult must win');
    assert.equal(consultSuggestionPriorityModel.iop.od.value, '16.0', 'Newer consult OD IOP must beat older consult OD IOP on same date');

    const erMultiHtml = `<table id="tblNoteList"><tbody>
      <tr caseseqno="9000010" notetype="progress" islastverion="true" accountno="ACC_ER2" completeflag="V" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00175">
        <td><a id="ctrl0_NoteName">Progress</a></td>
        <td><span id="ctrl0_InsertDateTimeFull">2026-05-11 00:06:00</span></td>
      </tr>
      <tr caseseqno="9000009" notetype="blank" islastverion="true" accountno="ACC_ER2" completeflag="V" version="2" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl1_NoteName">Discharge Note</a></td>
        <td><span id="ctrl1_InsertDateTimeFull">2026-05-10 07:33:00</span></td>
      </tr>
      <tr caseseqno="9000009" notetype="blank" islastverion="false" accountno="ACC_ER2" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl2_NoteName">Discharge Note</a></td>
        <td><span id="ctrl2_InsertDateTimeFull">2026-05-10 07:33:16</span></td>
      </tr>
      <tr caseseqno="9000008" notetype="progress" islastverion="true" accountno="ACC_ER2" completeflag="V" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00175">
        <td><a id="ctrl3_NoteName">Progress</a></td>
        <td><span id="ctrl3_InsertDateTimeFull">2026-05-10 06:57:00</span></td>
      </tr>
      <tr caseseqno="9000007" notetype="blank" islastverion="true" accountno="ACC_ER2" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl4_NoteName">Photo Note</a></td>
        <td><span id="ctrl4_InsertDateTimeFull">2026-05-10 06:10:00</span></td>
      </tr>
      <tr caseseqno="9000006" notetype="blank" islastverion="true" accountno="ACC_ER2" completeflag="R" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
        <td><a id="ctrl5_NoteName">雲端藥歷</a></td>
        <td><span id="ctrl5_InsertDateTimeFull">2026-05-10 06:00:00</span></td>
      </tr>
    </tbody></table>`;

    const origFetch2 = sandbox.fetch;
    const origGmReq2 = sandbox.GM_xmlhttpRequest;
    const erMockGmReq = ({ method, url, data, onload }) => {
        const u = String(url || '');
        if (method === 'GET' && u.includes('ehisaw.ntuh.gov.tw') && u.includes('InsertProgressNoteContent.aspx')) {
            onload({ status: 200, finalUrl: u, responseText: erMultiHtml });
            return;
        }
        if (method === 'POST' && u.includes('GetProgressNotePAP')) {
            const js = JSON.parse(JSON.parse(data || '{}').jsonstring || '{}');
            const problemText = js.SeqNo === '9000010'
                ? 'Secondary glaucomaA0000 0000 left eye'
                : 'Older progress problemA0000 0001 detail';
            onload({
                status: 200,
                finalUrl: u,
                responseText: JSON.stringify({ d: JSON.stringify([{ Problem: [problemText], Assessment: ['IOP elevated'], Plan: ['Mannitol'] }]) }),
            });
            return;
        }
        if (method === 'POST' && u.includes('GetNoteTableContent')) {
            const js = JSON.parse(JSON.parse(data || '{}').jsonstring || '{}');
            if (js.CaseSeqNo === '9000009') {
                assert.equal(js.Version, '2', 'Must pick islastverion=true v2 instead of old v1');
                onload({
                    status: 200,
                    finalUrl: u,
                    responseText: JSON.stringify({ d: JSON.stringify({ HTMLTable: '', Content: '出院診斷:GlaucomaA0000 0000 OS\n狀態:StableA0000 0001' }) }),
                });
                return;
            }
            if (js.CaseSeqNo === '9000006') {
                onload({
                    status: 200,
                    finalUrl: u,
                    responseText: JSON.stringify({ d: JSON.stringify({ HTMLTable: '<table><tr><td>Acetazolamide 250mg</td></tr></table>' }) }),
                });
                return;
            }
            onload({
                status: 200,
                finalUrl: u,
                responseText: JSON.stringify({ d: JSON.stringify({ HTMLTable: '<table><tr><td>Progress table</td></tr></table>' }) }),
            });
            return;
        }
        onload({ status: 404, finalUrl: u, responseText: '' });
    };
    try {
        sandbox.GM_xmlhttpRequest = erMockGmReq;

        const erMultiPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER2',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(erMultiPn.available, true);
        assert.equal(erMultiPn.latestProgress.pap.problem, 'Secondary glaucoma, left eye');
        assert.equal(erMultiPn.otherNotes.length, 2, 'Must retain 2 earlier notes (Discharge Note v2 + older Progress)');
        assert.equal(erMultiPn.otherNotes[0].noteName, 'Discharge Note');
        assert(erMultiPn.otherNotes[0].text.includes('Glaucoma, OS') && erMultiPn.otherNotes[0].text.includes('Stable+'), 'Content fallback must decode REC codes');
        assert.equal(erMultiPn.otherNotes[1].noteName, 'Progress');
        assert(erMultiPn.otherNotes[1].pap.problem.includes('Older progress problem+ detail'));

        // Error surfacing when cross-origin GM_xmlhttpRequest fails/unavailable
        delete sandbox.GM_xmlhttpRequest;
        const erErrPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER2',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(erErrPn.available, false);
        assert(erErrPn.error && erErrPn.error.includes('Tampermonkey'), 'Error reason must be captured in progressNote.error');

        // UI rendering for otherNotes & error reason
        sandbox.GM_xmlhttpRequest = erMockGmReq;
        elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試戊(M,1980/1/1,46y)   病:00000001' });
        elements.set('hiddenPersonId', { value: 'Z166666666' });
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E&AccountIDSE=ACC_ER2';
        sandbox.fetch = async (url) => {
            const u = String(url || '');
            if (u.includes('QueryOPHReport')) return { ok: true, url: u, json: async () => ({ d: '[]' }) };
            if (u.includes('SimpleShowiframePage.aspx')) return { ok: true, url: u, text: async () => sameDayTreeHtml };
            if (u.includes('Func=FirstClinicsRecord')) return { ok: true, url: u, text: async () => '' };
            if (u.includes('Func=PatientBriefMedicalRecord')) return { ok: true, url: u, text: async () => '' };
            if (u.includes('Func=FutureSchedule')) return { ok: true, url: u, text: async () => '' };
            return { ok: true, url: u, text: async () => '' };
        };
        elements.get('ntuh-oph-refresh-btn').listeners.click();
        await new Promise((r) => setTimeout(r, 40));
        const uiHtmlMultiEr = elements.get('ntuh-oph-body').innerHTML;
        assert(uiHtmlMultiEr.includes('照會 3'), 'UI must display all 3 consults including both same-day 05/10 consults');
        assert(uiHtmlMultiEr.includes('較早病程紀錄（2 筆）'), 'Progress Note UI must render otherNotes details block');
        assert(uiHtmlMultiEr.includes('Glaucoma, OS') && uiHtmlMultiEr.includes('Older progress problem+ detail'), 'otherNotes preview must render decoded content');

        assert(uiHtmlMultiEr.includes('手術 2') && uiHtmlMultiEr.includes('EMRIDSE=OP_A') && uiHtmlMultiEr.includes('EMRIDSE=OP_B'), 'UI must retain both same-day operations with distinct EMRIDSE');
        assert(uiHtmlMultiEr.includes('Allergy: Unavailable'), 'Missing brief record must render Allergy: Unavailable rather than NKA');

        // 24. PR #17 Review 回歸測試（#1 上下文重驗、#4 帳號不符拒用、#5 Allergy Unavailable/NKA、#6 單左眼/混用 VA mode、#7 Progress Note 子請求失敗保留、#8 同日手術保留）
        // #6: formatVaSummaryLine 單左眼與不同 mode
        assert.equal(
            api.formatVaSummaryLine({ od: null, os: { date: '2026/05/10', mode: 'BCVA', acuity: '0.8', refraction: '' } }),
            'Last VA: 【20260510】BCVA: (os) 0.8'
        );
        assert.equal(
            api.formatVaSummaryLine({
                od: { date: '2026/05/10', mode: 'CVA', acuity: '0.9', refraction: '' },
                os: { date: '2026/05/10', mode: 'BCVA', acuity: '0.8', refraction: '' },
            }),
            'Last VA: 【20260510】CVA: (od) 0.9 / 【20260510】BCVA: (os) 0.8'
        );

        // #5: 過敏狀態區分明確陰性 (NKA) vs 未取得/無陰性紀錄 (Unavailable)
        const noAllergyDocRes = api.parsePastHistoryFromTexts([], { available: false, hasTable: false, hasExplicitNegative: false, note: '', items: [] }, []);
        assert.equal(noAllergyDocRes.allergyLine, 'Allergy: Unavailable');
        assert.equal(noAllergyDocRes.briefAllergyLine, 'Allergy: Unavailable');
        const emptyAllergyTableRes = api.parseBriefMedicalRecordHtml('<html><body><table id="GenerateHtmlForAllergic"><tr><td>類別</td><td>內容</td><td>反應</td><td>確認時間</td></tr></table></body></html>');
        assert.equal(emptyAllergyTableRes.allergies.hasExplicitNegative, false);
        assert.equal(api.parsePastHistoryFromTexts([], emptyAllergyTableRes.allergies, []).allergyLine, 'Allergy: Unavailable');
        const explicitNegNoteRes = api.parseBriefMedicalRecordHtml('<html><body><table id="TablePatMedNote"><tr><td>醫療特殊注意事項</td></tr><tr><td>無過敏</td></tr></table></body></html>');
        assert.equal(explicitNegNoteRes.allergies.hasExplicitNegative, true);
        assert.equal(api.parsePastHistoryFromTexts([], explicitNegNoteRes.allergies, []).allergyLine, 'Allergy: NKA');

        // #8: mergeAndDedupeOps 保留同日不同 EMRIDSE 手術，且不與錯眼或不同術式混淆
        const sameDayMergedOps = api.mergeAndDedupeOps(
            [
                { date: '2026/05/10', emrIdse: 'OP_B', procedure: 'Trabeculectomy (os)', pdfUrl: 'https://ihisaw.ntuh.gov.tw/opB' },
                { date: '2026/05/10', emrIdse: 'OP_A', procedure: 'Phaco + PCIOL (od)', pdfUrl: 'https://ihisaw.ntuh.gov.tw/opA' },
            ],
            [
                { exactDate: '2026/05/10', procedure: 's/p Phaco (od)', sourceLabel: 'OPD', priority: 4, sourceKey: 'opd1' },
                { exactDate: '2026/05/10', procedure: 's/p Vitrectomy (os)', sourceLabel: 'OPD', priority: 4, sourceKey: 'opd2' },
            ]
        );
        assert.equal(sameDayMergedOps.filter((o) => o.emrIdse).length, 2, 'Both distinct EMRIDSE operations on same date must survive mergeAndDedupeOps');
        assert.equal(sameDayMergedOps.length, 3, 'Matching s/p Phaco (od) merges into OP_A while distinct s/p Vitrectomy (os) stays separate');

        // #4: Progress Note 就醫帳號完全不符或缺少 accountno 時不可 fallback 放行
        const mismatchRows = api.parseProgressNoteRows(erMultiHtml, 'OTHER_ACC');
        assert.equal(mismatchRows.length, 0, 'Mismatched account rows must be rejected');
        const noAccountHtml = '<table><tr notetype="progress" caseseqno="9000011" version="1" islastverion="true"><td><a>Progress</a></td></tr></table>';
        assert.equal(api.parseProgressNoteRows(noAccountHtml, 'ACC_ER2').length, 0, 'Rows missing accountno must not pass when accountIdse is specified');
        const mismatchPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'OTHER_ACC',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(mismatchPn.available, false);
        assert(mismatchPn.error.includes('就醫帳號與當前照會不符'), 'Mismatched encounter must report rejection error');

        // #7: Progress Note 子請求失敗時保留 error 且不產生只有標題的匯入內容
        sandbox.GM_xmlhttpRequest = ({ method, url, onload }) => {
            const u = String(url || '');
            if (method === 'GET' && u.includes('InsertProgressNoteContent.aspx')) {
                onload({ status: 200, finalUrl: u, responseText: erMultiHtml });
                return;
            }
            onload({ status: 500, finalUrl: u, responseText: '' });
        };
        const partialErrPn = await api.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER2',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(partialErrPn.available, true);
        assert(partialErrPn.latestProgress.error.includes('HTTP 500'), 'Per-note request error must be preserved');
        assert(partialErrPn.nhiMedNote.error.includes('HTTP 500'), 'NHI med request error must be preserved');
        assert.equal(api.formatProgressNoteSummaryText(partialErrPn), '', 'Failed requests must not produce header-only summary text');

        // #1: 非同步匯入與附加寫入前重驗病人與照會上下文，防止切換後寫入錯頁
        sandbox.GM_xmlhttpRequest = erMockGmReq;
        const replyFieldGuard = { value: 'Orig', readOnly: false, disabled: false, dispatchEvent() {} };
        elements.set('NTUHWeb1_TextboxReplyContent', replyFieldGuard);
        elements.set('NTUHWeb1_TextboxSuggestion', { value: 'OrigSug', readOnly: false, disabled: false, dispatchEvent() {} });
        elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試戊(M,1980/1/1,46y)   病:00000001' });
        elements.set('hiddenPersonId', { value: 'Z166666666' });
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E&AccountIDSE=ACC_ER2&NotifyIDSE=N_OLD';
        sandbox.pdfjsLib = {
            GlobalWorkerOptions: { workerSrc: 'mock-worker' },
            getDocument: () => ({
                promise: Promise.resolve({
                    numPages: 1,
                    getPage: async () => ({
                        getTextContent: async () => ({ items: [{ transform: [1, 0, 0, 1, 0, 100], str: '病情：Stale consult body' }] }),
                    }),
                }),
            }),
        };
        sandbox.fetch = async (url) => {
            const u = String(url || '');
            if (u.includes('QueryOPHReport')) return { ok: true, url: u, json: async () => ({ d: '[]' }) };
            if (u.includes('SimpleShowiframePage.aspx')) return { ok: true, url: u, text: async () => sameDayTreeHtml };
            if (u.includes('Func=EMRRecordSeries')) {
                await new Promise((r) => setTimeout(r, 25));
                return { ok: true, url: u, arrayBuffer: async () => Buffer.from('%PDF-1.4 mock') };
            }
            return { ok: true, url: u, text: async () => '' };
        };
        elements.get('ntuh-oph-refresh-btn').listeners.click();
        await new Promise((r) => setTimeout(r, 40));
        const importPromise = elements.get('ntuh-oph-body').listeners.click({
            target: {
                closest: (sel) => (sel.includes('data-import-consult') ? { getAttribute: () => '2' } : null),
            },
        });
        await new Promise((r) => setTimeout(r, 5));
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E&AccountIDSE=ACC_ER2&NotifyIDSE=N_NEW';
        await importPromise;
        assert.equal(replyFieldGuard.value, 'Orig', 'Stale async consult PDF import must not write after NotifyIDSE changes');
        assert(elements.get('ntuh-oph-status').textContent.includes('已捨棄過期') || elements.get('ntuh-oph-status').textContent.includes('已拒絕寫入'));

        elements.get('ntuh-oph-append-btn').listeners.click();
        assert.equal(elements.get('NTUHWeb1_TextboxSuggestion').value, 'OrigSug', 'Summary append must reject write when activeModel context mismatches current page');
        delete sandbox.pdfjsLib;
        delete sandbox.GM_xmlhttpRequest;
        elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試戊(M,1980/1/1,46y)   病:00000002' });
        elements.get('ntuh-oph-refresh-btn').listeners.click();
        await new Promise((r) => setTimeout(r, 40));
        const uiHtmlErr = elements.get('ntuh-oph-body').innerHTML;
        assert(uiHtmlErr.includes('原因：跨網域請求需要 Tampermonkey'), 'Progress Note UI must display error reason when unavailable');

        // 17. PR #17 review fixes + ER blank/NHI Mediation/GetNoteContent/HTMLTableCompareContent + unified eye drop formatter
        // 17a (#4825394839): pickLatestNoteRow('progress') returns null when only NHI meds / Photo Note exist
        const specialOnlyRows = [
            { noteType: 'progress', seqNo: '101', isLastVersion: true, insertDateTime: '2026-12-08 10:00', noteName: 'NHI Mediation', viewerType: 'HTML' },
            { noteType: 'progress', seqNo: '102', isLastVersion: true, insertDateTime: '2026-12-08 09:00', noteName: 'Photo Note', viewerType: 'HTML' },
        ];
        assert.equal(api.pickLatestNoteRow(specialOnlyRows, 'progress'), null, 'pickLatestNoteRow must return null when all progress rows are special notes');

        // 17b: ER blank-only notes with MM-DD span + td[title] full date + GetNoteContent & NHI Mediation parsing
        const erBlankOnlyHtml = `<table id="NTUHWeb1_ucProgressNoteList_grvSOList"><tbody>
          <tr caseseqno="8000001" notetype="blank" islastverion="true" accountno="ACC_ER_SYN" completeflag="V" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
            <td><a id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl0_NoteName">Discharge Note</a></td>
            <td title="紀錄時間:2026/12/08 17:01"><span id="ctrl0_InsertDateTime">12-08</span></td>
          </tr>
          <tr caseseqno="202612080000001" notetype="antibiotic" islastverion="true" accountno="ACC_ER_SYN" completeflag="V" version="1" loginempno="99001" viewertype="PDF" emrdoccode="A00108">
            <td><a id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl1_NoteName">Valacyclovir HCL</a></td>
            <td title="紀錄時間:2026/12/08 13:52"><span id="ctrl1_InsertDateTime">12-08</span></td>
          </tr>
          <tr caseseqno="8000002" notetype="blank" islastverion="true" accountno="ACC_ER_SYN" completeflag="V" version="1" loginempno="99001" viewertype="HTML" emrdoccode="A00177">
            <td><a id="NTUHWeb1_ucProgressNoteList_grvSOList_ctrl2_NoteName">NHI Mediation</a></td>
            <td title="紀錄時間:2026/12/08 10:51"><span id="ctrl2_InsertDateTime">12-08</span></td>
          </tr>
        </tbody></table>`;
        const erBlankRows = sandbox.NTUHEmr.parseProgressNoteRows(erBlankOnlyHtml, 'ACC_ER_SYN');
        assert.equal(erBlankRows.length, 3);
        assert.equal(erBlankRows[0].insertDateTime, '2026/12/08 17:01', 'Must extract full timestamp from td[title] when span only has MM-DD');
        assert.equal(sandbox.NTUHEmr.isNhiMedNoteRow(erBlankRows[2]), true, 'NHI Mediation must be detected as NHI med note');

        const nhiSampleTsv = [
            '115/06/09\t光明眼科',
            '門診',
            '3501029999\t右側眼角膜膿瘍',
            'H16311\tCephalexin\tCephalexin Capsules 500mg "TBC"\tQID\t3',
            '115/06/08\t光明眼科',
            '門診',
            '3501029999\t右側眼角膜膿瘍',
            'H16311\tSodium Chloride\tPATEAR EYE LOTIONS "PATRON"\tQ2H\t3',
            '115/06/08\t光明眼科',
            '門診',
            '3501029999\t右側眼角膜膿瘍',
            'H16311\tLevofloxacin\tCravit ophthalmic solution\tQ2H\t3',
            '115/06/07\t光明眼科',
            '門診',
            '3501029999\t右側眼結膜及角膜損傷',
            'S0501XA\tChloramphenicol\tCHLORAMPHENICOL 0.25% EYE DROPS "SINPHAR"\tQ2H\t3',
            '115/06/07\t光明眼科',
            '門診',
            '3501029999\t右側眼結膜及角膜損傷',
            'S0501XA\tErythromycin\tErythrocin Ophthalmic Ointment\tQHS\t3',
            '115/09/15\t安康藥局',
            '藥局',
            '5901029999\t急性扁桃腺炎',
            'J0380\tAmoxicillin\tAMOXICILLIN CAPSULES 500MG\tTIDPC\t5',
        ].join('\n');

        sandbox.GM_xmlhttpRequest = ({ method, url, data, onload }) => {
            const u = String(url || '');
            if (method === 'GET' && u.includes('ehisaw.ntuh.gov.tw') && u.includes('InsertProgressNoteContent.aspx')) {
                onload({ status: 200, finalUrl: u, responseText: erBlankOnlyHtml });
                return;
            }
            if (method === 'POST' && u.includes('GetNoteContent')) {
                const js = JSON.parse(JSON.parse(data || '{}').jsonstring || '{}');
                if (js.CaseSeqNo === '8000001') {
                    onload({
                        status: 200,
                        finalUrl: u,
                        responseText: JSON.stringify({
                            d: JSON.stringify({
                                NoteTitle: 'Discharge Note',
                                Content: '出院診斷:corneal ulcer, right eye\n出院狀況:Stable',
                                InsertDateTimeFullString: '2026-12-08 17:01:54',
                            }),
                        }),
                    });
                    return;
                }
                if (js.CaseSeqNo === '8000002') {
                    onload({
                        status: 200,
                        finalUrl: u,
                        responseText: JSON.stringify({
                            d: JSON.stringify({
                                NoteTitle: 'NHI Mediation',
                                Content: nhiSampleTsv,
                                InsertDateTimeFullString: '2026-12-08 10:51:12',
                            }),
                        }),
                    });
                    return;
                }
            }
            onload({ status: 404, finalUrl: u, responseText: '' });
        };

        const erBlankPn = await sandbox.NTUHEmr.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER_SYN',
            patClass: 'E',
            hosp: 'T0',
        });
        assert.equal(erBlankPn.available, true);
        assert.equal(erBlankPn.latestProgress.noteName, 'Discharge Note');
        assert.equal(erBlankPn.latestProgress.date, '2026/12/08');
        assert(erBlankPn.latestProgress.text.includes('corneal ulcer, right eye'));
        assert.equal(erBlankPn.nhiMedNote.noteName, 'NHI Mediation');
        assert.equal(erBlankPn.nhiMedNote.date, '2026/12/08');

        // Fallback to GetNoteTableContent HTMLTableCompareContent when GetNoteContent fails
        sandbox.GM_xmlhttpRequest = ({ method, url, data, onload }) => {
            const u = String(url || '');
            if (method === 'GET' && u.includes('ehisaw.ntuh.gov.tw') && u.includes('InsertProgressNoteContent.aspx')) {
                onload({ status: 200, finalUrl: u, responseText: erBlankOnlyHtml });
                return;
            }
            if (method === 'POST' && u.includes('GetNoteContent')) {
                onload({ status: 500, finalUrl: u, responseText: '' });
                return;
            }
            if (method === 'POST' && u.includes('GetNoteTableContent')) {
                const js = JSON.parse(JSON.parse(data || '{}').jsonstring || '{}');
                onload({
                    status: 200,
                    finalUrl: u,
                    responseText: JSON.stringify({
                        d: JSON.stringify({
                            HTMLTable: '',
                            HTMLTableCompareContent: `<table><tr><td>CompareBody ${js.CaseSeqNo}</td></tr></table>`,
                        }),
                    }),
                });
                return;
            }
            onload({ status: 404, finalUrl: u, responseText: '' });
        };
        const compareFallbackPn = await sandbox.NTUHEmr.fetchProgressNoteInfo({
            origin: 'https://ihisaw.ntuh.gov.tw',
            session: 'S1',
            personId: 'P1',
            accountIdse: 'ACC_ER_SYN',
            patClass: 'E',
            hosp: 'T0',
        });
        assert(compareFallbackPn.latestProgress.text.includes('CompareBody 8000001'), 'Must fall back to HTMLTableCompareContent when HTMLTable is empty');

        // 17c (#4757647516): UI must visibly display partialErrors warning when some note requests fail
        sandbox.GM_xmlhttpRequest = ({ method, url, data, onload }) => {
            const u = String(url || '');
            if (method === 'GET' && u.includes('InsertProgressNoteContent.aspx')) {
                onload({ status: 200, finalUrl: u, responseText: erBlankOnlyHtml });
                return;
            }
            if (method === 'POST' && u.includes('GetNoteContent')) {
                const js = JSON.parse(JSON.parse(data || '{}').jsonstring || '{}');
                if (js.CaseSeqNo === '8000001') {
                    onload({ status: 200, finalUrl: u, responseText: JSON.stringify({ d: JSON.stringify({ Content: 'OK Discharge' }) }) });
                    return;
                }
            }
            onload({ status: 500, finalUrl: u, responseText: '' });
        };
        sandbox.fetch = async (url) => {
            const u = String(url || '');
            if (u.includes('QueryOPHReport')) return { ok: true, url: u, json: async () => ({ d: '[]' }) };
            if (u.includes('SimpleShowiframePage.aspx')) return { ok: true, url: u, text: async () => sameDayTreeHtml };
            return { ok: true, url: u, text: async () => '' };
        };
        elements.set('NTUHWeb1_PatBasicInfoLabel', { textContent: '急 測試戊(M,1980/1/1,46y)   病:00000003' });
        elements.set('hiddenPersonId', { value: 'Z166666666' });
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E&AccountIDSE=ACC_ER_SYN';
        elements.get('ntuh-oph-refresh-btn').listeners.click();
        await new Promise((r) => setTimeout(r, 40));
        assert(elements.get('ntuh-oph-body').innerHTML.includes('部分病程讀取失敗：'), 'Partial Progress Note failure alert must be shown at card top');

        // 17d: Unified Ophthalmic Medication formatter (NHI Mediation + EMR OPD/ER + eye split + concentration collision)
        const parsedNhi = sandbox.NTUHEmr.parseNhiMedNoteText(nhiSampleTsv);
        assert.equal(parsedNhi.length, 6);
        const nhiRecords = sandbox.NTUHOph.collectNhiOphMedRecords({ text: nhiSampleTsv });
        assert.equal(nhiRecords.length, 4, 'Systemic oral drugs (Cephalexin, Amoxicillin) must be excluded');
        const nhiFormatted = sandbox.NTUHOph.formatOphMedScheduleLines(nhiRecords);
        assert.deepEqual([...nhiFormatted], [
            '2026/06/08: OD treated at 光明眼科 with Patear 1gtt Q2H and Cravit 1gtt Q2H',
            '2026/06/07: OD treated at 光明眼科 with Chloramphenicol 1gtt Q2H and Erythrocin ointment QHS',
        ]);

        const emrUnifiedLines = sandbox.NTUHOph.formatOphMedScheduleLines([
            { date: '2026/12/08', facility: 'NTUH ER', eye: '', rawName: '眼1% Antol Eye Drops 1% 10 mL/btl', dose: '1 gtt', freq: 'Q12H' },
            { date: '2026/12/08', facility: 'NTUH ER', eye: '', rawName: '眼 Cravit Oph Soln 0.5% 5 mL/btl', dose: '1 gtt', freq: 'Q1H' },
            { date: '2026/12/08', facility: 'NTUH ER', eye: '', rawName: '眼 Cravit Oph Soln 0.5% 5 mL/btl', dose: '1 gtt', freq: 'Q1H' },
            { date: '2026/12/01', facility: 'NTUH OPD', eye: 'OD', rawName: 'Timolol Eye Drops 0.25% 5 mL/btl', dose: '1 gtt', freq: 'BID' },
            { date: '2026/12/01', facility: 'NTUH OPD', eye: 'OS', rawName: 'Timolol Eye Drops 0.5% 5 mL/btl', dose: '1 gtt', freq: 'BID' },
        ]);
        assert.deepEqual([...emrUnifiedLines], [
            '2026/12/08: treated at NTUH ER with Antol 1gtt Q12H and Cravit 1gtt Q1H',
            '2026/12/01: OD treated at NTUH OPD with Timolol 0.25% 1gtt BID',
            '2026/12/01: OS treated at NTUH OPD with Timolol 0.5% 1gtt BID',
        ]);

        // 17e (#4825394924): Historical OPH admission without dischargeDate must not absorb later non-OPH surgery
        const openAdmCheck = sandbox.NTUHOph.classifySurgeries(
            [{ date: '2026/11/01', procedure: 'Laparoscopic appendectomy', doctor: '外醫師', emrIdse: 'OP_APP' }],
            [],
            [],
            [{ date: '2020/01/10', dischargeDate: '', dept: '眼科部', doctor: '王醫師' }]
        );
        assert.equal(openAdmCheck.ophSurgeries.length, 0, 'Open-ended historical OPH admission must not swallow later non-OPH surgery');
        assert.equal(openAdmCheck.otherSurgeries.length, 1);

        const closedAdmCheck = sandbox.NTUHOph.classifySurgeries(
            [{ date: '2020/01/12', procedure: 'Unspecified ocular procedure', doctor: '王醫師2', emrIdse: 'OP_CLOSED' }],
            [],
            [],
            [{ date: '2020/01/10', dischargeDate: '2020/01/15', dept: '眼科部', doctor: '王醫師' }]
        );
        assert.equal(closedAdmCheck.ophSurgeries.length, 1, 'Closed admission interval with dischargeDate must still match intra-admission surgery');

        // 17f (#4825394976): Non-OPH s/p (e.g. s/p CABG) must stay out of mergedOps and Oph Hx op(+, as above)
        const nonOphSpModel = {
            ctx: { banner: { name: '測試己', sex: 'M', age: '70y', chartNo: '00000099' }, chartNo: '00000099' },
            opdVisits: [],
            upcomingOpdVisits: [],
            ophSurgeries: [],
            otherSurgeries: [],
            admissions: [],
            olderAdmissions: [],
            consults: [],
            va: { od: null, os: null },
            iop: { od: null, os: null },
            eyeDrops: [],
            allergies: { available: true, hasTable: true, hasExplicitNegative: true, note: '', items: [] },
            parsedOpdNotes: [],
            parsedDischarges: [],
            parsedAdmissions: [],
            progressNote: {
                available: true,
                latestProgress: { date: '2026/12/01', text: 'Past History: HTN(+), ESRD on HD\ns/p CABG on 2024/05/01' },
                admission: null,
            },
        };
        sandbox.NTUHOph.recomputeDerivedClinicalData(nonOphSpModel);
        assert.equal(nonOphSpModel.mergedOps.length, 0, 's/p CABG must not enter OPH mergedOps');
        assert.equal(nonOphSpModel.unclassifiedSpOps.length, 1);
        assert.equal(nonOphSpModel.pastHistory.ophHxLine, 'Oph Hx: None recorded', 'Non-OPH s/p must not trigger op(+, as above)');
        // (#4825395299): PMH preserves unmatched text like ESRD on HD
        assert.equal(nonOphSpModel.pastHistory.pmhLine, 'Past Medical History: HTN(+), ESRD on HD');

        // 17g (#4825395029): Same-day same-eye different procedures must not merge
        const distinctSameDayOps = sandbox.NTUHOph.mergeAndDedupeOps(
            [{ date: '2026/05/10', emrIdse: 'OP_PHACO', procedure: 'Phacoemulsification (od)' }],
            [{ exactDate: '2026/05/10', procedure: 's/p Vitrectomy (od)', sourceLabel: 'OPD', priority: 4, isOph: true }]
        );
        assert.equal(distinctSameDayOps.length, 2, 'Distinct same-day same-eye procedures must not be merged');

        // 17h (#4825395104): Colon after eye label must be stripped before NA validation
        const vaWithColonNa = sandbox.NTUHOph.parseVaLine('VA: OD: 0.8 OS: NA', '2026/10/01');
        assert.equal(vaWithColonNa.od.acuity, '0.8');
        assert.equal(vaWithColonNa.os, null, 'OS: NA must be rejected after stripping colon');

        // 17i (#4825395178 & #4825395240): Concentration-aware + same-date/same-source route matching
        const diffConcDrops = [
            { source: 'OPD', name: 'Timolol Eye Drops 0.25% 5 mL/btl', latestDate: '2026/12/01', entries: [{ date: '2026/12/01', dose: '1 gtt', freq: 'BID', days: '28' }], route: '' },
            { source: 'OPD', name: 'Timolol Eye Drops 0.5% 5 mL/btl', latestDate: '2026/12/01', entries: [{ date: '2026/12/01', dose: '1 gtt', freq: 'BID', days: '28' }], route: '' },
            { source: 'ER', name: 'Cravit Eye Drops 0.5% 5 mL/btl', latestDate: '2026/12/05', entries: [{ date: '2026/12/05', dose: '1 gtt', freq: 'Q2H', days: '3' }], route: '' },
        ];
        const concOpdNotes = [{
            meta: { visitDate: '2026/12/01' },
            prescriptions: [
                { name: 'Timolol Eye Drops 0.25%', route: 'OD' },
                { name: 'Timolol Eye Drops 0.5%', route: 'OS' },
                { name: 'Cravit Eye Drops 0.5%', route: 'OD' },
            ],
        }];
        const routedDiffConc = sandbox.NTUHOph.applyEyeDropRoutes(diffConcDrops, concOpdNotes);
        assert.equal(routedDiffConc[0].route, 'OD');
        assert.equal(routedDiffConc[1].route, 'OS', '0.5% must match OS without colliding with 0.25%');
        assert.equal(routedDiffConc[2].route, '', 'OPD route must never be applied to ER prescription');
    } finally {
        sandbox.fetch = origFetch2;
        if (origGmReq2 === undefined) delete sandbox.GM_xmlhttpRequest;
        else sandbox.GM_xmlhttpRequest = origGmReq2;
        sandbox.location.search = '?SESSION=SYN_SESSION&PatClass=E';
    }

    console.log('consult-oph regression checks passed.');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
