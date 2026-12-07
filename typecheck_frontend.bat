@echo off
set "PATH=C:\Program Files\nodejs;%PATH%"
cd /d "%~dp0\frontend"
call npx tsc -p tsconfig.json --noEmit
echo FE_TSC_EXIT=%ERRORLEVEL%
