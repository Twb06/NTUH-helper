@echo off
chcp 65001 >nul

REM 啟動時自動初始化 Overrides 並從 GitHub Release 檢查更新（離線或失敗時沿用本地版）
call "%~dp0update.bat" --quiet

set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" (
    echo 找不到 Google Chrome，請確認已安裝 Chrome。
    pause
    exit /b 1
)

start "" "%CHROME%" --user-data-dir="%~dp0Profile" --auto-open-devtools-for-tabs "https://portal.ntuh.gov.tw/"
