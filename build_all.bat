@echo off
set "PATH=C:\Program Files\nodejs;%PATH%"
cd /d "%~dp0\backend"
echo ===== BACKEND BUILD =====
call npm run build
echo BACKEND_BUILD_EXIT=%ERRORLEVEL%

cd /d "%~dp0\frontend"
echo ===== FRONTEND BUILD =====
call npm run build
echo FRONTEND_BUILD_EXIT=%ERRORLEVEL%
