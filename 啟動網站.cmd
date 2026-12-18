@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || goto failed
set "HOST=127.0.0.1"
set "PORT=3488"
set "WOOL_SECURE=0"
where.exe node.exe >nul 2>&1
if errorlevel 1 goto missing
echo 正在啟動薅分論羊毛，請保留這個視窗。
echo 顯示已啟動後，請使用瀏覽器開啟 http://127.0.0.1:3488/
echo 要停止網站，請按 Ctrl+C。
node server.js
if errorlevel 1 goto failed
exit /b 0

:missing
echo 找不到 Node.js。請安裝 Node.js 24 後重新啟動。
goto wait

:failed
echo 啟動失敗，請查看上方訊息及 README.md。

:wait
pause
exit /b 1
