using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace KovaaksLogger;

// ============================================================
//  KovaaK's マウス生入力（Raw Input）自動記録ロガー
//
//  - WH_MOUSE_LL 等の低レベルフックは使わず、WM_INPUT + RIDEV_INPUTSINK で
//    バックグラウンドでも KovaaK's のマウス相対移動 / 左クリック / キーボードを
//    パッシブに取得する。
//  - マウスイベントは直近 180 秒ぶんだけリングバッファに保持する。
//  - リトライキー（初期値 R）が押されるたびに「ラン開始マーカー」を記録する。
//  - KovaaK's の stats フォルダに新しい .csv ができたら、その完走ランぶんの
//    マウスデータを切り出して logs/ に JSON で保存する。
//
//  btn の意味（マウスイベント配列 [t_ms, dx, dy, btn]）:
//    0 = 移動のみ / ボタン変化なし
//    1 = 左ボタン押下
//    2 = 左ボタン離上
//  t_ms は「切り出し区間の開始時点を 0」とした相対ミリ秒。
// ============================================================

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        // コンソール（OutputType=Exe）＋ 隠しメッセージウィンドウ（WinForms）を両立させる
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        var baseDir = AppContext.BaseDirectory;
        // dotnet run のときはプロジェクトフォルダ、publish 後は exe のフォルダを基準にする。
        // config.json / logs は「exe（またはプロジェクト）と同じフォルダ」を優先し、
        // 見つからなければカレントディレクトリを使う。
        var configPath = FindConfigPath(baseDir);
        var configDir = Path.GetDirectoryName(configPath) ?? baseDir;

        AppConfig config;
        try
        {
            config = AppConfig.Load(configPath);
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[エラー] config.json の読み込みに失敗しました: {ex.Message}");
            Console.WriteLine($"        パス: {configPath}");
            Console.WriteLine("        config.json を確認してから再起動してください。");
            Console.WriteLine("        Enter キーで終了します...");
            Console.ReadLine();
            return;
        }

        Console.WriteLine("============================================================");
        Console.WriteLine(" KovaaK's マウス生入力ロガー");
        Console.WriteLine("============================================================");
        Console.WriteLine($" 設定ファイル   : {configPath}");
        Console.WriteLine($" 監視フォルダ   : {config.StatsFolderPath}");
        Console.WriteLine($" リトライキー   : {config.RetryKey}");
        Console.WriteLine($" サブ射撃キー   : {(string.IsNullOrWhiteSpace(config.SecondaryFireKey) ? "（なし）" : config.SecondaryFireKey)}");
        Console.WriteLine($" KovaaK's 起動中のみ記録: {(config.OnlyRecordWhenKovaaksRunning ? "有効" : "無効")}");
        Console.WriteLine($" 保存先         : {Path.Combine(configDir, "logs")}");
        Console.WriteLine(" 終了方法       : Ctrl + C");
        Console.WriteLine("============================================================");

        using var form = new LoggerForm(config, configDir);
        Application.Run(form);
    }

    private static string FindConfigPath(string baseDir)
    {
        var besideExe = Path.Combine(baseDir, "config.json");
        if (File.Exists(besideExe)) return besideExe;

        var inCwd = Path.Combine(Environment.CurrentDirectory, "config.json");
        if (File.Exists(inCwd)) return inCwd;

        // dotnet run では BaseDirectory が bin/Release/net8.0-windows/ になるため、
        // 親フォルダをさかのぼってプロジェクト直下の config.json を探す。
        var dir = new DirectoryInfo(baseDir);
        for (int i = 0; i < 6 && dir is not null; i++)
        {
            var candidate = Path.Combine(dir.FullName, "config.json");
            if (File.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        return besideExe;
    }
}

// ------------------------------------------------------------
//  設定
// ------------------------------------------------------------
internal sealed class AppConfig
{
    [JsonPropertyName("statsFolderPath")]
    public string StatsFolderPath { get; set; } =
        @"C:\Program Files (x86)\Steam\steamapps\common\FPSAimTrainer\FPSAimTrainer\stats";

    [JsonPropertyName("retryKey")]
    public string RetryKey { get; set; } = "R";

    [JsonPropertyName("secondaryFireKey")]
    public string SecondaryFireKey { get; set; } = "Space";

    [JsonPropertyName("onlyRecordWhenKovaaksRunning")]
    public bool OnlyRecordWhenKovaaksRunning { get; set; } = true;

    public static AppConfig Load(string path)
    {
        if (!File.Exists(path))
        {
            Console.WriteLine($"[注意] config.json が見つからないため初期設定で起動します: {path}");
            return new AppConfig();
        }
        var json = File.ReadAllText(path, Encoding.UTF8);
        var options = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
        };
        return JsonSerializer.Deserialize<AppConfig>(json, options) ?? new AppConfig();
    }

    /// <summary>サブ射撃キーの仮想キーコード。未設定（空文字）なら 0（無効）。</summary>
    public ushort ResolveSecondaryVirtualKey()
    {
        var key = (SecondaryFireKey ?? "").Trim();
        if (key.Length == 0) return 0;
        if (key.Length == 1) return char.ToUpperInvariant(key[0]);
        if (Enum.TryParse<Keys>(key, ignoreCase: true, out var parsed))
            return (ushort)parsed;
        Console.WriteLine($"[注意] サブ射撃キー \"{key}\" を解釈できませんでした。無効化します。");
        return 0;
    }

    /// <summary>リトライキー文字列（"R" など）を仮想キーコードへ変換する。</summary>
    public ushort ResolveRetryVirtualKey()
    {
        var key = (RetryKey ?? "R").Trim();
        if (key.Length == 1)
        {
            // 英数字キーは文字コード（大文字）がそのまま仮想キーコードになる
            return char.ToUpperInvariant(key[0]);
        }
        // "F1" "Space" のような名前は Keys 列挙で解決を試みる
        if (Enum.TryParse<Keys>(key, ignoreCase: true, out var parsed))
            return (ushort)parsed;
        Console.WriteLine($"[注意] リトライキー \"{key}\" を解釈できませんでした。初期値 R を使います。");
        return (ushort)'R';
    }
}

// ------------------------------------------------------------
//  データ型
// ------------------------------------------------------------
internal readonly record struct MouseSample(long TMs, int Dx, int Dy, int Btn);

internal sealed class CsvMetadata
{
    public string Scenario { get; set; } = "Unknown";
    public string? Score { get; set; }
    public string? Accuracy { get; set; }
    public string? Sensitivity { get; set; }
    public string? RawSensitivityLine { get; set; }
}

internal sealed class LogFile
{
    [JsonPropertyName("scenario")] public string Scenario { get; set; } = "";
    [JsonPropertyName("score")] public string? Score { get; set; }
    [JsonPropertyName("accuracy")] public string? Accuracy { get; set; }
    [JsonPropertyName("sensitivity")] public string? Sensitivity { get; set; }
    [JsonPropertyName("csvFile")] public string CsvFile { get; set; } = "";
    [JsonPropertyName("csvCreatedAt")] public string CsvCreatedAt { get; set; } = "";
    [JsonPropertyName("segmentStartMs")] public long SegmentStartMs { get; set; }
    [JsonPropertyName("segmentEndMs")] public long SegmentEndMs { get; set; }
    [JsonPropertyName("durationMs")] public long DurationMs { get; set; }
    [JsonPropertyName("retryCount")] public int RetryCount { get; set; }
    /// <summary>完走ラン開始マーカーを含む、バッファ内に残っていた有効マーカー（絶対 ms、古い順）。</summary>
    [JsonPropertyName("retryTimestampsMs")] public List<long> RetryTimestampsMs { get; set; } = new();
    [JsonPropertyName("sampleCount")] public int SampleCount { get; set; }
    /// <summary>[t_ms, dx, dy, btn] の配列。t_ms は区間開始を 0 とした相対値。</summary>
    [JsonPropertyName("samples")] public List<long[]> Samples { get; set; } = new();
}

// ------------------------------------------------------------
//  Win32（Raw Input）
// ------------------------------------------------------------
internal static class NativeMethods
{
    public const int WM_INPUT = 0x00FF;

    public const uint RID_INPUT = 0x10000003;
    public const uint RID_HEADER = 0x10000005;

    public const uint RIDEV_INPUTSINK = 0x00000100;
    public const uint RIDEV_REMOVE = 0x00000001;

    public const int RIM_TYPEMOUSE = 0;
    public const int RIM_TYPEKEYBOARD = 1;
    public const int RIM_TYPEHID = 2;

    // RAWMOUSE.usButtonFlags
    public const ushort RI_MOUSE_LEFT_BUTTON_DOWN = 0x0001;
    public const ushort RI_MOUSE_LEFT_BUTTON_UP = 0x0002;

    // RAWKEYBOARD.Flags
    public const ushort RI_KEY_MAKE = 0x0000; // 押下
    public const ushort RI_KEY_BREAK = 0x0001; // 離上

    // HID usage page / usage
    public const ushort HID_USAGE_PAGE_GENERIC = 0x01;
    public const ushort HID_USAGE_GENERIC_MOUSE = 0x02;
    public const ushort HID_USAGE_GENERIC_KEYBOARD = 0x06;

    [StructLayout(LayoutKind.Sequential)]
    public struct RAWINPUTDEVICE
    {
        public ushort usUsagePage;
        public ushort usUsage;
        public uint dwFlags;
        public IntPtr hwndTarget;
    }

    // 64bit では: dwType(4) + dwSize(4) + hDevice(8) + wParam(8) = 24 バイト。
    // Sequential 配置に任せることで 32bit / 64bit どちらでも
    // Marshal.SizeOf が正しいサイズ・アライメントを返す。
    [StructLayout(LayoutKind.Sequential)]
    public struct RAWINPUTHEADER
    {
        public uint dwType;   // RIM_TYPEMOUSE / RIM_TYPEKEYBOARD / RIM_TYPEHID
        public uint dwSize;   // RAWINPUT 全体のサイズ
        public IntPtr hDevice;
        public IntPtr wParam;
    }

    // RAWMOUSE 本体（24 バイト）
    //   usFlags(2) の後に ulButtons 相当（usButtonFlags + usButtonData）が続き、
    //   uint 境界に合わせるためのパディングは Sequential 配置が自動で入れる。
    [StructLayout(LayoutKind.Sequential)]
    public struct RAWMOUSE
    {
        public ushort usFlags;
        public ushort usButtonFlags; // RI_MOUSE_* の組み合わせ
        public ushort usButtonData;
        public uint ulRawButtons;
        public int lLastX;            // 相対移動量 dx（相対モード時）
        public int lLastY;            // 相対移動量 dy（相対モード時）
        public uint ulExtraInformation;
    }

    // RAWKEYBOARD 本体（16 バイト）
    [StructLayout(LayoutKind.Sequential)]
    public struct RAWKEYBOARD
    {
        public ushort MakeCode;
        public ushort Flags;          // RI_KEY_MAKE / RI_KEY_BREAK
        public ushort Reserved;
        public ushort VKey;           // 仮想キーコード
        public uint Message;          // WM_KEYDOWN 等
        public uint ExtraInformation;
    }

    // RAWINPUT の共用体は「ヘッダー + 本体」の Sequential 構造体を用途別に分けて表す。
    // こうすると共用体のオフセット計算を手書きせずに済み、
    // Marshal.SizeOf<RawInputMouse>() / <RawInputKeyboard>() が実サイズと一致する。
    [StructLayout(LayoutKind.Sequential)]
    public struct RawInputMouse
    {
        public RAWINPUTHEADER header;
        public RAWMOUSE mouse;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RawInputKeyboard
    {
        public RAWINPUTHEADER header;
        public RAWKEYBOARD keyboard;
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool RegisterRawInputDevices(
        [In] RAWINPUTDEVICE[] pRawInputDevices,
        uint uiNumDevices,
        uint cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetRawInputData(
        IntPtr hRawInput,
        uint uiCommand,
        IntPtr pData,
        ref uint pcbSize,
        uint cbSizeHeader);
}

// ------------------------------------------------------------
//  隠しメッセージウィンドウ兼ロガー本体
// ------------------------------------------------------------
internal sealed class LoggerForm : Form
{
    private const long RingBufferWindowMs = 180_000;   // 直近 180 秒
    private const long RetryDebounceMs = 500;          // リトライキー重複無視
    private const long PostFinishRetryExcludeMs = 1_500; // 完走直後の即リトライ除外幅
    private const long FallbackSegmentMs = 65_000;     // マーカー無し時の切り出し幅

    private readonly AppConfig _config;
    private readonly string _logsDir;
    private readonly ushort _retryVKey;
    private readonly ushort _secondaryVKey;
    private bool _leftHeld;
    private bool _secondaryHeld;

    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private readonly DateTime _startedAtWall = DateTime.Now;

    private readonly object _lock = new();
    private readonly Queue<MouseSample> _buffer = new();
    private readonly List<long> _retryMarkers = new(); // 絶対 ms（古い順）
    private long _lastMarkerMs = -10_000;

    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 1000 };
    private FileSystemWatcher? _watcher;
    private readonly HashSet<string> _processing = new(StringComparer.OrdinalIgnoreCase);

    private bool _kovaaksRunning;
    private bool _lastReportedRunning;
    private bool _rawInputRegistered;

    public LoggerForm(AppConfig config, string configDir)
    {
        _config = config;
        _retryVKey = config.ResolveRetryVirtualKey();
        _secondaryVKey = config.ResolveSecondaryVirtualKey();
        _logsDir = Path.Combine(configDir, "logs");
        Directory.CreateDirectory(_logsDir);

        // 画面に出さないメッセージ専用ウィンドウ
        Text = "KovaaksLogger (hidden)";
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Minimized;
        Size = new Size(1, 1);
        Location = new Point(-10_000, -10_000);
        Opacity = 0;

        Load += OnLoad;
        FormClosing += OnFormClosing;
        _timer.Tick += OnTimerTick;
    }

    private long NowMs => _clock.ElapsedMilliseconds;
    private bool IsRecordingActive =>
        !_config.OnlyRecordWhenKovaaksRunning || _kovaaksRunning;

    private void OnLoad(object? sender, EventArgs e)
    {
        Hide();
        RegisterRawInput();
        _kovaaksRunning = CheckKovaaksRunning();
        _lastReportedRunning = _kovaaksRunning;
        Console.WriteLine($"[状態] KovaaK's 起動状態: {(_kovaaksRunning ? "起動中（記録します）" : "未起動（起動を待っています）")}");
        SetupWatcher();
        _timer.Start();
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        _timer.Stop();
        _watcher?.Dispose();
        if (_rawInputRegistered)
        {
            // 登録解除（プロセス終了時には不要だが明示しておく）
            var devices = new[]
            {
                new NativeMethods.RAWINPUTDEVICE
                {
                    usUsagePage = NativeMethods.HID_USAGE_PAGE_GENERIC,
                    usUsage = NativeMethods.HID_USAGE_GENERIC_MOUSE,
                    dwFlags = NativeMethods.RIDEV_REMOVE,
                    hwndTarget = IntPtr.Zero,
                },
                new NativeMethods.RAWINPUTDEVICE
                {
                    usUsagePage = NativeMethods.HID_USAGE_PAGE_GENERIC,
                    usUsage = NativeMethods.HID_USAGE_GENERIC_KEYBOARD,
                    dwFlags = NativeMethods.RIDEV_REMOVE,
                    hwndTarget = IntPtr.Zero,
                },
            };
            NativeMethods.RegisterRawInputDevices(devices, (uint)devices.Length,
                (uint)Marshal.SizeOf<NativeMethods.RAWINPUTDEVICE>());
        }
    }

    // ---------------- Raw Input 登録 ----------------
    private void RegisterRawInput()
    {
        var devices = new[]
        {
            new NativeMethods.RAWINPUTDEVICE
            {
                usUsagePage = NativeMethods.HID_USAGE_PAGE_GENERIC,
                usUsage = NativeMethods.HID_USAGE_GENERIC_MOUSE,
                dwFlags = NativeMethods.RIDEV_INPUTSINK, // フォーカスが無くても WM_INPUT を受け取る
                hwndTarget = Handle,
            },
            new NativeMethods.RAWINPUTDEVICE
            {
                usUsagePage = NativeMethods.HID_USAGE_PAGE_GENERIC,
                usUsage = NativeMethods.HID_USAGE_GENERIC_KEYBOARD,
                dwFlags = NativeMethods.RIDEV_INPUTSINK,
                hwndTarget = Handle,
            },
        };

        if (!NativeMethods.RegisterRawInputDevices(devices, (uint)devices.Length,
                (uint)Marshal.SizeOf<NativeMethods.RAWINPUTDEVICE>()))
        {
            Console.WriteLine($"[エラー] Raw Input の登録に失敗しました (Win32エラー {Marshal.GetLastWin32Error()})");
            return;
        }
        _rawInputRegistered = true;
        Console.WriteLine("[状態] Raw Input 監視を開始しました（マウス + キーボード）。");
    }

    // ---------------- WM_INPUT 処理 ----------------
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == NativeMethods.WM_INPUT)
        {
            HandleRawInput(m.LParam);
            // WM_INPUT は DefWindowProc に回さなくてよい（回しても害はない）
        }
        base.WndProc(ref m);
    }

    private void HandleRawInput(IntPtr hRawInput)
    {
        uint headerSize = (uint)Marshal.SizeOf<NativeMethods.RAWINPUTHEADER>();

        uint dataSize = 0;
        if (NativeMethods.GetRawInputData(hRawInput, NativeMethods.RID_INPUT,
                IntPtr.Zero, ref dataSize, headerSize) != 0 || dataSize == 0)
            return;

        IntPtr buffer = Marshal.AllocHGlobal((int)dataSize);
        try
        {
            uint copied = dataSize;
            if (NativeMethods.GetRawInputData(hRawInput, NativeMethods.RID_INPUT,
                    buffer, ref copied, headerSize) == unchecked((uint)-1))
                return;

            var header = Marshal.PtrToStructure<NativeMethods.RAWINPUTHEADER>(buffer);

            if (header.dwType == NativeMethods.RIM_TYPEMOUSE)
            {
                // 想定サイズと大きく違う場合は構造体定義のズレとして無視する
                if (dataSize < (uint)Marshal.SizeOf<NativeMethods.RawInputMouse>()) return;
                var raw = Marshal.PtrToStructure<NativeMethods.RawInputMouse>(buffer);
                OnMouseInput(raw.mouse);
            }
            else if (header.dwType == NativeMethods.RIM_TYPEKEYBOARD)
            {
                if (dataSize < (uint)Marshal.SizeOf<NativeMethods.RawInputKeyboard>()) return;
                var raw = Marshal.PtrToStructure<NativeMethods.RawInputKeyboard>(buffer);
                OnKeyboardInput(raw.keyboard);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private void EnqueueSample(int dx, int dy, int btn)
    {
        long now = NowMs;
        lock (_lock)
        {
            _buffer.Enqueue(new MouseSample(now, dx, dy, btn));
            PruneBufferLocked(now);
        }
    }

    private void OnMouseInput(NativeMethods.RAWMOUSE mouse)
    {
        if (!IsRecordingActive) return;

        bool down = (mouse.usButtonFlags & NativeMethods.RI_MOUSE_LEFT_BUTTON_DOWN) != 0;
        bool up = (mouse.usButtonFlags & NativeMethods.RI_MOUSE_LEFT_BUTTON_UP) != 0;
        if (down) _leftHeld = true;
        if (up) _leftHeld = false;

        int btn;
        if (down) btn = 1;                                        // 射撃開始
        else if (up) btn = 2;                                     // 射撃終了
        else if ((_leftHeld || _secondaryHeld) &&
                 (mouse.lLastX != 0 || mouse.lLastY != 0)) btn = 3; // 射撃ホールド中の移動
        else btn = 0;

        if (mouse.lLastX == 0 && mouse.lLastY == 0 && btn == 0) return;
        EnqueueSample(mouse.lLastX, mouse.lLastY, btn);
    }

    private void OnKeyboardInput(NativeMethods.RAWKEYBOARD keyboard)
    {
        if (!IsRecordingActive) return;
        bool isBreak = (keyboard.Flags & NativeMethods.RI_KEY_BREAK) != 0;

        // サブ射撃キー（Space 等）: 押下を射撃開始(btn=1)、離上を射撃終了(btn=2)として記録する。
        // キーリピートによる連続発火は _secondaryHeld で防ぐ。
        if (_secondaryVKey != 0 && keyboard.VKey == _secondaryVKey)
        {
            if (isBreak)
            {
                if (_secondaryHeld) { _secondaryHeld = false; EnqueueSample(0, 0, 2); }
            }
            else if (!_secondaryHeld)
            {
                _secondaryHeld = true;
                EnqueueSample(0, 0, 1);
            }
            return;
        }

        // 押下のみ（離上 RI_KEY_BREAK は無視）。E0/E1 プレフィックス付きも VKey で判定する。
        if (isBreak) return;
        if (keyboard.VKey != _retryVKey) return;

        long now = NowMs;
        lock (_lock)
        {
            if (now - _lastMarkerMs < RetryDebounceMs) return; // 押しっぱなし等の連続発火を無視
            _lastMarkerMs = now;
            _retryMarkers.Add(now);
            PruneMarkersLocked(now);
        }
        Console.WriteLine($"[リトライ検知] {_config.RetryKey} キー ({now / 1000.0:F1} 秒時点) ― ラン開始マーカーを記録しました");
    }

    private void PruneBufferLocked(long now)
    {
        long cutoff = now - RingBufferWindowMs;
        while (_buffer.Count > 0 && _buffer.Peek().TMs < cutoff)
            _buffer.Dequeue();
    }

    private void PruneMarkersLocked(long now)
    {
        long cutoff = now - RingBufferWindowMs;
        _retryMarkers.RemoveAll(t => t < cutoff);
    }

    // ---------------- KovaaK's プロセス監視 ----------------
    private static bool CheckKovaaksRunning()
    {
        try
        {
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.ProcessName.Contains("FPSAimTrainer", StringComparison.OrdinalIgnoreCase))
                        return true;
                }
                catch { /* 終了直後のプロセス等は無視 */ }
                finally { p.Dispose(); }
            }
        }
        catch { /* 取得失敗時は未起動扱い */ }
        return false;
    }

    private void OnTimerTick(object? sender, EventArgs e)
    {
        long now = NowMs;
        lock (_lock)
        {
            PruneBufferLocked(now);
            PruneMarkersLocked(now);
        }

        if (_config.OnlyRecordWhenKovaaksRunning)
        {
            bool running = CheckKovaaksRunning();
            if (running != _lastReportedRunning)
            {
                _kovaaksRunning = running;
                _lastReportedRunning = running;
                Console.WriteLine($"[状態] KovaaK's 起動状態: {(running ? "起動中（記録を開始しました）" : "終了（記録を停止しました）")}");
            }
            else
            {
                _kovaaksRunning = running;
            }
        }

        // 監視フォルダが後から作られた場合に備えてウォッチャーを張り直す
        if (_watcher is null) SetupWatcher();
    }

    // ---------------- stats フォルダ監視 ----------------
    private void SetupWatcher()
    {
        var folder = _config.StatsFolderPath;
        if (string.IsNullOrWhiteSpace(folder) || !Directory.Exists(folder))
        {
            Console.WriteLine($"[注意] 監視フォルダが存在しません: {folder}");
            Console.WriteLine("       KovaaK's を一度起動すると作成されます。フォルダができ次第、自動で監視を開始します。");
            _watcher = null;
            return;
        }

        _watcher = new FileSystemWatcher(folder, "*.csv")
        {
            NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.CreationTime,
            EnableRaisingEvents = true,
        };
        _watcher.Created += OnCsvCreated;
        Console.WriteLine($"[状態] stats フォルダの監視を開始しました: {folder}");
    }

    private void OnCsvCreated(object sender, FileSystemEventArgs e)
    {
        lock (_lock)
        {
            if (!_processing.Add(e.FullPath)) return; // 二重処理防止
        }
        long csvMs = NowMs;
        DateTime csvWall = _startedAtWall.AddMilliseconds(csvMs);
        _ = Task.Run(async () =>
        {
            try
            {
                await HandleNewCsvAsync(e.FullPath, csvMs, csvWall);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[エラー] CSV 処理中に例外が発生しました: {ex.Message}");
            }
            finally
            {
                lock (_lock) _processing.Remove(e.FullPath);
            }
        });
    }

    private async Task HandleNewCsvAsync(string csvPath, long csvMs, DateTime csvWall)
    {
        if (_config.OnlyRecordWhenKovaaksRunning && !CheckKovaaksRunning())
        {
            // KovaaK's が既に落ちている直後の作成イベントなどは対象外にする
            // （ただしプロセス確認が一瞬失敗するケースに備え、記録自体はバッファ依存なので続行も選べる。
            //   ここでは仕様どおり「起動中のみ」を優先してスキップする）
            Console.WriteLine($"[情報] KovaaK's 未起動のため CSV をスキップしました: {Path.GetFileName(csvPath)}");
            return;
        }

        // KovaaK's の書き込み完了を待つ
        await Task.Delay(500);

        string? csvText = null;
        for (int attempt = 1; attempt <= 10; attempt++)
        {
            try
            {
                using var fs = new FileStream(csvPath, FileMode.Open, FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete);
                using var reader = new StreamReader(fs, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
                csvText = await reader.ReadToEndAsync();
                break;
            }
            catch (IOException)
            {
                await Task.Delay(300); // ロック中は少し待ってリトライ
            }
        }
        if (csvText is null)
        {
            Console.WriteLine($"[エラー] CSV を読み込めませんでした（ロックが解けませんでした）: {Path.GetFileName(csvPath)}");
            return;
        }

        var meta = ParseCsv(csvText, csvPath);

        // ---------- 切り出し区間の決定 ----------
        List<MouseSample> samples;
        List<long> validMarkers;
        long segmentStart;
        lock (_lock)
        {
            PruneBufferLocked(csvMs);
            // 完走直後 1.5 秒以内のリトライマーカーは「完走後のクセ」とみなして除外する
            validMarkers = _retryMarkers.Where(t => csvMs - t > PostFinishRetryExcludeMs && t <= csvMs).ToList();

            segmentStart = validMarkers.Count > 0
                ? validMarkers[^1]
                : Math.Max(0, csvMs - FallbackSegmentMs);

            samples = _buffer.Where(s => s.TMs >= segmentStart && s.TMs <= csvMs).ToList();
        }

        // 完走までのリトライ回数 = 開始マーカーより前の有効マーカー数（バッファ内に残っていた分）
        int retryCount = validMarkers.Count > 0 ? validMarkers.Count - 1 : 0;

        var log = new LogFile
        {
            Scenario = meta.Scenario,
            Score = meta.Score,
            Accuracy = meta.Accuracy,
            Sensitivity = meta.Sensitivity,
            CsvFile = Path.GetFileName(csvPath),
            CsvCreatedAt = csvWall.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
            SegmentStartMs = segmentStart,
            SegmentEndMs = csvMs,
            DurationMs = csvMs - segmentStart,
            RetryCount = retryCount,
            RetryTimestampsMs = validMarkers,
            SampleCount = samples.Count,
            Samples = samples.Select(s => new[] { s.TMs - segmentStart, (long)s.Dx, (long)s.Dy, (long)s.Btn }).ToList(),
        };

        var fileName = $"{csvWall:yyyyMMdd_HHmmss}_{SanitizeFileName(meta.Scenario)}.json";
        var outPath = Path.Combine(_logsDir, fileName);
        // 同名があれば連番を付ける
        for (int i = 2; File.Exists(outPath); i++)
        {
            fileName = $"{csvWall:yyyyMMdd_HHmmss}_{SanitizeFileName(meta.Scenario)}_{i}.json";
            outPath = Path.Combine(_logsDir, fileName);
        }

        var jsonOptions = new JsonSerializerOptions { WriteIndented = false };
        await File.WriteAllTextAsync(outPath, JsonSerializer.Serialize(log, jsonOptions), Encoding.UTF8);

        Console.WriteLine($"[ログ保存完了] {fileName}");
        Console.WriteLine($"               シナリオ: {meta.Scenario} / スコア: {meta.Score ?? "-"} / 命中率: {meta.Accuracy ?? "-"}");
        Console.WriteLine($"               リトライ回数: {retryCount} 回 / 記録サンプル数: {samples.Count} 件 / 区間: {(csvMs - segmentStart) / 1000.0:F1} 秒");
    }

    // ---------------- CSV 簡易パース ----------------
    private static CsvMetadata ParseCsv(string csvText, string csvPath)
    {
        var meta = new CsvMetadata();
        var lines = csvText.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None);

        foreach (var rawLine in lines)
        {
            var line = rawLine.Trim();
            if (line.Length == 0) continue;
            var lower = line.ToLowerInvariant();

            // KovaaK's の stats は "項目名,値" 形式と "項目名: 値" 形式が混在する
            string? FindValue()
            {
                var parts = line.Split(new[] { ',', ':' }, 2);
                return parts.Length == 2 ? parts[1].Trim().Trim('"') : null;
            }

            if (meta.Scenario == "Unknown" &&
                (lower.StartsWith("scenario") || lower.Contains(",scenario,")))
            {
                var v = FindValue();
                if (!string.IsNullOrWhiteSpace(v)) meta.Scenario = v;
            }
            else if (meta.Score is null && lower.Contains("score"))
            {
                var v = FindValue();
                if (!string.IsNullOrWhiteSpace(v)) meta.Score = ExtractFirstNumber(v) ?? v;
            }
            else if (meta.Accuracy is null &&
                     (lower.Contains("accuracy") || lower.Contains("hit %") || lower.Contains("hit%") ||
                      lower.Contains("命中")))
            {
                var v = FindValue();
                if (!string.IsNullOrWhiteSpace(v)) meta.Accuracy = v;
            }

            if (lower.Contains("sensitivity") || lower.Contains("sens") ||
                lower.Contains("cm/360") || lower.Contains("感度"))
            {
                meta.RawSensitivityLine ??= line;
                var v = FindValue();
                if (meta.Sensitivity is null && !string.IsNullOrWhiteSpace(v))
                    meta.Sensitivity = v;
            }
        }

        // シナリオ名が本文から取れなければファイル名から推定する
        // 例: "1wall 6targets small - Challenge - 2024.01.01-12.00.00 Stats.csv"
        if (meta.Scenario == "Unknown")
        {
            var name = Path.GetFileNameWithoutExtension(csvPath);
            name = Regex.Replace(name, @"\s*-\s*Challenge.*$", "", RegexOptions.IgnoreCase);
            name = Regex.Replace(name, @"\s+Stats$", "", RegexOptions.IgnoreCase);
            if (!string.IsNullOrWhiteSpace(name)) meta.Scenario = name.Trim();
        }
        return meta;
    }

    private static string? ExtractFirstNumber(string text)
    {
        var m = Regex.Match(text, @"-?\d+(\.\d+)?");
        return m.Success ? m.Value : null;
    }

    private static string SanitizeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var sb = new StringBuilder(name.Length);
        foreach (var c in name)
            sb.Append(invalid.Contains(c) || c == ' ' ? '_' : c);
        var result = Regex.Replace(sb.ToString(), @"_+", "_").Trim('_');
        return result.Length == 0 ? "Unknown" : result;
    }
}
