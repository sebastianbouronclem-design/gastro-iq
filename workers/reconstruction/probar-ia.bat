@echo off
title Gastro IQ - prueba de la IA 3D
cd /d "%~dp0"
echo Probando la IA con una foto de ejemplo (ia\prueba\plato.webp)...
echo.
ia\venv\Scripts\python.exe ia\generar.py --entrada ia\prueba\plato.webp --salida ia\prueba\resultado.glb
if errorlevel 1 (echo. & echo La prueba fallo. Copia lo que sale arriba y envialo. & pause & exit /b 1)
echo.
echo Prueba correcta: modelo en ia\prueba\resultado.glb
pause
