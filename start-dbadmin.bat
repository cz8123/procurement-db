@echo off
setlocal EnableExtensions
REM ============================================================
REM  Procurement DB Admin launcher (background mode)
REM  Starts Flask with pythonw.exe so no console window stays open.
REM  This launcher window closes itself once the service answers.
REM  Stop the service: run stop-service.bat
REM  Set BROWSER=0 to disable auto-opening the browser.
REM ============================================================

set "APP=%~dp0app.py"
set "PORT=5000"
set "URL=http://localhost:%PORT%/"
set "LOGDIR=%~dp0logs"
set "LOG=%LOGDIR%\service.log"

if not exist "%APP%" (
  echo [ERROR] app.py not found: %APP%
  pause
  exit /b 1
)

if not exist "%LOGDIR%" mkdir "%LOGDIR%" >nul 2>&1
REM ---- Rotate the log once it grows past ~5 MB ----
for %%A in ("%LOG%") do if %%~zA GTR 5242880 move /y "%LOG%" "%LOGDIR%\service.log.1" >nul 2>&1

REM ---- Already running? Just open the page and leave ----
curl -s -o nul -m 1 "%URL%" >nul 2>&1
if not errorlevel 1 (
  echo [INFO] Service already running on port %PORT%. Opening %URL%
  start "" "%URL%"
  ping -n 2 127.0.0.1 >nul
  exit /b 0
)

REM ---- Locate a Python that has Flask ----
set "PY="
if exist "%~dp0.venv\Scripts\python.exe" (
  "%~dp0.venv\Scripts\python.exe" -c "import flask" >nul 2>&1 && set "PY=%~dp0.venv\Scripts\python.exe"
)
if not defined PY if exist "%USERPROFILE%\.workbuddy\binaries\python\envs\procurement\Scripts\python.exe" (
  "%USERPROFILE%\.workbuddy\binaries\python\envs\procurement\Scripts\python.exe" -c "import flask" >nul 2>&1 && set "PY=%USERPROFILE%\.workbuddy\binaries\python\envs\procurement\Scripts\python.exe"
)
if not defined PY (
  for /f "delims=" %%i in ('where python 2^>nul') do (
    if not defined PY (
      "%%i" -c "import flask" >nul 2>&1 && set "PY=%%i"
    )
  )
)
if not defined PY (
  echo [ERROR] No Python with Flask found. Set it up with:
  echo   python -m venv .venv
  echo   .venv\Scripts\python.exe -m pip install flask openpyxl
  pause
  exit /b 1
)

REM ---- Prefer pythonw.exe (GUI subsystem, no console window) ----
set "PYW=%PY:python.exe=pythonw.exe%"
set "HIDDEN=1"
if not exist "%PYW%" (
  set "PYW=%PY%"
  set "HIDDEN=0"
)

echo [INFO] Python: %PY%
echo Starting Procurement DB Admin at %URL% ...
cd /d "%~dp0"
set "PYTHONUNBUFFERED=1"

if "%HIDDEN%"=="1" (
  start "" /b "%PYW%" "%APP%" >> "%LOG%" 2>&1
) else (
  echo [WARN] pythonw.exe not found, starting minimized instead.
  start "" /min "%PY%" "%APP%" >> "%LOG%" 2>&1
)

REM ---- Wait until the port answers (max ~20s) ----
set "OK="
for /l %%i in (1,1,30) do (
  if not defined OK (
    curl -s -o nul -m 1 "%URL%" >nul 2>&1
    if not errorlevel 1 (set "OK=1") else (ping -n 2 -w 300 127.0.0.1 >nul)
  )
)

if defined OK (
  echo [OK] Service is running in background: %URL%
  echo      This window closes automatically. No console window will stay open.
  echo      Stop it later: click the Stop button in the admin page.
  echo      Log: %LOG%
  ping -n 2 127.0.0.1 >nul
  exit /b 0
)

echo [ERROR] Service did not answer on port %PORT% within 20 seconds.
echo         Last lines of the log:
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Test-Path '%LOG%') { Get-Content -Tail 20 '%LOG%' }" 2>nul
echo.
echo Full log: %LOG%
pause
exit /b 1
