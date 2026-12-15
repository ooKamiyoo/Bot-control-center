@echo off
rem 启动天网桌面版（窗口 + 系统托盘）
cd /d "%~dp0"
"%~dp0node_modules\.bin\electron.cmd" "%~dp0electron\main.js"
