@echo off
title Gastro IQ - comprobar conexion
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
node gastro-worker.mjs --prueba
pause
