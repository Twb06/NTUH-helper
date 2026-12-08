// ==UserScript==
// @name         照會眼鏡猴
// @namespace    https://github.com/Twb06/NTUH-helper
// @version      0.7.0
// @description  在單筆照會紀錄頁一鍵同源直抓眼科登記系統（VA/IOP）與 EMR（眼科門診含各醫師末診與預約、多來源 s/p 手術、住院、歷史照會、Past Hx、Local Findings、統一格式眼藥水與過敏史）及住院／急診 Progress Note，免背景分頁呈現摘要，支援 PDF 雙模式切換、一鍵帶入歷史照會至對應欄位與附加至可編輯欄位。
// @author       Twb06
// @match        https://ihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx*
// @match        https://hchihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/NotifyOtherDoctor.aspx*
// @updateURL    https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/consult-oph.user.js
// @downloadURL  https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/consult-oph.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_getResourceText
// @grant        GM_xmlhttpRequest
// @connect      github.com
// @connect      raw.githubusercontent.com
// @connect      ehisaw.ntuh.gov.tw
// @connect      hchehisaw.ntuh.gov.tw
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/vendor/pdf.min.js
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-asmx.js
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-emr.js?v=1.4.0
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/oph-clinical.js?v=1.4.0
// @resource     pdfWorker https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/vendor/pdf.worker.min.js
// ==/UserScript==

/* global NTUHEmr, NTUHOph */
(function () {
    'use strict';

    const LOG = '[ConsultOPH]';
    const VERSION = '0.7.0';
    if (typeof NTUHEmr === 'undefined' || typeof NTUHOph === 'undefined') {
        console.error(LOG, '缺少共用模組（NTUHEmr / NTUHOph），請確認 @require 已載入');
        return;
    }

    const {
        nowMs,
        escapeHtml,
        normalizeChartNo,
        formatDoctorTitle,
        qGet,
        parseBannerInfo,
        parseViewStateFields,
        buildEmrTreeUrl,
        fetchPdfText,
        parseSurgeryPdfText,
        parseConsultPdfText,
        formatProgressNoteSummaryText,
    } = NTUHEmr;

    const formatAgeSex = typeof NTUHEmr.formatAgeSex === 'function'
        ? NTUHEmr.formatAgeSex
        : (ageRaw, sexRaw) => {
            const sexUpper = String(sexRaw || '').trim().toUpperCase();
            const validSex = (sexUpper === 'M' || sexUpper === 'F') ? sexUpper : '';
            const raw = String(ageRaw || '').replace(/\s+/g, ' ').trim();
            const yrMatch = raw.match(/(\d+)\s*(?:y(?:rs?|\/o)?|歲)/i);
            const infMatch = !yrMatch ? raw.match(/^(\d+\s*m(?:\s*\d+\s*d)?|\d+\s*d)$/i) : null;
            const numMatch = (!yrMatch && !infMatch) ? raw.match(/^(\d{1,3})$/) : null;
            const age = yrMatch ? yrMatch[1] : (infMatch ? infMatch[1].replace(/\s+/g, '').toLowerCase() : (numMatch ? numMatch[1] : ''));
            if (age && validSex) return `${age}${validSex}`;
            if (validSex) return validSex;
            return age ? `${age}y/o` : '';
        };

    const formatNhiMedNoteText = typeof NTUHEmr.formatNhiMedNoteText === 'function'
        ? NTUHEmr.formatNhiMedNoteText
        : (pn) => {
            const med = pn && pn.nhiMedNote;
            if (!med || !med.text) return '';
            const tag = [med.noteName || '健保藥歷', med.date || ''].filter(Boolean).join(' ');
            return `[${tag}]\n${med.text.slice(0, 1500)}`.trim();
        };

    const isStaleSharedLibs = typeof NTUHEmr.formatAgeSex !== 'function'
        || typeof NTUHEmr.parseFutureScheduleHtml !== 'function'
        || typeof NTUHEmr.parseDischargeSummaryHtml !== 'function'
        || typeof NTUHEmr.buildProgressNoteUrl !== 'function'
        || typeof NTUHEmr.isNhiMedNoteRow !== 'function'
        || typeof NTUHEmr.formatNhiMedNoteText !== 'function'
        || typeof NTUHEmr.parseNhiMedNoteText !== 'function'
        || typeof NTUHOph.parseOphFutureScheduleHtml !== 'function'
        || typeof NTUHOph.extractVaIopFromText !== 'function'
        || typeof NTUHOph.formatOphMedScheduleLines !== 'function';

    const {
        summarizeOpdByDoctor,
        formatConsultImportText,
        formatVaSummaryLine,
        formatIopSummaryLine,
        formatLocalFindingsLines,
        formatSummaryText,
        recomputeDerivedClinicalData,
        loadPatientOphData,
    } = NTUHOph;

    const collectEmrOphMedRecords = typeof NTUHOph.collectEmrOphMedRecords === 'function'
        ? NTUHOph.collectEmrOphMedRecords
        : () => [];
    const collectNhiOphMedRecords = typeof NTUHOph.collectNhiOphMedRecords === 'function'
        ? NTUHOph.collectNhiOphMedRecords
        : () => [];
    const formatOphMedScheduleLines = typeof NTUHOph.formatOphMedScheduleLines === 'function'
        ? NTUHOph.formatOphMedScheduleLines
        : () => [];

    const PREFS_KEY = 'ntuh_consult_oph_prefs_v1';
    const AUTO_PDF_LIMIT = 2;

    const EDITABLE_FIELD_DEFS = [
        { id: 'NTUHWeb1_TextboxSuggestion', label: '建議事項' },
        { id: 'NTUHWeb1_TextboxReplyContent', label: '病情描述' },
        { id: 'NTUHWeb1_TextboxDiagnosis', label: '臨床診斷' },
    ];

    // ═════════════════════════════════════════════
    // 偏好設定（僅存 UI 模式設定，嚴禁寫入任何 PHI）
    // ═════════════════════════════════════════════

    function loadPrefs() {
        const defaults = { pdfMode: 'ondemand', detailMode: 'brief' };
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') {
                raw = GM_getValue(PREFS_KEY, null);
            } else {
                raw = window.localStorage.getItem(PREFS_KEY);
            }
            if (!raw) return defaults;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return {
                pdfMode: parsed && parsed.pdfMode === 'auto' ? 'auto' : 'ondemand',
                detailMode: parsed && parsed.detailMode === 'full' ? 'full' : 'brief',
            };
        } catch {
            return defaults;
        }
    }

    function savePrefs(prefs) {
        const safe = {
            pdfMode: prefs && prefs.pdfMode === 'auto' ? 'auto' : 'ondemand',
            detailMode: prefs && prefs.detailMode === 'full' ? 'full' : 'brief',
        };
        try {
            const raw = JSON.stringify(safe);
            if (typeof GM_setValue === 'function') {
                GM_setValue(PREFS_KEY, raw);
            } else {
                window.localStorage.setItem(PREFS_KEY, raw);
            }
        } catch {
            // 儲存空間不可用時僅維持本次分頁記憶
        }
    }

    // ═════════════════════════════════════════════
    // 照會頁 Context 與可編輯欄位
    // ═════════════════════════════════════════════

    function extractPageContext(doc = document, loc = window.location) {
        const origin = loc.origin || (loc.href ? new URL(loc.href).origin : '');
        const search = loc.search || '';
        const session = qGet(search, 'SESSION')
            || doc.getElementById('hiddenSkSession')?.value?.trim()
            || '';
        const banner = parseBannerInfo(doc.getElementById('NTUHWeb1_PatBasicInfoLabel')?.textContent || '');
        const vs = parseViewStateFields(doc.getElementById('__VIEWSTATE')?.value || '');
        const hosp = qGet(search, 'Hosp')
            || doc.getElementById('hiddenSkHospCode')?.value?.trim()
            || vs.PatHospCode
            || 'T0';
        const chartNo = banner.chartNo || vs.ChartNo || qGet(search, 'ChartNo') || '';
        const personId = doc.querySelector('#hiddenPersonId, #hiddenPersonID')?.value?.trim()
            || vs.PatPersonID
            || qGet(search, 'PersonID')
            || '';
        const accountIdse = qGet(search, 'AccountIDSE') || vs.AccountNo || '';
        const notifyIdse = qGet(search, 'NotifyIDSE') || vs.CallOnIDSE || '';
        const subDeptCode = qGet(search, 'SubDeptCode') || vs.NotSubDeptIDSE || '';
        const patClass = (
            qGet(search, 'PatClass')
            || vs.PatClassCode
            || ({ 住: 'I', 急: 'E', 門: 'O' }[banner.patClass] || '')
        ).toUpperCase();
        const empNo = doc.getElementById('hiddenSkEmpNo')?.value?.trim()
            || doc.getElementById('hiddenSkEmpNO')?.value?.trim()
            || '';

        return {
            origin,
            session,
            hosp,
            chartNo,
            personId,
            accountIdse,
            notifyIdse,
            subDeptCode,
            patClass,
            empNo,
            banner,
            byDrOp: vs.byDrOp || '',
        };
    }

    function getEditableFields(doc = document) {
        return EDITABLE_FIELD_DEFS
            .map((def) => ({ ...def, element: doc.getElementById(def.id) }))
            .filter((item) => item.element && !item.element.readOnly && !item.element.disabled);
    }

    function appendToField(textarea, text) {
        if (!textarea || textarea.readOnly || textarea.disabled) return false;
        const payload = String(text || '').trim();
        if (!payload) return false;
        const existing = String(textarea.value || '').trim();
        textarea.value = existing ? `${existing}\n\n${payload}` : payload;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }

    function importConsultToFields(consult, doc = document) {
        const fields = getEditableFields(doc);
        if (!fields.length) return { mode: 'readonly', filledLabels: [] };
        const s = consult?.pdfSummary || {};
        const mapping = [
            { id: 'NTUHWeb1_TextboxReplyContent', label: '病情描述', text: s.fullCondition || s.fullReply || s.reply || '' },
            { id: 'NTUHWeb1_TextboxDiagnosis', label: '臨床診斷', text: s.fullDiagnosis || s.diagnosis || '' },
            { id: 'NTUHWeb1_TextboxSuggestion', label: '建議事項', text: s.fullSuggestion || s.suggestion || '' },
        ];
        const filledLabels = [];
        for (const item of mapping) {
            const payload = String(item.text || '').trim();
            if (!payload) continue;
            const field = fields.find((f) => f.id === item.id);
            if (field && appendToField(field.element, payload)) {
                filledLabels.push(item.label);
            }
        }
        return {
            mode: filledLabels.length ? 'mapped' : 'fallback',
            filledLabels,
        };
    }

    // ═════════════════════════════════════════════
    // UI 看板與事件綁定
    // ═════════════════════════════════════════════

    const PANEL_CSS = `
        #ntuh-oph-fab {
            position: fixed; bottom: 24px; right: 24px; z-index: 99998;
            display: flex; align-items: center; gap: 6px; padding: 10px 14px;
            border-radius: 12px; background: #2c5f54; border: 1px solid #9db98a;
            color: #fff; font: 600 13px/1 "Segoe UI","Microsoft JhengHei",sans-serif;
            box-shadow: 0 8px 28px rgba(0,0,0,0.25); cursor: pointer; user-select: none;
            transition: opacity 0.15s, transform 0.15s;
        }
        #ntuh-oph-fab:hover { opacity: 0.9; transform: translateY(-1px); }
        #ntuh-oph-panel {
            position: fixed; bottom: 24px; right: 24px; width: 450px; max-width: calc(100vw - 32px); max-height: 86vh;
            z-index: 99999; display: none; flex-direction: column; overflow: hidden;
            background: #fff; color: #2b3a2b; border: 1px solid #9db98a; border-radius: 12px;
            box-shadow: 0 8px 32px rgba(0,0,0,0.25);
            font: 12px/1.5 'Consolas','Courier New','Microsoft JhengHei',sans-serif;
        }
        #ntuh-oph-panel * { box-sizing: border-box; }
        #ntuh-oph-header {
            display: flex; align-items: center; justify-content: space-between; gap: 8px;
            padding: 11px 14px; background: #2c5f54; color: #fff; border-bottom: 1px solid #245047;
            cursor: move; user-select: none; flex-shrink: 0;
        }
        #ntuh-oph-title {
            font: 600 13px/1.2 "Segoe UI","Microsoft JhengHei",sans-serif;
            color: #fff; display: flex; align-items: center; gap: 6px;
        }
        .ntuh-oph-version { font-size: 10px; color: #dfe8d4; font-weight: 400; }
        #ntuh-oph-header-actions { display: flex; align-items: center; gap: 4px; }
        #ntuh-oph-header .ntuh-oph-hbtn {
            background: rgba(255,255,255,0.14); color: #eef4e8; border: 1px solid rgba(223,232,212,0.38); border-radius: 6px;
            padding: 4px 8px; font: 600 11px/1.3 "Segoe UI","Microsoft JhengHei",sans-serif;
            cursor: pointer; white-space: nowrap; transition: opacity 0.15s, background 0.15s;
        }
        #ntuh-oph-header .ntuh-oph-hbtn:hover { background: rgba(255,255,255,0.24); color: #fff; }
        #ntuh-oph-header .ntuh-oph-hbtn.active { background: #e3ecd9; border-color: #9db98a; color: #2c5f54; }
        #ntuh-oph-footer .ntuh-oph-hbtn {
            background: #fff; color: #2c5f54; border: 1px solid #b5c5af; border-radius: 6px;
            padding: 6px 10px; font: 600 12px/1.4 "Segoe UI","Microsoft JhengHei",sans-serif;
            cursor: pointer; white-space: nowrap; transition: opacity 0.15s, background 0.15s;
        }
        #ntuh-oph-footer .ntuh-oph-hbtn:hover { background: #f4f7f0; border-color: #2c5f54; }
        #ntuh-oph-footer .ntuh-oph-hbtn.active { background: #e3ecd9; border-color: #9db98a; color: #2c5f54; }
        #ntuh-oph-body {
            padding: 12px 14px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 10px;
            background: #fff;
        }
        #ntuh-oph-patient-bar {
            display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;
            padding: 8px 10px; border-radius: 6px; background: #f4f7f0; border: 1px solid #d8e2d2; font-size: 11px;
        }
        .ntuh-oph-badge-ok { color: #2c5f54; font-weight: 600; }
        .ntuh-oph-badge-err { color: #b02a2a; font-weight: 700; }
        .ntuh-oph-badge-warn { color: #9a5b13; font-weight: 600; }
        #ntuh-oph-pills { display: flex; flex-wrap: wrap; gap: 4px; }
        .ntuh-oph-pill {
            padding: 2px 8px; border-radius: 999px; font-size: 11px;
            background: #f4f7f0; border: 1px solid #d8e2d2; color: #5f6f57;
        }
        .ntuh-oph-pill.has { background: #e3ecd9; border-color: #9db98a; color: #2c5f54; font-weight: 600; }
        .ntuh-oph-card {
            background: #f4f7f0; border: 1px solid #d8e2d2; border-radius: 8px; padding: 9px 11px;
            display: flex; flex-direction: column; gap: 5px;
        }
        .ntuh-oph-card-hd {
            display: flex; align-items: center; justify-content: space-between; gap: 6px;
            font: 700 12px/1.3 "Segoe UI","Microsoft JhengHei",sans-serif; color: #2c5f54;
            border-bottom: 1px dashed #c8d6be; padding-bottom: 5px;
        }
        .ntuh-oph-row { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; border-bottom: 1px solid #e2eadb; }
        .ntuh-oph-row:last-child { border-bottom: 0; padding-bottom: 0; }
        .ntuh-oph-row-top { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .ntuh-oph-meta { color: #5f6f57; font-size: 11px; }
        .ntuh-oph-subhd { margin-top: 4px; border-top: 1px dashed #c8d6be; padding-top: 4px; color: #2c5f54; font-weight: 600; font-size: 11px; }
        .ntuh-oph-links { display: inline-flex; gap: 5px; align-items: center; flex-shrink: 0; }
        a.ntuh-oph-link, button.ntuh-oph-mini {
            color: #2c5f54; background: #fff; border: 1px solid #b5c5af; border-radius: 5px;
            padding: 2px 7px; font: 600 11px/1.3 "Segoe UI","Microsoft JhengHei",sans-serif;
            text-decoration: none; cursor: pointer; transition: opacity 0.15s, background 0.15s;
        }
        a.ntuh-oph-link:hover, button.ntuh-oph-mini:hover { background: #e3ecd9; border-color: #2c5f54; color: #2c5f54; }
        button.ntuh-oph-mini.accent { background: #2c5f54; border-color: #2c5f54; color: #fff; }
        button.ntuh-oph-mini.accent:hover { background: #2c5f54; color: #fff; opacity: 0.86; }
        button.ntuh-oph-mini:disabled { opacity: 0.45; cursor: not-allowed; }
        .ntuh-oph-pdf-box {
            margin-top: 3px; padding: 7px 9px; border-radius: 6px;
            background: #fff; border: 1px solid #d8e2d2; border-left: 3px solid #9db98a; color: #2b3a2b;
            font: 11px/1.5 'Consolas','Courier New','Microsoft JhengHei',monospace; white-space: pre-wrap; word-break: break-word;
        }
        .ntuh-oph-pdf-box.is-err { border-left-color: #e05c5c; background: #fdf2f2; color: #b02a2a; }
        .ntuh-oph-muted { color: #5f6f57; font-size: 11px; }
        .ntuh-oph-alert {
            padding: 7px 10px; border-radius: 6px; background: #fdf2f2; border: 1px solid #efc2c2;
            border-left: 3px solid #e05c5c; color: #b02a2a; font-size: 11px;
        }
        .ntuh-oph-alert.is-warn {
            background: #fff8eb; border-color: #ecd19e; border-left-color: #d98a2b; color: #8a5314;
        }
        details.ntuh-oph-details summary { cursor: pointer; color: #2c5f54; font-size: 11px; user-select: none; }
        #ntuh-oph-footer {
            padding: 10px 14px; background: #fff; border-top: 1px solid #d8e2d2;
            display: flex; flex-direction: column; gap: 7px; flex-shrink: 0;
        }
        .ntuh-oph-fbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        #ntuh-oph-copy-btn {
            flex: 1; padding: 7px 12px; border: 0; border-radius: 6px;
            background: #4a7cdc; color: #fff; font: 600 12px/1.4 "Segoe UI","Microsoft JhengHei",sans-serif;
            cursor: pointer; transition: opacity 0.15s;
        }
        #ntuh-oph-copy-btn:hover:not(:disabled) { opacity: 0.86; }
        #ntuh-oph-copy-btn:disabled, #ntuh-oph-append-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        #ntuh-oph-target-field {
            flex: 1; background: #fff; color: #2b3a2b; border: 1px solid #b5c5af;
            border-radius: 6px; padding: 5px 8px; font-size: 11px;
        }
        #ntuh-oph-target-field:focus { outline: 2px solid rgba(74,124,220,0.4); border-color: #4a7cdc; }
        #ntuh-oph-append-btn {
            padding: 6px 12px; border: 0; border-radius: 6px; background: #2c5f54;
            color: #fff; font: 600 12px/1.4 "Segoe UI","Microsoft JhengHei",sans-serif;
            cursor: pointer; white-space: nowrap; transition: opacity 0.15s;
        }
        #ntuh-oph-append-btn:hover:not(:disabled) { opacity: 0.86; }
        #ntuh-oph-status {
            padding: 6px 10px; border: 1px solid #d8e2d2; border-left: 3px solid #9db98a;
            border-radius: 6px; background: #fff; color: #5f6f57; font-size: 11px; line-height: 1.45;
        }
        #ntuh-oph-status:empty { display: none; }
        #ntuh-oph-status.ntuh-oph-badge-ok { border-left-color: #4caf7d; color: #2c5f54; }
        #ntuh-oph-status.ntuh-oph-badge-err { border-left-color: #e05c5c; color: #b02a2a; }
        #ntuh-oph-status.ntuh-oph-badge-warn { border-left-color: #d98a2b; color: #9a5b13; }
    `;

    function makeDraggable(panel, handle) {
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;
        handle.onmousedown = (e) => {
            if (e.target.closest('button')) return;
            const rect = panel.getBoundingClientRect();
            startX = e.clientX;
            startY = e.clientY;
            startLeft = rect.left;
            startTop = rect.top;
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.left = `${startLeft}px`;
            panel.style.top = `${startTop}px`;
            document.onmousemove = (ev) => {
                panel.style.left = `${startLeft + ev.clientX - startX}px`;
                panel.style.top = `${startTop + ev.clientY - startY}px`;
            };
            document.onmouseup = () => {
                document.onmousemove = null;
                document.onmouseup = null;
            };
        };
    }

    function renderVaIopSection(model, origin) {
        const ophReportUrl = model.ctx.chartNo
            ? `${origin}/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/OPHReport.aspx?SESSION=${encodeURIComponent(model.ctx.session)}&ChartNo=${encodeURIComponent(model.ctx.chartNo)}`
            : '';
        const vaOd = model.va?.od;
        const vaOs = model.va?.os;
        const iopOd = model.iop?.od;
        const iopOs = model.iop?.os;
        const SOURCE_LABELS = {
            OPHReport: '眼科登記系統',
            OPD: '門診病歷',
            Consult: '歷史照會',
            Admission: '住院紀錄',
        };
        const srcTags = [];
        for (const eye of [vaOd, vaOs, iopOd, iopOs]) {
            const label = eye?.source ? (SOURCE_LABELS[eye.source] || eye.source) : '';
            if (label && !srcTags.includes(label)) srcTags.push(label);
        }
        const sourceBadge = srcTags.join('＋');
        const past = model.pastHistory || { ophHxLine: '', pmhLine: '', allergyLine: '' };

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>👁️ 最後視力 / 眼壓 / Past Hx ${sourceBadge ? `<span class="ntuh-oph-meta">(${escapeHtml(sourceBadge)})</span>` : ''}</span>
                    ${ophReportUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(ophReportUrl)}" target="_blank" rel="noopener noreferrer">開眼報 ↗</a>` : ''}
                </div>
                <div class="ntuh-oph-row">
                    <div><b>${escapeHtml(formatVaSummaryLine(model.va))}</b></div>
                    <div><b>${escapeHtml(formatIopSummaryLine(model.iop))}</b></div>
                </div>
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-meta">Past History</div>
                    <div>${escapeHtml(past.ophHxLine)}</div>
                    <div>${escapeHtml(past.pmhLine)}</div>
                    <div>${escapeHtml(past.allergyLine)}</div>
                </div>
            </div>
        `;
    }

    function renderLocalFindingsSection(model, hasEditable) {
        const latest = model.localFindings?.latest;
        const snapshots = model.localFindings?.snapshots || [];
        if (!latest) {
            return `
                <div class="ntuh-oph-card">
                    <div class="ntuh-oph-card-hd"><span>🔬 Local Findings</span><span class="ntuh-oph-meta">無</span></div>
                    <div class="ntuh-oph-muted">門診、照會與住院紀錄中未擷取到眼科 Local Findings</div>
                </div>
            `;
        }
        const tag = [latest.date, latest.sourceLabel, latest.sourceDetail && latest.sourceDetail !== latest.date ? latest.sourceDetail : '']
            .filter(Boolean).join(' · ');
        const olderSnapshots = snapshots.slice(1);
        const olderHtml = olderSnapshots.length
            ? `<details class="ntuh-oph-details">
                <summary>其他來源 Local Findings（${olderSnapshots.length} 份）</summary>
                ${olderSnapshots.map((snap, idx) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span class="ntuh-oph-meta">${escapeHtml([snap.date, snap.sourceLabel].filter(Boolean).join(' · '))}</span>
                            <span class="ntuh-oph-links">
                                <button type="button" class="ntuh-oph-mini" data-copy-lf="${idx + 1}">📋 複製</button>
                                ${hasEditable ? `<button type="button" class="ntuh-oph-mini accent" data-import-lf="${idx + 1}">➕ 帶入</button>` : ''}
                            </span>
                        </div>
                        <div class="ntuh-oph-pdf-box">${escapeHtml(formatLocalFindingsLines(snap, false).join('\n'))}</div>
                    </div>
                `).join('')}
            </details>`
            : '';

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>🔬 Local Findings <span class="ntuh-oph-meta">(${escapeHtml(tag || '最新')})</span></span>
                    <span class="ntuh-oph-links">
                        <button type="button" class="ntuh-oph-mini" data-copy-lf="0">📋 複製</button>
                        ${hasEditable ? '<button type="button" class="ntuh-oph-mini accent" data-import-lf="0">➕ 帶入</button>' : ''}
                    </span>
                </div>
                <div class="ntuh-oph-pdf-box">${escapeHtml(formatLocalFindingsLines(latest, false).join('\n'))}</div>
                ${olderHtml}
            </div>
        `;
    }

    function renderPdfBlock(item, kind, idx) {
        if (item.pdfError) {
            return `<div class="ntuh-oph-pdf-box is-err">PDF 解析失敗：${escapeHtml(item.pdfError)}</div>`;
        }
        if (!item.pdfSummary) return '';
        const s = item.pdfSummary;
        const lines = kind === 'op'
            ? [
                s.surgeon ? `VS: ${s.surgeon}` : '',
                s.preOpDx ? `術前診斷: ${s.preOpDx}` : '',
                s.postOpDx ? `術後診斷: ${s.postOpDx}` : '',
                s.method ? `Method: ${s.method}` : '',
                s.findings ? `Findings: ${s.findings}` : '',
            ]
            : [
                s.requestDept ? `申請科部: ${s.requestDept}${s.consultType ? ' (' + s.consultType + ')' : ''}` : '',
                s.subject ? `主旨: ${s.subject}` : '',
                (s.condition || s.reply) ? `病情: ${s.condition || s.reply}` : '',
                s.diagnosis ? `診斷: ${s.diagnosis}` : '',
                s.suggestion ? `建議: ${s.suggestion}` : '',
            ];
        const content = lines.filter(Boolean).join('\n') || '（PDF 未擷取到對應欄位文字）';
        return `<div class="ntuh-oph-pdf-box" data-pdf-kind="${kind}" data-pdf-idx="${idx}">${escapeHtml(content)}</div>`;
    }

    function renderOpdSection(model) {
        const fc = model.firstClinics || {};
        const opds = model.opdVisits || [];
        const upcoming = model.upcomingOpdVisits || [];
        const older = model.olderOpdVisits || [];
        const { recentByDoctor, nextAppointments } = summarizeOpdByDoctor(opds, upcoming);

        const headerMeta = fc.hasHistory
            ? `終生 ${fc.totalVisits || '?'} 次 (${fc.firstDate || '?'} ～ ${fc.lastDate || '?'})`
            : (opds.length ? `近 4 年 ${opds.length} 次` : '無紀錄');

        let bodyHtml = '';
        if (recentByDoctor.length) {
            bodyHtml += `<div class="ntuh-oph-meta">各醫師最新診次（近 4 年共 ${opds.length} 次）</div>`;
            bodyHtml += recentByDoctor.map((v) => `
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-row-top">
                        <span><b>${escapeHtml(v.date)}</b> ${escapeHtml(formatDoctorTitle(v.doctor))}</span>
                        <span class="ntuh-oph-links">
                            ${v.htmlUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(v.htmlUrl)}" target="_blank" rel="noopener noreferrer">HTML ↗</a>` : ''}
                        </span>
                    </div>
                    ${v.dx ? `<div class="ntuh-oph-meta">${escapeHtml(v.dx)}</div>` : ''}
                </div>
            `).join('');
            if (opds.length > recentByDoctor.length) {
                bodyHtml += `<details class="ntuh-oph-details">
                    <summary>展開全部 4 年內門診（${opds.length} 筆）</summary>
                    ${opds.map((v) => `
                        <div class="ntuh-oph-row">
                            <div class="ntuh-oph-row-top">
                                <span>${escapeHtml(v.date)} ${escapeHtml(formatDoctorTitle(v.doctor))} ${v.dx ? `(${escapeHtml(v.dx)})` : ''}</span>
                                ${v.htmlUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(v.htmlUrl)}" target="_blank" rel="noopener noreferrer">HTML ↗</a>` : ''}
                            </div>
                        </div>
                    `).join('')}
                </details>`;
            }
        } else if (fc.hasHistory && older.length) {
            bodyHtml += `<div class="ntuh-oph-muted">近 4 年無眼科門診，可查 4 年以上門診（${older.length} 筆）：</div>`;
            bodyHtml += older.slice(0, 6).map((v) => `
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-row-top">
                        <span><b>${escapeHtml(v.date)}</b> ${escapeHtml(v.dx || '舊門診')}</span>
                        ${v.htmlUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(v.htmlUrl)}" target="_blank" rel="noopener noreferrer">HTML ↗</a>` : ''}
                    </div>
                </div>
            `).join('');
        } else if (!nextAppointments.length) {
            bodyHtml = '<div class="ntuh-oph-muted">查無眼科門診紀錄</div>';
        }

        if (nextAppointments.length) {
            bodyHtml += '<div class="ntuh-oph-subhd">預約門診（next）</div>';
            bodyHtml += nextAppointments.map((v) => `
                <div class="ntuh-oph-row">
                    <div><b>${escapeHtml(v.date)}</b> ${escapeHtml(formatDoctorTitle(v.doctor))}${v.dx ? ` <span class="ntuh-oph-meta">(${escapeHtml(v.dx)})</span>` : ''}</div>
                </div>
            `).join('');
        }

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>🏥 眼科門診與預約紀錄</span>
                    <span class="ntuh-oph-meta">${escapeHtml(headerMeta)}</span>
                </div>
                ${bodyHtml}
            </div>
        `;
    }

    function renderSurgerySection(model) {
        const merged = model.mergedOps || [];
        const emrOps = model.ophSurgeries || [];
        const others = model.otherSurgeries || [];
        const unclassifiedSps = model.unclassifiedSpOps || [];
        const combinedOtherCount = others.length + unclassifiedSps.length;

        const opRows = merged.length
            ? merged.map((op) => {
                const emrIdx = op.pdfUrl ? emrOps.findIndex((e) => e.pdfUrl === op.pdfUrl) : -1;
                const emrItem = emrIdx >= 0 ? emrOps[emrIdx] : null;
                return `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span>${op.exactDate ? `<b>${escapeHtml(op.exactDate)}</b> ` : ''}${escapeHtml(op.procedure || '手術紀錄')}</span>
                            <span class="ntuh-oph-links">
                                ${emrItem ? `<button type="button" class="ntuh-oph-mini" data-read-pdf="op" data-idx="${emrIdx}" ${emrItem.pdfLoading ? 'disabled' : ''}>${emrItem.pdfLoading ? '讀取中…' : (emrItem.pdfSummary ? '重讀' : '📄 讀摘要')}</button>` : ''}
                                ${op.pdfUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(op.pdfUrl)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>` : ''}
                            </span>
                        </div>
                        <div class="ntuh-oph-meta">來源：${escapeHtml(op.sourceLabel || '')}${op.doctor ? ` · ${escapeHtml(op.doctor)}` : ''}</div>
                        ${emrItem ? renderPdfBlock(emrItem, 'op', emrIdx) : ''}
                    </div>
                `;
            }).join('')
            : '<div class="ntuh-oph-muted">查無明確眼科手術或 s/p 紀錄</div>';

        const otherHtml = combinedOtherCount
            ? `<details class="ntuh-oph-details">
                <summary>其他科別／未分類手術（${combinedOtherCount} 筆，供核對）</summary>
                ${others.slice(0, 15).map((op) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span>${escapeHtml(op.date)} ${escapeHtml(op.procedure || '')}</span>
                            ${op.pdfUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(op.pdfUrl)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>` : ''}
                        </div>
                    </div>
                `).join('')}
                ${unclassifiedSps.slice(0, 15).map((sp) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span>${sp.exactDate ? `${escapeHtml(sp.exactDate)} ` : ''}${escapeHtml(sp.procedure || '')}</span>
                            <span class="ntuh-oph-meta">來源：${escapeHtml(sp.sourceLabel || '')}</span>
                        </div>
                    </div>
                `).join('')}
            </details>`
            : '';

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>🔪 眼科手術 / s/p 紀錄</span>
                    <span class="ntuh-oph-meta">去重後 ${merged.length} 筆</span>
                </div>
                ${opRows}
                ${otherHtml}
            </div>
        `;
    }

    function renderAdmissionAndConsultSection(model, hasEditable) {
        const ipds = model.admissions || [];
        const suspectedOlder = (model.olderAdmissions || []).filter((a) => a.suspectedOph);
        const otherOlder = (model.olderAdmissions || []).filter((a) => !a.suspectedOph);
        const consults = model.consults || [];

        const ipdHtml = (ipds.length || suspectedOlder.length)
            ? [
                ...ipds.map((a) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span><b>${escapeHtml(a.date)}${a.dischargeDate ? ' ~ ' + escapeHtml(a.dischargeDate) : ''}</b> ${escapeHtml(a.dept)} ${escapeHtml(a.doctor)}</span>
                            <span class="ntuh-oph-links">
                                ${a.dischargeHtmlUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(a.dischargeHtmlUrl)}" target="_blank" rel="noopener noreferrer">出摘 HTML ↗</a>` : ''}
                                ${a.admissionHtmlUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(a.admissionHtmlUrl)}" target="_blank" rel="noopener noreferrer">入院 HTML ↗</a>` : ''}
                            </span>
                        </div>
                        ${a.dischargeDiagnoses && a.dischargeDiagnoses.length
                            ? `<div class="ntuh-oph-pdf-box">${escapeHtml(a.dischargeDiagnoses.join('\n'))}</div>`
                            : (a.dx ? `<div class="ntuh-oph-meta">${escapeHtml(a.dx)}</div>` : '')}
                    </div>
                `),
                ...suspectedOlder.map((a) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span><b>${escapeHtml(a.date)}</b> <span class="ntuh-oph-badge-warn">[疑似眼科]</span> ${escapeHtml(a.label)}</span>
                            ${a.pdfUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(a.pdfUrl)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>` : ''}
                        </div>
                        <div class="ntuh-oph-meta">命中條件：${escapeHtml(a.suspectReason)}</div>
                    </div>
                `),
            ].join('')
            : '<div class="ntuh-oph-muted">查無眼科住院紀錄</div>';

        const olderNote = otherOlder.length
            ? `<details class="ntuh-oph-details">
                <summary>4 年以上未標科別住院（${otherOlder.length} 筆，供核對）</summary>
                ${otherOlder.slice(0, 10).map((a) => `
                    <div class="ntuh-oph-row">
                        <div class="ntuh-oph-row-top">
                            <span>${escapeHtml(a.date)} ${escapeHtml(a.label)}</span>
                            ${a.pdfUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(a.pdfUrl)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>` : ''}
                        </div>
                    </div>
                `).join('')}
            </details>`
            : '';

        const consultHtml = consults.length
            ? consults.map((c, idx) => `
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-row-top">
                        <span><b>${escapeHtml(c.date || '?')}</b> ${escapeHtml(c.dept)} ${c.contextLabel ? `<span class="ntuh-oph-meta">(${escapeHtml(c.contextLabel)})</span>` : ''}</span>
                        <span class="ntuh-oph-links">
                            ${c.pdfUrl ? `<button type="button" class="ntuh-oph-mini accent" data-import-consult="${idx}" ${c.pdfLoading ? 'disabled' : ''}>${hasEditable ? '📥 帶入' : '📋 帶入'}</button>` : ''}
                            ${c.pdfUrl ? `<button type="button" class="ntuh-oph-mini" data-read-pdf="consult" data-idx="${idx}" ${c.pdfLoading ? 'disabled' : ''}>${c.pdfLoading ? '讀取中…' : (c.pdfSummary ? '重讀' : '📄 讀摘要')}</button>` : ''}
                            ${c.pdfUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(c.pdfUrl)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>` : ''}
                        </span>
                    </div>
                    ${renderPdfBlock(c, 'consult', idx)}
                </div>
            `).join('')
            : '<div class="ntuh-oph-muted">查無歷史眼科照會紀錄</div>';

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>🛏️ 眼科住院紀錄</span>
                    <span class="ntuh-oph-meta">${ipds.length + suspectedOlder.length} 筆</span>
                </div>
                ${ipdHtml}
                ${olderNote}
            </div>
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>📩 歷史眼科照會紀錄</span>
                    <span class="ntuh-oph-meta">${consults.length} 筆</span>
                </div>
                ${consultHtml}
            </div>
        `;
    }

    function formatProgressNotePreview(note) {
        if (!note) return '';
        const papLines = [];
        if (note.pap?.problem) papLines.push(`Problem:\n${note.pap.problem}`);
        if (note.pap?.assessment) papLines.push(`Assessment:\n${note.pap.assessment}`);
        if (note.pap?.plan) papLines.push(`Plan:\n${note.pap.plan}`);
        return papLines.join('\n\n') || (note.text ? note.text.slice(0, 900) : '');
    }

    function renderProgressNoteSection(model, hasEditable) {
        const pn = model.progressNote;
        const isEr = Boolean(pn?.isEmergency || model.ctx?.patClass === 'E');
        const sectionTitle = isEr ? '📝 急診 Progress Note' : '📝 住院 Progress / Admission Note';
        const openLinkLabel = isEr ? '開急診 ProgressNote ↗' : '開住院 ProgressNote ↗';
        const emptyHint = isEr
            ? '本次急診尚無文字病程或需先登入急診系統（可點右上直接開頁）'
            : '本次就醫尚無住院病程或無法取得（非住院照會時屬正常）';
        if (!pn || !pn.available) {
            if (!pn || !pn.url) return '';
            const errSuffix = pn.error ? `（原因：${pn.error}）` : '';
            return `
                <div class="ntuh-oph-card">
                    <div class="ntuh-oph-card-hd">
                        <span>${escapeHtml(sectionTitle)}</span>
                        <a class="ntuh-oph-link" href="${escapeHtml(pn.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(openLinkLabel)}</a>
                    </div>
                    <div class="ntuh-oph-muted">${escapeHtml(emptyHint + errSuffix)}</div>
                </div>
            `;
        }

        const prog = pn.latestProgress;
        const adm = pn.admission;
        const nhiMed = pn.nhiMedNote;
        const otherNotes = Array.isArray(pn.otherNotes) ? pn.otherNotes : [];
        const partialErrors = Array.isArray(pn.partialErrors) ? pn.partialErrors : [];
        const progPreview = formatProgressNotePreview(prog);
        const hasProgOrAdm = Boolean(progPreview || adm?.text);
        const progLabel = [prog?.noteName || 'Progress', prog?.dateTime || prog?.date || '?'].filter(Boolean).join(' · ');
        const nhiMedLabel = nhiMed
            ? [nhiMed.noteName || '健保藥歷', nhiMed.dateTime || nhiMed.date || '?'].filter(Boolean).join(' · ')
            : '';
        const nhiOphLines = (Array.isArray(model.nhiOphMedLines) && model.nhiOphMedLines.length)
            ? model.nhiOphMedLines
            : formatOphMedScheduleLines(collectNhiOphMedRecords(nhiMed));
        const hasNhiMedOutput = Boolean(nhiOphLines.length || nhiMed?.text);

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>${escapeHtml(sectionTitle)}</span>
                    <span class="ntuh-oph-links">
                        ${hasProgOrAdm ? '<button type="button" class="ntuh-oph-mini" id="ntuh-oph-copy-pn-btn">📋 複製</button>' : ''}
                        ${(hasEditable && hasProgOrAdm) ? '<button type="button" class="ntuh-oph-mini accent" id="ntuh-oph-import-pn-btn">➕ 帶入</button>' : ''}
                        ${pn.url ? `<a class="ntuh-oph-link" href="${escapeHtml(pn.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(openLinkLabel)}</a>` : ''}
                    </span>
                </div>
                ${partialErrors.length ? `<div class="ntuh-oph-alert is-warn">部分病程讀取失敗：${escapeHtml(partialErrors.join('；'))}</div>` : ''}
                ${prog ? `
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-meta">最新紀錄（${escapeHtml(progLabel)}）</div>
                    ${progPreview
                        ? `<div class="ntuh-oph-pdf-box">${escapeHtml(progPreview.slice(0, 900))}</div>`
                        : (prog.error
                            ? `<div class="ntuh-oph-pdf-box is-err">讀取失敗：${escapeHtml(prog.error)}</div>`
                            : '<div class="ntuh-oph-muted">無 PAP 文字</div>')}
                    ${progPreview && prog.error ? `<div class="ntuh-oph-muted">部分讀取失敗：${escapeHtml(prog.error)}</div>` : ''}
                </div>` : ''}
                ${otherNotes.length ? `
                <details class="ntuh-oph-details">
                    <summary>較早病程紀錄（${otherNotes.length} 筆）</summary>
                    ${otherNotes.map((note) => {
                        const label = [note.noteName || note.noteType || 'Note', note.dateTime || note.date || '?'].filter(Boolean).join(' · ');
                        const preview = formatProgressNotePreview(note);
                        return `
                            <div class="ntuh-oph-row">
                                <div class="ntuh-oph-meta">${escapeHtml(label)}</div>
                                ${preview
                                    ? `<div class="ntuh-oph-pdf-box">${escapeHtml(preview.slice(0, 900))}</div>`
                                    : (note.error
                                        ? `<div class="ntuh-oph-pdf-box is-err">讀取失敗：${escapeHtml(note.error)}</div>`
                                        : '<div class="ntuh-oph-muted">無內容</div>')}
                                ${preview && note.error ? `<div class="ntuh-oph-muted">部分讀取失敗：${escapeHtml(note.error)}</div>` : ''}
                            </div>
                        `;
                    }).join('')}
                </details>` : ''}
                ${nhiMed ? `
                <div class="ntuh-oph-row">
                    <div class="ntuh-oph-row-top">
                        <span class="ntuh-oph-meta">💊 健保藥歷（${escapeHtml(nhiMedLabel)}）</span>
                        ${hasNhiMedOutput ? `
                        <span class="ntuh-oph-links">
                            <button type="button" class="ntuh-oph-mini" id="ntuh-oph-copy-nhimed-btn">📋 複製</button>
                            ${hasEditable ? '<button type="button" class="ntuh-oph-mini accent" id="ntuh-oph-import-nhimed-btn">➕ 帶入</button>' : ''}
                        </span>` : ''}
                    </div>
                    ${nhiOphLines.length
                        ? `<div class="ntuh-oph-pdf-box">${escapeHtml(nhiOphLines.join('\n'))}</div>
                           <details class="ntuh-oph-details">
                               <summary>查看原始健保藥歷全文</summary>
                               <div class="ntuh-oph-pdf-box">${escapeHtml(nhiMed.text.slice(0, 1200))}</div>
                           </details>`
                        : (nhiMed.text
                            ? `<div class="ntuh-oph-pdf-box">${escapeHtml(nhiMed.text.slice(0, 1200))}</div>`
                            : (nhiMed.error
                                ? `<div class="ntuh-oph-pdf-box is-err">讀取失敗：${escapeHtml(nhiMed.error)}</div>`
                                : '<div class="ntuh-oph-muted">無法直接讀取健保藥歷正文（可點右上開頁查看）</div>'))}
                </div>` : ''}
                ${adm ? `
                <details class="ntuh-oph-details">
                    <summary>Admission Note（${escapeHtml(adm.date || '?')}）</summary>
                    ${adm.text
                        ? `<div class="ntuh-oph-pdf-box">${escapeHtml(adm.text.slice(0, 1200))}</div>`
                        : (adm.error
                            ? `<div class="ntuh-oph-pdf-box is-err">讀取失敗：${escapeHtml(adm.error)}</div>`
                            : '<div class="ntuh-oph-pdf-box">（無內容）</div>')}
                </details>` : ''}
            </div>
        `;
    }

    function renderMedsSection(model, hasEditable) {
        const drops = model.eyeDrops || [];
        const nhiMed = model.progressNote?.nhiMedNote;
        const medLines = (Array.isArray(model.allOphMedLines) && model.allOphMedLines.length)
            ? model.allOphMedLines
            : formatOphMedScheduleLines([
                ...collectEmrOphMedRecords(drops),
                ...collectNhiOphMedRecords(nhiMed),
            ]);
        const dropsHtml = drops.length
            ? drops.map((d) => {
                const latest = d.entries[0];
                const meta = latest ? `${latest.date} · ${[latest.dose, latest.freq, latest.days].filter(Boolean).join(', ')}` : d.rawDetail;
                return `
                    <div class="ntuh-oph-row">
                        <div><b>${escapeHtml(d.name)}</b> ${d.route ? `<span class="ntuh-oph-badge-ok">[${escapeHtml(d.route)}]</span>` : ''} <span class="ntuh-oph-meta">(${escapeHtml(d.source)})</span></div>
                        <div class="ntuh-oph-meta">${escapeHtml(meta)}</div>
                    </div>
                `;
            }).join('')
            : '';
        const nhiMedHint = nhiMed
            ? `<div class="ntuh-oph-meta" style="margin-top:4px;">💊 Progress Note 已整合「${escapeHtml(nhiMed.noteName || '健保藥歷')}」（${escapeHtml(nhiMed.date || '?')}）眼科用藥</div>`
            : '';

        return `
            <div class="ntuh-oph-card">
                <div class="ntuh-oph-card-hd">
                    <span>💧 近期眼科用藥</span>
                    <span class="ntuh-oph-links">
                        ${medLines.length ? '<button type="button" class="ntuh-oph-mini" id="ntuh-oph-copy-meds-btn">📋 複製</button>' : ''}
                        ${(hasEditable && medLines.length) ? '<button type="button" class="ntuh-oph-mini accent" id="ntuh-oph-import-meds-btn">➕ 帶入</button>' : ''}
                        <span class="ntuh-oph-meta">整理 ${medLines.length} 行 / EMR ${drops.length} 筆</span>
                    </span>
                </div>
                ${medLines.length
                    ? `<div class="ntuh-oph-pdf-box">${escapeHtml(medLines.join('\n'))}</div>`
                    : '<div class="ntuh-oph-muted">近 6 個月門診／3 個月急診及健保藥歷無眼科用藥紀錄</div>'}
                ${drops.length ? `
                <details class="ntuh-oph-details">
                    <summary>展開院內處方明細（${drops.length} 筆）</summary>
                    ${dropsHtml}
                </details>` : ''}
                ${nhiMedHint}
            </div>
        `;
    }

    function mountUI() {
        if (document.getElementById('ntuh-oph-fab')) return;

        const style = document.createElement('style');
        style.id = 'ntuh-oph-style';
        style.textContent = PANEL_CSS;
        document.head.appendChild(style);

        const fab = document.createElement('button');
        fab.id = 'ntuh-oph-fab';
        fab.type = 'button';
        fab.textContent = '🐵 照會眼鏡猴';
        fab.title = '開啟眼科病史與 VA/IOP 查詢看板';
        document.body.appendChild(fab);

        const panel = document.createElement('div');
        panel.id = 'ntuh-oph-panel';
        panel.innerHTML = `
            <div id="ntuh-oph-header">
                <span id="ntuh-oph-title">🐵 照會眼鏡猴 <span class="ntuh-oph-version">v${VERSION}</span></span>
                <div id="ntuh-oph-header-actions">
                    <button type="button" id="ntuh-oph-pdfmode-btn" class="ntuh-oph-hbtn" title="切換手術／照會 PDF 讀取模式"></button>
                    <button type="button" id="ntuh-oph-refresh-btn" class="ntuh-oph-hbtn">🔄 重抓</button>
                    <button type="button" id="ntuh-oph-close-btn" class="ntuh-oph-hbtn" aria-label="關閉">✕</button>
                </div>
            </div>
            <div id="ntuh-oph-body">
                <div class="ntuh-oph-muted">點擊「照會眼鏡猴」開始查詢院內眼科紀錄…</div>
            </div>
            <div id="ntuh-oph-footer">
                <div class="ntuh-oph-fbar">
                    <button type="button" id="ntuh-oph-detail-btn" class="ntuh-oph-hbtn"></button>
                    <button type="button" id="ntuh-oph-copy-btn" disabled>📋 複製摘要</button>
                </div>
                <div id="ntuh-oph-edit-bar" class="ntuh-oph-fbar" style="display:none;">
                    <select id="ntuh-oph-target-field" aria-label="目標照會欄位"></select>
                    <button type="button" id="ntuh-oph-append-btn" disabled>➕ 附加到欄位</button>
                </div>
                <div id="ntuh-oph-status"></div>
            </div>
        `;
        document.body.appendChild(panel);
        makeDraggable(panel, panel.querySelector('#ntuh-oph-header'));

        const prefs = loadPrefs();
        const cache = new Map();
        let activeModel = null;
        let activeCacheKey = '';
        let savedScrollTop = 0;
        let isFetching = false;

        function makeCacheKey(ctx) {
            return `${normalizeChartNo(ctx?.chartNo)}|${ctx?.personId || ''}|${ctx?.accountIdse || ''}|${ctx?.notifyIdse || ''}`;
        }

        function isCurrentPageContext(expectedCtx) {
            if (!expectedCtx) return false;
            const liveCtx = extractPageContext(document, window.location);
            return makeCacheKey(liveCtx) === makeCacheKey(expectedCtx);
        }

        const bodyEl = panel.querySelector('#ntuh-oph-body');
        const statusEl = panel.querySelector('#ntuh-oph-status');
        const pdfModeBtn = panel.querySelector('#ntuh-oph-pdfmode-btn');
        const detailBtn = panel.querySelector('#ntuh-oph-detail-btn');
        const copyBtn = panel.querySelector('#ntuh-oph-copy-btn');
        const editBar = panel.querySelector('#ntuh-oph-edit-bar');
        const targetSelect = panel.querySelector('#ntuh-oph-target-field');
        const appendBtn = panel.querySelector('#ntuh-oph-append-btn');

        function setStatus(msg, cls = 'ntuh-oph-muted') {
            statusEl.className = cls;
            statusEl.textContent = msg;
        }

        function syncControlLabels() {
            pdfModeBtn.textContent = prefs.pdfMode === 'auto' ? 'PDF: 自動' : 'PDF: 按需';
            pdfModeBtn.classList.toggle('active', prefs.pdfMode === 'auto');
            detailBtn.textContent = prefs.detailMode === 'full' ? '摘要: 完整' : '摘要: 精簡';
            detailBtn.classList.toggle('active', prefs.detailMode === 'full');
        }

        function syncEditableBar() {
            const fields = getEditableFields(document);
            if (!fields.length) {
                editBar.style.display = 'none';
                appendBtn.disabled = true;
                return false;
            }
            const prev = targetSelect.value;
            targetSelect.innerHTML = fields.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.label)}</option>`).join('');
            if (prev && fields.some((f) => f.id === prev)) targetSelect.value = prev;
            editBar.style.display = 'flex';
            appendBtn.disabled = !activeModel;
            return true;
        }

        async function deliverText(text, successLabel, expectedCtx = null) {
            if (!text) return;
            const fields = getEditableFields(document);
            if (fields.length && targetSelect.value) {
                if (expectedCtx && !isCurrentPageContext(expectedCtx)) {
                    setStatus('⚠ 頁面病人或照會單已變更，已拒絕寫入表單', 'ntuh-oph-badge-err');
                    return;
                }
                const el = document.getElementById(targetSelect.value);
                if (appendToField(el, text)) {
                    const label = targetSelect.options[targetSelect.selectedIndex]?.textContent || targetSelect.value;
                    setStatus(`✓ 已附加${successLabel}至「${label}」（保留原內容）`, 'ntuh-oph-badge-ok');
                    return;
                }
            }
            try {
                await navigator.clipboard.writeText(text);
                setStatus(`✓ 已複製${successLabel}到剪貼簿`, 'ntuh-oph-badge-ok');
            } catch (err) {
                setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
            }
        }

        function renderModel(model, cacheKey) {
            activeModel = model;
            if (cacheKey !== undefined) activeCacheKey = cacheKey;
            copyBtn.disabled = !model;
            const hasEditable = syncEditableBar();
            if (!model) return;

            const b = model.ctx.banner || {};
            const pm = model.patientMeta || {};
            const patName = b.name || pm.name || '病人';
            const ageSex = formatAgeSex(b.age || pm.age || '', b.sex || pm.sex || '');
            const chartNo = model.ctx.chartNo || pm.chartNo || '無病歷號';
            const patHeader = [patName, ageSex, chartNo].filter(Boolean).join(' ');
            const emrHomeUrl = model.ctx.personId
                ? buildEmrTreeUrl(model.ctx.origin, model.ctx.session, model.ctx.personId, model.ctx.hosp)
                : '';

            const pills = [
                { label: `門診 ${model.opdVisits.length}`, has: model.opdVisits.length > 0 },
                { label: `預約 ${model.upcomingOpdVisits.length}`, has: model.upcomingOpdVisits.length > 0 },
                { label: `手術 ${model.mergedOps.length}`, has: model.mergedOps.length > 0 },
                { label: `住院 ${model.admissions.length + model.olderAdmissions.filter((a) => a.suspectedOph).length}`, has: model.admissions.length > 0 || model.olderAdmissions.some((a) => a.suspectedOph) },
                { label: `照會 ${model.consults.length}`, has: model.consults.length > 0 },
                { label: `Findings ${model.localFindings?.snapshots?.length || 0}`, has: (model.localFindings?.snapshots?.length || 0) > 0 },
                { label: `藥歷 ${model.progressNote?.nhiMedNote ? 1 : 0}`, has: Boolean(model.progressNote?.nhiMedNote) },
                { label: `眼藥 ${model.eyeDrops.length}`, has: model.eyeDrops.length > 0 },
            ];

            bodyEl.innerHTML = `
                <div id="ntuh-oph-patient-bar">
                    <div>
                        <b>${escapeHtml(patHeader)}</b>
                        ${model.identityWarnings.length
                            ? '<div class="ntuh-oph-badge-err">⚠ 部分來源身分不符，已拒用</div>'
                            : '<div class="ntuh-oph-badge-ok">✓ 病人身分核對一致</div>'}
                    </div>
                    ${emrHomeUrl ? `<a class="ntuh-oph-link" href="${escapeHtml(emrHomeUrl)}" target="_blank" rel="noopener noreferrer">開 EMR ↗</a>` : ''}
                </div>
                <div id="ntuh-oph-pills">
                    ${pills.map((p) => `<span class="ntuh-oph-pill ${p.has ? 'has' : ''}">${escapeHtml(p.label)}</span>`).join('')}
                </div>
                ${isStaleSharedLibs
                    ? `<div class="ntuh-oph-alert is-warn">偵測到舊版共用模組（目前 NTUHEmr v${escapeHtml(NTUHEmr.VERSION || '?')} / NTUHOph v${escapeHtml(NTUHOph.VERSION || '?')}，需 1.4.0+）：預約門診、出院診斷、急診病程、健保藥歷與統一眼科用藥整理需先將 <code>scripts/lib/ntuh-emr.js</code> 與 <code>scripts/lib/oph-clinical.js</code> 推送至 GitHub <code>main</code> 並更新 Tampermonkey 外部資源。</div>`
                    : ''}
                ${model.identityWarnings.length ? `<div class="ntuh-oph-alert">${model.identityWarnings.map(escapeHtml).join('<br>')}</div>` : ''}
                ${model.errors.length ? `<div class="ntuh-oph-alert is-warn">${model.errors.map(escapeHtml).join('<br>')}</div>` : ''}
                ${renderVaIopSection(model, model.ctx.origin)}
                ${renderLocalFindingsSection(model, hasEditable)}
                ${renderOpdSection(model)}
                ${renderSurgerySection(model)}
                ${renderAdmissionAndConsultSection(model, hasEditable)}
                ${renderProgressNoteSection(model, hasEditable)}
                ${renderMedsSection(model, hasEditable)}
            `;
        }

        async function readPdfItem(model, kind, idx) {
            const list = kind === 'op' ? model.ophSurgeries : model.consults;
            const item = list[idx];
            if (!item || !item.pdfUrl || item.pdfLoading) return false;
            if (!isCurrentPageContext(model.ctx)) {
                setStatus('⚠ 頁面病人或照會單已變更，已取消讀取 PDF', 'ntuh-oph-badge-warn');
                return false;
            }
            item.pdfLoading = true;
            item.pdfError = '';
            renderModel(model);
            try {
                const text = await fetchPdfText(item.pdfUrl);
                if (activeModel !== model || !isCurrentPageContext(model.ctx)) {
                    setStatus('⚠ 頁面病人或照會單已變更，已捨棄過期 PDF 結果', 'ntuh-oph-badge-warn');
                    return false;
                }
                item.pdfSummary = kind === 'op' ? parseSurgeryPdfText(text) : parseConsultPdfText(text);
                recomputeDerivedClinicalData(model);
                setStatus('✓ PDF 摘要讀取完成', 'ntuh-oph-badge-ok');
                return true;
            } catch (err) {
                item.pdfError = err?.message || String(err);
                if (activeModel === model && isCurrentPageContext(model.ctx)) {
                    setStatus(`⚠ PDF 讀取失敗：${item.pdfError}`, 'ntuh-oph-badge-warn');
                }
                return false;
            } finally {
                item.pdfLoading = false;
                if (activeModel === model && isCurrentPageContext(model.ctx)) renderModel(model);
            }
        }

        async function runAutoPdf(model) {
            if (prefs.pdfMode !== 'auto') return;
            const tasks = [
                ...model.consults.slice(0, AUTO_PDF_LIMIT).map((item, idx) => ({ item, kind: 'consult', idx })),
                ...model.ophSurgeries.slice(0, AUTO_PDF_LIMIT).map((item, idx) => ({ item, kind: 'op', idx })),
            ].filter((t) => t.item.pdfUrl && !t.item.pdfSummary && !t.item.pdfLoading);
            if (!tasks.length) return;
            setStatus(`⏳ 自動解析最新 ${tasks.length} 份 PDF 摘要中…`, 'ntuh-oph-badge-warn');
            const queue = tasks.slice();
            const worker = async () => {
                while (queue.length) {
                    const next = queue.shift();
                    if (!next || activeModel !== model || !isCurrentPageContext(model.ctx)) return;
                    await readPdfItem(model, next.kind, next.idx);
                }
            };
            await Promise.all([worker(), worker()]);
        }

        async function loadData(forceRefresh = false) {
            if (isFetching) return;
            const ctx = extractPageContext(document, window.location);
            const cacheKey = makeCacheKey(ctx);
            if (!forceRefresh && cache.has(cacheKey)) {
                const cached = cache.get(cacheKey);
                if (!isCurrentPageContext(cached.ctx)) return;
                renderModel(cached, cacheKey);
                setStatus('✓ 已從暫存載入（同分頁）', 'ntuh-oph-badge-ok');
                runAutoPdf(cached);
                return;
            }
            isFetching = true;
            copyBtn.disabled = true;
            appendBtn.disabled = true;
            bodyEl.innerHTML = '<div class="ntuh-oph-muted">⏳ 正在同源直抓眼科登記系統、EMR 與 Progress Note…</div>';
            setStatus('⏳ 讀取中…', 'ntuh-oph-badge-warn');
            try {
                const t0 = nowMs();
                const model = await loadPatientOphData(ctx);
                if (!isCurrentPageContext(ctx)) {
                    setStatus('⚠ 頁面病人或照會單已變更，已捨棄過期查詢結果', 'ntuh-oph-badge-warn');
                    return;
                }
                cache.set(cacheKey, model);
                renderModel(model, cacheKey);
                const secs = ((nowMs() - t0) / 1000).toFixed(2);
                setStatus(`✓ 完成（${secs}s）`, 'ntuh-oph-badge-ok');
                runAutoPdf(model);
            } catch (err) {
                console.error(LOG, err);
                if (isCurrentPageContext(ctx)) {
                    bodyEl.innerHTML = `<div class="ntuh-oph-alert">讀取失敗：${escapeHtml(err?.message || String(err))}</div>`;
                    setStatus(`✗ ${err?.message || err}`, 'ntuh-oph-badge-err');
                }
            } finally {
                isFetching = false;
            }
        }

        syncControlLabels();
        syncEditableBar();

        fab.addEventListener('click', () => {
            fab.style.display = 'none';
            panel.style.display = 'flex';
            syncEditableBar();
            if (isFetching) return;
            const ctx = extractPageContext(document, window.location);
            const cacheKey = makeCacheKey(ctx);
            if (activeModel && activeCacheKey === cacheKey) {
                bodyEl.scrollTop = savedScrollTop;
                return;
            }
            loadData(false);
        });

        panel.querySelector('#ntuh-oph-close-btn').addEventListener('click', (e) => {
            e.preventDefault();
            savedScrollTop = bodyEl.scrollTop || 0;
            panel.style.display = 'none';
            fab.style.display = 'flex';
        });

        panel.querySelector('#ntuh-oph-refresh-btn').addEventListener('click', () => {
            loadData(true);
        });

        pdfModeBtn.addEventListener('click', () => {
            prefs.pdfMode = prefs.pdfMode === 'auto' ? 'ondemand' : 'auto';
            savePrefs(prefs);
            syncControlLabels();
            setStatus(`PDF 模式已切換為：${prefs.pdfMode === 'auto' ? '自動解析最新 2 筆' : '按需點擊讀取'}`, 'ntuh-oph-badge-ok');
            if (prefs.pdfMode === 'auto' && activeModel) runAutoPdf(activeModel);
        });

        detailBtn.addEventListener('click', () => {
            prefs.detailMode = prefs.detailMode === 'full' ? 'brief' : 'full';
            savePrefs(prefs);
            syncControlLabels();
            setStatus(`摘要模式已切換為：${prefs.detailMode === 'full' ? '完整' : '精簡'}`, 'ntuh-oph-badge-ok');
        });

        bodyEl.addEventListener('click', async (e) => {
            if (!activeModel) return;

            const readBtn = e.target.closest('button[data-read-pdf]');
            if (readBtn) {
                const kind = readBtn.getAttribute('data-read-pdf');
                const idx = Number(readBtn.getAttribute('data-idx'));
                readPdfItem(activeModel, kind, idx);
                return;
            }

            const importConsultBtn = e.target.closest('button[data-import-consult]');
            if (importConsultBtn) {
                const idx = Number(importConsultBtn.getAttribute('data-import-consult'));
                const sourceModel = activeModel;
                const sourceCtx = sourceModel.ctx;
                const consult = sourceModel.consults[idx];
                if (!consult) return;
                if (!isCurrentPageContext(sourceCtx)) {
                    setStatus('⚠ 頁面病人或照會單已變更，已拒絕寫入表單', 'ntuh-oph-badge-err');
                    return;
                }
                if (!consult.pdfSummary) {
                    const ok = await readPdfItem(sourceModel, 'consult', idx);
                    if (!ok) return;
                }
                if (activeModel !== sourceModel || !isCurrentPageContext(sourceCtx)) {
                    setStatus('⚠ 頁面病人或照會單已變更，已拒絕寫入過期照會', 'ntuh-oph-badge-err');
                    return;
                }
                const res = importConsultToFields(consult, document);
                if (res.mode === 'mapped') {
                    setStatus(`✓ 已將 ${consult.date || ''} 歷史照會分別帶入：${res.filledLabels.join('、')}（保留原內容）`, 'ntuh-oph-badge-ok');
                } else {
                    await deliverText(formatConsultImportText(consult), `${consult.date || ''} 歷史照會`, sourceCtx);
                }
                return;
            }

            const copyLfBtn = e.target.closest('button[data-copy-lf]');
            if (copyLfBtn) {
                const idx = Number(copyLfBtn.getAttribute('data-copy-lf'));
                const snap = activeModel.localFindings?.snapshots?.[idx];
                if (!snap) return;
                const text = formatLocalFindingsLines(snap, true).join('\n');
                try {
                    await navigator.clipboard.writeText(text);
                    setStatus('✓ 已複製 Local Findings', 'ntuh-oph-badge-ok');
                } catch (err) {
                    setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
                }
                return;
            }

            const importLfBtn = e.target.closest('button[data-import-lf]');
            if (importLfBtn) {
                const idx = Number(importLfBtn.getAttribute('data-import-lf'));
                const snap = activeModel.localFindings?.snapshots?.[idx];
                if (!snap) return;
                await deliverText(formatLocalFindingsLines(snap, true).join('\n'), 'Local Findings', activeModel.ctx);
                return;
            }

            if (e.target.closest('#ntuh-oph-copy-pn-btn')) {
                const text = formatProgressNoteSummaryText(activeModel.progressNote);
                if (!text) return;
                try {
                    await navigator.clipboard.writeText(text);
                    setStatus('✓ 已複製 Progress Note 摘要', 'ntuh-oph-badge-ok');
                } catch (err) {
                    setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
                }
                return;
            }

            if (e.target.closest('#ntuh-oph-import-pn-btn')) {
                const text = formatProgressNoteSummaryText(activeModel.progressNote);
                await deliverText(text, 'Progress Note', activeModel.ctx);
                return;
            }

            if (e.target.closest('#ntuh-oph-copy-nhimed-btn')) {
                const text = (Array.isArray(activeModel.nhiOphMedLines) && activeModel.nhiOphMedLines.length)
                    ? activeModel.nhiOphMedLines.join('\n')
                    : formatNhiMedNoteText(activeModel.progressNote);
                if (!text) return;
                try {
                    await navigator.clipboard.writeText(text);
                    setStatus('✓ 已複製健保眼科藥歷', 'ntuh-oph-badge-ok');
                } catch (err) {
                    setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
                }
                return;
            }

            if (e.target.closest('#ntuh-oph-import-nhimed-btn')) {
                const text = (Array.isArray(activeModel.nhiOphMedLines) && activeModel.nhiOphMedLines.length)
                    ? activeModel.nhiOphMedLines.join('\n')
                    : formatNhiMedNoteText(activeModel.progressNote);
                await deliverText(text, '健保眼科藥歷', activeModel.ctx);
                return;
            }

            if (e.target.closest('#ntuh-oph-copy-meds-btn')) {
                const text = Array.isArray(activeModel.allOphMedLines) ? activeModel.allOphMedLines.join('\n') : '';
                if (!text) return;
                try {
                    await navigator.clipboard.writeText(text);
                    setStatus('✓ 已複製眼科用藥整理', 'ntuh-oph-badge-ok');
                } catch (err) {
                    setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
                }
                return;
            }

            if (e.target.closest('#ntuh-oph-import-meds-btn')) {
                const text = Array.isArray(activeModel.allOphMedLines) ? activeModel.allOphMedLines.join('\n') : '';
                await deliverText(text, '眼科用藥整理', activeModel.ctx);
            }
        });

        copyBtn.addEventListener('click', async () => {
            if (!activeModel) return;
            const text = formatSummaryText(activeModel, prefs.detailMode);
            try {
                await navigator.clipboard.writeText(text);
                setStatus(`✓ 已複製${prefs.detailMode === 'full' ? '完整' : '精簡'}摘要到剪貼簿`, 'ntuh-oph-badge-ok');
            } catch (err) {
                setStatus(`⚠ 複製失敗：${err?.message || err}`, 'ntuh-oph-badge-warn');
            }
        });

        appendBtn.addEventListener('click', () => {
            if (!activeModel) return;
            if (!isCurrentPageContext(activeModel.ctx)) {
                setStatus('⚠ 頁面病人或照會單已變更，已拒絕寫入表單', 'ntuh-oph-badge-err');
                return;
            }
            const targetId = targetSelect.value;
            const el = document.getElementById(targetId);
            const text = formatSummaryText(activeModel, prefs.detailMode);
            if (appendToField(el, text)) {
                const label = targetSelect.options[targetSelect.selectedIndex]?.textContent || targetId;
                setStatus(`✓ 已附加至「${label}」（保留原內容）`, 'ntuh-oph-badge-ok');
            } else {
                setStatus('⚠ 找不到可寫入的目標欄位（可能為唯讀模式）', 'ntuh-oph-badge-warn');
            }
        });
    }

    function shouldBootOnPage(loc = window.location) {
        const search = loc?.search || '';
        const pathname = loc?.pathname || '';
        if (qGet(search, 'ntuh_token')) return false;
        return /\/NotifyOtherDoctor\.aspx$/i.test(pathname);
    }

    function init() {
        if (!shouldBootOnPage(window.location)) return;
        mountUI();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
