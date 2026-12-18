// ==UserScript==
// @name         NTUH Progress Note Filler
// @namespace    http://tampermonkey.net/
// @version      1.83
// @description  從筆記區自動解析病程筆記並填入 Progress Note / Weekly Summary 欄位，模板改為下拉選單統一管理：Duty note / Primary note 於首次使用時種入 localStorage，與使用者自訂模板一視同仁（皆可新增/編輯/刪除/匯出匯入，並可「加回預設」取回原始版本），管理視窗左側清單可拖曳調整上下順序、同步到下拉選單，選好按「填入」即自動新增 note、貼上並暫存。今日更新／填入progress／填入weekly 三鍵按下時自動抓取 primary note（免先手動抓）；填入progress/weekly 並自動點「新增Progress/Weekly」開表單、確認 PAP 展開後填入。「抓取全部data」按鈕手動觸發 data-helper 引擎，取回十一來源（生命徵象/導管/照會/飲食/護理交班筆記/今日護理紀錄/影像/藥歷/處方/檢驗），以右側區塊＋左側兩區塊（交班筆記/今日護理紀錄）呈現。筆記須符合 primary note 格式（含 [Today's Events] / [Course] / [Assessment] / [Diagnosis] / [Plans] 區塊）。需搭配 progress-note-data-helper 使用。「📥 Ditto admission note」按鈕不需 primary note：直接以 GetNoteTableContent 取回入院紀錄，臆斷→Problem、O:/Objective:→Assessment、最底下的 P:/Plan:→Plan，新增 progress 貼入 PAP 後按確認。「匯出到交班單」把 primary note 整理成交班單欄位並暫存，收集完可下載橫向 A4 的 Excel，每位病人一頁。
// @author       潘岳彤
// @match        https://ihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/InsertProgressNoteContent.aspx*
// @match        https://hchihisaw.ntuh.gov.tw/WebApplication/InPatient/Ward/InsertProgressNoteContent.aspx*
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/news2.js
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/handover-sheet.js
// @require      https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lib/ntuh-asmx.js
// @updateURL    https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/progress-note-filler.user.js
// @downloadURL  https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/progress-note-filler.user.js
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    /* global NTUHHandover */

    // HIS 頁面的 date.js 覆寫了 Date.now（回傳 Date 物件而非數字）與 Date.prototype.toString（吃 format 參數），
    // 所以 `Date.now().toString(36)` 之類的寫法會直接丟 TypeError。全 script 一律走這個安全版取毫秒。
    function nowMs() { return new Date().getTime(); }

    // ─────────────────────────────────────────────
    // Duty Note 模板
    // ─────────────────────────────────────────────
    const DUTY_TITLE = 'Duty Note';
    const DUTY_TPL = `I was informed around 00:00 that the patient experienced
Upon visiting, the patient was clear and oriented, with non-toxic looking. The vital signs were T/P/R:  , BP:  mmHg. The saturation was  % under ambient air, the blood sugar by one touch was   mg/dl.
------------------------[Assessment]---------------------------
[Hx]
The patient reported,
While denied
[PE]
#. HENNT: Pink conj. , anicteric sclera, thrush/palpible LN -/-
#. Heart: Regular rhythm, no murmurs
#. Chest: Clear BS,  crackles/wheezing/stridor (-/-/-)
#. Abd: No tenderness, rebound/guarding (-/-), Macburney/Murphy (-/-)
#. Uro: kncoking tenderness(-)
#. Soft tissue: bedsores(-), arthralgia(-), pitting edema(-)
#. Tubes: no turbid/bloody fluid in
[NE]
#. Conscious: Clear and oriented, E4V5M6
#. Speech: dysarthria/aphasia: -/-
#. CN2346: VA/VF/EOM intact, reflex +/+, nystagmus(-),  ptosis(-)
   CN57: sensory/motor intact, no facial palsy
   CN8: No obvious auditory impairment
   CN91012: uvula/tongue deviation(-/-), dystharia(-)
   CN11: SCM/Trapezius power: intact
#. Motor: MP(P/D): RUE 5/5, LUE 5/5, RLE 5/5, LLE 5/5
   Fasciculation(-), Pronator drift(-), Rigidity/Spasticity(-/-)
#. Sensory: Light touch: symmetric in four limbs and bil. face
#. Reflex: Biceps 2/2, brachioradialis 2/2 Knee 2/2, Ankle 2/2
   Barbinski sign -/-
#. Cerebellar: FNF -/-, RAM -/-, Gait/Romberg/Tandem intact
[POCUS]
#. Heart: EPSS<1cm, no pericardial effusions, good LV motion
#. Lung:
    Right: A pattern, barcode sign(-), pleural effusion(-)
    Left:   A pattern, barcode sign(-), pleural effusion(-)
#. Abd: IVC:  cm, no GB swelling, no obvious liver lesion, no hydronephrosis, no ascites (deepest  cm)
#. DVT: Femoral vein L/R (-/-), Popliteal vein (-/-)
----------------------[Tentative Ddx]-------------------------
#. Suspected
------------------------[Plan]---------------------------
[Workup]
#. Lab: CBC/DC, Renal/Liver/Coagulation function, Electrolytes
#. Image: CXR, KUB, NCCT
#. 12 lead EKG: showed NSR
#. Septic w/u: B/C*2, U/A, U/C, S/C, nasal swabs
[Initial Management]
#. Prescribed   for symptom control
#. Antibiotics was upgraded from  to  for
#. Component therapy: pRBC  U, Plt  U, FFP  U, Cryo  U
#. O2 support with  , keep SpO2 >95%
#. Levophed 2amp/250D5W run ml/hr to keep MAP>65mmHg
#. Close monitor vital signs, GCS
#. Informed senior R (#), and the doctor ordered
#. Consulted   specialist R (#), and the doctor ordered
-------------------------[Lab]---------------------------
------------------------[Image]----------------------------
#. CXR: no obvious new lesion, sharp CP angle, no cardiomegaly
#. KUB: prominent bowel gas, no ileus pattern, no ureter stone
#. Brain NCCT: no hemorrhage, no midline shift
------------------------[Afterward]---------------------------
I visited the patient again on 0/0 00:00,
I was informed relieved of symptoms around 0/0 00:00,
#. The fever subsided to  °C after Acetal was given.
#. The fever persisted despite Acetal administration, acetamol was given for better fever control
#. The O2 demend remains / was titrated / was tapered to NC?L / mask %L / BiPAP
#. The Levophed remains / was titrated / was tapered to ?? ml/hr
#. The duty CR visited and
#. The VS visited and
#. The nasal swab of COVID / Influenza revealed positive result, quarantine  was arranged`;

    // Primary note 模板（格式須與 primary-note-format.md 一致）
    const PRIMARY_TITLE = 'Primary note';
    const PRIMARY_TPL = `----------------------[Today's Events]------------------------


--------------------------[Plans]-----------------------------
[]

[]

[預]

------------------------[Diagnosis]---------------------------
[Active]

[Underlying]

[Resolved]

------------------------[Assessment]-------------------------
[Lab]



------------------------[Course]------------------------------

After the admission, the patient was in stable condition, the physical examination showed no abnormal findings, the lab data revealed normal hemogram, coagulation, liver, and kidney function, electrolytes level are within normal limits. The CXR showed no definite lesion, sharp CP angle and no cardiomegaly. The EKG revealed normal sinus rhythm.`;

    // 通用：把 title/content 填進 blank note 欄位（duty、primary 共用），autoConfirm 時暫存
    function fillBlankNote(title, content, autoConfirm = true) {
        const contentId = 'NTUHWeb1_BlankNoteMainTab_txbBlankContnt';
        const titleId = 'NTUHWeb1_BlankNoteMainTab_txbBlankTitle';
        if (!document.getElementById(contentId)) {
            return { ok: false, reason: '找不到 Blank Note 欄位，請先切到該分頁' };
        }
        fillField(titleId, title);
        fillField(contentId, content);
        document.getElementById(contentId).focus();
        if (autoConfirm) {
            setTimeout(() => {
                const saveBtn = document.getElementById('NTUHWeb1_BlankNoteMainTab_Button1');
                if (saveBtn) saveBtn.click();
            }, 300);
        }
        return { ok: true };
    }

    // ─────────────────────────────────────────────
    // 自訂模板（存 localStorage，使用者自己新增／編輯／刪除）
    // 每筆：{ id, name, title, content, target: 'blank' | 'notebook' }
    //   blank    = 右側「新增Note」free note（duty note 走的那條）
    //   notebook = 左上角筆記本「新增筆記」（primary note 走的那條）
    // ─────────────────────────────────────────────
    const TPL_STORE_KEY = 'ntuh_custom_templates';

    function loadTemplates() {
        try {
            const arr = JSON.parse(localStorage.getItem(TPL_STORE_KEY) || '[]');
            return Array.isArray(arr) ? arr.filter((t) => t && t.id && typeof t.content === 'string') : [];
        } catch (e) { return []; }
    }
    // 寫入後立刻讀回驗證——localStorage 在某些環境（隱私模式、企業政策、配額滿）會靜默或丟例外
    // 回傳 null 代表成功，否則回傳錯誤字串（呼叫端要顯示給使用者，別靜默吞掉）
    function saveTemplates(list) {
        let json;
        try { json = JSON.stringify(list); } catch (e) { return 'JSON 序列化失敗：' + e.message; }
        try { localStorage.setItem(TPL_STORE_KEY, json); }
        catch (e) { return 'localStorage 寫入被拒：' + (e.name || '') + ' ' + (e.message || ''); }
        const back = localStorage.getItem(TPL_STORE_KEY);
        if (back !== json) return 'localStorage 寫入後讀回不一致（可能被瀏覽器政策擋下）';
        console.log('[NTUH filler] 已儲存自訂模板', list.length, '筆');
        return null;
    }
    function newTemplateId() { return 't' + String(nowMs()) + '-' + String(Math.floor(Math.random() * 1e6)); }

    // 預設模板：Duty / Primary。首次使用時種進 localStorage 後就跟自訂模板一視同仁（可改可刪），
    // 改壞了可在管理視窗按「加回預設」重新拿一份原始版本。
    const DEFAULT_TEMPLATES = [
        { name: '🌙 Duty note', title: DUTY_TITLE, content: DUTY_TPL, target: 'blank' },
        { name: '🗒 Primary note', title: PRIMARY_TITLE, content: PRIMARY_TPL, target: 'notebook' },
    ];
    const TPL_SEED_KEY = 'ntuh_custom_templates_seeded';

    function defaultTemplatesCopy() {
        return DEFAULT_TEMPLATES.map((t) => Object.assign({ id: newTemplateId() }, t));
    }
    // 只在「從未種過」時種一次——已種過就算使用者把兩筆都刪了也不再自動長回來
    function seedTemplatesOnce() {
        let seeded;
        try { seeded = localStorage.getItem(TPL_SEED_KEY); } catch (e) { return; }
        if (seeded === '1') return;
        const list = loadTemplates();
        const err = saveTemplates(list.concat(defaultTemplatesCopy()));
        if (err) { console.warn('[NTUH filler] 種入預設模板失敗：' + err); return; }
        try { localStorage.setItem(TPL_SEED_KEY, '1'); } catch (e) { /* noop */ }
    }

    // ─────────────────────────────────────────────
    // 把 Today's Events 裡按日期分塊
    // ─────────────────────────────────────────────
    function parseDayBlocks(text) {
        const lines = text.split('\n');
        const blocks = [];
        let current = null;

        for (const line of lines) {
            if (/^\d{1,2}\/\d{1,2}\s*$/.test(line.trim())) {
                if (current) blocks.push(current);
                current = { date: line.trim(), content: line.trim() + '\n' };
            } else if (current) {
                current.content += line + '\n';
            }
        }
        if (current) blocks.push(current);
        return blocks;
    }

    // ─────────────────────────────────────────────
    // 解析筆記內容
    // ─────────────────────────────────────────────
    function parseNote(text) {
        const result = {
            todayEvents: '',
            plans: '',
            diagnosis: '',
            assessment: '',
            lastCourse: '',
            lastFourCourse: '',
        };

        const getSection = (label) => {
            const escapedLabel = label.replace(/['’]/g, "[’']");
            const re = new RegExp(
                `-*\\s*\\[${escapedLabel}\\]\\s*-*\\n([\\s\\S]*?)(?=\\n*-{5,}\\[|$)`, 'i'
            );
            const m = text.match(re);
            return m ? m[1].trim() : '';
        };

        const eventsRaw = getSection("Today's Events");
        const dayBlocks = parseDayBlocks(eventsRaw);
        if (dayBlocks.length >= 1) {
            result.todayEvents = dayBlocks[dayBlocks.length - 1].content.trim();
        }

        result.plans = getSection('Plans');
        result.diagnosis = getSection('Diagnosis');
        result.assessment = getSection('Assessment');

        const courseRaw = getSection('Course');
        const courseParas = courseRaw.split(/\n{2,}/);
        result.lastCourse = courseParas[courseParas.length - 1].trim();

        const lastFour = courseParas.slice(-4).map(p => p.trim()).filter(p => p);
        result.lastFourCourse = lastFour.join('\n\n');

        return result;
    }

    // ─────────────────────────────────────────────
    // 填入欄位
    // ─────────────────────────────────────────────
    function fillField(id, value) {
        const el = document.getElementById(id);
        if (!el) {
            console.warn('[NoteFiller] 找不到欄位：', id);
            return false;
        }
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('click', { bubbles: true }));
        return true;
    }

    // ─────────────────────────────────────────────
    // 確認／暫存：所有入口共用同一段（填入 progress、Ditto admission note、舊的 autoConfirm）
    //   以前這個 .click() 在三個地方各寫一次（同一個 id 抄三次），改一處會漏另外兩處。
    // ─────────────────────────────────────────────
    function clickById(id) {
        const btn = document.getElementById(id);
        if (!btn) return false;
        try { btn.click(); return true; } catch (e) { return false; }
    }

    // Progress 的「確認」；delayMs > 0 時延後按（沿用舊 autoConfirm 的行為）
    function confirmProgressNote(delayMs = 0) {
        if (delayMs > 0) {
            setTimeout(() => { clickById('NTUHWeb1_ProgressNoteMainTab_btnConfirmProgressNote'); }, delayMs);
            return true;
        }
        return clickById('NTUHWeb1_ProgressNoteMainTab_btnConfirmProgressNote');
    }

    // Weekly 的「暫存」
    function saveWeeklySummary(delayMs = 0) {
        if (delayMs > 0) {
            setTimeout(() => { clickById('NTUHWeb1_WeeklySummaryMainTab_btnSaveWeeklySummary'); }, delayMs);
            return true;
        }
        return clickById('NTUHWeb1_WeeklySummaryMainTab_btnSaveWeeklySummary');
    }
    // ─────────────────────────────────────────────
    // 填入 Progress Note
    // ─────────────────────────────────────────────
    function fillProgressNote(noteText, autoConfirm = true) {
        const parsed = parseNote(noteText);
        const results = [];

        if (parsed.todayEvents) {
            results.push({
                field: 'Subjective',
                ok: fillField('NTUHWeb1_ProgressNoteMainTab_txbSubject', parsed.todayEvents)
            });
        } else {
            results.push({ field: 'Subjective', ok: false, reason: '找不到 Today\'s Events' });
        }

        if (parsed.lastCourse) {
            results.push({
                field: 'Brief Summary of Yesterday',
                ok: fillField('NTUHWeb1_ProgressNoteMainTab_tabBrifSummaryOfYesterday', parsed.lastCourse)
            });
        }

        results.push({
            field: 'Assessment of Catheterization',
            ok: fillField('NTUHWeb1_ProgressNoteMainTab_txbBSIBundle', 'nil')
        });

        if (parsed.diagnosis) {
            results.push({
                field: 'PAP 1 — Problem',
                ok: fillField('NTUHWeb1_ProgressNoteMainTab_ucPAP_txbProblem1', parsed.diagnosis)
            });
        }

        if (parsed.assessment) {
            results.push({
                field: 'PAP 1 — Assessment',
                ok: fillField('NTUHWeb1_ProgressNoteMainTab_ucPAP_txbAssessment1', parsed.assessment)
            });
        }

        if (parsed.plans) {
            results.push({
                field: 'PAP 1 — Plan',
                ok: fillField('NTUHWeb1_ProgressNoteMainTab_ucPAP_txbPlan1', parsed.plans)
            });
        }

        if (autoConfirm) confirmProgressNote(500);

        return results;
    }

    // ─────────────────────────────────────────────
    // Ditto admission note：把入院紀錄的內容帶進新 progress 的 PAP
    //   資料來源＝在 progress 頁「選 admission note」時的同一個呼叫
    //   POST .../ProgressNoteControl/Service/Notes.asmx/GetNoteTableContent
    //   Problem    ← 臆斷(Tentative Diagnosis) 區塊
    //   Assessment ← 醫療需求與治療計畫區塊內的 O: / Objective:
    //   Plan       ← 同區塊最底下的 P: / Plan:
    // ─────────────────────────────────────────────
    const NOTE_TABLE_URL = '/WebApplication/InPatient/Ward/ProgressNoteControl/Service/Notes.asmx/GetNoteTableContent';
    const ADMISSION_NOTE_TYPE = 'admission';
    const ADMISSION_EMR_DOC_CODE = 'A00014'; // 入院紀錄的 EMR 文件代碼
    const PAP_FIELD_IDS = {
        problem: 'NTUHWeb1_ProgressNoteMainTab_ucPAP_txbProblem1',
        assessment: 'NTUHWeb1_ProgressNoteMainTab_ucPAP_txbAssessment1',
        plan: 'NTUHWeb1_ProgressNoteMainTab_ucPAP_txbPlan1'
    };

    const DIAGNOSIS_HEADER_RE = /(?:臆\s*斷\s*[（(]\s*Tentative\s*Diagnosis\s*[)）]|Tentative\s*Diagnosis)/i;
    const CAREPLAN_HEADER_RE = /(?:醫療需求\s*(?:與|和)?\s*治療計畫\s*[（(]\s*Medical\s*Needs\s*(?:and|＆|&)\s*Care\s*Plan\s*[)）]|Medical\s*Needs\s*(?:and|＆|&)\s*Care\s*Plan)/i;
    // 入院紀錄的固定段標：出現就代表前一個區塊結束
    const SECTION_BOUNDARIES = [
        /^臆\s*斷/, /^Tentative\s*Diagnosis/i,
        /^醫療需求/, /^Medical\s*Needs/i,
        /^出院規劃/, /^Discharge\s*Planning/i,
        /^主治醫師評論/, /^VS\s*Comment/i,
        /^醫師姓名/, /^病理報告/, /^影像報告/, /^檢查紀錄/, /^檢驗紀錄/,
        /^身體診察/, /^病史/, /^主訴/, /^系統性回顧/, /^社會心理相關評估/
    ];

    // note 表格 HTML → 純文字（<br> 與 </tr>/</div> 轉成換行，避免整段黏成一行）
    function noteHtmlToText(html) {
        const CR = new RegExp(String.fromCharCode(13), 'g');
        const decoded = String(html || '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<\s*br\s*\/?>/gi, '\n')
            .replace(/<\/(?:td|th)>/gi, ' ')
            .replace(/<\/(?:tr|div|p|li|table|h1|h2|h3)>/gi, '\n')
            .replace(/<[^>]*>/g, '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#0*39;|&apos;/gi, "'")
            .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(Number(d)))
            .replace(/&#x([0-9a-f]+);/gi, (m, h2) => String.fromCharCode(parseInt(h2, 16)))
            .replace(/&amp;/gi, '&')
            .replace(CR, '')
            .replace(/\u00a0/g, ' ');
        return decoded
            .split('\n').map((line) => line.replace(/[ \t]+$/, '')).join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    // 取「標題行之後、下一個段標之前」的內容（標題行自身帶的殘餘也算）
    function sliceNoteSection(text, headerRe) {
        const lines = String(text || '').split('\n');
        const start = lines.findIndex((line) => headerRe.test(line.trim()));
        if (start < 0) return '';
        const out = [];
        const rest = lines[start].trim().replace(headerRe, '').replace(/^[\s:：]+/, '');
        if (rest) out.push(rest);
        for (let i = start + 1; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (trimmed && SECTION_BOUNDARIES.some((re) => re.test(trimmed))) break;
            out.push(lines[i]);
        }
        return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    const SOAP_LABEL_WORDS = {
        o: ['o', 'objective', 'objectives'],
        a: ['a', 'assessment'],
        p: ['p', 'plan', 'plans']
    };

    // 認標籤行：「O:」「o：」「[O]」「<O>」「Objective:」「單獨一行的 O」
    function matchSoapLabel(line, words) {
        const src = String(line || '').trim();
        let m = /^[\s\-*•‧·]*[\[<（(]\s*([A-Za-z]{1,12})\s*[\]>）)]\s*[：:]?\s*(.*)$/.exec(src);
        if (!m) m = /^[\s\-*•‧·]*([A-Za-z]{1,12})\s*[：:]\s*(.*)$/.exec(src);
        if (!m) {
            const bare = src.replace(/^[\s\-*•‧·]+/, '').replace(/[：:]+$/, '').trim().toLowerCase();
            return words.includes(bare) ? { inline: '' } : null;
        }
        return words.includes(m[1].toLowerCase()) ? { inline: (m[2] || '').trim() } : null;
    }

    function findSoapLabel(lines, words, from) {
        for (let i = from; i < lines.length; i++) {
            const hit = matchSoapLabel(lines[i], words);
            if (hit) return { index: i, inline: hit.inline };
        }
        return null;
    }

    // Plan 區塊的收尾：Treatment Goal 這類附註不帶進 plan
    const PLAN_STOP_RE = /^(?:treat(?:ment)?\s*goals?|治療目標|照護目標)\s*[:：]?/i;
    function findPlanEnd(lines, from) {
        for (let i = from + 1; i < lines.length; i++) {
            if (PLAN_STOP_RE.test(String(lines[i]).trim())) return i;
        }
        return lines.length;
    }

    function joinSoapBody(lines, start, endExclusive, inline) {
        const body = lines.slice(start + 1, endExclusive);
        const out = inline ? [inline].concat(body) : body;
        return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    // ─────────────────────────────────────────────
    // 第二種 SOAP 樣式：橫幅分段
    //   =========Subjective=========
    //   =========Assessment=========
    //   =========Diagnosis==========
    //   ==========Plan=============
    //   ===ITEMS TO VERIFY===
    //   → Problem ← Diagnosis、Assessment ← Assessment、Plan ← Plan（不含 ITEMS TO VERIFY）
    // ─────────────────────────────────────────────
    const BANNER_RE = new RegExp('^\s*={3,}\s*([^=]{1,40}?)\s*={3,}\s*$');

    function normalizeBannerName(raw) {
        const name = String(raw || '').trim().toLowerCase();
        if (name === 's' || /subjective|主觀/.test(name)) return 'subjective';
        if (name === 'a' || /assessment|評估/.test(name)) return 'assessment';
        if (name === 'd' || /diagnos|臆斷|診斷/.test(name)) return 'diagnosis';
        if (name === 'p' || /plan|計畫|計劃/.test(name)) return 'plan';
        if (/items?\s*to\s*verify|待確認|待驗證/.test(name)) return 'verify';
        return 'other';
    }

    function splitBannerSections(text) {
        const lines = String(text || '').split('\n');
        const out = [];
        let current = null;
        lines.forEach((line) => {
            const m = BANNER_RE.exec(line.trim());
            if (m) {
                current = { name: normalizeBannerName(m[1]), lines: [] };
                out.push(current);
                return;
            }
            if (current) current.lines.push(line);
        });
        return out;
    }

    // 橫幅樣式 → { problem, assessment, plan }；不是這種樣式就回 null
    function parseBannerSoap(text) {
        const sections = splitBannerSections(text);
        if (!sections.length) return null;
        const pick = (key) => {
            const hit = sections.filter((sec) => sec.name === key)[0];
            return hit ? hit.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : '';
        };
        const diagnosis = pick('diagnosis');
        const assessment = pick('assessment');
        const plan = pick('plan');
        // 至少要兩段有內容才當成橫幅樣式，避免 HIS 模板裡一條分隔線就誤判
        if ([diagnosis, assessment, plan].filter(Boolean).length < 2) return null;
        return { problem: diagnosis, assessment: assessment, plan: plan };
    }

    // 判斷這份紀錄是哪一種樣式；兩者都不是就回 null（呼叫端據此放棄這組候選）
    function detectNoteFormat(text) {
        if (parseBannerSoap(text)) return 'banner';
        if (DIAGNOSIS_HEADER_RE.test(text) && CAREPLAN_HEADER_RE.test(text)) return 'his';
        return null;
    }
    // 入院紀錄純文字 → { problem, assessment, plan }
    function parseAdmissionSoap(text) {
        const banner = parseBannerSoap(text);
        if (banner && (banner.problem || banner.plan)) return banner;
        const problem = sliceNoteSection(text, DIAGNOSIS_HEADER_RE);
        const careplan = sliceNoteSection(text, CAREPLAN_HEADER_RE);
        const lines = careplan ? careplan.split('\n') : [];

        const o = findSoapLabel(lines, SOAP_LABEL_WORDS.o, 0);
        const a = o ? findSoapLabel(lines, SOAP_LABEL_WORDS.a, o.index + 1) : null;
        // P 從 A 之後開始找（沒有 A 就從 O 之後）；一律取「最底下」那個，
        // 才不會吃到 O 區塊裡自己寫的 Plan: 行
        const pFrom = a ? a.index + 1 : (o ? o.index + 1 : 0);
        let p = null;
        let cursor = pFrom;
        let hit = findSoapLabel(lines, SOAP_LABEL_WORDS.p, cursor);
        while (hit) {
            p = hit;
            cursor = hit.index + 1;
            hit = findSoapLabel(lines, SOAP_LABEL_WORDS.p, cursor);
        }
        const assessEnd = a ? a.index : (p ? p.index : lines.length);

        return {
            problem: problem,
            assessment: o ? joinSoapBody(lines, o.index, assessEnd, o.inline) : '',
            plan: p ? joinSoapBody(lines, p.index, findPlanEnd(lines, p.index), p.inline) : ''
        };
    }

    function pageHiddenValue(ids) {
        for (let i = 0; i < ids.length; i++) {
            const el = document.getElementById(ids[i]);
            if (el && String(el.value || '').trim()) return String(el.value).trim();
        }
        return '';
    }

    function pageQueryValue(name) {
        try {
            const search = (window.location && window.location.search) || '';
            return new URLSearchParams(search).get(name) || '';
        } catch (e) { return ''; }
    }

    // 入院紀錄的 CaseSeqNo / Version：優先找頁面上的 Type=admission;…;Version=…
    function findAdmissionDescriptor() {
        let html = '';
        try { html = document.documentElement ? document.documentElement.innerHTML : ''; } catch (e) { return null; }
        const m = /Type=admission;CaseSeqNo=(\d+);[^'"<]*?Version=(\d+)/i.exec(html);
        return m ? { caseSeqNo: m[1], version: m[2] } : null;
    }

    // 候選請求：頁面描述子優先，其次 hidden field，最後由最新版往回試（上限 12 次）
    function buildAdmissionRequests() {
        const accountIdse = pageHiddenValue(['hidAccountNo']) || pageQueryValue('AccountIDSE');
        const empNo = pageHiddenValue(['hiddenSkEmpNO', 'hidLoginEmpNo', 'hidEmpNo']);
        if (!accountIdse || !empNo) return [];
        const completeFlag = pageHiddenValue(['hiddenCompleteFlag']) || 'V';
        let emrDocCode = ADMISSION_EMR_DOC_CODE;
        try {
            const m = /EmrDocCode=([A-Z0-9]{4,12})/i.exec(document.documentElement.innerHTML);
            if (m) emrDocCode = m[1];
        } catch (e) { /* noop */ }

        const descriptor = findAdmissionDescriptor();
        const caseSeqs = [];
        if (descriptor) caseSeqs.push(descriptor.caseSeqNo);
        const fromPage = pageHiddenValue(['NTUHWeb1_hidCaseSeqNoRunatServer']);
        if (fromPage) caseSeqs.push(fromPage);
        caseSeqs.push('1'); // 第一次入院

        const versions = [];
        if (descriptor) versions.push(descriptor.version);
        ['9', '8', '7', '6', '5', '4', '3', '2', '1'].forEach((v) => versions.push(v));

        const requests = [];
        const seen = {};
        caseSeqs.forEach((cs) => {
            versions.forEach((v) => {
                const key = cs + '/' + v;
                if (seen[key]) return;
                seen[key] = true;
                requests.push({ accountIdse, empNo, completeFlag, emrDocCode, caseSeqNo: cs, version: v });
            });
        });
        return requests.slice(0, 12);
    }

    // Notes.asmx 的 payload（物件）。走共用 lib 時由 NTUHAsmx.call 負責 stringify，
    // 自己 fetch 的分支才補 JSON.stringify —— 同一份 body 不可以 stringify 兩次。
    function buildNoteTablePayload(req) {
        return {
            jsonstring: JSON.stringify({
                AccountIdse: req.accountIdse,
                CaseSeqNo: req.caseSeqNo,
                Version: req.version,
                EmpNo: req.empNo,
                EmrDocCode: req.emrDocCode,
                CompleteFlag: req.completeFlag
            }),
            notetype: ADMISSION_NOTE_TYPE
        };
    }

    function buildNoteTableBody(req) {
        return JSON.stringify(buildNoteTablePayload(req));
    }

    // asmx 內層物件 → { text, meta }（兩條路徑共用，結果必須一致）
    function toNoteTableResult(inner) {
        if (!inner || typeof inner !== 'object') return { text: '', meta: null };
        const text = inner.HTMLTable ? noteHtmlToText(inner.HTMLTable) : String(inner.Content || '').trim();
        return { text: text, meta: inner };
    }

    // 逐次候選請求，逾時上限放寬（這個端點偶爾慢，但 12 個候選不能無限等）
    const NOTE_TABLE_TIMEOUT_MS = 20000;

    // 有共用 lib（Tampermonkey 以外部資源載入）就走 lib：逾時／併發上限／進行中去重；
    // DevTools 單檔版沒有 lib（建置時不內嵌外部檔案），所以保留原本的 fetch 分支，
    // 行為與舊版完全相同。注意：這裡的註解不要寫出外部資源標記的字樣，
    // tools/audit-snippets.js 會把它當成單檔殘留外部資源而讓 CI 變紅。
    async function requestNoteTable(req) {
        const lib = window.NTUHAsmx;
        if (lib && typeof lib.call === 'function') {
            const inner = await lib.call({
                url: (window.location.origin || '') + NOTE_TABLE_URL,
                body: buildNoteTablePayload(req),
                timeoutMs: NOTE_TABLE_TIMEOUT_MS
            });
            return toNoteTableResult(inner);
        }
        const res = await fetch(NOTE_TABLE_URL, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: buildNoteTableBody(req)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const outer = await res.json();
        return toNoteTableResult(typeof outer.d === 'string' ? JSON.parse(outer.d) : outer.d);
    }

    // 入院日期比對：避免候選 CaseSeqNo 抓到「別次住院」的入院紀錄
    function admissionDateMatches(text, inDate) {
        const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(String(inDate || '').trim());
        if (!m) return true;
        const re = new RegExp('(^|\\D)' + m[1] + '\\/0?' + Number(m[2]) + '\\/0?' + Number(m[3]) + '(\\D|$)');
        return re.test(String(text || ''));
    }

    // 取回入院紀錄並解析；找不到就換下一組候選，全部失敗才丟錯
    async function fetchAdmissionNote(onAttempt) {
        const requests = buildAdmissionRequests();
        if (!requests.length) throw new Error('找不到病人參數（hidAccountNo／hiddenSkEmpNO）');
        const inDate = pageHiddenValue(['hiddenInDate']);
        for (let i = 0; i < requests.length; i++) {
            const req = requests[i];
            if (onAttempt) onAttempt(req, i + 1, requests.length);
            let got;
            try { got = await requestNoteTable(req); } catch (e) { continue; }
            if (!got || !got.text) continue;
            const meta = got.meta || {};
            // 回應會回帶 CaseSeqNo：不一致代表抓到別次住院，寧可換下一組也不要貼錯
            if (meta.CaseSeqNo && String(meta.CaseSeqNo) !== String(req.caseSeqNo)) continue;
            if (!detectNoteFormat(got.text)) continue;
            if (!admissionDateMatches(got.text, inDate)) continue;
            const version = meta.Version ? String(meta.Version) : req.version;
            return Object.assign({ caseSeqNo: req.caseSeqNo, version: version, text: got.text }, parseAdmissionSoap(got.text));
        }
        throw new Error('取不到入院紀錄（臆斷／醫療需求與治療計畫）');
    }

    // 主流程：抓入院紀錄 → 新增 progress → 貼入 PAP → 確認
    async function runDittoAdmissionNote(btn) {
        if (btn) btn.disabled = true;
        try {
            setStatus('🔍 抓取 admission note…', 'warn');
            const note = await fetchAdmissionNote((req, n, total) => {
                setStatus('🔍 抓取 admission note…（CaseSeqNo ' + req.caseSeqNo + '／Version ' + req.version + '，' + n + '/' + total + '）', 'warn');
            });
            const keys = ['problem', 'assessment', 'plan'].filter((k) => note[k]);
            if (!keys.length) {
                setStatus('✗ 入院紀錄解析不到臆斷／O／P，未新增 progress', 'err');
                return;
            }
            const missing = ['problem', 'assessment', 'plan'].filter((k) => !note[k]);

            setStatus('📝 新增 progress 並貼入 PAP…', 'warn');
            await clickAndWaitPostback('NTUHWeb1_btnInsertProgressNote');
            if (!await waitForEl('NTUHWeb1_ProgressNoteMainTab_txbSubject')) {
                setStatus('✗ Progress 表單未出現，未填入', 'err');
                return;
            }
            await waitPostbacksSettle();
            const pap = await ensurePapRow(() => {
                setStatus('⏳ 自動開 PAP 失敗：請點畫面上的「新增PAP」，會自動接續（等 20 秒）', 'warn');
            });
            const firstProgressPap = papRowCandidates().filter((el) => String(el.id).indexOf('ProgressNoteMainTab') >= 0)[0] || null;
            const fallbackIds = firstProgressPap ? papIdsFromId(firstProgressPap.id) : null;
            const fieldIds = pap.row || fallbackIds || PAP_FIELD_IDS;
            if (!pap.ok) {
                const papIds = papRowCandidates().map((el) => el.id + (isElementVisible(el) ? '(visible)' : '(hidden)'));
                console.warn('[NTUH filler] PAP 未展開：' + describePapState(pap.state) + '\n' + papIds.join(', '));
                if (!firstProgressPap) {
                    setStatus('✗ 找不到任何 PAP 欄位，未填入。' + describePapState(pap.state), 'err');
                    return;
                }
            }

            const doFill = () => {
                keys.forEach((k) => fillField(fieldIds[k], note[k]));
                return [];
            };
            const result = await fillStable(doFill, fieldIds[keys[0]]);
            if (!result.ok) {
                setStatus('⚠ PAP 填入後被系統清空，未自動確認，請檢查後手動確認', 'warn');
                return;
            }
            if (!pap.ok) {
                setStatus('⚠ PAP 未展開：內容已貼進 PAP 第 ' + (fieldIds.index || '?') + ' 列，請目視確認後自行按「確認」（未自動確認）。' + describePapState(pap.state), 'warn');
                return;
            }
            if (!confirmProgressNote()) {
                setStatus('⚠ PAP 已貼好，但找不到「確認」按鈕，未自動確認；請自行按「確認」', 'warn');
                return;
            }
            setStatus('✓ 已新增 progress：Problem←臆斷、Assessment←O、Plan←P'
                + (pap.row && pap.row.index !== '1' ? '（PAP 第 ' + pap.row.index + ' 列）' : '')
                + (pap.manual ? '（手動開 PAP）' : '')
                + '（CaseSeqNo ' + note.caseSeqNo + '／Version ' + note.version + '）'
                + (missing.length ? '；缺 ' + missing.join('/') + ' 未填' : ''),
                missing.length ? 'warn' : 'ok');
        } catch (e) {
            setStatus('✗ ' + (e && e.message ? e.message : 'Ditto admission note 失敗'), 'err');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ─────────────────────────────────────────────
    // 填入 Weekly Summary
    // ─────────────────────────────────────────────
    function fillWeeklySummary(noteText, autoConfirm = true) {
        const parsed = parseNote(noteText);
        const results = [];

        if (parsed.diagnosis) {
            results.push({
                field: 'Diagnosis',
                ok: fillField('NTUHWeb1_WeeklySummaryMainTab_txbDiagnosis', parsed.diagnosis)
            });
        } else {
            results.push({ field: 'Diagnosis', ok: false, reason: '找不到 Diagnosis' });
        }

        const weeklyPrompt = 'please concise the following content into 2 paragraphs of weekly summary';
        const briefContent = weeklyPrompt + '\n\n' + parsed.lastFourCourse + '\n\n' + parsed.todayEvents;
        results.push({
            field: 'Brief Summary of this week',
            ok: fillField('NTUHWeb1_WeeklySummaryMainTab_txbBriefSummary', briefContent)
        });

        // Weekly 的 PAP 1：系統會沿用上一篇的 PAP，這裡用 primary note 的內容覆蓋
        if (parsed.diagnosis) {
            results.push({
                field: 'PAP 1 — Problem',
                ok: fillField('NTUHWeb1_WeeklySummaryMainTab_ucPAP_txbProblem1', parsed.diagnosis)
            });
        }

        if (parsed.assessment) {
            results.push({
                field: 'PAP 1 — Assessment',
                ok: fillField('NTUHWeb1_WeeklySummaryMainTab_ucPAP_txbAssessment1', parsed.assessment)
            });
        }

        if (parsed.plans) {
            results.push({
                field: 'PAP 1 — Plan',
                ok: fillField('NTUHWeb1_WeeklySummaryMainTab_ucPAP_txbPlan1', parsed.plans)
            });
        }

        if (autoConfirm) saveWeeklySummary(500);

        return results;
    }

    // ─────────────────────────────────────────────
    // 今日紀錄：把 Today's Events 移到 Course 底部，加上今天日期
    // ─────────────────────────────────────────────
    function prepareToday(noteText) {
        const el = document.getElementById('NTUHWeb1_BlankNoteMainTab_txbBlankContnt');
        if (!el) return { ok: false, reason: '找不到筆記欄位' };

        const getSection = (label) => {
            const escapedLabel = label.replace(/['’]/g, "[’']");
            const re = new RegExp(
                `-*\\s*\\[${escapedLabel}\\]\\s*-*\\n([\\s\\S]*?)(?=\\n*-{5,}\\[|$)`, 'i'
            );
            const m = noteText.match(re);
            return m ? m[1].trim() : '';
        };

        const todayContent = getSection("Today's Events");
        if (!todayContent) return { ok: false, reason: '找不到 Today\'s Events 內容' };

        // 今天日期 M/D
        const now = new Date();
        const dateStr = `${now.getMonth() + 1}/${now.getDate()}`;

        let newText = noteText;

        // 1. 把 Today's Events 內容 append 到 Course 底部
        newText = newText.replace(
            /(-*\s*\[Course\]\s*-*\n[\s\S]*?)(\n*-{5,}\[|$)/i,
            (match, courseBlock, ending) => {
                return courseBlock.trimEnd() + '\n\n' + todayContent + '\n' + ending;
            }
        );

        // 2. 清空 Today's Events，換成今天日期
        newText = newText.replace(
            /(-*\s*\[Today[’']s Events\]\s*-*\n)[\s\S]*?(?=\n*-{5,}\[|$)/i,
            (match, header) => header + dateStr + '\n'
        );

        el.value = newText;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        setTimeout(() => {
            const saveBtn = document.getElementById('NTUHWeb1_BlankNoteMainTab_Button1');
            if (saveBtn) saveBtn.click();
        }, 500);
        return { ok: true };
    }

    // ─────────────────────────────────────────────
    // 從筆記區抓內容
    // ─────────────────────────────────────────────
    function getNoteContent() {
        const el = document.getElementById('NTUHWeb1_BlankNoteMainTab_txbBlankContnt');
        if (el && el.value.trim()) return el.value;
        return null;
    }


    // ─────────────────────────────────────────────
    // UI
    // ─────────────────────────────────────────────
    // ─────────────────────────────────────────────
    // 與 procedure-note-filler 的面板協調（頁籤切換）
    //   兩支腳本各自獨立安裝/更新，只用事件協議互通，不互相載入程式碼。
    //   事件名稱是契約：兩支必須字串完全一致，tools/test-note-panel-bridge.js 會鎖住。
    //   payload 一律不放 CustomEvent.detail（Tampermonkey 沙箱可能清掉），
    //   這裡只需要「開／關」「是否已載入」這種狀態。
    // ─────────────────────────────────────────────
    const NOTE_PANEL_BRIDGE = {
        openProgress: 'ntuh-open-progress-panel',
        progressState: 'ntuh-progress-panel-state',
        progressReady: 'ntuh-progress-ready',
        openProcedure: 'ntuh-open-procedure-panel',
        procedureState: 'ntuh-procedure-panel-state',
        procedureReady: 'ntuh-procedure-ready',
        showPanelFab: 'ntuh-show-panel-fab'
    };
    let procedurePanelInstalled = false;
    let progressReadyReannounced = false;

    // ── FAB ──────────────────────────────────────────────────────────────
    // 兩支都裝時只留「一顆」入口：progress 的 FAB（右下角同一個位置），
    // procedure 的 FAB 一律讓位；面板打開時全部隱藏，關閉時再由 progress 收回入口。
    function ownFabElement() { return document.getElementById('ntuh-filler-fab'); }
    function peerFabElement() { return document.getElementById('ntuh-procedure-fab'); }
    function hideOwnFab() {
        const fab = ownFabElement();
        if (fab && fab.style) fab.style.display = 'none';
    }
    function hidePeerFab() {
        const fab = peerFabElement();
        if (fab && fab.style) fab.style.display = 'none';
    }
    function showOwnFab() {
        const fab = ownFabElement();
        if (fab && fab.style) fab.style.display = 'flex';
        hidePeerFab();
    }

    function dispatchBridge(eventName) {
        if (!eventName) return false;
        try { document.dispatchEvent(new CustomEvent(eventName)); return true; }
        catch (e) { return false; }
    }

    // 請另一支開面板：重送 3 次、等 ack；沒人回應就回 false（未安裝／未載入／這頁沒有該表單）
    function requestPeerPanel(openEvent, stateEvent, retryMs = 300, ackWaitMs = 400) {
        return new Promise((resolve) => {
            let settled = false;
            let attempts = 0;
            const finish = function (ok) {
                if (settled) return;
                settled = true;
                try { document.removeEventListener(stateEvent, onAck); } catch (e) { /* noop */ }
                resolve(ok);
            };
            const onAck = function () { finish(true); };
            try { document.addEventListener(stateEvent, onAck); }
            catch (e) { resolve(false); return; }
            const ping = function () {
                if (settled) return;
                dispatchBridge(openEvent);
                attempts += 1;
                if (attempts < 3) setTimeout(ping, retryMs);
                else setTimeout(function () { finish(false); }, ackWaitMs);
            };
            ping();
        });
    }

    // 被 procedure 面板叫回來時，開自己的面板
    function showProgressPanel() {
        try {
            if (!document.getElementById('ntuh-filler-panel')) createUI();
            const panel = document.getElementById('ntuh-filler-panel');
            if (!panel) return false;
            const left = document.getElementById('ntuh-handover-left');
            hideOwnFab();
            hidePeerFab();
            panel.style.display = 'flex';
            if (left && left.dataset && left.dataset.grabbed === '1') left.style.display = 'flex';
            return true;
        } catch (e) { return false; }
    }

    // 對方沒載入時，頁籤淡化＋tooltip 說明；ready 一到就恢復（純視覺，不影響可點性）
    function syncProcedureTabState() {
        try {
            const tab = document.getElementById('ntuh-tab-procedure');
            if (!tab || !tab.classList) return;
            if (procedurePanelInstalled) {
                tab.classList.remove('is-missing');
                tab.title = '切換到 procedure-note-filler 面板';
            } else {
                tab.classList.add('is-missing');
                tab.title = '未偵測到 procedure-note-filler（點擊會顯示提示）';
            }
        } catch (e) { /* noop */ }
    }
    try {
        document.addEventListener(NOTE_PANEL_BRIDGE.openProgress, function () {
            if (showProgressPanel()) dispatchBridge(NOTE_PANEL_BRIDGE.progressState);
        });
        document.addEventListener(NOTE_PANEL_BRIDGE.procedureReady, function () {
            procedurePanelInstalled = true;
            syncProcedureTabState();
            hidePeerFab();
            // 對方比我們晚載入時，它沒聽到我們的 ready → 這裡補一次握手（只補一次），
            // 它才知道入口 FAB 要讓給 progress（否則兩顆 FAB 會疊在同一格）
            if (!progressReadyReannounced) {
                progressReadyReannounced = true;
                dispatchBridge(NOTE_PANEL_BRIDGE.progressReady);
            }
        });
        // procedure 面板關閉後把入口交回來
        document.addEventListener(NOTE_PANEL_BRIDGE.showPanelFab, function () {
            showOwnFab();
        });
    } catch (e) { /* noop */ }
    // 告訴 procedure 面板「我已經載入」
    if ((window.location && window.location.href || '').indexOf('InsertProgressNoteContent.aspx') >= 0) {
        dispatchBridge(NOTE_PANEL_BRIDGE.progressReady);
    }
    function createUI() {
        if (!window.location.href.includes('InsertProgressNoteContent.aspx')) return;
        if (document.getElementById('ntuh-filler-fab')) return;

        const style = document.createElement('style');
        style.textContent = `
            #ntuh-filler-fab {
                position: fixed;
                bottom: 24px;
                right: 24px;
                width: 48px;
                height: 48px;
                border-radius: 50%;
                background: #2c5f54;
                border: 2px solid #4a7cdc;
                box-shadow: 0 4px 16px rgba(0,0,0,0.4);
                z-index: 99999;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 20px;
                transition: transform 0.15s, box-shadow 0.15s;
                user-select: none;
            }
            #ntuh-filler-fab:hover {
                transform: scale(1.1);
                box-shadow: 0 6px 20px rgba(0,0,0,0.5);
            }
            #ntuh-filler-panel {
                position: fixed;
                bottom: 24px;
                right: 46px;
                width: 265px;
                height: calc(100vh - 105px);
                max-height: calc(100vh - 105px);
                min-height: 0;
                box-sizing: border-box;
                background: #ffffff;
                border: 1px solid #9db98a;
                border-radius: 12px;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4);
                z-index: 99999;
                font-family: 'Consolas', 'Courier New', monospace;
                font-size: 13px;
                color: #2b3a2b;
                overflow: hidden;
                display: none;
                flex-direction: column;
            }
            #ntuh-filler-header {
                display:flex; height:42px; box-sizing:border-box;
                align-items:flex-end; justify-content:space-between; gap:8px;
                padding:0 8px;
                background:#2c5f54; color:#ffffff;
                border-bottom:1px solid #9db98a;
                cursor:move; user-select:none; flex-shrink:0;
            }
            /* 頂部列：深綠單色（無漸層）；頁籤選中＝白底與內容區相連，未選中＝透明 */
            #ntuh-filler-tabs {
                display:flex; align-items:flex-end; gap:4px; height:42px;
                min-width:0; flex:0 1 auto; margin:0; padding:6px 0 0; box-sizing:border-box; overflow:visible;
            }
            #ntuh-filler-tabs .ntuh-tab {
                appearance:none !important;
                display:flex !important; align-items:center !important; justify-content:center !important;
                box-sizing:border-box !important;
                flex:0 1 auto !important; width:auto !important; min-width:0 !important; max-width:none !important;
                height:32px !important; min-height:32px !important; max-height:32px !important;
                padding:0 10px !important; margin:0 !important;
                line-height:1 !important; font-family:inherit !important; text-transform:none !important; letter-spacing:0 !important;
                border:1px solid transparent; border-radius:8px 8px 0 0;
                background:transparent; color:#cfe0d8; font-size:13px; font-weight:600;
                white-space:nowrap; cursor:pointer;
                transition:background .15s ease, color .15s ease, border-color .15s ease;
            }
            #ntuh-filler-tabs .ntuh-tab-icon { display:block; flex:none; line-height:1; margin-right:4px; font-size:12px; }
            #ntuh-filler-tabs .ntuh-tab-label { display:inline; min-width:0; max-width:78px; overflow:hidden; text-overflow:ellipsis; }
            #ntuh-filler-tabs .ntuh-tab:hover { background:rgba(255,255,255,.12); color:#ffffff; }
            #ntuh-filler-tabs .ntuh-tab.is-active {
                position:relative; z-index:1;
                height:36px !important; min-height:36px !important; max-height:36px !important;
                margin:0 0 -1px !important;
                background:#ffffff; color:#15332b; font-weight:700;
                border-color:#9db98a; border-bottom-color:#ffffff;
            }
            #ntuh-filler-tabs .ntuh-tab.is-active:hover { background:#ffffff; color:#15332b; border-bottom-color:#ffffff; }
            #ntuh-filler-tabs .ntuh-tab:focus-visible { outline:2px solid #8fe0b0; outline-offset:-2px; }
            #ntuh-filler-tabs .ntuh-tab:disabled { opacity:.4; cursor:not-allowed; background:transparent; }
            #ntuh-filler-tabs .ntuh-tab.is-missing:not(.is-active) {
                color:#8ea79b; border-style:dashed; border-color:rgba(255,255,255,.3); background:transparent;
            }
            #ntuh-filler-close {
                background: none;
                border: none;
                color: #dfe8d4;
                cursor: pointer;
                font-size: 15px;
                font-weight: 600;
                appearance: none !important;
                box-sizing: border-box !important;
                flex: none !important;
                width: 24px !important;
                min-width: 24px !important;
                max-width: 24px !important;
                height: 24px !important;
                min-height: 24px !important;
                max-height: 24px !important;
                padding: 0 !important;
                line-height: 1 !important;
                align-self: center;
                border-radius: 6px;
                transition: color .15s ease, background .15s ease;
            }
            #ntuh-filler-close:hover { color: #ffd9d9; background: rgba(255,255,255,.14); }
            #ntuh-filler-body {
                box-sizing: border-box;
                padding: 16px;
                display: flex;
                flex-direction: column;
                gap: 10px;
                min-height: 0;
                flex: 1 1 auto;
                overflow-y: auto;
            }
            #ntuh-filler-notestatus {
                width: 100%;
                box-sizing: border-box;
                background: #ffffff;
                border: 1px solid #9db98a;
                border-left: 3px solid #4a5a72;
                border-radius: 6px;
                color: #5f6f57;
                font-size: 12px;
                padding: 9px 12px;
                line-height: 1.4;
            }
            #ntuh-filler-notestatus.ok   { border-left-color: #4caf7d; color: #4caf7d; }
            #ntuh-filler-notestatus.err  { border-left-color: #e05c5c; color: #e05c5c; }
            #ntuh-filler-notestatus.warn { border-left-color: #f0a030; color: #cf8a1e; }
            #ntuh-filler-body button {
                width: 100%;
                padding: 10px 0;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                font-size: 12px;
                font-weight: 600;
                transition: opacity 0.15s;
            }
            #ntuh-filler-fillrow {
                display: flex;
                flex-direction: column;
                gap: 3px;
            }
            #ntuh-filler-fillrow button { width: 100%; margin-top: 5px; }
            #ntuh-filler-fillrow button:first-child { margin-top: 0; }
            .ntuh-hint {
                font-size: 10px;
                color: #6a7a62;
                line-height: 1.35;
                margin: 1px 2px 0;
            }
            .ntuh-hint-top {
                margin: 0 2px 2px;
                color: #b0692a;
            }
            #ntuh-filler-fill {
                background: #4a7cdc;
                color: #fff;
            }
            #ntuh-filler-fill:hover { opacity: 0.85; }
            #ntuh-filler-weekly {
                background: #5a3a8a;
                color: #d0b8ff;
            }
            #ntuh-filler-weekly:hover { opacity: 0.85; }
            #ntuh-filler-today {
                background: #2a4a3a;
                color: #7adba0;
            }
            #ntuh-filler-today:hover { opacity: 0.85; }
            #ntuh-filler-ditto {
                background: #22404f;
                color: #86d3e8;
            }
            #ntuh-filler-ditto:hover { opacity: 0.85; }
            #ntuh-filler-ditto:disabled { opacity: 0.4; cursor: not-allowed; }
            #ntuh-filler-fillrow .ntuh-tplrow { display: flex; gap: 6px; margin-top: 7px; align-items: stretch; }
            #ntuh-filler-fillrow .ntuh-tplrow select {
                flex: 1;
                min-width: 0;
                border: 1px solid #9db98a;
                border-radius: 6px;
                padding: 6px 8px;
                font-size: 12px;
                font-family: inherit;
                background: #fff;
                color: #2b3a2b;
            }
            #ntuh-filler-fillrow .ntuh-tplrow button {
                margin-top: 0;
                padding: 0 10px;
                background: #2c5f54;
                color: #fff;
            }
            #ntuh-filler-fillrow .ntuh-tplrow #ntuh-tpl-fill { width: 56px !important; flex: 0 0 56px; }
            #ntuh-filler-fillrow .ntuh-tplrow #ntuh-tpl-manage {
                width: 38px !important; flex: 0 0 38px; padding: 0; font-size: 15px;
            }
            #ntuh-filler-fillrow .ntuh-tplrow button:hover { opacity: 0.85; }
            #ntuh-filler-fillrow .ntuh-tplrow button:disabled { opacity: 0.4; cursor: not-allowed; }
            #ntuh-filler-handover, #ntuh-handover-download { background: #2c5f54; color: #fff; }
            #ntuh-filler-handover:hover, #ntuh-handover-download:hover { opacity: 0.85; }
            #ntuh-handover-download:disabled { opacity: 0.4; cursor: not-allowed; }
            #ntuh-handover-form { display: none; margin-top: 4px; }
            #ntuh-handover-form .ntuh-tplrow button { padding: 6px 10px; }
            #ntuh-handover-who { font-size: 11px; font-weight: bold; margin: 0 2px 3px; }
            #ntuh-handover-event {
                width: 100%; height: 90px; box-sizing: border-box; resize: vertical;
                border: 1px solid #9db98a; border-radius: 6px; padding: 5px 7px; font-size: 12px; font-family: inherit;
            }
            #ntuh-handover-list { font-size: 11px; margin-top: 3px; }
            #ntuh-handover-list .ho-row { display: flex; align-items: center; gap: 6px; padding: 1px 2px; }
            #ntuh-handover-list .ho-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            #ntuh-handover-list .ho-remove, #ntuh-handover-list #ntuh-handover-clear {
                width: auto !important; margin: 0 !important; padding: 0 5px; font-size: 11px; background: transparent; color: #8a4a3a; border: none; cursor: pointer;
            }
            /* 自訂模板管理視窗 */
            #ntuh-tpl-modal {
                position: fixed; inset: 0; z-index: 100000;
                background: rgba(0,0,0,0.45);
                display: flex; align-items: center; justify-content: center;
                font-family: 'Consolas', 'Courier New', monospace;
                color: #2b3a2b;
            }
            #ntuh-tpl-modal .tm-box {
                width: 760px; max-width: 94vw;
                height: 92vh; min-height: 520px; max-height: 900px;
                background: #fff; border: 1px solid #9db98a; border-radius: 12px;
                display: flex; flex-direction: column; overflow: hidden;
                box-shadow: 0 12px 40px rgba(0,0,0,0.45);
            }
            #ntuh-tpl-modal .tm-head {
                display: flex; align-items: center; justify-content: space-between;
                padding: 10px 14px; background: #2c5f54; color: #fff;
                font-size: 13px; font-weight: 600;
            }
            #ntuh-tpl-modal .tm-x { background: none; border: none; color: #dfe8d4; cursor: pointer; font-size: 16px; }
            #ntuh-tpl-modal .tm-main { flex: 1; display: flex; min-height: 0; }
            #ntuh-tpl-modal .tm-side {
                width: 200px; flex: 0 0 200px; border-right: 1px solid #9db98a;
                display: flex; flex-direction: column; min-height: 0;
            }
            #ntuh-tpl-modal .tm-side ul { flex: 1; margin: 0; padding: 6px; list-style: none; overflow-y: auto; min-height: 0; }
            #ntuh-tpl-modal .tm-side li {
                padding: 7px 9px; border-radius: 6px; cursor: pointer; font-size: 12px;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            #ntuh-tpl-modal .tm-side li:hover { background: #eef3e8; }
            #ntuh-tpl-modal .tm-side li.on { background: #2c5f54; color: #fff; }
            #ntuh-tpl-modal .tm-side li.empty { color: #8a9a82; cursor: default; }
            /* 拖曳排序：li[data-id] 才可拖，empty 那筆不行 */
            #ntuh-tpl-modal .tm-side li[data-id] { cursor: grab; }
            #ntuh-tpl-modal .tm-side li[data-id]:active { cursor: grabbing; }
            #ntuh-tpl-modal .tm-side li.dragging { opacity: 0.4; }
            /* 插入位置指示線：用 inset box-shadow 才不會撐開版面 */
            #ntuh-tpl-modal .tm-side li.drop-before { box-shadow: inset 0 2px 0 0 #4caf7d; }
            #ntuh-tpl-modal .tm-side li.drop-after  { box-shadow: inset 0 -2px 0 0 #4caf7d; }
            #ntuh-tpl-modal .tm-side #ntuh-tm-new,
            #ntuh-tpl-modal .tm-side #ntuh-tm-reset {
                margin: 6px 6px 0; padding: 8px; border: none; border-radius: 6px; cursor: pointer;
                background: #4a7cdc; color: #fff; font-size: 12px; font-weight: 600;
            }
            #ntuh-tpl-modal .tm-side #ntuh-tm-reset {
                margin-bottom: 6px; background: #e3ecd9; color: #2b3a2b; font-weight: 400;
            }
            /* 用 grid 而非 flex 分配高度：列數固定對應 7 個子元素（名稱/標題/開在哪裡/內容/按鈕/備註/訊息），
               第 4 列 1fr 明確吃掉剩餘高度。flex 版本會被 HIS 頁面的全域 CSS 干擾導致內容框撐不滿。 */
            #ntuh-tpl-modal .tm-edit {
                flex: 1;
                display: grid !important;
                grid-template-rows: auto auto auto minmax(90px, 1fr) auto auto auto;
                gap: 8px; padding: 12px; min-width: 0; min-height: 0;
            }
            #ntuh-tpl-modal .tm-edit label { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: #4a5a72; }
            #ntuh-tpl-modal .tm-edit input,
            #ntuh-tpl-modal .tm-edit select,
            #ntuh-tpl-modal .tm-edit textarea {
                border: 1px solid #9db98a; border-radius: 6px; padding: 6px 8px;
                font-size: 12px; font-family: inherit; color: #2b3a2b; background: #fff;
            }
            /* 內容那一格佔滿 1fr 列，textarea 再撐滿該格（!important 防頁面 CSS 覆寫尺寸） */
            #ntuh-tpl-modal .tm-edit .tm-content-label { min-height: 0 !important; overflow: hidden; }
            #ntuh-tpl-modal .tm-edit .tm-content-label textarea {
                flex: 1 1 0 !important; min-height: 0 !important; height: 100% !important;
                resize: none; line-height: 1.5; white-space: pre; overflow: auto;
            }
            #ntuh-tpl-modal .tm-actions { display: flex; gap: 6px; }
            #ntuh-tpl-modal .tm-actions button {
                flex: 1; padding: 8px 0; border: none; border-radius: 6px; cursor: pointer;
                font-size: 12px; font-weight: 600; background: #e3ecd9; color: #2b3a2b;
            }
            #ntuh-tpl-modal .tm-actions button:hover { opacity: 0.85; }
            #ntuh-tpl-modal .tm-actions .tm-ok { background: #4caf7d; color: #fff; }
            #ntuh-tpl-modal .tm-actions .tm-danger { background: #e05c5c; color: #fff; }
            #ntuh-tpl-modal .tm-help {
                font-size: 10.5px;
                line-height: 1.6;
                color: #5f6f57;
                background: #f4f7f0;
                border: 1px solid #dde6d4;
                border-radius: 6px;
                padding: 7px 9px;
            }
            #ntuh-tpl-modal .tm-help b { color: #2c5f54; }
            #ntuh-tpl-modal .tm-help u { text-decoration-color: #b0692a; color: #b0692a; }
            #ntuh-tpl-modal .tm-note {
                font-size: 12px; font-weight: 600; color: #b0692a;
                min-height: 22px; line-height: 1.4; padding: 4px 8px;
                border-radius: 6px; word-break: break-word;
            }
            #ntuh-tpl-modal .tm-note.ok   { color: #2f7d55; background: #e4f5ea; }
            #ntuh-tpl-modal .tm-note.err  { color: #b02a2a; background: #fbe6e6; }
            #ntuh-tpl-modal .tm-note.warn { color: #b0692a; background: #fdf0dd; }
            #ntuh-filler-grab-outer {
                background: #e8862e;
                color: #fff;
            }
            #ntuh-filler-grab-outer:hover { opacity: 0.85; }
            #ntuh-filler-grab-outer:disabled { opacity: 0.5; cursor: wait; }
            #ntuh-filler-grabrow { display: flex; gap: 8px; }
            #ntuh-filler-grabrow button { flex: 1; width: auto; }
            #ntuh-filler-outer { display: flex; flex-direction: column; gap: 7px; }
            .ntuh-grp {
                font-size: 11px;
                color: #4a5a72;
                letter-spacing: 0.08em;
                margin-top: 4px;
            }
            .ntuh-blk {
                background: #ffffff;
                border: 1px solid #9db98a;
                border-radius: 8px;
                overflow: hidden;
            }
            .ntuh-blk-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 6px 10px;
                background: #2c5f54;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                user-select: none;
            }
            .ntuh-blk-copy {
                background: none;
                border: none;
                color: #cfe0d6;
                cursor: pointer;
                width: 34px !important;
                height: 34px;
                margin: -6px -4px -6px auto;
                font-size: 21px;
                padding: 0;
                line-height: 1;
                border-radius: 6px;
                display: flex;
                align-items: center;
                justify-content: center;
                flex: 0 0 auto;
            }
            .ntuh-blk-copy:hover { color: #2c5f54; background: #e3ecd9; }
            /* Lab 區塊的呈現切換（趨勢/表格），沿用 lab-summary 的 view 偏好。
               做成一體的 segmented control：矮而寬，並用外框+較亮的字提高在深綠底上的辨識度 */
            .ntuh-blk-seg {
                display: inline-flex;
                margin: -1px 10px -1px auto;
                border: 1px solid rgba(255,255,255,.40);
                border-radius: 5px;
                overflow: hidden;
                flex: 0 0 auto;
                line-height: 0;
            }
            .ntuh-blk-seg button {
                background: transparent;
                border: none;
                border-left: 1px solid rgba(255,255,255,.28);
                color: #e6f0e8;
                font-size: 11px;
                font-weight: 600;
                line-height: 1.15;
                cursor: pointer;
                font-family: inherit;
                white-space: nowrap;
                /* HIS 頁面 CSS 會強制 button 的 width/height（複製鈕也是靠 !important 壓過去的），
                   不擋的話這幾顆會變成又高又窄的方塊 */
                height: auto !important;
                width: auto !important;
                min-width: 0 !important;
                padding: 3px 14px !important;
            }
            .ntuh-blk-seg button:first-child { border-left: none; }
            .ntuh-blk-seg button:hover { background: rgba(255,255,255,.18); }
            .ntuh-blk-seg button.on { background: #e3ecd9; color: #23503f; font-weight: 700; }
            .ntuh-blk-seg button.off { color: rgba(230,240,232,.35); cursor: not-allowed; }
            .ntuh-blk-seg button.off:hover { background: transparent; }
            /* 滑鼠點擊不要留下瀏覽器預設的藍框，只有鍵盤操作才顯示焦點 */
            .ntuh-blk-seg button:focus { outline: none; }
            .ntuh-blk-seg button:focus-visible { outline: 2px solid #cfe0d6; outline-offset: -2px; }
            .ntuh-blk-body {
                margin: 0;
                padding: 8px 10px;
                white-space: pre-wrap;
                word-break: break-word;
                font-size: 12px;
                line-height: 1.55;
                max-height: 260px;
                overflow-y: auto;
            }
            .ntuh-blk-body-compact {
                font-size: 9.6px;
            }
            .ntuh-vt { margin-top: 4px; font-size: 10px; }
            .ntuh-vt summary { cursor: pointer; color: #5f6f57; }
            .ntuh-vt-scroll { max-height: 180px; overflow: auto; }
            .ntuh-vt table { border-collapse: collapse; width: 100%; font-size: 10px; }  /* quirks mode 下 table 不繼承字級，要明講 */
            .ntuh-vt th, .ntuh-vt td { border-bottom: 1px solid #e3ecd9; padding: 2px 5px 2px 0; text-align: left; white-space: nowrap; }
            .ntuh-vt th { position: sticky; top: 0; background: #fffffd; }
            .ntuh-vt-note { margin-top: 3px; font-size: 10px; color: #5f6f57; }
            .ntuh-divider {
                border: none;
                border-top: 1px solid #9db98a;
                margin: 4px 0;
            }
            .ntuh-linkable { cursor: pointer; }
            .ntuh-linkable:hover { text-decoration: underline; }
            /* 左側面板（交班筆記＋今日護理紀錄）：寬 213px 蓋住左欄但不壓到筆記內容；
               靠下、高度隨內容，頂端讓出筆記清單；護理紀錄預設收合，同開同關 */
            #ntuh-handover-left {
                position: fixed;
                bottom: 24px;
                left: 24px;
                width: 213px;
                max-height: calc((100vh - 160px) * 0.75);
                background: #ffffff;
                border: 1px solid #9db98a;
                border-radius: 12px;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4);
                z-index: 99999;
                font-family: 'Consolas', 'Courier New', monospace;
                font-size: 12px;
                color: #2b3a2b;
                overflow: hidden;
                display: none;
                flex-direction: column;
            }
            #ntuh-handover-left .hl-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 12px;
                background: #2c5f54;
                border-bottom: 1px solid #9db98a;
                font-size: 12px;
                font-weight: 600;
                color: #7adba0;
                flex: 0 0 auto;
            }
            #ntuh-handover-left .hl-head2 {
                border-top: 1px solid #9db98a;
                color: #f0a860;
            }
            #ntuh-hl-nursing-toggle { cursor: pointer; user-select: none; padding-left: 8px; color: #dfe8d4; }
            #ntuh-handover-left.hl-nursing-collapsed #ntuh-hl-nursing { display: none; }
            #ntuh-handover-left .hl-body {
                margin: 0;
                padding: 10px 12px;
                white-space: pre-wrap;
                word-break: break-word;
                font-size: 12px;
                line-height: 1.55;
                flex: 0 1 auto;
                min-height: 0;
                overflow-y: auto;
            }
        `;
        document.head.appendChild(style);

        const fab = document.createElement('div');
        fab.id = 'ntuh-filler-fab';
        fab.textContent = '📋';
        fab.title = 'Progress區工具';
        document.body.appendChild(fab);
        // 入口只留這一顆：peer 的 FAB 收掉；若 peer 面板正開著，自己也不露臉
        hidePeerFab();
        const openPeerPanel = document.getElementById('ntuh-procedure-panel');
        if (openPeerPanel && openPeerPanel.style && openPeerPanel.style.display === 'flex') hideOwnFab();

        const panel = document.createElement('div');
        panel.id = 'ntuh-filler-panel';
        panel.innerHTML = `
            <div id="ntuh-filler-header">
                <div id="ntuh-filler-tabs">
                        <button type="button" class="ntuh-tab is-active" data-tab="progress" aria-label="Progress" aria-pressed="true"><span class="ntuh-tab-icon">📋</span><span class="ntuh-tab-label">Progress</span></button>
                        <button type="button" class="ntuh-tab" data-tab="procedure" id="ntuh-tab-procedure" aria-label="Procedure" aria-pressed="false" title="切換到 Procedure 面板"><span class="ntuh-tab-icon">✂️</span><span class="ntuh-tab-label">Procedure</span></button>
                </div>
                <button id="ntuh-filler-close" type="button" aria-label="關閉面板" title="關閉面板">✕</button>
            </div>
            <div id="ntuh-filler-body">
                <div class="ntuh-hint ntuh-hint-top">＊需先在左上方筆記區新增 primary note 才能自動填寫</div>
                <div id="ntuh-filler-notestatus">尚未抓取 primary note（按下方按鍵時自動抓取）</div>
                <div id="ntuh-filler-fillrow">
                    <button id="ntuh-filler-today">📝 今日更新</button>
                    <div class="ntuh-hint">將舊的 today's event 內容移到最下方，日期換成今天</div>
                    <button id="ntuh-filler-fill">✨ 填入 progress</button>
                    <div class="ntuh-hint">自動新增 progress，將 primary note 內容依序貼上後確認</div>
                    <button id="ntuh-filler-weekly">📅 填入weekly</button>
                    <div class="ntuh-hint">自動新增 weekly，貼上 Diagnosis、Brief Summary 與 PAP 的 Problem／Assessment／Plan 後暫存</div>
                    <div class="ntuh-tplrow">
                        <select id="ntuh-tpl-select"></select>
                        <button type="button" id="ntuh-tpl-fill" title="填入所選模板">填入</button>
                        <button type="button" id="ntuh-tpl-manage" title="管理自訂模板">⚙</button>
                    </div>
                    <div class="ntuh-hint">選模板後按「填入」：自動貼上模板後暫存<br>按「⚙」 可編輯自訂模板</div>
                    <button id="ntuh-filler-ditto">📥 Ditto admission note</button>
                    <div class="ntuh-hint">取入院紀錄：臆斷→Problem、O:→Assessment、最底下的 P:→Plan，自動新增 progress 貼入 PAP 後確認</div>
                    <button id="ntuh-filler-handover">📤 匯出到交班單</button>
                    <div class="ntuh-hint">整理這位病人的 primary note 與處方；同一人再按會更新</div>
                    <div id="ntuh-handover-form">
                        <div id="ntuh-handover-who"></div>
                        <textarea id="ntuh-handover-event" placeholder="Event"></textarea>
                        <div class="ntuh-hint">Event：可自行整理後再確定（預帶今日 event）</div>
                        <div class="ntuh-tplrow">
                            <button type="button" id="ntuh-handover-ok">確定</button>
                            <button type="button" id="ntuh-handover-cancel">取消</button>
                        </div>
                    </div>
                    <button id="ntuh-handover-download" disabled>⬇ 下載交班單（0 人）</button>
                    <div id="ntuh-handover-list"></div>
                </div>
                <hr class="ntuh-divider">
                <div id="ntuh-filler-grabrow">
                    <button id="ntuh-filler-grab-outer">🔄 抓取全部data</button>
                </div>
                <div id="ntuh-filler-outer"></div>
            </div>
        `;
        document.body.appendChild(panel);

        // 左側「交班筆記」面板（與右側 UI 同開同關）
        const hLeft = document.createElement('div');
        hLeft.id = 'ntuh-handover-left';
        hLeft.className = 'hl-nursing-collapsed'; // 護理紀錄常是空的 → 預設收合，只留交班
        hLeft.innerHTML = `
            <div class="hl-head"><span id="ntuh-hl-handover-title">🗒 交班筆記</span></div>
            <pre class="hl-body" id="ntuh-hl-handover">尚未抓取（按右側「抓取全部data」）</pre>
            <div class="hl-head hl-head2"><span id="ntuh-hl-nursing-title">📋 今日護理紀錄</span><span id="ntuh-hl-nursing-toggle" title="展開／收合">▸</span></div>
            <pre class="hl-body" id="ntuh-hl-nursing">尚未抓取</pre>`;
        document.body.appendChild(hLeft);
        const nursingToggle = document.getElementById('ntuh-hl-nursing-toggle');
        const syncNursingToggle = () => {
            const collapsed = hLeft.classList.contains('hl-nursing-collapsed');
            nursingToggle.textContent = (collapsed && hLeft.dataset.nursingHas === '1' ? '有紀錄 ' : '') + (collapsed ? '▸' : '▾');
        };
        nursingToggle.onclick = () => { hLeft.classList.toggle('hl-nursing-collapsed'); syncNursingToggle(); };
        hLeft.syncNursingToggle = syncNursingToggle;

        fab.onclick = () => {
            hideOwnFab();
            hidePeerFab();
            panel.style.display = 'flex';
            // 左側面板只在抓過 data 後才顯示（重開面板時沿用已抓的內容）
            if (hLeft.dataset.grabbed === '1') hLeft.style.display = 'flex';
        };

        document.getElementById('ntuh-filler-close').onclick = () => {
            panel.style.display = 'none';
            hLeft.style.display = 'none';
            showOwnFab();
        };

        // 頁籤：切到 procedure-note-filler 的面板（未安裝只提示，不報錯）
        const procedureTab = document.getElementById('ntuh-tab-procedure');
        if (procedureTab) {
            syncProcedureTabState();
            setTimeout(syncProcedureTabState, 2500);   // DevTools manager 約 1.2s 後才跑各腳本
        }
        if (procedureTab) procedureTab.onclick = async () => {
            procedureTab.disabled = true;
            try {
                // 還沒收到 ready 也照樣試一次（可能比我們晚載入）
                const opened = await requestPeerPanel(NOTE_PANEL_BRIDGE.openProcedure, NOTE_PANEL_BRIDGE.procedureState);
                procedurePanelInstalled = procedurePanelInstalled || opened;
                syncProcedureTabState();
                if (opened) {
                    panel.style.display = 'none';
                    hLeft.style.display = 'none';
                    hideOwnFab();
                    hidePeerFab();
                } else {
                    setStatus('⚠ 沒收到 procedure-note-filler 回應：請確認已安裝／manager 有勾選，且這一頁開得到處置紀錄', 'warn');
                }
            } finally {
                procedureTab.disabled = false;
            }
        };

        makeDraggable(panel, document.getElementById('ntuh-filler-header'));

        // 今日更新：自動抓 primary note → 做今日紀錄
        document.getElementById('ntuh-filler-today').onclick = () => {
            const text = grabPrimaryNote();
            if (!text) { setStatus('⚠ 找不到 primary note，請先開啟筆記', 'err'); return; }
            const result = prepareToday(text);
            if (result.ok) {
                setStatus('✓ 成功更新今日', 'ok');
            } else {
                setStatus('✗ ' + result.reason, 'err');
            }
        };

        // 填入 progress：自動抓 primary note → 點「新增Progress」→ 確認 PAP 展開 → 填入
        document.getElementById('ntuh-filler-fill').onclick = async (e) => {
            const btn = e.currentTarget;
            const text = grabPrimaryNote();
            if (!text) { setStatus('⚠ 找不到 primary note，請先開啟筆記', 'err'); return; }
            btn.disabled = true;
            try {
                setStatus('💾 儲存 primary note…', 'warn');
                await savePrimaryNote();                                     // 先存 primary note，等存好再開表單
                await clickAndWaitPostback('NTUHWeb1_btnInsertProgressNote'); // 開新 Progress 表單，等 postback 完成
                if (!await waitForEl('NTUHWeb1_ProgressNoteMainTab_txbSubject')) {
                    setStatus('✗ Progress 表單未出現', 'err'); return;
                }
                await ensureProgressPAP();                                          // 確認 PAP 展開，缺則點「新增PAP」
                // 填入 → 驗證沒被後續重繪洗掉（sentinel: txbBSIBundle 恆為 'nil'）→ 穩住才確認
                {
                    const r = await fillStable(() => fillProgressNote(text, false),
                        'NTUHWeb1_ProgressNoteMainTab_txbBSIBundle');
                    if (r.ok) {
                        confirmProgressNote();
                        setStatus('✓ 成功填入 progress', 'ok');
                    } else {
                        setStatus('⚠ 填入後被系統清空，未自動確認，請檢查後手動確認', 'warn');
                    }
                }
            } finally { btn.disabled = false; }
        };

        // 填入 weekly：自動抓 primary note → 點「新增Weekly」→ 填入
        document.getElementById('ntuh-filler-weekly').onclick = async (e) => {
            const btn = e.currentTarget;
            const text = grabPrimaryNote();
            if (!text) { setStatus('⚠ 找不到 primary note，請先開啟筆記', 'err'); return; }
            btn.disabled = true;
            try {
                setStatus('💾 儲存 primary note…', 'warn');
                await savePrimaryNote();                                            // 先存 primary note，等存好再開表單
                await clickAndWaitPostback('NTUHWeb1_btnInsertWeeklySummaryNote'); // 開新 Weekly 表單
                if (!await waitForEl('NTUHWeb1_WeeklySummaryMainTab_txbDiagnosis')) {
                    setStatus('✗ Weekly 表單未出現', 'err'); return;
                }
                await waitPostbacksSettle(); // 等第一次新增 weekly 的延遲重繪結束，再填才不會被清空
                if (!await ensureWeeklyPAP()) {                                     // PAP 收合時 fill 的值存不進去
                    setStatus('✗ Weekly 的 PAP 沒有展開，請手動按「新增PAP」後再試', 'err'); return;
                }
                // 填入 → 驗證沒被洗掉（sentinel: txbBriefSummary 恆有 prompt 前綴）→ 穩住才確認
                {
                    const r = await fillStable(() => fillWeeklySummary(text, false),
                        'NTUHWeb1_WeeklySummaryMainTab_txbBriefSummary');
                    if (r.ok) {
                        saveWeeklySummary();
                        setStatus('✓ 成功填入 weekly', 'ok');
                    } else {
                        setStatus('⚠ 填入後被系統清空，未自動確認，請檢查後手動確認', 'warn');
                    }
                }
            } finally { btn.disabled = false; }
        };

        // 「抓取全部data」：手動觸發 data-helper 引擎，結果進右側區塊＋左側面板
        document.getElementById('ntuh-filler-grab-outer').onclick = async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try { await grabAll(); } finally { btn.disabled = false; }
        };

        // Ditto admission note：抓入院紀錄的臆斷/O/P → 新 progress 的 PAP → 確認
        const dittoBtn = document.getElementById('ntuh-filler-ditto');
        if (dittoBtn) dittoBtn.onclick = () => runDittoAdmissionNote(dittoBtn);

        wireCustomTemplates();
        wireHandover();

        // 先畫出資料區骨架（群組＋分項標題，收合、顯示「尚未抓取」），不用等 data
        renderBlocks();
    }

    // ─────────────────────────────────────────────
    // 交班單：每位病人的 progress 頁各匯出一次，暫存在 localStorage（同院區各頁共用），收集完下載成一份 Excel
    // ─────────────────────────────────────────────
    const HANDOVER_KEY = 'ntuh_handover_sheet_v1';

    function loadHandover() {
        try {
            const saved = JSON.parse(localStorage.getItem(HANDOVER_KEY) || '[]');
            return Array.isArray(saved) ? saved : [];
        } catch (e) { return []; }
    }

    function saveHandover(entries) {
        try {
            if (entries.length) localStorage.setItem(HANDOVER_KEY, JSON.stringify(entries));
            else localStorage.removeItem(HANDOVER_KEY);
            return true;
        } catch (e) { return false; }
    }

    // ⚠️ 除病歷號外，橫幅／入院日的實際格式未經實機確認，所以先原樣帶入，不做切割
    function readHandoverPatient() {
        const bySuffix = (suffix) => {
            const el = document.querySelector(`[id$="${suffix}"]`);
            return el ? String(el.value || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
        };
        const account = [...new URLSearchParams(window.location.search)].find(([k]) => k.toLowerCase() === 'accountidse')?.[1] || '';
        const chartNo = bySuffix('lblChartNo') || bySuffix('hidChartNo');
        return {
            key: chartNo || account,
            chartNo,
            banner: bySuffix('LabelAbstractInfo'),
            bed: bySuffix('HiddenFieldBedIDSE').split('-').slice(1).map((x) => x.trim()).join('-'),
            admit: bySuffix('hiddenInDate'),
        };
    }

    // 只記抓成功的處方，並綁定病人：這頁可切換病人，別把上一位的藥帶到下一位
    let lastRx = null;
    function rememberRx(results) {
        const r = (results || []).find((x) => x.key === 'rx');
        lastRx = r && r.ok ? { patient: readHandoverPatient().key, text: r.text || '（無處方）' } : null;
    }

    let rxInFlight = null;   // 取消後馬上重按時沿用同一輪抓取，不重開背景頁
    function handoverRx(patientKey) {
        if (lastRx && lastRx.patient === patientKey) return Promise.resolve(lastRx.text);
        if (rxInFlight && rxInFlight.patient === patientKey) return rxInFlight.promise;
        const promise = grabAll().then((results) => {
            rxInFlight = null;
            if (lastRx && lastRx.patient === patientKey) return lastRx.text;
            const r = (results || []).find((x) => x.key === 'rx');
            return r && r.error ? `（處方抓取失敗：${r.error}）` : '（處方未抓到）';
        });
        rxInFlight = { patient: patientKey, promise };
        return promise;
    }

    function refreshHandoverList() {
        const entries = NTUHHandover.sortEntries(loadHandover());
        const download = document.getElementById('ntuh-handover-download');
        const list = document.getElementById('ntuh-handover-list');
        if (!download || !list) return;
        download.textContent = `⬇ 下載交班單（${entries.length} 人）`;
        download.disabled = !entries.length;
        list.textContent = '';
        const pad = (n) => String(n).padStart(2, '0');
        entries.forEach((e) => {
            const row = document.createElement('div');
            row.className = 'ho-row';
            const name = document.createElement('span');
            name.className = 'ho-name';
            const at = new Date(e.savedAt);
            // 不會自動清除，所以直接顯示匯出日期，舊資料才看得出來
            name.textContent = `${at.getMonth() + 1}/${at.getDate()} ${e.bed || e.chartNo} ${(e.banner || '').split(/[\s(（]/)[0]}`;
            name.title = `${e.banner || ''}　匯出於 ${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'ho-remove';
            remove.textContent = '✕';
            remove.title = '從交班單移除';
            remove.onclick = () => {
                saveHandover(loadHandover().filter((x) => x.key !== e.key));
                refreshHandoverList();
            };
            row.append(name, remove);
            list.appendChild(row);
        });
        if (entries.length) {
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.id = 'ntuh-handover-clear';
            clear.textContent = '全部清空';
            clear.onclick = () => {
                if (!confirm('要清空交班單裡收集的所有病人嗎？')) return;
                saveHandover([]);
                refreshHandoverList();
            };
            list.appendChild(clear);
        }
    }

    function wireHandover() {
        // lib 沒載到（網路或尚未推上 GitHub）時只停用交班單，不能拖垮整個面板
        if (!window.NTUHHandover) {
            document.getElementById('ntuh-filler-handover').disabled = true;
            document.getElementById('ntuh-handover-list').textContent = '交班單模組未載入，請重新整理或更新腳本';
            return;
        }
        const form = document.getElementById('ntuh-handover-form');
        const eventBox = document.getElementById('ntuh-handover-event');
        const okBtn = document.getElementById('ntuh-handover-ok');
        let session = null;   // 這次匯出的病人與處方；取消或重開就換一個，舊的抓取結果不再生效

        document.getElementById('ntuh-filler-handover').onclick = () => {
            const text = grabPrimaryNote();
            if (!text) { setStatus('⚠ 找不到 primary note，請先開啟筆記', 'err'); return; }
            const fields = NTUHHandover.parseNoteFields(text);
            if (!fields.diagnosis && !fields.plans && !fields.ne) {
                setStatus('⚠ 這篇筆記不是 primary note 格式（找不到 Diagnosis／Plans／Assessment）', 'err');
                return;
            }
            const patient = readHandoverPatient();
            if (!patient.key) { setStatus('⚠ 抓不到病歷號，無法匯出', 'err'); return; }
            const existing = loadHandover().find((x) => x.key === patient.key);
            // 當天重按保留已整理的 event；隔天就換成新的今日 event，免得交出昨天的內容
            const dayOf = (d) => [d.getFullYear(), d.getMonth(), d.getDate()].join('-');
            const sameDay = existing && dayOf(new Date(existing.savedAt)) === dayOf(new Date());
            eventBox.value = sameDay ? existing.event : fields.events;
            document.getElementById('ntuh-handover-who').textContent = patient.banner || patient.key;
            form.style.display = 'block';
            okBtn.disabled = false;
            session = { patient, rx: handoverRx(patient.key) };
        };

        document.getElementById('ntuh-handover-cancel').onclick = () => {
            session = null;
            form.style.display = 'none';
        };

        okBtn.onclick = async () => {
            const current = session;
            if (!current) return;
            okBtn.disabled = true;
            setStatus('🔄 整理交班單中（抓處方約需數秒）…', 'warn');
            const rx = await current.rx;
            if (session !== current) return;
            session = null;
            form.style.display = 'none';
            okBtn.disabled = false;
            const text = grabPrimaryNote();
            if (readHandoverPatient().key !== current.patient.key || !text) {
                setStatus('✗ 病人或筆記已變更，未匯出，請重新按一次', 'err');
                return;
            }
            const { diagnosis, labImage, ne, plans } = NTUHHandover.parseNoteFields(text);
            const entry = {
                ...current.patient,
                diagnosis, labImage, ne, plans, rx,
                event: eventBox.value.trim(),
                savedAt: nowMs(),
            };
            const others = loadHandover().filter((x) => x.key !== entry.key);
            if (!saveHandover([...others, entry])) {
                setStatus('✗ 瀏覽器儲存空間不足，未匯出', 'err');
                return;
            }
            refreshHandoverList();
            setStatus(rx.startsWith('（處方') ? `⚠ 已匯出，但 ${rx}` : '✓ 已匯出到交班單', rx.startsWith('（處方') ? 'warn' : 'ok');
        };

        document.getElementById('ntuh-handover-download').onclick = () => {
            const entries = loadHandover();
            if (!entries.length) { refreshHandoverList(); return; }
            const { bytes, warnings } = NTUHHandover.buildXlsx(entries);
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = `交班單_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.xlsx`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            setStatus(warnings.length ? `⚠ 已下載，${warnings.join('；')}` : `✓ 已下載交班單（${entries.length} 人）`, warnings.length ? 'warn' : 'ok');
        };

        // 別的病人分頁匯出時，這頁的人數跟著更新
        window.addEventListener('storage', (e) => { if (e.key === HANDOVER_KEY) refreshHandoverList(); });
        refreshHandoverList();
    }

    // 共用：開新 note（free note 或筆記本）→ 貼模板 → 驗證沒被洗掉 → 暫存
    async function runTemplate(tpl, btn, okMsg) {
        if (btn) btn.disabled = true;
        try {
            const openBtnId = tpl.target === 'notebook'
                ? 'NTUHWeb1_ucProgressNoteBookList_btnNoteBook'  // 左上角筆記本「新增筆記」
                : 'NTUHWeb1_btnInsertBlankNote';                 // 右側 free note「新增Note」
            await clickAndWaitPostback(openBtnId);
            if (!await waitForEl('NTUHWeb1_BlankNoteMainTab_txbBlankContnt')) {
                setStatus('✗ Note 表單未出現', 'err'); return;
            }
            const r = await fillStable(() => fillBlankNote(tpl.title || '', tpl.content, false),
                'NTUHWeb1_BlankNoteMainTab_txbBlankContnt');
            if (r.ok) {
                document.getElementById('NTUHWeb1_BlankNoteMainTab_Button1')?.click();
                setStatus(okMsg || ('✓ 已填入模板：' + (tpl.name || tpl.title || '')), 'ok');
            } else {
                setStatus('⚠ 填入後被系統清空，未自動暫存，請檢查後手動暫存', 'warn');
            }
        } finally { if (btn) btn.disabled = false; }
    }

    // ─────────────────────────────────────────────
    // 自訂模板 UI：下拉選擇 → 填入；⚙ 開管理視窗（新增／編輯／刪除／匯出匯入）
    // ─────────────────────────────────────────────
    function findTemplate(id) { return loadTemplates().find((t) => t.id === id) || null; }

    function refreshTemplateSelect(keepId) {
        const sel = document.getElementById('ntuh-tpl-select');
        if (!sel) return;
        const list = loadTemplates();
        const prev = keepId !== undefined ? keepId : sel.value;
        sel.innerHTML = list.length
            ? list.map((t) => `<option value="${t.id}">${escapeHtml(t.name || t.title || '(未命名)')}</option>`).join('')
            : '<option value="">（尚無模板，按 ⚙ 新增）</option>';
        if (prev && findTemplate(prev)) sel.value = prev;
        const fillBtn = document.getElementById('ntuh-tpl-fill');
        if (fillBtn) fillBtn.disabled = list.length === 0;
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, (c) =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function wireCustomTemplates() {
        seedTemplatesOnce();
        refreshTemplateSelect();

        document.getElementById('ntuh-tpl-fill').onclick = (e) => {
            const tpl = findTemplate(document.getElementById('ntuh-tpl-select').value);
            if (!tpl) { setStatus('⚠ 請先選擇模板', 'warn'); return; }
            return runTemplate(tpl, e.currentTarget);
        };
        document.getElementById('ntuh-tpl-manage').onclick = () => openTemplateManager();
    }

    function openTemplateManager() {
        if (document.getElementById('ntuh-tpl-modal')) return;
        const modal = document.createElement('div');
        modal.id = 'ntuh-tpl-modal';
        modal.innerHTML = `
            <div class="tm-box">
                <div class="tm-head"><span>⚙ 自訂模板管理</span><button type="button" class="tm-x" id="ntuh-tm-close">✕</button></div>
                <div class="tm-main">
                    <div class="tm-side">
                        <ul id="ntuh-tm-list"></ul>
                        <button type="button" id="ntuh-tm-new">＋ 新增模板</button>
                        <button type="button" id="ntuh-tm-reset" title="以原始內容重新加入 Duty / Primary 各一筆（不會覆蓋現有模板）">↺ 加回預設</button>
                    </div>
                    <div class="tm-edit">
                        <label>名稱（顯示在下拉選單）<input id="ntuh-tm-name" type="text" placeholder="例：ICU 交班"></label>
                        <label>Note 標題（填進病歷標題欄）<input id="ntuh-tm-title" type="text" placeholder="例：ICU Note"></label>
                        <label>開在哪裡
                            <select id="ntuh-tm-target">
                                <option value="blank">Free note（同 Duty note）</option>
                                <option value="notebook">左上角筆記本（同 Primary note）</option>
                            </select>
                        </label>
                        <label class="tm-content-label">內容<textarea id="ntuh-tm-content" placeholder="貼上模板內容…"></textarea></label>
                        <div class="tm-actions">
                            <button type="button" id="ntuh-tm-save" class="tm-ok">儲存</button>
                            <button type="button" id="ntuh-tm-del" class="tm-danger">刪除</button>
                            <button type="button" id="ntuh-tm-export">匯出 JSON</button>
                            <button type="button" id="ntuh-tm-import">匯入 JSON</button>
                        </div>
                        <div class="tm-help">
                            <b>儲存</b>＝把上面的編輯結果寫進瀏覽器（新的一筆／或更新左邊選到的那筆）。
                            <b>刪除</b>＝移除左邊選到的那筆，無法復原。<br>
                            左邊清單可<u>直接拖曳調整上下順序</u>，順序會同步到下拉選單並自動保存。<br>
                            <b>匯出 JSON</b>＝備份用。模板存在這台電腦的瀏覽器裡，<u>清除瀏覽資料、換電腦、換瀏覽器就會消失</u>；
                            設定好之後按一次，把出現在內容框的文字複製到你自己的筆記存著。
                            按完<u>先別按儲存</u>（會把 JSON 存成一筆模板），複製完直接關掉視窗或點左邊任一筆即可。<br>
                            <b>匯入 JSON</b>＝還原備份。換電腦或模板不見時按這顆，貼上先前備份的文字，會<u>附加</u>到現有模板後面（不覆蓋、不去重，重複按會重複匯入）。
                        </div>
                        <div class="tm-note" id="ntuh-tm-note"></div>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(modal);

        let currentId = null;
        const $ = (id) => document.getElementById(id);
        const note = (msg, type) => {
            const el = $('ntuh-tm-note');
            el.textContent = msg || '';
            el.className = 'tm-note' + (type ? ' ' + type : '');
        };
        // HIS 頁面會污染全域內建物件（見 nowMs 註解），任何例外都要現形，不能讓 handler 中途死掉還沒訊息
        const guard = (fn) => (ev) => {
            try { return fn(ev); }
            catch (err) {
                console.error('[NTUH filler] 模板操作失敗', err);
                note('✗ 發生錯誤：' + (err && err.message ? err.message : String(err)), 'err');
            }
        };

        // 拖曳排序狀態：拖曳生命週期都在同一次 render 內，但放外層才不會被 renderList 重設
        let dragId = null;
        const clearDropMarks = () => {
            $('ntuh-tm-list').querySelectorAll('li').forEach((el) => {
                el.classList.remove('drop-before', 'drop-after');
            });
        };

        // 把 srcId 搬到 targetId 的前／後。順序＝陣列順序，所以只要動陣列再存回去。
        const reorderTemplates = (srcId, targetId, after) => {
            const list = loadTemplates();
            const from = list.findIndex((t) => t.id === srcId);
            if (from < 0 || !list.some((t) => t.id === targetId)) return;
            const [moved] = list.splice(from, 1);
            // 注意：splice 拿掉一筆後索引會位移，target 的位置要重新找，不能沿用抽掉前的 index
            let insertAt = list.findIndex((t) => t.id === targetId);
            if (after) insertAt += 1;
            list.splice(insertAt, 0, moved);
            const err = saveTemplates(list);
            if (err) { note('✗ 排序儲存失敗：' + err, 'err'); return; }
            refreshTemplateSelect();   // 不帶參數＝沿用使用者目前選的那筆
            renderList();
            note('✓ 已調整順序', 'ok');
        };

        const renderList = () => {
            const list = loadTemplates();
            $('ntuh-tm-list').innerHTML = list.length
                ? list.map((t) => `<li data-id="${t.id}" draggable="true" title="可拖曳調整順序" class="${t.id === currentId ? 'on' : ''}">${escapeHtml(t.name || t.title || '(未命名)')}</li>`).join('')
                : '<li class="empty">尚無模板</li>';
            $('ntuh-tm-list').querySelectorAll('li[data-id]').forEach((li) => {
                li.onclick = () => { select(li.dataset.id); };

                li.ondragstart = (ev) => {
                    dragId = li.dataset.id;
                    ev.dataTransfer.effectAllowed = 'move';
                    // Firefox 要有 setData 才會真的啟動拖曳
                    ev.dataTransfer.setData('text/plain', dragId);
                    li.classList.add('dragging');
                };
                li.ondragend = () => {
                    dragId = null;
                    clearDropMarks();
                    li.classList.remove('dragging');
                };
                // 必須 preventDefault，瀏覽器才允許在這裡放開
                li.ondragover = (ev) => {
                    if (!dragId || li.dataset.id === dragId) return;
                    ev.preventDefault();
                    ev.dataTransfer.dropEffect = 'move';
                    const rect = li.getBoundingClientRect();
                    const after = ev.clientY > rect.top + rect.height / 2;
                    clearDropMarks();
                    li.classList.add(after ? 'drop-after' : 'drop-before');
                };
                li.ondragleave = () => li.classList.remove('drop-before', 'drop-after');
                li.ondrop = guard((ev) => {
                    ev.preventDefault();
                    if (!dragId || li.dataset.id === dragId) return;
                    const after = li.classList.contains('drop-after');
                    const srcId = dragId;
                    dragId = null;
                    clearDropMarks();
                    reorderTemplates(srcId, li.dataset.id, after);
                });
            });
        };
        const select = (id) => {
            const t = loadTemplates().find((x) => x.id === id);
            currentId = t ? t.id : null;
            $('ntuh-tm-name').value = t ? (t.name || '') : '';
            $('ntuh-tm-title').value = t ? (t.title || '') : '';
            $('ntuh-tm-target').value = t ? (t.target || 'blank') : 'blank';
            $('ntuh-tm-content').value = t ? (t.content || '') : '';
            note('');
            renderList();
        };

        $('ntuh-tm-new').onclick = guard(() => { select(null); $('ntuh-tm-name').focus(); });

        // 加回預設：附加一份原始 Duty / Primary，不動現有模板（改壞了的逃生口）
        $('ntuh-tm-reset').onclick = guard(() => {
            if (!confirm('會以原始內容「新增」Duty note、Primary note 各一筆（現有模板不受影響）。要繼續嗎？')) return;
            const err = saveTemplates(loadTemplates().concat(defaultTemplatesCopy()));
            if (err) { note('✗ 加回預設失敗：' + err, 'err'); return; }
            refreshTemplateSelect();
            renderList();
            note('✓ 已加回預設模板 2 筆', 'ok');
        });

        $('ntuh-tm-save').onclick = guard(() => {
            const name = $('ntuh-tm-name').value.trim();
            const content = $('ntuh-tm-content').value;
            if (!name) { note('⚠ 請輸入名稱', 'warn'); $('ntuh-tm-name').focus(); return; }
            if (!content.trim()) { note('⚠ 內容不可空白', 'warn'); $('ntuh-tm-content').focus(); return; }
            const list = loadTemplates();
            const data = { name, title: $('ntuh-tm-title').value.trim() || name, target: $('ntuh-tm-target').value, content };
            const idx = list.findIndex((t) => t.id === currentId);
            const isNew = idx < 0;
            if (!isNew) list[idx] = Object.assign({}, list[idx], data);
            else { data.id = newTemplateId(); list.push(data); currentId = data.id; }
            const err = saveTemplates(list);
            if (err) { note('✗ 儲存失敗：' + err, 'err'); return; }
            refreshTemplateSelect(currentId);
            renderList();
            note(`✓ 已${isNew ? '新增' : '更新'}「${name}」，目前共 ${list.length} 筆`, 'ok');
        });

        $('ntuh-tm-del').onclick = guard(() => {
            if (!currentId) { note('⚠ 尚未選擇模板'); return; }
            const t = loadTemplates().find((x) => x.id === currentId);
            if (!confirm(`確定刪除模板「${t ? (t.name || t.title) : ''}」？此動作無法復原。`)) return;
            const err = saveTemplates(loadTemplates().filter((x) => x.id !== currentId));
            if (err) { note('✗ 刪除失敗：' + err, 'err'); return; }
            select(null);
            refreshTemplateSelect('');
            note('✓ 已刪除', 'ok');
        });

        $('ntuh-tm-export').onclick = guard(() => {
            const json = JSON.stringify(loadTemplates(), null, 2);
            $('ntuh-tm-content').value = json;
            $('ntuh-tm-content').select();
            note(`已把全部 ${loadTemplates().length} 筆模板的 JSON 放進內容框並選取，請按 Ctrl+C 複製後貼到自己的筆記保存（別按儲存）`, 'warn');
        });

        $('ntuh-tm-import').onclick = guard(() => {
            const raw = prompt('貼上先前匯出的模板 JSON（會「附加」到現有模板，不會覆蓋）：');
            if (!raw) return;
            let arr;
            try { arr = JSON.parse(raw); } catch (e) { note('✗ JSON 格式錯誤', 'err'); return; }
            if (!Array.isArray(arr)) { note('✗ 內容不是陣列', 'err'); return; }
            const list = loadTemplates();
            let n = 0;
            arr.forEach((t) => {
                if (!t || typeof t.content !== 'string') return;
                list.push({ id: newTemplateId(), name: t.name || t.title || '匯入模板', title: t.title || t.name || '', target: t.target === 'notebook' ? 'notebook' : 'blank', content: t.content });
                n++;
            });
            const err2 = saveTemplates(list);
            if (err2) { note('✗ 匯入失敗：' + err2, 'err'); return; }
            refreshTemplateSelect();
            renderList();
            note(`✓ 已匯入 ${n} 筆`, 'ok');
        });

        $('ntuh-tm-close').onclick = () => modal.remove();
        modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

        renderList();
        const first = loadTemplates()[0];
        if (first) select(first.id);
    }

    // 區塊分組：key → 群組（顏色對應面板卡標題）
    const BLOCK_GROUPS = [
        // 生命徵象只剩一張圖卡（含可展開的數據表）：TPR／BP／SpO2／GCS／Pain／U/O 都在圖與數據表裡，文字卡已全數移除
        { title: '生命徵象',   keys: [], color: '#6fd0e0' },
        { title: '管路 · 照護', keys: ['catheter', 'consult', 'diet'], color: '#7adba0' },
        { title: '藥物 · 報告', keys: ['rx', 'meds', 'lab', 'image'],  color: '#f0a860' },
    ];
    // key → 標題（供抓取前先畫骨架用；抓取後結果自帶 label 亦同）
    const KEY_LABELS = {
        tprbp: '[TPR+BP]', uo: '[UO]',
        catheter: '[Tubes]', consult: '[Consult]', diet: '[Diet]',
        rx: '[Rx]', meds: '[Abx]', lab: '[Lab]', image: '[Image]',
    };


    // ── 生命徵象圖（窄版，沿用 morning-briefing 的院內樣式）──────────────
    // 四條軸由左至右 BP/R/P/T、各自同色；正常帶 = T 36–38、P 60–100、R 10–22、BP 50–150（由上往下 2/5 處到 4/5 處），其餘為異常區；
    // 未量測（NA）不連線。配色取自院內圖：異常 #ffd4d3、正常 #d3e7d0。點軸可切換該項顯示。
    // 面板只有 380px，所以幾何重排（不是縮放 morning-briefing 的 990px 版，那樣字會小到看不清）。
    const VC = { X0: 112, X1: 340, Y0: 22, Y1: 150, W: 350, H: 202 };
    const VC_AXES = [
        { k: 'BP', x: 24, color: 'green', lo: 0, hi: 250, step: 50 },
        { k: 'R', x: 51, color: 'black', lo: 4, hi: 34, step: 6, naY: 128 },
        { k: 'P', x: 78, color: 'red', lo: 40, hi: 140, step: 20, naY: 114 },
        { k: 'T', x: 105, color: 'blue', lo: 35, hi: 40, step: 1, naY: 144 },
    ];
    const vcEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const vcTwo = (n) => String(n).padStart(2, '0');
    const vcHm = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${vcTwo(d.getHours())}:${vcTwo(d.getMinutes())}`; };

    // 滑過顯示時間與數值的黃色提示框（同 morning-briefing）：感應區帶 data-t／data-v，提示框畫在 svg 最上層
    const VC_TIP = '<g class="tt" display="none" pointer-events="none"><rect fill="yellow" stroke="black" rx="2" ry="2"/><text x="5" y="13"><tspan class="t1" x="5" font-family="Arial" font-weight="bold" font-size="10"> </tspan><tspan class="t2" x="5" dy="1.2em" font-weight="bold" font-size="11" fill="blue"> </tspan></text></g>';
    const vcHit = (x, y, r, t, v) => `<circle class="hit" cx="${x}" cy="${y}" r="${r}" fill="transparent" style="stroke:none" data-t="${vcEsc(t)}" data-v="${vcEsc(v)}"/>`;

    function vitalsChartSvg(series, win, pains, weights) {
        const span = win.toMs - win.fromMs;
        const X = (ms) => +(VC.X0 + ((ms - win.fromMs) / span) * (VC.X1 - VC.X0)).toFixed(2);
        const Y = (a, v) => {
            const c = Math.min(a.hi, Math.max(a.lo, v));
            return +(VC.Y1 - ((c - a.lo) / (a.hi - a.lo)) * (VC.Y1 - VC.Y0)).toFixed(2);
        };
        // 五等分，由上往下：異常 2／正常 2／異常 1（同院內圖與 morning-briefing 的 109／193）→ 正常上限 T 38／P 100／R 22／BP 150，下限 36／60／10／50
        const band = (VC.Y1 - VC.Y0) / 5;
        const yTop = +(VC.Y0 + band * 2).toFixed(2), yBot = +(VC.Y0 + band * 4).toFixed(2);
        const st = (a) => `fill:${a.color};stroke:${a.color}`;
        let s = `<svg class="ntuh-vc" viewBox="0 0 ${VC.W} ${VC.H}" width="100%" role="img" aria-label="生命徵象圖">`;
        s += `<rect width="${VC.W}" height="${VC.H}" fill="#fffffd"/>`
            + `<rect x="${VC.X0}" y="${VC.Y0}" width="${VC.X1 - VC.X0}" height="${yTop - VC.Y0}" fill="#ffd4d3"/>`
            + `<rect x="${VC.X0}" y="${yTop}" width="${VC.X1 - VC.X0}" height="${yBot - yTop}" fill="#d3e7d0"/>`
            + `<rect x="${VC.X0}" y="${yBot}" width="${VC.X1 - VC.X0}" height="${VC.Y1 - yBot}" fill="#ffd4d3"/>`
            + `<line x1="${VC.X0}" x2="${VC.X1}" y1="${yTop}" y2="${yTop}" stroke="#000" stroke-opacity=".2"/><line x1="${VC.X0}" x2="${VC.X1}" y1="${yBot}" y2="${yBot}" stroke="#000" stroke-opacity=".2"/>`;
        // 日期標在上方；每個午夜一條深色垂直線；下方每 12 小時一個時間刻度
        const dlbl = (ms, x, anchor) => { const d = new Date(ms); return `<text x="${x}" y="12" text-anchor="${anchor}" style="fill:#000;font-size:10px">${d.getMonth() + 1}/${d.getDate()}</text>`; };
        s += dlbl(win.fromMs, VC.X0 + 2, 'start');
        const d0 = new Date(win.fromMs); d0.setHours(24, 0, 0, 0);
        for (let m = d0.getTime(); m < win.toMs; m += 86400000) {
            const x = X(m);
            s += `<line x1="${x}" x2="${x}" y1="${VC.Y0}" y2="${VC.Y1 + 4}" stroke="#000" stroke-opacity=".25" stroke-width="1.3"/>${dlbl(m, x + 2, 'start')}`;
        }
        const t0 = new Date(win.fromMs); t0.setMinutes(0, 0, 0);
        for (let t = t0.getTime(); t <= win.toMs; t += 3600000) {
            const h = new Date(t).getHours();
            if (t < win.fromMs || h % 12 !== 0 || h === 0) continue;
            s += `<text x="${X(t)}" y="${VC.Y1 + 13}" text-anchor="middle" style="fill:#898781;font-size:9px">${vcTwo(h)}:00</text>`;
        }
        // 軸
        for (const a of VC_AXES) {
            s += `<g class="ax" data-s="${a.k}" style="${st(a)};stroke-width:.3;cursor:pointer"><text x="${a.x - 12}" y="12" style="font-size:10px;font-weight:700">${a.k}</text>`
                + `<line x1="${a.x}" y1="${VC.Y1}" x2="${a.x}" y2="${VC.Y0}" style="stroke-width:1"/>`;
            for (let v = a.lo; v <= a.hi + 1e-9; v += a.step) {
                const y = Y(a, v);
                s += `<text x="${a.x - 3}" y="${y + 3}" text-anchor="end" style="font-size:8px">${v}</text><line x1="${a.x - 3}" y1="${y}" x2="${a.x}" y2="${y}" style="stroke-width:1"/>`;
            }
            s += '</g>';
        }
        // 資料：T/P/R 點與線（NA 斷線）；BP 為收縮/舒張壓誤差線。感應區（.hit／.hitl）供滑過顯示時間與數值
        for (const a of VC_AXES) {
            s += `<g class="ser" data-s="${a.k}" style="${st(a)}">`;
            if (a.k === 'BP') {
                for (const o of series) {
                    if (!Number.isFinite(o.SBP) || !Number.isFinite(o.DBP)) continue;
                    const x = X(o.ms), y1 = Y(a, o.SBP), y2 = Y(a, o.DBP);
                    s += `<g><line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" style="stroke-width:1"/>`
                        + `<line x1="${x - 3}" y1="${y1}" x2="${x + 3}" y2="${y1}" style="stroke-width:1"/><line x1="${x - 3}" y1="${y2}" x2="${x + 3}" y2="${y2}" style="stroke-width:1"/>`
                        + `<line class="hitl" x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="transparent" stroke-width="9" data-t="${vcEsc(vcHm(o.ms))}" data-v="${o.SBP}/${o.DBP}"/></g>`;
                }
            } else {
                let prev = null;
                for (const o of series) {
                    const v = o[a.k], x = X(o.ms);
                    if (Number.isFinite(v)) {
                        const y = Y(a, v);
                        if (prev) s += `<line x1="${prev.x}" y1="${prev.y}" x2="${x}" y2="${y}" style="stroke-width:1"/>`;
                        s += `<circle cx="${x}" cy="${y}" r="2.3" style="stroke:none"/>` + vcHit(x, y, 7, vcHm(o.ms), v);
                        prev = { x, y };
                    } else if (o['na' + a.k]) {
                        s += `<text x="${x}" y="${a.naY}" text-anchor="middle" style="font-size:8px;stroke:none">NA</text>` + vcHit(x, a.naY - 3, 7, vcHm(o.ms), '未量測');
                        prev = null;
                    }
                }
            }
            s += '</g>';
        }
        // SpO2 列：每次量測一個數字（顏色依高低 ≥96／94–95／92–93／≤91），給氧期間整段藍底並標裝置與流量
        const pts = series.filter((o) => Number.isFinite(o.SpO2));
        let rowBottom = VC.Y1 + 18;
        if (pts.length) {
            const SY0 = VC.Y1 + 18, SY1 = SY0 + 20;
            rowBottom = SY1 + 12;
            const color = (v) => (v >= 96 ? '#27500A' : v >= 94 ? '#854F0B' : v >= 92 ? '#b4531a' : '#a32d2d');
            const o2Text = (o) => { const x = window.NTUHNews2 ? window.NTUHNews2.oxygenInfo(o.inside) : {}; return [x.device, x.flow !== null && x.flow !== undefined ? x.flow + 'L' : ''].filter(Boolean).join(' ') || '給氧'; };
            s += `<text x="4" y="${SY0 + 14}" style="fill:#444;font-size:9px">SpO₂ %</text>`
                + `<rect x="${VC.X0}" y="${SY0}" width="${VC.X1 - VC.X0}" height="${SY1 - SY0}" rx="3" fill="#fffffd" stroke="#c3c2b7"/>`;
            const half = 18;
            for (let i = 0; i < pts.length; i++) {
                if (!pts[i].onOxygen) continue;
                let j = i;
                while (j + 1 < pts.length && pts[j + 1].onOxygen) j++;
                const left = Math.max(VC.X0, i > 0 ? Math.max((X(pts[i - 1].ms) + X(pts[i].ms)) / 2, X(pts[i].ms) - half) : X(pts[i].ms) - half);
                const right = Math.min(VC.X1, j + 1 < pts.length ? Math.min((X(pts[j].ms) + X(pts[j + 1].ms)) / 2, X(pts[j].ms) + half) : X(pts[j].ms) + half);
                s += `<rect x="${left.toFixed(1)}" y="${SY0}" width="${Math.max(2, right - left).toFixed(1)}" height="${SY1 - SY0}" fill="#b5d4f4" opacity=".65"/>`
                    + `<text x="${(left + 2).toFixed(1)}" y="${SY1 + 9}" style="fill:#185FA5;font-size:8px">${vcEsc(o2Text(pts[i]))}</text>`;
                i = j;
            }
            let lastX = -1e9;
            for (const o of pts) {
                const x = X(o.ms), c = color(o.SpO2);
                if (x - lastX >= 17) { s += `<text x="${x}" y="${SY0 + 14}" text-anchor="middle" style="fill:${c};font-size:10px;font-weight:${o.SpO2 <= 93 ? 700 : 500}">${o.SpO2}</text>`; lastX = x; }
                // 太擠時不畫字也不畫小圓點（圓點會壓在鄰近的數字上）；滑過感應區與數據表仍看得到
                s += vcHit(x, (SY0 + SY1) / 2, 9, vcHm(o.ms), `SpO₂ ${o.SpO2}%${o.onOxygen ? '（' + o2Text(o) + '）' : '（室內空氣）'}`);
            }
        }
        // GCS／Pain／U/O 列：同一個時間軸，每次量測一個值（太擠時只畫小圓點）。UO 沒有日期的列不會進圖
        const valRow = (label, rows, text, color, gap, tipName, unit) => {
            if (!rows.length) return;
            const y0 = rowBottom, y1 = y0 + 18;
            s += `<text x="4" y="${y0 + 13}" style="fill:#444;font-size:9px">${label}</text>`
                + `<rect x="${VC.X0}" y="${y0}" width="${VC.X1 - VC.X0}" height="18" rx="3" fill="#fffffd" stroke="#c3c2b7"/>`;
            let lastX = -1e9;
            for (const o of rows) {
                const x = X(o.ms), c = color(o);
                if (x - lastX >= gap) { s += `<text x="${Math.min(VC.X1 - gap / 2, Math.max(VC.X0 + gap / 2, x))}" y="${y0 + 13}" text-anchor="middle" style="fill:${c};font-size:9.5px;font-weight:600">${vcEsc(text(o))}</text>`; lastX = x; }
                // 太擠時不畫字也不畫小圓點（圓點會壓在鄰近的數字上）；滑過感應區與數據表仍看得到
                s += vcHit(x, y0 + 9, 9, vcHm(o.ms), `${tipName} ${text(o)}${unit ? ' ' + unit : ''}${o.note ? '（' + o.note + '）' : ''}`);
            }
            rowBottom = y1 + 8;
        };
        valRow('GCS', series.filter((o) => o.gcs), (o) => o.gcs, (o) => (/^E4M6V[5A]$/i.test(o.gcs) ? '#27500A' : '#a32d2d'), 40, 'GCS');
        valRow('Pain', (pains || []).filter((o) => o.ms >= win.fromMs && o.ms <= win.toMs).map((o) => ({ ms: o.ms, pain: o.v })), (o) => o.pain, (o) => (o.pain >= 4 ? '#a32d2d' : o.pain >= 1 ? '#b4531a' : '#27500A'), 9, 'Pain');
        valRow('U/O', series.filter((o) => Number.isFinite(o.uo) && o.uo > 0), (o) => o.uo, () => '#185FA5', 22, 'U/O', 'mL');
        // 體重：只畫落在圖時間窗內的（data-helper 給近 14 天全部）；備註（如「坐秤」）放在提示框
        valRow('體重', (weights || []).filter((o) => o.ms >= win.fromMs && o.ms <= win.toMs).map((o) => ({ ms: o.ms, kg: o.kg, note: o.note })), (o) => o.kg, () => '#444', 30, '體重', 'kg');
        return s.replace(/viewBox="0 0 350 \d+"/, `viewBox="0 0 ${VC.W} ${Math.max(VC.Y1 + 20, rowBottom)}"`) + VC_TIP + '</svg>';
    }

    // 數據表（同 morning-briefing 的欄位，另加 GCS／Pain／U/O——文字卡拿掉後，這些只剩這裡看得到）。
    // Pain 有自己的時間點，所以和量測組合併成同一條時間序列，沒有的欄位顯示 —
    function vitalsTable(series, pains, win, weights) {
        const c = (v) => (Number.isFinite(v) ? v : '—');
        const rows = series.map((o) => ({ ms: o.ms, o }))
            .concat((pains || []).filter((x) => x.ms >= win.fromMs && x.ms <= win.toMs).map((x) => ({ ms: x.ms, pain: x.v })))
            .concat((weights || []).filter((x) => x.ms >= win.fromMs && x.ms <= win.toMs).map((x) => ({ ms: x.ms, wt: x })))
            .sort((a, b) => a.ms - b.ms);
        const cell = (v) => `<td>${v}</td>`;
        const body = rows.map(({ ms, o, pain, wt }) => {
            const spo2 = o && Number.isFinite(o.SpO2) ? o.SpO2 + '%' + (o.onOxygen ? ' 給氧' : '') : '—';
            const bp = o && Number.isFinite(o.SBP) ? o.SBP + '/' + (Number.isFinite(o.DBP) ? o.DBP : '—') : '—';
            return '<tr>' + cell(vcEsc(vcHm(ms))) + cell(o ? c(o.T) : '—') + cell(o ? c(o.P) : '—') + cell(o ? c(o.R) : '—')
                + cell(bp) + cell(spo2) + cell(o && o.gcs ? vcEsc(o.gcs) : '—') + cell(o && Number.isFinite(o.uo) ? o.uo : '—')
                + cell(pain !== undefined ? pain : '—')
                + (wt ? `<td title="${vcEsc(wt.note)}">${vcEsc(wt.kg)}</td>` : cell('—')) + '</tr>';
        }).join('');
        return `<details class="ntuh-vt"><summary>數據表（${rows.length} 筆）</summary><div class="ntuh-vt-scroll"><table><thead><tr><th>時間</th><th>T</th><th>HR</th><th>RR</th><th>BP</th><th>SpO₂</th><th>GCS</th><th>U/O</th><th>Pain</th><th>體重</th></tr></thead><tbody>${body}</tbody></table></div></details>`;
    }

    // 時間窗：最近 48 小時（終點取「現在」與最後一筆量測較晚者）。uoText＝[UO] 來源的文字（沒有日期的 U/O 只有它看得到）
    function buildVitalsChart(series, pains, uoText, weights, weightErr) {
        if (!series || !series.length) return null;
        const last = series[series.length - 1].ms;
        const toMs = Math.max(nowMs(), last);
        const win = { fromMs: toMs - 48 * 3600000, toMs };
        const inWin = series.filter((o) => o.ms >= win.fromMs && o.ms <= win.toMs);
        if (!inWin.length) return null;
        const wrap = document.createElement('div');
        const undatedUo = uoText && !/^（無）/.test(uoText) && uoText.indexOf('@') < 0 ? `<div class="ntuh-vt-note">${vcEsc(uoText)}（院內未標日期）</div>` : '';
        const wtErr = weightErr ? `<div class="ntuh-vt-note" style="color:#b02a2a">體重抓取失敗：${vcEsc(weightErr)}</div>` : '';
        wrap.innerHTML = vitalsChartSvg(inWin, win, pains, weights) + vitalsTable(inWin, pains, win, weights) + undatedUo + wtErr;
        wrap.style.cssText = 'padding:4px 6px 6px;background:#fffffd';
        const svg = wrap.querySelector('svg.ntuh-vc');
        // 點軸切換該項顯示（BP/R/P/T）
        wrap.querySelectorAll('g.ax').forEach((ax) => {
            ax.addEventListener('click', () => {
                const k = ax.getAttribute('data-s');
                const isOff = ax.classList.toggle('off');
                ax.style.opacity = isOff ? '.25' : '';
                const ser = wrap.querySelector(`g.ser[data-s="${k}"]`);
                if (ser) ser.style.visibility = isOff ? 'hidden' : '';
            });
        });
        // 滑過感應區 → 黃色提示框（邏輯同 morning-briefing 的 pageScript）
        const tt = svg.querySelector('.tt');
        const hideTip = () => tt.setAttribute('display', 'none');
        svg.addEventListener('pointerleave', hideTip);
        svg.addEventListener('pointermove', (ev) => {
            const h = ev.target.closest && ev.target.closest('.hit,.hitl');
            if (!h) { hideTip(); return; }
            const box = tt.querySelector('rect'), text = tt.querySelector('text'), vb = svg.viewBox.baseVal;
            tt.querySelector('.t1').textContent = h.getAttribute('data-t');
            tt.querySelector('.t2').textContent = h.getAttribute('data-v');
            const pt = svg.createSVGPoint();
            pt.x = ev.clientX; pt.y = ev.clientY;
            const pp = pt.matrixTransform(svg.getScreenCTM().inverse());
            tt.setAttribute('display', 'inline');
            const bb = text.getBBox();
            const w = bb.x + bb.width + 6, hh = bb.y + bb.height + 6;
            box.setAttribute('width', w); box.setAttribute('height', hh);
            let x = pp.x + 10, y = pp.y + 10;
            if (x + w > vb.width) x = vb.width - w;
            if (y + hh > vb.height) y = pp.y - hh - 6;
            tt.setAttribute('transform', `translate(${x},${y})`);
        });
        return wrap;
    }

    function renderBlocks(results) {
        const wrap = document.getElementById('ntuh-filler-outer');
        if (!wrap) return;
        wrap.innerHTML = '';
        const byKey = {};
        (results || []).forEach((r) => { byKey[r.key] = r; });

        // 交班筆記 + 今日護理紀錄 → 灌進左側面板兩區塊（不進右側區塊）
        const setLeft = (id, r, emptyMsg) => {
            const el = document.getElementById(id);
            if (el && r) el.textContent = r.ok ? (r.text || emptyMsg) : ('抓取失敗：' + r.error);
        };
        setLeft('ntuh-hl-handover', byKey['handover'], '（無交班筆記）');
        setLeft('ntuh-hl-nursing', byKey['nursing'], '（今日無護理紀錄）');
        // 收合時在標題列提示「有紀錄」，免得漏看
        const hLeftBox = document.getElementById('ntuh-handover-left');
        if (hLeftBox && byKey['nursing']) {
            hLeftBox.dataset.nursingHas = byKey['nursing'].ok && byKey['nursing'].text ? '1' : '';
            if (hLeftBox.syncNursingToggle) hLeftBox.syncNursingToggle();
        }

        // 左側標題點擊跳轉對應頁面（交班 / 護理紀錄）
        const wireLeftTitle = (titleId, baseText, r) => {
            const el = document.getElementById(titleId);
            if (!el || !r || !r.url) return;
            el.textContent = baseText + ' ↗';
            el.classList.add('ntuh-linkable');
            el.title = '開啟對應頁面';
            el.onclick = () => window.open(r.url, '_blank');
        };
        wireLeftTitle('ntuh-hl-handover-title', '🗒 交班筆記', byKey['handover']);
        wireLeftTitle('ntuh-hl-nursing-title', '📋 今日護理紀錄', byKey['nursing']);

        // 抓過 data 後才顯示左側面板（並記住，重開面板時沿用）
        const hLeftEl = document.getElementById('ntuh-handover-left');
        if (hLeftEl && (byKey['handover'] || byKey['nursing'])) {
            hLeftEl.dataset.grabbed = '1';
            hLeftEl.style.display = 'flex';
        }

        BLOCK_GROUPS.forEach((g) => {
            // 永遠畫出全部群組與分項（骨架）；有抓到才展開填入，沒抓到收合顯示「尚未抓取」
            const grp = document.createElement('div');
            grp.className = 'ntuh-grp';
            grp.textContent = g.title;
            wrap.appendChild(grp);

            // 生命徵象群組：先放時序圖（資料來自 tprbp 的 series；舊版 data-helper 沒有 series 就略過）。
            // 抓取前也要留標題＋一張「尚未抓取」的卡片（曾整組隱藏，結果展開前圖卡不見，已還原）
            const tp = g.title === '生命徵象' ? byKey['tprbp'] : null;
            let chartEl = tp && tp.ok ? buildVitalsChart(tp.series, tp.pains, (byKey['uo'] && byKey['uo'].ok) ? byKey['uo'].text : '', byKey['weight'] && byKey['weight'].ok ? byKey['weight'].weights : [], byKey['weight'] && !byKey['weight'].ok ? byKey['weight'].error : '') : null;
            if (g.title === '生命徵象' && !chartEl) {
                // 沒有圖可畫時留一行狀態，避免整個區塊無聲消失
                chartEl = document.createElement('div');
                chartEl.style.cssText = 'padding:8px 10px;font-size:12px;background:#fff;color:#2b3a2b';
                chartEl.textContent = !tp ? '尚未抓取' : !tp.ok ? ('抓取失敗：' + tp.error) : (tp.series ? '（近 48 小時沒有量測）' : '（資料來源版本過舊：請更新 progress-note-data-helper）');
            }
            if (chartEl) {
                const card = document.createElement('div');
                card.className = 'ntuh-blk';
                const head = document.createElement('div');
                head.className = 'ntuh-blk-head';
                const title = document.createElement('span');
                title.textContent = '[生命徵象圖 48h]' + (tp && tp.url ? ' ↗' : '');
                title.style.color = g.color;
                if (tp && tp.url) {
                    title.classList.add('ntuh-linkable');
                    title.title = '開啟對應頁面';
                    title.onclick = (ev) => { ev.stopPropagation(); window.open(tp.url, '_blank'); };
                }
                head.appendChild(title);
                head.onclick = () => { chartEl.style.display = chartEl.style.display === 'none' ? 'block' : 'none'; };
                card.appendChild(head);
                card.appendChild(chartEl);
                wrap.appendChild(card);
            }

            g.keys.forEach((k) => {
                const r = byKey[k];
                const label = KEY_LABELS[k] || k;
                // Lab 有四種排版版本時，依偏好挑一個；其餘來源照舊用 r.text
                const variantText = k === 'lab' ? labVariantText(r) : null;
                let text = !r ? '尚未抓取'
                    : (r.ok ? (variantText || r.text || '（無資料）') : ('抓取失敗：' + r.error));

                const card = document.createElement('div');
                card.className = 'ntuh-blk';
                const head = document.createElement('div');
                head.className = 'ntuh-blk-head';
                const title = document.createElement('span');
                title.textContent = label + (r && !r.ok ? ' ✗' : '') + (r && r.url ? ' ↗' : '');
                title.style.color = !r ? '#8a9a80' : (r.ok ? g.color : '#e05c5c');
                if (r && r.url) {
                    title.classList.add('ntuh-linkable');
                    title.title = '開啟對應頁面';
                    title.onclick = (ev) => { ev.stopPropagation(); window.open(r.url, '_blank'); };
                }
                const copy = document.createElement('button');
                copy.className = 'ntuh-blk-copy';
                copy.textContent = '⧉';
                copy.title = '複製這段';
                head.appendChild(title);

                // Lab 排版切換：只在真的拿到多版本時才畫（舊版 lab-summary 沒有 variants）
                if (k === 'lab' && r && r.ok && r.variants) {
                    const seg = (prefKey, options, getCur) => {
                        const box = document.createElement('span');
                        box.className = 'ntuh-blk-seg';
                        box.onclick = (ev) => ev.stopPropagation();   // 別觸發標題列的收合
                        options.forEach(([val, lbl]) => {
                            const b = document.createElement('button');
                            b.type = 'button';
                            b.textContent = lbl;
                            b.dataset.val = val;
                            const usable = labViewAvailable(r, val);
                            if (getCur() === val) b.classList.add('on');
                            if (!usable) {
                                b.classList.add('off');
                                b.title = '這份報告頁算不出「' + lbl + '」（綠單／橫式版面沒有參考值欄）';
                            }
                            b.onclick = () => {
                                if (!usable) return;
                                setLabPref(prefKey, val);
                                renderLabVariant();
                            };
                            box.appendChild(b);
                        });
                        return box;
                    };
                    const viewSeg = seg(LAB_VIEW_KEY, LAB_VIEWS, getLabView);
                    head.appendChild(viewSeg);

                    // 切換後：重畫內容、更新按鈕高亮，並讓「複製」跟著拿到新內容
                    var renderLabVariant = () => {
                        text = labVariantText(r) || r.text || '（無資料）';
                        body.textContent = text;
                        viewSeg.querySelectorAll('button').forEach((b) => {
                            b.classList.toggle('on', b.dataset.val === getLabView());
                        });
                    };
                }

                head.appendChild(copy);

                const body = document.createElement('pre');
                body.className = 'ntuh-blk-body';
                if (['rx', 'meds', 'lab', 'image'].includes(k)) {
                    body.classList.add('ntuh-blk-body-compact');
                }
                body.textContent = text;
                body.style.display = r ? 'block' : 'none'; // 抓到才展開，骨架先收合

                copy.onclick = (ev) => {
                    ev.stopPropagation();
                    navigator.clipboard.writeText(label + '\n' + text).then(() => {
                        copy.textContent = '✓';
                        setTimeout(() => { copy.textContent = '⧉'; }, 1200);
                    });
                };
                head.onclick = () => { body.style.display = body.style.display === 'none' ? 'block' : 'none'; };

                card.appendChild(head);
                card.appendChild(body);
                wrap.appendChild(card);
            });
        });
    }

    // ── Lab 排版切換 ────────────────────────────────────────────
    // key 與 lab-summary 完全相同：兩支腳本跑在同一個 origin，共用同一份偏好，
    // 在這裡切換，下次直接開檢驗報告頁也會是同一個排版。
    const LAB_VIEW_KEY = 'ntuh_lab_view_mode';
    const LAB_VIEWS = [['trend', '趨勢'], ['table', '表格'], ['interpret', '判讀']];

    function getLabView() {
        try {
            const v = localStorage.getItem(LAB_VIEW_KEY);
            return (v === 'trend' || v === 'interpret') ? v : 'table';
        } catch (e) { return 'table'; }
    }
    const setLabPref = (key, v) => { try { localStorage.setItem(key, v); } catch (e) { /* noop */ } };

    // 疏密固定用緊湊：這個面板的欄寬本來就窄，寬鬆版會被撐開。
    // 也刻意**不寫回** spacing 偏好——那把 key 是跟檢驗報告頁共用的，
    // 這裡的顯示需求不該去改那邊的設定。
    function labVariantText(r) {
        const v = r && r.variants;
        if (!v) return null;
        const view = getLabView();
        return v[view + '_compact'] || v[view + '_spacious'] || null;
    }

    // 判讀只有清單版報告頁算得出來（綠單/橫式沒有參考值欄）。
    // 算不出來時把那顆鈕變灰並標明原因，而不是讓人按了沒反應。
    function labViewAvailable(r, view) {
        const v = (r && r.variants) || {};
        return !!(v[view + '_compact'] || v[view + '_spacious']);
    }

    // 抓 primary note，回傳內容（無則回 null）。狀態統一由 setStatus（上方狀態框）呈現
    function grabPrimaryNote() {
        return getNoteContent() || null;
    }

    // 儲存 primary note（blank note，存法同今日更新的 Button1），等 postback 完成再往下
    async function savePrimaryNote() {
        const btn = document.getElementById('NTUHWeb1_BlankNoteMainTab_Button1');
        if (!btn) return false;
        await clickAndWaitPostback('NTUHWeb1_BlankNoteMainTab_Button1');
        return true;
    }

    // 觸發 data-helper 背景抓取，回傳 Promise（結果進面板；逾時則略過續行不卡住）
    function grabAll() {
        return new Promise((resolve) => {
            setStatus('🔄 背景抓取中…（約需數秒）', 'warn');
            try { localStorage.removeItem('ntuh_datahelper_result'); } catch (e) { /* noop */ }
            let done = false;
            const finish = (results) => {
                if (done) return; done = true;
                document.removeEventListener('ntuh-datahelper-result', onResult);
                clearTimeout(to);
                resolve(results);
            };
            const onResult = () => {
                let results = [];
                try { results = JSON.parse(localStorage.getItem('ntuh_datahelper_result') || '[]'); } catch (e) { results = []; }
                try { localStorage.removeItem('ntuh_datahelper_result'); } catch (e) { /* noop */ }
                rememberRx(results);
                renderBlocks(results);
                const ok = results.filter((r) => r.ok).length;
                setStatus(ok === results.length ? '✓ 抓取完成' : `部分成功（${ok}/${results.length}）`,
                    ok === results.length ? 'ok' : 'warn');
                finish(results);
            };
            const to = setTimeout(() => {
                setStatus('⚠ data-helper 無回應，略過抓取續行', 'warn');
                finish(null);
            }, 60000); // 含 lab 失敗時的重開重試預算
            document.addEventListener('ntuh-datahelper-result', onResult);
            document.dispatchEvent(new CustomEvent('ntuh-datahelper-grab'));
        });
    }

    // 點 ASP.NET 按鈕並等其 UpdatePanel 非同步 postback 完成（否則會搶在新 note 建好前就填+存）
    function clickAndWaitPostback(btnId, timeout = 8000) {
        return new Promise((resolve) => {
            const btn = document.getElementById(btnId);
            if (!btn) return resolve(false);
            let settled = false;
            const done = (ok) => { if (settled) return; settled = true; resolve(ok); };
            try {
                const prm = window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager.getInstance();
                if (prm) {
                    const handler = () => { prm.remove_endRequest(handler); setTimeout(() => done(true), 150); };
                    prm.add_endRequest(handler);
                    btn.click();
                    setTimeout(() => done(true), timeout); // 保險：沒收到 endRequest 也放行
                } else {
                    btn.click();
                    setTimeout(() => done(true), 800);
                }
            } catch (e) { btn.click(); setTimeout(() => done(true), 800); }
        });
    }

    // 等所有 UpdatePanel postback 安靜下來（begin/endRequest 連續 quietMs 無動靜才放行）。
    // 用途：新增 Weekly 第一次會有「延遲重繪」，只等單一 endRequest 會搶在它之前填→被清空。
    function waitPostbacksSettle(quietMs = 1300, maxWait = 9000) {
        return new Promise((resolve) => {
            const prm = window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager.getInstance();
            if (!prm) return setTimeout(resolve, 400);
            let last = nowMs();
            const bump = () => { last = nowMs(); };
            prm.add_beginRequest(bump);
            prm.add_endRequest(bump);
            const start = nowMs();
            const iv = setInterval(() => {
                if (nowMs() - last >= quietMs || nowMs() - start > maxWait) {
                    clearInterval(iv);
                    prm.remove_beginRequest(bump);
                    prm.remove_endRequest(bump);
                    resolve();
                }
            }, 200);
        });
    }

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // 填入後可能被「新增 note 的後續非同步重繪」洗掉 → 填→等→驗證 sentinel 欄位仍有值。
    // weekly 的重繪較晚，單次檢查會誤判「穩了」→要求**連續兩次**檢查都在才算真穩；
    // 被洗就重填，穩不住則回 ok:false 讓呼叫端別自動確認（避免存空表）。
    const stillHas = (id) => { const el = document.getElementById(id); return !!(el && (el.value || '').trim()); };
    async function fillStable(fillFn, sentinelId, tries = 5) {
        let results = fillFn();
        for (let i = 0; i < tries; i++) {
            await sleep(600);
            if (!stillHas(sentinelId)) { results = fillFn(); continue; } // 被洗→重填
            await sleep(600);
            if (stillHas(sentinelId)) return { results, ok: true };      // 連兩次都在＝真穩
            results = fillFn();                                          // 較晚被洗→重填
        }
        return { results, ok: false };
    }

    // 輪詢等某 id 元素出現（局部更新後表單/欄位是 async 塞進 DOM）
    function waitForEl(id, timeout = 6000) {
        return new Promise((resolve) => {
            const t0 = nowMs();
            const tick = () => {
                const el = document.getElementById(id);
                if (el) return resolve(el);
                if (nowMs() - t0 > timeout) return resolve(null);
                setTimeout(tick, 150);
            };
            tick();
        });
    }

    // 確認 Progress 的 PAP 已「展開且可見」再填。
    // 注意：ucPAP_example 是隱藏的 PAP 模板（display:none），Problem1 恆存在但隱藏——
    // 只看「存在」會誤判已就緒，收合狀態下 fill 的值不會被存進去。故改看「可見(offsetParent)」，
    // 不可見就點「新增PAP」(Button1 / InsertPAPTab)展開，等它變可見再填。
    async function ensureProgressPAP() {
        const id = 'NTUHWeb1_ProgressNoteMainTab_ucPAP_txbProblem1';
        const visible = () => { const el = document.getElementById(id); return !!(el && el.offsetParent !== null); };
        if (visible()) return true;
        document.getElementById('Button1')?.click(); // InsertPAPTab('progress') → 展開成可見的真 PAP
        for (let i = 0; i < 40 && !visible(); i++) await sleep(150); // 等變可見（最多 ~6s）
        return visible();
    }

    // Weekly 版：同樣看 PAP 1 是否「可見」，不可見就按 btnWeeklyInsertNewPAP 展開
    async function ensureWeeklyPAP() {
        const id = 'NTUHWeb1_WeeklySummaryMainTab_ucPAP_txbAssessment1';
        const visible = () => { const el = document.getElementById(id); return !!(el && el.offsetParent !== null); };
        if (visible()) return true;
        document.getElementById('btnWeeklyInsertNewPAP')?.click();
        for (let i = 0; i < 40 && !visible(); i++) await sleep(150); // 等變可見（最多 ~6s）
        return visible();
    }

    // ─────────────────────────────────────────────
    // PAP 展開／定位（ditto 專用）：PAP 可能被插成第 N 列，也可能自動點不動
    // （要使用者手動按「新增PAP」）→ 兩條路都要走得通
    // ─────────────────────────────────────────────
    function isElementVisible(el) {
        if (!el) return false;
        if (el.offsetParent !== null) return true;
        try {
            if (el.getClientRects && el.getClientRects().length > 0) return true;
            const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
            return !!(style && style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetWidth || el.offsetHeight));
        } catch (e) { return false; }
    }

    function papRowCandidates() {
        let list = [];
        try { list = Array.prototype.slice.call(document.querySelectorAll('[id*="ucPAP_txbProblem"]')); } catch (e) { return []; }
        return list.filter((el) => el && /ucPAP_txbProblem\d+$/.test(String(el.id || '')));
    }

    // 由 PAP 欄位 id 推出同一列的 Problem/Assessment/Plan id（不寫死第 1 列）
    function papIdsFromId(id) {
        const src = String(id || '');
        const cut = src.lastIndexOf('txbProblem');
        const hit = /(\d+)$/.exec(src);
        if (cut < 0 || !hit) return null;
        const prefix = src.slice(0, cut);
        const index = hit[1];
        return {
            index: index,
            problem: prefix + 'txbProblem' + index,
            assessment: prefix + 'txbAssessment' + index,
            plan: prefix + 'txbPlan' + index
        };
    }

    // 不寫死 txbProblem1：取「第一個可見的 PAP 列」，回傳該列的 3 個欄位 id
    function resolvePapRow() {
        let visible = papRowCandidates().filter(isElementVisible);
        // 同頁還有 Weekly/OnService 的 PAP：優先只認 Progress 那一組，避免填錯 tab
        const progressOnly = visible.filter((el) => String(el.id).indexOf('ProgressNoteMainTab') >= 0);
        if (progressOnly.length) visible = progressOnly;
        if (!visible.length) return null;
        return papIdsFromId(visible[0].id);
    }

    function describePapState(state) {
        const progress = papRowCandidates().filter((el) => String(el.id).indexOf('ProgressNoteMainTab') >= 0);
        const visible = progress.filter(isElementVisible).length;
        return '按鈕=' + (findInsertPapButton() ? '有' : '無')
            + '；Progress PAP=' + progress.length + ' 欄位'
            + (visible ? '（' + visible + ' 可見）' : '（全隱藏）')
            + (state ? '；postback=' + (state.postback ? '有' : '無')
                + (state.button ? '／onclick=' + state.button.slice(0, 70) : '') : '');
    }

    function allPageButtons() {
        try { return Array.prototype.slice.call(document.querySelectorAll('input[type="button"], input[type="submit"], button')); }
        catch (e) { return []; }
    }

    function onclickOf(el) {
        try { return String((el && el.getAttribute && el.getAttribute('onclick')) || ''); }
        catch (e) { return ''; }
    }

    // 這一頁把「每個 tab 的表單」都畫進 DOM（Progress / OnService / OffService / Weekly
    // 各有 10 個 PAP 欄位，全部 hidden），所以 #Button1 不保證是 Progress 那顆；
    // 一定要認 onclick 裡的 tab 名稱。
    function findInsertPapButton() {
        const buttons = allPageButtons();
        const forProgress = buttons.filter((el) => /InsertPAPTab\s*\(\s*['"]progress['"]\s*\)/i.test(onclickOf(el)));
        if (forProgress.length) {
            const inside = forProgress.filter((el) => {
                try { return !!(el.closest && el.closest('[id*="ProgressNoteMainTab"]')); } catch (e) { return false; }
            });
            return inside[0] || forProgress[0];
        }
        const legacy = document.getElementById('Button1');
        if (legacy && /InsertPAPTab/i.test(onclickOf(legacy))) return legacy;
        const byLabel = buttons.filter((el) => String(el.value || el.textContent || '').indexOf('新增PAP') >= 0);
        return byLabel[0] || null;
    }

    // 有沒有看到 UpdatePanel 非同步 postback（判斷點擊是否真的生效）
    function postbackWatcher() {
        const prm = window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager
            && window.Sys.WebForms.PageRequestManager.getInstance();
        let seen = false;
        const bump = () => { seen = true; };
        if (prm) { try { prm.add_beginRequest(bump); } catch (e) { /* noop */ } }
        return {
            saw: () => seen,
            stop: () => { if (prm) { try { prm.remove_beginRequest(bump); } catch (e) { /* noop */ } } }
        };
    }

    // 先自動點「新增PAP」（最多 2 次；已插入就不再點，避免多出空白 PAP），
    // 仍不成才請使用者手動按，並等 20 秒自動接續
    async function ensurePapRow(onWait) {
        let row = resolvePapRow();
        const state = { postback: false, button: '', found: false };
        if (row) return { ok: true, row: row, manual: false, state: state };

        for (let round = 0; round < 2 && !row; round++) {
            const before = papRowCandidates().length;
            const btn = findInsertPapButton();
            if (!btn) break;
            state.found = true;
            state.button = onclickOf(btn) || String(btn.value || btn.textContent || '');
            const watch = postbackWatcher();
            try { btn.click(); } catch (e) { /* noop */ }
            const t0 = nowMs();
            let retried = false;
            while (nowMs() - t0 < 3500 && !row) {
                await sleep(150);
                row = resolvePapRow();
                if (watch.saw()) state.postback = true;
                // 1.2s 內完全沒有 postback → 這次 click 沒生效，改用真的 MouseEvent 再試一次
                if (!row && !retried && !watch.saw() && nowMs() - t0 >= 1200) {
                    retried = true;
                    try { btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); } catch (e) { /* noop */ }
                    const t1 = nowMs();
                    while (nowMs() - t1 < 2500 && !row) {
                        await sleep(150);
                        row = resolvePapRow();
                        if (watch.saw()) state.postback = true;
                    }
                }
            }
            if (watch.saw()) state.postback = true;
            watch.stop();
            // 欄位數變多＝已插進去但還不可見 → 只等，不再點（避免多出空白 PAP 列）
            if (!row && papRowCandidates().length > before) {
                const t2 = nowMs();
                while (nowMs() - t2 < 6000 && !row) {
                    await sleep(150);
                    row = resolvePapRow();
                }
            }
        }

        if (row) return { ok: true, row: row, manual: false, state: state };
        // 手動接手期間也監看 postback：有 postback 卻仍看不到欄位＝可見性判斷問題，不是點擊問題
        const watchManual = postbackWatcher();
        if (onWait) onWait();
        const t3 = nowMs();
        while (nowMs() - t3 < 20000 && !row) {
            await sleep(200);
            row = resolvePapRow();
            if (watchManual.saw()) state.postback = true;
        }
        if (watchManual.saw()) state.postback = true;
        watchManual.stop();
        return { ok: !!row, row: row, manual: true, state: state };
    }

    // 狀態一律顯示在上方的 primary note 狀態框（class 控制左邊框顏色）
    function setStatus(msg, type) {
        const el = document.getElementById('ntuh-filler-notestatus');
        if (!el) return;
        el.textContent = msg;
        el.className = type === 'ok' ? 'ok' : type === 'err' ? 'err' : type === 'warn' ? 'warn' : '';
    }

    function makeDraggable(panel, handle) {
        let startX, startY, startLeft, startTop;
        handle.onmousedown = (e) => {
            if (e.target.closest('button')) return;
            const rect = panel.getBoundingClientRect();
            startX = e.clientX; startY = e.clientY;
            startLeft = rect.left; startTop = rect.top;
            panel.style.right = 'auto'; panel.style.bottom = 'auto';
            panel.style.left = startLeft + 'px'; panel.style.top = startTop + 'px';
            document.onmousemove = (e) => {
                panel.style.left = (startLeft + e.clientX - startX) + 'px';
                panel.style.top  = (startTop  + e.clientY - startY) + 'px';
            };
            document.onmouseup = () => {
                document.onmousemove = null;
                document.onmouseup = null;
            };
        };
    }

    // ─────────────────────────────────────────────
    // 初始化
    // ─────────────────────────────────────────────
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(createUI, 1500));
    } else {
        setTimeout(createUI, 1500);
    }

})();
