@echo off
setlocal
set "RAIZ=%~dp0"
set "BACKEND=%RAIZ%backend"
set "LOGS=%BACKEND%\logs"
set "SALIDA=%LOGS%\backend_out.log"
set "ERRORES=%LOGS%\backend_err.log"
set "INICIO=%LOGS%\backend_start.log"
set "PIDARCHIVO=%LOGS%\backend.pid"

cd /d "%BACKEND%" || (echo No se encontro la carpeta backend. & exit /b 1)
where node >nul 2>nul || (echo Node.js no esta instalado o no esta en el PATH. & exit /b 1)

if not exist "node_modules" (
    echo Instalando dependencias...
    call npm install || (echo No se pudieron instalar las dependencias. & exit /b 1)
)
if not exist "%LOGS%" mkdir "%LOGS%"
if exist "%PIDARCHIVO%" del "%PIDARCHIVO%" >nul 2>nul

set "DEBUG=sistema_turno"
if not defined PORT set "PORT=3000"

powershell -NoProfile -Command "$p = Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory '%BACKEND%' -RedirectStandardOutput '%SALIDA%' -RedirectStandardError '%ERRORES%' -WindowStyle Hidden -PassThru; Set-Content -Path '%PIDARCHIVO%' -Value $p.Id -Encoding ascii" >nul 2>&1

set "PID="
if exist "%PIDARCHIVO%" set /p PID=<"%PIDARCHIVO%"
if not defined PID (
    echo No se pudo iniciar el backend. Revisa "%ERRORES%".
    exit /b 1
)

echo %DATE% %TIME% Backend iniciado en PID %PID%>>"%INICIO%"
echo Backend iniciado en segundo plano. PID: %PID%
echo Logs: %SALIDA% y %ERRORES%
ping -n 3 127.0.0.1 >nul 2>nul
