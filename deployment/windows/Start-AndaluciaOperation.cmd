@echo off
setlocal
set "CANONICAL_ROOT=%~1"
if "%CANONICAL_ROOT%"=="" set "CANONICAL_ROOT=%~dp0..\..\..\.."
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0Start-AndaluciaNormalRuntime.ps1" -CanonicalProjectRoot "%CANONICAL_ROOT%"
if errorlevel 1 (
  echo.
  echo ANDALUCIA OPERATION did not start. The diagnostic above identifies the protected blocker.
  pause
  exit /b 1
)
endlocal
