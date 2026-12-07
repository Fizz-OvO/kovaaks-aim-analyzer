@echo off
chcp 65001 > nul
cd /d "%~dp0"
title KovaaK's Raw Input Logger

echo ============================================================
echo  KovaaK's マウス生入力ロガー を起動します
echo  終了するときは このウィンドウで Ctrl + C を押してください
echo ============================================================
echo.

dotnet run --project "%~dp0KovaaksLogger.csproj" -c Release

echo.
echo ロガーが終了しました。
pause
