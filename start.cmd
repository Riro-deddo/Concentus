@echo off
setlocal
cd /d "%~dp0"
set "runtime=node"
where node >nul 2>&1
if errorlevel 1 set "runtime=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "dist\index.html" (
  echo Download the ready-to-run ZIP from Releases or run npm ci and npm run build.
  pause
  exit /b 1
)
"%runtime%" -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>22 || (major===22 && minor>=12) ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.12+ from https://nodejs.org then try again.
  pause
  exit /b 1
)
"%runtime%" server\index.mjs --open
if errorlevel 1 pause
