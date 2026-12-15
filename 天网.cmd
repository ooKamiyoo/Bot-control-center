@echo off
chcp 65001 >nul
title 天网
cd /d "%~dp0"
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo [天网] 未找到 Electron 运行时，请先在当前目录执行: npm install
  pause
  exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0electron\main.js"
exit /b 0
