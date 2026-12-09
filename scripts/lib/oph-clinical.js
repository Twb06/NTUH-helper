// ==============================================================
// NTUH 眼科臨床共用層（OPH Domain Layer）
// --------------------------------------------------------------
// 依賴 scripts/lib/ntuh-emr.js（以及選用的 ntuh-asmx.js）。
// 涵蓋：
//   1. 眼科登記系統（OPHReport.aspx/QueryOPHReport）VA / IOP 查詢與解析
//   2. 門診 Objective VA / IOP 備援與眼藥水側別補齊
//   3. 眼科 EMR TreeView / 初診總覽 / 簡明病歷過濾與手術/住院交叉分類
//   4. 多來源 s/p 手術擷取與嚴格 YYYY/MM/DD 去重
//   5. 眼科 Past Hx 標準範本、Local Findings 擷取與純文字摘要格式化
//   6. 一站式載入病人眼科資料 loadPatientOphData(ctx)
//
// 用法（Tampermonkey）：
//   // @require https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-asmx.js
//   // @require https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-emr.js
//   // @require https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/oph-clinical.js
//   之後用全域的 NTUHOph；node 測試則 require('./oph-clinical.js')。
// ==============================================================

/* global module, require */
(function (root) {
    'use strict';

    if (typeof module === 'undefined' && root.NTUHOph) return;

    const emr = root.NTUHEmr || (typeof require === 'function' ? (() => {
        try { return require('./ntuh-emr.js'); } catch { return null; }
    })() : null);

    if (!emr) {
        throw new Error('NTUHOph 需要先載入 NTUHEmr (scripts/lib/ntuh-emr.js)');
    }

    function getAsmx() {
        if (root.NTUHAsmx) return root.NTUHAsmx;
        if (typeof require === 'function') {
            try { return require('./ntuh-asmx.js'); } catch { return null; }
        }
        return null;
    }

    const {
        nowMs,
        cleanText,
        normalizeDateStr,
        extractDateFromText,
        compactDateStr,
        dateDiffDays,
        normalizeChartNo,
        formatDoctorTitle,
        formatAgeSex,
        buildPlaceHolderUrl,
        buildEmrTreeUrl,
        unwrapAspNetJson,
        verifyIdentityMatch,
        parseEmrTreeHtml,
        parseFirstClinicsHtml,
        parseBriefMedicalRecordHtml,
        parseFutureScheduleHtml,
        extractDischargeDiagnosesFromText,
        parseDischargeSummaryHtml,
        parseOpdNoteHtml: parseBaseOpdNoteHtml,
        parseSimpleNoteBodyText,
        formatConsultImportText: formatBaseConsultImportText,
        formatProgressNoteSummaryText,
        parseNhiMedNoteText: parseBaseNhiMedNoteText,
        fetchWithTimeout,
        fetchProgressNoteInfo,
    } = emr;

    const parseNhiMedNoteText = typeof parseBaseNhiMedNoteText === 'function' ? parseBaseNhiMedNoteText : () => [];

    const VERSION = '1.4.0';
    const OPH_REPORT_YEARS = 5;
    const MAX_OPD_FALLBACK_FETCH = 5;
    const MAX_OPD_DOCTOR_FETCH = 5;

    const OPH_SURGERY_KEYWORDS_RE = new RegExp(
        '(?:Phaco(?:emulsification)?|Cataract|\\bIOL\\b|\\bPCIOL\\b|\\bACIOL\\b|ECCE|ICCE|'
        + 'Vitrectomy|\\bPPV\\b|Scleral\\s*buckle|Trabeculectomy|Trabeculotomy|Goniotomy|'
        + 'Tube\\s*shunt|Ahmed\\s*valve|\\bPKP\\b|DALK|DSAEK|DMEK|Keratoplasty|Pterygium|'
        + 'Strabismus|Rc\\s*\\+\\s*Rs|Recession|Resection|Blepharoplasty|Ptosis|Levator|'
        + 'Frontalis\\s*sling|\\bDCR\\b|Dacryocystorhinostomy|Intravitreal|\\bIVI\\b|Anti-?VEGF|'
        + 'Lucentis|Eylea|Avastin|Vabysmo|Panretinal\\s*photocoagulation|\\bPRP\\b|'
        + '(?:Retinal|Argon|YAG|SLT|ALT|Panretinal|Macular|Focal|Grid|Iris|Eye)\\s*Laser|'
        + 'Laser\\s*(?:retinopexy|iridotomy|trabeculoplasty|photocoagulation|capsulotomy)|'
        + 'YAG\\s*capsulotomy|\\bLPI\\b|\\bTSCPC\\b|\\bLASIK\\b|\\bPRK\\b|\\bSMILE\\b|\\bCXL\\b|\\bAGV\\b|'
        + 'Enucleation|Evisceration|Exenteration|Cornea|Conjunctiv|Retina|Ocular|Ophthalm|'
        + 'Glaucoma|Chalazion|Hordeolum|Entropion|Ectropion|Trichiasis|Symblepharon|'
        + 'Canthoplasty|Punctoplasty|Orbitotomy|Lacrimal|Iridectomy|Cyclophotocoagulation|\\bCPC\\b|'
        + '(?:^|[\\s(,/])(?:od|os|ou)(?:$|[\\s),/])|'
        + '白內障|人工水晶體|水晶體|玻璃體|視網膜|黃斑部|角膜|結膜|青光眼|斜視|眼瞼|睫毛|'
        + '淚囊|淚管|鼻淚管|眼球|眼窩|翼狀贅片|霰粒腫|麥粒腫|眼內注[射藥]|視神經)',
        'i'
    );

    const OPH_MED_NAME_RE = /(?:^(?:自費\s*)?眼(?:\s|\d|%)|Eye\s*(?:Drops?|Oint(?:ment)?|Gel|Lot(?:ion)?s?)|Oph(?:thalmic)?\s*(?:Susp(?:ension)?|Sol(?:ution|n)?|Oint(?:ment)?|Gel|Emulsion|Drops?)|眼藥水|眼藥膏|點眼液|眼用凝膠|眼用)/i;
    const OPH_DEPT_RE = /眼科/;
    const OPH_WARD_RE = /^12A/i;

    const STANDARD_PMH_ORDER = ['HTN', 'DM', 'asthma', 'CAD', 'G6PDD'];
    const STANDARD_PMH_CANONICAL = {
        htn: 'HTN',
        dm: 'DM',
        asthma: 'asthma',
        cad: 'CAD',
        g6pdd: 'G6PDD',
        g6pd: 'G6PDD',
    };

    const LOCAL_FINDING_DEFS = [
        { key: 'Pupil', re: /^(?:Pupils?)\s*[:：]\s*(.*)$/i },
        { key: 'Eyelid', re: /^(?:Eyelids?|Lids?)\s*[:：]\s*(.*)$/i },
        { key: 'Conjunctiva', re: /^(?:Conjunctiva|Conj\.?)\s*[:：]\s*(.*)$/i },
        { key: 'Cornea', re: /^(?:Cornea)\s*[:：]\s*(.*)$/i },
        { key: 'Anterior chamber', re: /^(?:Anterior\s*chamber|A\/?C)\s*[:：]\s*(.*)$/i },
        { key: 'Iris', re: /^(?:Iris)\s*[:：]\s*(.*)$/i },
        { key: 'Gonioscopy', re: /^(?:Gonioscopy|Gonio\.?)\s*[:：]\s*(.*)$/i },
        { key: 'Lens', re: /^(?:Lens)\s*[:：]\s*(.*)$/i },
        { key: 'Vitreous', re: /^(?:Vitreous|Vit\.?)\s*[:：]\s*(.*)$/i },
        { key: 'Fundus', re: /^(?:Fundus)\s*[:：]\s*(.*)$/i },
    ];
    const STRICT_OPH_FINDING_KEYS = new Set([
        'Eyelid', 'Conjunctiva', 'Cornea', 'Anterior chamber',
        'Iris', 'Gonioscopy', 'Lens', 'Vitreous', 'Fundus',
    ]);
    const LOCAL_FINDING_EN_STOP_RE = /^(?:(?:(?:Corrected\s+)?V\.?A\.?|BCVA|CVA|IOP|NCT|GAT|iCare|Tp|Oph\s*Hx|Past\s*(?:Medical\s*)?(?:History|Hx)|PMH|Allerg(?:y|ies)|Impression|Diagnosis|Dx|Assessment|Plan|Suggestion|Recommendation|F\/U|Follow[\s-]*up|Subject|Object|CC|PI|OCT|AS-OCT|VF|B-?scan|FA|ICGA|Pachymetry|Topography|Specular|Biometry|A-?scan|Axial\s*length|AxL|ERG|VEP|EOM|CVF|Ishihara|RAPD|Hertel|Schirmer|TBUT)(?:\s*[:：]|\b)|(?:Imp|Rec|Comment|Note|Summary|Color)\s*[:：])/i;
    const LOCAL_FINDING_ZH_STOP_RE = /^(?:(?:建議(?:事項)?|臨床診斷|診斷|臆斷|主訴|現病史|過去病史|過敏|處置|計畫|治療計畫|檢查|檢驗|影像|備註|說明)(?:\s*[:：]|$)|(?:回覆者|確認者|確認日期)(?:\s*[:：]?))/;
    const LOCAL_FINDING_STRUCT_STOP_RE = /^(?:【\d{6,8}】|\[[^\]]+\]|={3,}|-{3,}|#{1,2}\s*\d*[.)]?|\d+[.)、]\s+)/;
    const LOCAL_FINDING_EYE_CONT_RE = /^(?:\(\s*(?:od|os|ou|re|le|be)\s*\)|(?:od|os|ou|re|le|be|right\s+eye|left\s+eye|both\s+eyes?)\s*[:：])/i;
    const LOCAL_FINDING_SUBKEY_ALLOW_RE = /^(?:disc|optic\s*disc|macula|fovea|retina|vessels?|periphery|cup|cupping|cdr|c\/d|a\/v|r\/o|s\/p|ac|kp|cell|flare|spks?|ulcer|stroma|endothelium|cataract|iol|pco|pc|pvd)\s*[:：]/i;
    const LOCAL_FINDING_UNKNOWN_KEY_RE = /^(?:[A-Za-z][A-Za-z0-9\s/-]{1,24}|[\u4e00-\u9fff]{2,8})\s*[:：]/;

    function isLocalFindingStopLine(stripped) {
        if (LOCAL_FINDING_EN_STOP_RE.test(stripped)
            || LOCAL_FINDING_ZH_STOP_RE.test(stripped)
            || LOCAL_FINDING_STRUCT_STOP_RE.test(stripped)) {
            return true;
        }
        if (LOCAL_FINDING_EYE_CONT_RE.test(stripped) || LOCAL_FINDING_SUBKEY_ALLOW_RE.test(stripped)) {
            return false;
        }
        return LOCAL_FINDING_UNKNOWN_KEY_RE.test(stripped);
    }

    // ═════════════════════════════════════════════
    // 1. 眼科 EMR 篩選包裝與醫師末診/預約彙整
    // ═════════════════════════════════════════════

    function isOphMedication(name, detail) {
        return OPH_MED_NAME_RE.test(name) || /\bgtt\b/i.test(detail);
    }

    function parseOphEmrTreeHtml(html, origin, session, personId, defaultHosp = 'T0', todayOverride = '') {
        return parseEmrTreeHtml(html, origin, session, personId, defaultHosp, todayOverride, { deptRe: OPH_DEPT_RE });
    }

    function parseOphFirstClinicsHtml(html) {
        return parseFirstClinicsHtml(html, { deptRe: OPH_DEPT_RE });
    }

    function parseOphBriefMedicalRecordHtml(html) {
        const raw = parseBriefMedicalRecordHtml(html, { drugFilter: isOphMedication });
        return {
            identity: raw.identity,
            allergies: raw.allergies,
            eyeDrops: raw.meds,
            surgeries: raw.surgeries,
            admissions: raw.admissions,
            nursingHistoryText: raw.nursingHistoryText,
        };
    }

    function parseOphFutureScheduleHtml(html) {
        return parseFutureScheduleHtml(html, { deptRe: OPH_DEPT_RE });
    }

    function summarizeOpdByDoctor(opdVisits = [], upcomingOpdVisits = []) {
        const recentByDoctor = [];
        const seenDoctors = new Set();
        const sortedCompleted = opdVisits.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        for (const visit of sortedCompleted) {
            const docKey = cleanText(visit.doctor).replace(/^Dr\.?\s*/i, '');
            if (docKey) {
                if (seenDoctors.has(docKey)) continue;
                seenDoctors.add(docKey);
            }
            recentByDoctor.push(visit);
        }

        const nextAppointments = [];
        const seenNext = new Set();
        const sortedUpcoming = upcomingOpdVisits.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
        for (const visit of sortedUpcoming) {
            const docKey = cleanText(visit.doctor).replace(/^Dr\.?\s*/i, '');
            const key = `${visit.date}|${docKey}`;
            if (seenNext.has(key)) continue;
            seenNext.add(key);
            nextAppointments.push(visit);
        }

        return { recentByDoctor, nextAppointments };
    }

    // ═════════════════════════════════════════════
    // 2. 手術／住院交叉分類與 s/p 多來源整合去重
    // ═════════════════════════════════════════════

    function classifySurgeries(treeSurgeries, briefSurgeries, opdVisits, admissions) {
        const ophDoctors = new Set(
            [...opdVisits, ...admissions]
                .map((x) => cleanText(x.doctor))
                .filter((d) => d && d.length >= 2)
        );
        const ophDates = [
            ...opdVisits.map((v) => v.date),
            ...admissions.map((a) => a.date),
        ].filter(Boolean);

        const merged = (treeSurgeries || []).map((s) => ({ ...s }));
        for (const bs of briefSurgeries || []) {
            const head = bs.procedure.slice(0, 18).toLowerCase();
            const match = merged.find((ms) => ms.date === bs.date
                && (!ms.procedure || !head || ms.procedure.toLowerCase().includes(head) || head.includes(ms.procedure.slice(0, 18).toLowerCase())));
            if (match) {
                if (bs.procedure.length > (match.procedure || '').length) match.procedure = bs.procedure;
                if (!match.doctor && bs.doctor) match.doctor = bs.doctor;
            } else {
                merged.push({ ...bs, emrIdse: '', pdfUrl: '' });
            }
        }

        const ophSurgeries = [];
        const otherSurgeries = [];
        for (const op of merged) {
            const byKeyword = OPH_SURGERY_KEYWORDS_RE.test(op.procedure || '');
            const byDoctor = !!(op.doctor && ophDoctors.has(cleanText(op.doctor)));
            const byDate = ophDates.some((d) => dateDiffDays(op.date, d) <= 1)
                || admissions.some((a) => a.date && a.dischargeDate && op.date && op.date >= a.date && op.date <= a.dischargeDate);
            if (byKeyword || byDoctor || byDate) {
                const reason = [byKeyword ? '術式關鍵字' : '', byDate ? '眼科就診同日' : '', byDoctor ? '眼科醫師' : ''].filter(Boolean).join('＋');
                ophSurgeries.push({ ...op, matchReason: reason });
            } else {
                otherSurgeries.push(op);
            }
        }

        ophSurgeries.sort((a, b) => b.date.localeCompare(a.date));
        otherSurgeries.sort((a, b) => b.date.localeCompare(a.date));
        return { ophSurgeries, otherSurgeries };
    }

    function enrichAdmissions(treeAdmissions, briefAdmissions, olderAdmissions, opdVisits, ophSurgeries) {
        const enriched = (treeAdmissions || []).map((adm) => {
            const match = (briefAdmissions || []).find((b) => OPH_DEPT_RE.test(b.dept) && b.admitDate === adm.date);
            return {
                ...adm,
                dischargeDate: match ? match.dischargeDate : (adm.dischargeDate || ''),
                dx: match && match.dx ? match.dx : adm.dx,
            };
        });
        for (const b of briefAdmissions || []) {
            if (!OPH_DEPT_RE.test(b.dept)) continue;
            if (!enriched.some((a) => a.date === b.admitDate)) {
                enriched.push({
                    date: b.admitDate,
                    dischargeDate: b.dischargeDate,
                    dept: b.dept,
                    doctor: '',
                    dx: b.dx,
                    accountIdse: '',
                    hosp: '',
                    dischargeHtmlUrl: '',
                    admissionHtmlUrl: '',
                });
            }
        }
        enriched.sort((a, b) => b.date.localeCompare(a.date));

        const ophDoctors = new Set(
            [...opdVisits, ...enriched]
                .map((x) => cleanText(x.doctor))
                .filter((d) => d && d.length >= 2)
        );
        const flaggedOlder = (olderAdmissions || []).map((adm) => {
            const label = adm.label || '';
            const tokens = label.split(/\s+/).filter(Boolean);
            const ward = tokens.find((t) => OPH_WARD_RE.test(t)) || '';
            const reasons = [];
            if (OPH_DEPT_RE.test(label)) reasons.push('科別');
            if (ward) reasons.push(`病房 ${ward}`);
            if ([...ophDoctors].some((docName) => label.includes(docName))) reasons.push('眼科醫師');
            if (ophSurgeries.some((op) => dateDiffDays(op.date, adm.date) <= 1)) reasons.push('眼科手術同日');
            return {
                ...adm,
                ward,
                suspectedOph: reasons.length > 0,
                suspectReason: reasons.join('＋'),
            };
        });

        return { admissions: enriched, olderAdmissions: flaggedOlder };
    }

    function isOphOpProcedure(text) {
        return OPH_SURGERY_KEYWORDS_RE.test(String(text || ''));
    }

    function extractStatusPostOps(text, sourceLabel, priority = 4, sourceKey = '', options = {}) {
        const ophOnly = Boolean(options && options.ophOnly);
        const out = [];
        const lines = String(text || '').replace(/\r/g, '').split('\n');
        const seenWithinSource = new Set();

        for (const rawLine of lines) {
            const stripped = rawLine.replace(/^\s*(?:>>|[.\-*•‧·#]+|\d+[.)、])\s*/, '').trim();
            if (!stripped) continue;
            if (!/\b(?:s\/p|status\s+post)\b/i.test(stripped)) continue;
            if (/\b(?:no|without|denied?|deny)\s+(?:s\/p|status\s+post)\b/i.test(stripped)) continue;
            if (/\b(?:s\/p|status\s+post)\s*\(\s*-\s*\)/i.test(stripped)) continue;

            const spMatch = stripped.match(/\b(?:s\/p|status\s+post)\b/i);
            const afterSp = spMatch ? stripped.slice(spMatch.index) : '';
            const exactDate = (afterSp ? extractDateFromText(afterSp) : '') || extractDateFromText(stripped);

            let displayText = stripped;
            const prefixLead = stripped.match(/^(?:PI|診斷|Diagnosis|Assessment|Problem|Impression|History|Hx)\s*[:：]\s*(.+)$/i);
            if (prefixLead) {
                const spIdx = prefixLead[1].search(/\b(?:s\/p|status\s+post)\b/i);
                if (spIdx >= 0) {
                    displayText = prefixLead[1].slice(spIdx).trim();
                }
            } else {
                const leadDate = stripped.match(/^(?:【\d{6,8}】|(?:19|20)\d{2}[/\-.]\d{1,2}[/\-.]\d{1,2}|(?:19|20)\d{2}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|(?:19|20)\d{4,6})\s+(.+)$/);
                if (leadDate) {
                    const spIdx = leadDate[1].search(/\b(?:s\/p|status\s+post)\b/i);
                    if (spIdx >= 0) {
                        displayText = leadDate[1].slice(spIdx).trim();
                    }
                } else if (!/^(?:s\/p|status\s+post)\b/i.test(stripped)) {
                    const spIdx = stripped.search(/\b(?:s\/p|status\s+post)\b/i);
                    if (spIdx > 0) {
                        displayText = stripped.slice(spIdx).trim();
                    }
                }
            }
            displayText = cleanText(displayText);
            if (!displayText || displayText.length < 5) continue;

            const isOph = isOphOpProcedure(displayText);
            if (ophOnly && !isOph) continue;

            const dedupeInDoc = `${exactDate}|${displayText.toLowerCase()}`;
            if (seenWithinSource.has(dedupeInDoc)) continue;
            seenWithinSource.add(dedupeInDoc);

            out.push({
                exactDate,
                procedure: displayText,
                sourceLabel,
                priority,
                sourceKey: sourceKey || sourceLabel,
                isOph,
            });
        }
        return out;
    }

    function extractOpLaterality(text) {
        const s = String(text || '');
        const hasOd = /\b(?:od|re|right\s+eye)\b|右眼/i.test(s);
        const hasOs = /\b(?:os|le|left\s+eye)\b|左眼/i.test(s);
        const hasOu = /\b(?:ou|be|both\s+eyes?|bilateral)\b|雙眼/i.test(s);
        if (hasOu || (hasOd && hasOs)) return 'OU';
        if (hasOd) return 'OD';
        if (hasOs) return 'OS';
        return '';
    }

    function opLateralityConflicts(a, b) {
        const latA = extractOpLaterality(a?.procedure);
        const latB = extractOpLaterality(b?.procedure);
        return (latA === 'OD' && latB === 'OS') || (latA === 'OS' && latB === 'OD');
    }

    const OP_KEYWORD_STOPWORDS = new Set([
        'status', 'post', 'oph', 'op', 'sx', 'sp', 's', 'operation', 'procedure', 'surgery',
        'with', 'and', 'the', 'for', 'eye', 'left', 'right', 'bilateral', 'od', 'os', 'ou', 're', 'le', 'be',
    ]);

    const OP_PROCEDURE_GROUPS = [
        /(?:phaco(?:emulsification)?|cataract|\biol\b|\bpciol\b|\baciol\b|ecce|icce|白內障|人工水晶體)/i,
        /(?:vitrectomy|\bppv\b|玻璃體切除)/i,
        /(?:intravitreal|\bivi\b|anti-?vegf|lucentis|eylea|avastin|vabysmo|眼內注[射藥])/i,
        /(?:trabeculectomy|trabeculotomy|goniotomy|tube\s*shunt|ahmed\s*valve|\bagv\b|青光眼)/i,
        /(?:\bpkp\b|dalk|dsaek|dmek|keratoplasty|角膜移植)/i,
        /(?:pterygium|翼狀贅片)/i,
        /(?:panretinal\s*photocoagulation|\bprp\b|retinal\s*laser|laser\s*(?:retinopexy|photocoagulation))/i,
        /(?:yag\s*capsulotomy|laser\s*capsulotomy)/i,
        /(?:\blpi\b|iridotomy|iridectomy)/i,
        /(?:ptosis|levator|frontalis\s*sling|眼瞼下垂)/i,
        /(?:\bdcr\b|dacryocystorhinostomy|鼻淚管)/i,
        /(?:strabismus|rc\s*\+\s*rs|recession|resection|斜視)/i,
        /(?:scleral\s*buckle|鞏膜扣壓)/i,
        /(?:chalazion|hordeolum|霰粒腫|麥粒腫)/i,
        /(?:blepharoplasty|entropion|ectropion|trichiasis|眼瞼)/i,
    ];

    function hasOpKeywordOverlap(procA, procB) {
        const tokens = (txt) => new Set(
            String(txt || '')
                .toLowerCase()
                .split(/[^a-z0-9\u4e00-\u9fff]+/)
                .filter((t) => t.length >= 2 && !OP_KEYWORD_STOPWORDS.has(t))
        );
        const a = tokens(procA);
        const b = tokens(procB);
        for (const tok of a) {
            if (b.has(tok)) return true;
        }
        return false;
    }

    function isSameOpProcedure(procA, procB) {
        if (hasOpKeywordOverlap(procA, procB)) return true;
        const a = String(procA || '');
        const b = String(procB || '');
        return OP_PROCEDURE_GROUPS.some((re) => re.test(a) && re.test(b));
    }

    function mergeOpRecord(prev, item) {
        const takeItem = item.priority < prev.priority
            || (item.priority === prev.priority && item.procedure.length > prev.procedure.length);
        const winner = takeItem ? item : prev;
        const other = takeItem ? prev : item;
        return {
            ...winner,
            emrIdse: winner.emrIdse || other.emrIdse || '',
            pdfUrl: winner.pdfUrl || other.pdfUrl || '',
            pdfSummary: winner.pdfSummary || other.pdfSummary || null,
            doctor: winner.doctor || other.doctor || '',
        };
    }

    function mergeAndDedupeOps(ophSurgeries = [], extraMentions = []) {
        const datedByDate = new Map();
        const undated = [];
        const undatedSourceKeys = new Set();

        const candidates = [
            ...ophSurgeries.map((op) => ({
                exactDate: normalizeDateStr(op.date || ''),
                emrIdse: op.emrIdse || '',
                procedure: cleanText(op.procedure || 'OPH surgery'),
                doctor: op.doctor || '',
                pdfUrl: op.pdfUrl || '',
                pdfSummary: op.pdfSummary || null,
                sourceLabel: op.pdfUrl ? '手術紀錄' : '手術史',
                priority: op.pdfUrl ? 1 : 2,
                sourceKey: op.emrIdse || `${op.date}|${op.procedure}`,
            })),
            ...extraMentions.map((m) => ({
                exactDate: normalizeDateStr(m.exactDate || ''),
                emrIdse: '',
                procedure: cleanText(m.procedure || ''),
                doctor: '',
                pdfUrl: '',
                pdfSummary: null,
                sourceLabel: m.sourceLabel || '病歷紀錄',
                priority: Number(m.priority || 4),
                sourceKey: m.sourceKey || m.sourceLabel || 'note',
            })),
        ];

        for (const item of candidates) {
            if (!item.procedure) continue;
            if (item.exactDate) {
                if (!datedByDate.has(item.exactDate)) datedByDate.set(item.exactDate, []);
                const bucket = datedByDate.get(item.exactDate);
                let matchIdx = -1;
                if (item.emrIdse) {
                    matchIdx = bucket.findIndex((p) => p.emrIdse && p.emrIdse === item.emrIdse);
                } else {
                    const identified = bucket
                        .map((p, idx) => ({ p, idx }))
                        .filter(({ p }) => Boolean(p.emrIdse) && !opLateralityConflicts(p, item) && isSameOpProcedure(p.procedure, item.procedure));
                    if (identified.length > 0) {
                        matchIdx = identified[0].idx;
                    } else {
                        matchIdx = bucket.findIndex((p) => !p.emrIdse && !opLateralityConflicts(p, item) && isSameOpProcedure(p.procedure, item.procedure));
                    }
                }
                if (matchIdx >= 0) {
                    bucket[matchIdx] = mergeOpRecord(bucket[matchIdx], item);
                } else {
                    bucket.push(item);
                }
            } else {
                // 無完整 YYYY/MM/DD 者：跨來源保留重複，僅擋同一來源物件內的完全相同行
                const sameSourceKey = `${item.sourceKey}::${item.procedure.toLowerCase()}`;
                if (undatedSourceKeys.has(sameSourceKey)) continue;
                undatedSourceKeys.add(sameSourceKey);
                undated.push(item);
            }
        }

        const dated = [...datedByDate.values()]
            .flat()
            .sort((a, b) => b.exactDate.localeCompare(a.exactDate) || String(b.emrIdse || '').localeCompare(String(a.emrIdse || '')));
        return [...dated, ...undated];
    }

    // ═════════════════════════════════════════════
    // 3. OPHReport.aspx/QueryOPHReport 與門診 VA/IOP 備援
    // ═════════════════════════════════════════════

    function isValidClinicalValue(raw) {
        const s = cleanText(raw);
        if (!s) return false;
        return !/^(?:na|n\/a|none|null|err|-+|—+)$/i.test(s);
    }

    function formatEyeRefraction(eye) {
        if (!eye) return '';
        const sph = isValidClinicalValue(eye.sphere) ? cleanText(eye.sphere) : '';
        const cyl = isValidClinicalValue(eye.cylinder) ? cleanText(eye.cylinder) : '';
        const axis = isValidClinicalValue(eye.axis) ? cleanText(eye.axis).replace(/°$/, '') : '';
        if (!sph && !cyl) return '';
        if (!cyl) {
            if (/^(?:plano|0(?:\.00)?|[+-]0(?:\.00)?)$/i.test(sph)) return 'plano';
            return /\bDS\b/i.test(sph) ? sph : `${sph} DS`;
        }
        if (axis) return `${sph || '0.00'} / ${cyl} x ${axis}°`;
        return `${sph || '0.00'} / ${cyl}`;
    }

    function parseOphReportJson(rawWrapper, expectedChartNo) {
        const data = unwrapAspNetJson(rawWrapper);
        if (!data || typeof data !== 'object' || !data.sections) {
            throw new Error('OPHReport 回傳格式不符');
        }
        const meta = data.meta || {};
        if (expectedChartNo && meta.chartNo && normalizeChartNo(meta.chartNo) !== normalizeChartNo(expectedChartNo)) {
            throw new Error(`OPHReport 病歷號不符（期望 ${expectedChartNo}，實得 ${meta.chartNo}）`);
        }

        const sections = data.sections || {};
        const visions = Array.isArray(sections.vision) ? sections.vision.slice() : [];
        const iops = Array.isArray(sections.iop) ? sections.iop.slice() : [];

        visions.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        iops.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

        const va = { od: null, os: null };
        for (const row of visions) {
            const date = normalizeDateStr(String(row.date || '').slice(0, 10));
            const mode = cleanText(row.mode || 'VA');
            const note = cleanText(row.note || '');
            if (!va.od && row.od && isValidClinicalValue(row.od.acuity)) {
                va.od = {
                    date,
                    rawDateTime: row.date || '',
                    mode,
                    acuity: cleanText(row.od.acuity),
                    refraction: formatEyeRefraction(row.od),
                    note,
                    source: 'OPHReport',
                };
            }
            if (!va.os && row.os && isValidClinicalValue(row.os.acuity)) {
                va.os = {
                    date,
                    rawDateTime: row.date || '',
                    mode,
                    acuity: cleanText(row.os.acuity),
                    refraction: formatEyeRefraction(row.os),
                    note,
                    source: 'OPHReport',
                };
            }
            if (va.od && va.os) break;
        }

        const iop = { od: null, os: null };
        for (const row of iops) {
            const date = normalizeDateStr(String(row.date || '').slice(0, 10));
            const method = cleanText(row.method || 'IOP');
            const note = cleanText(row.note || '');
            if (!iop.od && isValidClinicalValue(row.od)) {
                iop.od = {
                    date,
                    rawDateTime: row.date || '',
                    method,
                    value: cleanText(row.od).replace(/\s*mmHg$/i, ''),
                    note,
                    source: 'OPHReport',
                };
            }
            if (!iop.os && isValidClinicalValue(row.os)) {
                iop.os = {
                    date,
                    rawDateTime: row.date || '',
                    method,
                    value: cleanText(row.os).replace(/\s*mmHg$/i, ''),
                    note,
                    source: 'OPHReport',
                };
            }
            if (iop.od && iop.os) break;
        }

        return {
            meta: {
                chartNo: meta.chartNo || '',
                name: cleanText(meta.patientName || ''),
                dob: normalizeDateStr(meta.birthDate || ''),
            },
            va,
            iop,
        };
    }

    function ophDateRange(yearsBack = OPH_REPORT_YEARS) {
        const end = new Date(nowMs());
        const start = new Date(end.getTime());
        start.setFullYear(start.getFullYear() - yearsBack);
        const fmt = (d) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
        return { dateFrom: fmt(start), dateTo: fmt(end) };
    }

    async function queryOphReport(ctx) {
        const endpoint = `${ctx.origin}/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/OPHReport.aspx/QueryOPHReport`;
        const { dateFrom, dateTo } = ophDateRange(OPH_REPORT_YEARS);
        const body = { chartNo: ctx.chartNo, dateFrom, dateTo };
        const asmx = getAsmx();
        const callOnce = async () => {
            if (asmx && typeof asmx.call === 'function') {
                try {
                    const data = await asmx.call({
                        url: endpoint,
                        body,
                        headers: { Accept: '*/*' },
                        timeoutMs: emr.FETCH_TIMEOUT_MS,
                    });
                    return parseOphReportJson(data, ctx.chartNo);
                } catch (err) {
                    if (err && err.name === 'AbortError') throw new Error('請求逾時');
                    throw err;
                }
            }
            const res = await fetchWithTimeout(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Accept': '*/*',
                },
                body: JSON.stringify(body),
            });
            return parseOphReportJson(await res.json(), ctx.chartNo);
        };
        try {
            return await callOnce();
        } catch (firstErr) {
            if (/病歷號不符/.test(firstErr.message)) throw firstErr;
            const warmUrl = `${ctx.origin}/WebApplication/OtherIndependentProj/PatientBasicInfoEdit/OPHReport.aspx?SESSION=${encodeURIComponent(ctx.session)}&ChartNo=${encodeURIComponent(ctx.chartNo)}`;
            await fetchWithTimeout(warmUrl, { method: 'GET' });
            return await callOnce();
        }
    }

    function splitVaEyeSegment(rawSeg) {
        let seg = cleanText(rawSeg).replace(/^[:：=\s]+/, '').replace(/[;,]+$/, '').trim();
        let note = '';
        const noteMatch = seg.match(/\(\s*註\s*[:：]\s*([^)]*)\)\s*$/);
        if (noteMatch) {
            note = cleanText(noteMatch[1]);
            seg = seg.slice(0, noteMatch.index).trim();
        }
        if (!isValidClinicalValue(seg)) return null;

        const sep = seg.match(/\s+x\s+/i);
        let acuity = seg;
        let refraction = '';
        if (sep && sep.index !== undefined) {
            acuity = cleanText(seg.slice(0, sep.index));
            refraction = cleanText(seg.slice(sep.index + sep[0].length));
        }
        if (!isValidClinicalValue(acuity)) return null;
        return { acuity, refraction, note };
    }

    function stripLeadingClinicalDate(line, fallbackDate) {
        const m = line.match(/^(?:【(\d{6,8})】|((?:19|20)\d{2}(?:[/\-.]\d{1,2}[/\-.]\d{1,2}|\d{4})))\s+(.+)$/);
        if (m) {
            const rawDate = m[1] || m[2] || '';
            const norm = normalizeDateStr(rawDate);
            if (norm) return { date: norm, rest: m[3].trim() };
        }
        const bracketOnly = line.match(/^【(\d{6,8})】\s*(.+)$/);
        if (bracketOnly) {
            return { date: normalizeDateStr(bracketOnly[1]) || fallbackDate, rest: bracketOnly[2].trim() };
        }
        return { date: fallbackDate, rest: line };
    }

    function parseVaLine(line, fallbackDate, order = 0) {
        const cleaned = cleanText(line)
            .replace(/^(?:[.\-*•‧·#]+|\d+[.)、])\s*/, '')
            .replace(/^Last\s+(?=(?:【|(?:19|20)\d{2}|Corrected|Best|Uncorrected|BCVA|CCVA|SCVA|NCVA|UCVA|CVA|V\.?A\.?))/i, '');
        const { date, rest } = stripLeadingClinicalDate(cleaned, fallbackDate);
        const m = rest.match(/^(?:(?:Best\s+)?Corrected\s+|Uncorrected\s+)?(BCVA|CCVA|SCVA|NCVA|UCVA|CVA|V\.?A\.?)\s*[:：]\s*(.+)$/i);
        if (!m) return null;
        const mode = m[1].replace(/\./g, '').toUpperCase();
        const body = m[2].trim();
        const eyeRegex = /(?:\(\s*(od|os)\s*\)|\b(od|os)\b(?=\s*[:：]?\s*(?:[0-9]|CF|HM|LP|NLP|NA|PH|\+|-)))/gi;
        const matches = [...body.matchAll(eyeRegex)];
        if (matches.length) {
            const result = { date, mode, order, od: null, os: null };
            for (let i = 0; i < matches.length; i += 1) {
                const eyeKey = (matches[i][1] || matches[i][2]).toLowerCase();
                const start = matches[i].index + matches[i][0].length;
                const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
                const parsed = splitVaEyeSegment(body.slice(start, end));
                if (parsed) result[eyeKey] = parsed;
            }
            return (result.od || result.os) ? result : null;
        }

        if (/^(?:20|6)\s*\/\s*(?:[5-9]|[1-9]\d{1,2})\b/.test(body)) return null;
        const slashMatch = body.match(/^([0-9]+(?:\.[0-9]+)?(?:\s*\([^)]*\))?|CF(?:\s*\/?\s*\d+\s*cm)?|HM|LP|NLP|NA|N\/A)\s*\/\s*([0-9]+(?:\.[0-9]+)?(?:\s*\([^)]*\))?|CF(?:\s*\/?\s*\d+\s*cm)?|HM|LP|NLP|NA|N\/A)(?:\s|$)/i);
        if (!slashMatch) return null;
        const od = splitVaEyeSegment(slashMatch[1]);
        const os = splitVaEyeSegment(slashMatch[2]);
        return (od || os) ? { date, mode, order, od, os } : null;
    }

    const IOP_HEADER_RE = /^(?:(?:Recheck(?:ed)?\s+)?IOP\s*\((?!\s*(?:od|os|ou)\s*\))([^)]+)\)\s*[:：]?|(?:Recheck(?:ed)?\s+)?IOP(?:\s+by\s+([A-Za-z0-9-]+))?(?:\s+after\s+[^:：]+)?\s*[:：]|(?:Recheck(?:ed)?\s+)?IOP(?=\s+(?:\d|\(\s*(?:od|os)\s*\)|\b(?:od|os)\b|NA\b|N\/A\b|ERR\b))|(Tp|NCT|GAT|AT|iCare|Tono-?Pen|Pneumo)\s*[:：])\s*(.+)$/i;

    function parseIopLine(line, fallbackDate, order = 0) {
        const cleaned = cleanText(line)
            .replace(/^(?:[.\-*•‧·#]+|\d+[.)、])\s*/, '')
            .replace(/^Last\s+(?=(?:【|(?:19|20)\d{2}|Recheck(?:ed)?\s+IOP|IOP|NCT|GAT|AT|iCare|Tono|Pneumo|Tp))/i, '');
        const { date, rest } = stripLeadingClinicalDate(cleaned, fallbackDate);
        const m = rest.match(IOP_HEADER_RE);
        if (!m) return null;

        const method = cleanText(m[1] || m[2] || m[3] || 'IOP');
        const body = m[4].trim();
        const slashMatch = body.match(/^(\d+(?:\.\d+)?|NA|N\/A|ERR)\s*\/\s*(\d+(?:\.\d+)?|NA|N\/A|ERR)(?:\s*mmHg)?(?:\s|$)/i);
        if (slashMatch) {
            const od = isValidClinicalValue(slashMatch[1]) ? { value: slashMatch[1], note: '' } : null;
            const os = isValidClinicalValue(slashMatch[2]) ? { value: slashMatch[2], note: '' } : null;
            return (od || os) ? { date, method, order, od, os } : null;
        }

        const eyeRegex = /(?:\(\s*(od|os)\s*\)|\b(od|os)\b(?=\s*[:：]?\s*(?:\d|NA|ERR)))/gi;
        const matches = [...body.matchAll(eyeRegex)];
        if (!matches.length) return null;

        const result = { date, method, order, od: null, os: null };
        for (let i = 0; i < matches.length; i += 1) {
            const eyeKey = (matches[i][1] || matches[i][2]).toLowerCase();
            const start = matches[i].index + matches[i][0].length;
            const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
            const rawVal = cleanText(body.slice(start, end)).replace(/\s*mmHg$/i, '').replace(/^[:：\s]+/, '');
            const numMatch = rawVal.match(/^(\d+(?:\.\d+)?)/);
            if (numMatch && isValidClinicalValue(numMatch[1])) {
                result[eyeKey] = { value: numMatch[1], note: '' };
            }
        }
        return (result.od || result.os) ? result : null;
    }

    function extractVaIopFromText(text, fallbackDate = '') {
        const vaEntries = [];
        const iopEntries = [];
        const lines = String(text || '').replace(/\r/g, '').split('\n');
        lines.forEach((rawLine, idx) => {
            const line = cleanText(rawLine);
            if (!line) return;
            const va = parseVaLine(line, fallbackDate, idx);
            if (va) vaEntries.push(va);
            const iop = parseIopLine(line, fallbackDate, idx);
            if (iop) iopEntries.push(iop);
        });
        vaEntries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);
        iopEntries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);
        return { vaEntries, iopEntries };
    }

    const VA_IOP_SOURCE_PRIORITY = { OPHReport: 1, OPD: 2, Consult: 3, Admission: 4 };

    function pickBestEyeCandidate(candidates) {
        if (!candidates.length) return null;
        const sorted = candidates.slice().sort((a, b) => {
            const da = a.date || '';
            const db = b.date || '';
            if (da !== db) {
                if (!da) return 1;
                if (!db) return -1;
                return db.localeCompare(da);
            }
            const pa = a.priority || 9;
            const pb = b.priority || 9;
            if (pa !== pb) return pa - pb;
            if (Boolean(a.hasRefraction) !== Boolean(b.hasRefraction)) {
                return a.hasRefraction ? -1 : 1;
            }
            return (b.order || 0) - (a.order || 0);
        });
        return sorted[0]?.entry || null;
    }

    function selectLatestVaIop(ophReportVa, ophReportIop, extraSources = []) {
        const vaOd = [];
        const vaOs = [];
        const iopOd = [];
        const iopOs = [];

        const addEye = (list, eye, defaultSource) => {
            if (!eye) return;
            const source = eye.source || defaultSource;
            list.push({
                date: eye.date || '',
                priority: VA_IOP_SOURCE_PRIORITY[source] || 9,
                order: 0,
                hasRefraction: Boolean(eye.refraction),
                entry: { ...eye, source },
            });
        };

        addEye(vaOd, ophReportVa?.od, 'OPHReport');
        addEye(vaOs, ophReportVa?.os, 'OPHReport');
        addEye(iopOd, ophReportIop?.od, 'OPHReport');
        addEye(iopOs, ophReportIop?.os, 'OPHReport');

        for (const src of extraSources || []) {
            const sourceLabel = src.sourceLabel || 'OPD';
            const priority = Number(src.priority || VA_IOP_SOURCE_PRIORITY[sourceLabel] || 5);
            for (const entry of src.vaEntries || []) {
                if (entry.od) {
                    vaOd.push({
                        date: entry.date || '',
                        priority,
                        order: entry.order || 0,
                        hasRefraction: Boolean(entry.od.refraction),
                        entry: {
                            date: entry.date || '',
                            mode: entry.mode,
                            acuity: entry.od.acuity,
                            refraction: entry.od.refraction,
                            note: entry.od.note,
                            source: sourceLabel,
                        },
                    });
                }
                if (entry.os) {
                    vaOs.push({
                        date: entry.date || '',
                        priority,
                        order: entry.order || 0,
                        hasRefraction: Boolean(entry.os.refraction),
                        entry: {
                            date: entry.date || '',
                            mode: entry.mode,
                            acuity: entry.os.acuity,
                            refraction: entry.os.refraction,
                            note: entry.os.note,
                            source: sourceLabel,
                        },
                    });
                }
            }
            for (const entry of src.iopEntries || []) {
                if (entry.od) {
                    iopOd.push({
                        date: entry.date || '',
                        priority,
                        order: entry.order || 0,
                        hasRefraction: false,
                        entry: {
                            date: entry.date || '',
                            method: entry.method,
                            value: entry.od.value,
                            note: entry.od.note,
                            source: sourceLabel,
                        },
                    });
                }
                if (entry.os) {
                    iopOs.push({
                        date: entry.date || '',
                        priority,
                        order: entry.order || 0,
                        hasRefraction: false,
                        entry: {
                            date: entry.date || '',
                            method: entry.method,
                            value: entry.os.value,
                            note: entry.os.note,
                            source: sourceLabel,
                        },
                    });
                }
            }
        }

        return {
            va: { od: pickBestEyeCandidate(vaOd), os: pickBestEyeCandidate(vaOs) },
            iop: { od: pickBestEyeCandidate(iopOd), os: pickBestEyeCandidate(iopOs) },
        };
    }

    function parseOpdNoteHtml(html) {
        const base = parseBaseOpdNoteHtml(html);
        const visitDate = base.meta.visitDate;
        const vaEntries = [];
        const iopEntries = [];

        base.objectLines.forEach((line, idx) => {
            const va = parseVaLine(line, visitDate, idx);
            if (va) vaEntries.push(va);
            const iop = parseIopLine(line, visitDate, idx);
            if (iop) iopEntries.push(iop);
        });

        vaEntries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);
        iopEntries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);

        return {
            ...base,
            vaEntries,
            iopEntries,
        };
    }

    function mergeOpdFallbackVaIop(currentVa, currentIop, parsedOpdList) {
        const va = { od: currentVa?.od || null, os: currentVa?.os || null };
        const iop = { od: currentIop?.od || null, os: currentIop?.os || null };
        const allVa = [];
        const allIop = [];

        for (const opd of parsedOpdList || []) {
            for (const entry of opd.vaEntries || []) allVa.push(entry);
            for (const entry of opd.iopEntries || []) allIop.push(entry);
        }
        allVa.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);
        allIop.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.order - a.order);

        for (const entry of allVa) {
            if (!va.od && entry.od) {
                va.od = {
                    date: entry.date,
                    mode: entry.mode,
                    acuity: entry.od.acuity,
                    refraction: entry.od.refraction,
                    note: entry.od.note,
                    source: 'OPD',
                };
            }
            if (!va.os && entry.os) {
                va.os = {
                    date: entry.date,
                    mode: entry.mode,
                    acuity: entry.os.acuity,
                    refraction: entry.os.refraction,
                    note: entry.os.note,
                    source: 'OPD',
                };
            }
            if (va.od && va.os) break;
        }

        for (const entry of allIop) {
            if (!iop.od && entry.od) {
                iop.od = {
                    date: entry.date,
                    method: entry.method,
                    value: entry.od.value,
                    note: entry.od.note,
                    source: 'OPD',
                };
            }
            if (!iop.os && entry.os) {
                iop.os = {
                    date: entry.date,
                    method: entry.method,
                    value: entry.os.value,
                    note: entry.os.note,
                    source: 'OPD',
                };
            }
            if (iop.od && iop.os) break;
        }

        return { va, iop };
    }

    function detectMedDosageForm(rawName) {
        const s = String(rawName || '');
        if (/\b(?:oint(?:ment)?|ung)\b|眼藥膏|眼用軟膏/i.test(s)) return 'ointment';
        if (/\bgel\b|眼用凝膠/i.test(s)) return 'gel';
        return 'drop';
    }

    function extractStrengthTokens(rawName) {
        const withoutPkg = String(rawName || '')
            .replace(/\b\d+(?:\.\d+)?\s*(?:ml|g|gm)\s*\/\s*(?:btl|bot|bottle|tube|vial|pk|pkg|pcs)\b/gi, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*ml\b/gi, ' ');
        const tokens = [];
        const addToken = (tok) => {
            if (tok && !tokens.includes(tok)) tokens.push(tok);
        };
        for (const m of withoutPkg.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
            addToken(`${Number(m[1])}%`);
        }
        for (const m of withoutPkg.matchAll(/(\d+(?:\.\d+)?)\s*(mg\/ml|mg|mcg|iu\/ml)/gi)) {
            addToken(`${Number(m[1])}${m[2].toLowerCase()}`);
        }
        return tokens.sort();
    }

    function normalizeMedMatchKey(rawName) {
        const form = detectMedDosageForm(rawName);
        const strengths = extractStrengthTokens(rawName);
        const stripped = cleanText(rawName)
            .replace(/^(?:自費\s*)?眼(?:\s*\d+(?:\.\d+)?%\s*|\s+)/, '')
            .replace(/["'「」][^"'「」]*["'」]/g, ' ')
            .replace(/\([^)]*\)/g, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*(?:ml|g|gm)\s*\/\s*(?:btl|bot|bottle|tube|vial|pk|pkg|pcs)\b/gi, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*ml\b/gi, ' ')
            .replace(/\b(?:ophthalmic|oph\.?)\s*(?:suspension|susp\.?|solution|soln\.?|sol\.?|ointment|oint\.?|gel|emulsion|drops?|lotions?|lotion)\b/gi, ' ')
            .replace(/\b(?:eye)\s*(?:drops?|drop|ointment|oint\.?|gel|lotions?|lotion)\b/gi, ' ')
            .replace(/(?:眼藥水|眼藥膏|點眼液|眼用凝膠|眼用液劑|眼用軟膏|眼用)/g, ' ')
            .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
            .replace(/\d+(?:\.\d+)?\s*(?:mg\/ml|mg|mcg|iu\/ml)\b/gi, ' ')
            .toLowerCase()
            .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
            .trim();
        return { baseKey: stripped, form, strengths };
    }

    function isSameMedicationForRoute(nameA, nameB) {
        const a = normalizeMedMatchKey(nameA);
        const b = normalizeMedMatchKey(nameB);
        if (!a.baseKey || !b.baseKey) return false;
        if (a.baseKey !== b.baseKey) return false;
        if (a.form !== b.form) return false;
        if (a.strengths.length > 0 || b.strengths.length > 0) {
            return a.strengths.join(',') === b.strengths.join(',');
        }
        return true;
    }

    function applyEyeDropRoutes(eyeDrops, parsedOpdList) {
        const routeEntries = [];
        for (const opd of parsedOpdList || []) {
            const visitDate = normalizeDateStr(opd.meta?.visitDate || '');
            if (!visitDate) continue;
            for (const rx of opd.prescriptions || []) {
                if (/\b(?:OD|OS|OU)\b/i.test(rx.route)) {
                    routeEntries.push({
                        visitDate,
                        name: rx.name,
                        route: cleanText(rx.route).toUpperCase(),
                    });
                }
            }
        }
        if (!routeEntries.length) return eyeDrops;
        return (eyeDrops || []).map((med) => {
            if (med.source !== 'OPD') return med;
            const updatedEntries = (med.entries || []).map((entry) => {
                if (entry.route) return entry;
                const matches = routeEntries.filter((r) => (
                    r.visitDate === entry.date
                    && isSameMedicationForRoute(med.name, r.name)
                ));
                const distinctRoutes = new Set(matches.map((m) => m.route));
                if (distinctRoutes.size === 1) {
                    return { ...entry, route: [...distinctRoutes][0] };
                }
                return { ...entry, route: '' };
            });
            const latestRoute = med.route || updatedEntries[0]?.route || '';
            return {
                ...med,
                route: latestRoute,
                entries: updatedEntries,
            };
        });
    }

    // ═════════════════════════════════════════════
    // 4. Past History 與 Local Findings 解析
    // ═════════════════════════════════════════════

    function parseOphHxTokens(rawBody) {
        const tokens = { op: '', trauma: '', extras: [] };
        const body = cleanText(rawBody);
        if (!body) return tokens;

        const parenMatches = [...body.matchAll(/([^(),;\s][^(),;]{0,24}?)\s*\(([^)]*)\)/g)];
        for (const m of parenMatches) {
            const label = cleanText(m[1]).toLowerCase();
            const inside = cleanText(m[2]);
            if (label === 'op') {
                tokens.op = `op(${inside})`;
            } else if (label === 'trauma') {
                tokens.trauma = `trauma(${inside})`;
            } else {
                const formatted = `${cleanText(m[1])}(${inside})`;
                if (!tokens.extras.includes(formatted)) tokens.extras.push(formatted);
            }
        }
        return tokens;
    }

    function hasBalancedParens(str) {
        let depth = 0;
        for (const ch of String(str || '')) {
            if (ch === '(') depth += 1;
            else if (ch === ')') {
                depth -= 1;
                if (depth < 0) return false;
            }
        }
        return depth === 0;
    }

    function parsePmhBody(rawBody) {
        const stdMap = new Map();
        const extraMap = new Map();
        const body = cleanText(rawBody);
        if (!body) return { hasPairs: false, line: '' };

        if (!hasBalancedParens(body)) {
            return { hasPairs: false, line: body };
        }

        const pairMatches = [...body.matchAll(/([^(),;\s][^(),;]{0,30}?)\s*\(([^)]+)\)/g)];
        if (!pairMatches.length) {
            if (/^(?:nil|none|n\/a|-+|無)$/i.test(body)) return { hasPairs: false, line: 'nil' };
            return { hasPairs: false, line: body };
        }

        let leftover = '';
        let cursor = 0;
        for (const m of pairMatches) {
            leftover += `${body.slice(cursor, m.index)},`;
            cursor = m.index + m[0].length;
            const rawName = cleanText(m[1]).replace(/[,;]+$/, '');
            const status = cleanText(m[2]);
            const canonical = STANDARD_PMH_CANONICAL[rawName.toLowerCase()];
            if (canonical) {
                if (!stdMap.has(canonical)) stdMap.set(canonical, `${canonical}(${status})`);
            } else {
                const key = rawName.toLowerCase();
                if (!extraMap.has(key)) extraMap.set(key, `${rawName}(${status})`);
            }
        }
        leftover += body.slice(cursor);

        const ordered = [];
        const seenLower = new Set();
        const pushUnique = (val) => {
            const v = cleanText(val);
            if (!v) return;
            const k = v.toLowerCase();
            if (seenLower.has(k)) return;
            seenLower.add(k);
            ordered.push(v);
        };
        for (const key of STANDARD_PMH_ORDER) {
            if (stdMap.has(key)) pushUnique(stdMap.get(key));
        }
        for (const val of extraMap.values()) pushUnique(val);
        for (const seg of leftover.split(/[,;、]+/)) {
            const trimmed = cleanText(seg).replace(/^[,;、\s]+|[,;、\s]+$/g, '');
            if (trimmed && !/^[-—/]+$/.test(trimmed)) {
                pushUnique(trimmed);
            }
        }
        return { hasPairs: true, line: ordered.join(', ') || body };
    }

    function parsePastHistoryFromTexts(textSources = [], briefAllergies = { note: '', items: [] }, mergedOps = []) {
        const sorted = textSources.slice().sort((a, b) => (
            (b.date || '').localeCompare(a.date || '')
            || Number(a.priority || 5) - Number(b.priority || 5)
        ));

        let opToken = '';
        let traumaToken = '';
        const ophExtras = [];
        let ophRawFallback = '';
        let pmhLine = '';
        let allergyFromText = '';

        for (const src of sorted) {
            const lines = String(src.text || '').replace(/\r/g, '').split('\n');
            for (const rawLine of lines) {
                const line = cleanText(rawLine.replace(/^\s*(?:[.\-*•‧·#]+|\d+[.)、])\s*/, ''));
                if (!line) continue;

                const ophMatch = line.match(/^(?:Oph(?:thalmic)?\s*Hx\s*[:：]|Oph\s+(?=op\b|trauma\b|laser\b))(.*)$/i);
                if (ophMatch) {
                    const parsed = parseOphHxTokens(ophMatch[1]);
                    if (!opToken && parsed.op) opToken = parsed.op;
                    if (!traumaToken && parsed.trauma) traumaToken = parsed.trauma;
                    for (const ex of parsed.extras) {
                        if (!ophExtras.includes(ex)) ophExtras.push(ex);
                    }
                    if (!parsed.op && !parsed.trauma && !parsed.extras.length && !ophRawFallback) {
                        ophRawFallback = cleanText(ophMatch[1]);
                    }
                    continue;
                }

                if (!pmhLine) {
                    const pmhMatch = line.match(/^(?:Past\s*(?:Medical\s*)?History|Past\s*(?:Medical\s*)?Hx|PMH|Underlying(?:\s*disease)?)\s*[:：]\s*(.+)$/i);
                    if (pmhMatch) {
                        const parsedPmh = parsePmhBody(pmhMatch[1]);
                        if (parsedPmh.line) pmhLine = parsedPmh.line;
                        continue;
                    }
                }

                if (!allergyFromText) {
                    const algMatch = line.match(/^Allerg(?:y|ies)\s*[:：]\s*(.+)$/i);
                    if (algMatch) {
                        allergyFromText = cleanText(algMatch[1]);
                    }
                }
            }
        }

        if (!opToken && mergedOps && mergedOps.length > 0) {
            opToken = 'op(+, as above)';
        }

        const ophParts = [opToken, traumaToken, ...ophExtras].filter(Boolean);
        const ophHxLine = ophParts.length
            ? `Oph Hx: ${ophParts.join(', ')}`
            : (ophRawFallback ? `Oph Hx: ${ophRawFallback}` : 'Oph Hx: None recorded');

        const pmhFormatted = `Past Medical History: ${pmhLine || 'None recorded'}`;

        const allergyItems = briefAllergies?.items || [];
        let allergyValue = '';
        let briefAllergyValue = '';
        if (allergyItems.length) {
            allergyValue = allergyItems.map((a) => `${a.content}${a.reaction ? ' (' + a.reaction + ')' : ''}`).join('; ');
            const drugNames = [];
            for (const item of allergyItems) {
                const name = cleanText(item.content || '');
                if (name && !drugNames.includes(name)) drugNames.push(name);
            }
            briefAllergyValue = drugNames.join('; ');
        } else if (allergyFromText) {
            allergyValue = allergyFromText;
            briefAllergyValue = cleanText(allergyFromText.replace(/\s*\([^)]*\)/g, '')) || allergyFromText;
        } else if (briefAllergies?.note && !/^(?:無|無過敏|nka|nkda|nil|none)$/i.test(briefAllergies.note)) {
            allergyValue = briefAllergies.note;
            briefAllergyValue = cleanText(briefAllergies.note.replace(/\s*\([^)]*\)/g, '')) || briefAllergies.note;
        } else if (briefAllergies?.hasExplicitNegative) {
            allergyValue = 'NKA';
            briefAllergyValue = 'NKA';
        } else {
            allergyValue = 'Unavailable';
            briefAllergyValue = 'Unavailable';
        }
        const allergyLine = `Allergy: ${allergyValue}`;
        const briefAllergyLine = `Allergy: ${briefAllergyValue}`;

        return {
            ophHxLine,
            pmhLine: pmhFormatted,
            allergyLine,
            briefAllergyLine,
            lines: [ophHxLine, pmhFormatted, allergyLine],
        };
    }

    function parseLocalFindings(text) {
        const lines = String(text || '').replace(/\r/g, '').split('\n');
        const map = new Map();
        let activeKey = '';

        for (const rawLine of lines) {
            let stripped = rawLine.replace(/^\s*(?:[.\-*•‧·]+)\s*/, '').trim();
            if (!stripped) {
                activeKey = '';
                continue;
            }
            stripped = stripped.replace(/^(?:Local\s+Findings?|Eye\s+Exam(?:ination)?)\s*[:：]\s*/i, '').trim();
            if (!stripped) {
                activeKey = '';
                continue;
            }
            let matchedDef = null;
            let inlineVal = '';
            for (const def of LOCAL_FINDING_DEFS) {
                const m = stripped.match(def.re);
                if (m) {
                    matchedDef = def;
                    inlineVal = cleanText(m[1] || '');
                    break;
                }
            }
            if (matchedDef) {
                activeKey = matchedDef.key;
                if (inlineVal) {
                    const prev = map.get(activeKey);
                    map.set(activeKey, prev ? `${prev}; ${inlineVal}` : inlineVal);
                }
                continue;
            }
            if (isLocalFindingStopLine(stripped)) {
                activeKey = '';
                continue;
            }
            if (activeKey) {
                const prev = map.get(activeKey);
                map.set(activeKey, prev ? `${prev} ${cleanText(stripped)}` : cleanText(stripped));
            }
        }

        const ordered = [];
        for (const def of LOCAL_FINDING_DEFS) {
            const val = cleanText(map.get(def.key) || '');
            if (val) ordered.push({ key: def.key, value: val });
        }

        const hasStrictOph = ordered.some((item) => STRICT_OPH_FINDING_KEYS.has(item.key));
        if (ordered.length >= 2 || hasStrictOph) return ordered;
        return [];
    }

    function collectLocalFindings(sources = []) {
        const snapshots = [];
        for (const src of sources) {
            const items = parseLocalFindings(src.text || '');
            if (!items.length) continue;
            snapshots.push({
                date: src.date || '',
                sourceLabel: src.sourceLabel || '',
                sourceDetail: src.sourceDetail || '',
                priority: Number(src.priority || 5),
                items,
            });
        }
        snapshots.sort((a, b) => (
            (b.date || '').localeCompare(a.date || '')
            || a.priority - b.priority
            || b.items.length - a.items.length
        ));
        return {
            latest: snapshots[0] || null,
            snapshots,
        };
    }

    function formatLocalFindingsLines(snapshot, includeHeader = true) {
        if (!snapshot || !snapshot.items || !snapshot.items.length) return [];
        const tag = [snapshot.date, snapshot.sourceLabel].filter(Boolean).join(' ');
        const lines = [];
        if (includeHeader) {
            lines.push(`Local Findings${tag ? ` (${tag})` : ''}:`);
        }
        for (const item of snapshot.items) {
            lines.push(`${item.key}: ${item.value}`);
        }
        return lines;
    }

    // ═════════════════════════════════════════════
    // 5. 英文病歷純文字摘要格式化與衍生資料彙整
    // ═════════════════════════════════════════════

    function formatConsultImportText(consult) {
        return formatBaseConsultImportText(consult, 'Prior OPH Consult');
    }

    function formatEyeVaInline(eye) {
        if (!eye) return 'N/A';
        if (!eye.refraction) return eye.acuity;
        const ref = String(eye.refraction).replace(/^x\s+/i, '').trim();
        return `${eye.acuity} x ${ref}`;
    }

    function formatVaSummaryLine(va, includeLabel = true) {
        if (!va || (!va.od && !va.os)) return includeLabel ? 'Last VA: None' : 'VA: None';
        const od = va.od;
        const os = va.os;
        let body = '';
        if (od && os && od.date === os.date && od.mode === os.mode) {
            const tag = compactDateStr(od.date) || 'unknown';
            body = `【${tag}】${od.mode}: (od) ${formatEyeVaInline(od)} (os) ${formatEyeVaInline(os)}`;
        } else {
            const parts = [];
            if (od) parts.push(`【${compactDateStr(od.date) || '?'}】${od.mode}: (od) ${formatEyeVaInline(od)}`);
            if (os) parts.push(`【${compactDateStr(os.date) || '?'}】${os.mode}: (os) ${formatEyeVaInline(os)}`);
            body = parts.join(' / ');
        }
        return includeLabel ? `Last VA: ${body}` : body;
    }

    function formatIopSummaryLine(iop, includeLabel = true) {
        if (!iop || (!iop.od && !iop.os)) return includeLabel ? 'Last IOP: None' : 'IOP: None';
        const od = iop.od;
        const os = iop.os;
        let body = '';
        if (od && os && od.date === os.date && od.method === os.method) {
            const tag = compactDateStr(od.date) || 'unknown';
            body = `【${tag}】${od.method}: (od) ${od.value} (os) ${os.value}`;
        } else {
            const parts = [];
            if (od) parts.push(`【${compactDateStr(od.date) || '?'}】${od.method}: (od) ${od.value}`);
            if (os) parts.push(`【${compactDateStr(os.date) || '?'}】${os.method}: (os) ${os.value}`);
            body = parts.join(' / ');
        }
        return includeLabel ? `Last IOP: ${body}` : body;
    }

    function getPatientAgeSex(model) {
        const b = model?.ctx?.banner;
        const pm = model?.patientMeta;
        return formatAgeSex(b?.age || pm?.age || '', b?.sex || pm?.sex || '');
    }

    function isOphPrescription(rx) {
        if (!rx || !rx.name) return false;
        return isOphMedication(rx.name, [rx.dose, rx.route].filter(Boolean).join(' '))
            || /^(?:OD|OS|OU)$/i.test(cleanText(rx.route || ''));
    }

    function getSameVisitOphMeds(visit, model) {
        if (!visit || !model) return [];
        const docKey = cleanText(visit.doctor || '').replace(/^Dr\.?\s*/i, '');
        const parsedNotes = model.parsedOpdNotes || [];
        let matchedOpd = null;
        if (visit.accountIdse) {
            matchedOpd = parsedNotes.find((opd) => opd.meta?.accountIdse && opd.meta.accountIdse === visit.accountIdse) || null;
        }
        if (!matchedOpd && visit.date) {
            matchedOpd = parsedNotes.find((opd) => {
                if (opd.meta?.visitDate !== visit.date) return false;
                if (!docKey || !opd.meta?.doctor) return true;
                return cleanText(opd.meta.doctor).replace(/^Dr\.?\s*/i, '') === docKey;
            }) || null;
        }

        const formatted = [];
        const seen = new Set();
        const pushMed = (rawName, rawRoute, rawFreq) => {
            const displayName = cleanText(rawName).replace(/^(?:自費\s*)?眼\s+/, '');
            if (!displayName) return;
            const routeClean = cleanText(rawRoute || '');
            const route = /^(?:OD|OS|OU)$/i.test(routeClean) ? routeClean.toUpperCase() : routeClean;
            const freq = cleanText(rawFreq || '');
            const key = `${displayName.toLowerCase()}|${route.toLowerCase()}|${freq.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);
            const meta = [route, freq].filter(Boolean).join(' ');
            formatted.push(meta ? `${displayName} (${meta})` : displayName);
        };

        if (matchedOpd) {
            for (const rx of matchedOpd.prescriptions || []) {
                if (!isOphPrescription(rx)) continue;
                pushMed(rx.name, rx.route, rx.freq);
            }
            return formatted;
        }

        if (visit.date) {
            for (const d of model.eyeDrops || []) {
                if (d.source !== 'OPD') continue;
                const entry = (d.entries || []).find((e) => e.date === visit.date);
                if (!entry) continue;
                const route = entry.route !== undefined ? entry.route : d.route;
                pushMed(d.name, route, entry.freq);
            }
        }
        return formatted;
    }

    function cleanMedDisplayName(rawName) {
        const form = detectMedDosageForm(rawName);
        const strengths = extractStrengthTokens(rawName);
        let name = cleanText(rawName)
            .replace(/^(?:自費\s*)?眼(?:\s*\d+(?:\.\d+)?%\s*|\s+)/, '')
            .replace(/["'「」][^"'「」]*["'」]/g, ' ')
            .replace(/\([^)]*\)/g, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*(?:ml|g|gm)\s*\/\s*(?:btl|bot|bottle|tube|vial|pk|pkg|pcs)\b/gi, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*ml\b/gi, ' ')
            .replace(/\b(?:ophthalmic|oph\.?)\s*(?:suspension|susp\.?|solution|soln\.?|sol\.?|ointment|oint\.?|gel|emulsion|drops?|lotions?|lotion)\b/gi, ' ')
            .replace(/\b(?:eye)\s*(?:drops?|drop|ointment|oint\.?|gel|lotions?|lotion)\b/gi, ' ')
            .replace(/(?:眼藥水|眼藥膏|點眼液|眼用凝膠|眼用液劑|眼用軟膏|眼用)/g, ' ')
            .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
            .replace(/\b\d+(?:\.\d+)?\s*(?:mg\s*\/\s*\d*\s*ml|mg|mcg|iu\s*\/\s*\d*\s*ml)\b/gi, ' ')
            .replace(/^[-,;/:\s]+|[-,;/:\s]+$/g, '');
        name = cleanText(name).replace(/\b([A-Z]{4,})\b/g, (w) => w[0] + w.slice(1).toLowerCase());
        if (!name) name = cleanText(rawName);
        return {
            baseName: name,
            form,
            strength: strengths[0] || '',
        };
    }

    function normalizeMedDoseForDisplay(rawDose, form) {
        if (form === 'ointment' || form === 'gel') return '';
        const d = cleanText(rawDose || '');
        if (!d) return '1gtt';
        const gttMatch = d.match(/^(\d+(?:\.\d+)?)\s*(?:gtt|drops?|滴)$/i);
        if (gttMatch) return `${gttMatch[1]}gtt`;
        if (/^(?:apply|btl|bot|tube|vial)$/i.test(d)) return '1gtt';
        return d;
    }

    function formatOphMedItem(record, includeStrength = false) {
        const { baseName, form, strength } = cleanMedDisplayName(record?.rawName || record?.name || '');
        if (!baseName) return '';
        const namePart = (includeStrength && strength) ? `${baseName} ${strength}` : baseName;
        const freq = cleanText(record?.freq || '').toUpperCase();
        if (form === 'ointment') {
            return [namePart, 'ointment', freq].filter(Boolean).join(' ');
        }
        if (form === 'gel') {
            return [namePart, 'gel', freq].filter(Boolean).join(' ');
        }
        const dose = normalizeMedDoseForDisplay(record?.dose, form);
        return [namePart, dose, freq].filter(Boolean).join(' ');
    }

    function joinNaturalList(items) {
        if (!items || !items.length) return '';
        if (items.length === 1) return items[0];
        if (items.length === 2) return `${items[0]} and ${items[1]}`;
        return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
    }

    function collectEmrOphMedRecords(eyeDrops = []) {
        const out = [];
        for (const med of eyeDrops || []) {
            if (!med || !med.name) continue;
            const facility = med.source === 'ER' ? 'NTUH ER' : 'NTUH OPD';
            const entries = Array.isArray(med.entries) ? med.entries : [];
            entries.forEach((entry, idx) => {
                if (!entry || !entry.date) return;
                const rawEye = entry.route !== undefined ? entry.route : (idx === 0 ? (med.route || '') : '');
                const eye = cleanText(rawEye).toUpperCase();
                out.push({
                    date: normalizeDateStr(entry.date) || entry.date,
                    facility,
                    eye: /^(?:OD|OS|OU)$/.test(eye) ? eye : '',
                    rawName: med.name,
                    dose: entry.dose || '',
                    freq: entry.freq || '',
                    source: med.source || 'OPD',
                });
            });
        }
        return out;
    }

    function collectNhiOphMedRecords(nhiMedNote) {
        const text = nhiMedNote && nhiMedNote.text ? nhiMedNote.text : '';
        if (!text) return [];
        const parsed = parseNhiMedNoteText(text);
        const out = [];
        for (const item of parsed) {
            if (!item || !item.date || !item.name) continue;
            if (!isOphMedication(item.name, '')) continue;
            const eye = cleanText(item.eye || '').toUpperCase();
            out.push({
                date: item.date,
                facility: item.facility || '外院',
                eye: /^(?:OD|OS|OU)$/.test(eye) ? eye : '',
                rawName: item.name,
                dose: '',
                freq: item.freq || '',
                source: 'NHI',
            });
        }
        return out;
    }

    const EYE_SORT_ORDER = { OD: 0, OS: 1, OU: 2, '': 3 };

    function formatOphMedScheduleLines(records = []) {
        if (!records || !records.length) return [];
        const strengthsByBase = new Map();
        for (const rec of records) {
            const { baseName, strength } = cleanMedDisplayName(rec?.rawName || rec?.name || '');
            if (!baseName || !strength) continue;
            const key = baseName.toLowerCase();
            if (!strengthsByBase.has(key)) strengthsByBase.set(key, new Set());
            strengthsByBase.get(key).add(strength);
        }
        const collidingBases = new Set();
        for (const [key, set] of strengthsByBase.entries()) {
            if (set.size > 1) collidingBases.add(key);
        }

        const groups = new Map();
        for (const rec of records) {
            const date = normalizeDateStr(rec?.date || '') || cleanText(rec?.date || '');
            const facility = cleanText(rec?.facility || '');
            const eye = cleanText(rec?.eye || '').toUpperCase();
            const normalizedEye = /^(?:OD|OS|OU)$/.test(eye) ? eye : '';
            if (!date || !facility) continue;

            const { baseName } = cleanMedDisplayName(rec?.rawName || rec?.name || '');
            const includeStrength = Boolean(baseName && collidingBases.has(baseName.toLowerCase()));
            const formattedItem = formatOphMedItem(rec, includeStrength);
            if (!formattedItem) continue;

            const groupKey = `${date}|${facility}|${normalizedEye}`;
            if (!groups.has(groupKey)) {
                groups.set(groupKey, {
                    date,
                    facility,
                    eye: normalizedEye,
                    items: [],
                    seenItems: new Set(),
                });
            }
            const group = groups.get(groupKey);
            const itemKey = formattedItem.toLowerCase();
            if (!group.seenItems.has(itemKey)) {
                group.seenItems.add(itemKey);
                group.items.push(formattedItem);
            }
        }

        const sortedGroups = [...groups.values()].sort((a, b) => (
            b.date.localeCompare(a.date)
            || a.facility.localeCompare(b.facility)
            || (EYE_SORT_ORDER[a.eye] ?? 9) - (EYE_SORT_ORDER[b.eye] ?? 9)
        ));

        return sortedGroups.map((g) => (
            g.eye
                ? `${g.date}: ${g.eye} treated at ${g.facility} with ${joinNaturalList(g.items)}`
                : `${g.date}: treated at ${g.facility} with ${joinNaturalList(g.items)}`
        ));
    }

    function appendTrailingSummarySections(lines, model, isFull) {
        const ops = model.mergedOps || model.ophSurgeries || [];
        const past = model.pastHistory || parsePastHistoryFromTexts([], model.allergies, ops);
        if (isFull) {
            lines.push(...past.lines);
        } else {
            lines.push(past.ophHxLine);
            lines.push(past.pmhLine);
            lines.push(past.briefAllergyLine || past.allergyLine);
        }

        const lfLatest = model.localFindings?.latest;
        if (lfLatest) {
            lines.push(...formatLocalFindingsLines(lfLatest, true));
        }

        const medLines = (model.allOphMedLines && model.allOphMedLines.length)
            ? model.allOphMedLines
            : formatOphMedScheduleLines([
                ...collectEmrOphMedRecords(model.eyeDrops),
                ...collectNhiOphMedRecords(model.progressNote?.nhiMedNote),
            ]);
        if (medLines.length) {
            lines.push('Eye Drops:');
            lines.push(...medLines.slice(0, isFull ? 10 : 6));
        } else {
            lines.push('Eye Drops: None');
        }
    }

    function formatBriefSummaryText(model) {
        const ageSex = getPatientAgeSex(model);
        const lines = [];
        const opds = model.opdVisits || [];
        const upcoming = model.upcomingOpdVisits || [];
        const { recentByDoctor, nextAppointments } = summarizeOpdByDoctor(opds, upcoming);

        const pairedNext = new Set();
        let hasLeadingAgeSex = false;

        if (recentByDoctor.length) {
            recentByDoctor.forEach((v, idx) => {
                const docKey = cleanText(v.doctor).replace(/^Dr\.?\s*/i, '');
                let nextDate = '';
                for (let nIdx = 0; nIdx < nextAppointments.length; nIdx += 1) {
                    if (pairedNext.has(nIdx)) continue;
                    const nDocKey = cleanText(nextAppointments[nIdx].doctor).replace(/^Dr\.?\s*/i, '');
                    if (docKey && nDocKey === docKey) {
                        nextDate = nextAppointments[nIdx].date;
                        pairedNext.add(nIdx);
                        break;
                    }
                }
                const docTitle = formatDoctorTitle(v.doctor);
                const dateParts = [`last visit: ${v.date}`];
                if (nextDate) dateParts.push(`next visit: ${nextDate}`);
                const meds = getSameVisitOphMeds(v, model);
                const prefix = idx === 0 && ageSex ? `${ageSex}, ` : '';
                if (idx === 0 && ageSex) hasLeadingAgeSex = true;
                const dxPart = v.dx ? `with ${v.dx} ` : '';
                const atPart = docTitle ? `at ${docTitle} ` : '';
                const medPart = meds.length ? `, under ${meds.join(', ')}` : '';
                lines.push(`${prefix}${dxPart}f/u ${atPart}(${dateParts.join(', ')})${medPart}`);
            });
        }

        nextAppointments.forEach((u, nIdx) => {
            if (pairedNext.has(nIdx)) return;
            const docTitle = formatDoctorTitle(u.doctor);
            const prefix = !hasLeadingAgeSex && ageSex ? `${ageSex}, ` : '';
            hasLeadingAgeSex = hasLeadingAgeSex || Boolean(ageSex);
            const atPart = docTitle ? `at ${docTitle} ` : '';
            lines.push(`${prefix}f/u ${atPart}(next visit: ${u.date})`);
        });

        if (!lines.length) {
            lines.push(`${ageSex ? `${ageSex}, ` : ''}OPD: None`);
        }

        const ipds = model.admissions || [];
        const suspectedOlder = (model.olderAdmissions || []).filter((a) => a.suspectedOph);
        const latestAdm = ipds.find((a) => Array.isArray(a.dischargeDiagnoses) && a.dischargeDiagnoses.length) || ipds[0];
        if (latestAdm) {
            const span = `${latestAdm.date}${latestAdm.dischargeDate ? '-' + latestAdm.dischargeDate : ''}`;
            if (latestAdm.dischargeDiagnoses && latestAdm.dischargeDiagnoses.length) {
                lines.push(`Adm (${span}):`);
                for (const dxLine of latestAdm.dischargeDiagnoses) {
                    lines.push(dxLine);
                }
            } else {
                lines.push(`Adm (${span}): ${latestAdm.dx || latestAdm.dept}`);
            }
        } else if (suspectedOlder[0]) {
            lines.push(`Adm (${suspectedOlder[0].date}): Suspected OPH (${suspectedOlder[0].suspectReason})`);
        }

        lines.push(formatVaSummaryLine(model.va, false));
        lines.push(formatIopSummaryLine(model.iop, false));
        appendTrailingSummarySections(lines, model, false);
        return lines.join('\n');
    }

    function formatOpdSummaryLines(model) {
        const fc = model.firstClinics || {};
        const opds = model.opdVisits || [];
        const upcoming = model.upcomingOpdVisits || [];
        const { recentByDoctor, nextAppointments } = summarizeOpdByDoctor(opds, upcoming);

        if (!fc.hasHistory && !opds.length && !nextAppointments.length) {
            return ['OPD: None'];
        }

        const totalExtra = fc.totalVisits && fc.totalVisits > opds.length
            ? ` (lifetime ${fc.totalVisits})`
            : '';
        const lines = [`OPD: ${opds.length} visits within 4y${totalExtra};`];

        if (recentByDoctor.length) {
            lines.push('. recent:');
            for (const v of recentByDoctor) {
                const docTxt = formatDoctorTitle(v.doctor);
                const head = [v.date, docTxt].filter(Boolean).join(' ');
                lines.push(`${head}${v.dx ? ` (${v.dx})` : ''}`);
            }
        }
        if (nextAppointments.length) {
            lines.push('. next:');
            nextAppointments.forEach((v, idx) => {
                const docTxt = formatDoctorTitle(v.doctor);
                const item = [v.date, docTxt].filter(Boolean).join(' ');
                lines.push(`${item}${idx < nextAppointments.length - 1 ? ',' : ''}`);
            });
        }
        return lines;
    }

    function formatSummaryText(model, detailMode = 'brief') {
        if (detailMode !== 'full') {
            return formatBriefSummaryText(model);
        }
        const lines = ['[OPH Hx]'];
        const ageSex = getPatientAgeSex(model);
        if (ageSex) lines.push(ageSex);

        lines.push(...formatOpdSummaryLines(model));

        const ops = model.mergedOps || model.ophSurgeries || [];
        if (ops.length) {
            const opTxt = ops.slice(0, 8).map((op) => {
                const datePrefix = op.exactDate || op.date;
                let s = datePrefix && !op.procedure.startsWith(datePrefix)
                    ? `${datePrefix} ${op.procedure || 'OPH surgery'}`
                    : (op.procedure || 'OPH surgery');
                if (op.pdfSummary && (op.pdfSummary.postOpDx || op.pdfSummary.method)) {
                    const extra = [op.pdfSummary.postOpDx ? `Dx: ${op.pdfSummary.postOpDx}` : '', op.pdfSummary.method || '']
                        .filter(Boolean).join('; ');
                    if (extra && !s.includes(extra)) s += ` [${extra}]`;
                }
                return s;
            }).join('; ');
            lines.push(`OP: ${opTxt}`);
        } else {
            lines.push('OP: None');
        }

        const ipds = model.admissions || [];
        const suspectedOlder = (model.olderAdmissions || []).filter((a) => a.suspectedOph);
        if (ipds.length || suspectedOlder.length) {
            const primaryIpd = ipds[0];
            if (primaryIpd && Array.isArray(primaryIpd.dischargeDiagnoses) && primaryIpd.dischargeDiagnoses.length) {
                const span = `${primaryIpd.date}${primaryIpd.dischargeDate ? '-' + primaryIpd.dischargeDate : ''}`;
                lines.push(`IPD: ${span} ${primaryIpd.dept}`.trim());
                for (const dxLine of primaryIpd.dischargeDiagnoses) {
                    lines.push(dxLine);
                }
                const remaining = [
                    ...ipds.slice(1).map((a) => `${a.date}${a.dischargeDate ? '-' + a.dischargeDate : ''} ${a.dept}${a.dx ? ' (' + a.dx + ')' : ''}`),
                    ...suspectedOlder.map((a) => `${a.date} Suspected OPH (${a.suspectReason})`),
                ];
                if (remaining.length) {
                    lines.push(`IPD (other): ${remaining.slice(0, 4).join('; ')}`);
                }
            } else {
                const items = [
                    ...ipds.map((a) => `${a.date}${a.dischargeDate ? '-' + a.dischargeDate : ''} ${a.dept}${a.dx ? ' (' + a.dx + ')' : ''}`),
                    ...suspectedOlder.map((a) => `${a.date} Suspected OPH (${a.suspectReason})`),
                ];
                lines.push(`IPD: ${items.slice(0, 5).join('; ')}`);
            }
        } else {
            lines.push('IPD: None');
        }

        const consults = model.consults || [];
        if (consults.length) {
            const cTxt = consults.slice(0, 5).map((c) => {
                let s = `${c.date || '?'}${c.contextLabel ? ' (' + c.contextLabel + ')' : ''} -> ${c.dept}`;
                if (c.pdfSummary) {
                    const detail = [
                        c.pdfSummary.diagnosis ? `Dx: ${c.pdfSummary.diagnosis}` : '',
                        c.pdfSummary.suggestion ? `Rec: ${cleanText(c.pdfSummary.suggestion)}` : '',
                    ].filter(Boolean).join('; ');
                    if (detail) s += ` [${detail}]`;
                }
                return s;
            }).join('; ');
            lines.push(`Consult: ${cTxt}`);
        } else {
            lines.push('Consult: None');
        }

        lines.push(formatVaSummaryLine(model.va, true));
        lines.push(formatIopSummaryLine(model.iop, true));
        appendTrailingSummarySections(lines, model, true);

        return lines.join('\n');
    }

    function recomputeDerivedClinicalData(model) {
        const textSources = [];
        const extraOpMentions = [];
        const vaIopSources = [];

        if (!model.ophReportVa) {
            const keepEye = (e) => (e && (!e.source || e.source === 'OPHReport') ? e : null);
            model.ophReportVa = { od: keepEye(model.va?.od), os: keepEye(model.va?.os) };
        }
        if (!model.ophReportIop) {
            const keepEye = (e) => (e && (!e.source || e.source === 'OPHReport') ? e : null);
            model.ophReportIop = { od: keepEye(model.iop?.od), os: keepEye(model.iop?.os) };
        }

        for (const opd of model.parsedOpdNotes || []) {
            const date = opd.meta?.visitDate || '';
            const doctor = formatDoctorTitle(opd.meta?.doctor || '');
            const srcDetail = [date, doctor].filter(Boolean).join(' ');
            const fullText = opd.fullText || '';
            const objText = opd.objectText || fullText;
            if (fullText) {
                textSources.push({ date, priority: 3, sourceLabel: 'OPD', sourceDetail: srcDetail, text: fullText });
                extraOpMentions.push(...extractStatusPostOps(fullText, `OPD ${date}`.trim(), 4, `opd:${date}:${doctor}`));
            }
            if (objText) {
                // Local Findings 優先看門診 Objective
                textSources.push({ date, priority: 2, sourceLabel: 'OPD_OBJ', sourceDetail: srcDetail, text: objText, onlyFindings: true });
            }
            const opdVaEntries = (opd.vaEntries && opd.vaEntries.length)
                ? opd.vaEntries
                : extractVaIopFromText(objText || fullText, date).vaEntries;
            const opdIopEntries = (opd.iopEntries && opd.iopEntries.length)
                ? opd.iopEntries
                : extractVaIopFromText(objText || fullText, date).iopEntries;
            if (opdVaEntries.length || opdIopEntries.length) {
                vaIopSources.push({ sourceLabel: 'OPD', priority: 2, vaEntries: opdVaEntries, iopEntries: opdIopEntries });
            }
        }

        for (const disch of model.parsedDischarges || []) {
            if (disch.text) {
                textSources.push({ date: disch.date || '', priority: 2, sourceLabel: '出院病摘', sourceDetail: disch.date || '', text: disch.text });
                extraOpMentions.push(...extractStatusPostOps(disch.text, `出院病摘 ${disch.date || ''}`.trim(), 2, `disch:${disch.date}`));
                const parsed = extractVaIopFromText(disch.text, disch.date || '');
                if (parsed.vaEntries.length || parsed.iopEntries.length) {
                    vaIopSources.push({ sourceLabel: 'Admission', priority: 4, vaEntries: parsed.vaEntries, iopEntries: parsed.iopEntries });
                }
            }
        }

        for (const adm of model.parsedAdmissions || []) {
            if (adm.text) {
                textSources.push({ date: adm.date || '', priority: 3, sourceLabel: '入院紀錄', sourceDetail: adm.date || '', text: adm.text });
                extraOpMentions.push(...extractStatusPostOps(adm.text, `入院紀錄 ${adm.date || ''}`.trim(), 5, `adm:${adm.date}`));
                const parsed = extractVaIopFromText(adm.text, adm.date || '');
                if (parsed.vaEntries.length || parsed.iopEntries.length) {
                    vaIopSources.push({ sourceLabel: 'Admission', priority: 4, vaEntries: parsed.vaEntries, iopEntries: parsed.iopEntries });
                }
            }
        }

        for (const adm of model.admissions || []) {
            const matchedDisch = (model.parsedDischarges || []).find((d) => (
                (adm.accountIdse && d.accountIdse && adm.accountIdse === d.accountIdse)
                || (d.date && adm.date && d.date === adm.date)
            ));
            if (matchedDisch) {
                const dxLines = (matchedDisch.dischargeDiagnoses && matchedDisch.dischargeDiagnoses.length)
                    ? matchedDisch.dischargeDiagnoses
                    : extractDischargeDiagnosesFromText(matchedDisch.text || '');
                if (dxLines.length) adm.dischargeDiagnoses = dxLines;
                if (!adm.dischargeDate && matchedDisch.dischargeDate) adm.dischargeDate = matchedDisch.dischargeDate;
            }
            if (adm.dx) {
                extraOpMentions.push(...extractStatusPostOps(adm.dx, `住院診斷 ${adm.date || ''}`.trim(), 2, `admDx:${adm.date}`));
            }
        }

        const consultList = model.consults || [];
        consultList.forEach((c, idx) => {
            if (!c.pdfSummary) return;
            const cReply = c.pdfSummary.fullCondition || c.pdfSummary.fullReply || c.pdfSummary.reply || '';
            const cSuggestion = c.pdfSummary.fullSuggestion || c.pdfSummary.suggestion || '';
            const cText = [cReply, c.pdfSummary.fullDiagnosis || c.pdfSummary.diagnosis, cSuggestion]
                .filter(Boolean).join('\n');
            if (!cText) return;
            textSources.push({ date: c.date || '', priority: 1, sourceLabel: '眼科照會', sourceDetail: c.contextLabel || c.date || '', text: cText, findingsText: cReply });
            extraOpMentions.push(...extractStatusPostOps(cText, `照會 ${c.date || ''}`.trim(), 3, `consult:${c.emrIdse || c.date}`));
            const vaIopText = [cReply, cSuggestion].filter(Boolean).join('\n') || cText;
            const parsed = extractVaIopFromText(vaIopText, c.date || '');
            const orderBase = (consultList.length - idx) * 10000;
            for (const entry of parsed.vaEntries) entry.order = orderBase + (entry.order || 0);
            for (const entry of parsed.iopEntries) entry.order = orderBase + (entry.order || 0);
            if (parsed.vaEntries.length || parsed.iopEntries.length) {
                vaIopSources.push({ sourceLabel: 'Consult', priority: 3, vaEntries: parsed.vaEntries, iopEntries: parsed.iopEntries });
            }
        });

        const pn = model.progressNote;
        if (pn && pn.available) {
            if (pn.latestProgress) {
                const pText = [pn.latestProgress.text, formatProgressNoteSummaryText({ available: true, latestProgress: pn.latestProgress })]
                    .filter(Boolean).join('\n');
                textSources.push({ date: pn.latestProgress.date || '', priority: 2, sourceLabel: 'Progress Note', sourceDetail: pn.latestProgress.date || '', text: pText });
                extraOpMentions.push(...extractStatusPostOps(pText, `Progress ${pn.latestProgress.date || ''}`.trim(), 5, `pn:${pn.latestProgress.date}`));
                const parsed = extractVaIopFromText(pText, pn.latestProgress.date || '');
                if (parsed.vaEntries.length || parsed.iopEntries.length) {
                    vaIopSources.push({ sourceLabel: 'Admission', priority: 4, vaEntries: parsed.vaEntries, iopEntries: parsed.iopEntries });
                }
            }
            if (pn.admission && pn.admission.text) {
                textSources.push({ date: pn.admission.date || '', priority: 3, sourceLabel: '本次Admission Note', sourceDetail: pn.admission.date || '', text: pn.admission.text });
                extraOpMentions.push(...extractStatusPostOps(pn.admission.text, `Admission ${pn.admission.date || ''}`.trim(), 5, `curAdm:${pn.admission.date}`));
                const parsed = extractVaIopFromText(pn.admission.text, pn.admission.date || '');
                if (parsed.vaEntries.length || parsed.iopEntries.length) {
                    vaIopSources.push({ sourceLabel: 'Admission', priority: 4, vaEntries: parsed.vaEntries, iopEntries: parsed.iopEntries });
                }
            }
        }

        const latestVaIop = selectLatestVaIop(model.ophReportVa, model.ophReportIop, vaIopSources);
        model.va = latestVaIop.va;
        model.iop = latestVaIop.iop;

        if (model.nursingHistoryText) {
            textSources.push({ date: '', priority: 6, sourceLabel: '護理過去病史', sourceDetail: '', text: model.nursingHistoryText, onlyPastHx: true });
        }

        const ophExtraMentions = [];
        const unclassifiedSpMentions = [];
        for (const m of extraOpMentions) {
            if (m && m.isOph) ophExtraMentions.push(m);
            else if (m) unclassifiedSpMentions.push(m);
        }

        model.mergedOps = mergeAndDedupeOps(model.ophSurgeries, ophExtraMentions);
        const seenUnclassified = new Set();
        model.unclassifiedSpOps = [];
        for (const u of unclassifiedSpMentions) {
            const key = `${u.exactDate || ''}|${cleanText(u.procedure || '').toLowerCase()}`;
            if (seenUnclassified.has(key)) continue;
            seenUnclassified.add(key);
            model.unclassifiedSpOps.push(u);
        }

        model.nhiOphMedRecords = collectNhiOphMedRecords(model.progressNote?.nhiMedNote);
        model.nhiOphMedLines = formatOphMedScheduleLines(model.nhiOphMedRecords);
        model.emrOphMedRecords = collectEmrOphMedRecords(model.eyeDrops);
        model.emrOphMedLines = formatOphMedScheduleLines(model.emrOphMedRecords);
        model.allOphMedLines = formatOphMedScheduleLines([
            ...model.emrOphMedRecords,
            ...model.nhiOphMedRecords,
        ]);

        model.pastHistory = parsePastHistoryFromTexts(
            textSources.filter((s) => !s.onlyFindings),
            model.allergies,
            model.mergedOps
        );

        const findingSources = [];
        const opdObjs = textSources.filter((s) => s.onlyFindings);
        for (const s of opdObjs) {
            findingSources.push({ date: s.date, sourceLabel: 'OPD', sourceDetail: s.sourceDetail, priority: 2, text: s.text });
        }
        for (const s of textSources) {
            if (s.onlyFindings || s.onlyPastHx) continue;
            if (s.sourceLabel === 'OPD') continue;
            const fText = Object.prototype.hasOwnProperty.call(s, 'findingsText') ? s.findingsText : s.text;
            if (!fText) continue;
            findingSources.push({ date: s.date, sourceLabel: s.sourceLabel, sourceDetail: s.sourceDetail, priority: s.priority, text: fText });
        }
        model.localFindings = collectLocalFindings(findingSources);
        return model;
    }

    // ═════════════════════════════════════════════
    // 6. 一站式載入病人眼科資料
    // ═════════════════════════════════════════════

    function mergeUpcomingAppointments(primaryList = [], secondaryList = []) {
        const merged = [];
        const seen = new Set();
        const add = (item) => {
            if (!item || !item.date) return;
            const docKey = cleanText(item.doctor || '').replace(/^Dr\.?\s*/i, '');
            const key = `${item.date}|${docKey}`;
            if (seen.has(key)) return;
            seen.add(key);
            merged.push(item);
        };
        for (const item of primaryList) add(item);
        for (const item of secondaryList) add(item);
        merged.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.doctor || '').localeCompare(b.doctor || ''));
        return merged;
    }

    async function loadPatientOphData(ctx) {
        if (!ctx.session) throw new Error('抓不到 SESSION 參數，請確認頁面網址或重新開啟頁面');
        if (!ctx.personId && !ctx.chartNo) throw new Error('抓不到病人 ChartNo 或 PersonID');

        const errors = [];
        const identityWarnings = [];

        const treeUrl = ctx.personId
            ? buildEmrTreeUrl(ctx.origin, ctx.session, ctx.personId, ctx.hosp)
            : '';
        const firstUrl = ctx.personId
            ? buildPlaceHolderUrl(ctx.origin, ctx.session, { Func: 'FirstClinicsRecord', PersonID: ctx.personId, WinPup: 'True' })
            : '';
        const briefUrl = ctx.personId
            ? buildPlaceHolderUrl(ctx.origin, ctx.session, { Func: 'PatientBriefMedicalRecord', PersonID: ctx.personId, WinPup: 'True' })
            : '';
        const futureUrl = ctx.personId
            ? buildPlaceHolderUrl(ctx.origin, ctx.session, { Func: 'FutureSchedule', AccountIDSE: '', PersonID: ctx.personId, Hosp: '', WinPup: 'True' })
            : '';

        const [ophSettled, treeSettled, firstSettled, briefSettled, futureSettled, pnSettled] = await Promise.allSettled([
            ctx.chartNo ? queryOphReport(ctx) : Promise.reject(new Error('缺少 ChartNo')),
            treeUrl ? fetchWithTimeout(treeUrl).then((r) => r.text()) : Promise.reject(new Error('缺少 PersonID')),
            firstUrl ? fetchWithTimeout(firstUrl).then((r) => r.text()) : Promise.reject(new Error('缺少 PersonID')),
            briefUrl ? fetchWithTimeout(briefUrl).then((r) => r.text()) : Promise.reject(new Error('缺少 PersonID')),
            futureUrl ? fetchWithTimeout(futureUrl).then((r) => r.text()) : Promise.reject(new Error('缺少 PersonID')),
            fetchProgressNoteInfo(ctx),
        ]);

        let ophReport = null;
        if (ophSettled.status === 'fulfilled') {
            const mismatch = verifyIdentityMatch(ctx.banner, ophSettled.value.meta);
            if (mismatch) identityWarnings.push(`眼科登記系統：${mismatch}`);
            else ophReport = ophSettled.value;
        } else {
            errors.push(`眼科登記系統失敗：${ophSettled.reason?.message || ophSettled.reason}`);
        }

        let treeData = {
            titleMeta: {},
            opdVisits: [],
            upcomingOpdVisits: [],
            upcomingOpdCount: 0,
            olderOpdVisits: [],
            deptClinicAccountIds: [],
            surgeries: [],
            admissions: [],
            olderAdmissions: [],
            consults: [],
        };
        if (treeSettled.status === 'fulfilled') {
            const parsedTree = parseOphEmrTreeHtml(treeSettled.value, ctx.origin, ctx.session, ctx.personId, ctx.hosp);
            const mismatch = verifyIdentityMatch(ctx.banner, parsedTree.titleMeta);
            if (mismatch) identityWarnings.push(`EMR 目錄：${mismatch}`);
            else treeData = parsedTree;
        } else {
            errors.push(`EMR 目錄失敗：${treeSettled.reason?.message || treeSettled.reason}`);
        }

        let firstClinics = { hasHistory: false, firstDate: '', lastDate: '', totalVisits: 0, records: [] };
        if (firstSettled.status === 'fulfilled') {
            firstClinics = parseOphFirstClinicsHtml(firstSettled.value);
        } else {
            errors.push(`終生門診總覽失敗：${firstSettled.reason?.message || firstSettled.reason}`);
        }

        let briefData = {
            identity: {},
            allergies: { available: false, hasTable: false, hasExplicitNegative: false, note: '', items: [] },
            eyeDrops: [],
            surgeries: [],
            admissions: [],
            nursingHistoryText: '',
        };
        if (briefSettled.status === 'fulfilled') {
            const parsedBrief = parseOphBriefMedicalRecordHtml(briefSettled.value);
            const mismatch = verifyIdentityMatch(ctx.banner, parsedBrief.identity);
            if (mismatch) identityWarnings.push(`病歷摘要：${mismatch}`);
            else briefData = parsedBrief;
        } else {
            errors.push(`近期用藥／過敏失敗：${briefSettled.reason?.message || briefSettled.reason}`);
        }

        let futureAppointments = [];
        if (futureSettled.status === 'fulfilled') {
            futureAppointments = parseOphFutureScheduleHtml(futureSettled.value);
        } else {
            errors.push(`未來門診預約失敗：${futureSettled.reason?.message || futureSettled.reason}`);
        }

        const progressNote = pnSettled.status === 'fulfilled'
            ? pnSettled.value
            : { available: false, url: '', admission: null, latestProgress: null };

        const ophReportVa = ophReport?.va || { od: null, os: null };
        const ophReportIop = ophReport?.iop || { od: null, os: null };
        let va = { od: ophReportVa.od, os: ophReportVa.os };
        let iop = { od: ophReportIop.od, os: ophReportIop.os };

        // 階段二：抓各眼科醫師最新門診 HTML（供 s/p、Past Hx、Local Findings、用藥側別與最新 VA/IOP）
        // 以及最新 1 筆眼科住院之出院病摘 / 入院紀錄 HTML
        const parsedOpdNotes = [];
        const fetchedOpdUrls = new Set();
        const opdSummary = summarizeOpdByDoctor(treeData.opdVisits, treeData.upcomingOpdVisits);
        const priorityVisits = opdSummary.recentByDoctor.slice(0, MAX_OPD_DOCTOR_FETCH);
        const needVaIopFallback = () => !va.od || !va.os || !iop.od || !iop.os;

        const opdQueue = [...priorityVisits];
        if (needVaIopFallback()) {
            const extraSource = treeData.opdVisits.length
                ? treeData.opdVisits
                : (firstClinics.hasHistory ? treeData.olderOpdVisits : []);
            for (const v of extraSource) {
                if (opdQueue.length >= MAX_OPD_FALLBACK_FETCH) break;
                if (v.htmlUrl && !opdQueue.some((q) => q.htmlUrl === v.htmlUrl)) {
                    opdQueue.push(v);
                }
            }
        }

        const parsedDischarges = [];
        const parsedAdmissions = [];
        const latestDischAdm = treeData.admissions.find((a) => a.dischargeHtmlUrl) || treeData.admissions[0];
        const latestAdm = treeData.admissions[0];

        const opdFetchTasks = opdQueue
            .filter((v) => v.htmlUrl && !fetchedOpdUrls.has(v.htmlUrl))
            .map(async (visit) => {
                fetchedOpdUrls.add(visit.htmlUrl);
                try {
                    const html = await fetchWithTimeout(visit.htmlUrl).then((r) => r.text());
                    const parsed = parseOpdNoteHtml(html);
                    if (parsed.meta.dept && !OPH_DEPT_RE.test(parsed.meta.dept)) return null;
                    if (!parsed.meta.accountIdse && visit.accountIdse) {
                        parsed.meta.accountIdse = visit.accountIdse;
                    }
                    if (!parsed.hasClinicalContent && !(parsed.prescriptions && parsed.prescriptions.length)) return null;
                    return parsed;
                } catch {
                    return null;
                }
            });

        const admTasks = [];
        if (latestDischAdm?.dischargeHtmlUrl) {
            admTasks.push(
                fetchWithTimeout(latestDischAdm.dischargeHtmlUrl)
                    .then((r) => r.text())
                    .then((html) => {
                        const parsedDisch = parseDischargeSummaryHtml(html);
                        parsedDischarges.push({
                            date: latestDischAdm.date,
                            accountIdse: latestDischAdm.accountIdse || '',
                            ...parsedDisch,
                        });
                    })
                    .catch(() => {})
            );
        }
        if (latestAdm?.admissionHtmlUrl) {
            admTasks.push(
                fetchWithTimeout(latestAdm.admissionHtmlUrl)
                    .then((r) => r.text())
                    .then((html) => parsedAdmissions.push({ date: latestAdm.date, text: parseSimpleNoteBodyText(html) }))
                    .catch(() => {})
            );
        }

        const [opdResults] = await Promise.all([
            Promise.all(opdFetchTasks),
            Promise.all(admTasks),
        ]);

        for (const parsed of opdResults) {
            if (parsed) parsedOpdNotes.push(parsed);
        }
        parsedOpdNotes.sort((a, b) => (b.meta?.visitDate || '').localeCompare(a.meta?.visitDate || ''));

        if (futureSettled.status !== 'fulfilled' && parsedOpdNotes.length) {
            const fallbackFuture = [];
            for (const opd of parsedOpdNotes) {
                for (const item of opd.futureSchedule || []) {
                    if (OPH_DEPT_RE.test(item.dept || '') || OPH_DEPT_RE.test(item.subDept || '')) {
                        fallbackFuture.push(item);
                    }
                }
            }
            futureAppointments = mergeUpcomingAppointments(futureAppointments, fallbackFuture);
        }
        const upcomingOpdVisits = mergeUpcomingAppointments(futureAppointments, treeData.upcomingOpdVisits);

        if (needVaIopFallback() && parsedOpdNotes.length) {
            const merged = mergeOpdFallbackVaIop(va, iop, parsedOpdNotes);
            va = merged.va;
            iop = merged.iop;
        }

        const admissionsWithDischarge = (treeData.admissions || []).map((adm) => {
            const briefMatch = (briefData.admissions || []).find((b) => OPH_DEPT_RE.test(b.dept) && b.admitDate === adm.date);
            const dischMatch = parsedDischarges.find((d) => (
                (adm.accountIdse && d.accountIdse && adm.accountIdse === d.accountIdse)
                || (d.date && adm.date && d.date === adm.date)
            ));
            return {
                ...adm,
                dischargeDate: adm.dischargeDate || briefMatch?.dischargeDate || dischMatch?.dischargeDate || '',
            };
        });

        const { ophSurgeries, otherSurgeries } = classifySurgeries(
            treeData.surgeries,
            briefData.surgeries,
            treeData.opdVisits,
            admissionsWithDischarge
        );
        const { admissions, olderAdmissions } = enrichAdmissions(
            treeData.admissions,
            briefData.admissions,
            treeData.olderAdmissions,
            treeData.opdVisits,
            ophSurgeries
        );
        const eyeDrops = applyEyeDropRoutes(briefData.eyeDrops, parsedOpdNotes);

        const patientMeta = {
            name: ctx.banner?.name || treeData.titleMeta?.name || briefData.identity?.name || '',
            sex: ctx.banner?.sex || treeData.titleMeta?.sex || briefData.identity?.sex || '',
            age: ctx.banner?.age || treeData.titleMeta?.age || briefData.identity?.age || '',
            dob: ctx.banner?.dob || treeData.titleMeta?.dob || briefData.identity?.dob || '',
            chartNo: ctx.chartNo || briefData.identity?.chartNo || '',
        };

        const model = {
            ctx,
            patientMeta,
            fetchedAt: nowMs(),
            firstClinics,
            opdVisits: treeData.opdVisits,
            upcomingOpdVisits,
            upcomingOpdCount: upcomingOpdVisits.length,
            olderOpdVisits: treeData.olderOpdVisits,
            ophSurgeries,
            otherSurgeries,
            mergedOps: [],
            admissions,
            olderAdmissions,
            consults: treeData.consults,
            ophReportVa,
            ophReportIop,
            va,
            iop,
            eyeDrops,
            allergies: briefData.allergies,
            nursingHistoryText: briefData.nursingHistoryText,
            parsedOpdNotes,
            parsedDischarges,
            parsedAdmissions,
            progressNote,
            pastHistory: null,
            localFindings: { latest: null, snapshots: [] },
            errors,
            identityWarnings,
        };

        return recomputeDerivedClinicalData(model);
    }

    const api = {
        VERSION,
        OPH_REPORT_YEARS,
        MAX_OPD_FALLBACK_FETCH,
        MAX_OPD_DOCTOR_FETCH,
        OPH_SURGERY_KEYWORDS_RE,
        OPH_MED_NAME_RE,
        OPH_DEPT_RE,
        OPH_WARD_RE,
        STANDARD_PMH_ORDER,
        STANDARD_PMH_CANONICAL,
        LOCAL_FINDING_DEFS,
        STRICT_OPH_FINDING_KEYS,
        LOCAL_FINDING_EN_STOP_RE,
        LOCAL_FINDING_ZH_STOP_RE,
        LOCAL_FINDING_STRUCT_STOP_RE,
        isLocalFindingStopLine,
        isOphMedication,
        isOphOpProcedure,
        normalizeMedMatchKey,
        formatOphMedItem,
        collectEmrOphMedRecords,
        collectNhiOphMedRecords,
        formatOphMedScheduleLines,
        parseOphEmrTreeHtml,
        parseOphFirstClinicsHtml,
        parseOphBriefMedicalRecordHtml,
        parseOphFutureScheduleHtml,
        summarizeOpdByDoctor,
        classifySurgeries,
        enrichAdmissions,
        extractStatusPostOps,
        mergeAndDedupeOps,
        isValidClinicalValue,
        formatEyeRefraction,
        parseOphReportJson,
        ophDateRange,
        queryOphReport,
        splitVaEyeSegment,
        parseVaLine,
        parseIopLine,
        extractVaIopFromText,
        selectLatestVaIop,
        parseOpdNoteHtml,
        mergeOpdFallbackVaIop,
        applyEyeDropRoutes,
        parseOphHxTokens,
        parsePmhBody,
        parsePastHistoryFromTexts,
        parseLocalFindings,
        collectLocalFindings,
        formatLocalFindingsLines,
        formatConsultImportText,
        formatEyeVaInline,
        formatVaSummaryLine,
        formatIopSummaryLine,
        formatOpdSummaryLines,
        formatSummaryText,
        recomputeDerivedClinicalData,
        loadPatientOphData,
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else if (!root.NTUHOph) root.NTUHOph = api;
}(typeof window !== 'undefined' ? window : globalThis));
