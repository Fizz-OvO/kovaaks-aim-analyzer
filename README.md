# KovaaK's Aim Analyzer

KovaaK's プレイ中のマウス生入力（Raw Input）を裏で自動記録し、ブラウザ上で軌跡・速度・癖の自動診断・ラン比較・AIコーチングを行える非公式の自己分析ツールです（Windows 64bit 向け）。

- **Web版ダッシュボード（サンプルでお試し可能）:** https://Fizz-OvO.github.io/kovaaks-aim-analyzer/
- **ロガーのダウンロード（ZIP）:** [Releases ページから最新版を取得](https://github.com/Fizz-OvO/kovaaks-aim-analyzer/releases/latest)

---

## 主な機能

- **自動ロガー（Windows / 単体 `.exe`）**
  - KovaaK's 起動中のみ OS 標準の Raw Input をパッシブ記録（.NET ランタイムの別途インストール不要）
  - リトライキー検知による完走ランの自動切り出し、左クリック＋サブ射撃キー（Space 等）対応
- **Web分析ダッシュボード（ブラウザ完結）**
  - マウス軌跡・ヒートマップ・速度推移・射撃タイムライン・16方向分布・複数ラン比較
  - クリック型 / スイッチ型 / トラッキング型の自動判別とルールベース自動コーチング診断
  - **AIコーチ（任意・BYOK方式）:** ご自身の Gemini API キーを設定すると、集計済みの要約数値のみを送信して AI アドバイスを生成可能（利用可能なモデルを自動取得）

---

## 使い方

1. [Releases](https://github.com/Fizz-OvO/kovaaks-aim-analyzer/releases/latest) から最新版のロガー ZIP（`KovaaksLogger_v1.0.0.zip` 等）をダウンロードして展開します。
2. 必要に応じて `config.json` をメモ帳で編集します（KovaaK's を Cドライブ以外に入れている場合の `statsFolderPath`、リトライキー `retryKey`、サブ射撃キー `secondaryFireKey` など）。
3. `KovaaksLogger.exe` を右クリック → **「管理者として実行」** で起動したまま KovaaK's をプレイします。
   - 完走するたびに同じフォルダ内の `logs/` フォルダへ `.json` が自動保存されます。
4. [Web版ダッシュボード](https://Fizz-OvO.github.io/kovaaks-aim-analyzer/)（または ZIP 同梱の `analyzer/index.html`）を開き、`logs/` 内の `.json` ファイルをドラッグ＆ドロップします（複数同時 OK）。
5. 終了するときはロガーの黒い画面で `Ctrl + C` または「×」で閉じます。

---

## 注意事項・免責

- **アンチチートへの配慮:** 本ロガーは OS 標準の Raw Input をパッシブ取得する仕組みでゲームメモリの読み書き等は行いませんが、**VALORANT（Vanguard）や FACEIT などの競技FPSを起動する前には必ずロガーを終了してください**。
- **Windows の警告画面（SmartScreen）について:** 個人ビルドの未署名 `.exe` のため、初回起動時に「Windows によって PC が保護されました」と表示されることがあります。本リポジトリの `logger/` に全ソースコードを公開しています。内容に納得のうえで実行する場合は「詳細情報」→「実行」を選択してください。
- **プライバシーと API キー:** 通常の解析はすべてブラウザ内のみで完結します。AIコーチ機能を使う場合、入力した Gemini API キーはお使いのブラウザの `localStorage` にのみ保存され、分析時は集計済みの要約数値のみが Google の Gemini API へ送信されます（生のマウスログは送信しません）。
- 本ツールは KovaaK's 公式とは無関係の非公式ツールです。利用は自己責任でお願いします。
