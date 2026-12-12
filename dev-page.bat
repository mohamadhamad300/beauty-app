@echo off
cd /d "%~dp0"
set "PY=python"
if exist "%~dp0ml_backend\ml_venv\Scripts\python.exe" set "PY=%~dp0ml_backend\ml_venv\Scripts\python.exe"
echo Starting Beauty App Dev Dashboard...
start "Beauty Dev Server" "%PY%" dev_server.py
timeout /t 2 /nobreak >nul
start "" http://localhost:8720
echo.
echo Dashboard: http://localhost:8720
echo Keep the "Beauty Dev Server" window open while using the page.
echo Close that window to stop the server.
