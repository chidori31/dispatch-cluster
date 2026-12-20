@echo off
cd /d "%~dp0"
node -e "if (+process.versions.node.split('.')[0] < 24) process.exit(1)" || goto missing
if not exist worker.json (
echo Download worker.json from TITAN and put it next to Nomad.cmd.
pause
exit /b
)
node worker.mjs
pause
exit /b
:missing
echo Install Node.js LTS 24 or newer from https://nodejs.org/
pause
