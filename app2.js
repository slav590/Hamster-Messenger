import {
  db,
  ref,
  set,
  update,
  remove,
  onValue,
  off,
  push,
  getState,
  showDbWarning,
  escapeHtml,
  getDmId,
  switchSidebarTab,
  rerenderMessages,
  registerGamesHooks
} from "./app1.js";

// ==========================================
// МОРСКОЙ БОЙ (BATTLESHIP)
// ==========================================

const bsPeerSelect = document.getElementById("bs-peer-select");
const bsChallengeBtn = document.getElementById("bs-challenge-btn");
const bsInvitesList = document.getElementById("bs-invites-list");

let battlesUnsubscribe = null;
let allBattles = {};
let currentBattleId = null;
let draftFleet = [];

export function updateBattlePeerSelect() {
  const { currentUser, allUsers, userDmsMap } = getState();
  if (!bsPeerSelect || !currentUser) return;
  const prevVal = bsPeerSelect.value;
  const peers = new Map();

  Object.values(userDmsMap).forEach((dm) => {
    if (dm && dm.peerUid && dm.peerUid !== currentUser.uid) {
      peers.set(dm.peerUid, dm.peerNick || "Собеседник");
    }
  });

  Object.entries(allUsers).forEach(([key, val]) => {
    const obj = val && typeof val === "object" ? val : {};
    const uid = obj.uid || key;
    if (uid && uid !== currentUser.uid && !peers.has(uid)) {
      peers.set(uid, obj.nick || (obj.email ? obj.email.split("@")[0] : "Хомяк"));
    }
  });

  bsPeerSelect.innerHTML = `<option value="">Выберите контакт...</option>`;
  peers.forEach((nick, uid) => {
    const opt = document.createElement("option");
    opt.value = uid;
    opt.textContent = nick;
    bsPeerSelect.appendChild(opt);
  });

  if (prevVal && peers.has(prevVal)) {
    bsPeerSelect.value = prevVal;
  }
}

function generateRandomFleet() {
  const sizes = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
  const grid = Array.from({ length: 10 }, () => Array(10).fill(0));
  const ships = [];

  for (const size of sizes) {
    let placed = false;
    let attempts = 0;
    while (!placed && attempts < 300) {
      attempts++;
      const horiz = Math.random() < 0.5;
      const r = Math.floor(Math.random() * (horiz ? 10 : 11 - size));
      const c = Math.floor(Math.random() * (horiz ? 11 - size : 10));

      let valid = true;
      const cells = [];
      for (let i = 0; i < size; i++) {
        const nr = r + (horiz ? 0 : i);
        const nc = c + (horiz ? i : 0);
        cells.push(`${nr},${nc}`);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const cr = nr + dr;
            const cc = nc + dc;
            if (cr >= 0 && cr < 10 && cc >= 0 && cc < 10 && grid[cr][cc] !== 0) {
              valid = false;
            }
          }
        }
      }

      if (valid) {
        cells.forEach((key) => {
          const [rr, cc] = key.split(",").map(Number);
          grid[rr][cc] = 1;
        });
        ships.push({ cells, sunk: false });
        placed = true;
      }
    }
  }
  return ships;
}

export function listenBattles() {
  const { currentUser } = getState();
  if (!currentUser) return;
  if (battlesUnsubscribe) {
    battlesUnsubscribe();
    battlesUnsubscribe = null;
  }
  battlesUnsubscribe = onValue(
    ref(db, "battles"),
    (snap) => {
      const me = getState().currentUser;
      if (!me) return;
      const raw = snap.val() || {};
      const mine = {};
      Object.entries(raw).forEach(([id, b]) => {
        if (b && (b.p1 === me.uid || b.p2 === me.uid || id.includes(me.uid))) {
          mine[id] = b;
        }
      });
      allBattles = mine;

      if (currentBattleId && !allBattles[currentBattleId]) {
        currentBattleId = null;
      }
      if (!currentBattleId) {
        const activeEntry = Object.entries(allBattles).find(
          ([, b]) =>
            b.status === "placing" ||
            b.status === "playing" ||
            (b.status === "pending" && b.challenger === me.uid)
        );
        if (activeEntry) {
          currentBattleId = activeEntry[0];
        }
      }

      renderBattleshipUI();
      rerenderMessages();
    },
    (err) => {
      showDbWarning("Нет доступа к ветке battles в Firebase Rules: " + err.message);
    }
  );
}

function cleanupBattlesOnLogout() {
  if (battlesUnsubscribe) {
    battlesUnsubscribe();
    battlesUnsubscribe = null;
  }
  allBattles = {};
  currentBattleId = null;
  draftFleet = [];
}

async function acceptBattleInvite(battleId) {
  const { currentUser } = getState();
  if (!currentUser) return;
  try {
    await update(ref(db, `battles/${battleId}`), {
      status: "placing",
      updatedAt: Date.now()
    });
    currentBattleId = battleId;
    draftFleet = generateRandomFleet();
    document.body.classList.remove("mobile-chat-open");
    switchSidebarTab("other");
    switchGameTab("battleship");
  } catch (err) {
    showDbWarning("Не удалось принять вызов: " + err.message);
  }
}

export function buildChatBattleCard(battleId, isOwn) {
  const { currentUser } = getState();
  const card = document.createElement("div");
  card.className = "battle-chat-card";

  const battle = allBattles[battleId];
  const title = document.createElement("div");
  title.className = "battle-chat-title";
  title.textContent = "🚢 Вызов в Морской бой";
  card.appendChild(title);

  const desc = document.createElement("div");
  desc.style.fontSize = "13px";

  const actions = document.createElement("div");
  actions.className = "battle-chat-btns";

  if (!battle || !currentUser) {
    desc.textContent = "Вызов отменён или партия завершена.";
    card.appendChild(desc);
    return card;
  }

  if (battle.status === "pending") {
    if (isOwn || battle.challenger === currentUser.uid) {
      desc.textContent = "Ожидаем подтверждения от соперника...";
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "btn-secondary";
      cancelBtn.style.padding = "6px 10px";
      cancelBtn.style.fontSize = "12px";
      cancelBtn.textContent = "Отменить вызов";
      cancelBtn.addEventListener("click", () => remove(ref(db, `battles/${battleId}`)));
      actions.appendChild(cancelBtn);
    } else {
      desc.textContent = "Собеседник приглашает вас сыграть!";
      const acceptBtn = document.createElement("button");
      acceptBtn.className = "btn-primary";
      acceptBtn.style.marginTop = "0";
      acceptBtn.style.padding = "6px 10px";
      acceptBtn.style.fontSize = "12px";
      acceptBtn.textContent = "⚔️ Принять бой";
      acceptBtn.addEventListener("click", async () => {
        await acceptBattleInvite(battleId);
      });

      const declineBtn = document.createElement("button");
      declineBtn.className = "btn-secondary";
      declineBtn.style.padding = "6px 10px";
      declineBtn.style.fontSize = "12px";
      declineBtn.textContent = "✕";
      declineBtn.addEventListener("click", () => remove(ref(db, `battles/${battleId}`)));

      actions.appendChild(acceptBtn);
      actions.appendChild(declineBtn);
    }
  } else if (battle.status === "placing" || battle.status === "playing") {
    desc.textContent = battle.status === "placing" ? "Идёт расстановка флота!" : "Бой уже идёт!";
    const openBtn = document.createElement("button");
    openBtn.className = "btn-primary";
    openBtn.style.marginTop = "0";
    openBtn.style.padding = "6px 10px";
    openBtn.style.fontSize = "12px";
    openBtn.textContent = "🎯 Открыть поле боя";
    openBtn.addEventListener("click", () => {
      currentBattleId = battleId;
      document.body.classList.remove("mobile-chat-open");
      switchSidebarTab("other");
      switchGameTab("battleship");
    });
    actions.appendChild(openBtn);
  } else if (battle.status === "finished") {
    const won = battle.winner === currentUser.uid;
    desc.textContent = won ? "🏆 Вы победили в этой партии!" : "💥 Партия завершена.";
  }

  card.appendChild(desc);
  if (actions.children.length > 0) {
    card.appendChild(actions);
  }
  return card;
}

if (bsChallengeBtn) {
  bsChallengeBtn.addEventListener("click", async () => {
    const { currentUser, allUsers } = getState();
    const peerUid = bsPeerSelect.value;
    if (!peerUid || !currentUser) return;

    const battleId = getDmId(currentUser.uid, peerUid);
    const myNick =
      currentUser.displayName ||
      (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");
    const peerProfile = allUsers[peerUid] || {};
    const peerNick =
      peerProfile.nick || bsPeerSelect.options[bsPeerSelect.selectedIndex]?.text || "Собеседник";

    try {
      await set(ref(db, `battles/${battleId}`), {
        battleId,
        p1: currentUser.uid,
        p2: peerUid,
        p1Nick: myNick,
        p2Nick: peerNick,
        challenger: currentUser.uid,
        status: "pending",
        turn: currentUser.uid,
        boards: {},
        updatedAt: Date.now()
      });

      await set(ref(db, `userDms/${currentUser.uid}/${battleId}`), {
        dmId: battleId,
        peerUid,
        peerNick,
        updatedAt: Date.now()
      });
      await set(ref(db, `userDms/${peerUid}/${battleId}`), {
        dmId: battleId,
        peerUid: currentUser.uid,
        peerNick: myNick,
        updatedAt: Date.now()
      });

      await push(ref(db, `dms/${battleId}/messages`), {
        uid: currentUser.uid,
        author: myNick,
        text: "🚢 Вызов в Морской бой!",
        battleInvite: true,
        battleId,
        ts: Date.now()
      });

      currentBattleId = battleId;
      draftFleet = generateRandomFleet();
      renderBattleshipUI();
    } catch (err) {
      showDbWarning("Ошибка создания вызова: " + err.message);
    }
  });
}

document.getElementById("bs-cancel-btn")?.addEventListener("click", async () => {
  if (!currentBattleId) return;
  const id = currentBattleId;
  currentBattleId = null;
  await remove(ref(db, `battles/${id}`));
});

document.getElementById("bs-random-btn")?.addEventListener("click", () => {
  draftFleet = generateRandomFleet();
  renderSetupGrid();
});

document.getElementById("bs-ready-btn")?.addEventListener("click", async () => {
  const { currentUser } = getState();
  if (!currentBattleId || !currentUser) return;
  const battle = allBattles[currentBattleId];
  if (!battle) return;

  if (!draftFleet || draftFleet.length === 0) {
    draftFleet = generateRandomFleet();
  }

  const peerUid = battle.p1 === currentUser.uid ? battle.p2 : battle.p1;
  const myBoard = {
    ready: true,
    ships: draftFleet,
    hits: [],
    misses: []
  };

  try {
    await update(ref(db, `battles/${currentBattleId}/boards/${currentUser.uid}`), myBoard);
    const peerReady = battle.boards && battle.boards[peerUid] && battle.boards[peerUid].ready;
    if (peerReady) {
      await update(ref(db, `battles/${currentBattleId}`), {
        status: "playing",
        turn: battle.challenger || battle.p1
      });
    }
  } catch (err) {
    showDbWarning("Ошибка сохранения расстановки: " + err.message);
  }
});

document.getElementById("bs-leave-btn")?.addEventListener("click", async () => {
  if (!currentBattleId) return;
  const id = currentBattleId;
  currentBattleId = null;
  await remove(ref(db, `battles/${id}`));
  renderBattleshipUI();
});

function renderSetupGrid() {
  const gridEl = document.getElementById("bs-setup-grid");
  if (!gridEl) return;
  gridEl.innerHTML = "";
  const shipCells = new Set();
  draftFleet.forEach((s) => s.cells.forEach((c) => shipCells.add(c)));

  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell" + (shipCells.has(key) ? " ship" : "");
      gridEl.appendChild(cell);
    }
  }
}

async function handleEnemyShot(r, c) {
  const { currentUser } = getState();
  if (!currentBattleId || !currentUser) return;
  const battle = allBattles[currentBattleId];
  if (!battle || battle.status !== "playing" || battle.turn !== currentUser.uid) return;

  const peerUid = battle.p1 === currentUser.uid ? battle.p2 : battle.p1;
  const enemyBoard = (battle.boards && battle.boards[peerUid]) || {};
  const hits = new Set(enemyBoard.hits || []);
  const misses = new Set(enemyBoard.misses || []);
  const key = `${r},${c}`;

  if (hits.has(key) || misses.has(key)) return;

  const ships = (enemyBoard.ships || []).map((s) => ({
    cells: [...(s.cells || [])],
    sunk: Boolean(s.sunk)
  }));

  let hitShip = null;
  for (const s of ships) {
    if (s.cells.includes(key)) {
      hitShip = s;
      break;
    }
  }

  let nextTurn = peerUid;
  let newStatus = "playing";
  let winner = null;

  if (hitShip) {
    hits.add(key);
    nextTurn = currentUser.uid;
    if (hitShip.cells.every((cellKey) => hits.has(cellKey))) {
      hitShip.sunk = true;
      hitShip.cells.forEach((cellKey) => {
        const [sr, sc] = cellKey.split(",").map(Number);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = sr + dr;
            const nc = sc + dc;
            const nKey = `${nr},${nc}`;
            if (nr >= 0 && nr < 10 && nc >= 0 && nc < 10 && !hits.has(nKey)) {
              misses.add(nKey);
            }
          }
        }
      });
    }
    if (ships.every((s) => s.sunk)) {
      newStatus = "finished";
      winner = currentUser.uid;
    }
  } else {
    misses.add(key);
  }

  const updates = {};
  updates[`battles/${currentBattleId}/boards/${peerUid}/hits`] = Array.from(hits);
  updates[`battles/${currentBattleId}/boards/${peerUid}/misses`] = Array.from(misses);
  updates[`battles/${currentBattleId}/boards/${peerUid}/ships`] = ships;
  updates[`battles/${currentBattleId}/turn`] = nextTurn;
  updates[`battles/${currentBattleId}/status`] = newStatus;
  if (winner) {
    updates[`battles/${currentBattleId}/winner`] = winner;
  }

  try {
    await update(ref(db), updates);
  } catch (err) {
    showDbWarning("Ошибка хода: " + err.message);
  }
}

export function renderBattleshipUI() {
  const { currentUser } = getState();
  const lobbyEl = document.getElementById("bs-lobby");
  const waitingEl = document.getElementById("bs-waiting");
  const setupEl = document.getElementById("bs-setup");
  const playEl = document.getElementById("bs-play");
  const leaveBtn = document.getElementById("bs-leave-btn");
  if (!lobbyEl || !currentUser) return;

  lobbyEl.classList.add("hidden");
  waitingEl.classList.add("hidden");
  setupEl.classList.add("hidden");
  playEl.classList.add("hidden");

  const battle = currentBattleId ? allBattles[currentBattleId] : null;
  if (leaveBtn) {
    leaveBtn.classList.toggle("hidden", !battle);
  }

  if (!battle) {
    lobbyEl.classList.remove("hidden");
    renderLobbyInvites();
    return;
  }

  const peerUid = battle.p1 === currentUser.uid ? battle.p2 : battle.p1;
  const peerNick = battle.p1 === currentUser.uid ? battle.p2Nick : battle.p1Nick;

  if (battle.status === "pending") {
    if (battle.challenger === currentUser.uid) {
      waitingEl.classList.remove("hidden");
      const waitText = document.getElementById("bs-waiting-text");
      if (waitText) {
        waitText.textContent = `Ждём ответа от ${peerNick || "соперника"}...`;
      }
    } else {
      lobbyEl.classList.remove("hidden");
      renderLobbyInvites();
    }
    return;
  }

  if (battle.status === "placing") {
    setupEl.classList.remove("hidden");
    if (!draftFleet || draftFleet.length === 0) {
      draftFleet = generateRandomFleet();
    }
    renderSetupGrid();
    const myBoard = battle.boards && battle.boards[currentUser.uid];
    const readyBtn = document.getElementById("bs-ready-btn");
    const randomBtn = document.getElementById("bs-random-btn");
    const setupStatus = document.getElementById("bs-setup-status");
    if (myBoard && myBoard.ready) {
      if (readyBtn) readyBtn.disabled = true;
      if (randomBtn) randomBtn.disabled = true;
      if (setupStatus) setupStatus.textContent = `Вы готовы! Ожидаем ${peerNick || "соперника"}...`;
    } else {
      if (readyBtn) readyBtn.disabled = false;
      if (randomBtn) randomBtn.disabled = false;
      if (setupStatus) setupStatus.textContent = "Расставьте корабли и нажмите «Готов»";
    }
    return;
  }

  if (battle.status === "playing" || battle.status === "finished") {
    playEl.classList.remove("hidden");
    const banner = document.getElementById("bs-turn-banner");
    const isMyTurn = battle.status === "playing" && battle.turn === currentUser.uid;

    if (banner) {
      banner.classList.remove("my-turn", "win");
      if (battle.status === "finished") {
        const won = battle.winner === currentUser.uid;
        banner.textContent = won
          ? "🏆 Победа! Флот соперника потоплен!"
          : "💥 Поражение! Ваш флот уничтожен.";
        if (won) banner.classList.add("win");
      } else if (isMyTurn) {
        banner.textContent = `🎯 Ваш ход! Стреляйте по полю (${peerNick || "соперник"})`;
        banner.classList.add("my-turn");
      } else {
        banner.textContent = `⏳ Ход соперника (${peerNick || "соперник"})...`;
      }
    }

    const myBoard = (battle.boards && battle.boards[currentUser.uid]) || {};
    const enemyBoard = (battle.boards && battle.boards[peerUid]) || {};

    const enemyGrid = document.getElementById("bs-enemy-grid");
    if (enemyGrid) {
      enemyGrid.innerHTML = "";
      const eHits = new Set(enemyBoard.hits || []);
      const eMisses = new Set(enemyBoard.misses || []);
      const eSunk = new Set();
      (enemyBoard.ships || []).forEach((s) => {
        if (s.sunk) (s.cells || []).forEach((k) => eSunk.add(k));
      });

      for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 10; c++) {
          const key = `${r},${c}`;
          const cell = document.createElement("div");
          cell.className = "bs-cell";
          if (eSunk.has(key)) cell.classList.add("sunk");
          else if (eHits.has(key)) cell.classList.add("hit");
          else if (eMisses.has(key)) cell.classList.add("miss");
          else if (isMyTurn) {
            cell.addEventListener("click", () => handleEnemyShot(r, c));
          }
          enemyGrid.appendChild(cell);
        }
      }
    }

    const ownGrid = document.getElementById("bs-own-grid");
    if (ownGrid) {
      ownGrid.innerHTML = "";
      const mShips = new Set();
      (myBoard.ships || []).forEach((s) => (s.cells || []).forEach((k) => mShips.add(k)));
      const mHits = new Set(myBoard.hits || []);
      const mMisses = new Set(myBoard.misses || []);

      for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 10; c++) {
          const key = `${r},${c}`;
          const cell = document.createElement("div");
          cell.className = "bs-cell";
          if (mHits.has(key)) cell.classList.add("hit");
          else if (mShips.has(key)) cell.classList.add("ship");
          else if (mMisses.has(key)) cell.classList.add("miss");
          ownGrid.appendChild(cell);
        }
      }
    }
  }
}

function renderLobbyInvites() {
  const { currentUser } = getState();
  if (!bsInvitesList || !currentUser) return;
  bsInvitesList.innerHTML = "";

  const incoming = Object.entries(allBattles).filter(
    ([, b]) => b && b.status === "pending" && b.challenger !== currentUser.uid
  );

  incoming.forEach(([id, b]) => {
    const senderNick = b.p1 === b.challenger ? b.p1Nick : b.p2Nick;
    const item = document.createElement("div");
    item.className = "bs-invite-item";
    item.innerHTML = `
      <span>⚔️ <b>${escapeHtml(senderNick || "Друг")}</b> вызывает вас на бой!</span>
      <div class="bs-invite-actions">
        <button type="button" class="bs-accept-btn">Принять</button>
        <button type="button" class="bs-decline-btn">✕</button>
      </div>
    `;
    item.querySelector(".bs-accept-btn").addEventListener("click", () => acceptBattleInvite(id));
    item.querySelector(".bs-decline-btn").addEventListener("click", () => remove(ref(db, `battles/${id}`)));
    bsInvitesList.appendChild(item);
  });
}

// ==========================================
// ФРУКТОВЫЙ СИНТЕЗ
// ==========================================

const canvas = document.getElementById("fruit-canvas");
const ctx = canvas ? canvas.getContext("2d") : null;
const FRUITS = [
  { r: 14, color: "#6366f1", emoji: "🫐", score: 2 },
  { r: 20, color: "#ef4444", emoji: "🍓", score: 4 },
  { r: 26, color: "#f97316", emoji: "🍊", score: 8 },
  { r: 33, color: "#eab308", emoji: "🍋", score: 16 },
  { r: 41, color: "#22c55e", emoji: "🍏", score: 32 },
  { r: 50, color: "#ec4899", emoji: "🍑", score: 64 },
  { r: 60, color: "#15803d", emoji: "🍉", score: 128 }
];

let balls = [];
let score = 0;
let dropX = canvas ? canvas.width / 2 : 160;
let currentFruitIdx = 0;
let nextFruitIdx = 1;
let canDrop = true;
let gameLoopRunning = false;
let isGameOver = false;
let overflowTimer = 0;

let lastTimestamp = 0;
let accumulator = 0;
const FIXED_STEP = 1 / 60;

function resetFruitGame() {
  balls = [];
  score = 0;
  isGameOver = false;
  overflowTimer = 0;
  canDrop = true;
  currentFruitIdx = Math.floor(Math.random() * 3);
  nextFruitIdx = Math.floor(Math.random() * 3);
  const scoreEl = document.getElementById("game-score");
  const nextEl = document.getElementById("next-fruit-label");
  if (scoreEl) scoreEl.textContent = "0";
  if (nextEl) nextEl.textContent = FRUITS[nextFruitIdx].emoji;
}

document.getElementById("restart-game-btn")?.addEventListener("click", resetFruitGame);

function spawnBall(x, y, idx) {
  if (!canvas) return;
  const f = FRUITS[idx];
  const clampedX = Math.max(f.r + 4, Math.min(canvas.width - f.r - 4, x));
  balls.push({
    x: clampedX,
    y,
    vx: 0,
    vy: 0,
    r: f.r,
    idx,
    spawnTime: performance.now()
  });
}

function updateDropPos(clientX) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  const scaleX = canvas.width / rect.width;
  const rawX = (clientX - rect.left) * scaleX;
  const r = FRUITS[currentFruitIdx].r;
  dropX = Math.max(r + 6, Math.min(canvas.width - r - 6, rawX));
}

function releaseFruit() {
  if (!canDrop || isGameOver) return;
  canDrop = false;
  spawnBall(dropX, 38, currentFruitIdx);
  currentFruitIdx = nextFruitIdx;
  nextFruitIdx = Math.floor(Math.random() * 3);
  const nextEl = document.getElementById("next-fruit-label");
  if (nextEl) nextEl.textContent = FRUITS[nextFruitIdx].emoji;
  setTimeout(() => {
    canDrop = true;
  }, 380);
}

if (canvas) {
  canvas.addEventListener("mousemove", (e) => updateDropPos(e.clientX));
  canvas.addEventListener("click", (e) => {
    updateDropPos(e.clientX);
    releaseFruit();
  });

  canvas.addEventListener(
    "touchmove",
    (e) => {
      e.preventDefault();
      if (e.touches && e.touches[0]) updateDropPos(e.touches[0].clientX);
    },
    { passive: false }
  );

  canvas.addEventListener("touchend", (e) => {
    e.preventDefault();
    releaseFruit();
  });
}

export function startFruitGame() {
  if (!canvas || !ctx || gameLoopRunning) return;
  gameLoopRunning = true;
  resetFruitGame();
  lastTimestamp = performance.now();
  requestAnimationFrame(stepFruitGame);
}

function updatePhysicsTick() {
  if (isGameOver || !canvas) return;

  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    b.vy += 0.45;
    b.x += b.vx;
    b.y += b.vy;
    b.vx *= 0.96;
    b.vy *= 0.99;

    if (b.x - b.r < 0) {
      b.x = b.r;
      b.vx = Math.abs(b.vx) * 0.2;
    }
    if (b.x + b.r > canvas.width) {
      b.x = canvas.width - b.r;
      b.vx = -Math.abs(b.vx) * 0.2;
    }
    if (b.y + b.r > canvas.height) {
      b.y = canvas.height - b.r;
      b.vy = -Math.abs(b.vy) * 0.12;
      if (Math.abs(b.vy) < 0.3) b.vy = 0;
      b.vx *= 0.85;
    }
  }

  const toRemove = new Set();
  const toAdd = [];

  for (let i = 0; i < balls.length; i++) {
    if (toRemove.has(i)) continue;
    for (let j = i + 1; j < balls.length; j++) {
      if (toRemove.has(j)) continue;
      const a = balls[i];
      const b = balls[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);

      if (dist < a.r + b.r + 1 && a.idx === b.idx && a.idx < FRUITS.length - 1) {
        toRemove.add(i);
        toRemove.add(j);
        const nextIdx = a.idx + 1;
        score += FRUITS[nextIdx].score;
        const scoreEl = document.getElementById("game-score");
        if (scoreEl) scoreEl.textContent = String(score);
        toAdd.push({
          x: (a.x + b.x) / 2,
          y: (a.y + b.y) / 2,
          vx: (a.vx + b.vx) * 0.25,
          vy: -1.2,
          r: FRUITS[nextIdx].r,
          idx: nextIdx,
          spawnTime: performance.now()
        });
        break;
      }
    }
  }

  if (toRemove.size > 0) {
    balls = balls.filter((_, idx) => !toRemove.has(idx)).concat(toAdd);
  }

  for (let iter = 0; iter < 10; iter++) {
    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) {
        const a = balls[i];
        const b = balls[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;

        if (dist < minDist) {
          const nx = dist > 0.0001 ? dx / dist : 0;
          const ny = dist > 0.0001 ? dy / dist : -1;
          const overlap = (minDist - dist) * 0.85;

          const massA = a.r * a.r;
          const massB = b.r * b.r;
          const totalMass = massA + massB;
          const ratioA = massB / totalMass;
          const ratioB = massA / totalMass;

          a.x -= nx * overlap * ratioA;
          a.y -= ny * overlap * ratioA;
          b.x += nx * overlap * ratioB;
          b.y += ny * overlap * ratioB;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const velAlongNormal = rvx * nx + rvy * ny;
          if (velAlongNormal < 0) {
            const restitution = 0.12;
            const impulse = -(1 + restitution) * velAlongNormal;
            a.vx -= impulse * nx * ratioA;
            a.vy -= impulse * ny * ratioA;
            b.vx += impulse * nx * ratioB;
            b.vy += impulse * ny * ratioB;
          }
        }
      }
    }

    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.x - b.r < 0) b.x = b.r;
      if (b.x + b.r > canvas.width) b.x = canvas.width - b.r;
      if (b.y + b.r > canvas.height) b.y = canvas.height - b.r;
    }
  }

  const now = performance.now();
  const hasOverflow = balls.some((b) => now - b.spawnTime > 1200 && b.y - b.r < 68);
  if (hasOverflow) {
    overflowTimer += FIXED_STEP;
    if (overflowTimer >= 1.5) {
      isGameOver = true;
    }
  } else {
    overflowTimer = Math.max(0, overflowTimer - FIXED_STEP * 2);
  }
}

function stepFruitGame(timestamp) {
  if (!canvas || !ctx) return;
  const frameTime = Math.min((timestamp - lastTimestamp) / 1000, 0.1);
  lastTimestamp = timestamp;
  accumulator += frameTime;

  while (accumulator >= FIXED_STEP) {
    updatePhysicsTick();
    accumulator -= FIXED_STEP;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = overflowTimer > 0 ? "#dc2626" : "#fed7aa";
  ctx.lineWidth = overflowTimer > 0 ? 2 : 1;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(0, 68);
  ctx.lineTo(canvas.width, 68);
  ctx.stroke();
  ctx.setLineDash([]);

  if (canDrop && !isGameOver) {
    const preview = FRUITS[currentFruitIdx];
    ctx.beginPath();
    ctx.arc(dropX, 34, preview.r, 0, Math.PI * 2);
    ctx.fillStyle = preview.color;
    ctx.fill();
    ctx.font = `${Math.floor(preview.r * 1.1)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(preview.emoji, dropX, 35);
  }

  for (const b of balls) {
    const f = FRUITS[b.idx];
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fillStyle = f.color;
    ctx.fill();
    ctx.font = `${Math.floor(b.r * 1.1)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(f.emoji, b.x, b.y + 1);
  }

  if (isGameOver) {
    ctx.fillStyle = "rgba(67, 20, 7, 0.72)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 22px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Игра окончена!", canvas.width / 2, canvas.height / 2 - 16);
    ctx.font = "15px sans-serif";
    ctx.fillText(`Счёт: ${score} • Жми «Заново»`, canvas.width / 2, canvas.height / 2 + 16);
  }

  requestAnimationFrame(stepFruitGame);
}

// ==========================================
// РУССКИЕ ШАШКИ (CHECKERS) И КНОПОЧНОЕ МЕНЮ ИГР
// ==========================================

let activeGameTab = "battleship";
let checkersBoard = [];
let checkersTurn = "w"; // "w" - белые (игрок снизу), "b" - чёрные (бот сверху)
let checkersSelected = null;
let checkersChainPiece = null; // {r, c} если идёт серийное взятие
let checkersWinner = null;
let botMoveTimer = null;

function initCheckersBoard() {
  const b = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if ((r + c) % 2 === 1) {
        if (r < 3) b[r][c] = { color: "b", king: false };
        else if (r > 4) b[r][c] = { color: "w", king: false };
      }
    }
  }
  return b;
}

function resetCheckersGame() {
  if (botMoveTimer) {
    clearTimeout(botMoveTimer);
    botMoveTimer = null;
  }
  checkersBoard = initCheckersBoard();
  checkersTurn = "w";
  checkersSelected = null;
  checkersChainPiece = null;
  checkersWinner = null;
  renderCheckersUI();
}

function inBounds(r, c) {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

function getPieceCaptures(board, r, c) {
  const p = board[r][c];
  if (!p) return [];
  const enemy = p.color === "w" ? "b" : "w";
  const dirs = [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1]
  ];
  const moves = [];

  if (!p.king) {
    for (const [dr, dc] of dirs) {
      const mr = r + dr;
      const mc = c + dc;
      const lr = r + dr * 2;
      const lc = c + dc * 2;
      if (
        inBounds(lr, lc) &&
        board[mr][mc] &&
        board[mr][mc].color === enemy &&
        !board[lr][lc]
      ) {
        moves.push({
          fromR: r,
          fromC: c,
          toR: lr,
          toC: lc,
          capR: mr,
          capC: mc
        });
      }
    }
  } else {
    for (const [dr, dc] of dirs) {
      let step = 1;
      let enemyPos = null;
      while (inBounds(r + dr * step, c + dc * step)) {
        const cr = r + dr * step;
        const cc = c + dc * step;
        const cell = board[cr][cc];
        if (!enemyPos) {
          if (!cell) {
            step++;
            continue;
          }
          if (cell.color === p.color) break;
          if (cell.color === enemy) {
            enemyPos = { r: cr, c: cc };
            step++;
            continue;
          }
        } else {
          if (!cell) {
            moves.push({
              fromR: r,
              fromC: c,
              toR: cr,
              toC: cc,
              capR: enemyPos.r,
              capC: enemyPos.c
            });
            step++;
          } else {
            break;
          }
        }
      }
    }
  }
  return moves;
}

function getPieceSimpleMoves(board, r, c) {
  const p = board[r][c];
  if (!p) return [];
  const moves = [];

  if (!p.king) {
    const forward = p.color === "w" ? -1 : 1;
    for (const dc of [-1, 1]) {
      const nr = r + forward;
      const nc = c + dc;
      if (inBounds(nr, nc) && !board[nr][nc]) {
        moves.push({ fromR: r, fromC: c, toR: nr, toC: nc, capR: null, capC: null });
      }
    }
  } else {
    const dirs = [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1]
    ];
    for (const [dr, dc] of dirs) {
      let step = 1;
      while (inBounds(r + dr * step, c + dc * step)) {
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (!board[nr][nc]) {
          moves.push({ fromR: r, fromC: c, toR: nr, toC: nc, capR: null, capC: null });
          step++;
        } else {
          break;
        }
      }
    }
  }
  return moves;
}

function getAllLegalMoves(board, color, chainPiece = null) {
  if (chainPiece) {
    return getPieceCaptures(board, chainPiece.r, chainPiece.c);
  }
  const captures = [];
  const simples = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r][c] && board[r][c].color === color) {
        captures.push(...getPieceCaptures(board, r, c));
        simples.push(...getPieceSimpleMoves(board, r, c));
      }
    }
  }
  return captures.length > 0 ? captures : simples;
}

function applyCheckersMove(move) {
  const p = checkersBoard[move.fromR][move.fromC];
  if (!p) return;

  checkersBoard[move.fromR][move.fromC] = null;
  if (move.capR !== null && move.capC !== null) {
    checkersBoard[move.capR][move.capC] = null;
  }

  let promoted = false;
  if (!p.king) {
    if ((p.color === "w" && move.toR === 0) || (p.color === "b" && move.toR === 7)) {
      p.king = true;
      promoted = true;
    }
  }
  checkersBoard[move.toR][move.toC] = p;

  // Проверяем серийное взятие
  if (move.capR !== null) {
    const moreCaps = getPieceCaptures(checkersBoard, move.toR, move.toC);
    if (moreCaps.length > 0) {
      checkersChainPiece = { r: move.toR, c: move.toC };
      checkersSelected = { r: move.toR, c: move.toC };
      renderCheckersUI();
      if (checkersTurn === "b") {
        botMoveTimer = setTimeout(makeBotCheckersMove, 380);
      }
      return;
    }
  }

  // Передача хода
  checkersChainPiece = null;
  checkersSelected = null;
  checkersTurn = checkersTurn === "w" ? "b" : "w";

  const nextMoves = getAllLegalMoves(checkersBoard, checkersTurn);
  if (nextMoves.length === 0) {
    checkersWinner = checkersTurn === "w" ? "b" : "w";
  }

  renderCheckersUI();

  if (!checkersWinner && checkersTurn === "b") {
    botMoveTimer = setTimeout(makeBotCheckersMove, 420);
  }
}

function makeBotCheckersMove() {
  if (checkersWinner || checkersTurn !== "b") return;
  const moves = getAllLegalMoves(checkersBoard, "b", checkersChainPiece);
  if (moves.length === 0) {
    checkersWinner = "w";
    renderCheckersUI();
    return;
  }
  // Приоритет: превращение в дамку или безопасный ход
  const scored = moves.map((m) => {
    let w = Math.random() * 2;
    if (m.capR !== null) w += 10;
    if (m.toR === 7) w += 6;
    if (m.toC >= 2 && m.toC <= 5) w += 1.5;
    return { m, w };
  });
  scored.sort((a, b) => b.w - a.w);
  applyCheckersMove(scored[0].m);
}

function handleCheckersCellClick(r, c) {
  if (checkersWinner || checkersTurn !== "w") return;

  const legalMoves = getAllLegalMoves(checkersBoard, "w", checkersChainPiece);

  // Если кликнули по подсвеченному допустимому ходу выбранной шашки
  if (checkersSelected) {
    const chosen = legalMoves.find(
      (m) =>
        m.fromR === checkersSelected.r &&
        m.fromC === checkersSelected.c &&
        m.toR === r &&
        m.toC === c
    );
    if (chosen) {
      applyCheckersMove(chosen);
      return;
    }
  }

  // Выбор своей шашки (если не заблокирована серийным взятием)
  if (!checkersChainPiece && checkersBoard[r][c] && checkersBoard[r][c].color === "w") {
    const canMove = legalMoves.some((m) => m.fromR === r && m.fromC === c);
    if (canMove) {
      checkersSelected = { r, c };
      renderCheckersUI();
    }
  }
}

function renderCheckersUI() {
  const boardEl = document.getElementById("ck-board");
  const statusEl = document.getElementById("ck-status");
  if (!boardEl || !statusEl) return;

  if (!checkersBoard || checkersBoard.length === 0) {
    checkersBoard = initCheckersBoard();
  }

  if (checkersWinner) {
    statusEl.textContent =
      checkersWinner === "w" ? "🏆 Победа! Вы обыграли бота!" : "💥 Поражение! Бот победил.";
    statusEl.style.background = checkersWinner === "w" ? "#dcfce7" : "#fee2e2";
    statusEl.style.color = checkersWinner === "w" ? "#166534" : "#991b1b";
  } else if (checkersTurn === "w") {
    const hasMandatoryCap = getAllLegalMoves(checkersBoard, "w", checkersChainPiece).some(
      (m) => m.capR !== null
    );
    statusEl.textContent = checkersChainPiece
      ? "⚔️ Продолжайте серию взятий!"
      : hasMandatoryCap
      ? "🎯 Ваш ход (обязательное взятие)"
      : "⚪ Ваш ход (белые)";
    statusEl.style.background = "#fef3c7";
    statusEl.style.color = "#92400e";
  } else {
    statusEl.textContent = "🤖 Ход бота (чёрные)...";
    statusEl.style.background = "var(--bg-main)";
    statusEl.style.color = "var(--text-muted)";
  }

  const legalMoves =
    !checkersWinner && checkersTurn === "w"
      ? getAllLegalMoves(checkersBoard, "w", checkersChainPiece)
      : [];

  const movableFrom = new Set(legalMoves.map((m) => `${m.fromR},${m.fromC}`));
  const targetCells = new Set(
    checkersSelected
      ? legalMoves
          .filter((m) => m.fromR === checkersSelected.r && m.fromC === checkersSelected.c)
          .map((m) => `${m.toR},${m.toC}`)
      : []
  );

  boardEl.innerHTML = "";
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const isDark = (r + c) % 2 === 1;
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.style.cssText = [
        "aspect-ratio:1/1",
        "display:flex",
        "align-items:center",
        "justify-content:center",
        "position:relative",
        "user-select:none",
        `background:${isDark ? "#9a5b25" : "#fde68a"}`,
        targetCells.has(key) ? "box-shadow:inset 0 0 0 3px #22c55e;cursor:pointer;" : ""
      ].join(";");

      if (targetCells.has(key)) {
        const dot = document.createElement("div");
        dot.style.cssText =
          "width:12px;height:12px;border-radius:50%;background:#22c55e;opacity:0.85;";
        cell.appendChild(dot);
      }

      const piece = checkersBoard[r][c];
      if (piece) {
        const isSelected =
          checkersSelected && checkersSelected.r === r && checkersSelected.c === c;
        const canPick = movableFrom.has(key);
        const disc = document.createElement("div");
        disc.style.cssText = [
          "width:78%",
          "height:78%",
          "border-radius:50%",
          "display:flex",
          "align-items:center",
          "justify-content:center",
          "font-size:14px",
          "font-weight:bold",
          "transition:transform 0.12s",
          piece.color === "w"
            ? "background:radial-gradient(circle at 35% 35%, #ffffff, #e2e8f0);border:2px solid #94a3b8;color:#0f172a;"
            : "background:radial-gradient(circle at 35% 35%, #475569, #0f172a);border:2px solid #020617;color:#fbbf24;",
          isSelected ? "transform:scale(1.12);box-shadow:0 0 0 3px #f59e0b;" : "",
          canPick ? "cursor:pointer;" : ""
        ].join(";");
        if (piece.king) disc.textContent = "👑";
        cell.appendChild(disc);
      }

      cell.addEventListener("click", () => handleCheckersCellClick(r, c));
      boardEl.appendChild(cell);
    }
  }
}

function setupGamesMenuUI() {
  const paneOther = document.getElementById("pane-other");
  if (!paneOther || document.getElementById("games-selector-bar")) return;

  // Ищем существующие секции Морского боя и Фруктового синтеза внутри #pane-other
  const bsSection = document.getElementById("bs-lobby")?.closest(".game-card, section, div[id*='bs']") ||
    document.getElementById("bs-lobby")?.parentElement;
  const fruitSection = canvas?.closest(".game-card, section, div[id*='fruit']") ||
    canvas?.parentElement;

  // Создаём панель кнопок выбора игры
  const menuBar = document.createElement("div");
  menuBar.id = "games-selector-bar";
  menuBar.style.cssText = [
    "display:grid",
    "grid-template-columns:repeat(3, 1fr)",
    "gap:6px",
    "margin-bottom:12px",
    "background:var(--bg-main)",
    "padding:4px",
    "border-radius:12px",
    "border:1px solid var(--border)"
  ].join(";");

  const tabs = [
    { id: "battleship", label: "🚢 Бой" },
    { id: "checkers", label: "♟️ Шашки" },
    { id: "fruit", label: "🍉 Синтез" }
  ];

  tabs.forEach((t) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.gameTab = t.id;
    btn.textContent = t.label;
    btn.style.cssText = [
      "padding:8px 6px",
      "border:none",
      "border-radius:9px",
      "font-size:13px",
      "font-weight:600",
      "cursor:pointer",
      "transition:all 0.15s"
    ].join(";");
    btn.addEventListener("click", () => switchGameTab(t.id));
    menuBar.appendChild(btn);
  });

  // Создаём контейнер для Шашек
  const checkersSection = document.createElement("div");
  checkersSection.id = "ck-game-section";
  checkersSection.className = "hidden";
  checkersSection.style.cssText = [
    "background:var(--bg-panel)",
    "border:1px solid var(--border)",
    "border-radius:16px",
    "padding:12px"
  ].join(";");

  checkersSection.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
      <strong style="font-size:15px;">♟️ Русские шашки</strong>
      <button type="button" id="ck-restart-btn" class="btn-secondary" style="padding:5px 10px;font-size:12px;">Заново</button>
    </div>
    <div id="ck-status" style="font-size:13px;font-weight:600;text-align:center;padding:6px 8px;border-radius:8px;margin-bottom:10px;"></div>
    <div id="ck-board" style="display:grid;grid-template-columns:repeat(8, 1fr);width:100%;max-width:320px;margin:0 auto;border:2px solid #78350f;border-radius:6px;overflow:hidden;"></div>
  `;

  paneOther.insertBefore(menuBar, paneOther.firstChild);
  paneOther.appendChild(checkersSection);

  document.getElementById("ck-restart-btn")?.addEventListener("click", resetCheckersGame);

  // Помечаем найденные блоки для переключения
  if (bsSection && bsSection !== paneOther) {
    bsSection.dataset.gamePane = "battleship";
  }
  if (fruitSection && fruitSection !== paneOther && fruitSection !== bsSection) {
    fruitSection.dataset.gamePane = "fruit";
  }
  checkersSection.dataset.gamePane = "checkers";

  switchGameTab(activeGameTab);
}

function switchGameTab(tabId) {
  activeGameTab = tabId;
  const menuBar = document.getElementById("games-selector-bar");
  if (menuBar) {
    menuBar.querySelectorAll("button").forEach((btn) => {
      const isActive = btn.dataset.gameTab === tabId;
      btn.style.background = isActive ? "var(--primary, #f59e0b)" : "transparent";
      btn.style.color = isActive ? "#fff" : "var(--text-main)";
    });
  }

  const paneOther = document.getElementById("pane-other");
  if (paneOther) {
    paneOther.querySelectorAll("[data-game-pane]").forEach((el) => {
      el.classList.toggle("hidden", el.dataset.gamePane !== tabId);
    });
  }

  if (tabId === "battleship") {
    renderBattleshipUI();
  } else if (tabId === "checkers") {
    renderCheckersUI();
  } else if (tabId === "fruit") {
    startFruitGame();
  }
}

setupGamesMenuUI();

registerGamesHooks({
  onLogin: () => {
    listenBattles();
    updateBattlePeerSelect();
  },
  onLogout: cleanupBattlesOnLogout,
  onOpenOtherTab: () => {
    setupGamesMenuUI();
    switchGameTab(activeGameTab);
  },
  onUsersOrDmsUpdated: updateBattlePeerSelect,
  buildChatBattleCard
});
