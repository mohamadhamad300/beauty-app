@echo off
cd /d "%~dp0"
set "GIT=C:\Program Files\Git\cmd\git.exe"
echo === Pushing to GitHub (build will start automatically) ===
"%GIT%" add -A
"%GIT%" commit -m "update %date% %time%" || echo Nothing new to commit.
"%GIT%" push origin master
echo.
echo Done. Follow the build here:
echo https://github.com/mohamadhamad300/beauty-app/actions
echo When the green check appears, download artifact app-release and install it on the phone.
pause
