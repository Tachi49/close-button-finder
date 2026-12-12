@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
call npm test
exit /b %ERRORLEVEL%
