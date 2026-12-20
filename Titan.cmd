@echo off
cd /d "%~dp0"
node -e "if (+process.versions.node.split('.')[0] < 24) process.exit(1)" || goto missing
node server.mjs --open
pause
exit /b
:missing
echo Install Node.js LTS 24 or newer from https://nodejs.org/
pause
