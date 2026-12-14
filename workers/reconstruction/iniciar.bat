@echo off
title Gastro IQ - motor 3D (deja esta ventana abierta)
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
node gastro-worker.mjs
pause
