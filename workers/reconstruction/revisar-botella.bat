@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=%ProgramFiles%\nodejs;%PATH%"
echo Gastro IQ - Nueva version local sin publicar
echo Introduce las medidas reales.
powershell.exe -NoProfile -Command "$id = Read-Host 'Numero de escaneo'; $d = Read-Host 'Diametro maximo (cm)'; $h = Read-Host 'Altura con tapon (cm)'; if ($id -notmatch '^[1-9][0-9]*$' -or $d -notmatch '^[0-9]+([.,][0-9]+)?$' -or $h -notmatch '^[0-9]+([.,][0-9]+)?$') { Write-Error 'Introduce solo numeros'; exit 1 }; node gastro-worker.mjs --revisar-botella $id $d $h; exit $LASTEXITCODE"
pause
