@echo off
title Gastro IQ - comprobar conexion
cd /d "%~dp0"
node gastro-worker.mjs --prueba
pause
