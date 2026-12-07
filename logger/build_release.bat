@echo off
chcp 65001 > nul
cd /d "%~dp0"
title KovaaK's Raw Input Logger - Release Build

echo ============================================================
echo  配布用 単体 .exe をビルドします
echo  出力先: %~dp0release\
echo ============================================================
echo.

dotnet publish "%~dp0KovaaksLogger.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o "%~dp0release"

if %ERRORLEVEL% neq 0 (
    echo.
    echo [エラー] ビルドに失敗しました。上のメッセージを確認してください。
    pause
    exit /b 1
)

copy /Y "%~dp0config.json" "%~dp0release\config.json" > nul

echo.
echo ============================================================
echo  完了しました: release\KovaaksLogger.exe
echo  配るときは release フォルダごと渡してください。
echo  (受け取った人は KovaaksLogger.exe をダブルクリックするだけです)
echo ============================================================
pause
