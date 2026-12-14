@echo off
title Gastro IQ - prueba del 3D real (COLMAP)
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
echo Reconstruyendo las fotos de prueba-real\fotos con COLMAP (varios minutos)...
echo.
node gastro-worker.mjs --probar-real
echo.
pause
