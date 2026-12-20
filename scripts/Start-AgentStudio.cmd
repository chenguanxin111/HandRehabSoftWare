@echo off
setlocal
cd /d "%~dp0.."
echo Keep this window open to use the cloud console. Press Ctrl+C to close.
echo http://127.0.0.1:18090/studio/
ssh -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -N -L 127.0.0.1:18090:127.0.0.1:8090 tencent
if errorlevel 1 pause
