/* =========================================================
   * 1. 定数・初期設定
   * ========================================================= */
  const BOARD_SIZE = 21; // 0番: 産卵場、1〜20番: 島周回マス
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

  // 卵カードデッキ（合計24枚：1点〜7点）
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
  let audioCtx = null;
  let isMoving = false;
  let isDiceRolling = false; // ダイスロール画面進行中フラグ

  /* =========================================================
   * 3. 画面自動フィット（iPad横向き・PCレスポンシブ）
   * ========================================================= */
  function autoFitZoom() {
    const zoomContainer = document.getElementById('zoom-container');
    if (!zoomContainer) return;

    const baseWidth = 1440;
    const baseHeight = 780;
    const headerHeight = 56;
    const footerHeight = 36;

    const availWidth = window.innerWidth;
    const availHeight = window.innerHeight - headerHeight - footerHeight;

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

  /* =========================================================
   * 4. Web Audio API (効果音の合成)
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

  function soundDiceRoll() {
    initAudio();
    playTone(320, 'triangle', 0.08, 0);
    playTone(480, 'triangle', 0.08, 0.06);
    playTone(420, 'triangle', 0.08, 0.12);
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
   * 5. 初期化・設定フロー
   * ========================================================= */
  window.addEventListener('DOMContentLoaded', () => {
    initBoardLayout();
    setPlayerCount(10);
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

  function startGame() {
    initAudio();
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
    isMoving = false;
    isDiceRolling = false;

    clearTargetHighlight();
    document.getElementById('setup-modal').classList.add('hidden');
    document.getElementById('result-modal').classList.add('hidden');
    document.getElementById('dice-screen').classList.add('hidden');

    addLog('ゲームが開始されました！カメたちがスタートしました。');
    renderBoard();
    updateUI();
    autoFitZoom();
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
   * 6. 行き先ハイライト（点滅）管理
   * ========================================================= */
  function clearTargetHighlight() {
    document.querySelectorAll('.cell.target-pulse').forEach(c => {
      c.classList.remove('target-pulse');
    });
  }

  function highlightTargetCell(targetPos) {
    clearTargetHighlight();
    if (targetPos !== null && targetPos !== undefined) {
      const targetCell = document.getElementById(`cell-${targetPos}`);
      if (targetCell) {
        targetCell.classList.add('target-pulse');
      }
    }
  }

  /* =========================================================
   * 7. 全画面ダイスロール画面の処理
   * ========================================================= */
  function openDiceScreen() {
    initAudio();
    if (isMoving || isDiceRolling || currentTurnDices.length >= 3) return;

    const activePlayer = players[activePlayerIndex];
    const decisionMaker = getDecisionMaker(activePlayer.id);

    const screen = document.getElementById('dice-screen');
    const badge = document.getElementById('dice-screen-header');
    const title = document.getElementById('dice-screen-title');
    const msg = document.getElementById('dice-screen-message');
    const res = document.getElementById('dice-screen-result');
    const bigDice = document.getElementById('big-dice');

    badge.innerText = getFullDisplayName(decisionMaker);
    badge.style.backgroundColor = decisionMaker.color;

    const diceNum = currentTurnDices.length + 1;
    title.innerText = `${diceNum}個目のサイコロを振ろう！`;
    msg.innerText = '画面のどこかをタップしてください！';
    res.classList.add('hidden');
    bigDice.innerText = '🎲';
    bigDice.classList.remove('rolling-anim');

    screen.classList.remove('hidden');
    isDiceRolling = false;
  }

  function handleDiceScreenTap() {
    if (isDiceRolling) return;
    isDiceRolling = true;

    soundDiceRoll();

    const bigDice = document.getElementById('big-dice');
    const msg = document.getElementById('dice-screen-message');
    const res = document.getElementById('dice-screen-result');

    msg.innerText = 'コロコロコロ…';
    bigDice.classList.add('rolling-anim');

    // 0.8秒のアニメーション後に結果確定
    setTimeout(() => {
      bigDice.classList.remove('rolling-anim');
      const rollVal = Math.floor(Math.random() * 6) + 1;
      bigDice.innerText = rollVal;

      currentTurnDices.push(rollVal);
      const sum = currentTurnDices.reduce((a, b) => a + b, 0);
      const count = currentTurnDices.length;
      const targetSteps = sum * count;

      if (sum >= 8) {
        res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} 💥 バースト！）`;
        res.style.color = '#ef4444';
      } else {
        res.innerHTML = `出目: <b>${rollVal}</b>（合計: ${sum} → ${targetSteps}マス！）`;
        res.style.color = '#facc15';
      }
      res.classList.remove('hidden');

      // 結果を約1.2秒見せてから元の画面に戻る
      setTimeout(() => {
        document.getElementById('dice-screen').classList.add('hidden');
        isDiceRolling = false;
        applyRollResultToBoard(rollVal, sum, count, targetSteps);
      }, 1200);

    }, 800);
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

      document.getElementById('btn-stop').disabled = false;
      if (currentTurnDices.length < 3) {
        document.getElementById('btn-roll').disabled = false;
      } else {
        setTimeout(() => handleStop(), 800);
      }
    }
  }

  /* =========================================================
   * 8. ゲームロジック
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
      executeStepMovement(activePlayerIndex, steps);
    } else {
      endTurn();
    }
  }

  async function executeStepMovement(movingPlayerId, totalSteps) {
    isMoving = true;
    document.getElementById('btn-roll').disabled = true;
    document.getElementById('btn-stop').disabled = true;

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
      setTimeout(() => finishGame(), 1000);
    }
  }

  function endTurn() {
    clearTargetHighlight();
    currentTurnDices = [];
    document.getElementById('btn-roll').disabled = false;
    document.getElementById('btn-stop').disabled = true;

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
  }

  function finishGame() {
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
  }

  /* =========================================================
   * 9. 描画・UI更新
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
      instructionEl.innerText = `${getFullDisplayName(activePlayer)} の手番です。サイコロを振ってください。`;
    } else {
      instructionEl.innerHTML = `
        移動するのは <b>${getFullDisplayName(activePlayer)}</b> ですが、<br>
        背中に乗っている <b>${getFullDisplayName(decisionMaker)}</b> がダイスを振るか決定します！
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
    const logEl = document.getElementById('game-log');
    const p = document.createElement('p');
    p.innerHTML = text;
    logEl.insertBefore(p, logEl.firstChild);
  }

  /* =========================================================
   * 10. リセット処理
   * ========================================================= */
  function confirmReset() {
    if (confirm('ゲームを初期状態に戻しますか？')) {
      resetGame();
    }
  }

  function resetGame() {
    isMoving = false;
    isDiceRolling = false;
    players = [];
    board = Array.from({ length: BOARD_SIZE }, () => []);
    eggDeck = [];
    currentEggCard = null;
    activePlayerIndex = 0;
    currentTurnDices = [];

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
    document.getElementById('btn-roll').disabled = false;
    document.getElementById('btn-stop').disabled = true;

    renderBoard();

    document.getElementById('result-modal').classList.add('hidden');
    document.getElementById('dice-screen').classList.add('hidden');
    document.getElementById('setup-modal').classList.remove('hidden');
    autoFitZoom();
  }