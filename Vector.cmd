@echo off
setlocal
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not exist "node_modules\electron\dist\electron.exe" (
  echo Run npm ci before launching Vector.
  pause
  exit /b 1
)
if not exist "dist\index.html" call npm.cmd run build
if not exist "out\main.js" exit /b 1
start "" ".\node_modules\electron\dist\electron.exe" .
