@echo off
set "PATH=C:\Program Files\nodejs;%PATH%"
cd /d "%~dp0\backend"
call npx tsc -p tsconfig.json --noEmit
echo TSC_EXIT=%ERRORLEVEL%
