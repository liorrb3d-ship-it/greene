@echo off
cd /d "%~dp0"
title Greene St 360 Viewer - phone mode
echo Open the "ON YOUR PHONE" address below in your phone browser (same Wi-Fi).
echo If Windows Firewall asks, click "Allow" for Private networks.
where python >nul 2>nul && (python serve.py --lan & goto :eof)
py -3 serve.py --lan
