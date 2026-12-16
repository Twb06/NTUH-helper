@echo off
chcp 65001 >nul
setlocal

set "QUIET=0"
if /I "%~1"=="--quiet" set "QUIET=1"

set "GH_URL=https://github.com/Twb06/NTUH-helper/releases/download/devtools-latest/_manager.devtools.js"
set "HIS_URL=https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js"
set "HIS_DIR=%~dp0Overrides\hisaw.ntuh.gov.tw\WebApplication\scripts"
set "IHIS_DIR=%~dp0Overrides\ihisaw.ntuh.gov.tw\WebApplication\InPatient\scripts"
set "ORIG=%~dp0mainmenu.orig.js"
set "TARGET=%HIS_DIR%\mainmenu.js"
set "IHIS_TARGET=%IHIS_DIR%\mainmenu.js"
set "TMP_MGR=%~dp0_manager.devtools.js.tmp"
set "TMP_ORIG=%~dp0mainmenu.orig.js.tmp"
set "TMP_NL=%~dp0_nl.tmp"

REM 1. 建立 Overrides 目錄結構
if not exist "%HIS_DIR%" mkdir "%HIS_DIR%"
if not exist "%IHIS_DIR%" mkdir "%IHIS_DIR%"

REM 2. 建置 ihisaw 轉載器（不含任何院內原始碼）
if not exist "%IHIS_TARGET%" (
    > "%IHIS_TARGET%" (
        echo (function(^) {
        echo     var s = document.createElement('script'^);
        echo     s.src = 'https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js';
        echo     (document.head ^|^| document.documentElement^).appendChild(s^);
        echo }^)(^);
    )
)

REM 3. 首次執行時於院內端自動抓取原始 mainmenu.js（不需將院內檔案上傳 GitHub）
if not exist "%ORIG%" (
    if "%QUIET%"=="0" echo 正在從院內伺服器抓取原始 mainmenu.js ...
    curl.exe -fsSL --ssl-no-revoke --connect-timeout 3 --max-time 10 "%HIS_URL%" -o "%TMP_ORIG%" 2>nul
    if not errorlevel 1 (
        findstr /I /C:"ShowMenu" /C:"MenuItem" "%TMP_ORIG%" >nul 2>&1
        if not errorlevel 1 (
            move /y "%TMP_ORIG%" "%ORIG%" >nul
        ) else (
            del /f /q "%TMP_ORIG%" >nul 2>&1
        )
    ) else (
        if exist "%TMP_ORIG%" del /f /q "%TMP_ORIG%" >nul 2>&1
    )
)

REM 若無法直接抓取原始檔（例如不在院內或需要登入 Cookie），使用動態載入原檔的後備檔頭
if not exist "%ORIG%" (
    if "%QUIET%"=="0" echo [提示] 無法直接抓取院內 mainmenu.js，改用動態載入後備檔頭。
    > "%ORIG%" (
        echo (function(^) {
        echo     var s = document.createElement('script'^);
        echo     s.src = 'https://hisaw.ntuh.gov.tw/WebApplication/scripts/mainmenu.js?ntuh_orig=1';
        echo     (document.head ^|^| document.documentElement^).appendChild(s^);
        echo }^)(^);
    )
)

REM 4. 從 GitHub Release 下載最新 _manager.devtools.js
if "%QUIET%"=="0" echo 正在從 GitHub 下載最新 _manager.devtools.js ...
curl.exe -fsSL --connect-timeout 3 --max-time 20 "%GH_URL%" -o "%TMP_MGR%" 2>nul
if errorlevel 1 (
    if exist "%TMP_MGR%" del /f /q "%TMP_MGR%" >nul 2>&1
    if "%QUIET%"=="0" (
        echo [提示] 下載失敗（可能無外網、被防火牆阻擋或 Release 尚未建立），維持目前本地版本。
        pause
    )
    exit /b 0
)

findstr /C:"__NTUH_SNIPPET_REGISTRY__" "%TMP_MGR%" >nul 2>&1
if errorlevel 1 (
    del /f /q "%TMP_MGR%" >nul 2>&1
    if "%QUIET%"=="0" (
        echo [警告] 下載內容非有效的管理器腳本，已放棄覆蓋。
        pause
    )
    exit /b 0
)

REM 5. 合併院內原檔 + 換行 + 最新管理器（避免原檔結尾單行註解吃掉管理器首行）
> "%TMP_NL%" echo.
copy /b "%ORIG%"+"%TMP_NL%"+"%TMP_MGR%" "%TARGET%" >nul
del /f /q "%TMP_MGR%" "%TMP_NL%" >nul 2>&1

if "%QUIET%"=="0" (
    echo [完成] 已建立／更新至最新版 Overrides 與 Snippet 管理器！重新整理 HIS 頁面即可生效。
    pause
)
exit /b 0
