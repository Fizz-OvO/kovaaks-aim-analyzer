@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ============================================================
echo  Starting KovaaK's Raw Input Logger...
echo ============================================================

dotnet run

echo.
echo Logger stopped.
pause
