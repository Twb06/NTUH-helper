# 貢獻指南

歡迎提交新腳本或修正。使用方式與安裝說明見 [README](./README.md)。

## 開發流程

先在 GitHub 上 **Fork** 本 repo，然後：

```bash
git clone https://github.com/<你的帳號>/NTUH-helper.git
cd NTUH-helper
git remote add upstream https://github.com/Twb06/NTUH-helper.git
git fetch upstream && git merge upstream/main     # 開發前先同步
git checkout -b feature/your-script-name          # 修正用 fix/…、文件用 docs/…
```

完成後推送分支並向原 repo 發 Pull Request，說明用途、適用頁面與測試方式，並**同步更新 README「專案內容」表格**（說明一句話、使用方式寫到「在哪裡點什麼」即可）。

## 撰寫規範

- 腳本放 `scripts/{script-name}.user.js`；共用模組放 `scripts/lib/`，以 `@require` 複用（如 `ntuh-asmx.js`、`ntuh-fetch.js`、`ntuh-emr.js`、`oph-clinical.js`、`lab-rules.js`、`news2.js`、`weight.js`、`handover-sheet.js`）
- 從 [開發模板 `template.user.js`](./scripts/template/template.user.js) 開始；metadata 必須有以下兩行（CI 會檢查），Tampermonkey 才能自動更新：
  ```js
  // @updateURL   https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/{script-name}.user.js
  // @downloadURL https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/scripts/{script-name}.user.js
  ```
- Commit 訊息採 [Conventional Commits](https://www.conventionalcommits.org/)：`feat: 新增門診自動填表腳本`、`fix: 修正診斷書日期格式錯誤`、`docs: 更新安裝說明`

### DevTools 模式相容性

每支腳本都會自動轉成免擴充的 DevTools 單檔，所以**沒有 Tampermonkey 時也要能運作**：

- 可由相容層替代：`GM_getValue/setValue/deleteValue`（→ `localStorage`）、`GM_addValueChangeListener`（→ CustomEvent）、`GM_openInTab`（→ `window.open`）、**同源** `GM_xmlhttpRequest`（→ `fetch`）
- **無法替代**：**跨來源** `GM_xmlhttpRequest`（CORS）、`GM_getResourceText` 的外部資源
- 核心功能不要只依賴跨來源請求；偵測不到能力時**跳過該功能並在畫面提示**，不要靜默失敗（參考 `NTUH-diagcertificate-filler` 的 `triggerConsentScan`）

## CI 與 DevTools 單檔建置

單一 workflow `.github/workflows/build-devtools.yml`（`CI & DevTools Bundles`），push／PR 時自動執行：

| Job | 內容 | 關卡 |
|---|---|---|
| `Lint JS` | `npm run lint`（`scripts/**/*.js`，排除 `scripts/devtools-snippets/`） | ✅ |
| `Policy Checks` | `tools/policy-check.sh`：檢查 `@updateURL`／`@downloadURL` | ✅ |
| `build-devtools` | 測試 → 建置 → 稽核 → 實跑 → 發布 `devtools-latest` Release（僅 `main`），產出 artifact `devtools-snippets` | 需前兩者通過 |
| `build-devtools-ungated` | 關卡失敗時的備援：只建置＋稽核＋實跑，產出 `devtools-snippets-ungated`，**永不發布 Release** | 僅關卡失敗時 |

建置步驟：

```
node tools/test-diagcertificate.js        # 回歸測試（診斷書囑言逐字比對）
node tools/build-devtools-inject.js --all # 重建全部單檔 + manifest.json
node tools/build-snippet-manager.js       # 重建管理器
node tools/audit-snippets.js              # 靜態稽核：語法、殘留 @require、未實作的 GM_*、manifest 一致性
node tools/smoke-devtools.js              # 無頭 Chrome／Edge 逐支實跑，框架層級錯誤判定失敗
→ 不得殘留 // @require、逐檔 node --check
→ 僅 main：gh release --clobber 覆蓋 devtools-latest（不進 git 歷史）
```

- 觸發路徑 `**/*.js`（排除 `scripts/devtools-snippets/**`），有 `concurrency` 排隊保護；CI 不會 commit 回 `main`
- 實跑用內建 mock 頁面，只證明框架／相容層不會爆；院內頁面語意無法在 CI 驗證。可用真實頁面存檔提高擬真度：
  ```bash
  node tools/smoke-devtools.js --fixture tools/fixtures/his-op-schedule.html --only diagcertificate
  ```

### 本地建置

```bash
npm run build:devtools                                   # 單檔 + 管理器 + 同步 README 單檔清單
node tools/build-devtools-inject.js scripts/foo.user.js  # 只建單一腳本
node tools/sync-readme-devtools.js --check               # 檢查 README 單檔清單是否與 manifest.json 同步
```

### 注意

- **不要手動編輯或 commit `scripts/devtools-snippets/`**：產物不進 git，一律從 `scripts/*.user.js` 改；PR 也不必附單檔
- README 的單檔清單（`DEVTOOLS-SYNC` 標記之間）由 `tools/sync-readme-devtools.js` 產生，不要手改
- 相關檔案：`tools/devtools-shim.js`（GM_* 相容層）、`tools/build-devtools-inject.js`（建置工具）
