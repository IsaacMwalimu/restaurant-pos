@echo off
title Restaurant POS
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed. Download it from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)

if not exist node_modules\express (
  echo Installing dependencies, please wait...
  call npm install --omit=dev
  if errorlevel 1 (
    echo.
    echo   Installing dependencies failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

rem The server opens the browser itself once it is ready (--open).
set OPEN=--open
:run
node --disable-warning=ExperimentalWarning server.js %OPEN%
rem Exit code 75 means "restart me" (used after restoring a backup).
if %errorlevel%==75 (
  echo.
  echo   Restarting the POS...
  set OPEN=
  goto run
)

echo.
echo   The POS server has stopped.
pause
