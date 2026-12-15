@echo off
title Gastro IQ - prueba del 3D real con COLMAP
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
echo Reconstruyendo las fotos de prueba-platano\fotos con COLMAP...
echo.
node gastro-worker.mjs --probar-real --carpeta=prueba-platano --colmap
echo.
pause
