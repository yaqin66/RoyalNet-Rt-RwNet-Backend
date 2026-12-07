@echo off
set "PATH=C:\Program Files\nodejs;%PATH%"
cd /d "%~dp0"

echo ===== BACKEND INSTALL =====
cd backend
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo BACKEND_INSTALL_FAILED
  exit /b 1
)
echo BACKEND_INSTALL_OK

echo ===== FRONTEND INSTALL =====
cd ..\frontend
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo FRONTEND_INSTALL_FAILED
  exit /b 1
)
echo FRONTEND_INSTALL_OK
