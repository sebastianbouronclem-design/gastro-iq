@echo off
title Gastro IQ - prueba del 3D real
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
echo Reconstruyendo las fotos de prueba-platano\fotos (RealityScan si esta instalado; si no, COLMAP)...
echo.
node gastro-worker.mjs --probar-real --carpeta=prueba-platano
echo.
pause
