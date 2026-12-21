@echo off
setlocal
cd /d "%~dp0"
title Greene St 360 Viewer (close this window to stop the server)
where python >nul 2>nul && (python serve.py & goto :eof)
where py >nul 2>nul && (py -3 serve.py & goto :eof)
echo Python not found - trying PowerShell fallback...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_viewer.ps1"
