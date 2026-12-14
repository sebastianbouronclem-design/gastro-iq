@echo off
rem Crea los accesos directos "Gastro IQ Motor" en el escritorio y en el menu Inicio.
cd /d "%~dp0"
set "GQ=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir=$env:GQ.TrimEnd('\'); $sh=New-Object -ComObject WScript.Shell; foreach($f in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))){ $l=$sh.CreateShortcut((Join-Path $f 'Gastro IQ Motor.lnk')); $l.TargetPath=(Join-Path $env:WINDIR 'System32\wscript.exe'); $l.Arguments=[char]34 + (Join-Path $dir 'abrir-app.vbs') + [char]34; $l.WorkingDirectory=$dir; $l.IconLocation=(Join-Path $dir 'app\icono.ico'); $l.Description='Gastro IQ - motor 3D'; $l.Save() }"
if errorlevel 1 (
  echo No se pudo crear el acceso directo.
) else (
  echo Acceso directo "Gastro IQ Motor" creado en el escritorio y en el menu Inicio.
)
