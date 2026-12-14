@echo off
chcp 65001 >nul

if not exist "%~dp0update.bat" (
    curl.exe -fsSL --connect-timeout 3 --max-time 10 "https://github.com/Twb06/NTUH-helper/raw/refs/heads/main/tools/his-auto/update.bat" -o "%~dp0update.bat" 2>nul
)
if exist "%~dp0update.bat" call "%~dp0update.bat" --quiet

set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" (
    echo 找不到 Google Chrome，請確認已安裝 Chrome。
    pause
    exit /b 1
)

start "" "%CHROME%" --user-data-dir="%~dp0Profile" --auto-open-devtools-for-tabs "https://portal.ntuh.gov.tw/"
