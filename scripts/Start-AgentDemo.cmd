@echo off
setlocal
cd /d "%~dp0..\backend"
if not exist ".venv\Scripts\python.exe" (
  echo Backend virtual environment not found.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m scripts.demo_studio
if errorlevel 1 pause
