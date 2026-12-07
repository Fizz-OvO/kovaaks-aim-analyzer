# KovaaK's Aim Analyzer

KovaaK's のプレイ中のマウス生入力（Raw Input）を記録する Windows 用ロガーと、そのログをブラウザだけで分析できる Web ダッシュボードのセットです。

- **ロガー（C# / .NET 8）**: KovaaK's 起動中だけマウスの生入力を JSON ログに自動記録します。低レベルフックは使わず、Raw Input（WM_INPUT）のみで取得します。
- **KovaaksAnalyzer（Web）**: ログ JSON をドラッグ＆ドロップするだけで、軌跡・速度・フリック・方向別の癖などを可視化し、ルールベースの自動コーチング診断を表示します。任意で自分の Gemini API キー（BYOK）を使った AI コーチ機能も使えます。

## Web版ダッシュボード（インストール不要）

**https://fizz-ovo.github.io/kovaaks-aim-analyzer/**

ブラウザで開いて、ロガーが出力した JSON ログをドラッグ＆ドロップするだけです。
通常の解析はすべてブラウザ内で完結し、ログが外部に送信されることはありません（AIコーチ実行時のみ、要約した数値を Gemini API へ送信します。生ログは送信しません）。

## ロガーの使い方（Windows）

1. [Releases](https://github.com/Fizz-OvO/kovaaks-aim-analyzer/releases) から最新の `KovaaksLogger-vX.Y.Z-win-x64.zip` をダウンロードして解凍します。
2. `KovaaksLogger.exe` をダブルクリックして起動します（.NET のインストールは不要な単体 exe です）。
3. KovaaK's をプレイすると、`logs/` フォルダに JSON ログが自動で記録されます。
4. ログを上の Web ダッシュボードにドラッグ＆ドロップして分析します。

設定は `config.json` で変更できます（リトライキー、記録対象の条件、stats フォルダのパス）。

### ソースからビルドする場合

- 開発・実行: `logger/start.bat`（.NET 8 SDK が必要です）
- 配布用単体 exe: `logger/build_release.bat`（`logger/release/` に自己完結 exe を出力します）

## プライバシー

- ロガーはあなたの PC 内にだけログを保存します。外部送信は一切しません。
- ダッシュボードの通常解析はブラウザ内だけで完結します。
- AIコーチ機能は任意です。使う場合も、送信されるのは要約した数値のみで、生の入力ログは送信されません。APIキーはブラウザの localStorage にのみ保存されます。

## ライセンス

MIT License（[LICENSE](LICENSE) 参照）。

※ 本ツールは非公式のファンメイドツールであり、KovaaK's / The Meta / Riot Games とは無関係です。
