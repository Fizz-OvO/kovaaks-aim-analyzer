'use strict';
/* ============================================================
   KovaaK's エイム分析ダッシュボード
   - ローカル完結（通信なし / 外部ライブラリなし / Canvas 自前描画）
   - 入力: KovaaK's Raw Input ロガーが出力した JSON（複数同時可）
   - samples: [t_ms, dx, dy, btn]
       btn 0 = 移動のみ / 1 = 射撃開始 / 2 = 射撃終了 / 3 = 射撃ホールド中の移動
       （射撃ボタンは左クリック / Space等。ロガーの btn 値の意味は従来通り）
       t_ms は区間開始を 0 とした相対ミリ秒（ロガー仕様）
   ============================================================ */

const PALETTE = ['#ffb02e', '#39d0ff', '#3ddc84', '#ff5d6c', '#b78cff', '#ff8a5c', '#4de3c2', '#f2f263', '#7aa2ff', '#ff6fd8'];
const BIN_MS = 100;              // 集計ビン幅
const ANGLE_BINS = 16;           // 方向ヒストグラムの分割数
const FLICK_MIN_SPEED = 1500;    // counts/秒。これと平均の2.5倍の両方を超えたビンをフリック候補にする

const state = {
  runs: [],          // {id,name,color,meta,samples,metrics,trajectory,bins,visible}
  activeId: null,
  nextId: 1,
};

const $ = (id) => document.getElementById(id);
const els = {
  dropZone: $('dropZone'), fileInput: $('fileInput'), loadMessage: $('loadMessage'),
  runList: $('runList'), runCount: $('runCount'),
  emptyState: $('emptyState'), dashboard: $('dashboard'),
  detailTitle: $('detailTitle'), detailMeta: $('detailMeta'), statCards: $('statCards'),
  detailTable: $('detailTable'), compareTable: $('compareTable'),
  smoothRange: $('smoothRange'), smoothVal: $('smoothVal'), overlayMetric: $('overlayMetric'),
  overlayMeta: $('overlayMeta'), clearBtn: $('clearBtn'), exportBtn: $('exportBtn'),
  demoBtn: $('demoBtn'),
  trajectory: $('trajectoryCanvas'), heatmap: $('heatmapCanvas'), speed: $('speedCanvas'),
  click: $('clickCanvas'), angle: $('angleCanvas'), dxdy: $('dxdyCanvas'),
  overlay: $('overlayCanvas'), overlayTrajectory: $('overlayTrajectoryCanvas'),
  coachGoods: $('coachGoods'), coachIssues: $('coachIssues'), coachTheme: $('coachTheme'),
  coachCompare: $('coachCompare'), copyCarteBtn: $('copyCarteBtn'), toast: $('toast'),
  detailBadge: $('detailBadge'),
  aiApiKey: $('aiApiKey'), aiKeyToggle: $('aiKeyToggle'), aiModel: $('aiModel'),
  aiFetchModelsBtn: $('aiFetchModelsBtn'), aiModelStatus: $('aiModelStatus'),
  aiModelCustomWrap: $('aiModelCustomWrap'), aiModelCustom: $('aiModelCustom'),
  aiSaveBtn: $('aiSaveBtn'), aiDeleteBtn: $('aiDeleteBtn'), aiGuide: $('aiGuide'),
  aiMemo: $('aiMemo'), aiRunBtn: $('aiRunBtn'), aiError: $('aiError'), aiResult: $('aiResult'),
};

/* ================= ユーティリティ ================= */
const fmt = (v, digits = 0) => v === null || v === undefined || !isFinite(v) ? '―'
  : Number(v).toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const fmtPct = (v, digits = 1) => (v === null || v === undefined || !isFinite(v)) ? '―' : fmt(v, digits) + '%';
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const i = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor(p * sortedAsc.length)));
  return sortedAsc[i];
}
function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function movingAverage(values, window) {
  if (window <= 1) return values.slice();
  const half = Math.floor(window / 2), out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let sum = 0, n = 0;
    for (let j = i - half; j <= i + half; j++) {
      if (j >= 0 && j < values.length) { sum += values[j]; n++; }
    }
    out[i] = sum / n;
  }
  return out;
}

/* ================= 指標の定義（詳細表・比較表 共通） ================= */
/* better: 'high' = 大きいほど良い / 'low' = 小さいほど良い / null = ハイライトなし */
const METRIC_DEFS = [
  { key: 'score',        label: 'スコア',            fmt: v => v ?? '―',                                   better: 'high', def: 'CSVから読み取った KovaaK\'s のスコア（文字列のまま表示）' },
  { key: 'accuracy',     label: '命中率',            fmt: v => v ?? '―',                                   better: null,   def: 'CSVから読み取った命中率（文字列のまま表示）' },
  { key: 'durationSec',  label: '区間時間（秒）',    fmt: v => fmt(v, 1),                                  better: null,   def: 'durationMs、無ければ最後のサンプル時刻' },
  { key: 'sampleCount',  label: 'サンプル数',        fmt: v => fmt(v),                                     better: null,   def: '記録されたマウスイベントの件数' },
  { key: 'samplesPerSec',label: 'サンプル/秒',       fmt: v => fmt(v, 1),                                  better: null,   def: 'サンプル数 ÷ 区間時間。ポーリングレートの目安' },
  { key: 'path',         label: '総移動距離（counts）', fmt: v => fmt(v),                                  better: null,   def: '全サンプルの √(dx²+dy²) の合計' },
  { key: 'netDisp',      label: '開始→終了の直線距離', fmt: v => fmt(v),                                   better: null,   def: '累積位置の開始点と終了点の距離' },
  { key: 'efficiency',   label: '移動効率（%）',     fmt: v => fmtPct(v),                                  better: 'high', def: '直線距離 ÷ 総移動距離 ×100。高いほど無駄な動きが少ない（トラッキング系では参考値）' },
  { key: 'avgSpeed',     label: '平均速度（counts/秒）', fmt: v => fmt(v),                                 better: null,   def: '総移動距離 ÷ 区間時間' },
  { key: 'peakSpeed',    label: '最高速度（counts/秒）', fmt: v => fmt(v),                                 better: null,   def: '100msビンごとの速度の最大値' },
  { key: 'p95Speed',     label: '速度 p95（counts/秒）', fmt: v => fmt(v),                                 better: null,   def: '100msビン速度の95パーセンタイル。瞬間最大より実態に近い速さ' },
  { key: 'dirChangesPerMin', label: '方向転換 /分',  fmt: v => fmt(v, 1),                                  better: null,   def: '連続する移動ベクトルの角度差が60°以上の回数（3counts以上の動きのみ）' },
  { key: 'reversals',    label: '符号反転 回数',     fmt: v => fmt(v),                                     better: 'low',  def: 'dx または dy の符号が直前と逆転した回数。多すぎるとオーバーシュート気味' },
  { key: 'jitterRatio',  label: 'ジッター率（%）',  fmt: v => fmtPct(v),                                  better: 'low',  def: '移動サンプルのうち移動量1〜2 countsの微小な動きの割合。手ブレ・震えの目安' },
  { key: 'stillRatio',   label: '静止サンプル率（%）', fmt: v => fmtPct(v),                                better: null,   def: 'dx=dy=0 のサンプルの割合（クリックのみ等を含む）' },
  { key: 'flickCount',   label: 'フリック数',        fmt: v => fmt(v),                                     better: null,   def: `速度が ${FLICK_MIN_SPEED} counts/秒 と平均の2.5倍を両方超えたビンの塊の数` },
  { key: 'clickCount',   label: '射撃回数',          fmt: v => fmt(v),                                     better: null,   def: 'btn=1（射撃開始）の件数' },
  { key: 'clicksPerMin', label: '射撃 /分',          fmt: v => fmt(v, 1),                                  better: null,   def: '射撃回数 ÷ 区間時間（分）' },
  { key: 'avgHoldMs',    label: '平均射撃ホールド（ms）', fmt: v => fmt(v, 0),                             better: null,   def: '射撃開始→終了の平均時間。トラッキング系は長く、タップ系は短い' },
  { key: 'medianHoldMs', label: '中央値射撃ホールド（ms）', fmt: v => fmt(v, 0),                           better: null,   def: '射撃開始→終了の中央値' },
  { key: 'heldPathRatio',label: '射撃ホールド中の移動割合（%）', fmt: v => fmtPct(v),                      better: null,   def: '射撃ボタンを押している間の移動距離 ÷ 総移動距離。トラッキング系の指標' },
  { key: 'heldDirChangesPer100', label: '射撃ホールド中の方向転換 /100移動', fmt: v => fmt(v, 1),          better: 'low',  def: '射撃ホールド中（≒撃ちながら）の方向転換の密度。低いほどトラッキングが滑らか' },
  { key: 'rightRatio',   label: '右方向の割合（%）', fmt: v => fmtPct(v),                                  better: null,   def: '横移動量のうち右向きの割合' },
  { key: 'downRatio',    label: '下方向の割合（%）', fmt: v => fmtPct(v),                                  better: null,   def: '縦移動量のうち下向きの割合（リコイル補正等で偏る）' },
  { key: 'maxGapMs',     label: '最大サンプル間隔（ms）', fmt: v => fmt(v),                                better: 'low',  def: '連続サンプル間の最大の空白時間' },
  { key: 'gapCount',     label: '200ms超の空白 回数', fmt: v => fmt(v),                                    better: null,   def: 'サンプル間隔が200msを超えた回数（止まっていた・考えていた区間）' },
  { key: 'retryCount',   label: '完走までのリトライ回数', fmt: v => v ?? '―',                              better: 'low',  def: 'JSONの retryCount（ロガー記録値）' },
  /* --- ここからコーチング診断用の追加指標（定義は analyze 内のコメント参照） --- */
  { key: 'scenarioLabel', label: 'シナリオ種別',     fmt: v => v ?? '―',                                   better: null,   def: 'バースト数と中央値バースト時間から自動判定（クリック型 / スイッチ・単体追従型 / 長押しトラッキング型）' },
  { key: 'steadyCv',     label: '定常追従CV',        fmt: v => fmt(v, 2),                                  better: 'low',  def: '200ms以上のバーストについて、開始100msと終了60msを除いた中盤区間の速度CV（標準偏差÷平均）の平均。小さいほど追従が滑らか' },
  { key: 'earlyFlickOffRate', label: '先走り離脱率（%）', fmt: v => fmtPct(v),                             better: 'low',  def: '射撃終了直前45msの最大速度がバーストの定常平均速度の1.3倍を超えたバーストの割合。撃ち終わりに手が先走っている目安' },
  { key: 'initialSpeedRatio', label: '初動速度比',   fmt: v => fmt(v, 2),                                  better: null,   def: '射撃開始直後100msの平均速度 ÷ 定常平均速度。1に近いほど入りが滑らか（スイッチ／単体追従型向け）' },
  { key: 'avgLinearity', label: '平均直線性',        fmt: v => fmt(v, 2),                                  better: 'high', def: '直線距離50 counts以上のターゲット間移動（スイッチ）ごとの「始点→終点の直線距離 ÷ 軌跡長」の平均。1に近いほど最短経路' },
  { key: 'overshootRate', label: 'オーバーシュート率（%）', fmt: v => fmtPct(v),                           better: 'low',  def: '直線距離50 counts以上のスイッチで、軌跡の射影最大値が終点距離を5%以上行き過ぎた移動の割合' },
  { key: 'avgSwitchMs',  label: '平均スイッチ時間（ms）', fmt: v => fmt(v, 0),                              better: null,   def: '射撃終了→次の射撃開始までの平均時間（20counts未満の微小移動は除外）' },
  { key: 'switchTimeUpMs', label: 'スイッチ時間・上方向（ms）', fmt: v => fmt(v, 0),                       better: null,   def: '終点が始点より上（dy<0）のスイッチの平均所要時間' },
  { key: 'switchTimeDownMs', label: 'スイッチ時間・下方向（ms）', fmt: v => fmt(v, 0),                     better: null,   def: '終点が始点より下（dy>0）のスイッチの平均所要時間' },
  { key: 'switchTimeLeftMs', label: 'スイッチ時間・左方向（ms）', fmt: v => fmt(v, 0),                     better: null,   def: '終点が始点より左（dx<0）のスイッチの平均所要時間' },
  { key: 'switchTimeRightMs', label: 'スイッチ時間・右方向（ms）', fmt: v => fmt(v, 0),                    better: null,   def: '終点が始点より右（dx>0）のスイッチの平均所要時間' },
  { key: 'trackCvLeft',  label: 'トラッキングCV・左移動', fmt: v => fmt(v, 2),                             better: null,   def: '射撃ホールド中の移動サンプルのうち dx<0 のものの速度CV' },
  { key: 'trackCvRight', label: 'トラッキングCV・右移動', fmt: v => fmt(v, 2),                             better: null,   def: '射撃ホールド中の移動サンプルのうち dx>0 のものの速度CV' },
  { key: 'heldCv',       label: '保持中速度CV',      fmt: v => fmt(v, 2),                                  better: 'low',  def: '射撃ホールド中の全移動サンプルの速度CV。長押しトラッキング型の滑らかさの目安' },
  { key: 'trackTurnRate', label: 'トラッキング切り返し /分', fmt: v => fmt(v, 1),                          better: null,   def: '射撃ホールド中の方向転換（60°以上）の回数 ÷ 保持時間（分）。長押しトラッキング型専用' },
  { key: 'trackValleyRate', label: '速度の谷 /分',   fmt: v => fmt(v, 1),                                  better: 'low',  def: '射撃ホールド中の速度が両側ピークの60%未満まで落ち込む「谷」の回数 ÷ 保持時間（分）。多いと追従が断続的' },
  { key: 'trackVerticalRatio', label: '縦ブレ比率（水平移動時）', fmt: v => fmt(v, 2),                      better: 'low',  def: '射撃ホールド中の水平優位な移動における Σ|dy| / Σ|dx|。真横に動かすときの上下漏れ（長押しトラッキング型専用）' },
  { key: 'entrySpeedAvg', label: '射撃開始直前の残存速度（counts/秒）', fmt: v => fmt(v),                  better: 'low',  def: '各射撃開始の直前50msの平均速度の平均。高いほど止まり切らずに撃ち始めている' },
  { key: 'preReversalRate', label: '射撃開始直前の反転率（%）', fmt: v => fmtPct(v),                       better: 'low',  def: '射撃開始直前120ms以内に dx/dy の符号反転があった射撃の割合' },
];

/* ================= 解析 ================= */
function analyze(meta, rawSamples) {
  const samples = rawSamples
    .filter(s => Array.isArray(s) && s.length >= 4 && isFinite(s[0]))
    .map(s => ({ t: +s[0], dx: +s[1] || 0, dy: +s[2] || 0, btn: +s[3] || 0 }))
    .sort((a, b) => a.t - b.t);

  const durationMs = isFinite(+meta.durationMs) && +meta.durationMs > 0
    ? +meta.durationMs
    : (samples.length ? samples[samples.length - 1].t : 0);
  const durationSec = Math.max(durationMs / 1000, 0.001);

  // 軌跡（累積位置）
  const trajectory = [{ t: samples.length ? samples[0].t : 0, x: 0, y: 0 }];
  let x = 0, y = 0, path = 0;
  let minX = 0, maxX = 0, minY = 0, maxY = 0;
  let posDx = 0, negDx = 0, posDy = 0, negDy = 0;
  let stillCount = 0, jitterCount = 0, moveCount = 0;
  let reversals = 0, dirChanges = 0, prevAngle = null, prevDx = 0, prevDy = 0;
  let held = false, heldPath = 0, heldMoves = 0, heldDirChanges = 0, heldPrevAngle = null;

  const angleBins = new Array(ANGLE_BINS).fill(0);
  const clickDowns = [], holds = [];
  let downAt = null;

  for (const s of samples) {
    const mag = Math.hypot(s.dx, s.dy);
    path += mag;
    x += s.dx; y += s.dy;
    trajectory.push({ t: s.t, x, y, btn: s.btn });
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (s.dx > 0) posDx += s.dx; else negDx -= s.dx;
    if (s.dy > 0) posDy += s.dy; else negDy -= s.dy;

    if (s.btn === 1) { held = true; clickDowns.push(s.t); downAt = s.t; }
    if (held) { heldPath += mag; }
    if (s.btn === 2) {
      if (downAt !== null) { holds.push(s.t - downAt); downAt = null; }
      held = false;
    }
    if (s.btn === 3) held = true;

    if (mag === 0) { stillCount++; }
    else {
      moveCount++;
      if (mag <= 2) jitterCount++;
      const ang = Math.atan2(s.dy, s.dx);
      const bin = Math.floor(((ang + Math.PI) / (2 * Math.PI)) * ANGLE_BINS) % ANGLE_BINS;
      angleBins[bin] += mag;
      if (prevAngle !== null && mag >= 3 && Math.hypot(prevDx, prevDy) >= 3) {
        let diff = Math.abs(ang - prevAngle);
        if (diff > Math.PI) diff = 2 * Math.PI - diff;
        if (diff >= Math.PI / 3) dirChanges++;
      }
      if ((prevDx !== 0 && s.dx !== 0 && Math.sign(prevDx) !== Math.sign(s.dx)) ||
          (prevDy !== 0 && s.dy !== 0 && Math.sign(prevDy) !== Math.sign(s.dy))) reversals++;
      if (held) {
        heldMoves++;
        if (heldPrevAngle !== null && mag >= 3) {
          let diff = Math.abs(ang - heldPrevAngle);
          if (diff > Math.PI) diff = 2 * Math.PI - diff;
          if (diff >= Math.PI / 3) heldDirChanges++;
        }
        heldPrevAngle = ang;
      }
      prevAngle = ang; prevDx = s.dx; prevDy = s.dy;
    }
  }
  if (downAt !== null && samples.length) holds.push(samples[samples.length - 1].t - downAt);

  // 100ms ビン
  const binCount = Math.max(1, Math.ceil(durationMs / BIN_MS));
  const binDist = new Array(binCount).fill(0), binDx = new Array(binCount).fill(0), binDy = new Array(binCount).fill(0);
  const t0 = samples.length ? Math.min(0, samples[0].t) : 0;
  for (const s of samples) {
    const i = Math.min(binCount - 1, Math.max(0, Math.floor((s.t - t0) / BIN_MS)));
    binDist[i] += Math.hypot(s.dx, s.dy); binDx[i] += s.dx; binDy[i] += s.dy;
  }
  const binSpeeds = binDist.map(d => d / (BIN_MS / 1000));
  const sortedSpeeds = [...binSpeeds].sort((a, b) => a - b);
  const avgSpeed = path / durationSec;

  // フリック（閾値を超えたビンの塊）
  let flickCount = 0, inFlick = false;
  for (const v of binSpeeds) {
    const isFlick = v > FLICK_MIN_SPEED && v > avgSpeed * 2.5;
    if (isFlick && !inFlick) flickCount++;
    inFlick = isFlick;
  }

  // サンプル間隔
  let maxGapMs = 0, gapCount = 0;
  for (let i = 1; i < samples.length; i++) {
    const gap = samples[i].t - samples[i - 1].t;
    if (gap > maxGapMs) maxGapMs = gap;
    if (gap > 200) gapCount++;
  }

  /* ================================================================
     コーチング診断用の追加解析
     【定義】既存の btn 定義（1=射撃開始 / 2=射撃終了）と軌跡に沿って以下と定義する。
       バースト   = btn=1（射撃開始）から btn=2（射撃終了）までの一連の射撃区間
       スイッチ   = btn=2（射撃終了）から次の btn=1（射撃開始）までのターゲット間移動
       サンプル速度 = そのサンプルの移動量 ÷ 直前サンプルとの時間差（counts/秒）
     【速度の安定化】dt <= 0 や極端な微小 dt（5ms未満）の区間は、そのまま割ると
     速度がスパイクになるため、移動量と時間を次の区間へ持ち越してマージし、
     dt が 5ms 以上になった時点でグループ全員に平均速度を割り当てる。
     ================================================================ */
  const speeds = new Array(samples.length).fill(0);
  {
    let accDist = 0, accDt = 0, groupStart = 1;
    const flush = (endExclusive) => {
      if (accDt > 0) {
        const v = accDist / (accDt / 1000);
        for (let j = groupStart; j < endExclusive; j++) speeds[j] = v;
      }
      accDist = 0; accDt = 0;
    };
    for (let i = 1; i < samples.length; i++) {
      const dt = samples[i].t - samples[i - 1].t;
      accDist += Math.hypot(samples[i].dx, samples[i].dy);
      accDt += Math.max(dt, 0);
      if (dt >= 5) { flush(i + 1); groupStart = i + 1; }
    }
    flush(samples.length);
  }
  const meanOf = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const cvOf = (arr) => {
    if (arr.length < 3) return null;
    const m = meanOf(arr);
    if (!m || m <= 0) return null;
    const sd = Math.sqrt(arr.reduce((a, v) => a + (v - m) * (v - m), 0) / arr.length);
    return sd / m;
  };

  // ---- バースト分割 ----
  const bursts = [];   // {startIdx,endIdx,startT,endT,durMs,steadyCv,steadyMean,flickOff}
  {
    let bStart = -1;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].btn === 1 && bStart < 0) bStart = i;
      if (samples[i].btn === 2 && bStart >= 0) { bursts.push({ startIdx: bStart, endIdx: i }); bStart = -1; }
    }
    if (bStart >= 0) bursts.push({ startIdx: bStart, endIdx: samples.length - 1 });
  }
  let flickOffCount = 0, flickBase = 0;
  for (const b of bursts) {
    b.startT = samples[b.startIdx].t;
    b.endT = samples[b.endIdx].t;
    b.durMs = b.endT - b.startT;
    // 定常区間: 最初の100msと最後の60msを除いた中盤
    const steadySpeeds = [], allSpeeds = [];
    for (let i = b.startIdx; i <= b.endIdx; i++) {
      allSpeeds.push(speeds[i]);
      if (samples[i].t > b.startT + 100 && samples[i].t < b.endT - 60) steadySpeeds.push(speeds[i]);
    }
    b.steadyCv = b.durMs >= 200 ? cvOf(steadySpeeds) : null;   // 200ms未満のクリック系はスキップ
    b.steadyMean = steadySpeeds.length ? meanOf(steadySpeeds) : meanOf(allSpeeds);
    // 初動速度比: 射撃開始直後100msの平均速度 ÷ 定常平均速度（1に近いほど入りが滑らか）
    const initSpeeds = [];
    for (let i = b.startIdx; i <= b.endIdx; i++) {
      if (samples[i].t <= b.startT + 100) initSpeeds.push(speeds[i]);
    }
    b.initRatio = (initSpeeds.length && b.steadyMean > 0) ? meanOf(initSpeeds) / b.steadyMean : null;
    // 先走り離脱: 射撃終了直前45ms以内の最大速度が定常平均速度の1.3倍超
    let lastMax = 0, hasLast = false;
    for (let i = b.startIdx; i <= b.endIdx; i++) {
      if (samples[i].t >= b.endT - 45) { lastMax = Math.max(lastMax, speeds[i]); hasLast = true; }
    }
    b.flickOff = hasLast && b.steadyMean > 0 && lastMax > b.steadyMean * 1.3;
    if (hasLast && b.steadyMean > 0) { flickBase++; if (b.flickOff) flickOffCount++; }
  }
  const steadyCvs = bursts.map(b => b.steadyCv).filter(v => v !== null);
  const steadyCv = steadyCvs.length ? meanOf(steadyCvs) : null;
  const earlyFlickOffRate = flickBase ? (flickOffCount / flickBase) * 100 : null;
  const initRatios = bursts.map(b => b.initRatio).filter(v => v !== null && isFinite(v));
  const initialSpeedRatio = initRatios.length ? meanOf(initRatios) : null;

  // ---- シナリオ種別の自動判定 ----
  //   クリック型: バースト5回以上 かつ 中央値バースト時間 < 80ms
  //   スイッチ／単体追従型: バースト5回以上 かつ 中央値バースト時間 >= 80ms
  //   長押しトラッキング型: バースト5回未満（ほぼ常時ホールド）
  const medianBurstMs = median(bursts.map(b => b.durMs));
  let scenarioType, scenarioLabel;
  if (bursts.length < 5) { scenarioType = 'tracking'; scenarioLabel = '長押しトラッキング型（Tracking）'; }
  else if (medianBurstMs < 80) { scenarioType = 'clicking'; scenarioLabel = 'クリック型（Clicking）'; }
  else { scenarioType = 'switch'; scenarioLabel = 'スイッチ／単体追従型（TS / Skeet等）'; }

  // ---- スイッチ（ターゲット間移動）分割 ----
  const switches = [];   // {durMs,dx,dy,dist,pathLen,linearity,overshoot}
  for (let k = 0; k + 1 < bursts.length; k++) {
    const relIdx = bursts[k].endIdx, pressIdx = bursts[k + 1].startIdx;
    // trajectory[i+1] が samples[i] を適用した後の位置
    const A = trajectory[relIdx + 1], B = trajectory[pressIdx + 1];
    if (!A || !B) continue;
    const vx = B.x - A.x, vy = B.y - A.y;
    const dist = Math.hypot(vx, vy);
    if (dist < 20) continue;   // 微小移動はスイッチとみなさない
    let pathLen = 0, maxProj = 0;
    for (let i = relIdx + 1; i <= pressIdx; i++) pathLen += Math.hypot(samples[i].dx, samples[i].dy);
    for (let j = relIdx + 1; j <= pressIdx + 1; j++) {
      const p = trajectory[j];
      const proj = ((p.x - A.x) * vx + (p.y - A.y) * vy) / dist;   // 終点距離で正規化した射影
      if (proj > maxProj) maxProj = proj;
    }
    switches.push({
      startT: samples[relIdx].t,
      durMs: samples[pressIdx].t - samples[relIdx].t,
      dx: vx, dy: vy, dist, pathLen,
      linearity: pathLen > 0 ? dist / pathLen : null,
      overshoot: maxProj > dist * 1.05,   // 終点距離を5%以上行き過ぎた
    });
  }
  // 直線性・オーバーシュート率は、直線距離50 counts以上のスイッチのみを対象にする
  // （極短距離の移動は射影ノイズで外れ値になりやすいため除外。時間系の指標は従来通り20 counts以上）
  const switchesLong = switches.filter(s => s.dist >= 50);
  const overshootRate = switchesLong.length ? (switchesLong.filter(s => s.overshoot).length / switchesLong.length) * 100 : null;
  const avgLinearity = switchesLong.length ? meanOf(switchesLong.map(s => s.linearity).filter(v => v !== null)) : null;
  const avgSwitchMs = switches.length ? meanOf(switches.map(s => s.durMs)) : null;
  const dirTime = (pred) => {
    const arr = switches.filter(pred).map(s => s.durMs);
    return arr.length ? meanOf(arr) : null;
  };
  const switchTimeUpMs = dirTime(s => s.dy < 0);
  const switchTimeDownMs = dirTime(s => s.dy > 0);
  const switchTimeLeftMs = dirTime(s => s.dx < 0);
  const switchTimeRightMs = dirTime(s => s.dx > 0);

  // ---- 押下中トラッキングの左右CV（dx の符号で分割） ----
  const heldSpeeds = { left: [], right: [] };
  {
    let isHeld = false;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.btn === 1 || s.btn === 3) isHeld = true;
      if (isHeld && speeds[i] > 0) {
        if (s.dx < 0) heldSpeeds.left.push(speeds[i]);
        else if (s.dx > 0) heldSpeeds.right.push(speeds[i]);
      }
      if (s.btn === 2) isHeld = false;
    }
  }
  const trackCvLeft = cvOf(heldSpeeds.left);
  const trackCvRight = cvOf(heldSpeeds.right);

  // ---- 射撃ホールド中の系列（長押しトラッキング型の専用指標） ----
  // heldSeries: ホールド中サンプルの {t, v（速度）, dx, dy}
  const heldSeries = [];
  {
    let isHeld = false;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.btn === 1 || s.btn === 3) isHeld = true;
      if (isHeld) heldSeries.push({ t: s.t, v: speeds[i], dx: s.dx, dy: s.dy });
      if (s.btn === 2) isHeld = false;
    }
  }
  const heldDurMs = bursts.reduce((a, b) => a + b.durMs, 0);
  const heldMinutes = Math.max(heldDurMs / 60000, 0.001);
  const heldCv = cvOf(heldSeries.map(h => h.v).filter(v => v > 0));
  // 前半 / 後半の保持中CV（トラッキング型の後半悪化評価用）
  const tStart = samples.length ? samples[0].t : 0;
  const tMid = tStart + durationMs / 2;
  const heldCvFirst = cvOf(heldSeries.filter(h => h.t < tMid).map(h => h.v).filter(v => v > 0));
  const heldCvSecond = cvOf(heldSeries.filter(h => h.t >= tMid).map(h => h.v).filter(v => v > 0));
  const heldCvWorsen = (heldCvFirst && heldCvSecond && heldCvFirst > 0)
    ? ((heldCvSecond - heldCvFirst) / heldCvFirst) * 100 : null;
  // 切り返し頻度: ホールド中の方向転換（連続移動ベクトルの角度差60°以上）÷ 保持時間
  let trackTurns = 0;
  {
    let pAng = null, pMag = 0;
    for (const h of heldSeries) {
      const mag = Math.hypot(h.dx, h.dy);
      if (mag < 3) continue;
      const ang = Math.atan2(h.dy, h.dx);
      if (pAng !== null && pMag >= 3) {
        let diff = Math.abs(ang - pAng);
        if (diff > Math.PI) diff = 2 * Math.PI - diff;
        if (diff >= Math.PI / 3) trackTurns++;
      }
      pAng = ang; pMag = mag;
    }
  }
  const trackTurnRate = trackTurns / heldMinutes;
  // 速度の谷: 平滑化した保持中速度で、両側ピークの60%未満まで落ち込む極小の数 ÷ 保持時間
  let trackValleys = 0;
  {
    const vs = movingAverage(heldSeries.map(h => h.v).filter(v => v > 0), 5);
    const cand = [];
    for (let i = 1; i + 1 < vs.length; i++) {
      if (vs[i] > 0 && vs[i] <= vs[i - 1] && vs[i] < vs[i + 1]) cand.push(i);
    }
    for (let c = 0; c < cand.length; c++) {
      const i = cand[c];
      const from = c === 0 ? 0 : cand[c - 1];
      const to = c + 1 < cand.length ? cand[c + 1] : vs.length - 1;
      const prevPeak = Math.max(...vs.slice(from, i + 1));
      const nextPeak = Math.max(...vs.slice(i, to + 1));
      if (vs[i] < 0.6 * Math.min(prevPeak, nextPeak)) trackValleys++;
    }
  }
  const trackValleyRate = trackValleys / heldMinutes;
  // 縦ブレ比率: 水平優位（|dx| >= |dy|）なホールド中移動における Σ|dy| / Σ|dx|
  let trackVerticalRatio = null;
  {
    let sx = 0, sy = 0;
    for (const h of heldSeries) {
      if (h.dx !== 0 && Math.abs(h.dx) >= Math.abs(h.dy)) { sx += Math.abs(h.dx); sy += Math.abs(h.dy); }
    }
    if (sx > 0) trackVerticalRatio = sy / sx;
  }

  // ---- 押下直前の残存速度と直前反転率（クリック型の止め甘さ用） ----
  const entrySpeeds = [];
  let preReversalHits = 0, pressCount = 0;
  for (const b of bursts) {
    pressCount++;
    const pT = b.startT;
    const winSpeeds = [];
    for (let i = Math.max(1, b.startIdx - 40); i < b.startIdx; i++) {
      if (samples[i].t >= pT - 50) winSpeeds.push(speeds[i]);
    }
    if (winSpeeds.length) entrySpeeds.push(meanOf(winSpeeds));
    let reversed = false;
    let pDx = 0, pDy = 0;
    for (let i = Math.max(0, b.startIdx - 60); i < b.startIdx; i++) {
      const s = samples[i];
      if (s.t < pT - 120) { pDx = s.dx; pDy = s.dy; continue; }
      if ((pDx !== 0 && s.dx !== 0 && Math.sign(pDx) !== Math.sign(s.dx)) ||
          (pDy !== 0 && s.dy !== 0 && Math.sign(pDy) !== Math.sign(s.dy))) reversed = true;
      if (s.dx !== 0) pDx = s.dx;
      if (s.dy !== 0) pDy = s.dy;
    }
    if (reversed) preReversalHits++;
  }
  const entrySpeedAvg = entrySpeeds.length ? meanOf(entrySpeeds) : null;
  const preReversalRate = pressCount ? (preReversalHits / pressCount) * 100 : null;

  // ---- 前半 vs 終盤（疲労・失速の検出用） ----
  // 終盤ウィンドウ: 60秒以上なら後半30秒、20秒以上ならラスト10秒、それ未満は後半分。
  // 比較相手は「前半（区間の前半分）」とする（仕様の「前半より悪化」に対応）。
  function windowStats(fromMs, toMs) {
    const bs = bursts.filter(b => b.startT >= fromMs && b.startT < toMs);
    const ss = switches.filter(s => s.startT >= fromMs && s.startT < toMs);
    const cvs = bs.map(b => b.steadyCv).filter(v => v !== null);
    return {
      avgBurstMs: bs.length ? meanOf(bs.map(b => b.durMs)) : null,
      avgSwitchMs: ss.length ? meanOf(ss.map(s => s.durMs)) : null,
      steadyCv: cvs.length ? meanOf(cvs) : null,
    };
  }
  const halfMs = durationMs / 2;
  const lateLen = durationMs >= 60000 ? 30000 : durationMs >= 20000 ? 10000 : halfMs;
  const earlyStats = windowStats(0, halfMs);
  const lateStats = windowStats(durationMs - lateLen, durationMs + 1);
  // 悪化率（%）: バースト時間・スイッチ時間・定常CVはいずれも「増える＝悪化」とみなす
  const worsenPct = (early, late) => (early && late && early > 0) ? ((late - early) / early) * 100 : null;
  const fatigue = {
    lateLabel: durationMs >= 60000 ? '後半30秒' : durationMs >= 20000 ? 'ラスト10秒' : '後半',
    burst: worsenPct(earlyStats.avgBurstMs, lateStats.avgBurstMs),
    switch: worsenPct(earlyStats.avgSwitchMs, lateStats.avgSwitchMs),
    cv: worsenPct(earlyStats.steadyCv, lateStats.steadyCv),
    early: earlyStats, late: lateStats,
  };
  const fatigueValues = [fatigue.burst, fatigue.switch, fatigue.cv].filter(v => v !== null);
  const maxWorsen = fatigueValues.length ? Math.max(...fatigueValues) : null;

  // ---- 前半50% vs 後半50% の変化率（カルテ・AIコーチ用） ----
  const secondStats = windowStats(halfMs, durationMs + 1);
  const halfCompare = {
    burst: worsenPct(earlyStats.avgBurstMs, secondStats.avgBurstMs),
    switch: worsenPct(earlyStats.avgSwitchMs, secondStats.avgSwitchMs),
    cv: worsenPct(earlyStats.steadyCv, secondStats.steadyCv),
    first: earlyStats, second: secondStats,
  };

  // ---- 10秒ブロック推移（カルテ・AIコーチ用） ----
  const blocks10 = [];
  for (let bs = 0; bs < durationMs && blocks10.length < 36; bs += 10000) {
    const st = windowStats(bs, Math.min(bs + 10000, durationMs + 1));
    const hs = heldSeries
      .filter(h => h.t >= tStart + bs && h.t < tStart + Math.min(bs + 10000, durationMs + 1))
      .map(h => h.v).filter(v => v > 0);
    blocks10.push({ startSec: Math.round(bs / 1000), ...st, heldCv: cvOf(hs) });
  }

  const metrics = {
    score: meta.score ?? null,
    accuracy: meta.accuracy ?? null,
    durationSec, sampleCount: samples.length,
    samplesPerSec: samples.length / durationSec,
    path, netDisp: Math.hypot(x, y),
    efficiency: path > 0 ? (Math.hypot(x, y) / path) * 100 : 0,
    avgSpeed, peakSpeed: binSpeeds.length ? Math.max(...binSpeeds) : 0,
    p95Speed: percentile(sortedSpeeds, 0.95),
    dirChangesPerMin: dirChanges / (durationSec / 60),
    reversals, jitterRatio: moveCount ? (jitterCount / moveCount) * 100 : 0,
    stillRatio: samples.length ? (stillCount / samples.length) * 100 : 0,
    flickCount,
    clickCount: clickDowns.length, clicksPerMin: clickDowns.length / (durationSec / 60),
    avgHoldMs: holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : 0,
    medianHoldMs: median(holds),
    heldPathRatio: path > 0 ? (heldPath / path) * 100 : 0,
    heldDirChangesPer100: heldMoves ? (heldDirChanges / heldMoves) * 100 : 0,
    rightRatio: (posDx + negDx) > 0 ? (posDx / (posDx + negDx)) * 100 : 0,
    downRatio: (posDy + negDy) > 0 ? (posDy / (posDy + negDy)) * 100 : 0,
    maxGapMs, gapCount,
    retryCount: meta.retryCount ?? null,
    steadyCv, earlyFlickOffRate, overshootRate, avgLinearity, avgSwitchMs,
    switchTimeUpMs, switchTimeDownMs, switchTimeLeftMs, switchTimeRightMs,
    trackCvLeft, trackCvRight, entrySpeedAvg, preReversalRate,
    scenarioType, scenarioLabel, initialSpeedRatio,
    heldCv, trackTurnRate, trackValleyRate, trackVerticalRatio,
  };

  return {
    metrics, trajectory, angleBins, clickDowns, holds,
    bounds: { minX, maxX, minY, maxY },
    bins: { binDist, binDx, binDy, binSpeeds, t0 },
    samples, speeds,
    coach: {
      bursts, switches, fatigue, maxWorsen,
      scenarioType, scenarioLabel, medianBurstMs,
      halfCompare, blocks10,
      track: { heldCv, heldCvFirst, heldCvSecond, heldCvWorsen, trackTurnRate, trackValleyRate, trackVerticalRatio },
    },
  };
}

/* ================= 読み込み ================= */
function setMessage(text, isError = false) {
  els.loadMessage.textContent = text;
  els.loadMessage.classList.toggle('error', isError);
}

function addRun(name, meta, rawSamples) {
  const result = analyze(meta, rawSamples);
  const run = {
    id: state.nextId++,
    name,
    color: PALETTE[(state.nextId - 2) % PALETTE.length] || PALETTE[0],
    meta, visible: true,
    ...result,
  };
  run.color = PALETTE[(run.id - 1) % PALETTE.length];
  state.runs.push(run);
  state.activeId = run.id;
  return run;
}

async function loadFiles(fileList) {
  const files = [...fileList].filter(f => /\.json$/i.test(f.name) || f.type.includes('json'));
  if (!files.length) { setMessage('JSONファイルが見つかりませんでした。', true); return; }
  const errors = [];
  let loaded = 0;
  for (const file of files) {
    try {
      const text = await file.text();
      // UTF-8 BOM を除去してからパースする（必須処理）
      const data = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (!data || !Array.isArray(data.samples)) throw new Error('samples 配列がありません');
      const scenario = data.scenario || file.name.replace(/\.json$/i, '');
      addRun(`${scenario}（${file.name}）`, data, data.samples);
      loaded++;
    } catch (e) {
      errors.push(`${file.name}: ${e.message}`);
    }
  }
  if (loaded) setMessage(`${loaded} 件のランを読み込みました。` + (errors.length ? `\n失敗: ${errors.join(' / ')}` : ''), errors.length > 0);
  else setMessage(`読み込みに失敗しました。\n${errors.join('\n')}`, true);
  renderAll();
}

/* ================= サンプルデータ（試用） ================= */
function synthSamples(kind) {
  const samples = [];
  let t = 0;
  const rnd = (a) => (Math.random() * 2 - 1) * a;
  if (kind === 'tracking') {
    samples.push([0, 0, 0, 1]);
    let px = 0, py = 0;
    for (let i = 1; i <= 3600; i++) {
      t = i * 16;
      const tx = Math.sin(t / 900) * 900, ty = Math.cos(t / 1300) * 420;
      const dx = Math.round((tx - px) / 6 + rnd(3)), dy = Math.round((ty - py) / 6 + rnd(3));
      px += dx; py += dy;
      samples.push([t, dx, dy, 3]);
    }
    samples.push([t + 16, 0, 0, 2]);
  } else {
    for (let seg = 0; seg < 55; seg++) {
      const fx = Math.round(rnd(700)), fy = Math.round(rnd(380));
      samples.push([t, fx, fy, 0]); t += 24;
      for (let c = 0; c < 4; c++) { samples.push([t, Math.round(rnd(28)), Math.round(rnd(18)), 0]); t += 16; }
      samples.push([t, 0, 0, 1]); t += 90 + Math.random() * 80;
      samples.push([t, 0, 0, 2]); t += 260 + Math.random() * 220;
    }
  }
  return samples;
}
function loadDemo() {
  addRun('サンプル: トラッキング（滑らか）', {
    scenario: 'Demo Tracking', score: '4152.15', accuracy: '92.1%', sensitivity: 'cm/360 60.0',
    durationMs: 57800, retryCount: 1,
  }, synthSamples('tracking'));
  addRun('サンプル: フリック＆クリック（跳ねる）', {
    scenario: 'Demo Flicks', score: '2890.40', accuracy: '78.3%', sensitivity: 'cm/360 43.5',
    durationMs: 34000, retryCount: 4,
  }, synthSamples('flick'));
  setMessage('サンプルランを2件読み込みました。自分のJSONと並べて比較もできます。');
  renderAll();
}

/* ================= Canvas 共通 ================= */
function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 600;
  const cssH = parseInt(canvas.getAttribute('height'), 10) || 260;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.height = cssH + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  return { ctx, w: cssW, h: cssH };
}
function drawGrid(ctx, w, h, padL, padR, padT, padB, yMax, yLabel) {
  const iw = w - padL - padR, ih = h - padT - padB;
  ctx.strokeStyle = '#232c40'; ctx.fillStyle = '#8b96ac';
  ctx.font = '11px Consolas, monospace'; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih - (ih * i) / 4;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(fmt(yMax * i / 4), padL - 6, y + 4);
  }
  ctx.textAlign = 'left';
  if (yLabel) ctx.fillText(yLabel, padL, padT - 8);
  return { iw, ih };
}
function linePath(ctx, pts) {
  ctx.beginPath();
  pts.forEach((p, i) => i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]));
  ctx.stroke();
}

/* ================= 描画：詳細ラン ================= */
function activeRun() { return state.runs.find(r => r.id === state.activeId) || null; }
function visibleRuns() { return state.runs.filter(r => r.visible); }

function drawTrajectory(run) {
  const { ctx, w, h } = setupCanvas(els.trajectory);
  const pad = 26, { minX, maxX, minY, maxY } = run.bounds;
  const spanX = Math.max(maxX - minX, 1), spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const ox = pad + ((w - pad * 2) - spanX * scale) / 2, oy = pad + ((h - pad * 2) - spanY * scale) / 2;
  const X = (v) => ox + (v - minX) * scale, Y = (v) => oy + (v - minY) * scale;
  // 原点（開始点）の十字
  ctx.strokeStyle = '#232c40'; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(X(0), pad / 2); ctx.lineTo(X(0), h - pad / 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(pad / 2, Y(0)); ctx.lineTo(w - pad / 2, Y(0)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = run.color; ctx.lineWidth = 1.4; ctx.globalAlpha = 0.9;
  linePath(ctx, run.trajectory.map(p => [X(p.x), Y(p.y)]));
  ctx.globalAlpha = 1;
  for (const p of run.trajectory) {
    if (p.btn === 1) {
      ctx.fillStyle = '#3ddc84'; ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 3.4, 0, Math.PI * 2); ctx.fill();
    } else if (p.btn === 2) {
      ctx.fillStyle = '#ff5d6c';
      const cx = X(p.x), cy = Y(p.y);
      ctx.beginPath(); ctx.moveTo(cx, cy - 4.4); ctx.lineTo(cx - 4, cy + 3.4); ctx.lineTo(cx + 4, cy + 3.4); ctx.closePath(); ctx.fill();
    }
  }
  ctx.fillStyle = '#e8ecf4'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'left';
  ctx.fillText(`範囲 X: ${fmt(maxX - minX)} counts / Y: ${fmt(maxY - minY)} counts`, 10, h - 8);
}

function drawHeatmap(run) {
  const { ctx, w, h } = setupCanvas(els.heatmap);
  const cols = 56, rows = 34, pad = 10;
  const { minX, maxX, minY, maxY } = run.bounds;
  const spanX = Math.max(maxX - minX, 1), spanY = Math.max(maxY - minY, 1);
  const cells = new Array(cols * rows).fill(0);
  for (const p of run.trajectory) {
    const cx = Math.min(cols - 1, Math.floor(((p.x - minX) / spanX) * cols));
    const cy = Math.min(rows - 1, Math.floor(((p.y - minY) / spanY) * rows));
    cells[cy * cols + cx]++;
  }
  const max = Math.max(...cells, 1);
  const cw = (w - pad * 2) / cols, ch = (h - pad * 2) / rows;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const v = cells[r * cols + c];
    if (!v) continue;
    const a = Math.log1p(v) / Math.log1p(max);
    ctx.fillStyle = `rgba(255,176,46,${(a * 0.95).toFixed(3)})`;
    ctx.fillRect(pad + c * cw, pad + r * ch, Math.ceil(cw), Math.ceil(ch));
  }
  ctx.strokeStyle = '#232c40'; ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);
}

function drawSpeed(run) {
  const { ctx, w, h } = setupCanvas(els.speed);
  const smooth = parseInt(els.smoothRange.value, 10);
  const speeds = movingAverage(run.bins.binSpeeds, smooth);
  const yMax = Math.max(...speeds, 1) * 1.1;
  const { iw, ih } = drawGrid(ctx, w, h, 56, 12, 22, 24, yMax, 'counts/秒');
  const padL = 56, padT = 22;
  const pts = speeds.map((v, i) => [padL + (i / Math.max(speeds.length - 1, 1)) * iw, padT + ih - (v / yMax) * ih]);
  ctx.strokeStyle = run.color; ctx.lineWidth = 1.6;
  linePath(ctx, pts);
  ctx.lineTo(padL + iw, padT + ih); ctx.lineTo(padL, padT + ih); ctx.closePath();
  ctx.fillStyle = run.color + '2e'; ctx.fill();
  ctx.fillStyle = '#8b96ac'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'right';
  ctx.fillText(fmt(run.metrics.durationSec, 1) + ' 秒', w - 12, h - 6);
}

function drawClicks(run) {
  const { ctx, w, h } = setupCanvas(els.click);
  const dur = Math.max(run.metrics.durationSec * 1000, 1);
  const padL = 16, padR = 16, midY = h / 2, barH = 44;
  ctx.strokeStyle = '#232c40';
  ctx.beginPath(); ctx.moveTo(padL, midY); ctx.lineTo(w - padR, midY); ctx.stroke();
  const X = (t) => padL + (t / dur) * (w - padL - padR);
  // 保持バー
  let downAt = null;
  ctx.fillStyle = '#3ddc8488';
  for (const s of run.samples) {
    if (s.btn === 1) downAt = s.t;
    if (s.btn === 2 && downAt !== null) {
      ctx.fillRect(X(downAt), midY - barH / 2, Math.max(X(s.t) - X(downAt), 2), barH);
      downAt = null;
    }
  }
  if (downAt !== null) ctx.fillRect(X(downAt), midY - barH / 2, 3, barH);
  // 押下マーカー
  ctx.fillStyle = '#3ddc84';
  for (const t of run.clickDowns) { ctx.beginPath(); ctx.arc(X(t), midY - barH / 2 - 12, 3, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#8b96ac'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'left';
  ctx.fillText(`射撃 ${run.metrics.clickCount} 回 / 平均ホールド ${fmt(run.metrics.avgHoldMs)} ms`, padL, 18);
  ctx.textAlign = 'right'; ctx.fillText(fmt(run.metrics.durationSec, 1) + ' 秒', w - padR, h - 8);
}

function drawAngles(run) {
  const { ctx, w, h } = setupCanvas(els.angle);
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 28;
  const max = Math.max(...run.angleBins, 1);
  ctx.strokeStyle = '#232c40'; ctx.fillStyle = '#8b96ac'; ctx.font = '11px Consolas, monospace';
  for (const f of [0.33, 0.66, 1]) { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, Math.PI * 2); ctx.stroke(); }
  ctx.textAlign = 'center';
  ctx.fillText('上', cx, cy - R - 8); ctx.fillText('下', cx, cy + R + 16);
  ctx.textAlign = 'left'; ctx.fillText('右', cx + R + 6, cy + 4);
  ctx.textAlign = 'right'; ctx.fillText('左', cx - R - 6, cy + 4);
  for (let i = 0; i < ANGLE_BINS; i++) {
    // bin 0 は -x 方向（左）から反時計回り相当。画面座標（y下向き）に合わせてそのまま描く
    const a0 = -Math.PI + (i / ANGLE_BINS) * Math.PI * 2;
    const a1 = -Math.PI + ((i + 1) / ANGLE_BINS) * Math.PI * 2;
    const r = R * Math.sqrt(run.angleBins[i] / max);
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, a0, a1); ctx.closePath();
    ctx.fillStyle = run.color + 'aa'; ctx.fill();
    ctx.strokeStyle = '#0b0e13'; ctx.stroke();
  }
}

function drawDxDy(run) {
  const { ctx, w, h } = setupCanvas(els.dxdy);
  const { binDx, binDy } = run.bins;
  const peak = Math.max(1, ...binDx.map(Math.abs), ...binDy.map(Math.abs)) * 1.1;
  const padL = 56, padR = 12, padT = 22, padB = 24, iw = w - padL - padR, ih = h - padT - padB;
  const midY = padT + ih / 2;
  ctx.strokeStyle = '#232c40'; ctx.fillStyle = '#8b96ac'; ctx.font = '11px Consolas, monospace';
  ctx.beginPath(); ctx.moveTo(padL, midY); ctx.lineTo(w - padR, midY); ctx.stroke();
  ctx.textAlign = 'right';
  ctx.fillText('+' + fmt(peak), padL - 6, padT + 10);
  ctx.fillText('-' + fmt(peak), padL - 6, padT + ih);
  ctx.fillText('0', padL - 6, midY + 4);
  const toPts = (arr) => arr.map((v, i) => [padL + (i / Math.max(arr.length - 1, 1)) * iw, midY - (v / peak) * (ih / 2)]);
  ctx.strokeStyle = '#39d0ff'; ctx.lineWidth = 1.4; linePath(ctx, toPts(binDx));
  ctx.strokeStyle = '#ffb02e'; linePath(ctx, toPts(binDy));
  ctx.fillStyle = '#39d0ff'; ctx.textAlign = 'left'; ctx.fillText('― dx（横）', padL + 4, padT - 8);
  ctx.fillStyle = '#ffb02e'; ctx.fillText('― dy（縦）', padL + 84, padT - 8);
}

/* ================= 描画：重ね合わせ ================= */
function overlaySeries(run, metric) {
  const { binDist, binDx, binDy } = run.bins;
  const out = new Array(binDist.length);
  let cum = 0;
  for (let i = 0; i < binDist.length; i++) {
    cum += binDist[i];
    out[i] = metric === 'speed' ? binDist[i] / (BIN_MS / 1000)
      : metric === 'cumdist' ? cum
      : metric === 'dx' ? binDx[i] : binDy[i];
  }
  return out;
}
function drawOverlay() {
  const { ctx, w, h } = setupCanvas(els.overlay);
  const runs = visibleRuns();
  const metric = els.overlayMetric.value;
  els.overlayMeta.textContent = runs.length ? `${runs.length} 件を表示中` : '表示中のランがありません';
  if (!runs.length) return;
  const series = runs.map(r => overlaySeries(r, metric));
  const yMax = Math.max(1, ...series.flatMap(s => s.map(Math.abs))) * 1.1;
  const padL = 62, padR = 12, padT = 26, padB = 24, iw = w - padL - padR, ih = h - padT - padB;
  const maxLen = Math.max(...series.map(s => s.length));
  const yZero = metric === 'dx' || metric === 'dy' ? padT + ih / 2 : padT + ih;
  const yScale = metric === 'dx' || metric === 'dy' ? (ih / 2) / yMax : ih / yMax;
  ctx.strokeStyle = '#232c40'; ctx.fillStyle = '#8b96ac'; ctx.font = '11px Consolas, monospace';
  ctx.beginPath(); ctx.moveTo(padL, yZero); ctx.lineTo(w - padR, yZero); ctx.stroke();
  ctx.textAlign = 'right'; ctx.fillText(fmt(yMax), padL - 6, padT + 4);
  ctx.fillText('0', padL - 6, yZero + 4);
  runs.forEach((run, ri) => {
    const s = series[ri];
    const pts = s.map((v, i) => [padL + (i / Math.max(maxLen - 1, 1)) * iw, yZero - v * yScale]);
    ctx.strokeStyle = run.color; ctx.lineWidth = 1.5; linePath(ctx, pts);
    // 凡例
    ctx.fillStyle = run.color;
    const lx = padL + ri * 190;
    ctx.fillRect(lx, 6, 14, 4);
    ctx.fillStyle = '#e8ecf4'; ctx.textAlign = 'left';
    ctx.fillText(run.meta.scenario || run.name, lx + 19, 12);
  });
  ctx.fillStyle = '#8b96ac'; ctx.textAlign = 'right';
  ctx.fillText('時間（秒）→', w - padR, h - 6);
}
function drawOverlayTrajectory() {
  const { ctx, w, h } = setupCanvas(els.overlayTrajectory);
  const runs = visibleRuns();
  if (!runs.length) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const r of runs) {
    minX = Math.min(minX, r.bounds.minX); maxX = Math.max(maxX, r.bounds.maxX);
    minY = Math.min(minY, r.bounds.minY); maxY = Math.max(maxY, r.bounds.maxY);
  }
  const pad = 26, spanX = Math.max(maxX - minX, 1), spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const ox = pad + ((w - pad * 2) - spanX * scale) / 2, oy = pad + ((h - pad * 2) - spanY * scale) / 2;
  const X = (v) => ox + (v - minX) * scale, Y = (v) => oy + (v - minY) * scale;
  for (const run of runs) {
    ctx.strokeStyle = run.color; ctx.lineWidth = 1.3; ctx.globalAlpha = 0.75;
    linePath(ctx, run.trajectory.map(p => [X(p.x), Y(p.y)]));
  }
  ctx.globalAlpha = 1;
}

/* ================= テーブル・カード ================= */
function bestRunIds(def) {
  if (!def.better || state.runs.length < 2) return new Set();
  let best = null, ids = new Set();
  for (const r of state.runs) {
    const v = r.metrics[def.key];
    if (typeof v !== 'number' || !isFinite(v)) continue;
    if (best === null || (def.better === 'high' ? v > best : v < best)) { best = v; ids = new Set([r.id]); }
    else if (v === best) ids.add(r.id);
  }
  return ids;
}
function renderCompare() {
  if (state.runs.length < 2) { els.compareTable.innerHTML = '<tbody><tr><td>2件以上読み込むと比較できます。</td></tr></tbody>'; return; }
  const head = '<thead><tr><th>指標</th>' + state.runs.map(r =>
    `<th><span class="run-head"><span class="run-color" style="background:${r.color}"></span>${esc(r.meta.scenario || r.name)}</span></th>`).join('') + '</tr></thead>';
  const rows = METRIC_DEFS.map(def => {
    const best = bestRunIds(def);
    const cells = state.runs.map(r => {
      const v = r.metrics[def.key];
      const num = typeof v === 'number' ? def.fmt(v) : (v ?? '―');
      return `<td class="${best.has(r.id) ? 'best' : ''}">${esc(num)}</td>`;
    }).join('');
    return `<tr><th>${esc(def.label)}</th>${cells}</tr>`;
  }).join('');
  els.compareTable.innerHTML = head + '<tbody>' + rows + '</tbody>';
}
function renderDetail(run) {
  els.detailTitle.textContent = run.meta.scenario || run.name;
  els.detailBadge.hidden = false;
  els.detailBadge.textContent = run.metrics.scenarioLabel;
  els.detailBadge.className = 'scenario-badge ' + run.metrics.scenarioType;
  const m = run.meta;
  els.detailMeta.textContent = [
    m.csvCreatedAt ? `CSV: ${m.csvCreatedAt}` : '',
    m.sensitivity ? `感度: ${m.sensitivity}` : '',
    m.fov ? `FOV: ${m.fov}` : '',
    m.csvFile ? `ファイル: ${m.csvFile}` : '',
  ].filter(Boolean).join('　/　');

  const v = run.metrics;
  const cards = [
    ['スコア', v.score ?? '―', `命中率 ${v.accuracy ?? '―'}`],
    ['区間時間', fmt(v.durationSec, 1) + ' 秒', `${fmt(v.sampleCount)} サンプル`],
    ['総移動距離', fmt(v.path) + '', 'counts'],
    ['平均速度', fmt(v.avgSpeed), 'counts/秒（p95: ' + fmt(v.p95Speed) + '）'],
    ['ジッター率', fmtPct(v.jitterRatio), '微小な震えの割合'],
    ['方向転換', fmt(v.dirChangesPerMin, 1) + ' /分', `符号反転 ${fmt(v.reversals)} 回`],
    ['射撃', fmt(v.clickCount) + ' 回', `平均ホールド ${fmt(v.avgHoldMs)} ms`],
    ['フリック', fmt(v.flickCount) + ' 回', `射撃ホールド中の移動 ${fmtPct(v.heldPathRatio)}`],
  ];
  els.statCards.innerHTML = cards.map(([label, value, sub]) =>
    `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${esc(sub)}</div></div>`).join('');

  els.detailTable.innerHTML = '<thead><tr><th>指標</th><th>値</th><th>定義</th></tr></thead><tbody>' +
    METRIC_DEFS.map(def => {
      const val = run.metrics[def.key];
      return `<tr><th>${esc(def.label)}</th><td>${esc(typeof val === 'number' ? def.fmt(val) : (val ?? '―'))}</td><td class="def">${esc(def.def)}</td></tr>`;
    }).join('') + '</tbody>';
  renderCoach(run);
  refreshAiPanel();
}
/* ================= 自動コーチング診断（ルールベース / 外部APIなし） ================= */
/* 閾値は仕様指定のものを使用。仕様に無い閾値（クリック型の止め甘さ＝残存速度600 counts/秒・
   直前反転率30%、初動速度比 1.35 / 0.65、トラッキング型の縦ブレ 0.30・谷 25回/分・
   切り返し 150回/分・保持中CV 0.50）は本実装で定めた値（ここに明示）。
   診断はシナリオ種別ごとに分岐し、種別に合わない指摘（例: クリック型への先走り指摘）は出さない。 */
function buildDiagnosis(run, otherRun) {
  const m = run.metrics, f = run.coach.fatigue, type = run.coach.scenarioType;
  const tr = run.coach.track;
  const goods = [];
  if (type === 'tracking') {
    if (tr.heldCv !== null && tr.heldCv <= 0.25)
      goods.push(`保持中速度CV ${fmt(tr.heldCv, 2)} ― 長押し中の追従が滑らかで速度が安定している`);
    if (tr.trackVerticalRatio !== null && tr.trackVerticalRatio <= 0.15)
      goods.push(`縦ブレ比率 ${fmt(tr.trackVerticalRatio, 2)} ― 水平移動で上下に漏れる動きが少ない`);
    if (tr.heldCvWorsen !== null && tr.heldCvWorsen < 5)
      goods.push(`後半もブレが増えていない ― 保持中CVの悪化は ${fmt(Math.max(tr.heldCvWorsen, 0), 1)}% 程度`);
  } else {
    // クリック型では種別固有の強み（止めて撃てている等）を優先して並べる
    if (type === 'clicking' && m.entrySpeedAvg !== null && m.entrySpeedAvg <= 300)
      goods.push(`射撃開始直前の残存速度 ${fmt(m.entrySpeedAvg)} counts/秒 ― 止めてから撃てている`);
    if (type === 'clicking' && m.preReversalRate !== null && m.preReversalRate <= 15)
      goods.push(`射撃開始直前の反転率 ${fmtPct(m.preReversalRate)} ― 狙いを定めてから撃てている`);
    if (m.avgLinearity !== null && m.avgLinearity >= 0.92)
      goods.push(`平均直線性 ${fmt(m.avgLinearity, 2)} ― スイッチ移動がほぼ最短経路で、無駄な寄り道が少ない`);
    if (m.overshootRate !== null && m.overshootRate <= 10)
      goods.push(`オーバーシュート率 ${fmtPct(m.overshootRate)} ― 的を行き過ぎる動きが少ない`);
    if (type === 'switch' && m.steadyCv !== null && m.steadyCv <= 0.18)
      goods.push(`定常追従CV ${fmt(m.steadyCv, 2)} ― 撃ちながらの追従が滑らかで速度が安定している`);
    if (run.coach.maxWorsen !== null && run.coach.maxWorsen < 5)
      goods.push(`後半も失速していない ― 終盤の悪化は最大でも ${fmt(Math.max(run.coach.maxWorsen, 0), 1)}% 程度`);
  }

  const issues = [];
  // 1) 後半の失速・疲労（最優先）
  if (type === 'tracking') {
    if (tr.heldCvWorsen !== null && tr.heldCvWorsen >= 10)
      issues.push({ key: 'trackfatigue', title: '後半のブレ増加', text: `保持中CVが前半 ${fmt(tr.heldCvFirst, 2)} → 後半 ${fmt(tr.heldCvSecond, 2)}（+${fmt(tr.heldCvWorsen, 1)}%）と悪化。後半ほど力みや集中切れで追従が荒くなっている。` });
  } else {
    const fatParts = [];
    if (f.burst !== null && f.burst >= 10) fatParts.push(`バースト時間 ${fmt(f.early.avgBurstMs)}→${fmt(f.late.avgBurstMs)}ms（+${fmt(f.burst, 1)}%）`);
    if (f.switch !== null && f.switch >= 10) fatParts.push(`スイッチ時間 ${fmt(f.early.avgSwitchMs)}→${fmt(f.late.avgSwitchMs)}ms（+${fmt(f.switch, 1)}%）`);
    if (f.cv !== null && f.cv >= 10) fatParts.push(`定常CV ${fmt(f.early.steadyCv, 2)}→${fmt(f.late.steadyCv, 2)}（+${fmt(f.cv, 1)}%）`);
    if (fatParts.length)
      issues.push({ key: 'fatigue', title: '後半の失速・疲労', text: `${f.lateLabel}で ${fatParts.join('、')} と悪化。前半のテンポを最後まで保てていない。` });
  }
  // 2) 先走り（アーリーフリック）― スイッチ型のみ（クリック型の短バースト／トラッキングの長押しでは概念が合わない）
  if (type === 'switch' && m.earlyFlickOffRate !== null && m.earlyFlickOffRate >= 25)
    issues.push({ key: 'flick', title: '先走り（アーリーフリック）', text: `先走り離脱率 ${fmtPct(m.earlyFlickOffRate)} ― バーストの4回に1回以上、射撃終了の直前に手が加速して外へ流れている。撃ち終わりの固定が甘い。` });
  // 3) クリック型の止め甘さ
  if (type === 'clicking') {
    const parts = [];
    if (m.entrySpeedAvg !== null && m.entrySpeedAvg >= 600) parts.push(`射撃開始直前の残存速度が平均 ${fmt(m.entrySpeedAvg)} counts/秒と高く、止まり切らずに撃ち始めている`);
    if (m.preReversalRate !== null && m.preReversalRate >= 30) parts.push(`射撃開始直前の反転率 ${fmtPct(m.preReversalRate)} と高く、狙いが定まる前に撃っている`);
    if (parts.length)
      issues.push({ key: 'clickstop', title: 'クリック型の止め甘さ', text: parts.join('。') + '。' });
  }
  // 4) 長押しトラッキング型 専用の指摘
  if (type === 'tracking') {
    if (tr.trackVerticalRatio !== null && tr.trackVerticalRatio >= 0.30)
      issues.push({ key: 'vertical', title: '縦ブレが大きい', text: `水平移動時の縦ブレ比率 ${fmt(tr.trackVerticalRatio, 2)} ― 真横に動かすつもりが上下に漏れている。肘の固定と手首の角度を見直す余地がある。` });
    if (tr.trackValleyRate >= 25 || tr.trackTurnRate >= 150)
      issues.push({ key: 'valley', title: '切り返し過多・断続的な追従', text: `速度の谷 ${fmt(tr.trackValleyRate, 1)} 回/分・方向転換 ${fmt(tr.trackTurnRate, 1)} 回/分と多く、追従が小刻みに途切れている。一定の圧で押し続ける意識が有効。` });
    if (tr.heldCv !== null && tr.heldCv >= 0.50)
      issues.push({ key: 'heldcv', title: '保持中の速度が不安定', text: `保持中速度CV ${fmt(tr.heldCv, 2)} と高く、撃ちながらの速度がばらついている。` });
  }
  // 5) 初動速度比（スイッチ／単体追従型）
  if (type === 'switch' && m.initialSpeedRatio !== null && (m.initialSpeedRatio >= 1.35 || m.initialSpeedRatio <= 0.65)) {
    issues.push({
      key: 'initial', title: m.initialSpeedRatio >= 1.35 ? '初動だけ速すぎる' : '初動が遅い',
      text: m.initialSpeedRatio >= 1.35
        ? `初動速度比 ${fmt(m.initialSpeedRatio, 2)} ― 射撃開始直後だけ定常の ${fmt(m.initialSpeedRatio, 2)} 倍の速さで、入りが跳ねてから失速している。`
        : `初動速度比 ${fmt(m.initialSpeedRatio, 2)} ― 射撃開始直後の出足が定常より遅く、的に乗り切るまでに時間がかかっている。`,
    });
  }
  // 6) 左右／上下の非対称性
  const asym = [];
  if (m.trackCvLeft !== null && m.trackCvRight !== null && Math.abs(m.trackCvLeft - m.trackCvRight) >= 0.05) {
    const weak = m.trackCvLeft > m.trackCvRight ? '左' : '右';
    asym.push(`トラッキングCVは${weak}移動が荒い（左 ${fmt(m.trackCvLeft, 2)} / 右 ${fmt(m.trackCvRight, 2)}）`);
  }
  if (m.switchTimeLeftMs !== null && m.switchTimeRightMs !== null && Math.abs(m.switchTimeLeftMs - m.switchTimeRightMs) >= 10) {
    const slow = m.switchTimeLeftMs > m.switchTimeRightMs ? '左' : '右';
    asym.push(`${slow}方向へのスイッチが遅い（左 ${fmt(m.switchTimeLeftMs)}ms / 右 ${fmt(m.switchTimeRightMs)}ms）`);
  }
  if (m.switchTimeUpMs !== null && m.switchTimeDownMs !== null && Math.abs(m.switchTimeUpMs - m.switchTimeDownMs) >= 10) {
    const slow = m.switchTimeUpMs > m.switchTimeDownMs ? '上' : '下';
    asym.push(`${slow}方向へのスイッチが遅い（上 ${fmt(m.switchTimeUpMs)}ms / 下 ${fmt(m.switchTimeDownMs)}ms）`);
  }
  if (asym.length)
    issues.push({ key: 'asym', title: '方向の非対称性', text: asym.join('。') + '。' });
  // 7) オーバーシュート／直線性低下
  if ((m.avgLinearity !== null && m.avgLinearity < 0.88) || (m.overshootRate !== null && m.overshootRate >= 15)) {
    const parts = [];
    if (m.avgLinearity !== null && m.avgLinearity < 0.88) parts.push(`平均直線性 ${fmt(m.avgLinearity, 2)} と低く、軌跡が回り道になっている`);
    if (m.overshootRate !== null && m.overshootRate >= 15) parts.push(`オーバーシュート率 ${fmtPct(m.overshootRate)} と高く、的を行き過ぎてから戻る動きが多い`);
    issues.push({ key: 'overshoot', title: 'オーバーシュート／直線性低下', text: parts.join('。') + '。' });
  }
  // （クリック型の止め甘さは種別ゲート付きでルール3に統合済み）

  const THEMES = {
    fatigue: '終盤のテンポ維持 ― ランの後半だけを切り取った短いドリルで「最後まで同じ速さ」を体に入れる',
    trackfatigue: '後半の力みを抜く ― ラン後半は肩と手首の力を抜くことを最優先に、同じ圧で押し切る',
    flick: '撃ち終わりで手をピタッと止める ― 射撃終了の瞬間にマウスを固定する意識を全射撃で徹底',
    asym: '弱い方向だけを反復 ― 苦手方向への移動だけを集中的に繰り返して左右・上下差を埋める',
    overshoot: '的の手前で減速 ― 行き過ぎて戻る動きをなくし、止まる位置で合わせる',
    clickstop: '止まってから撃つ ― 射撃開始の直前に一瞬の静止を挟んでから撃ち始める',
    initial: '入りを滑らかに ― スイッチ直後は力を抜き、初動から定常の速さにすぐ乗せる',
    vertical: '真横のラインを引く ― 肘を固定し、手首だけで横に滑らせる意識で縦ブレを消す',
    valley: '追従を途切れさせない ― 谷を作らず、一定の圧で押し続ける',
    heldcv: '保持中の速度を一定に ― 力の強弱をなくし、滑らかに追い続ける',
  };
  const top = issues[0] || null;
  const theme = top ? THEMES[top.key] : '今のフォームを維持 ― 次のランは速度か距離のどちらか1つだけ負荷を上げて挑戦';

  // 比較対象 B との変化（1〜2行）
  const compareLines = [];
  if (otherRun) {
    const b = otherRun.metrics, bf = otherRun.coach;
    const cands = [];
    if (run.coach.maxWorsen !== null && bf.maxWorsen !== null && Math.abs(run.coach.maxWorsen - bf.maxWorsen) >= 5)
      cands.push(`後半の失速はBより ${fmt(Math.abs(run.coach.maxWorsen - bf.maxWorsen), 1)} ポイント${run.coach.maxWorsen < bf.maxWorsen ? '改善' : '悪化'}（A ${fmt(run.coach.maxWorsen, 1)}% / B ${fmt(bf.maxWorsen, 1)}%）`);
    if (m.avgSwitchMs !== null && b.avgSwitchMs !== null && Math.abs(m.avgSwitchMs - b.avgSwitchMs) >= 5)
      cands.push(`平均スイッチ時間はBより ${fmt(Math.abs(m.avgSwitchMs - b.avgSwitchMs))}ms ${m.avgSwitchMs < b.avgSwitchMs ? '縮まった' : '伸びた'}（A ${fmt(m.avgSwitchMs)}ms / B ${fmt(b.avgSwitchMs)}ms）`);
    if (m.steadyCv !== null && b.steadyCv !== null && Math.abs(m.steadyCv - b.steadyCv) >= 0.02)
      cands.push(`定常追従CVはBより ${fmt(Math.abs(m.steadyCv - b.steadyCv), 2)} ${m.steadyCv < b.steadyCv ? '改善（滑らか）' : '悪化（荒い）'}（A ${fmt(m.steadyCv, 2)} / B ${fmt(b.steadyCv, 2)}）`);
    if (m.overshootRate !== null && b.overshootRate !== null && Math.abs(m.overshootRate - b.overshootRate) >= 3)
      cands.push(`オーバーシュート率はBより ${fmt(Math.abs(m.overshootRate - b.overshootRate), 1)} ポイント${m.overshootRate < b.overshootRate ? '改善' : '悪化'}（A ${fmtPct(m.overshootRate)} / B ${fmtPct(b.overshootRate)}）`);
    if (m.heldCv !== null && b.heldCv !== null && Math.abs(m.heldCv - b.heldCv) >= 0.05)
      cands.push(`保持中速度CVはBより ${fmt(Math.abs(m.heldCv - b.heldCv), 2)} ${m.heldCv < b.heldCv ? '改善（滑らか）' : '悪化（荒い）'}（A ${fmt(m.heldCv, 2)} / B ${fmt(b.heldCv, 2)}）`);
    if (m.initialSpeedRatio !== null && b.initialSpeedRatio !== null && Math.abs(m.initialSpeedRatio - b.initialSpeedRatio) >= 0.15) {
      const closer = Math.abs(m.initialSpeedRatio - 1) < Math.abs(b.initialSpeedRatio - 1);
      cands.push(`初動速度比は A ${fmt(m.initialSpeedRatio, 2)} / B ${fmt(b.initialSpeedRatio, 2)} で、Aのほうが${closer ? '1に近く入りが滑らか' : '1から遠く入りが荒い'}`);
    }
    compareLines.push(...cands.slice(0, 2));
  }

  return { goods: goods.slice(0, 2), issues: issues.slice(0, 3), theme, compareLines };
}

function parseScore(v) {
  if (v === null || v === undefined) return null;
  const n = parseFloat(String(v).replace(/,/g, ''));
  return isFinite(n) ? n : null;
}
function compareTargetFor(run) {
  // B（比較対象）= チェック済み（表示中）ランが2つ以上あるとき、
  // 「チェック済みの中で最高スコアの別ラン（同スコアなら最初の別ラン）」。
  // チェックが2つ未満なら比較しない。
  const vis = visibleRuns();
  if (vis.length < 2) return null;
  const others = vis.filter(r => r.id !== run.id);
  if (!others.length) return null;
  let best = null, bestScore = -Infinity;
  for (const r of others) {
    const s = parseScore(r.metrics.score);
    const v = s === null ? -Infinity : s;
    if (v > bestScore) { bestScore = v; best = r; }
  }
  return best || others[0];
}

function renderCoach(run) {
  const other = compareTargetFor(run);
  const d = buildDiagnosis(run, other);
  run.diagnosis = d;
  els.coachGoods.innerHTML = d.goods.length
    ? d.goods.map(g => `<li>${esc(g)}</li>`).join('')
    : '<li class="muted">目立った強みは検出されませんでした（基準が厳しめです）。</li>';
  els.coachIssues.innerHTML = d.issues.length
    ? d.issues.map(i => `<li><b>${esc(i.title)}</b> ― ${esc(i.text)}</li>`).join('')
    : '<li class="muted">大きな癖は検出されませんでした。</li>';
  els.coachTheme.innerHTML = `<span class="theme-label">次のランで意識する1テーマ</span><span class="theme-text">${esc(d.theme)}</span>`;
  if (other && d.compareLines.length) {
    els.coachCompare.hidden = false;
    els.coachCompare.innerHTML = `<b>B（最高スコアの別ラン： ${esc(other.meta.scenario || other.name)}）と比べた変化</b><br>` +
      d.compareLines.map(l => '・' + esc(l)).join('<br>');
  } else {
    els.coachCompare.hidden = true;
    els.coachCompare.innerHTML = '';
  }
}

/* ================= AI相談用カルテ（要約テキスト生成：コピー＆AIコーチ共用） ================= */
/* 生の samples は絶対に含めない。メタデータ・シナリオ種別・主要数値・10秒ブロック推移・
   方向別差・自動検出された癖・比較ランとの差分だけから要約テキストを作る。 */
function carteBlock(tag, run) {
  const m = run.metrics, d = run.diagnosis || buildDiagnosis(run, null);
  const hc = run.coach.halfCompare, tr = run.coach.track;
  const chg = (v) => v === null ? '―' : (v >= 0 ? '+' : '') + fmt(v, 1) + '%';
  const lines = [
    `■ ${tag}: ${run.meta.scenario || run.name}`,
    `シナリオ種別: ${m.scenarioLabel}（バースト ${run.coach.bursts.length} 回 / 中央値バースト ${fmt(run.coach.medianBurstMs)}ms）`,
    `スコア ${m.score ?? '―'} / 命中率 ${m.accuracy ?? '―'} / 感度 ${run.meta.sensitivity ?? '―'}`,
    `時間 ${fmt(m.durationSec, 1)}秒 / 射撃 ${fmt(m.clickCount)}回 / 平均ホールド ${fmt(m.avgHoldMs)}ms / 平均速度 ${fmt(m.avgSpeed)} counts/秒`,
    `ジッター率 ${fmtPct(m.jitterRatio)} / 定常追従CV ${fmt(m.steadyCv, 2)} / 先走り離脱率 ${fmtPct(m.earlyFlickOffRate)} / 初動速度比 ${fmt(m.initialSpeedRatio, 2)}`,
    `平均直線性 ${fmt(m.avgLinearity, 2)} / オーバーシュート率 ${fmtPct(m.overshootRate)} / 平均スイッチ ${fmt(m.avgSwitchMs)}ms`,
    `方向別スイッチ時間: 上${fmt(m.switchTimeUpMs)}・下${fmt(m.switchTimeDownMs)}・左${fmt(m.switchTimeLeftMs)}・右${fmt(m.switchTimeRightMs)}ms / トラッキングCV: 左 ${fmt(m.trackCvLeft, 2)}・右 ${fmt(m.trackCvRight, 2)}`,
    `前半→後半の変化率: バースト ${chg(hc.burst)} / スイッチ ${chg(hc.switch)} / 定常CV ${chg(hc.cv)}（+が悪化）`,
    `終盤（${run.coach.fatigue.lateLabel}）の悪化: 最大 ${run.coach.maxWorsen === null ? '―' : fmt(run.coach.maxWorsen, 1) + '%'}`,
  ];
  if (run.coach.blocks10.length) {
    lines.push('10秒ブロック推移（射撃ホールドms/スイッチms/CV）: ' + run.coach.blocks10.map(b =>
      `${b.startSec}s:${fmt(b.avgBurstMs)}/${fmt(b.avgSwitchMs)}/${fmt(b.steadyCv !== null && b.steadyCv !== undefined ? b.steadyCv : b.heldCv, 2)}`).join(' / '));
  }
  if (m.scenarioType === 'clicking') {
    lines.push(`クリック型指標: 射撃開始直前の残存速度 ${fmt(m.entrySpeedAvg)} counts/秒 / 直前反転率 ${fmtPct(m.preReversalRate)}`);
  }
  if (m.scenarioType === 'tracking') {
    lines.push(`トラッキング型指標: 保持中CV ${fmt(tr.heldCv, 2)}（前半 ${fmt(tr.heldCvFirst, 2)}→後半 ${fmt(tr.heldCvSecond, 2)}） / 切り返し ${fmt(tr.trackTurnRate, 1)}回/分 / 速度の谷 ${fmt(tr.trackValleyRate, 1)}回/分 / 縦ブレ比率 ${fmt(tr.trackVerticalRatio, 2)}`);
  }
  if (d.goods.length) lines.push('良かった点: ' + d.goods.join(' / '));
  if (d.issues.length) lines.push('検出された癖: ' + d.issues.map(i => `${i.title}（${i.text}）`).join(' / '));
  lines.push(`次のテーマ: ${d.theme}`);
  return lines;
}
function buildSummaryCarte(run, other) {
  if (!run.diagnosis) run.diagnosis = buildDiagnosis(run, other || null);
  const lines = [...carteBlock('A（メイン）', run)];
  if (other) {
    if (!other.diagnosis) other.diagnosis = buildDiagnosis(other, null);
    lines.push(...carteBlock('B（比較・最高スコアの別ラン）', other));
    if (run.diagnosis.compareLines.length) lines.push('AとBの差分: ' + run.diagnosis.compareLines.join(' / '));
  }
  return lines.join('\n');
}
async function copyCarte() {
  const run = activeRun();
  if (!run) return;
  if (!run.diagnosis) renderCoach(run);
  const other = compareTargetFor(run);
  const text = ['【KovaaK\'s エイム相談カルテ】', buildSummaryCarte(run, other),
    'このデータから、課題の優先順位と具体的な練習ドリルを提案してください。'].join('\n');
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (e) {
    // file:// 等で Clipboard API が使えない場合のフォールバック
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
  }
  showToast(ok ? 'AI相談用カルテをコピーしました' : 'コピーに失敗しました');
}
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { els.toast.hidden = true; }, 2400);
}

/* ================= AIコーチ（Gemini API・BYOK） ================= */
/* - APIキーは localStorage にのみ保存（ファイル・外部送信なし）。
   - 送信するのは buildSummaryCarte の要約テキストと一言メモだけ。生の samples は送らない。
   - 生成結果はメモリ上のキャッシュに保持し、同じラン＋比較対象＋メモ＋モデルでは再リクエストしない。 */
const AI_LS_KEY = 'kovaaksAnalyzer.geminiSettings';
const AI_SYSTEM_PROMPT = [
  'あなたは競技FPS・KovaaK\'s専門のエイムコーチです。',
  '以下に渡される「要約カルテ」（数値データのみ。生のマウス軌跡データは渡されていません）をもとに、',
  '日本語で、余計な前置きなしで、500〜700文字程度で回答してください。',
  '必ず次の4つの見出しをこの順番で使ってください。',
  '1. 総評（今の強みと立ち位置）',
  '2. スコアを伸ばす最優先の修正点（最大2つ・数値根拠つき）',
  '3. 身体操作・意識面の仮説（力み・切り返し・リズムなど）',
  '4. 次の3ランで試すこと（具体的な1アクション）',
  '数値根拠のない断定は避け、カルテに無い情報は推測であることを明示してください。',
].join('\n');
const aiCache = new Map();
let aiShownKey = null;
let aiBusy = false;

function aiLoadSettings() {
  try { return JSON.parse(localStorage.getItem(AI_LS_KEY)) || {}; } catch (e) { return {}; }
}
function aiModelName() {
  const sel = els.aiModel.value;
  return sel === 'custom' ? (els.aiModelCustom.value || '').trim() : sel;
}
/* ---- 利用可能モデルの動的取得 ----
   ListModels API（GET /v1beta/models）で「そのAPIキーで実際に使えるモデル」だけを
   プルダウンに反映する。取得結果は localStorage（AI_MODELS_LS_KEY）に保存し、
   ページ再読み込み時は再取得なしで選択肢を復元する。 */
const AI_MODELS_LS_KEY = 'kovaaksAnalyzer.geminiModelList';
const AI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const AI_MODEL_STATUS_DEFAULT = 'APIキーを保存すると利用可能なモデル一覧を自動取得します';
/* テキスト分析に使わないモデル（埋め込み・画像/動画/音声生成・ロボティクス等）を除外する */
const AI_MODEL_EXCLUDE = /(embedding|aqa|imagen|veo|tts|audio|robotics|lyria)/i;
let aiModelsFetching = false;

function aiSetModelStatus(text) { if (els.aiModelStatus) els.aiModelStatus.textContent = text; }
function aiSyncCustomWrap() { els.aiModelCustomWrap.hidden = els.aiModel.value !== 'custom'; }
/* 並び順： flash-lite → flash → pro → その他。同系統内は新しいバージョン順。 */
function geminiFamilyRank(id) {
  if (id.includes('flash-lite')) return 0;
  if (id.includes('flash')) return 1;
  if (id.includes('pro')) return 2;
  return 3;
}
function geminiVersion(id) {
  const m = id.match(/^gemini-(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}
function compareGeminiModels(a, b) {
  const fr = geminiFamilyRank(a.id) - geminiFamilyRank(b.id);
  if (fr) return fr;
  const vd = geminiVersion(b.id) - geminiVersion(a.id);
  if (vd) return vd;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
/* ListModels の生応答 → {id, displayName} のフィルタ＆ソート済み一覧にする。
   - supportedGenerationMethods に generateContent を含むものだけ
   - ID が gemini- で始まるものだけ（embedding/aqa/imagen/veo/tts/audio/robotics/lyria は除外） */
function filterGeminiModels(rawModels) {
  const seen = new Set();
  const out = [];
  for (const m of rawModels || []) {
    if (!m || typeof m.name !== 'string') continue;
    const id = m.name.replace(/^models\//, '');
    if (!id.startsWith('gemini-') || AI_MODEL_EXCLUDE.test(id)) continue;
    if (!Array.isArray(m.supportedGenerationMethods) || !m.supportedGenerationMethods.includes('generateContent')) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, displayName: m.displayName || id });
  }
  out.sort(compareGeminiModels);
  return out;
}
async function fetchGeminiModels(apiKey) {
  const all = [];
  let pageToken = '';
  for (let page = 0; page < 3; page++) {   // nextPageToken を最大3ページまで辿る
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const res = await fetch(url);
    let data = null;
    try { data = await res.json(); } catch (e) { /* JSONでない応答はエラー扱い */ }
    if (!res.ok) {
      const err = new Error(data && data.error ? data.error.message : `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (data && Array.isArray(data.models)) all.push(...data.models);
    pageToken = data && data.nextPageToken ? data.nextPageToken : '';
    if (!pageToken) break;
  }
  return filterGeminiModels(all);
}
function aiLoadModelCache() {
  try {
    const v = JSON.parse(localStorage.getItem(AI_MODELS_LS_KEY));
    return Array.isArray(v) ? v.filter(m => m && typeof m.id === 'string') : [];
  } catch (e) { return []; }
}
function aiSaveModelCache(list) {
  try { localStorage.setItem(AI_MODELS_LS_KEY, JSON.stringify(list)); } catch (e) { /* noop */ }
}
/* プルダウンを list で再構築する（末尾にカスタム入力を常駐させる）。
   選択中モデルが一覧に無い場合は flash-lite → flash → 先頭 の優先順で選び直し、その旨を返す。 */
function aiRenderModelOptions(list) {
  const sel = els.aiModel;
  const prev = sel.value;
  sel.innerHTML = '';
  for (const m of list) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.displayName && m.displayName !== m.id ? `${m.id}（${m.displayName}）` : m.id;
    sel.appendChild(opt);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = 'カスタム入力';
  sel.appendChild(custom);
  let note = '';
  if (prev === 'custom') {
    sel.value = 'custom';
  } else if (prev && list.some(m => m.id === prev)) {
    sel.value = prev;
  } else if (list.length) {
    const pick = list.find(m => geminiFamilyRank(m.id) === 0) || list.find(m => geminiFamilyRank(m.id) === 1) || list[0];
    sel.value = pick.id;
    if (prev && prev !== pick.id) note = `選択中だったモデル「${prev}」は一覧に無かったため、「${pick.id}」に切り替えました。`;
  }
  aiSyncCustomWrap();
  return note;
}
/* 保存済みモデルがプルダウンに無い場合に、そのIDの選択肢を補う（一覧未取得でも従来の選択を維持する） */
function aiEnsureModelOption(id) {
  const sel = els.aiModel;
  for (const opt of sel.options) if (opt.value === id) return;
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = id;
  sel.insertBefore(opt, sel.querySelector('option[value="custom"]'));
}
function aiResetModelOptions() {
  aiRenderModelOptions([{ id: AI_DEFAULT_MODEL, displayName: AI_DEFAULT_MODEL }]);
  els.aiModel.value = AI_DEFAULT_MODEL;
  aiSyncCustomWrap();
}
function aiPersistSettings() {
  try {
    localStorage.setItem(AI_LS_KEY, JSON.stringify({
      apiKey: els.aiApiKey.value.trim(),
      model: els.aiModel.value,
      custom: els.aiModelCustom.value.trim(),
    }));
    return true;
  } catch (e) { return false; }
}
/* モデル一覧取得の本体：成功時はプルダウン反映＋localStorage保存＋ステータス更新まで行う */
async function refreshGeminiModelList(apiKey, opts = {}) {
  if (aiModelsFetching) return null;
  aiModelsFetching = true;
  els.aiFetchModelsBtn.disabled = true;
  els.aiFetchModelsBtn.textContent = '取得中…';
  aiSetModelStatus('利用可能なモデルを取得中…');
  try {
    const list = await fetchGeminiModels(apiKey);
    if (!list.length) {
      aiSetModelStatus('generateContent に対応した Gemini モデルが見つかりませんでした。APIキーを確認してください。');
      return null;
    }
    aiSaveModelCache(list);
    const note = aiRenderModelOptions(list);
    aiSetModelStatus(`${list.length}件のモデルを取得しました。` + (note ? ` ${note}` : ''));
    if (!opts.silent) showToast(`${list.length}件のモデルを取得しました`);
    refreshAiPanel();
    return list;
  } catch (e) {
    const status = e && e.status;
    aiSetModelStatus(status
      ? `モデル一覧の取得に失敗しました。${aiErrorMessage(status, e.message)}`
      : `モデル一覧の取得に失敗しました。ネットワーク接続を確認してください。（詳細: ${e && e.message ? e.message : e}）`);
    if (!opts.silent) showToast('モデル一覧の取得に失敗しました');
    return null;
  } finally {
    aiModelsFetching = false;
    els.aiFetchModelsBtn.disabled = false;
    els.aiFetchModelsBtn.textContent = '使えるモデルを取得';
  }
}
function aiCacheKey(run, other, memo) {
  return [run.id, other ? other.id : '-', aiModelName(), memo].join('|');
}
function buildAiRequest(apiKey, run, other, memo) {
  const model = aiModelName();
  const carte = buildSummaryCarte(run, other);
  const userText = carte + (memo ? `\n\n【プレイヤーの一言メモ】\n${memo}` : '');
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    model,
    body: {
      system_instruction: { parts: [{ text: AI_SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
    },
  };
}
function mdToHtml(md) {
  // 先に全体をエスケープしてから、見出し・太字・箇条書きだけをHTML化する（XSS防止）
  const lines = esc(md).split('\n');
  let html = '', inList = false;
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    let h = line.match(/^#{1,6}\s+(.*)$/) || line.match(/^\*\*(.+)\*\*$/) ||
            line.match(/^\d+[.)]\s+\*\*(.+?)\*\*(.*)$/);
    if (h) {
      closeList();
      html += `<h4>${inline(h[1])}${h[2] ? inline(h[2]) : ''}</h4>`;
      continue;
    }
    const li = line.match(/^(?:[-*・]|\d+[.)])\s+(.*)$/);
    if (li) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(li[1])}</li>`;
      continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  closeList();
  return html;
}
function aiErrorMessage(status, apiMsg) {
  const detail = apiMsg ? `（API応答: ${apiMsg}）` : '';
  if (status === 400) return `リクエストが不正です（400）。APIキーの形式やモデル名が間違っている可能性があります。API設定を確認してください。${detail}`;
  if (status === 403) return `APIキーが無効か、権限がありません（403）。Google AI Studioで発行したご自身のキーかどうか確認し、貼り直してください。${detail}`;
  if (status === 404) return `モデルが見つかりません（404）。API設定の『使えるモデルを取得』を押して、現在利用可能なモデルを選び直してください。${detail}`;
  if (status === 429) return `レート制限に達しました（429）。少し待ってから再試行するか、flash-lite 系など軽量なモデルに切り替えてください。${detail}`;
  return `APIエラーが発生しました（HTTP ${status}）。少し待ってから再試行してください。${detail}`;
}
function showAiError(msg) {
  els.aiError.hidden = false;
  els.aiError.textContent = msg;
  els.aiResult.hidden = true;
  els.aiResult.innerHTML = '';
  els.aiRunBtn.textContent = 'AIコーチに分析させる';
}
function refreshAiPanel() {
  const run = activeRun();
  const hasKey = !!(els.aiApiKey.value || '').trim();
  els.aiGuide.textContent = hasKey
    ? 'APIキー設定済み。要約カルテ（数値のみ）を Gemini に送って分析します。生ログ（samples）は送信されません。'
    : 'Google AI Studioで取得したご自身のAPIキーを設定すると利用できます（未設定でも上の自動診断・カルテコピーは使えます）';
  els.aiRunBtn.disabled = !hasKey || !run || aiBusy;
  if (!run) {
    els.aiResult.hidden = true; els.aiError.hidden = true; aiShownKey = null;
    return;
  }
  const other = compareTargetFor(run);
  const key = aiCacheKey(run, other, els.aiMemo.value.trim());
  if (aiShownKey === key) return;   // 表示中の内容はそのまま
  aiShownKey = key;
  const hit = aiCache.get(key);
  if (hit) {
    els.aiResult.hidden = false;
    els.aiResult.innerHTML = hit.html;
    els.aiError.hidden = true;
    els.aiRunBtn.textContent = '再分析';
  } else {
    els.aiResult.hidden = true;
    els.aiResult.innerHTML = '';
    els.aiError.hidden = true;
    els.aiRunBtn.textContent = 'AIコーチに分析させる';
  }
}
async function runAiCoach() {
  const run = activeRun();
  if (!run || aiBusy) return;
  const apiKey = (els.aiApiKey.value || '').trim();
  if (!apiKey) { refreshAiPanel(); return; }
  if (!aiModelName()) {
    showAiError('モデル名が空です。API設定でモデルを選ぶか、カスタムモデル名を入力してください。');
    return;
  }
  const other = compareTargetFor(run);
  const memo = els.aiMemo.value.trim();
  const key = aiCacheKey(run, other, memo);
  const { url, body } = buildAiRequest(apiKey, run, other, memo);
  aiBusy = true;
  els.aiRunBtn.disabled = true;
  els.aiRunBtn.textContent = '分析中…';
  els.aiError.hidden = true;
  els.aiResult.hidden = false;
  els.aiResult.innerHTML = '<p class="ai-loading">Gemini が分析中です…</p>';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* JSONでない応答はエラー扱い */ }
    if (!res.ok) {
      showAiError(aiErrorMessage(res.status, data && data.error ? data.error.message : ''));
      return;
    }
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content
      ? data.candidates[0].content.parts : null;
    const text = parts ? parts.map(p => p.text || '').join('') : '';
    if (!text) {
      const reason = data && data.promptFeedback && data.promptFeedback.blockReason
        ? `（理由: ${data.promptFeedback.blockReason}）` : '';
      showAiError(`AIからの回答が空でした${reason}。モデルを変えるか、少し待って再試行してください。`);
      return;
    }
    const html = mdToHtml(text);
    aiCache.set(key, { html, text });
    // 生成中にランやメモが切り替わっていたら、表示はせずキャッシュだけに残す
    const curRun = activeRun();
    const curKey = curRun ? aiCacheKey(curRun, compareTargetFor(curRun), els.aiMemo.value.trim()) : null;
    if (curKey === key) {
      aiShownKey = key;
      els.aiResult.hidden = false;
      els.aiResult.innerHTML = html;
      els.aiRunBtn.textContent = '再分析';
    }
  } catch (e) {
    showAiError(`ネットワークエラーが発生しました。接続を確認してから再試行してください。（詳細: ${e && e.message ? e.message : e}）`);
  } finally {
    aiBusy = false;
    els.aiRunBtn.disabled = !(els.aiApiKey.value || '').trim() || !activeRun();
  }
}
function initAiCoach() {
  const saved = aiLoadSettings();
  if (saved.apiKey) els.aiApiKey.value = saved.apiKey;
  // 保存済みのモデル一覧があれば、再取得なしでプルダウンを復元する
  const cachedModels = aiLoadModelCache();
  if (cachedModels.length) {
    aiRenderModelOptions(cachedModels);
    aiSetModelStatus(`保存済みのモデル一覧（${cachedModels.length}件）を表示しています。「使えるモデルを取得」で最新化できます。`);
  }
  if (saved.model) {
    if (saved.model !== 'custom') aiEnsureModelOption(saved.model);
    els.aiModel.value = saved.model;
  }
  if (saved.custom) els.aiModelCustom.value = saved.custom;
  aiSyncCustomWrap();
  els.aiModel.addEventListener('change', () => { aiSyncCustomWrap(); refreshAiPanel(); });
  els.aiModelCustom.addEventListener('input', refreshAiPanel);
  els.aiApiKey.addEventListener('input', refreshAiPanel);
  els.aiMemo.addEventListener('input', refreshAiPanel);
  els.aiKeyToggle.addEventListener('click', () => {
    const show = els.aiApiKey.type === 'password';
    els.aiApiKey.type = show ? 'text' : 'password';
    els.aiKeyToggle.textContent = show ? '隠す' : '表示';
  });
  els.aiFetchModelsBtn.addEventListener('click', async () => {
    const key = els.aiApiKey.value.trim();
    if (!key) {
      aiSetModelStatus('先にGemini APIキーを入力してください（未保存でも取得できます）。');
      showToast('APIキーが未入力です');
      return;
    }
    await refreshGeminiModelList(key);
  });
  els.aiSaveBtn.addEventListener('click', async () => {
    if (aiPersistSettings()) showToast('AIコーチ設定を保存しました');
    else showToast('設定の保存に失敗しました');
    refreshAiPanel();
    // APIキーが空でない場合は、保存ついでに利用可能なモデル一覧を自動取得する
    const key = els.aiApiKey.value.trim();
    if (key) {
      const list = await refreshGeminiModelList(key, { silent: true });
      if (list) { aiPersistSettings(); refreshAiPanel(); }   // 再選択されたモデルも保存し直す
    }
  });
  els.aiDeleteBtn.addEventListener('click', () => {
    try {
      localStorage.removeItem(AI_LS_KEY);
      localStorage.removeItem(AI_MODELS_LS_KEY);   // モデル一覧キャッシュもリセット
    } catch (e) { /* noop */ }
    els.aiApiKey.value = '';
    els.aiModelCustom.value = '';
    aiResetModelOptions();
    aiSetModelStatus(AI_MODEL_STATUS_DEFAULT);
    aiCache.clear();
    aiShownKey = null;
    showToast('APIキーを削除しました');
    refreshAiPanel();
  });
  els.aiRunBtn.addEventListener('click', runAiCoach);
  refreshAiPanel();
}

function renderRunList() {
  els.runCount.textContent = String(state.runs.length);
  els.clearBtn.disabled = els.exportBtn.disabled = state.runs.length === 0;
  if (!state.runs.length) { els.runList.innerHTML = '<p class="empty">まだログが読み込まれていません。</p>'; return; }
  els.runList.innerHTML = '';
  for (const run of state.runs) {
    const item = document.createElement('div');
    item.className = 'run-item' + (run.id === state.activeId ? ' active' : '');
    item.innerHTML = `
      <input type="checkbox" ${run.visible ? 'checked' : ''} title="グラフに表示">
      <span class="run-color" style="background:${run.color}"></span>
      <div class="run-body">
        <div class="run-name">${esc(run.meta.scenario || run.name)}</div>
        <div class="run-sub">score ${esc(run.metrics.score ?? '―')} / ${fmt(run.metrics.durationSec, 1)}s / ${fmt(run.metrics.sampleCount)} samples</div>
      </div>
      <button class="run-remove" type="button" title="削除">×</button>`;
    item.querySelector('input').addEventListener('change', (e) => { run.visible = e.target.checked; renderAll(); });
    item.querySelector('.run-remove').addEventListener('click', (e) => {
      e.stopPropagation();
      state.runs = state.runs.filter(r => r.id !== run.id);
      if (state.activeId === run.id) state.activeId = state.runs.length ? state.runs[state.runs.length - 1].id : null;
      renderAll();
    });
    item.addEventListener('click', () => { state.activeId = run.id; renderAll(); });
    els.runList.appendChild(item);
  }
}

/* ================= 全体描画 ================= */
function renderAll() {
  renderRunList();
  const run = activeRun();
  const has = state.runs.length > 0;
  els.emptyState.hidden = has;
  els.dashboard.hidden = !has;
  if (run) {
    renderDetail(run);
    drawTrajectory(run); drawHeatmap(run); drawSpeed(run);
    drawClicks(run); drawAngles(run); drawDxDy(run);
  }
  renderCompare();
  drawOverlay(); drawOverlayTrajectory();
}

/* ================= CSV エクスポート ================= */
function exportCsv() {
  if (!state.runs.length) return;
  const header = ['指標', ...state.runs.map(r => `"${(r.meta.scenario || r.name).replace(/"/g, '""')}"`)];
  const lines = [header.join(',')];
  for (const def of METRIC_DEFS) {
    const cells = state.runs.map(r => {
      const v = r.metrics[def.key];
      return typeof v === 'number' ? String(Math.round(v * 100) / 100) : `"${String(v ?? '').replace(/"/g, '""')}"`;
    });
    lines.push([`"${def.label}"`, ...cells].join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'kovaaks_compare.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ================= イベント ================= */
['dragenter', 'dragover'].forEach(ev => els.dropZone.addEventListener(ev, (e) => { e.preventDefault(); els.dropZone.classList.add('dragging'); }));
['dragleave', 'drop'].forEach(ev => els.dropZone.addEventListener(ev, (e) => { e.preventDefault(); els.dropZone.classList.remove('dragging'); }));
els.dropZone.addEventListener('drop', (e) => loadFiles(e.dataTransfer.files));
els.dropZone.addEventListener('click', () => els.fileInput.click());
els.dropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); } });
els.fileInput.addEventListener('change', () => { loadFiles(els.fileInput.files); els.fileInput.value = ''; });
// ウィンドウ全体へのドロップでページ遷移しないようにする
['dragover', 'drop'].forEach(ev => window.addEventListener(ev, (e) => e.preventDefault()));
window.addEventListener('drop', (e) => { if (e.target !== els.dropZone) loadFiles(e.dataTransfer.files); });

els.demoBtn.addEventListener('click', loadDemo);
els.copyCarteBtn.addEventListener('click', copyCarte);
els.clearBtn.addEventListener('click', () => { state.runs = []; state.activeId = null; aiCache.clear(); aiShownKey = null; setMessage(''); renderAll(); refreshAiPanel(); });
els.exportBtn.addEventListener('click', exportCsv);
els.smoothRange.addEventListener('input', () => {
  els.smoothVal.textContent = els.smoothRange.value;
  const run = activeRun(); if (run) drawSpeed(run);
});
els.overlayMetric.addEventListener('change', drawOverlay);

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.runs.length) renderAll(); }, 150);
});

initAiCoach();
renderAll();
