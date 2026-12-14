@echo off
setlocal
title Gastro IQ - instalar motor 3D
cd /d "%~dp0"
rem Node.js recien instalado: si npm aun no esta en el PATH, se usa su carpeta de instalacion.
where npm >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
where npm >nul 2>nul || (echo No se encuentra Node.js. Instalalo desde https://nodejs.org y vuelve a abrir este archivo. & pause & exit /b 1)

echo.
echo [1/6] Programa de conexion con Gastro IQ...
call npm install --omit=dev
if errorlevel 1 goto :error
if not exist .env copy .env.example .env >nul

echo.
echo [2/6] Gestor de Python (uv, gratuito y de codigo abierto)...
if not exist ia\bin\uv.exe (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip' -OutFile 'ia\uv.zip'; Expand-Archive 'ia\uv.zip' 'ia\bin' -Force; Remove-Item 'ia\uv.zip'"
)
if not exist ia\bin\uv.exe goto :error
set "UV_PYTHON_INSTALL_DIR=%~dp0ia\python"
set "UV_CACHE_DIR=%~dp0ia\cache"

echo.
echo [3/6] Python e IA con tarjeta NVIDIA (unos 3 GB, puede tardar 10-20 minutos)...
if not exist ia\venv\Scripts\python.exe (
  ia\bin\uv.exe venv ia\venv --python 3.11
  if errorlevel 1 goto :error
)
ia\bin\uv.exe pip install --python ia\venv\Scripts\python.exe torch==2.5.1 --index-url https://download.pytorch.org/whl/cu124
if errorlevel 1 goto :error
ia\bin\uv.exe pip install --python ia\venv\Scripts\python.exe -r ia\requirements-windows.txt
if errorlevel 1 goto :error

echo.
echo [4/6] Modelos de IA (unos 2 GB, solo la primera vez)...
ia\venv\Scripts\python.exe ia\generar.py --descargar
if errorlevel 1 goto :error
rmdir /s /q ia\cache 2>nul

echo.
echo [5/6] COLMAP para el 3D real desde video (unos 400 MB, licencia BSD)...
if not exist colmap\bin\colmap.exe (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://github.com/colmap/colmap/releases/download/4.2.1/colmap-x64-windows-cuda.zip' -OutFile 'colmap.zip'; Expand-Archive 'colmap.zip' 'colmap-tmp' -Force; $d = Get-ChildItem 'colmap-tmp' -Recurse -Filter colmap.exe | Select-Object -First 1; Move-Item $d.Directory.Parent.FullName 'colmap'; Remove-Item 'colmap.zip'; Remove-Item 'colmap-tmp' -Recurse -Force -ErrorAction SilentlyContinue"
)
if not exist colmap\bin\colmap.exe goto :error

echo.
echo [6/6] Acceso directo "Gastro IQ Motor" en el escritorio...
call crear-acceso.bat

echo.
ia\venv\Scripts\python.exe ia\generar.py --comprobar
echo.
echo Listo. Si aun no lo hiciste, pega la clave del ordenador en el archivo .env (GASTRO_WORKER_TOKEN=)
echo y despues abre probar.bat.
pause
exit /b 0

:error
echo.
echo La instalacion fallo en el paso anterior. Revisa la conexion a internet y vuelve a abrir instalar.bat
echo (lo que ya se instalo no se repite).
pause
exit /b 1
