@echo off
title Gastro IQ - instalar motor 3D
cd /d "%~dp0"
echo Instalando dependencias (solo la primera vez)...
call npm install --omit=dev
if not exist .env copy .env.example .env >nul
echo.
echo Listo. Abre el archivo .env con el Bloc de notas y rellena GASTRO_WORKER_TOKEN y MESHROOM_BATCH.
pause
