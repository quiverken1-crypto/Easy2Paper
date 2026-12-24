@echo off
chcp 65001 >nul
setlocal
set "APP_ROOT=%~dp0"
if "%APP_ROOT:~-1%"=="\" set "APP_ROOT=%APP_ROOT:~0,-1%"
if exist "%APP_ROOT%\Easy2Paper.exe" (
  start "" "%APP_ROOT%\Easy2Paper.exe"
) else (
  set "EASY2PAPER_ROOT=%APP_ROOT%"
  start "Easy2Paper Server" node --no-warnings "%APP_ROOT%\dist\server\index.js"
  timeout /t 2 >nul
  start "" "http://127.0.0.1:37891"
)
