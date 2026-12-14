@echo off
rem Open the Glow AR desktop face-mesh viewer.
cd /d "%~dp0"
start "" "ml_backend\ml_venv\Scripts\pythonw.exe" "ar_viewer.py" %*
