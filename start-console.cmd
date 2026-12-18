@echo off
rem 启动天网（控制台模式）：后台拉起服务并用带令牌的地址打开浏览器
rem 令牌保存在同目录 .api-token；后续直接访问 http://127.0.0.1:8765 需已持有 Cookie，否则接口返回 unauthorized
cd /d "%~dp0"
start "天网服务" /min "D:\NVM\nvm\v22.23.4\node.exe" server.js
timeout /t 1 /nobreak >nul
powershell -NoProfile -Command "if (Test-Path '.api-token') { Start-Process ('http://127.0.0.1:8765/?token=' + ((Get-Content '.api-token' -Raw).Trim())) } else { Start-Process 'http://127.0.0.1:8765' }"
