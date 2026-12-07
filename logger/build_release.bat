@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ============================================================
echo  Building standalone release exe (win-x64)...
echo ============================================================

dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -o release

if %errorlevel% neq 0 (
    echo [ERROR] Build failed.
    pause
    exit /b %errorlevel%
)

copy /Y config.json release\config.json > nul
echo.
echo Done! Check the "release" folder.
pause
