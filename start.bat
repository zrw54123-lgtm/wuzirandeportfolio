@echo off
cd /d "%~dp0"
set PORT=5173
set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node"
if not defined NODE_EXE if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not defined NODE_EXE (
  echo.
  echo   Node.js 18+ is required to run the private admin and guestbook backend.
  echo   Please install Node.js LTS from https://nodejs.org/ and run this file again.
  echo.
  pause
  exit /b 1
)
echo.
echo   Millennium Eve is starting...
echo   Keep this window open while you use the site.
echo.
start "" "http://127.0.0.1:%PORT%/"
"%NODE_EXE%" server.mjs %PORT%
if errorlevel 1 pause
