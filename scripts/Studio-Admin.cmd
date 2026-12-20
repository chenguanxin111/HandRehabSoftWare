@echo off
setlocal
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $c=Import-Clixml -LiteralPath (Join-Path $env:LOCALAPPDATA 'HandRehab\studio_admin.xml'); Write-Host 'Studio account:' $c.UserName; Write-Host 'Password:' $c.GetNetworkCredential().Password; Write-Host 'Save this password privately. Close the window to disconnect.'"
if errorlevel 1 (
  echo No credential available for this Windows account.
  pause
  exit /b 1
)
call "%~dp0Start-AgentStudio.cmd"
