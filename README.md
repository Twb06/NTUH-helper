# Hospital-helper

醫院自動化助手工具集，協助行政與病歷作業自動化。

> 📖 **[互動式安裝教學](https://daniel0128-tw.github.io/ntuh-helper-docs/tutorial.html)**｜三種使用方式擇一 👉 [比較表](#-三種安裝方式擇一即可)｜開發者請看 [CONTRIBUTING.md](./CONTRIBUTING.md)

## 專案內容

### 呈現資料型

從頁面擷取資料並整理成易讀格式。

| 腳本 | 說明 | 適用範圍 | 使用方式 | 安裝連結 |
|------|------|----------|----------|----------|
| `chart-medication` | 藥歷圖整理用藥為「商品名 起日-迄日」，區分進行中／已停用並標示療程天數 | 通用 | 藥歷圖頁右上角「整理藥物」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/chart-medication.user.js) |
| `prescription-viewer` | 處方頁整理目前用藥（劑量、頻率、途徑、開始日），院內／自備藥分組，方便檢視與複製 | 通用 | 處方頁右上角「整理處方」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/prescription-viewer.user.js) |
| `lab-summary` | 檢驗報告自動分類並顯示趨勢，可切換趨勢／表格；支援 Culture／PCR、CSF、PCT 與抗藥性標註 | 通用 | 報告頁右下角「整理檢驗」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/lab-summary.user.js) |
| `morning-briefing` | 新分頁產生全病房「昨夜狀態」總覽：生命徵象、給氧／尿量、抗生素與管路天數、新報告、昨夜新醫囑 | 通用 | 病房列表「晨間簡報」（前一日 17:00 起，週一回溯到週五） | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/morning-briefing.user.js) |
| `rounds-sheet` | 產生可編輯、可列印的 A4 查房單（一頁 11 位），自動帶入病人資料、預出院日與 CR／VS，手填內容自動暫存 | 通用 | 病房列表「查房單」→ 填寫後「列印」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/rounds-sheet.user.js) |
| `consult-oph` | 照會頁直接抓眼科 VA／IOP、EMR（門診、手術、住院、歷史照會、過敏史）與 Progress Note，一鍵帶入照會欄位 | OPH | 照會紀錄頁右下角「🐵 照會眼鏡猴」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/consult-oph.user.js) |

### 自動執行型

自動完成重複性行政操作。

| 腳本 | 說明 | 適用範圍 | 使用方式 | 安裝連結 |
|------|------|----------|----------|----------|
| `NTUH-diagcertificate-filler` | 讀取病歷與手術同意書，自動填寫診斷書囑言（支援西元／民國年），填入後不自動暫存 | 通用 | 診斷書頁右下角 📋 → 確認資料 →「自動填入囑言」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/NTUH-diagcertificate-filler.user.js) |
| `op-automation` | 批次執行估、當、同（同＝自動綁手術＋麻醉同意書），可依多位主治醫師或手術房執行 | 通用 | 手術排程頁右下角「批次執行 估・當・同」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/op-automation.user.js) |
| `uro-performance` | 上傳刀表 CSV，自動填入主治醫師與 R 績效 | 泌尿科 | 績效頁右下角「績」→ 上傳 CSV →「開始全自動」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/uro-performance.user.js) |
| `zero-performance` | 一鍵把指定員編以 0% 掛進當前病人的 R | 通用 | 績效頁右下角「0%」→ 輸入員編 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/zero-performance.user.js) |
| `weekend-progress` | 全病房批次處理假日病程：週五預寫草稿、當日確認送出、複製最新 progress | 通用（預寫為復健科流程） | 病房列表「週末病程」→ 選模式 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/weekend-progress.user.js) |
| `login-helper` | 驗證碼辨識＋帳號記憶，點已記住的帳號即登入 | 通用 | Portal 登入頁（Login.aspx） | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/login-helper.user.js) |
| `patient-sync-disable` | 停用 Portal 原生 PatientSync，各分頁保留各自的病人 | 台大／新竹 Portal | 安裝後重新載入分頁即生效 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/patient-sync-disable.user.js) |
| `notify-record-tab` | 照會紀錄的「查」連結與 popup 按鈕改以新分頁開啟正確頁面 | 通用 | 安裝後自動生效 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/notify-record-tab.user.js) |
| `today-consultation-query` | 一鍵查今日照會（00:00–07:59 查昨天至今天），可每 5 分鐘監控新照會並桌面通知 | 通用 | `QueryNotifyRecordByDr.aspx`「今日照會查詢」／「照會通知」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/today-consultation-query.user.js) |
| `pacs-downloader` | PACS Web1／Web2 整個檢查打包成 ZIP 下載，自動選擇下載策略 | 通用 | PACS 檢查頁右下角 📦 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/pacs-downloader.user.js) |

### Note 撰寫相關

從筆記或病歷資料自動填入對應欄位。通用版**需要特殊的筆記格式**。

| 腳本 | 說明 | 適用範圍 | 使用方式 | 安裝連結 |
|------|------|----------|----------|----------|
| `admission-note-filler` | 從筆記填入入院紀錄各欄並帶入檢驗。格式見 [Admission Note 模板與規則](./scripts/template/admission-note-template.md) | 通用 | 入院紀錄頁右下角 🏥 → 貼筆記 →「填入入院紀錄」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/admission-note-filler.user.js) |
| `admission-note-filler-oph` | 眼科入院紀錄：擷取 VA／IOP、門診、手術、照會、眼藥水等資料，以可自訂模板填入 | OPH | 入院紀錄頁右下角「🐵 入摘眼鏡猴」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/admission-note-filler-oph.user.js) |
| `discharge-note-filler` | 從筆記填入出院病摘各欄並帶入檢驗。格式見 [Primary Note 格式範本](./scripts/template/primary-note-format.md)；眼科建議用 OPH 版 | 通用 | 出院病摘頁右下角 📄 → 貼筆記 →「填入出院病摘」 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/discharge-note-filler.user.js) |
| `discharge-note-filler-oph` | 眼科一鍵出摘（免貼筆記）：預填欄位、Ditto 入院紀錄、病程 Assessment、R／VS 員編、檢驗與出院預設值；可與通用版並存 | OPH | 出院病摘頁右下角 📄 → 雙擊「自動填入」（會重載數次，勿中途點擊） | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/discharge-note-filler-oph.user.js) |
| `progress-note-filler` | 從 Primary note 一鍵填入 Progress／Weekly Summary／Duty Note，附病人資料面板與交班單 Excel 匯出。格式見 [Primary Note 格式範本](./scripts/template/primary-note-format.md) | 通用 | 病程紀錄頁右下角 📋 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/progress-note-filler.user.js) |
| `progress-note-data-helper` | `progress-note-filler` 的背景資料抓取引擎，需搭配使用 | 通用 | 無按鈕；filler 點「抓取全部data」時自動執行 | [安裝](https://www.tampermonkey.net/script_installation.php#url=https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/progress-note-data-helper.user.js) |

## Bookmarklets

安裝：點表格的 raw 連結複製全部內容 → 書籤列右鍵「新增書籤」→ 網址欄貼上 → 儲存。

| 書籤 | 說明 | 適用範圍 | 使用頁面 | 原始碼 |
|------|------|----------|----------|--------|
| `chart-medication` | 整理抗生素用藥為「商品名 起日-迄日」，區分進行中／已停用並標示療程天數 | 通用 | Portal 藥歷圖（Chart.aspx） | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/chart-medication.js) |
| `goto-nursing-handover` | 新分頁開啟該病人的「護理交班」 | 通用 | Portal 病人專屬頁面（TPR、病程、處方、診療等） | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/goto-nursing-handover.js) |
| `goto-nursing-notes` | 新分頁開啟該病人的「護理紀錄」 | 通用 | Portal 病人專屬頁面（TPR、病程、處方、診療等） | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/goto-nursing-notes.js) |
| `goto-emergency` | 新分頁開啟「急診」頁面 | 通用 | Portal 任一網域 | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/goto-emergency.js) |
| `goto-emr-from-er` | 從急診頁面取得 Session 與 PersonID，新分頁開啟電子病歷 | 通用 | 台大急診系統病人頁面 | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/goto-emr-from-er.js) |
| `renew-orders` | 勾選全部 orders，隔離部分自動選「繼續隔離」 | 通用 | Portal renew 頁面 | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/renew-orders.js) |
| `login-express` | 首次輸入帳密後保存雜湊密碼，之後自動辨識驗證碼登入；驗證碼欄輸入 `remove` 再執行可清除 | 通用 | Portal 登入頁面（Login.aspx） | [raw](https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/bookmarklets/login-express.js) |

## 🧩 三種安裝方式（擇一即可）

三種都是同一套腳本，依環境選**一種**：

| | 方法一：Tampermonkey | 方法二：DevTools Snippet | 方法三：Local Overrides |
|---|---|---|---|
| **適合環境** | **個人電腦**（可裝擴充功能） | **醫院／受管理環境**（無法裝擴充） | 醫院環境，但**不想每次手動執行** |
| 需要什麼 | Tampermonkey（Chrome／Firefox／Edge／Safari） | Chromium 系瀏覽器內建 DevTools | DevTools ＋ 一個本機資料夾 |
| 每次開新分頁 | ✅ 全自動（支援自動更新） | ❌ **須手動執行一次**（DevTools 需開著） | ✅ 開頁自動執行 |
| 跨網域功能 | ✅ 完整 | ❌ 被 CORS 阻擋 | ❌ 被 CORS 阻擋 |
| 設定難度 | ★ | ★★ | ★★★★ |

> DevTools 單檔已內含 `GM_*` 相容層（`localStorage` 存值、`window.open` 開分頁、`fetch` 請求），唯跨來源請求受 CORS 限制，見 [跨來源功能限制](#跨來源功能限制)。

## 方法一：Tampermonkey（建議：個人電腦）

### 安裝指南

1. 至 [tampermonkey.net](https://www.tampermonkey.net/) 安裝對應瀏覽器的擴充功能，並把圖示釘選在工具列
2. 點上方表格的「安裝」連結 → 確認頁按 **Install**（或於儀表板 **Utilities → Import from URL** 貼上連結 → **Install**）
3. 儀表板 **Installed Userscripts** 出現該腳本且開關為綠色即完成；腳本在頁面生效時圖示會顯示紅色數字

## 方法二：DevTools Snippet（醫院／受管理環境）

1. 目標頁面按 **F12** → **Sources → Snippets**（左側 `>>` 可展開）
2. **＋ New snippet**，貼上下表對應的 `{script-name}.devtools.js` 全部內容
3. 之後在該頁點選 snippet → **Ctrl + Enter** 執行

> 每次開新分頁、重新整理或換頁都要再執行一次（snippet 內容會保存，不必重貼）。要一次管理多支腳本用 [Snippet 管理器](#snippet-管理器整合所有單檔)；要開頁自動執行改用方法三。

### 單檔清單（`devtools-latest` Release）

<!-- DEVTOOLS-SYNC:START -->
> 以下連結指向 [`devtools-latest` Release](https://github.com/Twb06/NTUH-helper/releases/tag/devtools-latest)（對應 `main` 分支，共 24 支、合計約 4682.5 KB）。

| 單檔 | 大小 | 跨來源限制 |
|---|---|---|
| [`admission-note-filler.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/admission-note-filler.devtools.js) | 21.7 KB | — |
| [`chart-medication.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/chart-medication.devtools.js) | 25.8 KB | — |
| [`consult-oph.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/consult-oph.devtools.js) | 1697.2 KB | ⚠ ehisaw.ntuh.gov.tw, hchehisaw.ntuh.gov.tw |
| [`discharge-note-filler-oph.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/discharge-note-filler-oph.devtools.js) | 117.4 KB | — |
| [`discharge-note-filler.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/discharge-note-filler.devtools.js) | 21.5 KB | — |
| [`lab-summary.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/lab-summary.devtools.js) | 118.8 KB | — |
| [`login-helper.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/login-helper.devtools.js) | 30.3 KB | — |
| [`login-ocr.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/login-ocr.devtools.js) | 30.3 KB | — |
| [`morning-briefing.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/morning-briefing.devtools.js) | 121.3 KB | — |
| [`notify-record-tab.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/notify-record-tab.devtools.js) | 7.6 KB | — |
| [`NTUH-diagcertificate-filler.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/NTUH-diagcertificate-filler.devtools.js) | 1520.3 KB | ⚠ hchihisaw.ntuh.gov.tw, ihisaw.ntuh.gov.tw |
| [`op-automation.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/op-automation.devtools.js) | 70.7 KB | — |
| [`pacs-downloader.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/pacs-downloader.devtools.js) | 55.1 KB | ⚠ * |
| [`patient-sync-disable.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/patient-sync-disable.devtools.js) | 7.4 KB | — |
| [`prescription-viewer.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/prescription-viewer.devtools.js) | 18.3 KB | — |
| [`procedure-note-filler.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/procedure-note-filler.devtools.js) | 123 KB | — |
| [`progress-note-data-helper.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/progress-note-data-helper.devtools.js) | 99.4 KB | — |
| [`progress-note-filler.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/progress-note-filler.devtools.js) | 197 KB | — |
| [`rehab-forms.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/rehab-forms.devtools.js) | 32.4 KB | ⚠ eformaw.ntuh.gov.tw, hchhisaw.ntuh.gov.tw |
| [`rounds-sheet.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/rounds-sheet.devtools.js) | 199.2 KB | — |
| [`today-consultation-query.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/today-consultation-query.devtools.js) | 16.6 KB | — |
| [`uro-performance.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/uro-performance.devtools.js) | 42 KB | — |
| [`weekend-progress.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/weekend-progress.devtools.js) | 85.7 KB | ⚠ ehisaw.ntuh.gov.tw |
| [`zero-performance.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/zero-performance.devtools.js) | 23.5 KB | — |
<!-- DEVTOOLS-SYNC:END -->

### 跨來源功能限制

下列腳本的跨來源功能在 DevTools 模式會被 CORS 阻擋（腳本會跳過並提示），需要時請改用 Tampermonkey：

| 腳本 | 受影響功能 | 其餘功能 |
|---|---|---|
| `consult-oph` | 抓取急診（`ehisaw`／`hchehisaw`）病歷與 Progress Note | 門診、住院、VA／IOP、照會照常 |
| `NTUH-diagcertificate-filler` | 查詢手術同意書（`ihisaw`／`hchihisaw`）與解析 PDF 參考病名 | 術名仍可由手術排程表帶入 |
| `pacs-downloader` | 跨網域影像／原生 ZIP 下載 | 同源下載與 Viewer／Canvas 備援照常 |
| `rehab-forms` | 擷取復健治療師電子表單（`eformaw`） | 核心即跨站抓取，建議用 Tampermonkey |
| `weekend-progress` | 背景抓取 `ehisaw` 主治班表 | 手動開過排班頁後其餘功能照常 |

### Snippet 管理器（整合所有單檔）

[`_manager.devtools.js`](https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/_manager.devtools.js) 把全部單檔打包成一支，提供浮動面板（設定存於該網域 `localStorage`）：

- 個別或批次啟用／停用、執行腳本；預設**只執行符合目前網址 `@match` 的腳本**
- **開頁自動執行**（僅方法三的自動注入情境有效）、**最小化管理器視窗**（縮成左下角 `🧩`）
- 同源彈窗（如 `DWHistoricalLabReport.aspx`）自動注入符合 `@match` 的腳本

> 只用一兩支時，直接貼個別單檔即可（檔案較小）。

## 方法三：DevTools Local Overrides（設定一次、開頁自動執行）

用 Local Overrides 把 `_manager.devtools.js` 附加到站台共用腳本，勾選「開頁自動執行」即可免擴充自動執行。

### 一鍵啟動腳本（建議）

[`tools/his-auto/`](./tools/his-auto/) 會在本機自動抓院內 `mainmenu.js`、合併最新管理器並建立 `Overrides/`，每次啟動自動檢查更新。下載到固定資料夾後依 [`readme.txt`](./tools/his-auto/readme.txt) 操作：

- **Windows**：[`portal.bat`](./tools/his-auto/portal.bat)＋[`update.bat`](./tools/his-auto/update.bat)，雙擊 `portal.bat`
- **macOS**：[`portal.command`](./tools/his-auto/portal.command)＋[`update.sh`](./tools/his-auto/update.sh)，先 `chmod +x portal.command update.sh` 再雙擊 `portal.command`
- **首次綁定**：DevTools **Sources → Overrides → Select folder for overrides** 選同目錄的 `Overrides`、允許權限並勾 **Enable Local Overrides**；登入後在管理器勾選腳本與下方三個選項

### 手動設定

1. 建立本機資料夾（如 `C:\ntuh-overrides`），在目標網站 **F12 → Sources → Overrides** 選取並允許，勾 **Enable Local Overrides**
2. **Sources → Page** 找到各頁共用的 JS（如 `hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js`）→ 右鍵 **Save for overrides**
3. 在覆寫檔尾端貼上 `_manager.devtools.js`（保留原程式碼）並存檔
4. 重新載入，在管理器勾選腳本與「僅執行符合目前網址的腳本」「開頁自動執行」「記住目前設定，最小化管理器視窗」

### 注意事項

- **DevTools 需保持開啟**（可獨立視窗縮小），關閉即暫停覆寫
- **各網域分別設定**（`ihisaw` 可在覆寫檔用 `<script>` 載入 `hisaw` 的覆寫腳本，避免重複維護）
- 設定只存在本機瀏覽器 profile；院方改了被覆寫的檔名需重新選檔
- 跨來源限制同方法二；使用前請確認符合院內資訊安全規範

## 授權

© NTUH 內部使用
