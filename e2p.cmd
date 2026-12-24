@echo off
setlocal
set "APP_ROOT=%~dp0"
if "%APP_ROOT:~-1%"=="\" set "APP_ROOT=%APP_ROOT:~0,-1%"
if "%EASY2PAPER_ROOT%"=="" set "EASY2PAPER_ROOT=%APP_ROOT%"
node --no-warnings "%APP_ROOT%\dist\cli\e2p.js" %*
