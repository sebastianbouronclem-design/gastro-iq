@echo off
rem Gastro IQ - Motor 3D (app). Lo abre abrir-app.vbs sin ventana negra; el registro queda en app.log.
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
node gastro-worker.mjs --app > app.log 2>&1
