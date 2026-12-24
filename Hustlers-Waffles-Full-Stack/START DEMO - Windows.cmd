@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 or later is required. Install it from nodejs.org first.
  pause
  exit /b 1
)
echo Starting Hustlers Waffles demo. No live payments.
echo Customer website: http://localhost:4173/
echo Owner dashboard:  http://localhost:4173/admin
start "" http://localhost:4173/
node --env-file-if-exists=.env.demo server.mjs
pause
