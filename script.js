/* =========================================================
 * 1. 定数・初期設定 ＆ Firebase設定
 * ========================================================= */
const BOARD_SIZE = 21; // 0番: 産卵場、1〜20番: 島周回マス
const GAZE_DURATION_MS = 2000; // 視線決定時間（2秒）
const REDO_DURATION_MS = 2000; // 振り直し猶予時間（2秒）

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
let isAwaitingRedo = false; // 2秒間のやり直し待機中フラグ
let pendingRollData = null; // 確定前のダイス結果
let redoIntervalId = null;
let redoTimeoutId = null;

// Firebase 2台同期状態
const MY_CLIENT_ID = 'client_' + Math.random().toString(36).substring(2, 10);
let setupSyncMode = 'solo'; // 'solo' | 'host' | 'join'
let syncEnabled = false;
let currentRoomCode = '';
let fbDb = null;
let fbFns = null;
let roomUnsubscribe = null;
let processedEventIds = new Set();

// 内蔵カメラ待機 ＆ 視線判定ON/OFF状態（各端末ローカル）
let showGazeGauge = true;
let cameraStandby = false;
let cameraLoading = false;
let gazeInputActive = false;
let faceLandmarker = null;
let videoStream = null;
let cameraLoopRafId = null;
let lastVideoTime = -1;
let smoothedGazeScore = 0;

// 2秒注視カウント管理
let activeGazeTarget = null; // 'choice-left' | 'choice-right' | 'dice-screen' | null
let gazeStartTime = 0;
let gazeRafId = null;
let gazeCooldownUntil = 0;

/* =========================================================
 * 3. Firebase Realtime Database 初期化 ＆ 同期制御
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

function updateSyncStatusBadge() {
  const badge = document.getElementById('sync-status-badge');
  if (!badge) return;
  if (syncEnabled && currentRoomCode) {
    badge.innerText = `🟢 同期中: ${currentRoomCode}`;
    badge.classList.add('is-online');
  } else {
    badge.innerText = '📱 1台モード';
    badge.classList.remove('is-online');
  }
}

function showSyncInfoAlert() {
  if (syncEnabled && currentRoomCode) {
    alert(`【2台リアルタイム同期中】\nルーム番号: ${currentRoomCode}\n\nもう1台の端末で「ルーム参加」を選び、番号「${currentRoomCode}」を入力すると同じ画面が連動します。`);
  } else {
    alert('現在は「1台モード（オフライン）」で動作中です。\n2台で同期したい場合は「リセット」から「ルーム作成」または「ルーム参加」を選んでください。');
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

    // メモリ肥大化防止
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
    screen: screenName || 'board',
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

    // 現在のスナップショットから画面・盤面を完全復元
    restoreFromSnapshot(roomData.snapshot);

    const wantStandby = document.getElementById('chk-camera-standby')?.checked;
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
  clearRedoTimers();
  setGazeInputActive(false);

  players = snap.players || [];
  // Firebaseは空配列を保存しないため、21マス分の配列を確実に再構築する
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

  isMoving = false;
  isDiceRolling = false;
  isAwaitingRedo = false;
  pendingRollData = null;

  // ヘッダー・カード表示更新
  if (currentEggCard !== null) {
    document.getElementById('current-egg-card').innerText = currentEggCard;
    document.getElementById('deck-count-badge').innerText = `残り卵カード: ${eggDeck.length}枚`;
  } else {
    document.getElementById('current-egg-card').innerText = '-';
    document.getElementById('deck-count-badge').innerText = '残り卵カード: なし';
  }

  // ダイス表示復元
  for (let i = 1; i <= 3; i++) {
    const d = document.getElementById(`dice-${i}`);
    d.classList.remove('burst-dice');
    if (i <= currentTurnDices.length) {
      d.innerText = currentTurnDices[i - 1];
      d.classList.remove('hidden');
    } else {
      d.innerText = '-';
      if (i > 1) d.classList.add('hidden');
    }
  }
  const sum = currentTurnDices.reduce((a, b) => a + b, 0);
  const count = currentTurnDices.length;
  document.getElementById('dice-calc-formula').innerText = `合計: ${sum} × ${count}個 = ${sum * count}マス`;

  // ログ復元
  renderLogsFromHistory();

  // モーダル切り替え
  document.getElementById('setup-modal').classList.add('hidden');
  document.getElementById('result-modal').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.add('hidden');

  renderBoard();
  updateUI();
  highlightTargetCell(projectedTargetPos);
  autoFitZoom();

  if (snap.screen === 'choice') {
    openChoiceScreenLocal();
  } else if (snap.screen === 'dice') {
    openDiceScreenLocal();
  } else if (snap.screen === 'result') {
    finishGameLocal();
  }
}

function processGameEvent(ev, snapshot) {
  const { type, payload, senderId } = ev;

  switch (type) {
    case 'START_GAME':
      if (snapshot) {
        restoreFromSnapshot(snapshot);
      }
      break;

    case 'OPEN_CHOICE':
      openChoiceScreenLocal();
      break;

    case 'HIDE_CHOICE':
      hideChoiceScreenTemporarilyLocal();
      break;

    case 'OPEN_DICE':
      openDiceScreenLocal();
      break;

    case 'ROLL_DICE':
      triggerDiceRollLocal(payload.rollVal, senderId === MY_CLIENT_ID);
      break;

    case 'REDO_DICE':
      handleDiceRedoLocal();
      break;

    case 'CONFIRM_ROLL':
      confirmPendingRollLocal(payload);
      break;

    case 'MOVE_STEPS':
      executeStepMovementLocal(payload.movingPlayerId, payload.steps);
      break;

    case 'RESET_GAME':
      resetGameLocal();
      break;
  }
}

/* =========================================================
 * 4. 画面自動フィット（iPad横向き・PCレスポンシブ）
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
window.addEventListener('orientationchange', () => setTimeout(autoFitZoom, 150));
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', autoFitZoom);
}

/* =========================================================
 * 5. Web Audio API (効果音の合成)
 * ========================================================= */
function initAudio() {
  if (!audioCtx) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContext();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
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
 * 6. 内蔵カメラ待機（ラグなし） ＆ 視線判定ON/OFF切替
 * ========================================================= */
async function toggleCameraStandby() {
  if (cameraLoading) return;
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
        numFaces: 1
      });
    }

    cameraStandby = true;
    cameraLoading = false;
    smoothedGazeScore = 0;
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

async function toggleGazeInputMode(event) {
  if (event) event.stopPropagation();

  if (gazeInputActive) {
    setGazeInputActive(false);
    soundModeSwitch(false);
  } else {
    if (!cameraStandby) {
      const ok = await startCameraStandby();
      if (!ok) return;
    }
    smoothedGazeScore = 0;
    setGazeInputActive(true);
    soundModeSwitch(true);
  }
}

function setGazeInputActive(active) {
  gazeInputActive = Boolean(active);
  stopGazeTracking();

  const choiceScreen = document.getElementById('choice-screen');
  const diceScreen = document.getElementById('dice-screen');
  const monitor = document.getElementById('camera-monitor');
  const camStatus = document.getElementById('camera-status-text');
  const camDot = document.getElementById('camera-gaze-dot');

  choiceScreen?.classList.toggle('gaze-active', gazeInputActive);
  diceScreen?.classList.toggle('gaze-active', gazeInputActive);

  if (monitor) {
    monitor.classList.toggle('is-active', gazeInputActive);
  }
  if (camStatus && cameraStandby) {
    camStatus.innerText = gazeInputActive ? '視線入力ON' : '待機中（タッチ操作）';
  }
  if (!gazeInputActive && camDot) {
    camDot.style.left = '50%';
  }

  const badges = [
    document.getElementById('choice-mode-badge'),
    document.getElementById('dice-mode-badge')
  ];
  badges.forEach(b => {
    if (!b) return;
    if (gazeInputActive) {
      b.innerText = '👁️ 視線入力ON（2秒注視）';
      b.className = 'mode-badge mode-badge-gaze';
    } else {
      b.innerText = '👆 タッチ操作';
      b.className = 'mode-badge mode-badge-touch';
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

  updateChoiceScreenSubtexts();
  updateDiceScreenInstructionText();
}

function updateChoiceScreenSubtexts() {
  const count = currentTurnDices.length;
  const rollSub = document.getElementById('choice-roll-sub');
  const moveSub = document.getElementById('choice-move-sub');
  if (!rollSub || !moveSub) return;

  if (count === 0) {
    rollSub.innerText = gazeInputActive ? '左を2秒見続ける（またはタッチ）' : '画面をタッチして振る';
    moveSub.innerText = '※1個目はサイコロを振ります';
  } else {
    rollSub.innerText = gazeInputActive
      ? `${count + 1}個目：左を2秒見る（合計8以上でバースト）`
      : `${count + 1}個目：タッチして振る（合計8以上でバースト）`;
    moveSub.innerText = gazeInputActive
      ? '右を2秒見続ける（またはタッチ）'
      : 'タッチしてここで進む';
  }
}

function updateDiceScreenInstructionText() {
  if (isDiceRolling || isAwaitingRedo) return;
  const title = document.getElementById('dice-screen-title');
  const msg = document.getElementById('dice-screen-message');
  if (!title || !msg) return;

  const diceNum = currentTurnDices.length + 1;
  if (gazeInputActive) {
    title.innerText = `${diceNum}個目：画面を2秒見続けて振ろう！`;
    msg.innerText = '👁️ 視線入力ON：画面を2秒間見続ける（またはタッチ）と振れます';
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

        const leftCheekX = lm[234].x;
        const rightCheekX = lm[454].x;
        const faceWidth = Math.max(0.05, Math.abs(rightCheekX - leftCheekX));
        const faceCenterX = (leftCheekX + rightCheekX) / 2;
        const noseOffset = (lm[1].x - faceCenterX) / faceWidth;
        const headScore = -noseOffset * 2.2;

        let eyeScore = 0;
        let eyesClosed = false;
        if (result.faceBlendshapes && result.faceBlendshapes.length > 0) {
          const cats = result.faceBlendshapes[0].categories;
          const map = {};
          for (let i = 0; i < cats.length; i++) {
            map[cats[i].categoryName] = cats[i].score;
          }
          const lookLeft = ((map.eyeLookOutLeft || 0) + (map.eyeLookInRight || 0)) / 2;
          const lookRight = ((map.eyeLookOutRight || 0) + (map.eyeLookInLeft || 0)) / 2;
          eyeScore = (lookRight - lookLeft) * 1.8;

          const blinkAvg = ((map.eyeBlinkLeft || 0) + (map.eyeBlinkRight || 0)) / 2;
          eyesClosed = blinkAvg > 0.72;
        }

        const rawScore = Math.max(-1, Math.min(1, eyeScore * 0.65 + headScore * 0.55));
        smoothedGazeScore = smoothedGazeScore * 0.68 + rawScore * 0.32;

        const dotPct = Math.max(6, Math.min(94, 50 + smoothedGazeScore * 44));
        if (dotEl) dotEl.style.left = `${dotPct}%`;

        let direction = 'center';
        if (smoothedGazeScore < -0.16) {
          direction = 'left';
          if (statusEl) statusEl.innerText = '◀ 左を見ています';
        } else if (smoothedGazeScore > 0.16) {
          direction = 'right';
          if (statusEl) statusEl.innerText = '右を見ています ▶';
        } else {
          if (statusEl) statusEl.innerText = '● 画面を見ています';
        }

        handleCameraGazeState(true, direction, eyesClosed);
      } else {
        if (statusEl) statusEl.innerText = '顔が見つかりません';
        if (dotEl) dotEl.style.left = '50%';
        handleCameraGazeState(false, 'none', true);
      }
    }
  }

  cameraLoopRafId = requestAnimationFrame(cameraDetectionLoop);
}

function handleCameraGazeState(faceDetected, direction, eyesClosed) {
  if (!gazeInputActive) return;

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
  } else if (diceVisible && !isDiceRolling && !isAwaitingRedo) {
    if (faceDetected && !eyesClosed) {
      if (activeGazeTarget !== 'dice-screen') {
        startGazeTracking('dice-screen', 250);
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
 * 7. 視線2秒注視ゲージ＆表示切替
 * ========================================================= */
function initGazeSettings() {
  try {
    const saved = localStorage.getItem('umigame_show_gaze_gauge');
    if (saved !== null) {
      showGazeGauge = saved === 'true';
    }
  } catch (e) {}
  applyGazeGaugeVisibility();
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
    selectChoiceRoll();
  } else if (targetKey === 'choice-right') {
    selectChoiceMove();
  } else if (targetKey === 'dice-screen') {
    triggerDiceRoll();
  }
}

function setupTouchListeners() {
  const choiceLeft = document.getElementById('choice-left');
  const choiceRight = document.getElementById('choice-right');
  const diceGazeZone = document.getElementById('dice-gaze-zone');

  choiceLeft.addEventListener('click', () => {
    if (!choiceLeft.classList.contains('disabled')) {
      stopGazeTracking();
      selectChoiceRoll();
    }
  });

  choiceRight.addEventListener('click', () => {
    if (!choiceRight.classList.contains('disabled')) {
      stopGazeTracking();
      selectChoiceMove();
    }
  });

  diceGazeZone.addEventListener('click', () => {
    if (!isDiceRolling && !isAwaitingRedo) {
      stopGazeTracking();
      triggerDiceRoll();
    }
  });
}

/* =========================================================
 * 8. 初期化・設定フロー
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

async function startGame() {
  initAudio();
  clearRedoTimers();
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
  players = [];
  board = Array.from({ length: BOARD_SIZE }, () => []);

  for (let i = 0; i < count; i++) {
    const inputVal = document.getElementById(`p-name-${i}`).value.trim();
    const playerName = inputVal || `プレイヤー${i + 1}`;
    players.push({
      id: i,
      colorLabel: PLAYER_COLORS[i].label,
      name: playerName,
      color: PLAYER_COLORS[i].hex,
      eggs: [],
      score: 0
    });
    board[0].push(i);
  }

  eggDeck = [...INITIAL_DECK].sort(() => Math.random() - 0.5);
  drawNextEggCard();

  activePlayerIndex = 0;
  currentTurnDices = [];
  projectedTargetPos = null;
  logHistory = ['ゲームが開始されました！盤面を確認して「選択画面に進む」を押してください。'];
  isMoving = false;
  isDiceRolling = false;
  isAwaitingRedo = false;
  pendingRollData = null;

  const wantStandby = document.getElementById('chk-camera-standby')?.checked;
  if (wantStandby && !cameraStandby) {
    startCameraStandby();
  }

  const snap = buildCurrentSnapshot('board');
  await dispatchGameEvent('START_GAME', {}, snap);
  startBtn.disabled = false;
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
 * 9. 行き先ハイライト（点滅）管理
 * ========================================================= */
function clearTargetHighlight() {
  projectedTargetPos = null;
  document.querySelectorAll('.cell.target-pulse').forEach(c => {
    c.classList.remove('target-pulse');
  });
}

function highlightTargetCell(targetPos) {
  clearTargetHighlight();
  if (targetPos !== null && targetPos !== undefined) {
    projectedTargetPos = targetPos;
    const targetCell = document.getElementById(`cell-${targetPos}`);
    if (targetCell) {
      targetCell.classList.add('target-pulse');
    }
  }
}

/* =========================================================
 * 10. 左右分割：行動選択画面（同期対応）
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

function openChoiceScreen() {
  if (players.length === 0 || isMoving || isDiceRolling || isAwaitingRedo) return;
  if (!document.getElementById('result-modal').classList.contains('hidden')) return;

  const snap = buildCurrentSnapshot('choice');
  dispatchGameEvent('OPEN_CHOICE', {}, snap);
}

function openChoiceScreenLocal() {
  if (players.length === 0) return;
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

  updateChoiceScreenSubtexts();
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.remove('hidden');
}

function hideChoiceScreenTemporarily() {
  const snap = buildCurrentSnapshot('board');
  dispatchGameEvent('HIDE_CHOICE', {}, snap);
}

function hideChoiceScreenTemporarilyLocal() {
  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');
}

function selectChoiceRoll() {
  if (isMoving || isDiceRolling || currentTurnDices.length >= 3) return;
  openDiceScreen();
}

function selectChoiceMove() {
  if (isMoving || isDiceRolling || currentTurnDices.length === 0) return;
  handleStop();
}

/* =========================================================
 * 11. 全画面ダイスロール画面（同期＆2秒やり直し対応）
 * ========================================================= */
function openDiceScreen() {
  initAudio();
  if (isMoving || isDiceRolling || isAwaitingRedo || currentTurnDices.length >= 3) return;

  const snap = buildCurrentSnapshot('dice');
  dispatchGameEvent('OPEN_DICE', {}, snap);
}

function openDiceScreenLocal() {
  initAudio();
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

  res.classList.add('hidden');
  redoArea.classList.add('hidden');
  bigDice.innerText = '🎲';
  bigDice.classList.remove('rolling-anim');

  isDiceRolling = false;
  isAwaitingRedo = false;
  pendingRollData = null;

  updateDiceScreenInstructionText();
  screen.classList.remove('hidden');
}

function triggerDiceRoll() {
  if (isDiceRolling || isAwaitingRedo) return;
  const rollVal = Math.floor(Math.random() * 6) + 1;
  dispatchGameEvent('ROLL_DICE', { rollVal });
}

function triggerDiceRollLocal(rollVal, isInitiator) {
  if (isDiceRolling || isAwaitingRedo) return;
  isDiceRolling = true;
  stopGazeTracking();

  // 万一どちらかの端末でダイス画面が閉じていたら開く
  if (document.getElementById('dice-screen').classList.contains('hidden')) {
    openDiceScreenLocal();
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

  setTimeout(() => {
    bigDice.classList.remove('rolling-anim');
    bigDice.innerText = rollVal;

    const tentativeDices = [...currentTurnDices, rollVal];
    const sum = tentativeDices.reduce((a, b) => a + b, 0);
    const count = tentativeDices.length;
    const targetSteps = sum * count;

    pendingRollData = { rollVal, sum, count, targetSteps };

    if (sum >= 8) {
      res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} 💥 バースト！）`;
      res.style.color = '#ef4444';
    } else {
      res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} → ${targetSteps}マス！）`;
      res.style.color = '#facc15';
    }
    res.classList.remove('hidden');
    msg.innerText = '間違いなら2秒以内に「やり直し」を押してください';

    isDiceRolling = false;
    startRedoGracePeriod(isInitiator);
  }, 800);
}

function startRedoGracePeriod(isInitiator) {
  isAwaitingRedo = true;
  const redoArea = document.getElementById('dice-redo-area');
  const timerBar = document.getElementById('redo-timer-bar');
  redoArea.classList.remove('hidden');
  timerBar.style.width = '100%';

  const startTime = performance.now();
  redoIntervalId = setInterval(() => {
    const elapsed = performance.now() - startTime;
    const remainPct = Math.max(0, 100 - (elapsed / REDO_DURATION_MS) * 100);
    timerBar.style.width = `${remainPct}%`;
  }, 40);

  // 振った端末が2秒後に確定イベントを送信（非同期モード時は常に自分が送信）
  if (isInitiator || !syncEnabled) {
    redoTimeoutId = setTimeout(() => {
      if (pendingRollData) {
        dispatchGameEvent('CONFIRM_ROLL', pendingRollData);
      }
    }, REDO_DURATION_MS);
  }
}

function clearRedoTimers() {
  if (redoIntervalId) {
    clearInterval(redoIntervalId);
    redoIntervalId = null;
  }
  if (redoTimeoutId) {
    clearTimeout(redoTimeoutId);
    redoTimeoutId = null;
  }
}

function handleDiceRedo(event) {
  if (event) event.stopPropagation();
  if (!isAwaitingRedo) return;
  dispatchGameEvent('REDO_DICE', {});
}

function handleDiceRedoLocal() {
  if (!isAwaitingRedo) return;

  clearRedoTimers();
  isAwaitingRedo = false;
  pendingRollData = null;
  soundRedo();

  const res = document.getElementById('dice-screen-result');
  const redoArea = document.getElementById('dice-redo-area');
  const bigDice = document.getElementById('big-dice');

  redoArea.classList.add('hidden');
  res.classList.add('hidden');
  bigDice.innerText = '🎲';

  setGazeInputActive(false);
  document.getElementById('dice-screen-message').innerText =
    'やり直し！タッチして振るか、「視線入力にする」を押してください';
}

function confirmPendingRollLocal(rollPayload) {
  clearRedoTimers();
  isAwaitingRedo = false;
  setGazeInputActive(false);
  document.getElementById('dice-redo-area').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');

  const dataToUse = rollPayload || pendingRollData;
  pendingRollData = null;
  if (!dataToUse) return;

  const { rollVal, sum, count, targetSteps } = dataToUse;
  currentTurnDices.push(rollVal);
  applyRollResultToBoard(rollVal, sum, count, targetSteps);
}

function applyRollResultToBoard(lastRoll, sum, count, targetSteps) {
  const diceIndex = count;
  const diceEl = document.getElementById(`dice-${diceIndex}`);
  diceEl.classList.remove('hidden');
  diceEl.innerText = lastRoll;

  if (sum >= 8) {
    diceEl.classList.add('burst-dice');
    clearTargetHighlight();
    handleBurst(lastRoll, sum);
  } else {
    document.getElementById('dice-calc-formula').innerText = 
      `合計: ${sum} × ${count}個 = ${targetSteps}マス`;

    const curLoc = findTurtleLocation(players[activePlayerIndex].id);
    const projectedPos = (curLoc.pos + targetSteps) % BOARD_SIZE;
    highlightTargetCell(projectedPos);

    if (currentTurnDices.length < 3) {
      document.getElementById('btn-go-choice').disabled = false;
      document.getElementById('turn-instruction').innerHTML =
        `行き先（<b>${projectedPos}番マス</b>）を確認して、「選択画面に進む」を押してください。`;
      saveSnapshotIfSynced('board');
    } else {
      document.getElementById('btn-go-choice').disabled = true;
      setTimeout(() => {
        if (currentTurnDices.length === 3 && !isMoving) {
          executeStepMovementLocal(activePlayerIndex, targetSteps);
        }
      }, 800);
    }
  }
}

function saveSnapshotIfSynced(screenName) {
  if (!syncEnabled || !currentRoomCode || !fbDb || !fbFns) return;
  const snap = buildCurrentSnapshot(screenName);
  fbFns.set(fbFns.ref(fbDb, `rooms/${currentRoomCode}/snapshot`), snap).catch(() => {});
}

/* =========================================================
 * 12. ゲームロジック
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
  document.getElementById('btn-go-choice').disabled = true;
  const activePlayer = players[activePlayerIndex];

  const instructionEl = document.getElementById('turn-instruction');
  instructionEl.innerHTML = `<span class="burst-alert">💥 残念！！ 出目「${lastRoll}」が出て合計 ${totalSum}（8以上）になったのでスタートに戻る！</span>`;

  const formulaEl = document.getElementById('dice-calc-formula');
  formulaEl.innerHTML = `<span style="color:#ef4444;">出目: [${currentTurnDices.join(' + ')}] = ${totalSum} (バースト！)</span>`;

  addLog(`💥 残念！！ 出目「${lastRoll}」（合計 ${totalSum}）でバースト！ ${getFullDisplayName(activePlayer)} たちはスタート（0番マス）に戻ります。`);

  setTimeout(() => {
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

async function executeStepMovementLocal(movingPlayerId, totalSteps) {
  if (isMoving) return;
  isMoving = true;
  setGazeInputActive(false);
  document.getElementById('choice-screen').classList.add('hidden');
  document.getElementById('btn-go-choice').disabled = true;

  const loc = findTurtleLocation(movingPlayerId);
  let curPos = loc.pos;
  const movingGroup = board[loc.pos].splice(loc.indexInStack);

  for (let step = 1; step <= totalSteps; step++) {
    const nextPos = (curPos + 1) % BOARD_SIZE;
    board[nextPos].push(...movingGroup);
    renderBoard();
    soundMoveStep();

    if (nextPos === 0) {
      awardLapBonus(movingGroup);
    }

    curPos = nextPos;
    await new Promise(resolve => setTimeout(resolve, 220));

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
}

function awardLapBonus(movingGroup) {
  if (currentEggCard === null) return;

  const topPlayerId = movingGroup[movingGroup.length - 1];
  const winner = players[topPlayerId];

  winner.eggs.push(currentEggCard);
  winner.score += currentEggCard;
  soundEggGet();

  addLog(`🥚 産卵場を通過！ 一番上にいた【${getFullDisplayName(winner)}】が卵カード (${currentEggCard}点) を獲得！`);

  if (eggDeck.length > 0) {
    drawNextEggCard();
  } else {
    setTimeout(() => finishGameLocal(), 1000);
  }
}

function endTurn() {
  clearTargetHighlight();
  currentTurnDices = [];
  document.getElementById('btn-go-choice').disabled = false;

  for (let i = 1; i <= 3; i++) {
    const d = document.getElementById(`dice-${i}`);
    d.innerText = '-';
    d.classList.remove('burst-dice');
    if (i > 1) d.classList.add('hidden');
  }
  document.getElementById('dice-calc-formula').innerText = '合計: 0 × 0個 = 0マス';

  activePlayerIndex = (activePlayerIndex + 1) % players.length;
  renderBoard();
  updateUI();

  const isFinished = !document.getElementById('result-modal').classList.contains('hidden');
  saveSnapshotIfSynced(isFinished ? 'result' : 'board');
}

function finishGameLocal() {
  clearRedoTimers();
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
        <span style="font-size:0.75rem; color:var(--text-sub);">(${p.eggs.length}枚)</span>
      </div>
    `;
    rankingEl.appendChild(row);
  });

  document.getElementById('result-modal').classList.remove('hidden');
  saveSnapshotIfSynced('result');
}

/* =========================================================
 * 13. 描画・UI更新
 * ========================================================= */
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

      piece.style.backgroundColor = p.color;
      piece.style.zIndex = indexInStack + 1;

      const offsetY = startOffsetY - (indexInStack * stepY);
      piece.style.transform = `translateY(${offsetY}px)${isTop && count > 1 ? ' scale(1.12)' : ''}`;

      if (isBottom || isTop || count <= 2) {
        piece.innerText = p.id + 1;
      } else {
        piece.innerText = '';
      }

      piece.title = `${getFullDisplayName(p)} (${indexInStack + 1}段目)`;

      const isMovingTurtle = (p.id === activeMovingId);
      const isDecisionTurtle = (p.id === decisionMakerId);

      if (isMovingTurtle || isDecisionTurtle) {
        const labelBox = document.createElement('div');
        labelBox.className = 'turtle-role-labels';

        if (isDecisionTurtle) {
          const decBadge = document.createElement('span');
          decBadge.className = 'role-badge badge-decision';
          decBadge.innerText = '指示→';
          labelBox.appendChild(decBadge);
        }

        if (isMovingTurtle) {
          const movBadge = document.createElement('span');
          movBadge.className = 'role-badge badge-moving';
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
  badge.innerText = getFullDisplayName(activePlayer);
  badge.style.backgroundColor = activePlayer.color;

  const instructionEl = document.getElementById('turn-instruction');
  if (activePlayer.id === decisionMaker.id) {
    instructionEl.innerText = `${getFullDisplayName(activePlayer)} の手番です。コマを確認して「選択画面に進む」を押してください。`;
  } else {
    instructionEl.innerHTML = `
      移動・サイコロは <b>${getFullDisplayName(activePlayer)}</b> ですが、<br>
      背中に乗っている <b>${getFullDisplayName(decisionMaker)}</b> が指示役です！
    `;
  }

  const loc = findTurtleLocation(activePlayer.id);
  const movingStack = board[loc.pos].slice(loc.indexInStack);

  const statusContainer = document.getElementById('player-status-list');
  statusContainer.innerHTML = '';

  players.forEach((p, idx) => {
    const pLoc = findTurtleLocation(p.id);
    const isTurn = (idx === activePlayerIndex);

    const isDecision = (p.id === decisionMaker.id);
    const isMovingTurtle = (p.id === activePlayer.id);
    const isCoMoving = movingStack.includes(p.id) && !isMovingTurtle && !isDecision;

    let tagsHtml = '';
    if (isDecision) {
      tagsHtml += `<span class="status-tag tag-decision">指示</span>`;
    }
    if (isMovingTurtle) {
      tagsHtml += `<span class="status-tag tag-moving">移動</span>`;
    }
    if (isCoMoving) {
      tagsHtml += `<span class="status-tag tag-co-moving">ともに移動</span>`;
    }

    const row = document.createElement('div');
    row.className = `player-status-row ${isTurn ? 'active' : ''}`;
    row.innerHTML = `
      <div class="player-status-left">
        <div class="player-status-name">
          <span class="color-dot" style="background:${p.color};"></span>
          <span>${p.colorLabel}（${p.name}） [${pLoc.pos}番マス]</span>
        </div>
        ${tagsHtml}
      </div>
      <div class="player-status-info">
        ${p.score} 点
      </div>
    `;
    statusContainer.appendChild(row);
  });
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
 * 14. リセット処理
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
  clearRedoTimers();
  setGazeInputActive(false);
  detachRoomListener();

  syncEnabled = false;
  currentRoomCode = '';
  updateSyncStatusBadge();

  isMoving = false;
  isDiceRolling = false;
  isAwaitingRedo = false;
  pendingRollData = null;
  players = [];
  board = Array.from({ length: BOARD_SIZE }, () => []);
  eggDeck = [];
  currentEggCard = null;
  activePlayerIndex = 0;
  currentTurnDices = [];
  logHistory = [];

  clearTargetHighlight();

  document.getElementById('current-egg-card').innerText = '?';
  document.getElementById('deck-count-badge').innerText = '残り卵カード: 18枚';
  document.getElementById('board-message').innerText = 'ゲーム準備中';

  const badge = document.getElementById('active-player-badge');
  badge.innerText = '-';
  badge.style.backgroundColor = '#334155';

  document.getElementById('turn-instruction').innerText = 'ゲーム準備中';
  document.getElementById('player-status-list').innerHTML = '';
  document.getElementById('game-log').innerHTML = '';

  for (let i = 1; i <= 3; i++) {
    const d = document.getElementById(`dice-${i}`);
    d.innerText = '-';
    d.classList.remove('burst-dice');
    if (i > 1) d.classList.add('hidden');
  }
  document.getElementById('dice-calc-formula').innerText = '合計: 0 × 0個 = 0マス';
  document.getElementById('btn-go-choice').disabled = false;

  renderBoard();

  document.getElementById('result-modal').classList.add('hidden');
  document.getElementById('dice-screen').classList.add('hidden');
  document.getElementById('choice-screen').classList.add('hidden');
  document.getElementById('setup-modal').classList.remove('hidden');
  autoFitZoom();
}
