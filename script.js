/* =========================================================
 * 1. 定数・初期設定 ＆ Firebase設定
 * ========================================================= */
const BOARD_SIZE = 21; // 0番: 産卵場、1〜20番: 島周回マス
const GAZE_DURATION_MS = 2000; // 視線決定時間（2秒）
const TOUCH_COOLDOWN_MS = 1000; // 連続タッチ防止クールダウン（1.0秒）
const AUTO_CALIB_DURATION_MS = 500; // 顔検出直後の自動正面合わせ時間（0.5秒）
const FACE_LOST_RECALIB_MS = 800; // 顔がこの時間以上外れたら再検出時に自動で正面合わせ
const GAZE_LR_THRESHOLD = 0.09; // 左右判定のしきい値（曖昧な視線・顔向き対応）
const GAZE_SLIDER_FULL_SCALE = 0.30; // 矢印スライダーのフルスケール（±0.09が中央から±13.2%）
const GAZE_SEESAW_FULL_SCALE = 0.32; // シーソー演出が最大になる傾き量

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyC32nLj-aZCONCYq9Rlz7HoQB-o4pvVyko",
  authDomain: "umigame-island.firebaseapp.com",
  databaseURL: "https://umigame-island-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "umigame-island",
  storageBucket: "umigame-island.firebasestorage.app",
  messagingSenderId: "465281217824",
  appId: "1:465281217824:web:1f35424b1727ccd56e1345"
};

const PLAYER_COLORS = [
  { label: '赤カメ', hex: '#ef4444' },
  { label: '青カメ', hex: '#3b82f6' },
  { label: '緑カメ', hex: '#10b981' },
  { label: '黄カメ', hex: '#eab308' },
  { label: '紫カメ', hex: '#a855f7' },
  { label: '橙カメ', hex: '#f97316' },
  { label: '白カメ', hex: '#06b6d4' },
  { label: '桃カメ', hex: '#ec4899' },
  { label: '茶カメ', hex: '#92400e' },
  { label: '黒カメ', hex: '#334155' }
];

// 卵カードデッキ（合計22枚：1点〜7点）
const INITIAL_DECK = [
  1, 1, 1,
  2, 2, 2, 2,
  3, 3, 3, 3,
  4, 4, 4, 4,
  5, 5, 5,
  6, 6,
  7, 7
];

/* =========================================================
 * 2. ゲーム状態 (State)
 * ========================================================= */
let players = [];
let board = Array.from({ length: BOARD_SIZE }, () => []);
let eggDeck = [];
let currentEggCard = null;
let activePlayerIndex = 0;
let currentTurnDices = [];
let projectedTargetPos = null;
let logHistory = [];

let audioCtx = null;
let isMoving = false;
let isDiceRolling = false; // ダイスロールアニメーション進行中フラグ
let isAwaitingPostRoll = false; // サイコロ後の「やり直し／次へ」待機中フラグ
let pendingRollData = null; // 確定前のダイス結果
let boardStageTimerId = null; // 盤面中央ステージの切替タイマー
let actionSessionId = 0; // リセット時の非同期演出中断用ID
const MOVE_TELOP_DELAY_MS = 800; // 「移動する」テロップ表示後のタメ時間（0.8秒）

// 連続タッチ防止クールダウン状態（1秒）
let touchLockedUntil = 0;
let touchLockTimerId = null;
let postRollLockedUntil = 0;
let postRollLockTimerId = null;

// 表示役割（'normal': 通常モード / 'control': コントロール表示専用）
let displayRole = 'normal';
let logicalScreen = 'board'; // 'board' | 'choice' | 'dice' | 'result'

// Firebase 2台同期状態
const MY_CLIENT_ID = 'client_' + Math.random().toString(36).substring(2, 10);
let setupSyncMode = 'solo'; // 'solo' | 'host' | 'join'
let syncEnabled = false;
let currentRoomCode = '';
let fbDb = null;
let fbFns = null;
let roomUnsubscribe = null;
let processedEventIds = new Set();

// 内蔵カメラ待機 ＆ 視線判定ON/OFF状態（眼鏡・曖昧視線対応）
let showGazeGauge = true;
let cameraStandby = false;
let cameraLoading = false;
let gazeInputActive = false;
let faceLandmarker = null;
let videoStream = null;
let cameraLoopRafId = null;
let lastVideoTime = -1;
let smoothedGazeScore = 0;
let latestRawGazeScore = 0;
let gazeBaselineOffset = 0; // 正面キャリブレーション基準値

// 自動正面合わせ（機種・カメラ位置・向き不問）状態管理
let autoCalibState = 'idle'; // 'idle' | 'waiting' | 'sampling' | 'done'
let autoCalibStartTime = 0;
let autoCalibSamples = [];
let faceLostSince = 0;

// 2秒注視カウント管理
let activeGazeTarget = null; // 'choice-left' | 'choice-right' | 'dice-screen' | null
let gazeStartTime = 0;
let gazeRafId = null;
let gazeCooldownUntil = 0;

/* =========================================================
 * 3. 表示役割（両画面 / 盤面表示 / コントロール表示）制御
 * ========================================================= */
function normalizeDisplayRole(role) {
  return role === 'control' ? 'control' : 'normal';
}

function setBoardPostControlsVisible(visible) {
  const show = Boolean(visible && displayRole === 'normal');
  document.getElementById('btn-center-redo')?.classList.toggle('hidden', !show);
  document.getElementById('btn-center-next')?.classList.toggle('hidden', !show);
  document.getElementById('center-dice-row')?.classList.toggle('has-post-controls', show);
}

function applyPostRollLockUI(locked) {
  const cRedo = document.getElementById('btn-center-redo');
  const cNext = document.getElementById('btn-center-next');
  const dRedo = document.getElementById('btn-dice-redo');
  const dNext = document.getElementById('btn-dice-next');

  [cRedo, cNext, dRedo, dNext].forEach(btn => {
    btn?.classList.toggle('post-locked', locked);
  });

  const cRedoLabel = cRedo?.querySelector('.btn-center-post-label');
  const cNextLabel = cNext?.querySelector('.btn-center-post-label');
  if (cRedoLabel) cRedoLabel.innerText = locked ? 'まってね…' : 'やり直し';
  if (cNextLabel) cNextLabel.innerText = locked ? 'まってね…' : '次へ';

  if (dRedo) dRedo.innerText = locked ? '⏳ 少し待ってね…' : '🔄 やり直し（振り直す）';
  if (dNext) dNext.innerText = locked ? '⏳ 少し待ってね…' : '▶ 次へ（確定する）';
}

function startPostRollCooldown(durationMs = TOUCH_COOLDOWN_MS) {
  postRollLockedUntil = performance.now() + durationMs;
  if (postRollLockTimerId) {
    clearTimeout(postRollLockTimerId);
    postRollLockTimerId = null;
  }
  applyPostRollLockUI(true);
  postRollLockTimerId = setTimeout(() => {
    postRollLockTimerId = null;
    postRollLockedUntil = 0;
    applyPostRollLockUI(false);
  }, durationMs);
}

function clearPostRollCooldown() {
  postRollLockedUntil = 0;
  if (postRollLockTimerId) {
    clearTimeout(postRollLockTimerId);
    postRollLockTimerId = null;
  }
  applyPostRollLockUI(false);
}

function isPostRollLocked() {
  return performance.now() < postRollLockedUntil;
}

function setDisplayRole(role) {
  displayRole = normalizeDisplayRole(role);

  try {
    localStorage.setItem('umigame_display_role', displayRole);
  } catch (e) {}

  ['normal', 'control'].forEach(r => {
    document.getElementById(`btn-role-${r}`)?.classList.toggle('active', r === displayRole);
  });

  const sel = document.getElementById('display-role-select');
  if (sel && sel.value !== displayRole) {
    sel.value = displayRole;
  }

  // 視線入力はコントロール表示専用機のみ選択可能
  const isControl = displayRole === 'control';
  document.getElementById('btn-camera-toggle')?.classList.toggle('hidden', !isControl);
  document.getElementById('btn-gaze-toggle')?.classList.toggle('hidden', !isControl);
  document.getElementById('gaze-setting-row')?.classList.toggle('hidden', !isControl);

  if (!isControl && (cameraStandby || gazeInputActive)) {
    stopCameraStandby();
  }

  applyDisplayRoleConstraints();
}

function changeDisplayRole(role) {
  setDisplayRole(role);
}

function applyDisplayRoleConstraints() {
  const peekBtn = document.getElementById('btn-choice-peek-board');
  if (peekBtn) {
    // コントロール専用機では盤面へ戻らない（上部プルダウンから通常モードへ切替可能）
    peekBtn.classList.toggle('hidden', true);
  }

  setBoardPostControlsVisible(isAwaitingPostRoll);

  // ゲーム開始前モーダル中は何もしない
  if (!document.getElementById('setup-modal').classList.contains('hidden')) return;
  if (players.length === 0) return;

  if (logicalScreen === 'result') {
    document.getElementById('choice-screen').classList.add('hidden');
    document.getElementById('dice-screen').classList.add('hidden');
    document.getElementById('result-modal').classList.remove('hidden');
    setBoardPostControlsVisible(false);
    return;
  }

  if (displayRole === 'control') {
    // コントロール表示（専用機）：移動アニメーション中以外は常に全画面の選択／サイコロ画面を表示
    if (isMoving) {
      document.getElementById('choice-screen').classList.add('hidden');
      document.getElementById('dice-screen').classList.add('hidden');
    } else if (logicalScreen === 'dice' || isDiceRolling || isAwaitingPostRoll) {
      if (document.getElementById('dice-screen').classList.contains('hidden')) {
        openDiceScreenLocal(true);
      }
    } else {
      openChoiceScreenLocal(true);
    }
  } else {
    // 通常モード：全画面オーバーレイは一切開かず、盤面中央パネルで完結
    setGazeInputActive(false);
    document.getElementById('choice-screen').classList.add('hidden');
    document.getElementById('dice-screen').classList.add('hidden');
    if (isDiceRolling || isAwaitingPostRoll) {
      showBoardStageDice();
      setBoardPostControlsVisible(isAwaitingPostRoll);
    } else if (!isMoving) {
      if (logicalScreen === 'dice') {
        renderDiceSlots();
        showBoardStageDice(null, true);
      } else {
        updateBoardThinkingInstruction(false);
      }
    }
  }
}

/* =========================================================
 * 4. 連続タッチ防止クールダウン（1.0秒）
 * ========================================================= */
function startTouchCooldown(durationMs = TOUCH_COOLDOWN_MS) {
  touchLockedUntil = performance.now() + durationMs;
  if (touchLockTimerId) {
    clearTimeout(touchLockTimerId);
    touchLockTimerId = null;
  }

  document.getElementById('choice-left')?.classList.add('touch-locked');
  document.getElementById('choice-right')?.classList.add('touch-locked');
  document.getElementById('dice-gaze-zone')?.classList.add('touch-locked');
  document.getElementById('board-choice-card-roll')?.classList.add('touch-locked');
  document.getElementById('board-choice-card-move')?.classList.add('touch-locked');
  document.getElementById('board-stage-dice')?.classList.add('touch-locked');

  updateChoiceScreenSubtexts();
  updateDiceScreenInstructionText();
  updateCenterStageLockTexts();

  touchLockTimerId = setTimeout(() => {
    touchLockTimerId = null;
    document.getElementById('choice-left')?.classList.remove('touch-locked');
    document.getElementById('choice-right')?.classList.remove('touch-locked');
    document.getElementById('dice-gaze-zone')?.classList.remove('touch-locked');
    document.getElementById('board-choice-card-roll')?.classList.remove('touch-locked');
    document.getElementById('board-choice-card-move')?.classList.remove('touch-locked');
    document.getElementById('board-stage-dice')?.classList.remove('touch-locked');
    updateChoiceScreenSubtexts();
    updateDiceScreenInstructionText();
    updateCenterStageLockTexts();
  }, durationMs);
}

function isTouchLocked() {
  return performance.now() < touchLockedUntil;
}

/* =========================================================
 * 5. Firebase Realtime Database 初期化 ＆ 同期制御
 * ========================================================= */
async function ensureFirebase() {
  if (fbDb && fbFns) return true;
  try {
    const appMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
    const dbMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
    fbDb = dbMod.getDatabase(app);
    fbFns = {
      ref: dbMod.ref,
      set: dbMod.set,
      get: dbMod.get,
      update: dbMod.update,
      onValue: dbMod.onValue,
      off: dbMod.off
    };
    return true;
  } catch (err) {
    console.error('Firebase load error:', err);
    alert('Firebaseへの接続準備に失敗しました。インターネット接続を確認してください。\n(' + err.message + ')');
    return false;
  }
}

function generateFourDigitCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function regenerateRoomCode() {
  const inp = document.getElementById('host-room-code');
  if (inp) inp.value = generateFourDigitCode();
}

function setSyncModeUI(mode) {
  setupSyncMode = mode;
  ['solo', 'host', 'join'].forEach(m => {
    document.getElementById(`tab-sync-${m}`)?.classList.toggle('active', m === mode);
    document.getElementById(`sync-panel-${m}`)?.classList.toggle('hidden', m !== mode);
  });

  const playerSettings = document.getElementById('host-player-settings');
  if (playerSettings) {
    playerSettings.classList.toggle('hidden', mode === 'join');
  }
}

const FALLBACK_APP_URL = 'https://midocaro.github.io/umigamenoshima/';

function updateSyncStatusBadge() {
  const badge = document.getElementById('sync-status-badge');
  if (!badge) return;
  if (syncEnabled && currentRoomCode) {
    badge.innerText = `🟢 同期中: ${currentRoomCode} 📷`;
    badge.classList.add('is-online');
  } else {
    badge.innerText = '📱 1台モード（＋同期）';
    badge.classList.remove('is-online');
  }
}

function regenerateMidRoomCode() {
  const inp = document.getElementById('mid-room-code');
  if (inp) inp.value = generateFourDigitCode();
}

function buildJoinUrl(roomCode, asControl = true) {
  let baseUrl = FALLBACK_APP_URL;
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    baseUrl = window.location.origin + window.location.pathname;
  }
  const params = new URLSearchParams();
  params.set('room', roomCode);
  if (asControl) {
    params.set('role', 'control');
  }
  return `${baseUrl}?${params.toString()}`;
}

function renderQrCodeInto(container, text, size = 208) {
  if (!container) return;
  container.innerHTML = '';

  if (typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      container.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
      return;
    } catch (e) {
      console.warn('Local QR render failed, falling back to image API:', e);
    }
  }

  const img = document.createElement('img');
  img.alt = '参加用QRコード';
  img.src = `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(text)}`;
  container.appendChild(img);
}

function refreshSyncQrCode() {
  if (!currentRoomCode) return;
  const asControl = document.getElementById('chk-qr-as-control')?.checked ?? true;
  const joinUrl = buildJoinUrl(currentRoomCode, asControl);
  const numEl = document.getElementById('qr-room-number-value');
  if (numEl) numEl.innerText = currentRoomCode;
  renderQrCodeInto(document.getElementById('qr-code-container'), joinUrl, 208);

  const copyBtn = document.getElementById('btn-copy-join-url');
  if (copyBtn) copyBtn.innerText = '📋 招待URLをコピー';
}

function openSyncModal() {
  const setupOpen = !document.getElementById('setup-modal')?.classList.contains('hidden');
  if (setupOpen && !syncEnabled) {
    setSyncModeUI('host');
    return;
  }

  const modal = document.getElementById('sync-modal');
  const createSec = document.getElementById('sync-modal-create');
  const qrSec = document.getElementById('sync-modal-qr');
  const msgEl = document.getElementById('mid-create-msg');
  if (!modal || !createSec || !qrSec) return;

  if (syncEnabled && currentRoomCode) {
    createSec.classList.add('hidden');
    qrSec.classList.remove('hidden');
    refreshSyncQrCode();
  } else {
    qrSec.classList.add('hidden');
    createSec.classList.remove('hidden');
    regenerateMidRoomCode();
    if (msgEl) {
      msgEl.innerText = '';
      msgEl.classList.add('hidden');
      msgEl.classList.remove('is-error');
    }
  }

  modal.classList.remove('hidden');
}

function closeSyncModal() {
  document.getElementById('sync-modal')?.classList.add('hidden');
}

function showSyncInfoAlert() {
  openSyncModal();
}

async function createRoomMidGame() {
  const codeInput = document.getElementById('mid-room-code');
  const msgEl = document.getElementById('mid-create-msg');
  const btn = document.getElementById('btn-mid-create-room');

  const code = (codeInput?.value || '').trim();
  if (!code) {
    if (msgEl) {
      msgEl.innerText = 'ルーム番号を入力してください';
      msgEl.classList.add('is-error');
      msgEl.classList.remove('hidden');
    }
    return;
  }

  if (btn) btn.disabled = true;
  if (msgEl) {
    msgEl.innerText = 'ルームを作成中...';
    msgEl.classList.remove('is-error');
    msgEl.classList.remove('hidden');
  }

  const ok = await ensureFirebase();
  if (!ok) {
    if (btn) btn.disabled = false;
    if (msgEl) msgEl.classList.add('hidden');
    return;
  }

  try {
    const snap = buildCurrentSnapshot(logicalScreen || 'board');
    await fbFns.set(fbFns.ref(fbDb, `rooms/${code}`), {
      snapshot: snap,
      event: null
    });

    syncEnabled = true;
    currentRoomCode = code;
    updateSyncStatusBadge();
    subscribeToRoom(code);

    addLog(`📡 途中からルーム「${code}」を作成しました。`);

    if (msgEl) msgEl.classList.add('hidden');
    if (btn) btn.disabled = false;

    // そのまま同じモーダルをQRコード表示に切り替え
    document.getElementById('sync-modal-create')?.classList.add('hidden');
    document.getElementById('sync-modal-qr')?.classList.remove('hidden');
    refreshSyncQrCode();
  } catch (err) {
    console.error('Mid-game room create error:', err);
    if (msgEl) {
      msgEl.innerText = 'ルーム作成に失敗しました: ' + err.message;
      msgEl.classList.add('is-error');
    }
    if (btn) btn.disabled = false;
  }
}

async function copyJoinUrl() {
  if (!currentRoomCode) return;
  const asControl = document.getElementById('chk-qr-as-control')?.checked ?? true;
  const joinUrl = buildJoinUrl(currentRoomCode, asControl);
  const copyBtn = document.getElementById('btn-copy-join-url');

  try {
    await navigator.clipboard.writeText(joinUrl);
    if (copyBtn) copyBtn.innerText = '✅ コピーしました！';
  } catch (e) {
    window.prompt('以下のURLをコピーして共有してください：', joinUrl);
  }
}

function detachRoomListener() {
  if (roomUnsubscribe) {
    try {
      roomUnsubscribe();
    } catch (e) {}
    roomUnsubscribe = null;
  }
}

function subscribeToRoom(roomCode) {
  detachRoomListener();
  if (!fbDb || !fbFns) return;

  const roomRef = fbFns.ref(fbDb, `rooms/${roomCode}`);
  roomUnsubscribe = fbFns.onValue(roomRef, (snapshot) => {
    const val = snapshot.val();
    if (!val || !val.event) return;

    const ev = val.event;
    if (!ev.id || processedEventIds.has(ev.id)) return;
    processedEventIds.add(ev.id);

    if (processedEventIds.size > 100) {
      const first = processedEventIds.values().next().value;
      processedEventIds.delete(first);
    }

    processGameEvent(ev, val.snapshot || null);
  });
}

function buildCurrentSnapshot(screenName) {
  return {
    players: JSON.parse(JSON.stringify(players)),
    board: JSON.parse(JSON.stringify(board)),
    eggDeck: [...eggDeck],
    currentEggCard: currentEggCard,
    activePlayerIndex: activePlayerIndex,
    currentTurnDices: [...currentTurnDices],
    projectedTargetPos: projectedTargetPos,
    screen: screenName || logicalScreen || 'board',
    logs: [...logHistory].slice(0, 30),
    updatedAt: Date.now()
  };
}

async function dispatchGameEvent(type, payload = {}, snapshotOverride = null) {
  const ev = {
    id: `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
    senderId: MY_CLIENT_ID,
    type,
    payload,
    timestamp: Date.now()
  };

  if (!syncEnabled || !currentRoomCode || !fbDb || !fbFns) {
    processedEventIds.add(ev.id);
    processGameEvent(ev, snapshotOverride);
    return;
  }

  try {
    const updates = {};
    updates[`rooms/${currentRoomCode}/event`] = ev;
    if (snapshotOverride) {
      updates[`rooms/${currentRoomCode}/snapshot`] = snapshotOverride;
    }
    await fbFns.update(fbFns.ref(fbDb), updates);
  } catch (err) {
    console.error('Firebase sync error:', err);
  }
}

async function joinExistingRoom() {
  const codeInput = document.getElementById('join-room-code');
  const msgEl = document.getElementById('join-status-msg');
  const btn = document.getElementById('btn-join-room');

  const code = (codeInput?.value || '').trim();
  if (!code) {
    msgEl.innerText = 'ルーム番号を入力してください';
    msgEl.classList.add('is-error');
    msgEl.classList.remove('hidden');
    return;
  }

  btn.disabled = true;
  msgEl.innerText = '接続中...';
  msgEl.classList.remove('is-error');
  msgEl.classList.remove('hidden');

  const ok = await ensureFirebase();
  if (!ok) {
    btn.disabled = false;
    msgEl.classList.add('hidden');
    return;
  }

  try {
    const snap = await fbFns.get(fbFns.ref(fbDb, `rooms/${code}`));
    if (!snap.exists() || !snap.val().snapshot) {
      msgEl.innerText = `ルーム「${code}」が見つかりません。1台目で先にゲーム開始してください。`;
      msgEl.classList.add('is-error');
      btn.disabled = false;
      return;
    }

    initAudio();
    const roomData = snap.val();
    if (roomData.event && roomData.event.id) {
      processedEventIds.add(roomData.event.id);
    }

    syncEnabled = true;
    currentRoomCode = code;
    updateSyncStatusBadge();
    subscribeToRoom(code);

    restoreFromSnapshot(roomData.snapshot);

    const wantStandby = displayRole === 'control' && document.getElementById('chk-camera-standby')?.checked;
    if (wantStandby && !cameraStandby) {
      startCameraStandby();
    }

    msgEl.classList.add('hidden');
    btn.disabled = false;
  } catch (err) {
    console.error('Join room error:', err);
    msgEl.innerText = '参加に失敗しました: ' + err.message;
    msgEl.classList.add('is-error');
    btn.disabled = false;
  }
}

function restoreFromSnapshot(snap) {
  if (!snap) return;
  setGazeInputActive(false);

  const rawPlayers = Array.isArray(snap.players)
    ? snap.players
    : (snap.players ? Object.values(snap.players) : []);
  players = rawPlayers.map(p => ({
    ...p,
    eggs: Array.isArray(p.eggs) ? [...p.eggs] : [],
    score: typeof p.score === 'number' ? p.score : 0
  }));
  const rawBoard = snap.board || {};
  board = Array.from({ length: BOARD_SIZE }, (_, idx) => {
    const cellArr = rawBoard[idx];
    return Array.isArray(cellArr) ? [...cellArr] : [];
  });

  eggDeck = Array.isArray(snap.eggDeck) ? [...snap.eggDeck] : [];
  currentEggCard = snap.currentEggCard !== undefined ? snap.currentEggCard : null;
  activePlayerIndex = snap.activePlayerIndex || 0;
  currentTurnDices = Array.isArray(snap.currentTurnDices) ? [...snap.currentTurnDices] : [];
  projectedTargetPos = snap.projectedTargetPos !== undefined ? snap.projectedTargetPos : null;
  logHistory = Array.isArray(snap.logs) ? [...snap.logs] : [];
  logicalScreen = snap.screen || 'board';

  actionSessionId++;
  clearBoardStageTimer();
  clearPostRollCooldown();
  setBoardPostControlsVisible(false);
  isMoving = false;
  isDiceRolling = false;
  isAwaitingPostRoll = false;
  pendingRollData = null;

  if (currentEggCard !== null) {
    document.getElementById('current-egg-card').innerText = currentEggCard;
    document.getElementById('deck-count-badge').innerText = `残り卵カード: ${eggDeck.length}枚`;
  } else {
    document.getElementById('current-egg-card').innerText = '-';
    document.getElementById('deck-count-badge').innerText = '残り卵カード: なし';
  }

  renderDiceSlots();

  renderLogsFromHistory();

  document.getElementById('board-message')?.classList.add('hidden');
  document.getElementById('setup-modal').classList.add('hidden');
  document.getElementById('result-modal').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.add('hidden');

  renderBoard();
  updateUI();
  highlightTargetCell(projectedTargetPos);
  autoFitZoom();

  applyDisplayRoleConstraints();
}

function processGameEvent(ev, snapshot) {
  const { type, payload } = ev;

  switch (type) {
    case 'START_GAME':
      if (snapshot) {
        restoreFromSnapshot(snapshot);
      }
      break;

    case 'OPEN_CHOICE':
      logicalScreen = 'choice';
      if (displayRole === 'control') {
        openChoiceScreenLocal(true);
      } else {
        updateBoardThinkingInstruction(true);
      }
      break;

    case 'HIDE_CHOICE':
      logicalScreen = 'board';
      if (displayRole === 'normal') {
        updateBoardThinkingInstruction(false);
      }
      break;

    case 'OPEN_DICE':
      logicalScreen = 'dice';
      notifyBoardRollChosen();
      if (displayRole === 'control') {
        openDiceScreenLocal(true);
      }
      break;

    case 'ROLL_DICE':
      logicalScreen = 'dice';
      triggerDiceRollLocal(payload.rollVal);
      break;

    case 'REDO_DICE':
      logicalScreen = 'dice';
      handleDiceRedoLocal();
      break;

    case 'CONFIRM_ROLL':
      confirmPendingRollLocal(payload);
      break;

    case 'MOVE_STEPS':
      executeStepMovementLocal(payload.movingPlayerId, payload.steps, true);
      break;

    case 'RESET_GAME':
      resetGameLocal();
      break;
  }
}

/* =========================================================
 * 6. 画面自動フィット（iPad横向き・PCレスポンシブ）
 * ========================================================= */
function autoFitZoom() {
  const actualVh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const actualVw = window.visualViewport ? window.visualViewport.width : window.innerWidth;
  document.documentElement.style.setProperty('--app-vh', `${actualVh}px`);

  const zoomContainer = document.getElementById('zoom-container');
  if (!zoomContainer) return;

  const baseWidth = 1440;
  const baseHeight = 780;
  const headerHeight = 56;
  const footerHeight = 36;

  const availWidth = actualVw;
  const availHeight = actualVh - headerHeight - footerHeight;

  const scaleX = availWidth / baseWidth;
  const scaleY = availHeight / baseHeight;
  const scale = Math.min(scaleX, scaleY, 1.15);

  zoomContainer.style.transform = `scale(${scale})`;

  const scaledWidth = baseWidth * scale;
  const offsetX = Math.max(0, (availWidth - scaledWidth) / 2);
  zoomContainer.style.marginLeft = `${offsetX}px`;

  const scaledHeight = baseHeight * scale;
  const offsetY = Math.max(0, (availHeight - scaledHeight) / 2);
  zoomContainer.style.marginTop = `${offsetY}px`;
}

window.addEventListener('resize', autoFitZoom);
window.addEventListener('orientationchange', () => {
  setTimeout(autoFitZoom, 150);
  if (gazeInputActive) {
    beginAutoCalibration(false);
  }
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', autoFitZoom);
}

/* =========================================================
 * 7. Web Audio API (効果音の合成)
 * ========================================================= */
function initAudio() {
  try {
    if (!audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      audioCtx = new AudioContext();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  } catch (e) {}
}

function playTone(freq, type, duration, delay = 0) {
  if (!audioCtx) return;
  setTimeout(() => {
    try {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + duration);
    } catch (e) {
      console.error(e);
    }
  }, delay * 1000);
}

function soundModeSwitch(isGaze) {
  initAudio();
  if (isGaze) {
    playTone(587.33, 'sine', 0.08, 0);
    playTone(880, 'sine', 0.12, 0.07);
  } else {
    playTone(523.25, 'sine', 0.08, 0);
  }
}

function soundCalibStart() {
  initAudio();
  playTone(659.25, 'sine', 0.07, 0);
}

function soundCalibDone() {
  initAudio();
  playTone(783.99, 'sine', 0.07, 0);
  playTone(1046.5, 'sine', 0.11, 0.06);
}

function soundChoicePick(isMove) {
  initAudio();
  if (isMove) {
    playTone(523.25, 'triangle', 0.09, 0);
    playTone(659.25, 'triangle', 0.14, 0.08);
  } else {
    playTone(440, 'triangle', 0.08, 0);
    playTone(587.33, 'triangle', 0.12, 0.07);
  }
}

function soundDiceRoll() {
  initAudio();
  playTone(320, 'triangle', 0.08, 0);
  playTone(480, 'triangle', 0.08, 0.06);
  playTone(420, 'triangle', 0.08, 0.12);
}

function soundRedo() {
  initAudio();
  playTone(440, 'sine', 0.09, 0);
  playTone(330, 'sine', 0.14, 0.08);
}

function soundMoveStep() {
  initAudio();
  playTone(587.33, 'sine', 0.08, 0);
}

function soundBurst() {
  initAudio();
  playTone(220, 'sawtooth', 0.25, 0);
  playTone(146.83, 'sawtooth', 0.35, 0.2);
}

function soundEggGet() {
  initAudio();
  playTone(523.25, 'sine', 0.15, 0);
  playTone(659.25, 'sine', 0.15, 0.12);
  playTone(783.99, 'sine', 0.3, 0.24);
}

function soundVictory() {
  initAudio();
  [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
    playTone(f, 'triangle', 0.35, idx * 0.15);
  });
}

/* =========================================================
 * 8. 内蔵カメラ待機 ＆ 眼鏡・曖昧視線・顔向き優先判定
 * ========================================================= */
async function toggleCameraStandby() {
  if (displayRole !== 'control' || cameraLoading) return;
  if (cameraStandby) {
    stopCameraStandby();
  } else {
    await startCameraStandby();
  }
}

async function startCameraStandby() {
  if (cameraStandby) return true;
  if (cameraLoading) return false;
  cameraLoading = true;
  updateCameraButtonUI('loading');

  const monitor = document.getElementById('camera-monitor');
  const statusEl = document.getElementById('camera-status-text');
  const video = document.getElementById('gaze-video');

  monitor.classList.remove('hidden');
  monitor.classList.remove('is-active');
  statusEl.innerText = 'カメラ起動中...';

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('このブラウザはカメラに対応していません');
    }

    videoStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 320 },
        height: { ideal: 240 }
      },
      audio: false
    });

    video.srcObject = videoStream;
    await video.play();

    statusEl.innerText = '視線AI準備中...';

    if (!faceLandmarker) {
      const visionModule = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const { FilesetResolver, FaceLandmarker } = visionModule;

      const filesetResolver = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
      );

      faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
          delegate: 'GPU'
        },
        outputFaceBlendshapes: true,
        runningMode: 'VIDEO',
        numFaces: 1,
        // 眼鏡や照明反射でも顔をロストしにくいよう検出信頼度を緩和
        minFaceDetectionConfidence: 0.35,
        minFacePresenceConfidence: 0.35,
        minTrackingConfidence: 0.35
      });
    }

    cameraStandby = true;
    cameraLoading = false;
    smoothedGazeScore = 0;
    gazeBaselineOffset = 0;
    updateCameraButtonUI('on');
    statusEl.innerText = gazeInputActive ? '視線入力ON' : '待機中（タッチ操作）';

    lastVideoTime = -1;
    cameraLoopRafId = requestAnimationFrame(cameraDetectionLoop);
    return true;
  } catch (err) {
    console.error('Camera standby init error:', err);
    stopCameraStandby();
    alert('カメラの起動に失敗しました。ブラウザのカメラ許可を確認してください。\n(' + err.message + ')');
    return false;
  }
}

function stopCameraStandby() {
  cameraStandby = false;
  cameraLoading = false;
  setGazeInputActive(false);

  if (cameraLoopRafId) {
    cancelAnimationFrame(cameraLoopRafId);
    cameraLoopRafId = null;
  }

  if (videoStream) {
    videoStream.getTracks().forEach(track => track.stop());
    videoStream = null;
  }

  const video = document.getElementById('gaze-video');
  if (video) video.srcObject = null;

  document.getElementById('camera-monitor')?.classList.add('hidden');
  updateCameraButtonUI('off');
}

function updateCameraButtonUI(state) {
  const btn = document.getElementById('btn-camera-toggle');
  if (!btn) return;
  if (state === 'loading') {
    btn.innerText = '📷 準備中...';
    btn.classList.remove('btn-camera-on');
  } else if (state === 'on') {
    btn.innerText = '📷 カメラ待機: ON';
    btn.classList.add('btn-camera-on');
  } else {
    btn.innerText = '📷 カメラ待機: OFF';
    btn.classList.remove('btn-camera-on');
  }
}

function computeTrimmedMean(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length < 5) {
    return sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  }
  const trim = Math.floor(sorted.length * 0.2);
  const sliced = sorted.slice(trim, sorted.length - trim);
  return sliced.reduce((acc, v) => acc + v, 0) / sliced.length;
}

function beginAutoCalibration(playSound = false) {
  autoCalibState = gazeInputActive ? 'waiting' : 'idle';
  autoCalibStartTime = 0;
  autoCalibSamples = [];
  faceLostSince = 0;
  smoothedGazeScore = 0;
  stopGazeTracking();
  if (playSound) soundModeSwitch(true);
  updateGazeVisualState();
}

function resetChoiceSeesaw() {
  const leftPane = document.getElementById('choice-left');
  const rightPane = document.getElementById('choice-right');
  [leftPane, rightPane].forEach(pane => {
    if (!pane) return;
    pane.style.transform = '';
    pane.style.opacity = '';
    pane.style.filter = '';
    pane.style.zIndex = '';
  });
}

function updateChoiceSeesaw(score, faceDetected) {
  const choiceScreen = document.getElementById('choice-screen');
  const choiceVisible = choiceScreen && !choiceScreen.classList.contains('hidden');
  if (!gazeInputActive || autoCalibState !== 'done' || !choiceVisible || !faceDetected) {
    resetChoiceSeesaw();
    return;
  }

  const leftPane = document.getElementById('choice-left');
  const rightPane = document.getElementById('choice-right');
  if (!leftPane || !rightPane) return;

  const leftDisabled = leftPane.classList.contains('disabled');
  const rightDisabled = rightPane.classList.contains('disabled');

  const lean = Math.max(-1, Math.min(1, score / GAZE_SEESAW_FULL_SCALE));
  const strength = Math.abs(lean);

  if (strength < 0.08) {
    resetChoiceSeesaw();
    return;
  }

  if (lean < 0 && !leftDisabled) {
    const grow = 1 + 0.055 * strength;
    const bright = 1 + 0.14 * strength;
    leftPane.style.transform = `scale(${grow.toFixed(3)})`;
    leftPane.style.opacity = '1';
    leftPane.style.filter = `brightness(${bright.toFixed(3)})`;
    leftPane.style.zIndex = '5';

    if (!rightDisabled) {
      const shrink = 1 - 0.055 * strength;
      const dimOp = 1 - 0.36 * strength;
      const dimBr = 1 - 0.22 * strength;
      const dimSat = 1 - 0.35 * strength;
      rightPane.style.transform = `scale(${shrink.toFixed(3)})`;
      rightPane.style.opacity = dimOp.toFixed(3);
      rightPane.style.filter = `brightness(${dimBr.toFixed(3)}) saturate(${dimSat.toFixed(3)})`;
      rightPane.style.zIndex = '1';
    } else {
      rightPane.style.transform = '';
      rightPane.style.opacity = '';
      rightPane.style.filter = '';
      rightPane.style.zIndex = '';
    }
  } else if (lean > 0 && !rightDisabled) {
    const grow = 1 + 0.055 * strength;
    const bright = 1 + 0.14 * strength;
    rightPane.style.transform = `scale(${grow.toFixed(3)})`;
    rightPane.style.opacity = '1';
    rightPane.style.filter = `brightness(${bright.toFixed(3)})`;
    rightPane.style.zIndex = '5';

    if (!leftDisabled) {
      const shrink = 1 - 0.055 * strength;
      const dimOp = 1 - 0.36 * strength;
      const dimBr = 1 - 0.22 * strength;
      const dimSat = 1 - 0.35 * strength;
      leftPane.style.transform = `scale(${shrink.toFixed(3)})`;
      leftPane.style.opacity = dimOp.toFixed(3);
      leftPane.style.filter = `brightness(${dimBr.toFixed(3)}) saturate(${dimSat.toFixed(3)})`;
      leftPane.style.zIndex = '1';
    } else {
      leftPane.style.transform = '';
      leftPane.style.opacity = '';
      leftPane.style.filter = '';
      leftPane.style.zIndex = '';
    }
  } else {
    resetChoiceSeesaw();
  }
}

function setFocusTargetProgress(ratio) {
  const ring = document.getElementById('gaze-focus-ring');
  if (!ring) return;
  const clamped = Math.max(0, Math.min(1, ratio));
  ring.style.setProperty('--calib-deg', `${(clamped * 360).toFixed(1)}deg`);
}

function updateGazeSliders(score, faceDetected, direction) {
  const isWaiting = gazeInputActive && autoCalibState === 'waiting';
  const isSampling = gazeInputActive && autoCalibState === 'sampling';
  const isCalibrating = isWaiting || isSampling;

  const ratio = Math.max(-1, Math.min(1, score / GAZE_SLIDER_FULL_SCALE));
  const offsetPct = ratio * 44; // 6% .. 94%
  const dotPct = isCalibrating || !faceDetected ? 50 : 50 + offsetPct;
  const fillLeft = offsetPct < 0 ? 50 + offsetPct : 50;
  const fillWidth = isCalibrating || !faceDetected ? 0 : Math.abs(offsetPct);

  // 選択画面スライダー
  const cWrap = document.getElementById('choice-gaze-slider-wrap');
  if (cWrap) {
    cWrap.classList.toggle('hidden', !gazeInputActive);
    const cDot = document.getElementById('choice-slider-dot');
    const cFill = document.getElementById('choice-slider-fill');
    const cArrowL = document.getElementById('choice-slider-arrow-left');
    const cArrowR = document.getElementById('choice-slider-arrow-right');
    const cStatus = document.getElementById('choice-slider-status');

    const leftDisabled = document.getElementById('choice-left')?.classList.contains('disabled');
    const rightDisabled = document.getElementById('choice-right')?.classList.contains('disabled');
    const trigLeft = !isCalibrating && faceDetected && direction === 'left' && !leftDisabled;
    const trigRight = !isCalibrating && faceDetected && direction === 'right' && !rightDisabled;
    const triggered = trigLeft || trigRight;

    cWrap.classList.toggle('is-triggered', triggered);
    cWrap.classList.toggle('is-calib', isCalibrating);

    cArrowL?.classList.toggle('is-active', trigLeft);
    cArrowR?.classList.toggle('is-active', trigRight);
    cArrowL?.classList.toggle('is-disabled', Boolean(leftDisabled));
    cArrowR?.classList.toggle('is-disabled', Boolean(rightDisabled));

    if (cDot) {
      cDot.style.left = `${dotPct}%`;
      cDot.classList.remove('state-lost', 'state-calib', 'state-triggered', 'state-ok');
      if (isCalibrating) {
        cDot.classList.add('state-calib');
      } else if (!faceDetected) {
        cDot.classList.add('state-lost');
      } else if (triggered) {
        cDot.classList.add('state-triggered');
      }
    }

    if (cFill) {
      cFill.style.left = `${fillLeft}%`;
      cFill.style.width = `${fillWidth}%`;
      cFill.classList.remove('fill-left', 'fill-right', 'fill-locked');
      if (triggered) {
        cFill.classList.add('fill-locked');
      } else if (offsetPct < 0) {
        cFill.classList.add('fill-left');
      } else if (offsetPct > 0) {
        cFill.classList.add('fill-right');
      }
    }

    if (cStatus) {
      if (isWaiting) {
        cStatus.innerText = '顔を探しています…';
      } else if (isSampling) {
        cStatus.innerText = '正面合わせ中…';
      } else if (!faceDetected) {
        cStatus.innerText = '顔が外れました';
      } else if (trigLeft) {
        cStatus.innerText = '◀ 左を注視中';
      } else if (trigRight) {
        cStatus.innerText = '右を注視中 ▶';
      } else {
        cStatus.innerText = '● まんなか';
      }
    }
  }

  // ダイス画面ミニスライダー（ロール中・次へ待ち中は非表示）
  const dWrap = document.getElementById('dice-gaze-slider-wrap');
  if (dWrap) {
    const showDiceSlider = gazeInputActive && !isDiceRolling && !isAwaitingPostRoll;
    dWrap.classList.toggle('hidden', !showDiceSlider);
    const dDot = document.getElementById('dice-slider-dot');
    const dFill = document.getElementById('dice-slider-fill');
    const dStatus = document.getElementById('dice-slider-status');

    dWrap.classList.toggle('is-triggered', !isCalibrating && faceDetected);
    dWrap.classList.toggle('is-calib', isCalibrating);

    if (dDot) {
      dDot.style.left = `${dotPct}%`;
      dDot.classList.remove('state-lost', 'state-calib', 'state-triggered', 'state-ok');
      if (isCalibrating) {
        dDot.classList.add('state-calib');
      } else if (!faceDetected) {
        dDot.classList.add('state-lost');
      } else {
        dDot.classList.add('state-ok');
      }
    }

    if (dFill) {
      dFill.style.left = `${fillLeft}%`;
      dFill.style.width = `${fillWidth}%`;
      dFill.classList.remove('fill-left', 'fill-right', 'fill-locked');
      if (!isCalibrating && faceDetected) {
        dFill.classList.add('fill-right');
      }
    }

    if (dStatus) {
      if (isWaiting) {
        dStatus.innerText = '顔を探しています…';
      } else if (isSampling) {
        dStatus.innerText = '正面合わせ中…';
      } else if (!faceDetected) {
        dStatus.innerText = '顔が外れました';
      } else {
        dStatus.innerText = '✅ 顔を認識中';
      }
    }
  }
}

function updateGazeVisualState() {
  const choiceScreen = document.getElementById('choice-screen');
  const diceScreen = document.getElementById('dice-screen');
  const monitor = document.getElementById('camera-monitor');
  const camStatus = document.getElementById('camera-status-text');
  const camDot = document.getElementById('camera-gaze-dot');
  const focusTarget = document.getElementById('gaze-focus-target');
  const focusLabel = document.getElementById('gaze-focus-label');
  const focusSub = document.getElementById('gaze-focus-sub');

  const isWaiting = gazeInputActive && autoCalibState === 'waiting';
  const isSampling = gazeInputActive && autoCalibState === 'sampling';
  const isCalibrating = isWaiting || isSampling;

  choiceScreen?.classList.toggle('gaze-active', gazeInputActive && !isCalibrating);
  diceScreen?.classList.toggle('gaze-active', gazeInputActive && !isCalibrating);
  choiceScreen?.classList.toggle('gaze-calibrating', isCalibrating);
  diceScreen?.classList.toggle('gaze-calibrating', isCalibrating);

  if (!gazeInputActive || isCalibrating) {
    resetChoiceSeesaw();
  }

  if (monitor) {
    monitor.classList.toggle('is-active', gazeInputActive && !isCalibrating);
    monitor.classList.toggle('is-calibrating', isCalibrating);
  }
  if (camStatus && cameraStandby) {
    if (!gazeInputActive) {
      camStatus.innerText = '待機中（タッチ操作）';
    } else if (isWaiting) {
      camStatus.innerText = '顔が映ると正面合わせ…';
    } else if (isSampling) {
      camStatus.innerText = '🎯 正面合わせ中…';
    } else {
      camStatus.innerText = '視線入力ON';
    }
  }
  if ((!gazeInputActive || isCalibrating) && camDot) {
    camDot.style.left = '50%';
  }

  // 中央の注目アニメーション（waiting / sampling 中にカメ＆的を表示して自然と視線を集める）
  const anyOverlayVisible =
    (choiceScreen && !choiceScreen.classList.contains('hidden')) ||
    (diceScreen && !diceScreen.classList.contains('hidden'));
  if (focusTarget) {
    if (isCalibrating && anyOverlayVisible && !isDiceRolling && !isAwaitingPostRoll) {
      focusTarget.classList.remove('hidden');
      focusTarget.classList.toggle('is-waiting', isWaiting);
      focusTarget.classList.toggle('is-sampling', isSampling);
      if (isWaiting) {
        setFocusTargetProgress(0);
        if (focusLabel) focusLabel.innerText = 'ここを見てね';
        if (focusSub) focusSub.innerText = '顔が映ると自動で正面合わせします';
      } else {
        if (focusLabel) focusLabel.innerText = 'そのまま まっすぐ！';
        if (focusSub) focusSub.innerText = '自動で正面を合わせています…';
      }
    } else {
      focusTarget.classList.add('hidden');
      focusTarget.classList.remove('is-waiting', 'is-sampling');
      setFocusTargetProgress(0);
    }
  }

  updateGazeSliders(smoothedGazeScore, autoCalibState === 'done' && faceLostSince === 0, 'center');

  const badges = [
    document.getElementById('choice-mode-badge'),
    document.getElementById('dice-mode-badge')
  ];
  badges.forEach(b => {
    if (!b) return;
    if (!gazeInputActive) {
      b.innerText = '👆 タッチ操作';
      b.className = 'mode-badge mode-badge-touch';
    } else if (isWaiting) {
      b.innerText = '🎯 顔を映してください';
      b.className = 'mode-badge mode-badge-calibrating';
    } else if (isSampling) {
      b.innerText = '🎯 正面合わせ中…';
      b.className = 'mode-badge mode-badge-calibrating';
    } else {
      b.innerText = '👁️ 視線入力ON（2秒注視）';
      b.className = 'mode-badge mode-badge-gaze';
    }
  });

  const toggleBtns = [
    document.getElementById('btn-choice-gaze-toggle'),
    document.getElementById('btn-dice-gaze-toggle')
  ];
  toggleBtns.forEach(btn => {
    if (!btn) return;
    btn.innerText = gazeInputActive ? '👆 タッチに戻す' : '👁️ 視線入力にする';
    btn.classList.toggle('is-gaze-on', gazeInputActive);
  });

  const calBtns = [
    document.getElementById('btn-choice-calibrate'),
    document.getElementById('btn-dice-calibrate')
  ];
  calBtns.forEach(btn => {
    if (!btn) return;
    btn.classList.toggle('hidden', !gazeInputActive);
  });

  updateChoiceScreenSubtexts();
  updateDiceScreenInstructionText();
}

function calibrateGazeCenter(event) {
  if (event) event.stopPropagation();
  if (!gazeInputActive) return;
  beginAutoCalibration(true);
}

async function toggleGazeInputMode(event) {
  if (event) event.stopPropagation();
  if (displayRole !== 'control') return;

  if (gazeInputActive) {
    setGazeInputActive(false);
    soundModeSwitch(false);
  } else {
    if (!cameraStandby) {
      const ok = await startCameraStandby();
      if (!ok) return;
    }
    setGazeInputActive(true);
    soundModeSwitch(true);
  }
}

function setGazeInputActive(active) {
  gazeInputActive = Boolean(active);
  stopGazeTracking();
  if (gazeInputActive) {
    beginAutoCalibration(false);
  } else {
    autoCalibState = 'idle';
    autoCalibStartTime = 0;
    autoCalibSamples = [];
    faceLostSince = 0;
    smoothedGazeScore = 0;
    updateGazeVisualState();
  }
}

function updateChoiceScreenSubtexts() {
  const count = currentTurnDices.length;
  const rollSub = document.getElementById('choice-roll-sub');
  const moveSub = document.getElementById('choice-move-sub');
  if (!rollSub || !moveSub) return;

  if (isTouchLocked()) {
    rollSub.innerText = '⏳ 少し待ってからタッチしてね…';
    moveSub.innerText = count === 0 ? '※1個目はサイコロを振ります' : '⏳ 少し待ってからタッチしてね…';
    return;
  }

  if (gazeInputActive && (autoCalibState === 'waiting' || autoCalibState === 'sampling')) {
    rollSub.innerText = '🎯 正面を合わせています…';
    moveSub.innerText = count === 0 ? '※1個目はサイコロを振ります' : '🎯 正面を合わせています…';
    return;
  }

  if (count === 0) {
    rollSub.innerText = gazeInputActive ? '左を見る／顔を少し左へ（またはタッチ）' : '画面をタッチして振る';
    moveSub.innerText = '※1個目はサイコロを振ります';
  } else {
    rollSub.innerText = gazeInputActive
      ? `${count + 1}個目：左を見る／顔を左へ（8以上でバースト）`
      : `${count + 1}個目：タッチして振る（合計8以上でバースト）`;
    moveSub.innerText = gazeInputActive
      ? '右を見る／顔を少し右へ（またはタッチ）'
      : 'タッチしてここで進む';
  }
}

function updateDiceScreenInstructionText() {
  if (isDiceRolling || isAwaitingPostRoll) return;
  const title = document.getElementById('dice-screen-title');
  const msg = document.getElementById('dice-screen-message');
  if (!title || !msg) return;

  const diceNum = currentTurnDices.length + 1;
  if (isTouchLocked()) {
    title.innerText = `${diceNum}個目のサイコロを振ろう！`;
    msg.innerText = '⏳ 少し待ってから画面をタッチしてください…';
    return;
  }

  if (gazeInputActive && (autoCalibState === 'waiting' || autoCalibState === 'sampling')) {
    title.innerText = '🎯 まっすぐ見てね…';
    msg.innerText = autoCalibState === 'waiting'
      ? 'カメラに顔が映ると自動で正面合わせを始めます'
      : '正面を自動で合わせています（約0.5秒）';
    return;
  }

  if (gazeInputActive) {
    title.innerText = `${diceNum}個目：画面を2秒見て振ろう！`;
    msg.innerText = '👁️ 視線入力ON：画面の方を2秒見る（またはタッチ）と振れます';
  } else {
    title.innerText = `${diceNum}個目のサイコロを振ろう！`;
    msg.innerText = '👆 タッチ操作：画面のどこかをタッチしてください';
  }
}

function cameraDetectionLoop() {
  if (!cameraStandby) return;

  if (!gazeInputActive) {
    cameraLoopRafId = requestAnimationFrame(cameraDetectionLoop);
    return;
  }

  const video = document.getElementById('gaze-video');
  const statusEl = document.getElementById('camera-status-text');
  const dotEl = document.getElementById('camera-gaze-dot');

  if (faceLandmarker && video && video.readyState >= 2) {
    if (video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const nowMs = performance.now();
      let result = null;
      try {
        result = faceLandmarker.detectForVideo(video, nowMs);
      } catch (e) {
        console.error(e);
      }

      if (result && result.faceLandmarks && result.faceLandmarks.length > 0) {
        const lm = result.faceLandmarks[0];

        // 1. 顔の左右の向き (Yaw) ＆ わずかな首の傾き (Roll) も加味して曖昧判定に対応
        const leftCheekX = lm[234].x;
        const rightCheekX = lm[454].x;
        const faceWidth = Math.max(0.05, Math.abs(rightCheekX - leftCheekX));
        const faceCenterX = (leftCheekX + rightCheekX) / 2;
        const noseOffset = (lm[1].x - faceCenterX) / faceWidth;
        const headYawScore = -noseOffset * 2.8; // 左: 負, 右: 正

        // 首の傾き（目尻の傾き）を少し補助に加える（首をかしげて左右を選ぶ生徒にも対応）
        const tiltDy = lm[263].y - lm[33].y;
        const tiltDx = Math.max(0.04, Math.abs(lm[263].x - lm[33].x));
        const headTiltScore = -(tiltDy / tiltDx) * 0.65;

        // 2. 瞳の左右視線（眼鏡の反射時は無理に瞳に頼らず顔向きを優先）
        let eyeScore = 0;
        let eyeConfidenceWeight = 0.35;
        if (result.faceBlendshapes && result.faceBlendshapes.length > 0) {
          const cats = result.faceBlendshapes[0].categories;
          const map = {};
          for (let i = 0; i < cats.length; i++) {
            map[cats[i].categoryName] = cats[i].score;
          }
          const lookLeft = ((map.eyeLookOutLeft || 0) + (map.eyeLookInRight || 0)) / 2;
          const lookRight = ((map.eyeLookOutRight || 0) + (map.eyeLookInLeft || 0)) / 2;
          eyeScore = (lookRight - lookLeft) * 2.1;

          // 瞳の動きが弱く検出されている場合（眼鏡反射など）はさらに顔向き比重を上げる
          if (Math.abs(lookRight - lookLeft) < 0.08) {
            eyeConfidenceWeight = 0.15;
          }
        }

        // カメラが左端・右端にあるiPadでもオフセットが飽和しないよう広めに保持
        const combinedRaw = Math.max(
          -1.8,
          Math.min(1.8, eyeScore * eyeConfidenceWeight + headYawScore * 0.85 + headTiltScore * 0.25)
        );
        latestRawGazeScore = combinedRaw;
        faceLostSince = 0;

        // 顔が映った直後の約0.5秒間で自動的に正面（基準値0）を計測
        if (autoCalibState === 'waiting') {
          autoCalibState = 'sampling';
          autoCalibStartTime = nowMs;
          autoCalibSamples = [combinedRaw];
          soundCalibStart();
          updateGazeVisualState();
          setFocusTargetProgress(0.05);
          handleCameraGazeState(false, 'none');
        } else if (autoCalibState === 'sampling') {
          autoCalibSamples.push(combinedRaw);
          const progress = (nowMs - autoCalibStartTime) / AUTO_CALIB_DURATION_MS;
          setFocusTargetProgress(progress);
          if (dotEl) dotEl.style.left = '50%';
          if (nowMs - autoCalibStartTime >= AUTO_CALIB_DURATION_MS && autoCalibSamples.length >= 3) {
            gazeBaselineOffset = computeTrimmedMean(autoCalibSamples);
            autoCalibState = 'done';
            smoothedGazeScore = 0;
            soundCalibDone();
            updateGazeVisualState();
          }
          handleCameraGazeState(false, 'none');
        } else {
          // 基準位置（正面）からの相対変化で左右を判定
          const calibratedScore = Math.max(-1, Math.min(1, combinedRaw - gazeBaselineOffset));
          smoothedGazeScore = smoothedGazeScore * 0.6 + calibratedScore * 0.4;

          const dotPct = Math.max(6, Math.min(94, 50 + Math.max(-1, Math.min(1, smoothedGazeScore / GAZE_SLIDER_FULL_SCALE)) * 44));
          if (dotEl) dotEl.style.left = `${dotPct}%`;

          // 曖昧な視線・顔の向きでも反応しやすいしきい値（±0.09）
          let direction = 'center';
          if (smoothedGazeScore < -GAZE_LR_THRESHOLD) {
            direction = 'left';
            if (statusEl) statusEl.innerText = '◀ 左を向いています';
          } else if (smoothedGazeScore > GAZE_LR_THRESHOLD) {
            direction = 'right';
            if (statusEl) statusEl.innerText = '右を向いています ▶';
          } else {
            if (statusEl) statusEl.innerText = '● 画面を見ています';
          }

          // シーソー演出 ＆ 小さめ矢印スライダーを更新
          updateChoiceSeesaw(smoothedGazeScore, true);
          updateGazeSliders(smoothedGazeScore, true, direction);

          // 眼鏡反射でeyeBlinkが誤反応しやすいため、顔が見えていれば即OKとする
          handleCameraGazeState(true, direction);
        }
      } else {
        if (faceLostSince === 0) {
          faceLostSince = nowMs;
        } else if (autoCalibState === 'sampling') {
          // 計測途中で顔が外れたら待機からやり直し
          autoCalibState = 'waiting';
          autoCalibSamples = [];
          updateGazeVisualState();
        } else if (autoCalibState === 'done' && nowMs - faceLostSince >= FACE_LOST_RECALIB_MS) {
          // 0.8秒以上顔が外れたら（生徒へiPadを向け直した・持ち替えた等）次回検出時に自動正面合わせ
          autoCalibState = 'waiting';
          autoCalibSamples = [];
          smoothedGazeScore = 0;
          updateGazeVisualState();
        }
        if (statusEl) statusEl.innerText = '顔を探しています...';
        if (dotEl) dotEl.style.left = '50%';
        updateChoiceSeesaw(0, false);
        updateGazeSliders(0, false, 'none');
        handleCameraGazeState(false, 'none');
      }
    }
  }

  cameraLoopRafId = requestAnimationFrame(cameraDetectionLoop);
}

function handleCameraGazeState(faceDetected, direction) {
  if (!gazeInputActive || autoCalibState !== 'done') {
    if (activeGazeTarget) stopGazeTracking();
    return;
  }

  const choiceVisible = !document.getElementById('choice-screen').classList.contains('hidden');
  const diceVisible = !document.getElementById('dice-screen').classList.contains('hidden');

  if (choiceVisible) {
    if (!faceDetected) {
      if (activeGazeTarget === 'choice-left' || activeGazeTarget === 'choice-right') {
        stopGazeTracking();
      }
      return;
    }

    const leftPane = document.getElementById('choice-left');
    const rightPane = document.getElementById('choice-right');

    if (direction === 'left' && !leftPane.classList.contains('disabled')) {
      if (activeGazeTarget !== 'choice-left') {
        startGazeTracking('choice-left', 100);
      }
    } else if (direction === 'right' && !rightPane.classList.contains('disabled')) {
      if (activeGazeTarget !== 'choice-right') {
        startGazeTracking('choice-right', 100);
      }
    } else {
      if (activeGazeTarget === 'choice-left' || activeGazeTarget === 'choice-right') {
        stopGazeTracking();
      }
    }
  } else if (diceVisible && !isDiceRolling && !isAwaitingPostRoll) {
    // ダイス画面では「顔がカメラに映っていれば（曖昧な視線でも）」2秒で振る
    if (faceDetected) {
      if (activeGazeTarget !== 'dice-screen') {
        startGazeTracking('dice-screen', 200);
      }
    } else {
      if (activeGazeTarget === 'dice-screen') {
        stopGazeTracking();
      }
    }
  } else {
    if (activeGazeTarget) stopGazeTracking();
  }
}

/* =========================================================
 * 9. 視線2秒注視ゲージ＆表示切替
 * ========================================================= */
function initGazeSettings() {
  try {
    const saved = localStorage.getItem('umigame_show_gaze_gauge');
    if (saved !== null) {
      showGazeGauge = saved === 'true';
    }
    const savedRole = localStorage.getItem('umigame_display_role');
    if (savedRole) {
      displayRole = normalizeDisplayRole(savedRole);
    }
  } catch (e) {}
  applyGazeGaugeVisibility();
  setDisplayRole(displayRole);
}

function toggleGazeGauge() {
  setGazeGaugeVisible(!showGazeGauge);
}

function setGazeGaugeVisible(visible) {
  showGazeGauge = Boolean(visible);
  try {
    localStorage.setItem('umigame_show_gaze_gauge', String(showGazeGauge));
  } catch (e) {}
  applyGazeGaugeVisibility();
}

function applyGazeGaugeVisibility() {
  document.body.classList.toggle('hide-gaze-gauge', !showGazeGauge);
  const btn = document.getElementById('btn-gaze-toggle');
  if (btn) {
    btn.innerText = showGazeGauge ? '👁️ 視線ゲージ: ON' : '👁️ 視線ゲージ: OFF';
    btn.classList.toggle('btn-gaze-on', showGazeGauge);
  }
  const chk = document.getElementById('chk-gaze-gauge');
  if (chk) {
    chk.checked = showGazeGauge;
  }
}

function resetAllGazeGauges() {
  ['gauge-choice-left', 'gauge-choice-right', 'gauge-dice-screen'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.width = '0%';
  });
  document.querySelectorAll('.choice-pane.gazing').forEach(el => el.classList.remove('gazing'));
}

function stopGazeTracking() {
  activeGazeTarget = null;
  gazeStartTime = 0;
  if (gazeRafId) {
    cancelAnimationFrame(gazeRafId);
    gazeRafId = null;
  }
  resetAllGazeGauges();
}

function startGazeTracking(targetKey, cooldownMs = 0) {
  stopGazeTracking();
  activeGazeTarget = targetKey;
  gazeCooldownUntil = performance.now() + cooldownMs;
  gazeStartTime = gazeCooldownUntil;

  if (targetKey === 'choice-left') {
    document.getElementById('choice-left')?.classList.add('gazing');
  } else if (targetKey === 'choice-right') {
    document.getElementById('choice-right')?.classList.add('gazing');
  }

  function step(now) {
    if (!gazeInputActive || !activeGazeTarget || activeGazeTarget !== targetKey) return;

    if (now < gazeCooldownUntil) {
      gazeRafId = requestAnimationFrame(step);
      return;
    }

    const elapsed = now - gazeStartTime;
    const pct = Math.min(100, Math.max(0, (elapsed / GAZE_DURATION_MS) * 100));

    if (targetKey === 'choice-left') {
      const bar = document.getElementById('gauge-choice-left');
      if (bar) bar.style.width = `${pct}%`;
    } else if (targetKey === 'choice-right') {
      const bar = document.getElementById('gauge-choice-right');
      if (bar) bar.style.width = `${pct}%`;
    } else if (targetKey === 'dice-screen') {
      const bar = document.getElementById('gauge-dice-screen');
      if (bar) bar.style.width = `${pct}%`;
    }

    if (elapsed >= GAZE_DURATION_MS) {
      const completedTarget = targetKey;
      stopGazeTracking();
      onGazeCompleted(completedTarget);
      return;
    }

    gazeRafId = requestAnimationFrame(step);
  }

  gazeRafId = requestAnimationFrame(step);
}

function onGazeCompleted(targetKey) {
  if (targetKey === 'choice-left') {
    selectChoiceRoll(true);
  } else if (targetKey === 'choice-right') {
    selectChoiceMove(true);
  } else if (targetKey === 'dice-screen') {
    triggerDiceRoll(true);
  }
}

function setupTouchListeners() {
  const choiceLeft = document.getElementById('choice-left');
  const choiceRight = document.getElementById('choice-right');
  const diceGazeZone = document.getElementById('dice-gaze-zone');

  choiceLeft.addEventListener('click', () => {
    if (choiceLeft.classList.contains('disabled')) return;
    if (isTouchLocked()) return; // 連続タッチ防止（1秒ロック中）
    stopGazeTracking();
    selectChoiceRoll(false);
  });

  choiceRight.addEventListener('click', () => {
    if (choiceRight.classList.contains('disabled')) return;
    if (isTouchLocked()) return; // 連続タッチ防止（1秒ロック中）
    stopGazeTracking();
    selectChoiceMove(false);
  });

  diceGazeZone.addEventListener('click', () => {
    if (isDiceRolling || isAwaitingPostRoll) return;
    if (isTouchLocked()) return; // 連続タッチ防止（1秒ロック中）
    stopGazeTracking();
    triggerDiceRoll(false);
  });

  // 通常モード：盤面中央の2択カード＆特大サイコロを直接タッチで操作（1秒クールダウン付き）
  const boardRollCard = document.getElementById('board-choice-card-roll');
  const boardMoveCard = document.getElementById('board-choice-card-move');
  const boardStageDice = document.getElementById('board-stage-dice');

  boardRollCard?.addEventListener('click', () => {
    if (displayRole !== 'normal') return;
    if (isMoving || isDiceRolling || isAwaitingPostRoll || logicalScreen === 'dice') return;
    if (boardRollCard.classList.contains('is-disabled') || boardRollCard.classList.contains('is-selected') || boardRollCard.classList.contains('is-unselected')) return;
    if (isTouchLocked()) return;
    selectChoiceRoll(false);
  });

  boardMoveCard?.addEventListener('click', () => {
    if (displayRole !== 'normal') return;
    if (isMoving || isDiceRolling || isAwaitingPostRoll || logicalScreen === 'dice') return;
    if (boardMoveCard.classList.contains('is-disabled') || boardMoveCard.classList.contains('is-selected') || boardMoveCard.classList.contains('is-unselected')) return;
    if (isTouchLocked()) return;
    selectChoiceMove(false);
  });

  boardStageDice?.addEventListener('click', () => {
    if (displayRole !== 'normal') return;
    if (!boardStageDice.classList.contains('is-rollable')) return;
    if (isMoving || isDiceRolling || isAwaitingPostRoll) return;
    if (isTouchLocked()) return;
    triggerDiceRoll(false);
  });
}

/* =========================================================
 * 10. 初期化・設定フロー
 * ========================================================= */
window.addEventListener('DOMContentLoaded', () => {
  initGazeSettings();
  initBoardLayout();
  setPlayerCount(10);
  regenerateRoomCode();
  setSyncModeUI('solo');
  updateSyncStatusBadge();
  setupTouchListeners();
  autoFitZoom();

  // QRコード読み取り（?room=1234&role=control）による自動参加
  try {
    const params = new URLSearchParams(window.location.search);
    const roomParam = (params.get('room') || '').trim();
    const roleParam = (params.get('role') || '').trim();
    if (roleParam === 'control' || roleParam === 'normal') {
      setDisplayRole(roleParam);
    }
    if (roomParam) {
      setSyncModeUI('join');
      const joinInput = document.getElementById('join-room-code');
      if (joinInput) joinInput.value = roomParam;
      joinExistingRoom();
    }
  } catch (e) {
    console.warn('URL param parse error:', e);
  }
});

function initBoardLayout() {
  const boardEl = document.getElementById('board');
  const oldCells = boardEl.querySelectorAll('.cell');
  oldCells.forEach(c => c.remove());

  const centerX = 50;
  const centerY = 50;
  const radiusX = 45;
  const radiusY = 41;

  for (let i = 0; i < BOARD_SIZE; i++) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    cell.id = `cell-${i}`;

    if (i === 0) {
      cell.classList.add('start-cell');
      cell.innerHTML = '産卵場<br>0';
    } else {
      cell.innerText = i;
    }

    const angle = (i / BOARD_SIZE) * 2 * Math.PI - Math.PI / 2;
    const left = centerX + radiusX * Math.cos(angle);
    const top = centerY + radiusY * Math.sin(angle);

    cell.style.left = `${left}%`;
    cell.style.top = `${top}%`;

    const stackContainer = document.createElement('div');
    stackContainer.className = 'cell-stack';
    stackContainer.id = `stack-${i}`;
    cell.appendChild(stackContainer);

    boardEl.appendChild(cell);
  }
}

function setPlayerCount(num) {
  document.querySelectorAll('.btn-num').forEach((btn) => {
    btn.classList.toggle('active', parseInt(btn.innerText) === num);
  });

  const container = document.getElementById('player-names-container');
  container.innerHTML = '';
  for (let i = 0; i < num; i++) {
    const group = document.createElement('div');
    group.className = 'name-input-group';
    group.innerHTML = `
      <span class="color-dot" style="background: ${PLAYER_COLORS[i].hex};"></span>
      <label>${PLAYER_COLORS[i].label}</label>
      <input type="text" id="p-name-${i}" value="プレイヤー${i + 1}" placeholder="名前を入力" maxlength="8">
    `;
    container.appendChild(group);
  }
}

function shuffleArray(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

async function startGame() {
  initAudio();
  setGazeInputActive(false);

  const startBtn = document.getElementById('btn-start-game');
  startBtn.disabled = true;

  if (setupSyncMode === 'host') {
    const code = (document.getElementById('host-room-code')?.value || '').trim();
    if (!code) {
      alert('ルーム番号を入力してください。');
      startBtn.disabled = false;
      return;
    }
    const ok = await ensureFirebase();
    if (!ok) {
      startBtn.disabled = false;
      return;
    }
    syncEnabled = true;
    currentRoomCode = code;
    updateSyncStatusBadge();
    subscribeToRoom(code);
  } else {
    detachRoomListener();
    syncEnabled = false;
    currentRoomCode = '';
    updateSyncStatusBadge();
  }

  const count = document.querySelectorAll('.name-input-group').length;
  const entries = [];
  for (let i = 0; i < count; i++) {
    const inputVal = document.getElementById(`p-name-${i}`).value.trim();
    const playerName = inputVal || `プレイヤー${i + 1}`;
    entries.push({
      colorLabel: PLAYER_COLORS[i].label,
      name: playerName,
      color: PLAYER_COLORS[i].hex
    });
  }

  // Fisher-Yatesシャッフルでカメの上下・手番順・右側スコア表示順を一括シャッフル
  shuffleArray(entries);

  players = [];
  board = Array.from({ length: BOARD_SIZE }, () => []);
  entries.forEach((entry, i) => {
    players.push({
      id: i,
      colorLabel: entry.colorLabel,
      name: entry.name,
      color: entry.color,
      eggs: [],
      score: 0
    });
    board[0].push(i);
  });

  eggDeck = shuffleArray([...INITIAL_DECK]);
  drawNextEggCard();

  activePlayerIndex = 0;
  currentTurnDices = [];
  projectedTargetPos = null;
  logHistory = ['ゲームが開始されました！'];
  isMoving = false;
  isDiceRolling = false;
  isAwaitingPostRoll = false;
  pendingRollData = null;

  const wantStandby = displayRole === 'control' && document.getElementById('chk-camera-standby')?.checked;
  if (wantStandby && !cameraStandby) {
    startCameraStandby();
  }

  const snap = buildCurrentSnapshot('board');
  await dispatchGameEvent('START_GAME', {}, snap);
  startBtn.disabled = false;

  if (syncEnabled && currentRoomCode) {
    openSyncModal();
  }
}

function drawNextEggCard() {
  if (eggDeck.length > 0) {
    currentEggCard = eggDeck.pop();
    document.getElementById('current-egg-card').innerText = currentEggCard;
    document.getElementById('deck-count-badge').innerText = `残り卵カード: ${eggDeck.length}枚`;
  } else {
    currentEggCard = null;
    document.getElementById('current-egg-card').innerText = '-';
    document.getElementById('deck-count-badge').innerText = '残り卵カード: なし';
  }
}

/* =========================================================
 * 11. 行き先ハイライト（点滅）管理
 * ========================================================= */
function clearTargetHighlight() {
  projectedTargetPos = null;
  document.querySelectorAll('.cell.target-pulse').forEach(c => {
    c.classList.remove('target-pulse', 'target-tentative');
  });
}

function highlightTargetCell(targetPos, isTentative = false) {
  clearTargetHighlight();
  if (targetPos !== null && targetPos !== undefined) {
    projectedTargetPos = targetPos;
    const targetCell = document.getElementById(`cell-${targetPos}`);
    if (targetCell) {
      targetCell.classList.add('target-pulse');
      if (isTentative) {
        targetCell.classList.add('target-tentative');
      }
    }
  }
}

function syncTargetHighlightToConfirmedDices() {
  if (players.length === 0 || currentTurnDices.length === 0) {
    clearTargetHighlight();
    return;
  }
  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  if (sum >= 8) {
    clearTargetHighlight();
    return;
  }
  const steps = sum * currentTurnDices.length;
  const curLoc = findTurtleLocation(players[activePlayerIndex].id);
  highlightTargetCell((curLoc.pos + steps) % BOARD_SIZE, false);
}

function renderDiceSlots(options = {}) {
  const { rolling = false, tentativeRoll = null } = options;
  const confirmedCount = currentTurnDices.length;
  const confirmedSum = currentTurnDices.reduce((a, b) => a + b, 0);
  const confirmedSteps = confirmedSum * confirmedCount;
  const nextSlot = confirmedCount + 1;

  ['dice-', 'center-dice-'].forEach(prefix => {
    for (let i = 1; i <= 3; i++) {
      const d = document.getElementById(`${prefix}${i}`);
      if (!d) continue;
      d.classList.remove('burst-dice', 'tentative-dice', 'tentative-burst', 'rolling-slot');

      if (i <= confirmedCount) {
        d.innerText = currentTurnDices[i - 1];
        d.classList.remove('hidden');
        if (confirmedSum >= 8 && i === confirmedCount) {
          d.classList.add('burst-dice');
        }
      } else if (rolling && i === nextSlot) {
        d.innerText = '🎲';
        d.classList.remove('hidden');
        d.classList.add('rolling-slot');
      } else if (tentativeRoll !== null && i === nextSlot) {
        d.innerText = tentativeRoll;
        d.classList.remove('hidden');
        if (confirmedSum + tentativeRoll >= 8) {
          d.classList.add('tentative-burst');
        } else {
          d.classList.add('tentative-dice');
        }
      } else {
        d.innerText = '-';
        if (i > 1) {
          d.classList.add('hidden');
        } else {
          d.classList.remove('hidden');
        }
      }
    }
  });

  const visibleCount = (rolling || tentativeRoll !== null)
    ? Math.max(1, Math.min(3, confirmedCount + 1))
    : Math.max(1, Math.min(3, confirmedCount));
  const diceRow = document.getElementById('center-dice-row');
  if (diceRow) {
    diceRow.classList.toggle('has-2-dices', visibleCount === 2);
    diceRow.classList.toggle('has-3-dices', visibleCount >= 3);
  }

  const formulaTargets = [
    document.getElementById('dice-calc-formula'),
    document.getElementById('center-dice-calc')
  ];
  let htmlText = '';
  let isHtml = false;

  if (rolling) {
    if (confirmedCount > 0) {
      htmlText = `合計: ${confirmedSum} × ${confirmedCount}個 = ${confirmedSteps}マス（🎲 転がり中…）`;
    } else {
      htmlText = '🎲 サイコロを振っています…';
    }
  } else if (tentativeRoll !== null) {
    const tDices = [...currentTurnDices, tentativeRoll];
    const tSum = confirmedSum + tentativeRoll;
    const tCount = confirmedCount + 1;
    const tSteps = tSum * tCount;
    isHtml = true;
    if (tSum >= 8) {
      htmlText = `<span class="calc-tentative-burst">出目: [${tDices.join(' + ')}] = ${tSum}（💥 バースト・仮）</span>`;
    } else {
      const curPos = players[activePlayerIndex] ? findTurtleLocation(players[activePlayerIndex].id).pos : 0;
      const targetPos = (curPos + tSteps) % BOARD_SIZE;
      htmlText = `<span class="calc-tentative">合計: ${tSum} × ${tCount}個 = ${tSteps}マス → ${targetPos}番（仮）</span>`;
    }
  } else if (confirmedSum >= 8) {
    isHtml = true;
    htmlText = `<span style="color:#ef4444;">出目: [${currentTurnDices.join(' + ')}] = ${confirmedSum} (💥 バースト！)</span>`;
  } else if (confirmedCount > 0 && players[activePlayerIndex]) {
    const curPos = findTurtleLocation(players[activePlayerIndex].id).pos;
    const targetPos = (curPos + confirmedSteps) % BOARD_SIZE;
    htmlText = `合計: ${confirmedSum} × ${confirmedCount}個 = ${confirmedSteps}マス → ${targetPos}番`;
  } else {
    htmlText = '合計: 0 × 0個 = 0マス';
  }

  formulaTargets.forEach(el => {
    if (!el) return;
    if (isHtml) {
      el.innerHTML = htmlText;
    } else {
      el.innerText = htmlText;
    }
  });
}

function clearBoardStageTimer() {
  if (boardStageTimerId) {
    clearTimeout(boardStageTimerId);
    boardStageTimerId = null;
  }
}

function hideBoardMainStage() {
  clearBoardStageTimer();
  document.getElementById('board-main-stage')?.classList.add('hidden');
  document.getElementById('board-stage-choice')?.classList.add('hidden');
  document.getElementById('board-stage-dice')?.classList.add('hidden');
}

function showBoardStageChoice(selectedOption = null) {
  if (players.length === 0) return;
  clearBoardStageTimer();

  const stage = document.getElementById('board-main-stage');
  const choicePanel = document.getElementById('board-stage-choice');
  const dicePanel = document.getElementById('board-stage-dice');
  const headerEl = document.getElementById('board-stage-choice-header');
  const rollCard = document.getElementById('board-choice-card-roll');
  const moveCard = document.getElementById('board-choice-card-move');
  const rollSub = document.getElementById('board-choice-card-roll-sub');
  const moveTitle = document.getElementById('board-choice-card-move-title');
  const moveSub = document.getElementById('board-choice-card-move-sub');
  const footerEl = document.getElementById('board-stage-choice-footer');
  if (!stage || !choicePanel || !dicePanel) return;

  const activePlayer = players[activePlayerIndex];
  const decisionMaker = getDecisionMaker(activePlayer.id);
  const count = currentTurnDices.length;
  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  const steps = sum * count;
  const curLoc = findTurtleLocation(activePlayer.id);
  const projectedPos = (curLoc.pos + steps) % BOARD_SIZE;

  const dotHtml = `<span class="stage-role-dot" style="background:${decisionMaker.color};"></span>`;
  if (selectedOption === 'roll') {
    headerEl.innerHTML = `${dotHtml}🎲 「サイコロを振る」を選びました！`;
  } else if (selectedOption === 'move') {
    headerEl.innerHTML = `${dotHtml}🐢 「${steps}マス移動する」を選びました！`;
  } else {
    headerEl.innerHTML = `${dotHtml}🤔 指示役：${getFullDisplayName(decisionMaker)} が選択中…`;
  }

  rollSub.innerText = `${count + 1}個目`;
  if (count === 0) {
    moveTitle.innerText = '移動する';
    moveSub.innerText = '※1個目は振る';
  } else {
    moveTitle.innerText = `${steps}マス移動`;
    moveSub.innerText = `→ ${projectedPos}番マス`;
  }

  rollCard.classList.remove('is-selected', 'is-unselected', 'is-disabled');
  moveCard.classList.remove('is-selected', 'is-unselected', 'is-disabled');

  if (selectedOption === 'roll') {
    rollCard.classList.add('is-selected');
    moveCard.classList.add('is-unselected');
  } else if (selectedOption === 'move') {
    moveCard.classList.add('is-selected');
    rollCard.classList.add('is-unselected');
  } else if (count === 0) {
    moveCard.classList.add('is-disabled');
  }

  if (count > 0) {
    footerEl.innerText = `現在の出目: [ ${currentTurnDices.join(' + ')} ] ＝ 合計${sum} × ${count}個 → ${steps}マス`;
    footerEl.classList.remove('hidden');
  } else {
    footerEl.classList.add('hidden');
  }

  dicePanel.classList.add('hidden');
  choicePanel.classList.remove('hidden');
  stage.classList.remove('hidden');
}

function showBoardStageDice(headerHtml = null, rollable = false) {
  if (players.length === 0) return;
  const stage = document.getElementById('board-main-stage');
  const choicePanel = document.getElementById('board-stage-choice');
  const dicePanel = document.getElementById('board-stage-dice');
  const headerEl = document.getElementById('board-stage-dice-header');
  const hintEl = document.getElementById('center-dice-tap-hint');
  if (!stage || !choicePanel || !dicePanel) return;

  if (headerEl) {
    if (headerHtml !== null) {
      headerEl.innerHTML = headerHtml;
    } else {
      const activePlayer = players[activePlayerIndex];
      const dotHtml = `<span class="stage-role-dot" style="background:${activePlayer.color};"></span>`;
      const diceNum = Math.min(3, currentTurnDices.length + 1);
      headerEl.innerHTML = `${dotHtml}🎲 振る人：${getFullDisplayName(activePlayer)}（${diceNum}個目）`;
    }
  }

  const canTapRoll = Boolean(rollable && displayRole === 'normal' && !isMoving && !isDiceRolling && !isAwaitingPostRoll);
  dicePanel.classList.toggle('is-rollable', canTapRoll);
  if (hintEl) {
    hintEl.classList.toggle('hidden', !canTapRoll);
  }

  choicePanel.classList.add('hidden');
  dicePanel.classList.remove('hidden');
  stage.classList.remove('hidden');
  updateCenterStageLockTexts();
}

function updateCenterStageLockTexts() {
  const locked = isTouchLocked();
  const count = currentTurnDices.length;
  const rollSub = document.getElementById('board-choice-card-roll-sub');
  const moveSub = document.getElementById('board-choice-card-move-sub');
  const rollCard = document.getElementById('board-choice-card-roll');
  const moveCard = document.getElementById('board-choice-card-move');

  const isPickedState =
    rollCard?.classList.contains('is-selected') ||
    moveCard?.classList.contains('is-selected');

  if (rollSub && moveSub && !isPickedState && players.length > 0) {
    if (locked) {
      rollSub.innerText = '⏳ すこしまってね…';
      moveSub.innerText = count === 0 ? '※1個目は振る' : '⏳ すこしまってね…';
    } else {
      rollSub.innerText = `${count + 1}個目`;
      if (count === 0) {
        moveSub.innerText = '※1個目は振る';
      } else {
        const sum = currentTurnDices.reduce((a, b) => a + b, 0);
        const steps = sum * count;
        const curLoc = findTurtleLocation(players[activePlayerIndex].id);
        const projectedPos = (curLoc.pos + steps) % BOARD_SIZE;
        moveSub.innerText = `→ ${projectedPos}番マス`;
      }
    }
  }

  const hintEl = document.getElementById('center-dice-tap-hint');
  if (hintEl && !hintEl.classList.contains('hidden')) {
    hintEl.innerText = locked ? '⏳ 少し待ってからタッチしてね…' : '👆 タッチしてサイコロを振る！';
  }
}

function updateBoardThinkingInstruction(withCooldown = false) {
  if (players.length === 0) return;
  const activePlayer = players[activePlayerIndex];
  const decisionMaker = getDecisionMaker(activePlayer.id);
  const instructionEl = document.getElementById('turn-instruction');

  const count = currentTurnDices.length;
  if (instructionEl) {
    if (count === 0) {
      instructionEl.innerHTML =
        `🤔 指示役 <b>${getFullDisplayName(decisionMaker)}</b> が考え中…（1個目のサイコロ）`;
    } else {
      const sum = currentTurnDices.reduce((a, b) => a + b, 0);
      const steps = sum * count;
      const curLoc = findTurtleLocation(activePlayer.id);
      const projectedPos = (curLoc.pos + steps) % BOARD_SIZE;
      instructionEl.innerHTML =
        `🤔 指示役 <b>${getFullDisplayName(decisionMaker)}</b> が考え中…<br>（振る？ ${steps}マス進む → <b>${projectedPos}番</b>？）`;
    }
  }
  showBoardStageChoice(null);
  if (withCooldown && displayRole === 'normal') {
    startTouchCooldown(TOUCH_COOLDOWN_MS);
  } else {
    updateCenterStageLockTexts();
  }
}

function notifyBoardRollChosen() {
  if (players.length === 0) return;
  const activePlayer = players[activePlayerIndex];
  const diceNum = currentTurnDices.length + 1;
  const instructionEl = document.getElementById('turn-instruction');
  if (instructionEl) {
    instructionEl.innerHTML =
      `<span class="choice-status-roll">🎲 「サイコロを振る」を選びました！（${diceNum}個目）</span><br>振る人：<b>${getFullDisplayName(activePlayer)}</b>`;
  }
  soundChoicePick(false);

  // 中央の選択パネルで「サイコロを振る」を強調表示 → 1.1秒後に特大サイコロ待機画面へ
  showBoardStageChoice('roll');
  const mySession = actionSessionId;
  boardStageTimerId = setTimeout(() => {
    if (mySession !== actionSessionId || isMoving) return;
    if (logicalScreen === 'dice' && !isDiceRolling && !isAwaitingPostRoll) {
      renderDiceSlots();
      showBoardStageDice(null, true);
      if (displayRole === 'normal') {
        startTouchCooldown(TOUCH_COOLDOWN_MS);
      }
    }
  }, 1100);
}

/* =========================================================
 * 12. 左右分割：行動選択画面（同期 ＆ 表示役割対応）
 * ========================================================= */
function makeTurtleScreenBackground(hex) {
  const clean = (hex || '#0f172a').replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16) || 15;
  const g = parseInt(clean.substring(2, 4), 16) || 23;
  const b = parseInt(clean.substring(4, 6), 16) || 42;
  const dr = Math.round(r * 0.68);
  const dg = Math.round(g * 0.68);
  const db = Math.round(b * 0.68);
  return `linear-gradient(155deg, rgba(${r}, ${g}, ${b}, 0.90) 0%, rgba(${dr}, ${dg}, ${db}, 0.94) 100%)`;
}

function updateMiniBoardSummaries() {
  if (players.length === 0) return;
  const activePlayer = players[activePlayerIndex];
  const loc = findTurtleLocation(activePlayer.id);
  const stack = board[loc.pos];
  const topPlayer = players[stack[stack.length - 1]];

  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  const count = currentTurnDices.length;
  const steps = sum * count;
  const targetStr = steps > 0 ? ` → 行き先: ${(loc.pos + steps) % BOARD_SIZE}番` : '';

  const text = `現在: ${loc.pos}番マス${targetStr} ｜ トップ: ${topPlayer.name} (${topPlayer.score}点)`;
  const el1 = document.getElementById('choice-mini-board-info');
  const el2 = document.getElementById('dice-mini-board-info');
  if (el1) el1.innerText = text;
  if (el2) el2.innerText = text;
}

function openChoiceScreen() {
  if (players.length === 0 || isMoving || isDiceRolling || isAwaitingPostRoll) return;
  if (!document.getElementById('result-modal').classList.contains('hidden')) return;

  const snap = buildCurrentSnapshot('choice');
  dispatchGameEvent('OPEN_CHOICE', {}, snap);
}

function openChoiceScreenLocal(withCooldown = true) {
  if (players.length === 0 || displayRole !== 'control') return;
  setGazeInputActive(false);

  const activePlayer = players[activePlayerIndex];
  const decisionMaker = getDecisionMaker(activePlayer.id);
  const count = currentTurnDices.length;
  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  const steps = sum * count;

  const choiceScreenEl = document.getElementById('choice-screen');
  if (choiceScreenEl) {
    choiceScreenEl.style.background = makeTurtleScreenBackground(decisionMaker.color);
  }
  const roleBanner = document.getElementById('choice-role-banner');
  roleBanner.innerText = `指示役は${getFullDisplayName(decisionMaker)}です`;

  const statusInfo = document.getElementById('choice-status-info');
  const leftPane = document.getElementById('choice-left');
  const rightPane = document.getElementById('choice-right');
  const rollTitle = document.getElementById('choice-roll-title');
  const moveTitle = document.getElementById('choice-move-title');

  if (count === 0) {
    statusInfo.innerText = `移動するカメ: ${getFullDisplayName(activePlayer)} ｜ 1個目のサイコロを振ろう！`;
    leftPane.classList.remove('disabled');
    rollTitle.innerText = 'サイコロを振る';

    rightPane.classList.add('disabled');
    moveTitle.innerText = '移動する';
  } else {
    statusInfo.innerText = `現在: [${currentTurnDices.join(' + ')}] = 合計${sum} × ${count}個 → ${steps}マス進める！`;
    leftPane.classList.remove('disabled');
    rollTitle.innerText = 'サイコロを振る';

    rightPane.classList.remove('disabled');
    moveTitle.innerText = `${steps}マス移動する`;
  }

  updateMiniBoardSummaries();
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.remove('hidden');

  if (withCooldown) {
    startTouchCooldown(TOUCH_COOLDOWN_MS);
  } else {
    updateChoiceScreenSubtexts();
  }
}

function hideChoiceScreenTemporarily() {
  if (displayRole === 'control') return;
  const snap = buildCurrentSnapshot('board');
  dispatchGameEvent('HIDE_CHOICE', {}, snap);
}

function hideChoiceScreenTemporarilyLocal() {
  if (displayRole === 'control') return;
  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');
}

function selectChoiceRoll(fromGaze = false) {
  if (isMoving || isDiceRolling || currentTurnDices.length >= 3) return;
  openDiceScreen();
}

function selectChoiceMove(fromGaze = false) {
  if (isMoving || isDiceRolling || currentTurnDices.length === 0) return;
  handleStop();
}

/* =========================================================
 * 13. 全画面ダイスロール画面（手動「やり直し」「次へ」コントロール）
 * ========================================================= */
function openDiceScreen() {
  initAudio();
  if (isMoving || isDiceRolling || isAwaitingPostRoll || currentTurnDices.length >= 3) return;

  const snap = buildCurrentSnapshot('dice');
  dispatchGameEvent('OPEN_DICE', {}, snap);
}

function openDiceScreenLocal(withCooldown = true) {
  initAudio();
  if (displayRole !== 'control') return;

  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');

  const activePlayer = players[activePlayerIndex];
  const decisionMaker = getDecisionMaker(activePlayer.id);

  const screen = document.getElementById('dice-screen');
  const movingBadge = document.getElementById('dice-moving-badge');
  const rollerBanner = document.getElementById('dice-roller-banner');
  const res = document.getElementById('dice-screen-result');
  const bigDice = document.getElementById('big-dice');
  const redoArea = document.getElementById('dice-redo-area');

  if (movingBadge) {
    movingBadge.innerText = `指示役: ${getFullDisplayName(decisionMaker)}`;
  }
  if (screen) {
    screen.style.background = makeTurtleScreenBackground(activePlayer.color);
  }
  if (rollerBanner) {
    rollerBanner.innerText = `サイコロ振るのは${getFullDisplayName(activePlayer)}です`;
  }

  updateMiniBoardSummaries();
  res.classList.add('hidden');
  redoArea.classList.add('hidden');
  bigDice.innerText = '🎲';
  bigDice.classList.remove('rolling-anim');

  isDiceRolling = false;
  isAwaitingPostRoll = false;
  pendingRollData = null;

  screen.classList.remove('hidden');

  if (withCooldown) {
    startTouchCooldown(TOUCH_COOLDOWN_MS);
  } else {
    updateDiceScreenInstructionText();
  }
}

function triggerDiceRoll(fromGaze = false) {
  if (isDiceRolling || isAwaitingPostRoll) return;
  const rollVal = Math.floor(Math.random() * 6) + 1;
  dispatchGameEvent('ROLL_DICE', { rollVal });
}

function triggerDiceRollLocal(rollVal) {
  if (isDiceRolling || isAwaitingPostRoll) return;
  const mySession = actionSessionId;
  isDiceRolling = true;
  stopGazeTracking();
  updateGazeVisualState();
  clearBoardStageTimer();

  // 盤面固定端末以外では、万一閉じていたらダイス画面を開く
  if (displayRole === 'control' && document.getElementById('dice-screen').classList.contains('hidden')) {
    openDiceScreenLocal(false);
    isDiceRolling = true;
  }

  soundDiceRoll();

  const bigDice = document.getElementById('big-dice');
  const msg = document.getElementById('dice-screen-message');
  const res = document.getElementById('dice-screen-result');
  const redoArea = document.getElementById('dice-redo-area');

  msg.innerText = 'コロコロコロ…';
  res.classList.add('hidden');
  redoArea.classList.add('hidden');
  bigDice.classList.add('rolling-anim');

  // 盤面中央の特大ダイスに転がり中演出を表示
  const roller = players[activePlayerIndex];
  const rollerDot = roller ? `<span class="stage-role-dot" style="background:${roller.color};"></span>` : '';
  renderDiceSlots({ rolling: true });
  showBoardStageDice(`${rollerDot}🎲 コロコロコロ…`);
  if (displayRole === 'normal' && roller) {
    document.getElementById('turn-instruction').innerHTML =
      `🎲 <b>${getFullDisplayName(roller)}</b> がサイコロを振っています…`;
  }

  setTimeout(() => {
    if (mySession !== actionSessionId) return;

    bigDice.classList.remove('rolling-anim');
    bigDice.innerText = rollVal;

    const tentativeDices = [...currentTurnDices, rollVal];
    const sum = tentativeDices.reduce((a, b) => a + b, 0);
    const count = tentativeDices.length;
    const targetSteps = sum * count;

    pendingRollData = { rollVal, sum, count, targetSteps };

    // 盤面中央の特大ダイスに仮出目を即時反映し、行き先マスも先に仮点滅させる
    renderDiceSlots({ tentativeRoll: rollVal });
    if (sum >= 8) {
      clearTargetHighlight();
      showBoardStageDice(`${rollerDot}💥 バースト！（「次へ」待ち）`);
      res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} 💥 バースト！）`;
      res.style.color = '#ef4444';
    } else {
      const curLoc = findTurtleLocation(players[activePlayerIndex].id);
      const projectedPos = (curLoc.pos + targetSteps) % BOARD_SIZE;
      highlightTargetCell(projectedPos, true);
      showBoardStageDice(`${rollerDot}🎲 出目: ${rollVal}（「次へ」待ち）`);
      res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} → ${targetSteps}マス！）`;
      res.style.color = '#facc15';
    }
    res.classList.remove('hidden');
    msg.innerText = '「🔄 やり直し」または「▶ 次へ」を選んでください';

    if (displayRole === 'normal') {
      if (sum >= 8) {
        document.getElementById('turn-instruction').innerHTML =
          `🎲 出目: <b>${rollVal}</b>（合計 ${sum} 💥 バースト・仮）「やり直し」か「次へ」を押してください`;
      } else {
        const curLoc = findTurtleLocation(players[activePlayerIndex].id);
        const projectedPos = (curLoc.pos + targetSteps) % BOARD_SIZE;
        document.getElementById('turn-instruction').innerHTML =
          `🎲 出目: <b>${rollVal}</b>（合計 ${sum} → ${targetSteps}マス／<b>${projectedPos}番</b>・仮）「やり直し」か「次へ」を押してください`;
      }
    }

    isDiceRolling = false;
    isAwaitingPostRoll = true;
    // 誤連打防止のため出現直後は1.0秒間ロックしてから押せるようにする
    redoArea.classList.remove('hidden');
    setBoardPostControlsVisible(true);
    startPostRollCooldown(TOUCH_COOLDOWN_MS);
  }, 800);
}

function handleDiceRedo(event) {
  if (event) event.stopPropagation();
  if (!isAwaitingPostRoll || isPostRollLocked()) return;
  dispatchGameEvent('REDO_DICE', {});
}

function handleDiceRedoLocal() {
  if (!isAwaitingPostRoll) return;

  clearPostRollCooldown();
  isAwaitingPostRoll = false;
  pendingRollData = null;
  soundRedo();

  // 盤面中央の仮出目・計算式・行き先点滅を振る前の確定状態に戻す
  renderDiceSlots();
  syncTargetHighlightToConfirmedDices();
  if (players[activePlayerIndex]) {
    const p = players[activePlayerIndex];
    const dot = `<span class="stage-role-dot" style="background:${p.color};"></span>`;
    const diceNum = currentTurnDices.length + 1;
    setBoardPostControlsVisible(false);
    showBoardStageDice(`${dot}🔄 やり直し！もう一度振ります（${diceNum}個目）`, true);
    if (displayRole === 'normal') {
      document.getElementById('turn-instruction').innerHTML =
        `<span class="choice-status-roll">🔄 やり直し！</span> <b>${getFullDisplayName(p)}</b> が${diceNum}個目を振り直します…`;
    }
  }

  const res = document.getElementById('dice-screen-result');
  const redoArea = document.getElementById('dice-redo-area');
  const bigDice = document.getElementById('big-dice');

  redoArea.classList.add('hidden');
  res.classList.add('hidden');
  bigDice.innerText = '🎲';

  setGazeInputActive(false);
  startTouchCooldown(TOUCH_COOLDOWN_MS);
  document.getElementById('dice-screen-message').innerText =
    'やり直し！少し待ってからタッチ、または「視線入力にする」を押してください';
}

function handleDiceNext(event) {
  if (event) event.stopPropagation();
  if (!isAwaitingPostRoll || !pendingRollData || isPostRollLocked()) return;
  dispatchGameEvent('CONFIRM_ROLL', pendingRollData);
}

function confirmPendingRollLocal(rollPayload) {
  clearPostRollCooldown();
  isAwaitingPostRoll = false;
  setGazeInputActive(false);
  document.getElementById('dice-redo-area').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');
  setBoardPostControlsVisible(false);

  const dataToUse = rollPayload || pendingRollData;
  pendingRollData = null;
  if (!dataToUse) return;

  const { rollVal, sum, count, targetSteps } = dataToUse;
  currentTurnDices.push(rollVal);
  applyRollResultToBoard(rollVal, sum, count, targetSteps);
}

function applyRollResultToBoard(lastRoll, sum, count, targetSteps) {
  // 仮表示クラスを外して確定出目として描画
  renderDiceSlots();

  if (sum >= 8) {
    clearTargetHighlight();
    logicalScreen = 'board';
    if (displayRole === 'control') {
      // バースト時は盤面を見せてスタートに戻る様子を表示
      document.getElementById('choice-screen').classList.add('hidden');
      document.getElementById('dice-screen').classList.add('hidden');
    }
    handleBurst(lastRoll, sum);
  } else {
    const curLoc = findTurtleLocation(players[activePlayerIndex].id);
    const projectedPos = (curLoc.pos + targetSteps) % BOARD_SIZE;
    highlightTargetCell(projectedPos, false);

    if (currentTurnDices.length < 3) {
      logicalScreen = 'board';
      if (displayRole === 'control') {
        openChoiceScreenLocal(true);
      } else {
        updateBoardThinkingInstruction(true);
      }

      saveSnapshotIfSynced('board');
    } else {
      // 3個目を振り終えた場合は自動的に移動開始
      const mySession = actionSessionId;
      setTimeout(() => {
        if (mySession === actionSessionId && currentTurnDices.length === 3 && !isMoving) {
          executeStepMovementLocal(activePlayerIndex, targetSteps, false);
        }
      }, 350);
    }
  }
}

function saveSnapshotIfSynced(screenName) {
  if (!syncEnabled || !currentRoomCode || !fbDb || !fbFns) return;
  const snap = buildCurrentSnapshot(screenName);
  fbFns.set(fbFns.ref(fbDb, `rooms/${currentRoomCode}/snapshot`), snap).catch(() => {});
}

/* =========================================================
 * 14. ゲームロジック
 * ========================================================= */
function findTurtleLocation(playerId) {
  for (let pos = 0; pos < BOARD_SIZE; pos++) {
    const idx = board[pos].indexOf(playerId);
    if (idx !== -1) {
      return { pos, indexInStack: idx };
    }
  }
  return { pos: 0, indexInStack: 0 };
}

function getDecisionMaker(playerId) {
  const loc = findTurtleLocation(playerId);
  const stack = board[loc.pos];
  const topPlayerId = stack[stack.length - 1];
  return players[topPlayerId];
}

function getFullDisplayName(p) {
  return `${p.colorLabel}（${p.name}）`;
}

function handleBurst(lastRoll, totalSum) {
  soundBurst();
  const bp = players[activePlayerIndex];
  const bDot = bp ? `<span class="stage-role-dot" style="background:${bp.color};"></span>` : '';
  renderDiceSlots();
  showBoardStageDice(`${bDot}💥 残念！スタートに戻ります！`);
  const activePlayer = players[activePlayerIndex];

  const instructionEl = document.getElementById('turn-instruction');
  instructionEl.innerHTML = `<span class="burst-alert">💥 残念！！ 出目「${lastRoll}」が出て合計 ${totalSum}（8以上）になったのでスタートに戻る！</span>`;

  const formulaEl = document.getElementById('dice-calc-formula');
  formulaEl.innerHTML = `<span style="color:#ef4444;">出目: [${currentTurnDices.join(' + ')}] = ${totalSum} (バースト！)</span>`;

  addLog(`💥 残念！！ 出目「${lastRoll}」（合計 ${totalSum}）でバースト！ ${getFullDisplayName(activePlayer)} たちはスタート（0番マス）に戻ります。`);

  const mySession = actionSessionId;
  setTimeout(() => {
    if (mySession !== actionSessionId) return;
    const loc = findTurtleLocation(activePlayer.id);
    const movingGroup = board[loc.pos].splice(loc.indexInStack);
    board[0].push(...movingGroup);

    renderBoard();
    endTurn();
  }, 2200);
}

function handleStop() {
  if (isMoving) return;
  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  const count = currentTurnDices.length;
  const steps = sum * count;

  if (steps > 0) {
    dispatchGameEvent('MOVE_STEPS', {
      movingPlayerId: activePlayerIndex,
      steps: steps
    });
  } else {
    endTurn();
  }
}

async function executeStepMovementLocal(movingPlayerId, totalSteps, fromChoice = true) {
  if (isMoving) return;
  const mySession = actionSessionId;
  isMoving = true;
  logicalScreen = 'board';
  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');

  const movingPlayer = players[movingPlayerId];
  const instructionEl = document.getElementById('turn-instruction');
  if (instructionEl && movingPlayer) {
    instructionEl.innerHTML = fromChoice
      ? `<span class="choice-status-move">🐢 「${totalSteps}マス移動する」を選びました！</span><br>移動するカメ：<b>${getFullDisplayName(movingPlayer)}</b>`
      : `<span class="choice-status-move">🐢 3個目確定！${totalSteps}マス移動します！</span><br>移動するカメ：<b>${getFullDisplayName(movingPlayer)}</b>`;
  }

  // 盤面中央の選択パネルで「移動する」を強調表示し、約0.8秒タメてからコマを動かす
  soundChoicePick(true);
  const mDot = movingPlayer ? `<span class="stage-role-dot" style="background:${movingPlayer.color};"></span>` : '';
  if (fromChoice) {
    showBoardStageChoice('move');
    await new Promise(resolve => setTimeout(resolve, MOVE_TELOP_DELAY_MS));
    if (mySession !== actionSessionId) return;
  }
  renderDiceSlots();
  showBoardStageDice(`${mDot}🐢 ${totalSteps}マス移動中…`);

  try {
    const loc = findTurtleLocation(movingPlayerId);
    let curPos = loc.pos;
    const movingGroup = board[loc.pos].splice(loc.indexInStack);

    for (let step = 1; step <= totalSteps; step++) {
      if (mySession !== actionSessionId) return;
      const nextPos = (curPos + 1) % BOARD_SIZE;
      board[nextPos].push(...movingGroup);
      renderBoard();
      soundMoveStep();

      if (nextPos === 0) {
        awardLapBonus(movingGroup);
      }

      curPos = nextPos;
      await new Promise(resolve => setTimeout(resolve, 220));
      if (mySession !== actionSessionId) return;

      if (step < totalSteps) {
        const stackLen = board[curPos].length;
        board[curPos].splice(stackLen - movingGroup.length, movingGroup.length);
      }
    }

    const names = movingGroup.map(id => getFullDisplayName(players[id])).join(' と ');
    addLog(`🐢 ${names} が ${totalSteps} マス進み [${curPos}番マス] に到着しました。`);

    clearTargetHighlight();
    isMoving = false;
    endTurn();
  } catch (err) {
    console.error('Movement error:', err);
    isMoving = false;
    renderBoard();
    updateUI();
  }
}

function awardLapBonus(movingGroup) {
  if (currentEggCard === null || !Array.isArray(movingGroup) || movingGroup.length === 0) return;

  const topPlayerId = movingGroup[movingGroup.length - 1];
  const winner = players[topPlayerId];
  if (!winner) return;

  if (!Array.isArray(winner.eggs)) {
    winner.eggs = [];
  }
  winner.eggs.push(currentEggCard);
  winner.score = (typeof winner.score === 'number' ? winner.score : 0) + currentEggCard;
  soundEggGet();

  addLog(`🥚 産卵場を通過！ 一番上にいた【${getFullDisplayName(winner)}】が卵カード (${currentEggCard}点) を獲得！`);

  if (eggDeck.length > 0) {
    drawNextEggCard();
  } else {
    const mySession = actionSessionId;
    setTimeout(() => {
      if (mySession === actionSessionId) {
        finishGameLocal();
      }
    }, 1000);
  }
}

function endTurn() {
  clearTargetHighlight();
  currentTurnDices = [];

  clearBoardStageTimer();
  renderDiceSlots();

  activePlayerIndex = (activePlayerIndex + 1) % players.length;
  renderBoard();
  updateUI();

  const isFinished = !document.getElementById('result-modal').classList.contains('hidden');
  logicalScreen = isFinished ? 'result' : 'board';

  if (!isFinished) {
    if (displayRole === 'control') {
      openChoiceScreenLocal(true);
    } else {
      startTouchCooldown(TOUCH_COOLDOWN_MS);
    }
  }

  saveSnapshotIfSynced(logicalScreen);
}

function finishGameLocal() {
  logicalScreen = 'result';
  clearPostRollCooldown();
  hideBoardMainStage();
  setBoardPostControlsVisible(false);
  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');

  soundVictory();
  const sorted = [...players].sort((a, b) => b.score - a.score);
  const rankingEl = document.getElementById('ranking-list');
  rankingEl.innerHTML = '';

  sorted.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = `rank-row ${idx === 0 ? 'rank-1' : ''}`;
    row.innerHTML = `
      <div style="display:flex; align-items:center; gap:10px;">
        <strong>${idx + 1}位</strong>
        <span class="color-dot" style="background:${p.color};"></span>
        <span>${getFullDisplayName(p)}</span>
      </div>
      <div>
        <strong style="color:var(--accent-gold); font-size:1.1rem;">${p.score}点</strong>
        <span style="font-size:0.75rem; color:var(--text-sub);">(${Array.isArray(p.eggs) ? p.eggs.length : 0}枚)</span>
      </div>
    `;
    rankingEl.appendChild(row);
  });

  document.getElementById('result-modal').classList.remove('hidden');
  saveSnapshotIfSynced('result');
}

/* =========================================================
 * 15. 描画・UI更新
 * ========================================================= */
function getContrastTextColor(hex) {
  const clean = (hex || '#334155').replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16) || 0;
  const g = parseInt(clean.substring(2, 4), 16) || 0;
  const b = parseInt(clean.substring(4, 6), 16) || 0;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0f172a' : '#ffffff';
}

function createTurtleSvgHtml(hex) {
  return `
    <svg class="turtle-svg" viewBox="0 0 64 64" aria-hidden="true">
      <!-- しっぽ -->
      <polygon points="32,61 28,51 36,51" fill="${hex}" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round"/>
      <!-- 後ろひれ -->
      <ellipse cx="19" cy="48" rx="6.5" ry="4.2" transform="rotate(-38 19 48)" fill="${hex}" stroke="#ffffff" stroke-width="2.6"/>
      <ellipse cx="45" cy="48" rx="6.5" ry="4.2" transform="rotate(38 45 48)" fill="${hex}" stroke="#ffffff" stroke-width="2.6"/>
      <!-- 前ひれ（ウミガメの大きなフリッパー） -->
      <ellipse cx="12" cy="28" rx="9.5" ry="5" transform="rotate(-24 12 28)" fill="${hex}" stroke="#ffffff" stroke-width="2.6"/>
      <ellipse cx="52" cy="28" rx="9.5" ry="5" transform="rotate(24 52 28)" fill="${hex}" stroke="#ffffff" stroke-width="2.6"/>
      <!-- 頭 -->
      <circle cx="32" cy="11.5" r="7.2" fill="${hex}" stroke="#ffffff" stroke-width="2.6"/>
      <circle cx="29.4" cy="9.6" r="1.4" fill="#0f172a"/>
      <circle cx="34.6" cy="9.6" r="1.4" fill="#0f172a"/>
      <!-- 甲羅 -->
      <ellipse cx="32" cy="34.5" rx="16.5" ry="18.5" fill="${hex}" stroke="#ffffff" stroke-width="3"/>
      <!-- 甲羅のさりげない模様 -->
      <ellipse cx="32" cy="34.5" rx="11.5" ry="13" fill="none" stroke="rgba(255,255,255,0.38)" stroke-width="1.6"/>
    </svg>
  `;
}

function renderBoard() {
  const activeMovingPlayer = players[activePlayerIndex];
  let activeMovingId = null;
  let decisionMakerId = null;

  if (activeMovingPlayer) {
    activeMovingId = activeMovingPlayer.id;
    const decMaker = getDecisionMaker(activeMovingId);
    if (decMaker) {
      decisionMakerId = decMaker.id;
    }
  }

  for (let pos = 0; pos < BOARD_SIZE; pos++) {
    const stackContainer = document.getElementById(`stack-${pos}`);
    stackContainer.innerHTML = '';

    const stack = board[pos];
    const count = stack.length;

    const stepY = count > 1 ? Math.min(16, Math.floor(96 / (count - 1))) : 0; 
    const startOffsetY = count > 1 ? ((count - 1) * stepY) / 2 : 0;

    stack.forEach((playerId, indexInStack) => {
      const p = players[playerId];
      const piece = document.createElement('div');
      piece.className = 'turtle-piece';

      const isBottom = (indexInStack === 0);
      const isTop = (indexInStack === count - 1);

      if (isTop && count > 1) {
        piece.classList.add('top-turtle');
      }

      piece.style.zIndex = indexInStack + 1;

      const offsetY = startOffsetY - (indexInStack * stepY);
      piece.style.transform = `translateY(${offsetY}px)${isTop && count > 1 ? ' scale(1.12)' : ''}`;

      const numText = (isBottom || isTop || count <= 2) ? String(p.id + 1) : '';
      piece.innerHTML = createTurtleSvgHtml(p.color) + (numText ? `<span class="turtle-num">${numText}</span>` : '');

      piece.title = `${getFullDisplayName(p)} (${indexInStack + 1}段目)`;

      const isMovingTurtle = (p.id === activeMovingId);
      const isDecisionTurtle = (p.id === decisionMakerId);

      if (isMovingTurtle || isDecisionTurtle) {
        const labelBox = document.createElement('div');
        labelBox.className = 'turtle-role-labels';
        const tagTextColor = getContrastTextColor(p.color);

        if (isDecisionTurtle) {
          const decBadge = document.createElement('span');
          decBadge.className = 'role-badge badge-decision';
          decBadge.style.backgroundColor = p.color;
          decBadge.style.color = tagTextColor;
          decBadge.innerText = '指示→';
          labelBox.appendChild(decBadge);
        }

        if (isMovingTurtle) {
          const movBadge = document.createElement('span');
          movBadge.className = 'role-badge badge-moving';
          movBadge.style.backgroundColor = p.color;
          movBadge.style.color = tagTextColor;
          movBadge.innerText = '移動→';
          labelBox.appendChild(movBadge);
        }

        piece.appendChild(labelBox);
      }

      stackContainer.appendChild(piece);
    });
  }
}

function updateUI() {
  if (players.length === 0) return;

  const activePlayer = players[activePlayerIndex];
  const decisionMaker = getDecisionMaker(activePlayer.id);

  const badge = document.getElementById('active-player-badge');
  badge.innerText = `${activePlayer.id + 1}. ${activePlayer.name}`;
  badge.title = getFullDisplayName(activePlayer);
  badge.style.backgroundColor = activePlayer.color;
  badge.style.color = getContrastTextColor(activePlayer.color);

  if (displayRole === 'normal') {
    updateBoardThinkingInstruction(false);
  } else {
    const instructionEl = document.getElementById('turn-instruction');
    if (instructionEl) {
      if (activePlayer.id === decisionMaker.id) {
        instructionEl.innerText = `${getFullDisplayName(activePlayer)} の手番です。`;
      } else {
        instructionEl.innerHTML = `
          移動・サイコロは <b>${getFullDisplayName(activePlayer)}</b> ですが、<br>
          背中に乗っている <b>${getFullDisplayName(decisionMaker)}</b> が指示役です！
        `;
      }
    }
  }

  const loc = findTurtleLocation(activePlayer.id);
  const movingStack = board[loc.pos].slice(loc.indexInStack);

  const statusContainer = document.getElementById('player-status-list');
  statusContainer.innerHTML = '';
  statusContainer.classList.remove('count-few', 'count-mid', 'count-many', 'count-max');
  if (players.length <= 4) {
    statusContainer.classList.add('count-few');
  } else if (players.length <= 6) {
    statusContainer.classList.add('count-mid');
  } else if (players.length <= 8) {
    statusContainer.classList.add('count-many');
  } else {
    statusContainer.classList.add('count-max');
  }

  players.forEach((p, idx) => {
    const pLoc = findTurtleLocation(p.id);
    const isTurn = (idx === activePlayerIndex);

    const isDecision = (p.id === decisionMaker.id);
    const isMovingTurtle = (p.id === activePlayer.id);
    const isCoMoving = movingStack.includes(p.id) && !isMovingTurtle && !isDecision;
    const tagTextColor = getContrastTextColor(p.color);

    let tagsHtml = '';
    if (isDecision) {
      tagsHtml += `<span class="status-tag tag-decision" style="background:${p.color}; color:${tagTextColor};">指示</span>`;
    }
    if (isMovingTurtle) {
      tagsHtml += `<span class="status-tag tag-moving" style="background:${p.color}; color:${tagTextColor};">移動</span>`;
    }
    if (isCoMoving) {
      tagsHtml += `<span class="status-tag tag-co-moving">同乗</span>`;
    }

    const row = document.createElement('div');
    row.className = `player-status-row ${isTurn ? 'active' : ''}`;
    row.title = `${getFullDisplayName(p)} [${pLoc.pos}番マス] ${p.score}点`;
    row.innerHTML = `
      <div class="player-row-top">
        <span class="player-num-dot" style="background:${p.color}; color:${tagTextColor};">${p.id + 1}</span>
        <span class="player-name-text">${p.name}</span>
      </div>
      <div class="player-row-bottom">
        <div class="player-meta-left">
          <span class="pos-pill">${pLoc.pos}番</span>
          ${tagsHtml}
        </div>
        <div class="player-status-info">${p.score} 点</div>
      </div>
    `;
    statusContainer.appendChild(row);
  });

  updateMiniBoardSummaries();
}

function addLog(text) {
  logHistory.unshift(text);
  if (logHistory.length > 30) logHistory.length = 30;
  renderLogsFromHistory();
}

function renderLogsFromHistory() {
  const logEl = document.getElementById('game-log');
  if (!logEl) return;
  logEl.innerHTML = '';
  logHistory.forEach(text => {
    const p = document.createElement('p');
    p.innerHTML = text;
    logEl.appendChild(p);
  });
}

/* =========================================================
 * 16. リセット処理
 * ========================================================= */
function confirmReset() {
  if (confirm('ゲームを初期状態に戻しますか？')) {
    resetGame();
  }
}

function resetGame() {
  dispatchGameEvent('RESET_GAME', {});
}

function resetGameLocal() {
  actionSessionId++;
  clearPostRollCooldown();
  clearBoardStageTimer();
  setBoardPostControlsVisible(false);
  setGazeInputActive(false);
  detachRoomListener();

  closeSyncModal();
  syncEnabled = false;
  currentRoomCode = '';
  updateSyncStatusBadge();
  try {
    if (window.location.search && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  } catch (e) {}

  isMoving = false;
  isDiceRolling = false;
  isAwaitingPostRoll = false;
  pendingRollData = null;
  players = [];
  board = Array.from({ length: BOARD_SIZE }, () => []);
  eggDeck = [];
  currentEggCard = null;
  activePlayerIndex = 0;
  currentTurnDices = [];
  logHistory = [];
  logicalScreen = 'board';

  clearTargetHighlight();

  document.getElementById('current-egg-card').innerText = '?';
  document.getElementById('deck-count-badge').innerText = '残り卵カード: 18枚';
  hideBoardMainStage();
  const bm = document.getElementById('board-message');
  if (bm) {
    bm.innerText = 'ゲーム準備中';
    bm.classList.remove('hidden');
  }

  const badge = document.getElementById('active-player-badge');
  badge.innerText = '-';
  badge.style.backgroundColor = '#334155';

  document.getElementById('turn-instruction').innerText = 'ゲーム準備中';
  document.getElementById('player-status-list').innerHTML = '';
  const gameLogEl = document.getElementById('game-log');
  if (gameLogEl) gameLogEl.innerHTML = '';

  renderDiceSlots();

  renderBoard();

  document.getElementById('result-modal').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.add('hidden');
  document.getElementById('setup-modal').classList.remove('hidden');
  autoFitZoom();
}
