@echo off
setlocal EnableExtensions
REM ============================================================
REM  Stop the Procurement DB service started by start-*.bat
REM  Tries the in-app safe shutdown first (localhost only),
REM  then force-kills whatever still listens on the port.
REM ============================================================

set "PORT=5000"
set "URL=http://localhost:%PORT%/"

echo Stopping Procurement DB service on port %PORT% ...

curl -s -o nul -m 3 -X POST "%URL%api/shutdown" >nul 2>&1
ping -n 3 127.0.0.1 >nul

for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr ":%PORT%" ^| findstr "LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
)

curl -s -o nul -m 2 "%URL%" >nul 2>&1
if errorlevel 1 (
  echo [OK] Service stopped.
) else (
  echo [WARN] Port %PORT% still answers. Try again or close the pythonw.exe process manually.
)
ping -n 3 127.0.0.1 >nul
exit /b 0
