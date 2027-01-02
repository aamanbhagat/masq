@echo off
setlocal
set "OEM_DIR=%~dp0"
set "LOG_FILE=%OEM_DIR%install.log"

echo [%date% %time%] Starting Masq OEM setup... >> "%LOG_FILE%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%OEM_DIR%install.ps1" >> "%LOG_FILE%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] Masq OEM setup finished with exit code %RC%. >> "%LOG_FILE%"
exit /b 0
