==================================================
NTUH-helper（免裝 Tampermonkey / DevTools Overrides 版）使用說明
==================================================

【一、首次設定（約 1 分鐘，只需做一次）】

1. 準備資料夾
   - 將此資料夾（Windows：`portal.bat`、`update.bat`；macOS：`portal.command`、`update.sh`）
     放到固定位置（例如 `文件/HIS_Auto`），之後不要任意搬移。

2. 啟動專用瀏覽器（自動建置 Overrides）
   - Windows：雙擊 `portal.bat`（可建立桌面捷徑）。
   - macOS：首次於終端機執行 `chmod +x portal.command update.sh`，之後雙擊 `portal.command`。
   - 首次執行會自動建立 `Overrides` 資料夾，並於本機組裝最新管理器後開啟獨立 Chrome 視窗與 DevTools。
   - 使用期間請保持 DevTools 開啟（可切為獨立視窗並縮到最小放在背景）。

3. 綁定 Local Overrides（只需做一次）
   - 在 DevTools 上方切到「Sources」→ 左側「Overrides」。
   - 點「+ Select folder for overrides」，選擇此資料夾內的 `Overrides`。
   - 瀏覽器上方跳出權限提示時點「允許（Allow）」，並確認「Enable Local Overrides」已打勾。

4. 設定 Snippet 管理器（只需做一次）
   - 登入 HIS 進入任一住院／門診頁面，右下角會自動跳出「🧩 Snippet 管理器」。
   - 勾選想使用的腳本，並勾選最下方三個選項：
     [v] 僅執行符合目前網址的腳本（依 @match）
     [v] 開頁自動執行（僅在自動注入時有效，如 Local Overrides）
     [v] 記住目前設定，最小化管理器視窗
   - 之後重載會自動執行且縮成左下角的小「🧩」按鈕（點擊可隨時展開）。

5. 允許彈出視窗
   - 若瀏覽器網址列提示阻擋彈出視窗，請對院內網域選擇「一律允許彈出視窗」。

【二、日後更新】

- 每次啟動 `portal.bat`／`portal.command` 會自動檢查更新；亦可手動執行 `update.bat`／`bash update.sh`。
- 更新不會遺失原本勾選的腳本設定。
