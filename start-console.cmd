@echo off
rem 启动天网（浏览器访问 http://127.0.0.1:8765）
cd /d "%~dp0"
"D:\NVM\nvm\v22.23.4\node.exe" server.js
pause
