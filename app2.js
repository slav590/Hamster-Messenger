import {
  db, ref, set, update, get, onValue, remove, serverTimestamp, push
} from "./firebase.js";

import {
  getState,
  registerGamesHooks,
  showToast,
  setModalOpen,
  closeAllModals,
  getDmId,
  escapeHtml
} from "./app1.js";

/* =========================================================
   ИГРОВОЙ МОДУЛЬ: МЕНЮ ВЫБОРА + МОРСКОЙ БОЙ + ШАШКИ + ФРУКТОВЫЙ СИНТЕЗ
   ========================================================= */

let activeBattleId = null;
let myBattleGrid = createEmptyGrid();
let isBattleReady = false;
let battlesCache = {};

let activeCheckersId = null;
let checkersCache = {};
let selectedChecker = null; // { r, c }

let currentGameTab = "battleship"; // "battleship" | "checkers" | "fruit"

function createEmptyGrid() {
  return Array.from({ length: 10 }, () => Array(10).fill(0));
}

/* ---------- ВНЕДРЕНИЕ СТИЛЕЙ И МОДАЛЬНОГО ОКНА ---------- */
function injectGameUI() {
  if (!document.getElementById("games-custom-styles")) {
    const style = document.createElement("style");
    style.id = "games-custom-styles";
    style.textContent = `
      #games-modal .modal-card {
        max-width: 440px;
        width: 95%;
        max-height: 92vh;
        overflow-y: auto;
      }
      .game-selector-bar {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        margin-bottom: 14px;
        background: rgba(0, 0, 0, 0.25);
        padding: 5px;
        border-radius: 12px;
      }
      .game-tab-btn {
        border: none;
        border-radius: 9px;
        padding: 9px 6px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        background: transparent;
        color: inherit;
        opacity: 0.75;
        transition: all 0.2s ease;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
      }
      .game-tab-btn:hover {
        opacity: 1;
        background: rgba(255, 255, 255, 0.06);
      }
      .game-tab-btn.active {
        opacity: 1;
        background: var(--accent, #5865f2);
        color: #fff;
        box-shadow: 0 2px 8px rgba(0,0,0,0.25);
      }
      .game-tab-icon {
        font-size: 18px;
        line-height: 1;
      }
      .game-pane {
        display: none;
      }
      .game-pane.active {
        display: block;
      }
      .bs-grid-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }
      .bs-board {
        display: grid;
        grid-template-columns: repeat(10, 26px);
        grid-template-rows: repeat(10, 26px);
        gap: 2px;
        background: rgba(255,255,255,0.08);
        padding: 4px;
        border-radius: 8px;
      }
      .bs-cell {
        width: 26px;
        height: 26px;
        border-radius: 4px;
        background: rgba(30, 58, 95, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        cursor: pointer;
        user-select: none;
        transition: transform 0.1s;
      }
      .bs-cell:hover { transform: scale(1.06); }
      .bs-cell.ship { background: #3b82f6; }
      .bs-cell.hit { background: #ef4444; color: #fff; }
      .bs-cell.miss { background: rgba(255,255,255,0.18); color: #cbd5e1; }
      .bs-cell.disabled { cursor: default; pointer-events: none; }

      /* Стили для шашек */
      .ck-board {
        display: grid;
        grid-template-columns: repeat(8, 36px);
        grid-template-rows: repeat(8, 36px);
        border: 3px solid #475569;
        border-radius: 8px;
        overflow: hidden;
        margin: 0 auto;
        box-shadow: 0 6px 18px rgba(0,0,0,0.35);
      }
      .ck-cell {
        width: 36px;
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: center;
        position: relative;
        user-select: none;
      }
      .ck-cell.light { background: #e2e8f0; }
      .ck-cell.dark { background: #334155; }
      .ck-cell.hint {
        cursor: pointer;
      }
      .ck-cell.hint::after {
        content: "";
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #22c55e;
        box-shadow: 0 0 8px #22c55e;
      }
      .ck-piece {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 14px;
        font-weight: bold;
        cursor: pointer;
        transition: transform 0.15s, box-shadow 0.15s;
      }
      .ck-piece.w {
        background: radial-gradient(circle at 30% 30%, #ffffff, #cbd5e1);
        border: 2px solid #94a3b8;
        color: #0f172a;
        box-shadow: 0 2px 4px rgba(0,0,0,0.4);
      }
      .ck-piece.b {
        background: radial-gradient(circle at 30% 30%, #334155, #090d16);
        border: 2px solid #64748b;
        color: #f8fafc;
        box-shadow: 0 2px 4px rgba(0,0,0,0.6);
      }
      .ck-piece.selected {
        transform: scale(1.14);
        box-shadow: 0 0 0 3px #facc15;
      }
      .ck-piece.must-capture {
        box-shadow: 0 0 0 2px #f97316;
      }
      .game-invite-card {
        background: rgba(255,255,255,0.06);
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px;
        padding: 10px 12px;
        margin-top: 4px;
      }
    `;
    document.head.appendChild(style);
  }

  let modal = document.getElementById("games-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "games-modal";
    modal.className = "modal hidden";
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
    <div class="modal-card">
      <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;font-size:17px;">🎮 Игровой центр</h3>
        <button id="games-close-btn" class="icon-btn" type="button" title="Закрыть">✕</button>
      </div>

      <!-- КНОПОЧНОЕ МЕНЮ ВЫБОРА ИГРЫ -->
      <div class="game-selector-bar" role="tablist">
        <button type="button" class="game-tab-btn active" data-game="battleship">
          <span class="game-tab-icon">🚢</span>
          <span>Морской бой</span>
        </button>
        <button type="button" class="game-tab-btn" data-game="checkers">
          <span class="game-tab-icon">♟️</span>
          <span>Шашки</span>
        </button>
        <button type="button" class="game-tab-btn" data-game="fruit">
          <span class="game-tab-icon">🍉</span>
          <span>Синтез</span>
        </button>
      </div>

      <!-- ВКЛАДКА 1: МОРСКОЙ БОЙ -->
      <div id="pane-battleship" class="game-pane active">
        <div id="bs-lobby-view">
          <p class="muted" style="font-size:13px;margin:0 0 10px;">
            Бросьте вызов собеседнику из открытого личного чата или выберите активную партию.
          </p>
          <button id="bs-challenge-btn" class="primary-btn" style="width:100%;margin-bottom:10px;" type="button">
            ⚔️ Вызвать на Морской бой
          </button>
          <div id="bs-active-list"></div>
        </div>

        <div id="bs-play-view" class="hidden">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <button id="bs-back-btn" class="secondary-btn" type="button" style="padding:4px 10px;font-size:12px;">← К списку</button>
            <span id="bs-status-text" style="font-size:13px;font-weight:600;">Расстановка</span>
          </div>
          <div id="bs-setup-controls" style="display:flex;gap:8px;margin-bottom:10px;">
            <button id="bs-random-btn" class="secondary-btn" type="button" style="flex:1;">🎲 Авторасстановка</button>
            <button id="bs-ready-btn" class="primary-btn" type="button" style="flex:1;">✅ Готов</button>
          </div>
          <div class="bs-grid-wrap">
            <div>
              <div style="font-size:12px;margin-bottom:4px;opacity:0.8;" id="bs-enemy-label">Поле противника</div>
              <div id="bs-enemy-board" class="bs-board"></div>
            </div>
            <div>
              <div style="font-size:12px;margin-bottom:4px;opacity:0.8;">Ваше поле</div>
              <div id="bs-my-board" class="bs-board"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- ВКЛАДКА 2: ШАШКИ -->
      <div id="pane-checkers" class="game-pane">
        <div id="ck-lobby-view">
          <p class="muted" style="font-size:13px;margin:0 0 10px;">
            Русские шашки 8×8. Обязательное взятие включено, дамка ходит на любую клетку диагонали.
          </p>
          <div style="display:flex;gap:8px;margin-bottom:10px;">
            <button id="ck-challenge-btn" class="primary-btn" type="button" style="flex:1;">
              ⚔️ Вызвать в чате
            </button>
            <button id="ck-bot-btn" class="secondary-btn" type="button" style="flex:1;">
              🤖 Против бота
            </button>
          </div>
          <div id="ck-active-list"></div>
        </div>

        <div id="ck-play-view" class="hidden">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <button id="ck-back-btn" class="secondary-btn" type="button" style="padding:4px 10px;font-size:12px;">← К списку</button>
            <span id="ck-status-text" style="font-size:13px;font-weight:600;">Ваш ход</span>
            <button id="ck-surrender-btn" class="secondary-btn" type="button" style="padding:4px 8px;font-size:12px;">🏳️ Сдаться</button>
          </div>
          <div id="ck-board" class="ck-board"></div>
          <div id="ck-substatus" style="text-align:center;font-size:12px;margin-top:8px;opacity:0.85;"></div>
        </div>
      </div>

      <!-- ВКЛАДКА 3: ФРУКТОВЫЙ СИНТЕЗ -->
      <div id="pane-fruit" class="game-pane">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:14px;font-weight:600;">Очки: <b id="fruit-score">0</b></span>
          <button id="fruit-restart-btn" class="secondary-btn" type="button" style="padding:4px 10px;font-size:12px;">🔄 Заново</button>
        </div>
        <canvas id="fruit-canvas" width="320" height="420" style="display:block;margin:0 auto;background:#1e293b;border-radius:12px;touch-action:none;"></canvas>
      </div>
    </div>
  `;

  document.getElementById("games-close-btn").onclick = () => {
    setModalOpen(modal, false);
    stopFruitLoop();
  };

  modal.querySelectorAll(".game-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchGameTab(btn.dataset.game);
    });
  });

  bindBattleshipEvents();
  bindCheckersEvents();
  initFruitGame();
}

function switchGameTab(tabName) {
  currentGameTab = tabName;
  const modal = document.getElementById("games-modal");
  if (!modal) return;

  modal.querySelectorAll(".game-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.game === tabName);
  });

  modal.querySelectorAll(".game-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `pane-${tabName}`);
  });

  if (tabName === "fruit") {
    startFruitLoop();
  } else {
    stopFruitLoop();
  }

  if (tabName === "battleship") renderBattleshipUI();
  if (tabName === "checkers") renderCheckersUI();
}

function openGamesModal(initialTab = null, battleId = null, checkersId = null) {
  injectGameUI();
  closeAllModals();
  const modal = document.getElementById("games-modal");
  setModalOpen(modal, true);

  if (battleId) {
    activeBattleId = battleId;
    switchGameTab("battleship");
  } else if (checkersId) {
    activeCheckersId = checkersId;
    switchGameTab("checkers");
  } else {
    switchGameTab(initialTab || currentGameTab);
  }
}

/* =========================================================
   ИГРА 1: МОРСКОЙ БОЙ (FIREBASE)
   ========================================================= */
function bindBattleshipEvents() {
  document.getElementById("bs-challenge-btn").onclick = async () => {
    const { me, currentChat } = getState();
    if (!me) return showToast("Войдите в аккаунт");
    if (!currentChat || currentChat.type !== "dm") {
      return showToast("Откройте личный чат с игроком, чтобы вызвать его");
    }
    const opponent = currentChat.otherUser;
    const bRef = push(ref(db, "battles"));
    const bId = bRef.key;

    await set(bRef, {
      id: bId,
      p1: me.uid,
      p1Name: me.name || "Игрок 1",
      p2: opponent.uid,
      p2Name: opponent.name || "Игрок 2",
      status: "setup",
      turn: me.uid,
      p1Ready: false,
      p2Ready: false,
      createdAt: serverTimestamp()
    });

    const dmId = getDmId(me.uid, opponent.uid);
    await push(ref(db, `dms/${dmId}/messages`), {
      uid: me.uid,
      name: me.name,
      text: "🚢 Вызов на Морской бой!",
      battleId: bId,
      ts: serverTimestamp()
    });

    activeBattleId = bId;
    myBattleGrid = generateRandomShips();
    isBattleReady = false;
    renderBattleshipUI();
  };

  document.getElementById("bs-back-btn").onclick = () => {
    activeBattleId = null;
    renderBattleshipUI();
  };

  document.getElementById("bs-random-btn").onclick = () => {
    if (isBattleReady) return;
    myBattleGrid = generateRandomShips();
    renderBattleshipUI();
  };

  document.getElementById("bs-ready-btn").onclick = async () => {
    const { me } = getState();
    const b = battlesCache[activeBattleId];
    if (!me || !b) return;
    isBattleReady = true;
    const isP1 = b.p1 === me.uid;
    const updates = isP1
      ? { p1Grid: myBattleGrid, p1Ready: true }
      : { p2Grid: myBattleGrid, p2Ready: true };

    if ((isP1 && b.p2Ready) || (!isP1 && b.p1Ready)) {
      updates.status = "playing";
    }
    await update(ref(db, `battles/${activeBattleId}`), updates);
  };
}

function generateRandomShips() {
  const grid = createEmptyGrid();
  const ships = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
  for (const size of ships) {
    let placed = false;
    let guard = 0;
    while (!placed && guard < 300) {
      guard++;
      const horiz = Math.random() < 0.5;
      const r = Math.floor(Math.random() * 10);
      const c = Math.floor(Math.random() * 10);
      if (canPlaceShip(grid, r, c, size, horiz)) {
        for (let i = 0; i < size; i++) {
          grid[r + (horiz ? 0 : i)][c + (horiz ? i : 0)] = 1;
        }
        placed = true;
      }
    }
  }
  return grid;
}

function canPlaceShip(grid, r, c, size, horiz) {
  for (let i = 0; i < size; i++) {
    const nr = r + (horiz ? 0 : i);
    const nc = c + (horiz ? i : 0);
    if (nr > 9 || nc > 9) return false;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const rr = nr + dr;
        const cc = nc + dc;
        if (rr >= 0 && rr < 10 && cc >= 0 && cc < 10 && grid[rr][cc] === 1) {
          return false;
        }
      }
    }
  }
  return true;
}

function renderBattleshipUI() {
  const lobby = document.getElementById("bs-lobby-view");
  const play = document.getElementById("bs-play-view");
  const listEl = document.getElementById("bs-active-list");
  const { me } = getState();
  if (!lobby || !play || !me) return;

  if (!activeBattleId || !battlesCache[activeBattleId]) {
    lobby.classList.remove("hidden");
    play.classList.add("hidden");
    const myGames = Object.values(battlesCache).filter(
      (b) => b.p1 === me.uid || b.p2 === me.uid
    );
    if (!myGames.length) {
      listEl.innerHTML = `<div class="muted" style="font-size:12px;text-align:center;">Нет активных партий</div>`;
      return;
    }
    listEl.innerHTML = myGames
      .map((b) => {
        const oppName = b.p1 === me.uid ? b.p2Name : b.p1Name;
        const st =
          b.status === "finished"
            ? b.winner === me.uid
              ? "🏆 Победа"
              : "💀 Поражение"
            : b.status === "setup"
            ? "⚙️ Расстановка"
            : b.turn === me.uid
            ? "🟢 Ваш ход"
            : "⏳ Ход соперника";
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px;border-radius:8px;background:rgba(255,255,255,0.05);margin-bottom:6px;">
            <div>
              <div style="font-size:13px;font-weight:600;">vs ${escapeHtml(oppName || "Игрок")}</div>
              <div style="font-size:11px;opacity:0.75;">${st}</div>
            </div>
            <button type="button" class="secondary-btn bs-open-item" data-id="${b.id}" style="padding:5px 10px;font-size:12px;">Открыть</button>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".bs-open-item").forEach((btn) => {
      btn.onclick = () => {
        activeBattleId = btn.dataset.id;
        const b = battlesCache[activeBattleId];
        const isP1 = b.p1 === me.uid;
        myBattleGrid = (isP1 ? b.p1Grid : b.p2Grid) || generateRandomShips();
        isBattleReady = isP1 ? !!b.p1Ready : !!b.p2Ready;
        renderBattleshipUI();
      };
    });
    return;
  }

  lobby.classList.add("hidden");
  play.classList.remove("hidden");

  const b = battlesCache[activeBattleId];
  const isP1 = b.p1 === me.uid;
  const ownGrid = (isP1 ? b.p1Grid : b.p2Grid) || myBattleGrid;
  const oppGrid = (isP1 ? b.p2Grid : b.p1Grid) || createEmptyGrid();
  const readyFlag = isP1 ? b.p1Ready : b.p2Ready;

  document.getElementById("bs-setup-controls").style.display =
    b.status === "setup" && !readyFlag ? "flex" : "none";

  const statusText = document.getElementById("bs-status-text");
  if (b.status === "setup") {
    statusText.textContent = readyFlag ? "⏳ Ждём соперника..." : "⚙️ Расставьте корабли";
  } else if (b.status === "playing") {
    statusText.textContent = b.turn === me.uid ? "🎯 Ваш выстрел!" : "⏳ Ход соперника";
  } else {
    statusText.textContent = b.winner === me.uid ? "🏆 Вы победили!" : "💀 Вы проиграли";
  }

  // Отрисовка своего поля
  const myBoardEl = document.getElementById("bs-my-board");
  myBoardEl.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const val = ownGrid[r][c];
      const cell = document.createElement("div");
      cell.className = "bs-cell disabled";
      if (val === 1) cell.classList.add("ship");
      if (val === 2) {
        cell.classList.add("hit");
        cell.textContent = "💥";
      }
      if (val === 3) {
        cell.classList.add("miss");
        cell.textContent = "•";
      }
      myBoardEl.appendChild(cell);
    }
  }

  // Отрисовка поля соперника
  const enemyBoardEl = document.getElementById("bs-enemy-board");
  enemyBoardEl.innerHTML = "";
  const canShoot = b.status === "playing" && b.turn === me.uid;

  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const val = oppGrid[r][c];
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (!canShoot || val === 2 || val === 3) cell.classList.add("disabled");
      if (val === 2) {
        cell.classList.add("hit");
        cell.textContent = "💥";
      }
      if (val === 3) {
        cell.classList.add("miss");
        cell.textContent = "•";
      }
      if (canShoot && (val === 0 || val === 1)) {
        cell.onclick = () => handleBattleShot(b, isP1, oppGrid, r, c);
      }
      enemyBoardEl.appendChild(cell);
    }
  }
}

async function handleBattleShot(b, isP1, oppGrid, r, c) {
  const { me } = getState();
  const nextGrid = oppGrid.map((row) => [...row]);
  const hit = nextGrid[r][c] === 1;
  nextGrid[r][c] = hit ? 2 : 3;

  const hasShipsLeft = nextGrid.some((row) => row.includes(1));
  const updates = isP1 ? { p2Grid: nextGrid } : { p1Grid: nextGrid };

  if (!hasShipsLeft) {
    updates.status = "finished";
    updates.winner = me.uid;
  } else if (!hit) {
    updates.turn = isP1 ? b.p2 : b.p1;
  }

  await update(ref(db, `battles/${b.id}`), updates);
}

/* =========================================================
   ИГРА 2: РУССКИЕ ШАШКИ (ОНЛАЙН + ОДИНОЧНАЯ ПРОТИВ БОТА)
   Обозначения клеток:
   ""   - пусто
   "w"  - белая шашка, "W" - белая дамка
   "b"  - чёрная шашка, "B" - чёрная дамка
   ========================================================= */
function createInitialCheckersBoard() {
  const board = Array.from({ length: 8 }, () => Array(8).fill(""));
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if ((r + c) % 2 === 1) {
        if (r < 3) board[r][c] = "b";
        else if (r > 4) board[r][c] = "w";
      }
    }
  }
  return board;
}

function getPieceColor(p) {
  if (!p) return null;
  return p.toLowerCase(); // 'w' или 'b'
}

function isKing(p) {
  return p === "W" || p === "B";
}

function inBounds(r, c) {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

/* Поиск всех взятий для конкретной шашки */
function getCapturesForPiece(board, r, c) {
  const piece = board[r][c];
  const color = getPieceColor(piece);
  if (!color) return [];
  const enemy = color === "w" ? "b" : "w";
  const dirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const moves = [];

  if (!isKing(piece)) {
    for (const [dr, dc] of dirs) {
      const mr = r + dr;
      const mc = c + dc;
      const lr = r + dr * 2;
      const lc = c + dc * 2;
      if (
        inBounds(lr, lc) &&
        getPieceColor(board[mr][mc]) === enemy &&
        board[lr][lc] === ""
      ) {
        moves.push({ from: { r, c }, to: { r: lr, c: lc }, captured: { r: mr, c: mc } });
      }
    }
  } else {
    // Дамка бьёт через любое число пустых полей до и после сбитой шашки
    for (const [dr, dc] of dirs) {
      let step = 1;
      let foundEnemy = null;
      while (true) {
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (!inBounds(nr, nc)) break;
        const cell = board[nr][nc];
        if (cell === "") {
          if (foundEnemy) {
            moves.push({ from: { r, c }, to: { r: nr, c: nc }, captured: foundEnemy });
          }
        } else if (getPieceColor(cell) === enemy && !foundEnemy) {
          foundEnemy = { r: nr, c: nc };
        } else {
          break;
        }
        step++;
      }
    }
  }
  return moves;
}

/* Поиск тихих ходов (без взятия) для конкретной шашки */
function getSimpleMovesForPiece(board, r, c) {
  const piece = board[r][c];
  const color = getPieceColor(piece);
  if (!color) return [];
  const moves = [];

  if (!isKing(piece)) {
    const forward = color === "w" ? -1 : 1;
    for (const dc of [-1, 1]) {
      const nr = r + forward;
      const nc = c + dc;
      if (inBounds(nr, nc) && board[nr][nc] === "") {
        moves.push({ from: { r, c }, to: { r: nr, c: nc }, captured: null });
      }
    }
  } else {
    const dirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (const [dr, dc] of dirs) {
      let step = 1;
      while (true) {
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (!inBounds(nr, nc) || board[nr][nc] !== "") break;
        moves.push({ from: { r, c }, to: { r: nr, c: nc }, captured: null });
        step++;
      }
    }
  }
  return moves;
}

/* Все доступные ходы стороны (с учётом обязательного взятия и цепочки боя) */
function getLegalMovesForSide(board, sideColor, mustContinueFrom = null) {
  if (mustContinueFrom) {
    return getCapturesForPiece(board, mustContinueFrom.r, mustContinueFrom.c);
  }

  let captures = [];
  let simples = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (getPieceColor(board[r][c]) === sideColor) {
        captures = captures.concat(getCapturesForPiece(board, r, c));
        simples = simples.concat(getSimpleMovesForPiece(board, r, c));
      }
    }
  }
  return captures.length > 0 ? captures : simples;
}

/* Применение одного шага хода к доске */
function applyCheckerStep(board, move) {
  const next = board.map((row) => [...row]);
  let piece = next[move.from.r][move.from.c];
  next[move.from.r][move.from.c] = "";

  if (move.captured) {
    next[move.captured.r][move.captured.c] = "";
  }

  // Превращение в дамку при достижении последней горизонтали
  if (piece === "w" && move.to.r === 0) piece = "W";
  if (piece === "b" && move.to.r === 7) piece = "B";

  next[move.to.r][move.to.c] = piece;

  // Проверяем, может ли эта же шашка продолжить серию взятий
  let canContinue = false;
  if (move.captured) {
    const nextCaptures = getCapturesForPiece(next, move.to.r, move.to.c);
    if (nextCaptures.length > 0) {
      canContinue = true;
    }
  }

  return { board: next, canContinue };
}

function bindCheckersEvents() {
  document.getElementById("ck-challenge-btn").onclick = async () => {
    const { me, currentChat } = getState();
    if (!me) return showToast("Войдите в аккаунт");
    if (!currentChat || currentChat.type !== "dm") {
      return showToast("Откройте личный чат с игроком, чтобы вызвать его");
    }
    const opponent = currentChat.otherUser;
    const cRef = push(ref(db, "checkers"));
    const cId = cRef.key;

    await set(cRef, {
      id: cId,
      mode: "pvp",
      w: me.uid,
      wName: me.name || "Белые",
      b: opponent.uid,
      bName: opponent.name || "Чёрные",
      turn: "w",
      board: createInitialCheckersBoard(),
      mustContinueFrom: null,
      status: "playing",
      createdAt: serverTimestamp()
    });

    const dmId = getDmId(me.uid, opponent.uid);
    await push(ref(db, `dms/${dmId}/messages`), {
      uid: me.uid,
      name: me.name,
      text: "♟️ Вызов на партию в Шашки!",
      checkersId: cId,
      ts: serverTimestamp()
    });

    activeCheckersId = cId;
    selectedChecker = null;
    renderCheckersUI();
  };

  document.getElementById("ck-bot-btn").onclick = () => {
    const { me } = getState();
    const botGameId = "local_bot_game";
    checkersCache[botGameId] = {
      id: botGameId,
      mode: "bot",
      w: me?.uid || "local_user",
      wName: me?.name || "Вы",
      b: "bot",
      bName: "Бот",
      turn: "w",
      board: createInitialCheckersBoard(),
      mustContinueFrom: null,
      status: "playing"
    };
    activeCheckersId = botGameId;
    selectedChecker = null;
    renderCheckersUI();
  };

  document.getElementById("ck-back-btn").onclick = () => {
    activeCheckersId = null;
    selectedChecker = null;
    renderCheckersUI();
  };

  document.getElementById("ck-surrender-btn").onclick = async () => {
    const game = checkersCache[activeCheckersId];
    const { me } = getState();
    if (!game) return;
    const myColor = game.w === (me?.uid || "local_user") ? "w" : "b";
    const winnerColor = myColor === "w" ? "b" : "w";

    if (game.mode === "bot") {
      game.status = "finished";
      game.winner = winnerColor;
      renderCheckersUI();
    } else {
      await update(ref(db, `checkers/${game.id}`), {
        status: "finished",
        winner: winnerColor
      });
    }
  };
}

function renderCheckersUI() {
  const lobby = document.getElementById("ck-lobby-view");
  const play = document.getElementById("ck-play-view");
  const listEl = document.getElementById("ck-active-list");
  const { me } = getState();
  if (!lobby || !play) return;

  const myUid = me?.uid || "local_user";

  if (!activeCheckersId || !checkersCache[activeCheckersId]) {
    lobby.classList.remove("hidden");
    play.classList.add("hidden");

    const myGames = Object.values(checkersCache).filter(
      (g) => g.w === myUid || g.b === myUid
    );
    if (!myGames.length) {
      listEl.innerHTML = `<div class="muted" style="font-size:12px;text-align:center;">Нет активных партий в шашки</div>`;
      return;
    }

    listEl.innerHTML = myGames
      .map((g) => {
        const myColor = g.w === myUid ? "w" : "b";
        const oppName = myColor === "w" ? g.bName : g.wName;
        const st =
          g.status === "finished"
            ? g.winner === myColor
              ? "🏆 Победа"
              : "💀 Поражение"
            : g.turn === myColor
            ? "🟢 Ваш ход"
            : "⏳ Ход соперника";
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px;border-radius:8px;background:rgba(255,255,255,0.05);margin-bottom:6px;">
            <div>
              <div style="font-size:13px;font-weight:600;">vs ${escapeHtml(oppName || "Соперник")} (${myColor === "w" ? "Белые" : "Чёрные"})</div>
              <div style="font-size:11px;opacity:0.75;">${st}</div>
            </div>
            <button type="button" class="secondary-btn ck-open-item" data-id="${g.id}" style="padding:5px 10px;font-size:12px;">Играть</button>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".ck-open-item").forEach((btn) => {
      btn.onclick = () => {
        activeCheckersId = btn.dataset.id;
        selectedChecker = null;
        renderCheckersUI();
      };
    });
    return;
  }

  lobby.classList.add("hidden");
  play.classList.remove("hidden");

  const game = checkersCache[activeCheckersId];
  const myColor = game.w === myUid ? "w" : "b";
  const isMyTurn = game.status === "playing" && game.turn === myColor;

  const statusEl = document.getElementById("ck-status-text");
  const subEl = document.getElementById("ck-substatus");
  document.getElementById("ck-surrender-btn").style.display =
    game.status === "playing" ? "inline-block" : "none";

  if (game.status === "finished") {
    statusEl.textContent = game.winner === myColor ? "🏆 Вы победили!" : "💀 Вы проиграли";
    subEl.textContent = "Партия завершена";
  } else {
    statusEl.textContent = isMyTurn
      ? `🟢 Ваш ход (${myColor === "w" ? "белые" : "чёрные"})`
      : `⏳ Ход соперника`;
    subEl.textContent = game.mustContinueFrom
      ? "Продолжите серию взятий этой же шашкой!"
      : "";
  }

  const legalMoves = isMyTurn
    ? getLegalMovesForSide(game.board, myColor, game.mustContinueFrom || null)
    : [];

  if (game.mustContinueFrom) {
    selectedChecker = { ...game.mustContinueFrom };
  }

  const selectedMoves = selectedChecker
    ? legalMoves.filter(
        (m) => m.from.r === selectedChecker.r && m.from.c === selectedChecker.c
      )
    : [];

  const boardEl = document.getElementById("ck-board");
  boardEl.innerHTML = "";

  // Переворачиваем доску, если игрок играет за чёрных
  const rows = myColor === "w" ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const cols = myColor === "w" ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  for (const r of rows) {
    for (const c of cols) {
      const cell = document.createElement("div");
      const isDark = (r + c) % 2 === 1;
      cell.className = `ck-cell ${isDark ? "dark" : "light"}`;

      const targetMove = selectedMoves.find((m) => m.to.r === r && m.to.c === c);
      if (targetMove) {
        cell.classList.add("hint");
        cell.onclick = () => executeCheckerMove(game, targetMove);
      }

      const piece = game.board[r][c];
      if (piece) {
        const pEl = document.createElement("div");
        const pColor = getPieceColor(piece);
        pEl.className = `ck-piece ${pColor}`;
        if (isKing(piece)) pEl.textContent = "👑";

        if (selectedChecker && selectedChecker.r === r && selectedChecker.c === c) {
          pEl.classList.add("selected");
        }

        const hasMoves = legalMoves.some((m) => m.from.r === r && m.from.c === c);
        if (isMyTurn && hasMoves && !game.mustContinueFrom) {
          if (legalMoves[0]?.captured) pEl.classList.add("must-capture");
          pEl.onclick = (e) => {
            e.stopPropagation();
            selectedChecker = { r, c };
            renderCheckersUI();
          };
        }

        cell.appendChild(pEl);
      }

      boardEl.appendChild(cell);
    }
  }
}

async function executeCheckerMove(game, move) {
  const { board: nextBoard, canContinue } = applyCheckerStep(game.board, move);
  const nextTurn = canContinue ? game.turn : game.turn === "w" ? "b" : "w";
  const nextContinueFrom = canContinue ? { r: move.to.r, c: move.to.c } : null;

  // Проверяем, остались ли ходы у следующего игрока
  const oppMoves = getLegalMovesForSide(nextBoard, nextTurn, nextContinueFrom);
  let status = "playing";
  let winner = null;
  if (oppMoves.length === 0) {
    status = "finished";
    winner = game.turn;
  }

  selectedChecker = nextContinueFrom ? { ...nextContinueFrom } : null;

  if (game.mode === "bot") {
    game.board = nextBoard;
    game.turn = nextTurn;
    game.mustContinueFrom = nextContinueFrom;
    game.status = status;
    game.winner = winner;
    renderCheckersUI();

    if (status === "playing" && nextTurn === "b") {
      setTimeout(() => makeBotCheckerMove(game), 420);
    }
  } else {
    await update(ref(db, `checkers/${game.id}`), {
      board: nextBoard,
      turn: nextTurn,
      mustContinueFrom: nextContinueFrom,
      status,
      winner
    });
  }
}

function makeBotCheckerMove(game) {
  if (game.status !== "playing" || game.turn !== "b") return;
  const moves = getLegalMovesForSide(game.board, "b", game.mustContinueFrom || null);
  if (!moves.length) {
    game.status = "finished";
    game.winner = "w";
    renderCheckersUI();
    return;
  }

  // Простая эвристика бота: приоритет взятия и превращения в дамку
  moves.sort((a, b) => {
    const scoreA = (a.captured ? 10 : 0) + (a.to.r === 7 ? 5 : 0);
    const scoreB = (b.captured ? 10 : 0) + (b.to.r === 7 ? 5 : 0);
    return scoreB - scoreA;
  });

  const bestTier = moves.filter(
    (m) => Boolean(m.captured) === Boolean(moves[0].captured)
  );
  const chosen = bestTier[Math.floor(Math.random() * bestTier.length)];
  executeCheckerMove(game, chosen);
}

/* =========================================================
   ИГРА 3: ФРУКТОВЫЙ СИНТЕЗ (CANVAS)
   ========================================================= */
let fruitAnimId = null;
let fruitItems = [];
let fruitScore = 0;
let fruitDropX = 160;
let fruitNextTier = 0;

const FRUIT_TIERS = [
  { r: 14, color: "#ef4444", label: "🍒" },
  { r: 20, color: "#f97316", label: "🍊" },
  { r: 27, color: "#eab308", label: "🍋" },
  { r: 35, color: "#22c55e", label: "🍏" },
  { r: 44, color: "#a855f7", label: "🍇" },
  { r: 54, color: "#ec4899", label: "🍉" }
];

function initFruitGame() {
  const canvas = document.getElementById("fruit-canvas");
  const restartBtn = document.getElementById("fruit-restart-btn");
  if (!canvas || !restartBtn) return;

  restartBtn.onclick = resetFruitGame;

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    fruitDropX = Math.max(25, Math.min(295, e.clientX - rect.left));
  });

  canvas.addEventListener("pointerdown", (e) => {
    const rect = canvas.getBoundingClientRect();
    fruitDropX = Math.max(25, Math.min(295, e.clientX - rect.left));
    const tier = FRUIT_TIERS[fruitNextTier];
    fruitItems.push({
      x: fruitDropX,
      y: 35,
      vx: 0,
      vy: 0,
      tier: fruitNextTier,
      r: tier.r
    });
    fruitNextTier = Math.floor(Math.random() * 3);
  });

  resetFruitGame();
}

function resetFruitGame() {
  fruitItems = [];
  fruitScore = 0;
  fruitNextTier = 0;
  const scoreEl = document.getElementById("fruit-score");
  if (scoreEl) scoreEl.textContent = "0";
}

function startFruitLoop() {
  if (fruitAnimId) return;
  const canvas = document.getElementById("fruit-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");

  const step = () => {
    updateFruitPhysics();
    drawFruitScene(ctx, canvas.width, canvas.height);
    fruitAnimId = requestAnimationFrame(step);
  };
  fruitAnimId = requestAnimationFrame(step);
}

function stopFruitLoop() {
  if (fruitAnimId) {
    cancelAnimationFrame(fruitAnimId);
    fruitAnimId = null;
  }
}

function updateFruitPhysics() {
  const W = 320;
  const H = 420;
  const gravity = 0.35;

  for (const item of fruitItems) {
    item.vy += gravity;
    item.x += item.vx;
    item.y += item.vy;

    if (item.x - item.r < 0) {
      item.x = item.r;
      item.vx *= -0.4;
    }
    if (item.x + item.r > W) {
      item.x = W - item.r;
      item.vx *= -0.4;
    }
    if (item.y + item.r > H) {
      item.y = H - item.r;
      item.vy *= -0.25;
      item.vx *= 0.85;
    }
  }

  for (let sub = 0; sub < 6; sub++) {
    for (let i = 0; i < fruitItems.length; i++) {
      for (let j = i + 1; j < fruitItems.length; j++) {
        const a = fruitItems[i];
        const b = fruitItems[j];
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;

        if (dist < minDist && dist > 0.001) {
          if (a.tier === b.tier && a.tier < FRUIT_TIERS.length - 1) {
            const nextT = a.tier + 1;
            fruitItems.splice(j, 1);
            fruitItems.splice(i, 1);
            fruitItems.push({
              x: (a.x + b.x) / 2,
              y: (a.y + b.y) / 2,
              vx: 0,
              vy: -1.5,
              tier: nextT,
              r: FRUIT_TIERS[nextT].r
            });
            fruitScore += (nextT + 1) * 10;
            const scoreEl = document.getElementById("fruit-score");
            if (scoreEl) scoreEl.textContent = String(fruitScore);
            return;
          }
          const overlap = (minDist - dist) * 0.5;
          const nx = dx / dist;
          const ny = dy / dist;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
        }
      }
    }
  }
}

function drawFruitScene(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);

  // Превью следующего фрукта
  const preview = FRUIT_TIERS[fruitNextTier];
  ctx.globalAlpha = 0.65;
  ctx.beginPath();
  ctx.arc(fruitDropX, 24, preview.r, 0, Math.PI * 2);
  ctx.fillStyle = preview.color;
  ctx.fill();
  ctx.globalAlpha = 1;

  for (const item of fruitItems) {
    const t = FRUIT_TIERS[item.tier];
    ctx.beginPath();
    ctx.arc(item.x, item.y, item.r, 0, Math.PI * 2);
    ctx.fillStyle = t.color;
    ctx.fill();
    ctx.font = `${Math.floor(item.r)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.label, item.x, item.y + 1);
  }
}

/* =========================================================
   ПОДПИСКИ НА FIREBASE И РЕГИСТРАЦИЯ ХУКОВ В APP1.JS
   ========================================================= */
function startGamesListeners() {
  onValue(ref(db, "battles"), (snap) => {
    battlesCache = snap.val() || {};
    if (currentGameTab === "battleship") renderBattleshipUI();
  });

  onValue(ref(db, "checkers"), (snap) => {
    const remote = snap.val() || {};
    const localBot = checkersCache["local_bot_game"];
    checkersCache = { ...remote };
    if (localBot) checkersCache["local_bot_game"] = localBot;
    if (currentGameTab === "checkers") renderCheckersUI();
  });
}

registerGamesHooks({
  onOpenGamesModal: () => openGamesModal(),
  onAuthReady: () => {
    injectGameUI();
    startGamesListeners();
  },
  renderGameCard: (m) => {
    if (m.battleId) {
      const wrap = document.createElement("div");
      wrap.className = "game-invite-card";
      wrap.innerHTML = `
        <div style="font-size:13px;font-weight:600;margin-bottom:6px;">🚢 Морской бой</div>
        <button type="button" class="primary-btn" style="padding:6px 12px;font-size:12px;">Открыть партию</button>
      `;
      wrap.querySelector("button").onclick = () =>
        openGamesModal("battleship", m.battleId, null);
      return wrap;
    }

    if (m.checkersId) {
      const wrap = document.createElement("div");
      wrap.className = "game-invite-card";
      wrap.innerHTML = `
        <div style="font-size:13px;font-weight:600;margin-bottom:6px;">♟️ Русские шашки</div>
        <button type="button" class="primary-btn" style="padding:6px 12px;font-size:12px;">Открыть партию</button>
      `;
      wrap.querySelector("button").onclick = () =>
        openGamesModal("checkers", null, m.checkersId);
      return wrap;
    }

    return null;
  }
});
