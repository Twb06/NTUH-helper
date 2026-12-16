// ==UserScript==
// @name         NTUH 檢驗整理
// @namespace    https://github.com/Twb06/NTUH-helper
// @version      0.8.3
// @description  在檢驗報告頁 (MedicalReportContent.aspx) 自動讀取 DOM，整理成「趨勢」段落或「對齊表格」兩種呈現，可於結果框標題列切換並記住選擇（支援清單版與綠單趨勢版）。依檢體種類分流，血液/尿液/糞便/腹水/血氣各自成組，項目名一律用縮寫。表格呈現：Renal 與電解質合成 Renal & e-、不列 eGFR、AMY/Lip 歸 Pancreas、藥物濃度歸 Drug，培養與 PCR panel 改列在 [Pathogen]（<MM/DD> 名稱: 結果）
// @match        *://*.ntuh.gov.tw/WebApplication/ElectronicMedicalReportViewer/MedicalReportContent.aspx*
// @match        *://*.ntuh.gov.tw/WebApplication/ElectronicMedicalReportViewer/MobileReportPage.aspx*
// @updateURL    https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lab-summary.user.js
// @downloadURL  https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lab-summary.user.js
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // 新竹分院 LU 科室的項目名是中英混寫，且**空格有無不一致**：
    //   「BUN 血中尿素氮」「Creatinine肌酸酐」「Na 鈉」「MCV平均血球體積」
    // 中文若原樣流下去會把表格欄寬撐爆。用通則砍掉中文，而不是逐條列舉——
    // 分院會一直冒出新的混寫，列舉漏掉時是**靜默**的（沒有錯誤，只是排版壞掉）。
    const CJK_RE = /[\u2E80-\u2FDF\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;
    function stripCJK(s) {
        return String(s || '').replace(CJK_RE, ' ').replace(/\s+/g, ' ').trim();
    }

    // 查表鍵：去括號 → 去中文 → 去標點空白 → 小寫。
    // 讓「Aty. lymphocyte」對得到 NAME_MAP 裡的「Aty.Lymphocyte」這種
    // 只差空格/大小寫的寫法，不必為每個變體各列一條。
    function nameKey(s) {
        return stripCJK(String(s || '').replace(/\(.*?\)/g, ' '))
            .replace(/[\s.\-_]/g, '').toLowerCase();
    }

    // ====== 分類定義 ======

    // 呈現方式：table＝日期為列的對齊表格，trend＝單行段落（值以 → 串接）。
    // 存 localStorage 讓下次開啟沿用；背景 worker 也讀同一把 key，
    // 兩者都跑在 MedicalReportContent.aspx 同源，不需另外傳遞。
    const VIEW_KEY = 'ntuh_lab_view_mode';
    const VIEW_TABLE = 'table';
    const VIEW_TREND = 'trend';
    const VIEW_INTERPRET = 'interpret';   // 判讀：最近兩次採檢的臨床解讀
    const OUTPUT_KEY = 'ntuh_lab_output_spacing';
    const OUTPUT_COMPACT = 'compact';
    const OUTPUT_SPACIOUS = 'spacious';

    function getViewPref() {
        try {
            const v = localStorage.getItem(VIEW_KEY);
            return (v === VIEW_TREND || v === VIEW_INTERPRET) ? v : VIEW_TABLE;
        } catch (e) {
            return VIEW_TABLE;
        }
    }
    function setViewPref(v) {
        try { localStorage.setItem(VIEW_KEY, v); } catch (e) { /* noop */ }
    }
    // 背景 worker 要一次算出四種組合（趨勢/表格 × 緊湊/寬鬆）給 progress-note-filler
    // 即時切換用。疏密是在各 format 函式內部讀 getOutputPref()，所以用一個暫時覆寫值
    // 包起來，而不是把 spacing 一路傳參數穿過整條格式化鏈。
    let outputOverride = null;
    function withOutputPref(v, fn) {
        const prev = outputOverride;
        outputOverride = v;
        try { return fn(); } finally { outputOverride = prev; }
    }

    function getOutputPref() {
        if (outputOverride) return outputOverride;
        try {
            return localStorage.getItem(OUTPUT_KEY) === OUTPUT_COMPACT ? OUTPUT_COMPACT : OUTPUT_SPACIOUS;
        } catch (e) {
            return OUTPUT_SPACIOUS;
        }
    }
    function setOutputPref(v) {
        try { localStorage.setItem(OUTPUT_KEY, v); } catch (e) { /* noop */ }
    }

    // 只在血液檢體套用（尿液 / 體液的同名項目走各自的對應表）
    const IGNORE = ['HCT', 'Hct', 'MCH', 'MCHC', 'RDW-CV', 'PS', 'RBC', 'Sugar',
        'Auer body', 'Others', 'Reference Comment'];

    const RARE_DIFF = ['Blast', 'Promyl.', 'Myelo.', 'Meta', 'Aty.Lym.', 'PlasmaCell', 'Normobl.'];

    // Hemogram 與感染指標一起看：WBC(Seg) Hb(MCV) Plt CRP PCT
    const HEMOGRAM_MAIN = ['WBC', 'Hb', 'Plt', 'CRP', 'PCT'];
    // 差別計數（Seg 已附在 WBC 後面，這裡放其餘的）獨立成一段
    const HEMOGRAM_EXT = ['Band', 'Eos.', 'Baso.', 'Lym.', 'Mono.'];
    const LIVER = ['AST', 'ALT', 'ALP', 'GGT', 'T-Bil', 'D-Bil', 'Alb', 'TP', 'NH3'];
    const RENAL = ['BUN', 'CRE', 'eGFR', 'UA'];
    const ELECTROLYTES = ['Na', 'K', 'Cl', 'Ca', 'P', 'Mg'];
    const CARDIAC = ['CK', 'CK-MB', 'TnT', 'NT-proBNP', 'BNP'];
    const LIPID = ['T-CHO', 'TG', 'LDL-C', 'HDL-C'];
    const TUMOR_MARKER = ['CgA', 'CEA', 'CA19-9', 'AFP', 'PSA', 'CA-125', 'CA15-3', 'SCC', 'NSE'];
    const SEROLOGY = ['HBsAg', 'Anti-HBs', 'Anti-HBc', 'Anti-HCV', 'HIV', 'VDRL'];
    const THYROID = ['TSH', 'Free T4', 'T4', 'T3'];
    const ADRENAL = ['Cortisol', 'ACTH']; // 使用者 2026-12-16
    const OTHERS = ['Glucose', 'HbA1c', 'LDH', 'AMY', 'Lip', 'VIT. B12', 'Folic Acid', 'LA'];
    // VBG 的 PO2 沒有臨床意義，只有 ABG 才看；LA 併進氣體分析一起呈現
    const VGAS_ORDER = ['pH', 'PCO2', 'HCO3', 'BE', 'LA'];
    const AGAS_ORDER = ['pH', 'PCO2', 'PO2', 'HCO3', 'BE', 'LA', 'SO2', 'FiO2']; // LA 接在 BE 下：使用者 2026-12-16
    const COAG = ['PT', 'INR', 'aPTT', 'PTT', 'D-dimer', 'FDP', 'Fibrinogen']; // FDP：使用者 2026-12-16
    const STOOL_ORDER = ['WBC', 'RBC', 'OB'];

    // 只會出現在血氣報告的項目名（血液生化單不會有這些）
    const GAS_ITEM_NAMES = ['PH', 'pH', 'PCO2', 'pCO2', 'PO2', 'pO2',
        'HCO3', 'HCO3-', 'BaseExcess', 'Base Excess', 'BE'];

    // 血氧分析：動脈（機器直讀）與靜脈（生化機）項目名寫法不同
    const GAS_NAME_MAP = {
        'PH': 'pH', 'pH': 'pH', 'pCO2': 'PCO2', 'PCO2': 'PCO2',
        'pO2': 'PO2', 'PO2': 'PO2', 'HCO3-': 'HCO3', 'HCO3': 'HCO3',
        'Base Excess': 'BE', 'BaseExcess': 'BE', 'BE': 'BE',
        'LacticAcid': 'LA', 'Lactate': 'LA',
        'Cl-': 'Cl', 'K+': 'K', 'Na+': 'Na', 'Free Ca2+': 'iCa',
        'Hb': 'Hb', 'FiO2': 'FiO2', 'SO2': 'SO2', 'Glucose': 'Glucose',
    };
    const FLUID_ORDER = ['TNC', 'RBC', 'Neu%', 'Lym%', 'Meso%', 'Eos%', 'Alb', 'TP', 'Glucose', 'LDH', 'AMY', 'Adequacy', 'Cytology'];

    const CULTURE_KEYS = ["Gram's", 'ID+DS', 'Anaerobic', 'ID C.', 'ID Campy.',
        'Blood Culture',
        'VRE screening', 'CRE screening', 'MRSA screening', 'CRAB screening',
        'CMV viral load', 'Aspergillus Ag', 'EBV viral load',
        'Fungus', 'AFS+Culture', 'AFS +Culture',
        'SARS-CoV-2 Antigen', 'Influenza A+B'];

    const SPECIAL_CULTURE_MAP = {
        'CMV': 'CMV', 'EBV': 'EBV', 'Aspergillus': 'Aspergillus Ag',
        'AFS': 'AFS', 'Fungus': 'Fungus',
        'SARS-CoV-2 Antigen': 'SARS-CoV-2', 'Influenza A+B': 'Influenza A+B',
    };

    const PCR_MAP = {
        'SARS-CoV-2 RNA PCR': 'COVID PCR',
        'Influenza A RT-PCR Detection': 'Influenza A PCR',
        'Influenza B RT-PCR Detection': 'Influenza B PCR',
        'RSV RT-PCR Detection': 'RSV PCR',
    };

    // 血液分組的唯一來源：formatTrend 依這張表產生段落，
    // 「有沒有被任何一組收走」也依這張表判斷，兩邊不會再各寫一份而走鐘。
    const BLOOD_GROUPS = [
        ['Hemogram', HEMOGRAM_MAIN, []],
        ['DC', HEMOGRAM_EXT, RARE_DIFF],
        ['Liver', LIVER, []],
        ['Renal', RENAL, []],
        ['Electrolytes', ELECTROLYTES, []],
        ['Cardiac', CARDIAC, []],
        ['Coagulation', COAG, []],
        ['Lipid', LIPID, []],
        ['Tumor marker', TUMOR_MARKER, []],
        ['Thyroid', THYROID, []],
        ['Adrenal', ADRENAL, []],
        ['Serology', SEROLOGY, []],
    ];

    // ---- 表格呈現專用的分組（趨勢與判讀不受影響） ----
    // Renal 與 Electrolytes 合成一張「Renal & e-」；eGFR 不列（看 CRE 就好）；
    // AMY／Lip 自成 Pancreas；藥物濃度自成 Drug，排在 Others 前面。
    const TABLE_BLOOD_GROUPS = BLOOD_GROUPS.flatMap(([title, keys, ext]) => {
        if (title === 'Renal') return [['Renal & e-', [...RENAL, ...ELECTROLYTES], ext]];
        if (title === 'Electrolytes') return [];
        return [[title, keys, ext]];
    });
    const TABLE_DROP = new Set(['eGFR']);
    const PANCREAS = ['AMY', 'Lip'];
    const DRUG_RE = /tacrolimus|FK-?506|sirolimus|rapamycin|everolimus|certican|cyclosporin|ciclosporin|vancomycin|digoxin|amikacin|gentamicin|teicoplanin|voriconazole|phenytoin|valpro|carbamazepine|phenobarb|theophylline|lithium|methotrexate/i;
    // 檢驗報告把 Multiplex PCR panel 的各個目標、抹片染色排成一般項目；表格呈現把它們移出 Lab 表格，
    // 每個採檢日整理成病原那段的一行（有驗出的列出來，全陰性寫 -）
    const PANEL_COL_RE = /^(?:Staphylococcus aureus|Streptococcus (?:pneumoniae|pyogenes|agalactiae)|Haemophilus influenzae|Moraxella catarrhalis|Klebsiella (?:pneumoniae(?: group)?|aerogenes|oxytoca)|Pseudomonas aeruginosa|Serratia marcescens|E\. ?coli|Escherichia coli|Acinetobacter calcoaceticus-baumannii complex|Entero?bacter cloacae complex|Proteus spp\.?|Mycoplasma pneumoniae|Legionella pne\w+|Chlamydia pneumoniae|Bordetella \w+|Influenzae? [AB]\b.*|Coronavirus.*|Respiratory Syncytial virus|Parainfluenzae? Virus.*|Adenovirus|Human Rhinovirus\/Enterovirus|Human Metapneumovirus|MERS.*)$/i;
    const PANEL_BACT_RE = /Staphylococcus|Streptococcus|Haemophilus|Moraxella|Klebsiella|Pseudomonas|Serratia|coli|Acinetobacter|bacter cloacae|Proteus|Legionella/i;
    const STAIN_COL_RE = /^(?:AF Stain|Acid fast stain|Gram'?s? stain|KOH|India ink)/i;
    // HIS 也會寫成 calcoacceticus（多一個 c）；連字號／空白、單號後面的 #1 都不影響
    const isPanelCol = (c) => PANEL_COL_RE.test(String(c).trim())
        || /^Acinetobacter(?:\s+(?:(?:calcoaceticus|calcoacceticus)[-–\s]+)?baumannii)?(?:\s+complex)?(?:\s*#\d+)?$/i.test(String(c).trim());
    const isStainCol = (c) => STAIN_COL_RE.test(String(c).trim());
    const PANEL_NEG_RE = /^(?:neg|negative|not detected|undetected|-)$/i;

    const ATTACH = { WBC: 'Seg', Hb: 'MCV', CRE: 'eGFR' };
    const ATTACHED = new Set(['Seg', 'MCV', 'eGFR']);

    const HEMO_EXT_RANGE = {
        'Eos.': [0, 8], 'Baso.': [0, 2], 'Band': [0, 5],
        'Lym.': [20, 45], 'Mono.': [2, 10],
    };

    const URINE_ALWAYS_SHOW = ['RBC', 'WBC', 'Bac', 'U-Cre', 'U-UN', 'U-Na'];

    // CSF：顯示順序（未列到的項目接在後面）
    const CSF_ORDER = ['WBC', 'L/N', 'RBC', 'TP', 'Glucose', 'Lactate', 'LDH', 'ADA'];
    const CSF_NAME_MAP = {
        'WBC': 'WBC', 'RBC': 'RBC', 'L/N': 'L/N',
        'TP(CSF)': 'TP', 'Glucose(CSF)': 'Glucose',
        'Lactate(CSF)': 'Lactate', 'LDH(CSF)': 'LDH', 'ADA(CSF)': 'ADA',
    };

    // 同一個檢驗在不同科室（HE / LH / WB / RL…）名稱不同，一律正規化成同一個顯示名，
    // 名稱直接用縮寫，表格才不會被撐寬。
    const NAME_MAP = {
        // CBC：HE 科室的短名 + LH 科室的中英混寫
        'HB': 'Hb', 'Hb': 'Hb', 'Hgb 血紅素': 'Hb',
        'PLT': 'Plt', 'Platelet 血小板': 'Plt',
        'WBC': 'WBC', 'W.B.C 白血球': 'WBC',
        'MCV': 'MCV', 'MCV平均血球體積': 'MCV',
        'R.B.C 紅血球': 'RBC', 'Hct 血球比容積': 'HCT',
        'MCH平均血球血紅素': 'MCH', 'MCHC平均血色素比容積': 'MCHC',
        // DC：HE 用縮寫、LH 用全名
        'Seg': 'Seg', 'Neutrophil': 'Seg',
        'Eos.': 'Eos.', 'Eosinophil': 'Eos.',
        'Baso.': 'Baso.', 'Basophil': 'Baso.',
        'Band': 'Band', 'Band neutrophil': 'Band',
        'Lym.': 'Lym.', 'Lymphocyte': 'Lym.',
        'Mono': 'Mono.', 'Mono.': 'Mono.', 'Monocyte': 'Mono.',
        'Promyl.': 'Promyl.', 'Promyelocyte': 'Promyl.',
        'Myelo.': 'Myelo.', 'Myelocyte': 'Myelo.',
        'Meta': 'Meta', 'Metamyelocyte': 'Meta',
        'Aty.Lym.': 'Aty.Lym.', 'Aty.Lymphocyte': 'Aty.Lym.',
        'PlasmaCell': 'PlasmaCell', 'Plasma Cell': 'PlasmaCell',
        'Normobl.': 'Normobl.', 'Normoblast': 'Normobl.',
        // 生化
        'Alb': 'Alb', 'ALB': 'Alb', 'Albumin': 'Alb',
        'T-BIL': 'T-Bil', 'D-BIL': 'D-Bil',
        'AST': 'AST', 'ALT': 'ALT', 'ALP': 'ALP',
        'UN': 'BUN', 'BUN': 'BUN', 'CRE': 'CRE', 'UA': 'UA',
        // LU 科室（新竹）用英文全名，非中文問題，需列舉
        'Creatinine': 'CRE', 'Uric Acid': 'UA', 'RDW-CV': 'RDW', 'RDW': 'RDW',
        'Na': 'Na', 'K': 'K', 'Mg': 'Mg', 'Ca': 'Ca', 'P': 'P', 'Cl': 'Cl',
        'CRP': 'CRP', 'hsCRP': 'CRP',
        'Procalcitonin': 'PCT',
        'LacticAcid': 'LA', 'Lactate': 'LA',
        'pH': 'pH', 'pCO2': 'PCO2', 'pO2': 'PO2',
        'HCO3-': 'HCO3', 'Base Excess': 'BE',
        'HbA1c': 'HbA1c', 'HbA1c糖化血色素': 'HbA1c',
        'GLU AC': 'Glucose', 'Glucose': 'Glucose', 'Sugar': 'Glucose',
        'NT-pro BNP': 'NT-proBNP', 'BNP': 'BNP',
        'PT': 'PT', 'PT INR': 'INR', 'PTT': 'PTT',
        'D-dimer': 'D-dimer', 'Fibrinogen': 'Fibrinogen',
        'FDP': 'FDP', 'F.D.P.': 'FDP', 'FDP(STAT)': 'FDP',
        // 腎上腺
        'Cortisol DL': 'Cortisol', 'Cortisol': 'Cortisol', 'ACTH': 'ACTH',
        'aPTT': 'aPTT',
        'Ammonia N': 'NH3', 'Ammonia': 'NH3',
        'CK': 'CK', 'CK-MB': 'CK-MB', 'Troponin-T': 'TnT', 'Troponin-I': 'TnI',
        'TP': 'TP', 'LDH': 'LDH', 'AMY': 'AMY', 'Amylase': 'AMY',
        'Lipase': 'Lip', 'GGT': 'GGT',
        'T-CHO': 'T-CHO', 'TG': 'TG', 'LDL-C': 'LDL-C', 'HDL-C': 'HDL-C',
        // 腫瘤標記
        'Chromogranin A': 'CgA', 'CEA': 'CEA', 'AFP': 'AFP', 'PSA': 'PSA',
        'CA19-9': 'CA19-9', 'CA-125': 'CA-125', 'CA15-3': 'CA15-3',
        // 甲狀腺
        'hsTSH': 'TSH', 'TSH': 'TSH', 'Free T4': 'Free T4', 'T4': 'T4', 'T3': 'T3',
        // 血清學（B/C 肝、HIV、梅毒）
        'HBsAg': 'HBsAg', 'Anti-HBs': 'Anti-HBs', 'Anti-HBc': 'Anti-HBc', 'Anti-HCV Ab': 'Anti-HCV',
        'Anti-HCV': 'Anti-HCV',
        'HIV Ag/Ab Combo -for screening test': 'HIV', 'HIV Ag/Ab Combo': 'HIV',
        'S.T.S.': 'VDRL',
    };

    const URINE_NAME_MAP = {
        'Protein(Dipstick)': 'Protein', 'Protein(C)': 'Protein',
        'Glu.(Dipstick)': 'Glucose', 'Glu.(C)': 'Glucose',
        'Ketone(Dipstick)': 'Ketone', 'Ketones(C)': 'Ketone',
        'O.B.(Dipstick)': 'OB', 'O.B.(C)': 'OB',
        'Urobil.(Dipstick)': 'Urobilinogen', 'Urobil.(C)': 'Urobilinogen',
        'Bil.(Dipstick)': 'Bil', 'Bil.(C)': 'Bil',   // 與 URINE_PLAIN_MAP 的 'Bilirubin':'Bil' 統一，
        // 否則同一個項目在總院顯示 Bilirubin、新竹顯示 Bil，兩院資料並存時會變成兩列
        'Nitrite(Dipstick)': 'Nitrite', 'Nitrite(C)': 'Nitrite',
        'WBC esterase (Dipstick)': 'Esterase', 'Leukocyte esterase': 'Esterase',
        'RBC (Sediment)': 'RBC', 'RBC(S)': 'RBC',
        'WBC (Sediment)': 'WBC', 'WBC(S)': 'WBC',
        'Epith. (Sediment)': 'Epi', 'EpithCell(S)': 'Epi',
        'Cast (Sediment)': 'Cast', 'Cast(S)': 'Cast',
        'Crystal (Sediment)': 'Crystal', 'Crystal(S)': 'Crystal',
        'Bacteria (Sediment)': 'Bac', 'Others (Sediment)': 'Others', 'Others(S)': 'Others',
        'Sp. Gr.(Dipstick)': 'Sp.Gr.', 'Sp. Gr.(C)': 'Sp.Gr.',
        'pH(Dipstick)': 'pH', 'pH(C)': 'pH',
        'Alb.(Dipstick)': 'Albumin', 'Albumin(Dipstick)': 'Albumin',
        'Creatinine(Dipstick)': 'Creatinine',
        'Alb./Cre.(Dipstick)': 'ACR', 'Albumin/Creatinine(Dipstick)': 'ACR',
        // LO 科室（新竹）用英文全名，非中文問題，需列舉
        'Epithelial cell': 'Epi', 'Albumin/CREA Ratio(Dipstick)': 'ACR',
    };

    // 註：尿液 dipstick 的白蛋白/肌酸酐/ACR 原本整組濾掉，2026-09-10 起保留——
    // 蛋白尿定量在腎功能追蹤是實用資訊。（新竹本來就因為名稱不同而濾不到，
    // 與其讓兩院輸出不一致，不如兩邊都顯示。）故此處不再有排除清單。

    // 舊式尿液鏡檢（M6 科室）：項目名沒有 (Dipstick)/(Sediment) 後綴，
    // 且 Protein / Glucose / Blood / Bacteria 這些名字和血液項目撞名，
    // 所以只在「檢體是尿液」時才套用這張表。
    const URINE_PLAIN_MAP = {
        'WBC/HPF': 'WBC', 'RBC/HPF': 'RBC', 'Epi Cell/HPF': 'Epi',
        'Bacteria': 'Bac', 'RBC(morphology)': 'RBC morph',
        'Urobilinogen': 'Urobilinogen', 'PH': 'pH', 'pH': 'pH',
        'Ketone': 'Ketone', 'Others': 'Others', 'Blood': 'OB',
        'Bilirubin': 'Bil', 'Crystals': 'Crystal', 'Crystal': 'Crystal',
        'Protein': 'Protein', 'Glucose': 'Glucose', 'Cast': 'Cast',
        'Nitrite': 'Nitrite', 'Sp. Gr.': 'Sp.Gr.',
    };

    // 尿液項目名同樣有分院的中英混寫（「Protein 蛋白質(Dipstick)」「R.B.C 紅血球」
    // 「Creatinine肌酸酐(Dipstick)」）。尿液走的是自己的對照表、不經過 normalizeName，
    // 所以這裡要各自建一份正規化索引，否則中文會原樣進表頭把欄寬撐爆。
    // 查表順序沿用原本的 URINE_NAME_MAP → CHEM → PLAIN。
    function buildKeyIndex(...maps) {
        const idx = {};
        for (const m of maps) {
            for (const [k, v] of Object.entries(m)) {
                const kk = nameKey(k);
                if (kk && !(kk in idx)) idx[kk] = v;
            }
        }
        return idx;
    }

    // 尿液生化（算 FeNa / FeUrea 用），跟血中同名，一樣只在尿液檢體套用
    const URINE_CHEM_MAP = {
        'CRE(U)': 'U-Cre', 'UN(U)': 'U-UN', 'Na(U)': 'U-Na',
        'K(U)': 'U-K', 'Cl(U)': 'U-Cl', 'Osm(U)': 'U-Osm',
        'TP(U)': 'U-TP', 'Alb(U)': 'U-Alb',
    };

    function normalizeUrineName(rawName, cleanName) {
        return URINE_NAME_MAP[rawName] || URINE_CHEM_MAP[rawName]
            || URINE_PLAIN_MAP[rawName] || URINE_PLAIN_MAP[cleanName]
            || URINE_MAP_BY_KEY[nameKey(rawName)]
            // 沒登錄過的項目就用原名，不要丟掉（不然會不知道漏了什麼），但中文要先砍掉
            || stripCJK(cleanName) || cleanName;
    }

    const STOOL_NAME_MAP = {
        'Stool WBC': 'WBC', 'Stool RBC': 'RBC', 'Occult Blood': 'OB',
        'Occult blood': 'OB',
    };

    // 腹水 / 胸水 / 其他體液
    const FLUID_NAME_MAP = {
        'Total nucleated cells': 'TNC', 'RBC count': 'RBC',
        'Sediment-Neu': 'Neu%', 'Sediment-Lym': 'Lym%',
        'Sediment-Mesothelial cell & Histiocyte': 'Meso%',
        'Sediment-Eosin': 'Eos%', 'Sediment-Note': '__SKIP__',
        'ALB': 'Alb', 'Alb': 'Alb', 'TP': 'TP', 'Glucose': 'Glucose',
        'LDH': 'LDH', 'AMY': 'AMY', 'Amylase': 'AMY',
        'Specimen Adequacy': 'Adequacy',
    };

    // ── 名稱正規化索引：所有對照表集中在這裡建，確保在任何 map 定義之後 ──
    // 每一種檢體都有自己的對照表，但**中英混寫是全院區共通的問題**，
    // 所以每張表都要有正規化索引 + 去中文 fallback，不能只修其中一條路徑。
    const NAME_MAP_BY_KEY  = buildKeyIndex(NAME_MAP);
    const URINE_MAP_BY_KEY = buildKeyIndex(URINE_NAME_MAP, URINE_CHEM_MAP, URINE_PLAIN_MAP);
    const GAS_MAP_BY_KEY   = buildKeyIndex(GAS_NAME_MAP);
    const CSF_MAP_BY_KEY   = buildKeyIndex(CSF_NAME_MAP);
    const STOOL_MAP_BY_KEY = buildKeyIndex(STOOL_NAME_MAP);
    const FLUID_MAP_BY_KEY = buildKeyIndex(FLUID_NAME_MAP);

    // 通用解析：直接比對 → 去括號比對 → 正規化鍵 → 去中文的原名（保底，不丟資料）
    function lookupName(rawName, cleanName, direct, byKey) {
        return direct[rawName] || direct[cleanName]
            || byKey[nameKey(rawName)]
            || stripCJK(cleanName) || cleanName;
    }

    // 文字結果的縮寫（不只項目名，值也要縮）
    const VALUE_ABBR = [
        [/^Negative$/i, 'Neg'],
        [/^Positive$/i, 'Pos'],
        [/^Non-Reactive$/i, 'NR'],
        [/^Reactive$/i, 'R'],
        [/^Not Detected$/i, 'Neg'],
        [/^Not found$/i, 'Neg'],
        [/^Satisfactory for evaluation$/i, 'Satisfactory'],
        [/^Negative for malignant cells$/i, 'Neg for malignancy'],
        [/^Suspicious for malignant cells$/i, 'Suspicious'],
        [/^Positive for malignant cells$/i, 'Malignant cells (+)'],
        [/^Normal$/i, 'Nl'],
        [/Yeast-like organism/i, 'Yeast'],
        [/Gram pos\. coccus/i, 'GPC'],
        [/Gram neg\. bacill(i|us)/i, 'GNB'],
        [/Gram pos\. bacill(i|us)/i, 'GPB'],
        [/Gram neg\. coccus/i, 'GNC'],
        [/Renal tubular epithelium/i, 'RTE'],
        [/Squamous epithelial cells?/i, 'Squam. epi'],
    ];

    function abbrValue(val) {
        if (!val) return val;
        let v = val;
        for (const [re, short] of VALUE_ABBR) {
            if (re.test(v)) v = v.replace(re, short);
        }
        return v;
    }

    // 檢體種類：決定這張表的每一列要走哪一組規則。
    // 舊版只看項目名，所以尿液的 PH 會被當成血氧分析的 pH、尿液 CRE(U) 會蓋掉血中 CRE。
    function specimenClass(headerText) {
        // 表頭的分隔可能是 &nbsp; 或連續空白，先壓成單一空格再比對，
        // 不然 /Venous Blood/ 這種字面空格會比不到
        const h = (headerText || '').replace(/\s+/g, ' ');
        if (/Arterial\s+Blood/i.test(h)) return 'agas';
        if (/Venous\s+Blood|Capillary\s+Blood/i.test(h)) return 'vgas';
        if (/C\.\s*S\.\s*F\.|\bCSF\b/i.test(h)) return 'csf';
        if (/URINE/i.test(h)) return 'urine';
        if (/STOOL|FECES/i.test(h)) return 'stool';
        if (/ASCITES|PLEURAL|PERICARDIAL|PERITONEAL|SYNOVIAL|EFFUSION|BILE|PUS|DRAINAGE/i.test(h)) return 'fluid';
        return 'blood';
    }

    // 體液的分組標題直接用檢體名（ASCITES → Ascites）
    function fluidGroupName(headerText) {
        const m = (headerText || '').replace(/\s+/g, ' ')
            .match(/(ASCITES|PLEURAL EFFUSION|PLEURAL|PERICARDIAL|PERITONEAL|SYNOVIAL|BILE|PUS|DRAINAGE)/i);
        if (!m) return 'Body fluid';
        const raw = m[1].toLowerCase();
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    }

    const SKIP_KEYWORDS = [
        '檢驗項目', '計算', '採檢', '登入', '最後', '本尿',
        'High >', 'Low <', 'Average', '七日',
        'BLOOD', 'Peripheral', 'URINE', 'OTHER',
        'Venous', 'Catheter', 'Random', 'RANDOM',
        'Special Instructions',
        'RH', 'ABO Typing', 'antibody screen',
        'Reference Comment',
    ];

    // 「整列名稱剛好等於」才濾掉的項目。SKIP_KEYWORDS 是子字串比對，
    // 像 'Others' 這種通用字放進去會誤殺任何含該字的項目名，故獨立一組精確比對。
    //   Others / Auto DC：新竹 LU 科室 CBC 的末列，只是註記「這份 DC 由儀器自動判讀」，
    //   不是檢驗值，會多佔一個欄位。
    const SKIP_EXACT = new Set(['Others']);

    function shouldSkipRow(rawName) {
        const n = String(rawName || '').trim();
        if (!n) return true;
        if (SKIP_EXACT.has(n)) return true;
        return SKIP_KEYWORDS.some((kw) => n.indexOf(kw) > -1);
    }

    const GENUS_ABBR = [
        'Enterococcus', 'Staphylococcus', 'Streptococcus', 'Klebsiella',
        'Pseudomonas', 'Escherichia', 'Acinetobacter', 'Stenotrophomonas',
        'Bacteroides', 'Eggerthella', 'Eubacterium', 'Clostridioides',
        'Candida', 'Serratia', 'Proteus', 'Citrobacter', 'Morganella',
    ];

    const COMPLEX_ABBR = { 'Enterobacter cloacae complex': 'ECC' };

    function abbrGenus(text) {
        for (const [full, abbr] of Object.entries(COMPLEX_ABBR)) {
            if (text.indexOf(full) > -1) text = text.split(full).join(abbr);
        }
        for (const g of GENUS_ABBR) {
            if (text.indexOf(g) > -1) text = text.split(g).join(g.charAt(0) + '.');
        }
        return text;
    }

    // ====== 工具函式 ======

    function normalizeName(raw) {
        // WB 科室寫成 eGFR(MDRD)（沒空格），舊版只比對有空格的字串，
        // 結果 MDRD 值先卡位、CKD-EPI 就被丟掉了
        if (/eGFR\s*\(MDRD\)/i.test(raw)) return '__SKIP__';
        if (/eGFR\s*\(CKD-EPI\)/i.test(raw)) return 'eGFR';
        const clean = raw.replace(/\(.*?\)/g, '').trim();
        if (NAME_MAP[raw]) return NAME_MAP[raw];
        if (NAME_MAP[clean]) return NAME_MAP[clean];
        const byKey = NAME_MAP_BY_KEY[nameKey(raw)];
        if (byKey) return byKey;
        // 表裡沒有對應時，至少要把中文拿掉再顯示，別讓中英混寫撐爆欄寬
        return stripCJK(clean) || clean;
    }

    function parseGreenItemName(raw) {
        return raw.replace(/\(.*?\)/g, '').trim();
    }

    function cleanGreenValue(val) {
        // 值裡面的換行/連續空白（例如 Ca 1.54 跟 (危) 分屬不同節點）壓成單一空格，
        // 不然整欄會被撐開
        return val.replace(/\(Manual\s*checked\)/i, '').replace(/\(Manual\)/i, '')
            .replace(/\s+/g, ' ').trim();
    }

    function isUrineAbnormal(val) {
        if (!val || val === '-') return false;
        if (val.startsWith('≦') || val.startsWith('≤')) return false;
        if (/^(normal|negative|neg|nil|none|0)$/i.test(val.trim())) return false;
        if (val.toLowerCase().startsWith('normal')) return false;
        if (/\([0-9]*\+*\)/.test(val.replace(/\s+/g, ''))) return true;   // (2+) / ( +++ )
        if (/^[0-9]*\+$/.test(val)) return true;
        if (/^\++$/.test(val.replace(/[\s()]/g, ''))) return true;
        if (val.startsWith('≧') || val.startsWith('>=')) return true;
        if (/numerous|many|packed|gross/i.test(val)) return true;
        // 「Gr(3-5)」「Yeast(2+)」「Renal tubular epithelium(+)」等文字描述
        if (/[A-Za-z]/.test(val) && !/^(neg|nl|nr)$/i.test(val)) return true;
        return false;
    }

    // ( +++ ) → 3+；Protein 100 (2+) → 2+
    function displayUrineVal(val) {
        const compact = val.replace(/\s+/g, '');
        const pm = compact.match(/\(([0-9]+\+)\)/);
        if (pm) return pm[1];
        const plus = compact.match(/^\(?(\++)\)?$/);
        if (plus) return plus[1].length + '+';
        const tail = compact.match(/^\((\++)\)-(.+)$/);   // ( + )-Granular / ( +++ )-300 mg/dl
        if (tail) {
            const grade = tail[1].length + '+';
            // 後面只是把 + 號換算成數值（300 mg/dl），沒有額外資訊就不留
            return /^[0-9.]+(mg\/d[lL]|mg\/L|\/HPF)?$/.test(tail[2]) ? grade : grade + ' ' + tail[2];
        }
        return val.replace(/\s+/g, ' ').trim();
    }

    // 每個值的單位與參考範圍。判讀模式要靠它算正常/偏高/偏低，但趨勢與表格
    // 兩種呈現完全用不到——所以**不改 store 的值形狀**（仍是字串），而是掛一份
    // 平行的 meta，既有格式化程式碼一行都不必動。
    // 結構：STORE_META.get(store)[name][idx] = { unit, ref }
    const STORE_META = new WeakMap();
    function setStoreMeta(store, name, idx, meta) {
        if (!meta || (!meta.unit && !meta.ref)) return;
        let m = STORE_META.get(store);
        if (!m) { m = {}; STORE_META.set(store, m); }
        if (!m[name]) m[name] = [];
        m[name][idx] = meta;
    }
    function getStoreMeta(store, name, idx) {
        return STORE_META.get(store)?.[name]?.[idx] || null;
    }

    // 從一列的 td 取單位（cells[2]）與參考值（cells[3]）
    function rowMeta(cells) {
        return {
            unit: cells[2] ? (cells[2].textContent || '').replace(/\s+/g, ' ').trim() : '',
            ref: cells[3] ? (cells[3].textContent || '').replace(/\s+/g, ' ').trim() : '',
        };
    }

    function pushToStore(store, name, idx, val, meta) {
        if (!store[name]) store[name] = [];
        while (store[name].length <= idx) store[name].push('');
        const isFirst = !store[name][idx];
        if (isFirst) store[name][idx] = val;
        // **meta 不綁「誰先寫到值」**。同一個項目在同一天可能出現在多張表，
        // 其中有些是精簡欄位（沒有單位/參考值欄）。若精簡的那張先寫到值，
        // 舊版會連帶跳過 meta，之後欄位完整的表因為值已存在而整筆不寫，
        // 參考值就永遠補不上——判讀整個失效的真正原因。
        // 改為：只要目前還沒有 meta，任何一次帶著 meta 的寫入都補上去。
        if (meta && (meta.unit || meta.ref)) {
            if (!getStoreMeta(store, name, idx)) setStoreMeta(store, name, idx, meta);
        }
    }

    function padData(dataMap, len) {
        for (const nm of Object.keys(dataMap)) {
            while (dataMap[nm].length < len) dataMap[nm].push('');
        }
    }

    // 列的鍵是「MM/DD HH:MM」：同一天抽兩次以上時才分得開，
    // 只有日期的舊格式（沒有時間）也吃得下
    function dayPart(key) {
        return String(key || '').split(' ')[0];
    }
    function timeValue(key) {
        const m = String(key || '').match(/(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
    }
    function dateKeyOrder(key) {
        const [mo, dd] = dayPart(key).split('/').map(Number);
        return [mo || 0, dd || 0, timeValue(key)];
    }

    function sortByDate(dArr, dataMap) {
        if (dArr.length <= 1) return;
        const order = dArr.map((d, i) => i);
        order.sort((a, b) => {
            const ka = dateKeyOrder(dArr[a]);
            const kb = dateKeyOrder(dArr[b]);
            for (let i = 0; i < ka.length; i++) {
                if (ka[i] !== kb[i]) return ka[i] - kb[i];
            }
            return 0;
        });
        const sortedDates = order.map(i => dArr[i]);
        for (let i = 0; i < sortedDates.length; i++) dArr[i] = sortedDates[i];
        // 參考值（STORE_META）是照欄位索引存的，要跟著值一起搬。
        // 沒搬的話，只有部分日期有抽的項目（ALP、GGT、ALT…）參考值會留在舊位置，
        // 高低判讀拿不到參考值、↑↓ 不標（2026-12-09 22-01 實測）
        const meta = STORE_META.get(dataMap);
        for (const nm of Object.keys(dataMap)) {
            const old = dataMap[nm].slice();
            for (let i = 0; i < order.length; i++) dataMap[nm][i] = old[order[i]] || '';
            if (meta && meta[nm]) {
                const oldM = meta[nm].slice();
                meta[nm] = order.map((o) => oldM[o]);
            }
        }
    }

    function specimenLabel(headerText) {
        if (/BLOOD/i.test(headerText)) {
            const srcM = headerText.match(/BLOOD\s+(\S+)\s+採檢/);
            return 'B/C (' + (srcM ? srcM[1].toLowerCase() : 'blood') + ')';
        }
        if (/URINE/i.test(headerText)) {
            const srcM = headerText.match(/URINE\s+(.*?)\s+採檢/);
            let src = 'urine';
            if (srcM) {
                const s = srcM[1].toLowerCase();
                if (s.indexOf('void') > -1) src = 'void';
                else if (s.indexOf('cath') > -1) src = 'cath';
                else src = s;
            }
            return 'U/C (' + src + ')';
        }
        if (/SPUTUM/i.test(headerText)) return 'Spu/C';
        const specM = headerText.match(/No:\S+\s+(.*?)\s*採檢/);
        let specDesc = '';
        if (specM) {
            const raw = specM[1].trim();
            if (/[一-鿿]/.test(raw)) {
                specDesc = raw.replace(/^[A-Z()\s\/]+/, '').trim() || raw;
            } else {
                const words = raw.split(/\s+/).filter(w => /^[A-Z]+$/.test(w));
                const last = words.length ? words[words.length - 1] : raw.split(/\s+/)[0];
                specDesc = last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
            }
        }
        return specDesc ? specDesc + '/C' : 'Other/C';
    }

    function cultureKeysMatch(rawName) {
        const lower = rawName.toLowerCase();
        return CULTURE_KEYS.some(ck => lower.indexOf(ck.toLowerCase()) > -1);
    }

    // ====== 清單版 DOM 讀取 ======

    function getReportDocument() {
        const frame = document.getElementById('Reportifrm');
        if (!frame) return document;

        try {
            const reportDoc = frame.contentDocument;
            if (!reportDoc || reportDoc.readyState !== 'complete' || reportDoc.URL === 'about:blank' || !reportDoc.body) {
                return null;
            }
            return reportDoc;
        } catch (e) {
            return null;
        }
    }

    function readListView(reportDoc, view) {
        const tables = reportDoc.querySelectorAll('table.DetailedSheet');
        if (!tables.length) return null;

        const dates = [];
        const trendData = {};
        const urineData = {};
        const urineDates = [];
        const aGasData = {};
        const aGasDates = [];
        const vGasData = {};
        const vGasDates = [];
        const csfData = {};
        const csfDates = [];
        const stoolData = {};
        const stoolDates = [];
        const fluidGroups = {};
        const cultureItems = [];
        const structuredCultures = [];
        let collectDate = '';   // MM/DD HH:MM，同日多次抽血要分得開
        let collectDay = '';    // MM/DD，培養報告用
        let headerText = '';

        const AGAS_SKIP = ['Hct'];

        tables.forEach(table => {
            let prev = table.previousElementSibling;
            while (prev && prev.tagName !== 'TABLE') {
                const txt = prev.textContent || '';
                const dm = txt.match(/採檢:(\d{4})\/(\d{2})\/(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
                if (dm) {
                    collectDay = dm[2] + '/' + dm[3];
                    collectDate = collectDay + (dm[4] ? ' ' + ('0' + dm[4]).slice(-2) + ':' + dm[5] : '');
                    headerText = txt;
                    break;
                }
                prev = prev.previousElementSibling;
            }

            const sClass = specimenClass(headerText);

            if (sClass === 'agas') {
                if (!aGasDates.includes(collectDate)) aGasDates.push(collectDate);
                const gDateIdx = aGasDates.indexOf(collectDate);

                const rows = table.querySelectorAll('tr');
                rows.forEach(row => {
                    const cells = row.querySelectorAll('td');
                    if (cells.length < 2) return;
                    const rawName = (cells[0].textContent || '').trim();
                    const rawVal = (cells[1].textContent || '').trim();
                    if (!rawName || !rawVal) return;
                    if (shouldSkipRow(rawName)) return;
                    const cleanName = parseGreenItemName(rawName);
                    if (AGAS_SKIP.includes(cleanName) || IGNORE.includes(cleanName)) return;
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    pushToStore(aGasData, gasName, gDateIdx, cleanGreenValue(rawVal), rowMeta(cells));
                });
                return;
            }

            if (collectDate && !dates.includes(collectDate)) dates.push(collectDate);
            const dateIdx = dates.indexOf(collectDate);

            const rows = table.querySelectorAll('tr');
            rows.forEach(row => {
                const cells = row.querySelectorAll('td');
                if (cells.length < 2) return;

                const rawName = (cells[0].textContent || '').trim();
                const rawVal = (cells[1].textContent || '').trim();

                if (!rawName || !rawVal) return;
                if (/^\d{2}:\d{2}/.test(rawName)) return;
                if (shouldSkipRow(rawName)) return;

                const cleanName = parseGreenItemName(rawName);

                // CSF 檢體：獨立分組，不套用 IGNORE / 血液項目對應
                if (sClass === 'csf' && !cultureKeysMatch(rawName)) {
                    const csfName = lookupName(rawName, cleanName, CSF_NAME_MAP, CSF_MAP_BY_KEY);
                    if (!csfName) return;
                    if (!csfDates.includes(collectDate)) csfDates.push(collectDate);
                    pushToStore(csfData, csfName, csfDates.indexOf(collectDate), cleanGreenValue(rawVal), rowMeta(cells));
                    return;
                }

                const val = cleanGreenValue(rawVal);

                if (cultureKeysMatch(rawName)) {
                    if (/Epithelial cell|PMN/i.test(val)) return;
                    if (/No bacteria visible/i.test(val)) return;
                    // 結果和參考值一樣（例：No Salmonella & Shigella）也算陰性
                    const refCell = cells[3] ? (cells[3].textContent || '').trim() : '';
                    const flat = (s) => s.replace(/\s+/g, '').toLowerCase();
                    const isNeg = /no growth|no aerobic\s+pathogen|no anaerobic\s+pathogen|^Undetectable$|^Negative$|^No Fungus$/i.test(val)
                        || /^No\s/i.test(val)
                        || (!!refCell && flat(val) === flat(refCell));
                    const remark = cells[4] ? (cells[4].textContent || '').trim() : '';
                    let cResult = isNeg ? '-' : abbrValue(val.replace(/Multiple colonial morphotypes present[;,]\s*/i, ''));
                    if (!isNeg && remark) {
                        const rMap = {
                            'Carbapenem-resistant': 'CR', 'ESBL': 'ESBL',
                            'MRSA': 'MRSA', 'VRE': 'VRE', 'MDR': 'MDR',
                        };
                        for (const [pattern, abbr] of Object.entries(rMap)) {
                            if (remark.indexOf(pattern) > -1) { cResult += ' (' + abbr + ')'; break; }
                        }
                    }
                    let specialMatched = false;
                    for (const [key, label] of Object.entries(SPECIAL_CULTURE_MAP)) {
                        if (rawName.toLowerCase().indexOf(key.toLowerCase()) > -1) {
                            structuredCultures.push({ date: collectDay, label: label, result: cResult });
                            specialMatched = true;
                            break;
                        }
                    }
                    if (specialMatched) {
                        // handled above
                    } else if (/screening/i.test(rawName)) {
                        const scrType = rawName.match(/^(\S+)\s+screening/i);
                        const scrName = scrType ? scrType[1].toUpperCase() : rawName;
                        const scrRef = cells[3] ? (cells[3].textContent || '').trim() : '';
                        const scrNeg = (scrRef && val.toLowerCase() === scrRef.toLowerCase()) || /^No\s/i.test(val);
                        const specM2 = headerText.match(/No:\S+\s+(.*?)\s*採檢/);
                        let scrLabel = 'Swab';
                        if (specM2) {
                            const raw2 = specM2[1].trim();
                            const words2 = raw2.split(/\s+/).filter(w => /^[A-Z]+$/.test(w));
                            if (words2.length) scrLabel = words2[words2.length - 1].charAt(0).toUpperCase() + words2[words2.length - 1].slice(1).toLowerCase();
                        }
                        structuredCultures.push({ date: collectDay, label: scrLabel, result: scrName + ' (' + (scrNeg ? '-' : '+') + ')' });
                    } else if (/ID\+DS|ID C\.|ID Campy\.|^Anaerobic|^Gram's|^Blood Culture/i.test(rawName)) {
                        structuredCultures.push({ date: collectDay, label: specimenLabel(headerText), result: cResult });
                    } else {
                        cultureItems.push((collectDay ? '[' + collectDay + '] ' : '') + rawName + ': ' + val);
                    }
                    return;
                }

                const pcrName = PCR_MAP[rawName];
                if (pcrName) {
                    const pcrResult = (val === 'Not Detected' || val === 'Negative') ? '-' : '+';
                    cultureItems.push((collectDay ? '[' + collectDay + '] ' : '') + pcrName + ' ' + pcrResult);
                    return;
                }

                // 以下依「檢體種類」分流。舊版只看項目名，所以尿液的 PH 會被當成
                // 靜脈血氣的 pH、CRE(U)/UN(U) 會蓋掉血中 CRE/BUN。
                if (sClass === 'vgas') {
                    if (AGAS_SKIP.includes(cleanName)) return;
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    if (!vGasDates.includes(collectDate)) vGasDates.push(collectDate);
                    pushToStore(vGasData, gasName, vGasDates.indexOf(collectDate), val, rowMeta(cells));
                    return;
                }

                if (sClass === 'urine') {
                    // 沒登錄過的項目就用原名，不要丟掉（不然會不知道漏了什麼）
                    const uName = normalizeUrineName(rawName, cleanName);
                    if (!uName) return;
                    if (!urineDates.includes(collectDate)) urineDates.push(collectDate);
                    pushToStore(urineData, uName, urineDates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                if (sClass === 'stool') {
                    const sName = lookupName(rawName, cleanName, STOOL_NAME_MAP, STOOL_MAP_BY_KEY);
                    if (!sName) return;
                    if (!stoolDates.includes(collectDate)) stoolDates.push(collectDate);
                    pushToStore(stoolData, sName, stoolDates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                if (sClass === 'fluid') {
                    const fName = FLUID_NAME_MAP[rawName] || FLUID_NAME_MAP[cleanName]
                        || FLUID_MAP_BY_KEY[nameKey(rawName)]
                        || (/Cytology/i.test(rawName) ? 'Cytology'
                            : (stripCJK(cleanName) || cleanName));
                    if (!fName || fName === '__SKIP__') return;
                    if (fName === 'Adequacy' && /satisfactory/i.test(val)) return;
                    if (/^N\/A$/i.test(val)) return;
                    const gName = fluidGroupName(headerText);
                    if (!fluidGroups[gName]) fluidGroups[gName] = { dates: [], data: {} };
                    const g = fluidGroups[gName];
                    if (!g.dates.includes(collectDate)) g.dates.push(collectDate);
                    pushToStore(g.data, fName, g.dates.indexOf(collectDate), abbrValue(val), rowMeta(cells));
                    return;
                }

                // 血液檢體。表頭寫法各院區不一致，萬一 Venous Blood 沒被認出來，
                // 就用項目名兜底當成靜脈血氣（尿液/糞便/體液前面已經分流掉，
                // 不會再發生尿液 PH 蓋掉血氣 pH 的事）；動脈血的表頭才會寫 Arterial。
                if (GAS_ITEM_NAMES.includes(rawName) || GAS_ITEM_NAMES.includes(cleanName)) {
                    const gasName = lookupName(rawName, cleanName, GAS_NAME_MAP, GAS_MAP_BY_KEY);
                    if (!vGasDates.includes(collectDate)) vGasDates.push(collectDate);
                    pushToStore(vGasData, gasName, vGasDates.indexOf(collectDate), val, rowMeta(cells));
                    return;
                }

                if (IGNORE.includes(cleanName)) return;
                const nm = normalizeName(rawName);
                if (nm === '__SKIP__' || IGNORE.includes(nm)) return;
                if (/^N\/A$/i.test(val)) return;

                const isG2 = RARE_DIFF.includes(nm);
                if (isG2 && (parseFloat(val) === 0 || !val)) return;

                pushToStore(trendData, nm, dateIdx, abbrValue(val), rowMeta(cells));
            });
        });

        if (!dates.length && !aGasDates.length && !vGasDates.length && !cultureItems.length && !structuredCultures.length) return null;

        // Lactate 是生化機驗的（跟血氣不同單），但臨床上要跟酸鹼一起看，
        // 所以把血液欄位裡的 LA 併進氣體分析那張表（有動脈血就掛動脈）。
        // 血氣機自己驗的 LA 留在該張氣體分析表（動脈就在動脈）；
        // 另外送檢驗科的 LacticAcid 一律掛到 VBG 欄位。
        // 同一天已有靜脈血氣、採檢時間又相近（90 分鐘內）就併到同一列，不另開一列。
        if (trendData.LA) {
            trendData.LA.forEach((v, i) => {
                if (!v) return;
                const dt = dates[i];
                let best = null;
                let bestGap = Infinity;
                vGasDates.forEach((k, ki) => {
                    if (dayPart(k) !== dayPart(dt)) return;
                    if (vGasData.LA && vGasData.LA[ki]) return;   // 該列已經有 LA 了
                    const ta = timeValue(k);
                    const tb = timeValue(dt);
                    const gap = (ta < 0 || tb < 0) ? 0 : Math.abs(ta - tb);
                    if (gap <= 90 && gap < bestGap) { best = k; bestGap = gap; }
                });
                if (!best) { best = dt; vGasDates.push(best); }
                // 值是從 trendData 搬過來的，meta 也要跟著搬，否則判讀模式會看不到 LA 的參考值
                pushToStore(vGasData, 'LA', vGasDates.indexOf(best), v, getStoreMeta(trendData, 'LA', i));
            });
            delete trendData.LA;
        }

        padData(trendData, dates.length);
        padData(urineData, urineDates.length);
        padData(csfData, csfDates.length);
        padData(stoolData, stoolDates.length);
        padData(aGasData, aGasDates.length);
        padData(vGasData, vGasDates.length);
        for (const g of Object.values(fluidGroups)) padData(g.data, g.dates.length);

        sortByDate(dates, trendData);
        sortByDate(aGasDates, aGasData);
        sortByDate(vGasDates, vGasData);
        sortByDate(urineDates, urineData);
        sortByDate(csfDates, csfData);
        sortByDate(stoolDates, stoolData);
        for (const g of Object.values(fluidGroups)) sortByDate(g.dates, g.data);

        const specialGroups = {};
        if (Object.keys(aGasData).length) {
            specialGroups['A gas'] = { dates: aGasDates, data: aGasData };
        }
        if (Object.keys(vGasData).length) {
            specialGroups['V gas'] = { dates: vGasDates, data: vGasData };
        }
        if (Object.keys(urineData).length) {
            specialGroups.Urine = { dates: urineDates, data: urineData };
        }
        if (Object.keys(stoolData).length) {
            specialGroups.Stool = { dates: stoolDates, data: stoolData };
        }
        for (const [gName, g] of Object.entries(fluidGroups)) {
            if (Object.keys(g.data).length) specialGroups[gName] = g;
        }
        if (Object.keys(csfData).length) {
            specialGroups.CSF = { dates: csfDates, data: csfData };
        }

        const cGroups = [];
        const cGroupMap = {};
        for (const c of structuredCultures) {
            const key = c.date + '||' + c.label;
            if (!cGroupMap[key]) {
                cGroupMap[key] = { date: c.date, label: c.label, results: [] };
                cGroups.push(cGroupMap[key]);
            }
            cGroupMap[key].results.push(c.result);
        }
        const cByDate = {};
        const cDateOrder = [];
        cGroups.sort((a, b) => {
            const [am, ad] = a.date.split('/').map(Number);
            const [bm, bd] = b.date.split('/').map(Number);
            return am !== bm ? am - bm : ad - bd;
        });
        for (const g of cGroups) {
            if (!cByDate[g.date]) { cByDate[g.date] = []; cDateOrder.push(g.date); }
            const allNeg = g.results.every(r => r === '-');
            const display = allNeg ? '-' : abbrGenus(g.results.filter(r => r !== '-').join('; '));
            cByDate[g.date].push(g.label + ': ' + display);
        }
        for (const dt of cDateOrder) {
            cultureItems.push('[' + dt + '] ' + cByDate[dt].join('\n[' + dt + '] '));
        }

        if (view === VIEW_INTERPRET) {
            const gasKind = Object.keys(aGasData).length ? 'agas' : 'vgas';
            const gasData = Object.keys(aGasData).length ? aGasData : vGasData;
            const gasDates = Object.keys(aGasData).length ? aGasDates : vGasDates;
            return buildInterpretView(dates, trendData, urineData, urineDates, gasData, gasDates, gasKind);
        }

        const sg = Object.keys(specialGroups).length ? specialGroups : null;
        // 表格呈現：培養與病原由 formatTrend 一起輸出成 [Pathogen] 段
        if (view === VIEW_TABLE) {
            const lines = cultureItems.flatMap(s => s.split('\n'));
            return formatTrend(dates, trendData, sg, view, lines);
        }
        let result = formatTrend(dates, trendData, sg, view);
        if (cultureItems.length) {
            const sectionSep = getOutputPref() === OUTPUT_SPACIOUS ? '\n\n' : '\n';
            result = (result || '') + (result ? sectionSep : '') + '#. Culture:\n' + cultureItems.join('\n');
        }
        return result;
    }

    // ====== 綠單版 DOM 讀取 ======

    const GREEN_SECTION_MAP = {
        'Complete Blood Cell Count': 'CBC',
        'Blood Biochemistry': 'Biochemistry',
        'General BioChemistry': 'Biochemistry',
        'Coagulation Profile': 'Coagulation',
        'Blood Gas': 'Gas',
        'Urine examination': 'Urine',
        'Stool examination': 'Stool',
        'Punctate examination': 'Punctate',
    };

    function readGreenSheetView(reportDoc, view) {
        const fieldsets = reportDoc.querySelectorAll('fieldset');
        if (!fieldsets.length) return null;

        const dates = [];
        const data = {};
        const specialGroups = {};
        const groupOrder = [];
        let datesCollected = false;

        fieldsets.forEach(fs => {
            const legend = fs.querySelector('legend');
            if (!legend) return;
            const legendText = legend.textContent.trim();

            let sectionType = null;
            let specialName = null;
            for (const [keyword, type] of Object.entries(GREEN_SECTION_MAP)) {
                if (legendText.indexOf(keyword) > -1) {
                    sectionType = type;
                    if (['Urine', 'Stool'].includes(type)) {
                        specialName = type;
                    } else if (type === 'Punctate') {
                        const pm = legendText.match(/Punctate examination\s+(.*)/);
                        specialName = pm ? pm[1].trim() : 'Punctate';
                        if (/C\.\s*S\.\s*F\.|\bCSF\b/i.test(specialName)) specialName = 'CSF';
                    }
                    break;
                }
            }
            if (!sectionType) sectionType = 'Other';

            const tables = fs.querySelectorAll('table');
            tables.forEach(table => {
                const rows = table.querySelectorAll('tr');
                if (rows.length < 2) return;

                const headerCells = rows[0].querySelectorAll('td, th');
                if (headerCells.length < 2) return;

                const sectionDates = [];
                for (let j = 1; j < headerCells.length; j++) {
                    const txt = headerCells[j].textContent.trim();
                    const dm = txt.match(/\d{4}\/(\d{2})\/(\d{2})/);
                    sectionDates.push(dm ? dm[1] + '/' + dm[2] : '');
                }

                const isSpecial = specialName !== null;
                if (isSpecial) {
                    if (!specialGroups[specialName]) {
                        specialGroups[specialName] = { dates: sectionDates, data: {} };
                        groupOrder.push(specialName);
                    }
                } else if (!datesCollected) {
                    for (const d of sectionDates) dates.push(d);
                    datesCollected = true;
                }

                const targetData = isSpecial ? specialGroups[specialName].data : data;
                const targetDates = isSpecial ? specialGroups[specialName].dates : dates;

                for (let i = 1; i < rows.length; i++) {
                    const cells = rows[i].querySelectorAll('td, th');
                    if (cells.length < 2) continue;

                    const rawName = (cells[0].textContent || '').trim();
                    if (!rawName) continue;

                    if (/^\d{2}:\d{2}/.test(rawName)) continue;
                    if (shouldSkipRow(rawName)) continue;

                    const cleanName = parseGreenItemName(rawName);
                    if (IGNORE.includes(cleanName)) continue;

                    if (isSpecial && specialName === 'Urine') {
                        const uName = URINE_NAME_MAP[rawName] || URINE_NAME_MAP[cleanName]
                            || URINE_MAP_BY_KEY[nameKey(rawName)] || null;
                        if (!uName) continue;
                        const vals = [];
                        for (let j = 1; j < cells.length && j <= targetDates.length; j++) {
                            vals.push(cleanGreenValue(cells[j].textContent.trim()));
                        }
                        while (vals.length < targetDates.length) vals.push('');
                        if (!targetData[uName]) {
                            targetData[uName] = vals;
                        } else {
                            for (let j = 0; j < targetDates.length; j++) {
                                if (!targetData[uName][j] && vals[j]) targetData[uName][j] = vals[j];
                            }
                        }
                        continue;
                    }

                    const nm = normalizeName(rawName);
                    if (nm === '__SKIP__') continue;

                    const isG2 = RARE_DIFF.includes(nm);

                    const vals = [];
                    for (let j = 1; j < cells.length && j <= targetDates.length; j++) {
                        vals.push(cleanGreenValue(cells[j].textContent.trim()));
                    }
                    while (vals.length < targetDates.length) vals.push('');

                    if (isG2) {
                        const hasNonZero = vals.some(v => v && parseFloat(v) !== 0);
                        if (!hasNonZero) continue;
                    }

                    if (!targetData[nm]) {
                        targetData[nm] = vals;
                    } else {
                        for (let j = 0; j < targetDates.length; j++) {
                            if (!targetData[nm][j] && vals[j]) targetData[nm][j] = vals[j];
                        }
                    }
                }
            });
        });

        if (!dates.length && !Object.keys(specialGroups).length) return null;

        return formatTrend(dates, data, specialGroups, view);
    }

    // ====== 表格式趨勢格式化 ======

    const COL_GAP = 2;    // 欄與欄之間的空格數
    const MAX_COLS = 8;   // 單一表格最多幾欄，超過就再開一段表格（避免過寬）
    const EMPTY = '-';    // 該日無此項目時填的符號

    // 以顯示寬度計（中文/全形算 2 格），純 ASCII 算 1 格
    function dispWidth(s) {
        let w = 0;
        for (const ch of String(s)) {
            w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1;
        }
        return w;
    }

    function padCell(s, w) {
        return s + ' '.repeat(Math.max(0, w - dispWidth(s)));
    }

    function fmtDateLabel(d) {
        return String(d || '');
    }

    // 該分組裡同一天只有一筆就只顯示 MM/DD，有兩筆以上才把時間帶出來，
    // 這樣常見的「一天抽一次」維持原本的緊湊樣子
    function rowLabelsFor(keys) {
        const perDay = {};
        for (const k of keys) {
            const d = dayPart(k);
            perDay[d] = (perDay[d] || 0) + 1;
        }
        return keys.map(k => (perDay[dayPart(k)] > 1 ? fmtDateLabel(k) : dayPart(k)));
    }

    // colNames: 欄位名陣列；rowLabels: 每列的日期；cells[列][欄]: 值
    function buildTable(title, colNames, rowLabels, cells) {
        if (!colNames.length || !rowLabels.length) return null;

        const labelW = Math.max(...rowLabels.map(dispWidth));
        const blocks = [];

        for (let start = 0; start < colNames.length; start += MAX_COLS) {
            const idx = [];
            for (let c = start; c < Math.min(start + MAX_COLS, colNames.length); c++) idx.push(c);

            // 欄位太多要換第二張表時，只列這幾欄真的有值的日期，
            // 不然第二張表會是一整片「-」
            const rowIdx = [];
            for (let r = 0; r < rowLabels.length; r++) {
                if (idx.some(c => cells[r][c] && cells[r][c] !== EMPTY)) rowIdx.push(r);
            }
            if (!rowIdx.length) continue;

            const colW = idx.map(c => Math.max(
                dispWidth(colNames[c]),
                ...rowIdx.map(r => dispWidth(cells[r][c]))
            ));

            const line = (label, get) => (
                padCell(label, labelW) +
                idx.map((c, k) => ' '.repeat(COL_GAP) + padCell(get(c), colW[k])).join('')
            ).replace(/\s+$/, '');

            const lines = [line('', c => colNames[c])];
            rowIdx.forEach(r => lines.push(line(rowLabels[r], c => cells[r][c])));
            blocks.push(lines.join('\n'));
        }
        if (!blocks.length) return null;

        const blockSep = getOutputPref() === OUTPUT_SPACIOUS ? '\n\n' : '\n';
        return (title ? title + '\n' : '') + blocks.join(blockSep);
    }

    function findActiveIdx(refDates, allKeys, dd2) {
        const activeIdx = [];
        for (let i = 0; i < refDates.length; i++) {
            for (const nm of allKeys) {
                if (dd2[nm] && dd2[nm][i]) { activeIdx.push(i); break; }
            }
        }
        return activeIdx;
    }

    // 值以 → 串接；中間有沒抽的日期就多一個箭頭表示間隔（段落模式用）
    function compactTrend(vals) {
        const filled = vals.filter(x => x);
        if (filled.length === 0) return null;
        if (filled.length === 1) return filled[0];
        const parts = [];
        for (let i = 0; i < vals.length; i++) {
            if (!vals[i]) continue;
            if (parts.length > 0) {
                const prevIdx = vals.lastIndexOf(parts[parts.length - 1].val, i - 1);
                const gap = i - prevIdx - 1;
                parts.push({ val: vals[i], arrow: '→'.repeat(gap + 1) });
            } else {
                parts.push({ val: vals[i], arrow: '' });
            }
        }
        return parts.map((p, i) => i === 0 ? p.val : p.arrow + p.val).join('');
    }

    // 兩種呈現共用同一套分組流程，差別只在「單一群組怎麼畫」：
    //   VIEW_TABLE → 日期為列、檢驗項目為欄的等寬對齊表格
    //   VIEW_TREND → 單行段落（原作者格式）
    // 分組清單與 #. 前綴都只寫一次。先前前綴由各群組自帶時，上游新加的 CSF
    // 分組就漏掉了前綴，集中處理可避免再發生。
    // cultures：清單版讀到的培養／病原（「[MM/DD] 名稱: 結果」）。表格呈現由這裡輸出成 [Pathogen] 段；
    // 趨勢呈現不傳，維持呼叫端自己接的「#. Culture:」。
    function formatTrend(dates, data, specialGroups, view, cultures) {
        const isTable = view !== VIEW_TREND;
        const spacious = getOutputPref() === OUTPUT_SPACIOUS;
        const headingSep = spacious ? ':\n' : ': ';
        const sectionSep = spacious ? '\n\n' : '\n';
        // 表格呈現：Multiplex PCR 目標與抹片染色先從資料裡拿出來，變成病原的行
        const pathogenLines = isTable ? takePathogenCols(dates, data) : [];

        function isAbnormal(nm, vals) {
            const range = HEMO_EXT_RANGE[nm];
            if (!range) return true;
            for (const v of vals) {
                if (!v) continue;
                const n = parseFloat(v);
                if (isNaN(n)) continue;
                if (n < range[0] || n > range[1]) return true;
            }
            return false;
        }

        function fmtItem(nm, dd2) {
            const v = dd2[nm];
            if (!v) return null;
            if (HEMO_EXT_RANGE[nm] && !isAbnormal(nm, v)) return null;
            const trend = compactTrend(v);
            if (!trend) return null;
            let s = nm + ' ' + trend;
            if (ATTACH[nm]) {
                const ank = ATTACH[nm];
                const av = dd2[ank];
                if (av) {
                    const aTrend = compactTrend(av);
                    if (aTrend) s += ' (' + ank + ' ' + aTrend + ')';
                }
            }
            return s;
        }

        function buildGroup(title, keys, extKeys, dt, customDates) {
            const dd2 = dt || data;
            const refDates = customDates || dates;
            const allKeys = [...keys, ...(extKeys || [])];
            const activeIdx = findActiveIdx(refDates, allKeys, dd2);
            if (!activeIdx.length) return null;

            if (!isTable) {
                const filtered = {};
                for (const nm of allKeys) {
                    if (!dd2[nm]) continue;
                    filtered[nm] = activeIdx.map(i => dd2[nm][i] || '');
                }
                const items = [];
                for (const nm of allKeys) {
                    if (ATTACHED.has(nm)) continue;
                    const s = fmtItem(nm, filtered);
                    if (s) items.push(s);
                }
                if (!items.length) return null;
                const gd = rowLabelsFor(activeIdx.map(i => refDates[i]));
                return title + ' [' + gd.join(', ') + ']' + headingSep + items.join(', ');
            }

            // 欄位順序：附屬項目（Seg / MCV / eGFR）緊接在主項目後面
            const colKeys = [];
            for (const nm of allKeys) {
                if (ATTACHED.has(nm)) continue;
                if (!colKeys.includes(nm)) colKeys.push(nm);
                const an = ATTACH[nm];
                if (an && !colKeys.includes(an)) colKeys.push(an);
            }

            const cols = colKeys.filter(nm => {
                const v = dd2[nm];
                if (!v) return false;
                if (TABLE_DROP.has(nm)) return false;
                if (!activeIdx.some(i => v[i])) return false;
                // Eos./Baso./Band/Lym./Mono. 全在正常範圍就不列
                if (HEMO_EXT_RANGE[nm] && !isAbnormal(nm, activeIdx.map(i => v[i]))) return false;
                return true;
            });
            if (!cols.length) return null;

            const rowLabels = rowLabelsFor(activeIdx.map(i => refDates[i]));
            const cells = activeIdx.map(i => cols.map(nm => dd2[nm][i] || EMPTY));
            return buildTable(title, cols, rowLabels, cells);
        }

        function buildUrine(sg) {
            const dt = sg.data;
            const uDates = sg.dates || [];
            const cols = [];
            const colVals = [];
            for (const k of Object.keys(dt)) {
                const always = URINE_ALWAYS_SHOW.includes(k);
                const pts = dt[k].map(v => {
                    if (always) return v || EMPTY;
                    return (v && isUrineAbnormal(v)) ? displayUrineVal(v) : EMPTY;
                });
                if (pts.every(p => p === EMPTY)) continue;
                cols.push(k);
                colVals.push(pts);
            }
            if (!cols.length) return null;
            if (!isTable) {
                return 'Urine [' + rowLabelsFor(uDates).join(', ') + ']' + headingSep
                    + cols.map((k, c) => k + ' ' + colVals[c].join('→')).join(', ');
            }
            const rowLabels = rowLabelsFor(uDates);
            const cells = uDates.map((d, i) => colVals.map(v => v[i] || EMPTY));
            return buildTable('Urine', cols, rowLabels, cells);
        }

        const groups = [];
        const push = (g) => { if (g) groups.push(g); };

        // Hemogram 只放追感染/貧血會一起看的那幾項，其餘 DC 自成一段
        for (const [title, keys, ext] of (isTable ? TABLE_BLOOD_GROUPS : BLOOD_GROUPS)) push(buildGroup(title, keys, ext));

        // 沒被任何一組收走的項目一律進 Others。舊版是比對 ALL_KNOWN 清單，
        // 「在 ALL_KNOWN 裡但不屬於任何分組」的項目（例如血氣的 PCO2/HCO3
        // 落到血液欄位時）會兩邊都不收、無聲消失。改成只認實際分組。
        const claimed = new Set([...ATTACHED, ...OTHERS, ...IGNORE]);
        for (const [, keys, ext] of BLOOD_GROUPS) {
            for (const k of [...keys, ...ext]) claimed.add(k);
        }
        const leftover = Object.keys(data).filter(k => !claimed.has(k));
        if (isTable) {
            push(buildGroup('Pancreas', PANCREAS, []));
            const drugs = leftover.filter(k => DRUG_RE.test(k));
            push(buildGroup('Drug', drugs, []));
            push(buildGroup('Others', OTHERS.filter(k => !PANCREAS.includes(k)), leftover.filter(k => !drugs.includes(k))));
        } else {
            push(buildGroup('Others', OTHERS, leftover));
        }

        if (specialGroups) {
            for (const [sgName, sgData] of Object.entries(specialGroups)) {
                if (sgName === 'Urine') {
                    push(buildUrine(sgData));
                    continue;
                }
                // 各分組的欄位順序表；沒列到的項目接在後面
                const order = sgName === 'CSF' ? CSF_ORDER
                    : sgName === 'Stool' ? STOOL_ORDER
                    : sgName === 'V gas' ? VGAS_ORDER
                    : (sgName === 'A gas' || sgName === 'Gas') ? AGAS_ORDER
                    : FLUID_ORDER;
                const extra = Object.keys(sgData.data).filter(k => {
                    if (order.includes(k)) return false;
                    // VBG 的 PO2 沒有臨床意義（只有 ABG 才看），直接不列
                    if (sgName === 'V gas' && k === 'PO2') return false;
                    return true;
                });
                push(buildGroup(sgName, order, extra, sgData.data, sgData.dates));
            }
        }

        // #. 前綴集中在這裡加，兩種模式都吃得到
        const labText = groups.map(g => '#. ' + g).join(sectionSep);
        const pathogen = isTable ? pathogenSection([...(cultures || []), ...pathogenLines]) : '';
        if (!labText && !pathogen) return null;
        return [labText, pathogen].filter(Boolean).join(sectionSep);
    }

    // 表格呈現的病原段：一筆一行「<MM/DD> 名稱: 結果」，依日期排序。
    // 日期用角括號，方括號留給 [Lab]、[Pathogen] 這類段落標題。
    function pathogenSection(lines) {
        const rows = lines.map((l, i) => {
            const m = String(l).match(/^\[(\d{1,2})\/(\d{1,2})\]\s*(.*)$/);
            let body = m ? m[3] : String(l);
            body = body.replace(/^Spu\/C\b/, 'Sp/C')
                .replace(/^(.+? PCR) ([+-])$/, '$1: $2');   // PCR_MAP 那幾項原本寫「COVID PCR +」
            const md = m ? ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2) : '';
            return { order: m ? +m[1] * 100 + +m[2] : 9999, i, text: (md ? '<' + md + '> ' : '') + body };
        });
        if (!rows.length) return '';
        rows.sort((a, b) => a.order - b.order || a.i - b.i);
        return '[Pathogen]\n' + rows.map(r => r.text).join('\n');
    }

    // 把 Multiplex PCR 目標與抹片染色的欄位從 data 拿掉，回傳「[MM/DD] 名稱: 結果」的行
    function takePathogenCols(dates, data) {
        const panel = Object.keys(data).filter(isPanelCol);
        const stain = Object.keys(data).filter(isStainCol);
        if (!panel.length && !stain.length) return [];
        const has = (k, i) => data[k][i] && data[k][i] !== EMPTY;
        const out = [];
        (dates || []).forEach((d, i) => {
            const day = dayPart(d);
            const pv = panel.filter(k => has(k, i));
            if (pv.length) {
                const hit = pv.filter(k => !PANEL_NEG_RE.test(String(data[k][i]).trim()))
                    .map(k => (k.trim() + ' ' + String(data[k][i]).replace(/^Detected\s*/i, '').replace(/^Bin\s*/i, '').trim()).trim());
                const label = pv.some(k => PANEL_BACT_RE.test(k)) ? 'Pneumonia PCR' : 'Multiplex PCR';
                out.push('[' + day + '] ' + label + ': ' + (hit.join('; ') || '-'));
            }
            for (const k of stain) {
                if (!has(k, i)) continue;
                const label = /AF|acid/i.test(k) ? 'AFS' : k.replace(/\s*#\d+\s*$/, '').trim();
                out.push('[' + day + '] ' + label + ': ' + String(data[k][i]).trim());
            }
        });
        for (const k of [...panel, ...stain]) delete data[k];
        return out;
    }

    // ====== 橫式版 DOM 讀取 ======

    function readHorizontalView(reportDoc, view) {
        const allTables = reportDoc.querySelectorAll('table');
        if (!allTables.length) return null;

        const dates = [];
        const data = {};
        const datesSet = new Set();

        allTables.forEach(table => {
            const rows = table.querySelectorAll('tr');
            if (rows.length < 2) return;

            let headerCells = rows[0].cells;
            if (!headerCells.length) return;

            const firstHeader = (headerCells[0].textContent || '').trim();
            if (!firstHeader.match(/\(\d+\/\d+\)/)) return;

            // 實際橫式頁的第一列表頭只有群組名，第二列才是檢驗項目。
            // 仍兼容群組名與項目位於同一列的舊格式。
            let itemStart = 1;
            let dataStart = 1;
            if (headerCells.length === 1) {
                headerCells = rows[1].cells;
                itemStart = 0;
                dataStart = 2;
            }
            if (headerCells.length <= itemStart) return;

            const itemNames = [];
            for (let j = itemStart; j < headerCells.length; j++) {
                itemNames.push((headerCells[j].textContent || '').trim());
            }

            for (let i = dataStart; i < rows.length; i++) {
                const cells = rows[i].cells;
                if (cells.length < 2) continue;

                const dateCell = (cells[0].textContent || '').trim();
                const dm = dateCell.match(/\d{4}\/(\d{2})\/(\d{2})/);
                if (!dm) continue;
                const dateLabel = dm[1] + '/' + dm[2];

                if (!datesSet.has(dateLabel)) {
                    datesSet.add(dateLabel);
                    dates.push(dateLabel);
                }
                const dateIdx = dates.indexOf(dateLabel);

                for (let j = 1; j < cells.length && j <= itemNames.length; j++) {
                    const rawItemName = itemNames[j - 1];
                    const val = cleanGreenValue((cells[j].textContent || '').trim());
                    if (!val) continue;

                    const cleanName = parseGreenItemName(rawItemName);
                    if (IGNORE.includes(cleanName)) continue;

                    const nm = normalizeName(rawItemName);
                    if (nm === '__SKIP__') continue;

                    // 綠單趨勢版的表格是「一列一項目、各欄為日期」，沒有單位/參考值欄，
                    // 拿不到 meta → 這種頁面不支援判讀模式（UI 會退回趨勢/表格）
                    pushToStore(data, nm, dateIdx, val);
                }
            }
        });

        if (!dates.length) return null;

        padData(data, dates.length);

        return formatTrend(dates, data, null, view);
    }

    // ====== 偵測目前的樣式（清單/橫式/直式/綠單） ======

    function detectViewMode(reportDoc) {
        const MODE_MAP = { '清單': 'list', '橫式': 'horizontal', '直式': 'vertical', '綠單': 'green' };
        const radios = reportDoc.querySelectorAll('input[type="radio"][id*="LabRangeSlider1_rbn"]');
        for (const r of radios) {
            if (!r.checked) continue;
            const label = reportDoc.querySelector('label[for="' + r.id + '"]');
            const txt = label ? label.textContent.trim() : (r.nextSibling?.textContent?.trim() || '');
            for (const [key, mode] of Object.entries(MODE_MAP)) {
                if (txt.indexOf(key) > -1) return mode;
            }
        }
        return 'list';
    }

    // ====== 主流程 ======

    // 依目前 view mode 讀出整理後文字（無資料回 null）。worker 與 run() 共用。
    // view：VIEW_TABLE / VIEW_TREND，決定輸出格式；mode 是頁面本身的檢視樣式，兩者無關
    function computeReport(view, reportDoc) {
        const mode = detectViewMode(reportDoc);
        // 判讀需要參考值欄，只有清單版的表格有；其餘版面回 null 讓 UI 退回趨勢/表格
        if (mode === 'green') return view === VIEW_INTERPRET ? null : readGreenSheetView(reportDoc, view);
        if (mode === 'list') return readListView(reportDoc, view);
        if (mode === 'horizontal') return view === VIEW_INTERPRET ? null : readHorizontalView(reportDoc, view);
        return '（直式模式不支援，請切換至清單、橫式或綠單）';
    }

    function run() {
        const reportDoc = getReportDocument();
        if (!reportDoc) {
            alert('報告尚未載入，請稍後再試');
            return;
        }

        // 兩種格式各算一次存起來，之後切換只換 textContent，不必重讀 DOM
        const texts = {};
        texts[VIEW_TABLE] = computeReport(VIEW_TABLE, reportDoc);
        texts[VIEW_TREND] = computeReport(VIEW_TREND, reportDoc);
        texts[VIEW_INTERPRET] = computeReport(VIEW_INTERPRET, reportDoc);
        if (!texts[VIEW_TABLE] && !texts[VIEW_TREND]) {
            alert('未偵測到檢驗項目');
            return;
        }
        showResult(texts);
    }

    // ====== 背景 worker：被 progress-note-data-helper 以 ntuh_token 開頁時 ======
    // 頁面預設清單、開頁即有資料 → 輪詢 computeReport 到非空 →
    // 寫 localStorage['ntuh_data_'+token]（與 data-helper 同信封）→ 關頁。
    function runReportWorker(token) {
        const KEY = 'ntuh_data_' + token;
        const done = (obj) => {
            try { localStorage.setItem(KEY, JSON.stringify(obj)); } catch (e) { /* noop */ }
            setTimeout(() => window.close(), 150);
        };
        const t0 = performance.now();
        const iv = setInterval(() => {
            let res = null;
            const reportDoc = getReportDocument();
            try { if (reportDoc) res = computeReport(getViewPref(), reportDoc); } catch (e) { /* 尚未就緒 */ }
            if (res) {
                clearInterval(iv);
                // 四種呈現組合一次算完隨結果帶走：filler 端切換排版就不必重開背景分頁。
                // key 格式 `${view}_${spacing}`，與 filler 的 LAB_VARIANT_KEY 對應。
                const variants = {};
                for (const view of [VIEW_TREND, VIEW_TABLE, VIEW_INTERPRET]) {
                    for (const sp of [OUTPUT_COMPACT, OUTPUT_SPACIOUS]) {
                        try {
                            const t = withOutputPref(sp, () => computeReport(view, reportDoc));
                            if (t) variants[view + '_' + sp] = t;
                        } catch (e) { /* 單一組合失敗不影響其他組合 */ }
                    }
                }
                done({ ok: true, text: res, variants });
                return;
            }
            // 防呆：頁面就緒（view-mode radio 出現）但 computeReport 仍無資料 → 回「無檢驗資料」，避免空等逾時。
            // 就緒後給 8s 寬限（背景分頁被瀏覽器節流時，DetailedSheet 表格 render 可能 >3s，太短會誤判空）；最終 20s 也回無資料訊息而非 error。
            const pageReady = !!reportDoc?.querySelector('input[type="radio"][id*="LabRangeSlider1_rbn"]');
            if ((pageReady && performance.now() - t0 > 8000) || performance.now() - t0 > 20000) {
                clearInterval(iv);
                done({ ok: true, text: '(無檢驗資料)' });
            }
        }, 400);
    }

    // ══════════════════════════════════════════════════════════
    // 判讀引擎（純函式：吃 [{name, val, unit, ref}]，吐字串，不碰 DOM）
    // 一律以「資料附的參考值」判斷高低，寫死的閾值只在沒有 ref 時當後備——
    // 各院區/科室的參考範圍不同（總院 vs 新竹 LU），寫死會判錯。
    // ══════════════════════════════════════════════════════════

    // ── 內建參考範圍（頁面抓不到時的後備）────────────────────
    // 只收錄**實際在 NTUH 報告頁出現過**的範圍，不自行編造——錯的參考值
    // 會產出錯的臨床判讀，比沒有判讀更糟。沒收錄的項目維持「只顯示值、
    // 不下判斷」。頁面若有給參考值一律優先用頁面的（那是依性別給的，較準）。
    // 來源：新竹 LU/LH 科室報告頁實測 dump（2026-09）。
    const BUILTIN_REF = {
        WBC: [3.25, 9.16], MCV: [80.9, 99.3], MCH: [25.5, 33.2], MCHC: [31.0, 34.9],
        Plt: [150, 378], RDW: [11.6, 15.0],
        Seg: [41.6, 74.4], 'Lym.': [18.0, 48.8], 'Mono.': [3.3, 8.9],
        'Eos.': [0.3, 7.9], 'Baso.': [0.2, 1.6], Band: [0, 5],
        BUN: [7, 25], Na: [136, 145], K: [3.5, 5.1], Mg: [0.78, 1.11],
        'T-Bil': [0.3, 1], AST: [8, 31], aPTT: [25.6, 32.6],
        CRP: [0, 1.0],            // hs-CRP，頁面寫 <1.0(評估感染或發炎性疾病)
        Glucose: [0, 100],        // Sugar(One touch)，頁面寫 <100
        // 依性別不同的項目：頁面有給就用頁面的，這裡只是後備
        Hb: { M: [13.5, 17.5], F: [11.0, 15.2] },
        HCT: { M: [41.0, 53.0], F: [34.8, 46.3] },
        RBC: { M: [4.4, 5.9], F: [3.78, 5.25] },
        CRE: { M: [0.7, 1.3], F: [0.6, 1.3] },
    };

    // 病人性別：報告/病歷頁的病人橫幅常見「王素真(F,1955/12/07,70y9m)」。
    // 抓不到時不猜——性別相異的項目就退回「只顯示值」，不用可能錯的範圍下判斷。
    let patientSex = '';
    function detectPatientSex(doc) {
        try {
            const t = (doc || document).documentElement.innerText || '';
            const m = t.match(/\(\s*([MF])\s*,\s*\d{4}\//);
            patientSex = m ? m[1] : '';
        } catch (e) { patientSex = ''; }
        return patientSex;
    }

    // 參考範圍解析：頁面的優先，其次內建
    function refFor(item) {
        const fromPage = parseRef(item && item.ref);
        if (fromPage) return fromPage;
        const b = BUILTIN_REF[item && item.name];
        if (!b) return null;
        if (Array.isArray(b)) return { lo: b[0], hi: b[1], builtin: true };
        if (!patientSex || !b[patientSex]) return null;   // 性別未知就不猜
        return { lo: b[patientSex][0], hi: b[patientSex][1], builtin: true };
    }

    // 參考值字串 → { lo, hi }。認得 a~b / a-b / ≦x / ≧x / Normal(<30) 等寫法；
    // 「本項結果屬計算值」這種說明文字回 null（＝無法判定高低）。
    // 2026-12-09 22-01 實測的寫法：
    //   「<1 (評估感染…)；…Low < 0.1, Average 0.1~0.3…」→ 取最前面的 <1，不是後面說明裡的 0.1~0.3
    //   「成人(< 60 years) : 0.8 - 2.4 mg/L」→ 年齡條件先拿掉，取 0.8-2.4
    //   「serum: 635-1741」「-2-+3」「0.36–0.75」（en dash）「0.92‑1.68」（不斷行連字號）
    function parseRef(ref) {
        if (!ref) return null;
        const s = String(ref).replace(/\s+/g, '').replace(/[‐-―−]/g, '-')
            .replace(/[(（]?[<>≦≧≤≥]=?\d+(?:\.\d+)?(?:years?|y\/?o|歲)[)）]?/gi, '');
        const N = '-?\\d+(?:\\.\\d+)?', P = '\\+?(\\d+(?:\\.\\d+)?)';
        const pats = [
            [new RegExp(`(${N})[~～]${P}`), (m) => ({ lo: +m[1], hi: +m[2] })],
            // a-b：a 前面不能是數字或小數點（避免切到 2024.09.30 這種）
            [new RegExp(`(?:^|[^\\d.])(${N})-${P}`), (m) => ({ lo: +m[1], hi: +m[2] })],
            [new RegExp(`[≦≤<]=?(${N})`), (m) => ({ lo: -Infinity, hi: +m[1] })],
            [new RegExp(`[≧≥>]=?(${N})`), (m) => ({ lo: +m[1], hi: Infinity })],
        ];
        let best = null;
        for (const [re, mk] of pats) {
            const m = s.match(re);
            if (m && (!best || m.index < best.at)) best = { at: m.index, r: mk(m) };
        }
        return best ? best.r : null;
    }

    // 值字串 → 數字。「100 (2+)」→100、「≧300 (2+)」→300、「>150」→150；
    // 「3-5」這種區間與「Auto DC」這種文字回 null（不能拿去比大小）。
    function numVal(val) {
        if (val === null || val === undefined) return null;
        const s = String(val).replace(/,/g, '').trim();
        if (/^\d+(?:\.\d+)?\s*-\s*\d/.test(s)) return null;   // 區間
        const m = s.match(/-?\d+(?:\.\d+)?/);
        return m ? +m[0] : null;
    }

    // 邊界值算正常（BUN 23.9 而參考值 7~25 → normal）
    const cmp = (n, r) => (n < r.lo ? 'low' : n > r.hi ? 'high' : 'normal');

    function levelOf(item) {
        if (!item) return null;
        const n = numVal(item.val);
        if (n === null) return null;
        const fromPage = parseRef(item.ref);
        if (fromPage) return cmp(n, fromPage);
        const b = BUILTIN_REF[item.name];
        if (!b) return null;
        if (Array.isArray(b)) return cmp(n, { lo: b[0], hi: b[1] });
        if (patientSex && b[patientSex]) return cmp(n, { lo: b[patientSex][0], hi: b[patientSex][1] });
        // 性別未知：男女範圍各算一次，**結論一致就採用**（如 Cre 0.37 不論男女都偏低），
        // 結論不同才放棄（如 Hb 11.4 對女性正常、對男性偏低）。
        const lm = b.M && cmp(n, { lo: b.M[0], hi: b.M[1] });
        const lf = b.F && cmp(n, { lo: b.F[0], hi: b.F[1] });
        return lm && lf && lm === lf ? lm : null;
    }

    // 判讀輸出用的顯示名（store 內部名沿用縮寫表，這裡只做臨床習慣的微調）
    const DISPLAY_NAME = { Plt: 'PLT', CRE: 'Cre' };
    const dispName = (n) => DISPLAY_NAME[n] || n;

    // eGFR 不顯示單位（protocol 9(2)）
    function fmtItem(it) {
        if (!it) return '';
        if (it.name === 'eGFR') return dispName(it.name) + ': ' + it.val;
        return dispName(it.name) + ': ' + it.val + (it.unit ? ' ' + it.unit : '');
    }
    const fmtVal = (it) => (it.name === 'eGFR' ? it.val : it.val + (it.unit ? ' ' + it.unit : ''));
    // 一條「發現」。改成物件而非字串，兩個時間點才比對得起來：
    //   id        比對用的鍵（同一個 id 才算同一條發現）
    //   desc      描述（Hypokalemia / normal K / Normocytic anemia）
    //   items     這條發現引用到的檢驗值
    //   showNames 括號內要不要標項目名（protocol 9(1) 的兩種格式）
    //   abnormal  是否為異常發現（決定排序與 improved/worsen）
    const F = (id, desc, items, showNames, abnormal) =>
        ({ id, desc, items: items.filter(Boolean), showNames, abnormal });
    const withItems = (desc, items, id) => F(id || desc, desc, items, true, true);
    const withVal = (desc, it, id) => F(id || (it && it.name) || desc, desc, [it], false, true);
    const normalOf = (desc, items, showNames, id) =>
        F(id || (items[0] && items[0].name) || desc, desc, items, showNames, false);

    // 一段的組裝：異常在前、正常在後（protocol 9(4)）
    // 異常在前、正常在後（protocol 9(4)）
    function joinFindings(abnormal, normal, unknown) {
        return abnormal.concat(normal, unknown || []).filter(Boolean);
    }

    // 沒有可解析的參考值時，仍要把值列出來（標 ?），不要讓項目憑空消失。
    // 判讀模式曾經因為抓不到參考值而整段不見，只剩唯一有後路的 Others——
    // 資料消失比判讀不出來嚴重得多。
    const unknownOf = (it) => F(it.name, dispName(it.name), [it], false, false);

    function pickItems(items) {
        const by = {};
        items.forEach((it) => { if (it && it.val && !by[it.name]) by[it.name] = it; });
        return by;
    }

    // ── #. Hemogram ────────────────────────────────────────────
    function interpretHemogram(by) {
        const hb = by.Hb, mcv = by.MCV, wbc = by.WBC, plt = by.Plt;
        if (!hb && !wbc && !plt) return [];
        const lHb = levelOf(hb), lWbc = levelOf(wbc), lPlt = levelOf(plt);
        const ab = [], nl = [], unk = [];

        if (lHb === 'low' && lWbc === 'low' && lPlt === 'low') {
            return [withItems('Pancytopenia', [hb, wbc, plt], 'CBC')];
        }
        if (lHb === 'normal' && lWbc === 'normal' && lPlt === 'normal') {
            return [normalOf('Normal hemogram', [hb, wbc, plt], true, 'CBC')];
        }

        if (lHb === 'low') {
            const lMcv = levelOf(mcv);
            const kind = lMcv === 'low' ? 'Microcytic'
                : lMcv === 'high' ? 'Macrocytic'
                    : lMcv === 'normal' ? 'Normocytic' : '';
            ab.push(withItems((kind ? kind + ' anemia' : 'Anemia'), kind ? [hb, mcv] : [hb], 'Hb'));
        } else if (lHb === 'high') {
            ab.push(withVal('elevated Hb', hb));
        } else if (lHb === 'normal') { nl.push(normalOf('normal Hb', [hb], false)); }
        else if (hb) { unk.push(unknownOf(hb)); }

        if (lWbc === 'high') ab.push(withItems('Leukocytosis', [wbc], 'WBC'));
        else if (lWbc === 'low') ab.push(withItems('Leukopenia', [wbc], 'WBC'));
        else if (lWbc === 'normal') nl.push(normalOf('normal WBC', [wbc], false));
        else if (wbc) unk.push(unknownOf(wbc));

        if (lPlt === 'high') ab.push(withItems('Thrombocytosis', [plt], 'Plt'));
        else if (lPlt === 'low') ab.push(withItems('Thrombocytopenia', [plt], 'Plt'));
        else if (lPlt === 'normal') nl.push(normalOf('normal PLT', [plt], false));
        else if (plt) unk.push(unknownOf(plt));

        return joinFindings(ab, nl, unk);
    }

    // ── #. BCS（肝腎）──────────────────────────────────────────
    const LIVER_KEYS = ['Alb', 'AST', 'ALT', 'ALP', 'GGT', 'T-Bil', 'D-Bil'];
    const KIDNEY_KEYS = ['CRE', 'BUN', 'eGFR'];

    function ckdStage(egfr) {
        if (egfr === null) return '';
        if (egfr >= 90) return 'Stage 1';
        if (egfr >= 60) return 'Stage 2';
        if (egfr >= 45) return 'Stage 3a';
        if (egfr >= 30) return 'Stage 3b';
        if (egfr >= 15) return 'Stage 4';
        return 'Stage 5';
    }

    function interpretBCS(by) {
        const liver = LIVER_KEYS.map((k) => by[k]).filter(Boolean);
        const kidney = KIDNEY_KEYS.map((k) => by[k]).filter(Boolean);
        if (!liver.length && !kidney.length) return [];
        const ab = [], nl = [];

        // R value：肝細胞型與膽汁鬱積型酵素同時上升時才算。
        // 用標準式 (ALT/ULN) ÷ (ALP/ULN)，ULN 取自資料的參考值上限，
        // 跨院區 ULN 不同也不會失準（原 prompt 的 2.5*ALT/ALP 是固定 ULN 的簡化式）。
        const alt = by.ALT, alp = by.ALP;
        const hepUp = ['ALT', 'AST'].some((k) => levelOf(by[k]) === 'high');
        const choUp = ['ALP', 'GGT'].some((k) => levelOf(by[k]) === 'high');
        if (hepUp && choUp && alt && alp) {
            const rAlt = refFor(alt), rAlp = refFor(alp);
            const nAlt = numVal(alt.val), nAlp = numVal(alp.val);
            if (rAlt && rAlp && isFinite(rAlt.hi) && isFinite(rAlp.hi) && nAlp && rAlp.hi) {
                const R = (nAlt / rAlt.hi) / (nAlp / rAlp.hi);
                const pattern = R > 5 ? 'Hepatocellular pattern'
                    : R < 2 ? 'Cholestatic pattern' : 'Mixed pattern';
                ab.push(F('LiverPattern', pattern + ' (R = ' + R.toFixed(1) + ')', [alt, alp], true, true));
            }
        }

        // 膽紅素：T-Bil 上升才分直接/間接
        const tb = by['T-Bil'], db = by['D-Bil'];
        if (levelOf(tb) === 'high') {
            const nT = numVal(tb.val), nD = db ? numVal(db.val) : null;
            if (nT && nD !== null) {
                const ratio = nD / nT;
                ab.push(withItems((ratio > 0.15 ? 'Direct' : 'Indirect') + ' hyperbilirubinemia', [tb, db], 'T-Bil'));
            } else {
                ab.push(withItems('Hyperbilirubinemia', [tb], 'T-Bil'));
            }
        }

        // 其餘肝指標的個別異常（已經被 R value / 膽紅素講過的就不重複）
        const unk = [];
        const covered = new Set();
        if (hepUp && choUp) { covered.add('ALT'); covered.add('ALP'); }
        if (levelOf(tb) === 'high') { covered.add('T-Bil'); covered.add('D-Bil'); }
        LIVER_KEYS.forEach((k) => {
            if (covered.has(k) || !by[k]) return;
            const l = levelOf(by[k]);
            if (l === 'high') ab.push(withVal('elevated ' + k, by[k]));
            else if (l === 'low') ab.push(withVal('decreased ' + k, by[k]));
            else if (!l) unk.push(unknownOf(by[k]));
        });

        // 腎功能
        const lCre = levelOf(by.CRE), lBun = levelOf(by.BUN);
        if (lCre === 'high') ab.push(withVal('elevated Cre', by.CRE));
        else if (lCre === 'low') ab.push(withVal('decreased Cre', by.CRE));
        else if (by.CRE && !lCre) unk.push(unknownOf(by.CRE));
        if (lBun === 'high') ab.push(withVal('elevated BUN', by.BUN));
        else if (lBun === 'low') ab.push(withVal('decreased BUN', by.BUN));
        else if (by.BUN && !lBun) unk.push(unknownOf(by.BUN));
        // eGFR 沒有數值型參考值（欄位是說明文字），Cre 正常時本來就不顯示；
        // 但 Cre 也判不出來時，至少把 eGFR 的值列出來
        if (by.eGFR && !lCre) unk.push(unknownOf(by.eGFR));
        // Cre 正常就不必標 CKD 分期（protocol 4(4)）。
        // 只在 Cre **偏高**時標——Cre 偏低（如 0.37）配上高 eGFR 標「CKD Stage 1」
        // 是誤導的訊號，那不是慢性腎病，只是肌肉量少/稀釋。
        if (lCre === 'high' && by.eGFR) {
            const st = ckdStage(numVal(by.eGFR.val));
            if (st) ab.push(F('CKD', 'CKD ' + st, [by.eGFR], true, true));
        }

        // 全正常的收斂說法
        const liverAllNormal = liver.length && liver.every((it) => levelOf(it) === 'normal');
        const kidneyCore = ['CRE', 'BUN'].map((k) => by[k]).filter(Boolean);
        const kidneyAllNormal = kidneyCore.length && kidneyCore.every((it) => levelOf(it) === 'normal');
        if (liverAllNormal && kidneyAllNormal) {
            return [normalOf('Normal liver and kidney function', liver.concat(kidney), true, 'LiverKidney')];
        }
        // 整組「normal liver/kidney function」不成立時（有異常、或有項目判不出來），
        // 個別判定為正常的項目仍要列出來，否則會憑空消失。
        if (liverAllNormal) nl.push(normalOf('normal liver function', liver, true, 'Liver'));
        else liver.forEach((it) => { if (levelOf(it) === 'normal') nl.push(normalOf('normal ' + it.name, [it], false)); });
        if (kidneyAllNormal) nl.push(normalOf('normal kidney function', kidney, true, 'Kidney'));
        else kidneyCore.forEach((it) => { if (levelOf(it) === 'normal') nl.push(normalOf('normal ' + dispName(it.name), [it], false)); });
        if (!liver.length) nl.push(F('Liver', 'no liver profile', [], false, false));
        if (!kidney.length) nl.push(F('Kidney', 'no kidney profile', [], false, false));
        return joinFindings(ab, nl, unk);
    }

    // ── #. Electrolytes ────────────────────────────────────────
    const LYTE_KEYS = ['Na', 'K', 'Ca', 'Mg', 'Cl', 'P'];
    const LYTE_NAMED = { Na: ['Hypernatremia', 'Hyponatremia'], K: ['Hyperkalemia', 'Hypokalemia'] };

    function interpretLytes(by) {
        const present = LYTE_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], nl = [], unk = [];
        LYTE_KEYS.forEach((k) => {
            const it = by[k];
            if (!it) return;
            const l = levelOf(it);
            if (l === 'high') {
                ab.push(LYTE_NAMED[k] ? withItems(LYTE_NAMED[k][0], [it], k) : withVal('elevated ' + k, it, k));
            } else if (l === 'low') {
                ab.push(LYTE_NAMED[k] ? withItems(LYTE_NAMED[k][1], [it], k) : withVal('decreased ' + k, it, k));
            } else if (l === 'normal') {
                nl.push(normalOf('normal ' + k, [it], false));
            } else {
                unk.push(unknownOf(it));
            }
        });
        return joinFindings(ab, nl, unk);
    }

    // ── #. Coagulation ─────────────────────────────────────────
    const COAG_KEYS = ['PT', 'INR', 'aPTT', 'PTT'];
    function interpretCoag(by) {
        const present = COAG_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], unk = [];
        let allNormal = true;
        COAG_KEYS.forEach((k) => {
            const it = by[k];
            if (!it) return;
            const l = levelOf(it);
            if (l === 'high') { ab.push(withVal('prolonged ' + k, it)); allNormal = false; }
            else if (l === 'low') { ab.push(withVal('shortened ' + k, it)); allNormal = false; }
            else if (l !== 'normal') { allNormal = false; unk.push(unknownOf(it)); }
        });
        if (allNormal) return [normalOf('Normal coagulation function', present, true, 'Coag')];
        return joinFindings(ab, present.filter((it) => levelOf(it) === 'normal').map((it) => normalOf('normal ' + it.name, [it], false)), unk);
    }

    // ── #. Others ──────────────────────────────────────────────
    const OTHER_KEYS = ['CRP', 'PCT'];
    function interpretOthers(by) {
        const present = OTHER_KEYS.map((k) => by[k]).filter(Boolean);
        if (!present.length) return [];
        const ab = [], nl = [];
        present.forEach((it) => {
            const l = levelOf(it);
            if (l === 'high') ab.push(withVal('elevated ' + it.name, it));
            else if (l === 'low') ab.push(withVal('decreased ' + it.name, it));
            else if (l === 'normal') nl.push(normalOf('normal ' + it.name, [it], false));
            else nl.push(unknownOf(it));
        });
        return joinFindings(ab, nl);
    }

    // ── #. Urine ───────────────────────────────────────────────
    // 只留 protocol 6(1) 指定的七項，其餘尿液項目不顯示
    const URINE_DIPSTICK = [
        ['Protein', 'Proteinuria'], ['ACR', 'Albuminuria'], ['Glucose', 'Glycosuria'],
    ];
    const URINE_SEDIMENT = [
        ['RBC', 'Hematuria', 'no hematuria'],
        ['WBC', 'Pyuria', 'no pyuria'],
        ['Epi', 'Poor specimen quality', 'good specimen quality'],
    ];

    // 「2+」「3+」「4+」算陽性；1+ 與 +/- 不算（protocol 6(2)）
    function plusGrade(val) {
        const m = String(val || '').match(/(\d)\s*\+/);
        return m ? +m[1] : 0;
    }
    // 「10-19」「20-29」「>100」→ 取下界 ≥10 算陽性；「0-2」「3-5」「6-9」不算
    function sedimentHigh(val) {
        const s = String(val || '').replace(/\s+/g, '');
        const m = s.match(/(\d+)/);
        if (!m) return false;
        if (/^[>≧≥]/.test(s)) return +m[1] >= 10;
        return +m[1] >= 10;
    }

    function interpretUrine(by) {
        const keys = URINE_DIPSTICK.map((x) => x[0])
            .concat(URINE_SEDIMENT.map((x) => x[0]), ['Bac']);
        if (!keys.some((k) => by[k])) return [];
        const ab = [], nl = [];

        URINE_DIPSTICK.forEach(([k, pos]) => {
            const it = by[k];
            if (!it) return;
            // 只顯示 + 級數（protocol 6(2) 的範例是 Proteinuria (3+)），
            // 不要把「100 (2+)」整串塞進括號變成括號套括號
            const g = plusGrade(it.val);
            const shown = g ? g + '+' : String(it.val).trim();
            const uIt = { name: k, val: shown, unit: '' };
            if (g >= 2) ab.push(F(k, pos, [uIt], false, true));
            else nl.push(F(k, 'no ' + pos.toLowerCase(), [uIt], false, false));
        });
        URINE_SEDIMENT.forEach(([k, pos, neg]) => {
            const it = by[k];
            if (!it) return;
            const sIt = { name: k, val: it.val, unit: '' };
            if (sedimentHigh(it.val)) ab.push(F(k, pos, [sIt], false, true));
            else nl.push(F(k, neg, [sIt], false, false));
        });
        const bac = by.Bac;
        if (bac) {
            const isNeg = /^[-–—]$/.test(String(bac.val).trim()) || /^(neg|none|nil)$/i.test(bac.val);
            const bIt = { name: 'Bac', val: bac.val, unit: '' };
            if (isNeg) nl.push(F('Bac', 'no bacteriuria', [bIt], false, false));
            else ab.push(F('Bac', 'Bacteriuria', [bIt], false, true));
        }
        return joinFindings(ab, nl);
    }

    // ── #. Blood gas ───────────────────────────────────────────
    // 參考範圍依檢體別：動脈與靜脈不同，原 protocol 只給了靜脈。
    const GAS_REF = {
        agas: { pH: [7.35, 7.45], PCO2: [35, 45], PO2: [80, 100], HCO3: [22, 26] },
        vgas: { pH: [7.31, 7.41], PCO2: [40, 50], PO2: [30, 50], HCO3: [24, 30] },
    };

    function interpretGas(by, kind) {
        const R = GAS_REF[kind] || GAS_REF.vgas;
        const g = (k) => (by[k] ? numVal(by[k].val) : null);
        const pH = g('pH'), pco2 = g('PCO2'), hco3 = g('HCO3'), po2 = g('PO2'), be = g('BE');
        if (pH === null && pco2 === null && hco3 === null) return '';
        const label = kind === 'agas' ? 'ABG' : 'VBG';
        const bits = [];

        let primary = '';
        if (pH !== null) {
            if (pH < R.pH[0]) primary = 'acidemia';
            else if (pH > R.pH[1]) primary = 'alkalemia';
        }
        const respHigh = pco2 !== null && pco2 > R.PCO2[1];
        const respLow = pco2 !== null && pco2 < R.PCO2[0];
        const metaLow = hco3 !== null && hco3 < R.HCO3[0];
        const metaHigh = hco3 !== null && hco3 > R.HCO3[1];

        // 先定出**原發**疾患，代償公式再依它分支。
        // 不能看「哪個值超出範圍」就套公式——呼吸性鹼中毒的低 HCO3 正是代償，
        // 誤判成原發代謝性酸中毒會去套 Winter，結論整個反掉。
        let dx = '';
        let primaryType = 'none';
        if (primary === 'acidemia') {
            if (metaLow && respHigh) { dx = 'mixed metabolic and respiratory acidosis'; primaryType = 'mixed'; }
            else if (metaLow) { dx = 'metabolic acidosis'; primaryType = 'met-acid'; }
            else if (respHigh) { dx = 'respiratory acidosis'; primaryType = 'resp-acid'; }
            else dx = 'acidemia';
        } else if (primary === 'alkalemia') {
            if (metaHigh && respLow) { dx = 'mixed metabolic and respiratory alkalosis'; primaryType = 'mixed'; }
            else if (metaHigh) { dx = 'metabolic alkalosis'; primaryType = 'met-alk'; }
            else if (respLow) { dx = 'respiratory alkalosis'; primaryType = 'resp-alk'; }
            else dx = 'alkalemia';
        } else if (respHigh || respLow || metaLow || metaHigh) {
            // pH 已回到範圍內＝代償後。原發看方向一致的那一組：
            // HCO3 低 + pCO2 低 → 原發代謝性酸中毒；HCO3 高 + pCO2 高 → 原發代謝性鹼中毒
            if (metaLow) { dx = 'compensated metabolic acidosis'; primaryType = 'met-acid'; }
            else if (metaHigh) { dx = 'compensated metabolic alkalosis'; primaryType = 'met-alk'; }
            else if (respHigh) { dx = 'compensated respiratory acidosis'; primaryType = 'resp-acid'; }
            else { dx = 'compensated respiratory alkalosis'; primaryType = 'resp-alk'; }
        } else {
            dx = 'no acid-base disturbance';
        }
        bits.push(label + ': ' + dx);

        // Anion gap（需要 Na 與 Cl，血氣單沒有就從血液生化補）
        const na = g('Na'), cl = g('Cl');
        if (na !== null && cl !== null && hco3 !== null) {
            const ag = na - (cl + hco3);
            bits.push('AG ' + ag.toFixed(1) + (ag > 12 ? ' (elevated)' : ag < 8 ? ' (low)' : ' (normal)'));
        }

        const near = (x) => Math.abs(hco3 - x) <= 2;
        const acuteChronic = (acute, chronic) => 'expected HCO3 ' + acute.toFixed(1) + ' (acute) / '
            + chronic.toFixed(1) + ' (chronic) vs actual ' + hco3
            + (near(acute) ? ' \u2192 acute pattern'
                : near(chronic) ? ' \u2192 chronic pattern'
                    : Math.min(acute, chronic) < hco3 && hco3 < Math.max(acute, chronic)
                        ? ' \u2192 between acute and chronic compensation'
                        : ' \u2192 outside expected compensation (concomitant metabolic disorder)');

        if (primaryType === 'met-acid' && pco2 !== null) {
            // Winter's formula 是以**動脈**值推導的；靜脈 pCO2 約高 5-8 mmHg，
            // 用 VBG 直接比會系統性偏向「代償不足」，故對靜脈血加註提醒。
            const exp = 1.5 * hco3 + 8;
            const d = pco2 - exp;
            bits.push('Winter expected pCO2 ' + exp.toFixed(0) + ' vs actual ' + pco2
                + (Math.abs(d) <= 2 ? ' \u2192 appropriate respiratory compensation'
                    : d > 2 ? ' \u2192 inadequate respiratory compensation'
                        : ' \u2192 excess respiratory compensation')
                + (kind === 'vgas' ? ' (venous; Winter derived from arterial)' : ''));
        } else if (primaryType === 'met-alk' && pco2 !== null) {
            const exp = 0.7 * (hco3 - 24) + 40;
            const d = pco2 - exp;
            bits.push('expected pCO2 ' + exp.toFixed(0) + ' vs actual ' + pco2
                + (Math.abs(d) <= 5 ? ' \u2192 appropriate respiratory compensation'
                    : d > 5 ? ' \u2192 more hypoventilation than expected'
                        : ' \u2192 less hypoventilation than expected'));
        } else if (primaryType === 'resp-acid' && hco3 !== null) {
            bits.push(acuteChronic(24 + 0.1 * (pco2 - 40), 24 + 0.35 * (pco2 - 40)));
        } else if (primaryType === 'resp-alk' && hco3 !== null) {
            // 原 prompt 寫 24 - 0.2*(pCO2-40)，pCO2<40 時反而預測 bicarb 上升（正負號寫反）
            bits.push(acuteChronic(24 - 0.2 * (40 - pco2), 24 - 0.4 * (40 - pco2)));
        }

        if (be !== null) bits.push('BE ' + be);
        if (po2 !== null) {
            bits.push('pO2 ' + po2 + (po2 < R.PO2[0] ? ' (low)' : po2 > R.PO2[1] ? ' (high)' : ' (normal)'));
        }
        return bits.join('; ');
    }

    // ══ 渲染：單一時間點 ══
    function renderFinding(f) {
        if (!f.items.length) return f.desc;
        if (f.showNames) return f.desc + ' (' + f.items.map(fmtItem).join(', ') + ')';
        return f.desc + ' (' + f.items.map(fmtVal).join(', ') + ')';
    }

    // ══ 渲染：兩時間點比較（值寫成 old → new）══
    // 「顯著變化」的定義（原 protocol 只說 significant，沒給標準）：
    //   1. 跨越正常/異常界線 → 一定標（異常→正常 improved、正常→異常 worsen）
    //   2. 兩次都異常 → 相對變化 ≥ CHANGE_PCT 才標，靠近參考範圍為 improved、遠離為 worsen
    // 這樣 MCV 92.4→90.2（-2.4%）與 PLT 204→214（+4.9%）不會被亂標，
    // 而 Hb 9.8→7.2（-26%）與 CRP 11.69→2.72（-77%）會標出來。
    const CHANGE_PCT = 0.2;

    function changeTag(oldIt, newIt) {
        if (!oldIt || !newIt) return '';
        const lo = levelOf(oldIt), ln = levelOf(newIt);
        const no = numVal(oldIt.val), nn = numVal(newIt.val);
        if (!lo || !ln) return '';
        if (lo !== 'normal' && ln === 'normal') return 'improved';
        if (lo === 'normal' && ln !== 'normal') return 'worsen';
        if (lo === 'normal' && ln === 'normal') return '';
        if (no === null || nn === null || !no) return '';
        if (Math.abs(nn - no) / Math.abs(no) < CHANGE_PCT) return '';
        // 兩次都異常：往正常方向走＝改善
        if (ln === 'low') return nn > no ? 'improved' : 'worsen';
        return nn < no ? 'improved' : 'worsen';
    }

    function renderPair(fOld, fNew) {
        const parts = fNew.items.map((it) => {
            const prev = fOld && fOld.items.find((o) => o.name === it.name);
            const vals = prev && prev.val !== it.val ? prev.val + ' \u2192 ' + it.val : it.val;
            const unit = it.name === 'eGFR' ? '' : (it.unit ? ' ' + it.unit : '');
            return (fNew.showNames ? dispName(it.name) + ': ' : '') + vals + unit;
        });
        const primaryNew = fNew.items[0];
        const primaryOld = fOld && fOld.items[0];
        const tag = changeTag(primaryOld, primaryNew);

        // 描述的選用：
        //  - 異常 → 正常：留**舊的**描述（改善的是那個 leukocytosis / hyponatremia，
        //    寫成 'improved normal WBC' 語意不通）
        //  - 兩次都異常：'improved elevated CRP' 冗贅，去掉 elevated/decreased 前綴，
        //    方向已由箭頭表達
        let desc = fNew.desc;
        if (tag === 'improved' && fOld && fOld.abnormal && !fNew.abnormal) {
            desc = fOld.desc;
        } else if (tag && /^(elevated|decreased) /.test(desc)) {
            desc = desc.replace(/^(elevated|decreased) /, '');
        }
        const body = desc + (parts.length ? ' (' + parts.join(', ') + ')' : '');
        return tag ? tag + ' ' + body : body;
    }

    // ── 組裝 ───────────────────────────────────────────────
    // 段落順序：Hemogram → BCS → Lyte → Coag → Gas → Urine → Others
    function sectionsFor(sets) {
        const by = pickItems(sets.blood || []);
        const uBy = pickItems(sets.urine || []);
        const gBy = pickItems((sets.gas || []).concat(
            ['Na', 'Cl'].map((k) => by[k]).filter(Boolean)   // 血氣單沒 Na/Cl 就借血液生化算 AG
        ));
        return [
            { title: 'Hemogram', findings: interpretHemogram(by) },
            { title: 'BCS', findings: interpretBCS(by) },
            { title: 'Electrolytes', findings: interpretLytes(by) },
            { title: 'Coagulation', findings: interpretCoag(by) },
            { title: 'Blood gas', text: interpretGas(gBy, sets.gasKind || 'vgas') },
            { title: 'Urine', findings: interpretUrine(uBy) },
            { title: 'Others', findings: interpretOthers(by) },
        ];
    }

    // 單一時間點
    function buildInterpretation(sets) {
        const out = [];
        sectionsFor(sets).forEach((sec) => {
            const body = typeof sec.text === 'string' ? sec.text
                : (sec.findings || []).map(renderFinding).join(', ');
            if (body) out.push('#. ' + body);
        });
        return out.join('\n');
    }

    // 兩時間點比較。規則（第二份 protocol）：
    //   1. 描述用新資料
    //   2. 舊有新無 → 刪掉（病人沒再驗就別留著舊值誤導）
    //   3. 新有舊無 → 另起一段標題列出（'#. New:'）
    //   4. 值寫成 old → new
    //   5. 顯著變化標 improved / worsen
    function buildComparison(oldSets, newSets, oldLabel, newLabel) {
        const oldSecs = sectionsFor(oldSets);
        const newSecs = sectionsFor(newSets);
        const out = [];
        if (oldLabel && newLabel) out.push('[Lab] ' + oldLabel + ' -> ' + newLabel);

        newSecs.forEach((sec, i) => {
            if (typeof sec.text === 'string') {
                if (sec.text) out.push('#. ' + sec.text);
                return;
            }
            const oldFs = (oldSecs[i].findings || []);
            const lines = (sec.findings || []).map((f) => {
                // 找不到前一筆就原地顯示單值（renderPair 會省略箭頭與 improved/worsen）。
                // 不另外歸到一段 "新項目"——只驗過一次的項目仍屬於它自己的段落。
                const prev = oldFs.find((o) => o.id === f.id);
                return renderPair(prev, f);
            });
            if (lines.length) out.push('#. ' + lines.join(', '));
        });
        return out.join('\n');
    }

    // ── 從 store + meta 組出判讀引擎要的 items ──────────────────
    function mkItem(store, nm, idx, date) {
        const m = getStoreMeta(store, nm, idx) || {};
        return { name: nm, val: store[nm][idx], unit: m.unit || '', ref: m.ref || '', date: date };
    }

    // **逐項目**取最近兩筆有值的紀錄，而不是逐「採檢時間」切快照。
    // 各套組是分開抽的（今天只抽生化、CBC 是昨天的），照欄位切會讓昨天的 CBC
    // 變成「舊有新無」而被整組刪掉——那是錯的，昨天的 CBC 仍是目前最新的 CBC。
    function itemsByRecency(store, ord) {
        const latest = [], prev = [];
        Object.keys(store || {}).forEach((nm) => {
            const hits = [];
            for (const o of ord) {
                if (store[nm] && store[nm][o.i]) hits.push(o);
                if (hits.length === 2) break;
            }
            if (!hits.length) return;
            latest.push(mkItem(store, nm, hits[0].i, hits[0].d));
            if (hits.length > 1) prev.push(mkItem(store, nm, hits[1].i, hits[1].d));
        });
        return { latest: latest, prev: prev };
    }

    // 日期鍵是 "MM/DD HH:MM"（沒有年份）。跨年時 12 月要排在 1 月前面，
    // 所以偵測到同時出現 12 月與 1 月就把 1 月當第 13 月。
    function orderNewestFirst(dates) {
        const months = new Set(dates.map((d) => +(d.match(/^(\d{2})/) || [])[1]));
        const wrap = months.has(12) && months.has(1);
        const key = (d) => {
            const m = d.match(/^(\d{2})\/(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
            if (!m) return -1;
            let mo = +m[1];
            if (wrap && mo <= 6) mo += 12;
            return ((mo * 100 + +m[2]) * 100 + (+m[3] || 0)) * 100 + (+m[4] || 0);
        };
        return dates.map((d, i) => ({ d: d, i: i, k: key(d) })).sort((a, b) => b.k - a.k);
    }
    const dayLabel = (d) => String(d).split(/\s+/)[0];

    // 判讀呈現：每個項目各自跟自己的上一筆比。
    // 拿不到參考值（綠單/橫式頁面沒有該欄）就回 null，讓 UI 退回趨勢/表格。
    function buildInterpretView(dates, trendData, urineData, urineDates, gasData, gasDates, gasKind) {
        const ord = orderNewestFirst(dates || []);
        if (!ord.length) return null;
        detectPatientSex(document);
        const blood = itemsByRecency(trendData, ord);
        // 尿液與血氣採檢時間常與抽血不同步，各自取自己最新的一次，不做比較
        const uOrd = orderNewestFirst(urineDates || []);
        const gOrd = orderNewestFirst(gasDates || []);
        const urine = uOrd.length ? itemsByRecency(urineData || {}, uOrd).latest : [];
        const gas = gOrd.length ? itemsByRecency(gasData || {}, gOrd).latest : [];

        // 診斷探針：把引擎實際收到的 items（含單位/參考值）掛到 window，
        // 在報告頁 console 打 __ntuhLabItems 就能看到擷取層到底交出了什麼。
        // 判讀出問題時，這是唯一能分辨「沒抓到參考值」與「抓到但解析失敗」的方法。
        try {
            window.__ntuhLabItems = {
                dates: dates,
                latest: blood.latest, prev: blood.prev,
                urine: urine, gas: gas,
                patientSex: patientSex || '(未偵測到)',
                usedBuiltinRef: blood.latest.filter((it) => !parseRef(it.ref) && refFor(it))
                    .map((it) => it.name),
                stillUnknown: blood.latest.filter((it) => !refFor(it)).map((it) => it.name),
                noRef: blood.latest.filter((it) => !it.ref).map((it) => it.name),
                unparsedRef: blood.latest.filter((it) => it.ref && !parseRef(it.ref))
                    .map((it) => it.name + ' → "' + it.ref + '"'),
            };
        } catch (e) { /* noop */ }

        if (!blood.latest.length && !urine.length && !gas.length) return null;

        const newSets = { blood: blood.latest, urine: urine, gas: gas, gasKind: gasKind };
        if (!blood.prev.length) return buildInterpretation(newSets);

        // 標題的日期範圍取「實際被引用到的」最舊與最新，而不是報告頁的前兩欄——
        // 各項目的前一筆可能落在不同天。
        const used = blood.latest.concat(blood.prev).map((it) => it.date).filter(Boolean);
        const usedOrd = orderNewestFirst(used);
        const newest = usedOrd.length ? dayLabel(usedOrd[0].d) : '';
        const oldest = usedOrd.length ? dayLabel(usedOrd[usedOrd.length - 1].d) : '';
        const oldSets = { blood: blood.prev, urine: [], gas: [], gasKind: gasKind };
        return buildComparison(oldSets, newSets,
            oldest && oldest !== newest ? oldest : '', newest);
    }

    // ====== UI ======

    // texts: { table: '...', trend: '...' }
    function showResult(texts) {
        const old = document.getElementById('lab-summary-box');
        if (old) old.remove();

        // 記住的模式若剛好沒算出東西，就退到另一種，免得開出空白框
        let view = getViewPref();
        if (!texts[view]) view = view === VIEW_TABLE ? VIEW_TREND : VIEW_TABLE;
        const output = getOutputPref();

        const box = document.createElement('div');
        box.id = 'lab-summary-box';
        box.style.cssText = [
            'position:fixed', 'bottom:20px', 'right:20px', 'z-index:999999',
            'background:#fff', 'border:2px solid #1a6fa8', 'border-radius:6px',
            'box-shadow:0 4px 16px rgba(0,0,0,.25)', 'padding:0',
            'max-width:calc(100vw - 40px)',
            'font-family:sans-serif', 'font-size:13px', 'overflow:hidden',
        ].join(';');

        const header = document.createElement('div');
        header.style.cssText = 'background:#1a6fa8;color:#fff;padding:7px 10px 7px 12px;font-weight:500;display:flex;align-items:center;justify-content:space-between;gap:12px;';
        const title = document.createElement('span');
        title.textContent = '檢驗整理';

        // 呈現方式切換：放標題列，下方工具列留給「複製」「關閉」等動作
        const toggleButtonStyle = 'padding:3px 12px;border:none;border-radius:3px;cursor:pointer;font-size:12px;font-family:inherit;background:transparent;color:#bcd7ee;';
        const seg = document.createElement('span');
        seg.style.cssText = 'display:flex;background:#15537f;border-radius:4px;padding:2px;';
        const segBtns = {};
        [[VIEW_TREND, '趨勢'], [VIEW_TABLE, '表格'], [VIEW_INTERPRET, '判讀']].forEach(([v, label]) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = toggleButtonStyle;
            b.onclick = () => { if (texts[v]) apply(v); };
            segBtns[v] = b;
            seg.appendChild(b);
        });

        const controls = document.createElement('span');
        controls.style.cssText = 'display:flex;align-items:center;gap:12px;';
        const outputSeg = document.createElement('span');
        outputSeg.style.cssText = 'display:flex;background:#15537f;border-radius:4px;padding:2px;';
        const outputBtns = {};
        [[OUTPUT_COMPACT, '緊湊'], [OUTPUT_SPACIOUS, '寬鬆']].forEach(([spacing, label]) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = toggleButtonStyle;
            b.onclick = () => {
                if (spacing === output) return;
                setOutputPref(spacing);
                run();
            };
            outputBtns[spacing] = b;
            outputSeg.appendChild(b);
        });
        controls.appendChild(outputSeg);
        controls.appendChild(seg);

        header.appendChild(title);
        header.appendChild(controls);

        const content = document.createElement('div');
        content.id = 'lab-summary-text';

        // 兩種呈現共用等寬字型，約 64 字後換行。
        function apply(v) {
            view = v;
            setViewPref(v);
            box.style.width = 'min(64ch,calc(100vw - 40px))';
            content.style.cssText = [
                'padding:10px 14px', 'background:#f7f7f7',
                'max-height:70vh', 'overflow:auto',
                'font-family:Consolas,"Courier New",monospace',
                'font-size:12.5px', 'line-height:1.5',
                'white-space:pre-wrap', 'overflow-wrap:anywhere',
                'tab-size:4',
            ].join(';');
            content.textContent = texts[v];
            Object.entries(segBtns).forEach(([k, b]) => {
                const on = k === v;
                b.style.background = on ? '#fff' : 'transparent';
                b.style.color = on ? '#1a6fa8' : '#bcd7ee';
                b.disabled = !texts[k];
                b.style.cursor = texts[k] ? 'pointer' : 'not-allowed';
            });
            Object.entries(outputBtns).forEach(([k, b]) => {
                const on = k === output;
                b.style.background = on ? '#fff' : 'transparent';
                b.style.color = on ? '#1a6fa8' : '#bcd7ee';
            });
        }

        const toolbar = document.createElement('div');
        toolbar.style.cssText = 'padding:6px 12px 10px;background:#f7f7f7;display:flex;gap:8px;';

        const copyBtn = document.createElement('button');
        copyBtn.textContent = '複製';
        copyBtn.style.cssText = 'padding:3px 14px;border:1px solid #ccc;border-radius:4px;cursor:pointer;background:#fff;font-size:12px;';
        copyBtn.onclick = () => {
            navigator.clipboard.writeText(texts[view]).then(
                () => { copyBtn.textContent = '已複製 ✓'; setTimeout(() => copyBtn.textContent = '複製', 1500); },
                () => { copyBtn.textContent = '複製失敗'; }
            );
        };

        const closeBtn = document.createElement('button');
        closeBtn.textContent = '關閉';
        closeBtn.style.cssText = 'padding:3px 14px;border:1px solid #ccc;border-radius:4px;cursor:pointer;background:#fff;font-size:12px;';
        closeBtn.onclick = () => box.remove();

        toolbar.appendChild(copyBtn);
        toolbar.appendChild(closeBtn);
        box.appendChild(header);
        box.appendChild(content);
        box.appendChild(toolbar);
        apply(view);
        document.body.appendChild(box);
    }

    function addButton() {
        if (!document.body) { setTimeout(addButton, 100); return; }

        const btn = document.createElement('button');
        btn.id = 'lab-summary-btn';
        btn.textContent = '整理檢驗';
        btn.style.cssText = [
            'position:fixed', 'bottom:45px', 'right:60px', 'z-index:999999',
            'padding:6px 14px', 'background:#e67e22', 'color:#fff',
            'border:none', 'border-radius:4px', 'cursor:pointer',
            'font-family:sans-serif', 'font-weight:bold', 'font-size:13px',
        ].join(';');
        btn.onclick = run;
        document.body.appendChild(btn);
    }

    // 進入點：被 data-helper 帶 ntuh_token 開頁 → worker；否則原本「整理檢驗」按鈕
    const _labToken = new URLSearchParams(location.search).get('ntuh_token');
    if (_labToken) {
        runReportWorker(_labToken);
    } else {
        addButton();
    }
})();
