@echo off
title Gastro IQ - instalar motor 3D
cd /d "%~dp0"
rem Node.js recien instalado: si npm aun no esta en el PATH, se usa su carpeta de instalacion.
where npm >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
where npm >nul 2>nul || (echo No se encuentra Node.js. Instalalo desde https://nodejs.org y vuelve a abrir este archivo. & pause & exit /b 1)
echo Instalando dependencias (solo la primera vez)...
call npm install --omit=dev
if errorlevel 1 (echo. & echo La instalacion fallo. Revisa la conexion a internet y vuelve a intentarlo. & pause & exit /b 1)
if not exist .env copy .env.example .env >nul
echo.
echo Listo. Abre el archivo .env con el Bloc de notas y rellena GASTRO_WORKER_TOKEN y MESHROOM_BATCH.
pause
