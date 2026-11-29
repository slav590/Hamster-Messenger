import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  get,
  push,
  update,
  remove,
  onValue,
  off,
  serverTimestamp,
  query,
  limitToLast
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyApHQj80BfjGhcH8l4KyRdkfHLiklLjF0A",
  authDomain: "hamster-messenger.firebaseapp.com",
  databaseURL: "https://hamster-messenger-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "hamster-messenger",
  storageBucket: "hamster-messenger.firebasestorage.app",
  messagingSenderId: "84385095154",
  appId: "1:84385095154:web:9f50c2b48469f8679d4b4a"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

// ==================== GITHUB STICKERS LOADER ====================
const GITHUB_STICKERS_URL = "https://api.github.com/repos/slav590/Hamster-Messenger/contents/stickers";
const STICKERS_CACHE_KEY = "hamster_stickers_cache_v1";
const STICKERS_CACHE_TTL = 10 * 60 * 1000; // 10 минут кэша в localStorage

const FALLBACK_STICKERS = [
  "stickers/1.png",
  "stickers/2.png",
  "stickers/3.png"
];

let loadedStickers = [...FALLBACK_STICKERS];

async function fetchStickersFromGitHub(forceRefresh = false) {
  try {
    if (!forceRefresh) {
      const cachedRaw = localStorage.getItem(STICKERS_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && Array.isArray(cached.items) && cached.items.length > 0 && (Date.now() - cached.ts < STICKERS_CACHE_TTL)) {
          loadedStickers = cached.items;
          renderStickerPicker();
          return loadedStickers;
        }
      }
    }

    const response = await fetch(GITHUB_STICKERS_URL, {
      headers: { "Accept": "application/vnd.github.v3+json" }
    });

    if (!response.ok) {
      throw new Error(`GitHub API HTTP ${response.status}`);
    }

    const files = await response.json();
    if (Array.isArray(files)) {
      const imagePaths = files
        .filter(item => item.type === "file" && /\.(png|jpe?g|webp|gif)$/i.test(item.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(item => `stickers/${item.name}`);

      if (imagePaths.length > 0) {
        loadedStickers = imagePaths;
        localStorage.setItem(STICKERS_CACHE_KEY, JSON.stringify({
          ts: Date.now(),
          items: imagePaths
        }));
      }
    }
  } catch (err) {
    console.warn("Не удалось загрузить стикеры через GitHub API, используется резервный список:", err);
  }
  renderStickerPicker();
  return loadedStickers;
}

// ==================== GLOBAL STATE ====================
let currentUser = null;
let currentProfile = null;
let usersMap = {};
let userDmsMap = {};
let activeChat = null; // { type: 'dm' | 'room', id: string, peerUid?: string, title: string }
let activeMessagesRef = null;
let activeBattleId = null;
let battlesMap = {};
let localSetupShips = [];

// ==================== DOM HELPERS ====================
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getDmId(uid1, uid2) {
  return [uid1, uid2].sort().join("_");
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// ==================== AUTH & PROFILE ====================
const authOverlay = $("auth-overlay");
const appContainer = $("app-container");
const loginForm = $("login-form");
const registerForm = $("register-form");
const authError = $("auth-error");

if ($("show-register")) {
  $("show-register").addEventListener("click", (e) => {
    e.preventDefault();
    loginForm?.classList.add("hidden");
    registerForm?.classList.remove("hidden");
    if (authError) authError.textContent = "";
  });
}

if ($("show-login")) {
  $("show-login").addEventListener("click", (e) => {
    e.preventDefault();
    registerForm?.classList.add("hidden");
    loginForm?.classList.remove("hidden");
    if (authError) authError.textContent = "";
  });
}

if (loginForm) {
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("login-email").value.trim();
    const password = $("login-password").value;
    try {
      if (authError) authError.textContent = "";
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      if (authError) authError.textContent = "Ошибка входа: " + err.message;
    }
  });
}

if (registerForm) {
  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nick = $("reg-nick").value.trim();
    const email = $("reg-email").value.trim();
    const password = $("reg-password").value;
    if (!nick) {
      if (authError) authError.textContent = "Введите никнейм";
      return;
    }
    try {
      if (authError) authError.textContent = "";
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: nick });
      await set(ref(db, `users/${cred.user.uid}`), {
        uid: cred.user.uid,
        nick,
        email,
        online: true,
        createdAt: Date.now()
      });
    } catch (err) {
      if (authError) authError.textContent = "Ошибка регистрации: " + err.message;
    }
  });
}

if ($("logout-btn")) {
  $("logout-btn").addEventListener("click", async () => {
    if (currentUser) {
      await update(ref(db, `users/${currentUser.uid}`), { online: false }).catch(() => {});
    }
    await signOut(auth);
  });
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (!user) {
    authOverlay?.classList.remove("hidden");
    appContainer?.classList.add("hidden");
    return;
  }

  authOverlay?.classList.add("hidden");
  appContainer?.classList.remove("hidden");

  const userRef = ref(db, `users/${user.uid}`);
  const snap = await get(userRef);
  if (!snap.exists()) {
    currentProfile = {
      uid: user.uid,
      nick: user.displayName || user.email.split("@")[0],
      email: user.email,
      online: true
    };
    await set(userRef, currentProfile);
  } else {
    currentProfile = snap.val();
    await update(userRef, { online: true });
  }

  if ($("my-nick")) $("my-nick").textContent = currentProfile.nick || "Хомяк";
  if ($("my-avatar")) $("my-avatar").textContent = (currentProfile.nick || "Х")[0].toUpperCase();

  initDataListeners();
  initBattleship();
  initFruitGame();
  initStickerUI();
  fetchStickersFromGitHub();
});

// ==================== SIDEBAR TABS ====================
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.add("hidden"));
    const pane = $(`pane-${target}`);
    if (pane) pane.classList.remove("hidden");
  });
});

// ==================== USERS, DMS & ROOMS ====================
function initDataListeners() {
  onValue(ref(db, "users"), (snap) => {
    usersMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
  });

  onValue(ref(db, `userDms/${currentUser.uid}`), (snap) => {
    userDmsMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
  });

  onValue(ref(db, "rooms"), (snap) => {
    const rooms = snap.val() || {};
    renderRoomsList(rooms);
  });
}

const searchInput = $("user-search");
if (searchInput) {
  searchInput.addEventListener("input", () => renderUsersAndDms());
}

function renderUsersAndDms() {
  const listEl = $("dm-list");
  if (!listEl) return;
  const queryText = (searchInput?.value || "").trim().toLowerCase();
  listEl.innerHTML = "";

  const peerUids = new Set(Object.keys(userDmsMap));
  if (queryText) {
    Object.keys(usersMap).forEach((uid) => {
      if (uid !== currentUser.uid) {
        const nick = (usersMap[uid].nick || "").toLowerCase();
        if (nick.includes(queryText)) peerUids.add(uid);
      }
    });
  }

  peerUids.forEach((uid) => {
    if (uid === currentUser.uid) return;
    const u = usersMap[uid] || { nick: "Пользователь", online: false };
    const dmInfo = userDmsMap[uid] || {};
    if (queryText && !(u.nick || "").toLowerCase().includes(queryText)) return;

    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
    item.innerHTML = `
      <div class="avatar">${escapeHtml((u.nick || "?")[0].toUpperCase())}</div>
      <div class="chat-item-info">
        <div class="chat-item-top">
          <span class="chat-item-name">${escapeHtml(u.nick || "Без имени")}</span>
          <span class="chat-item-time">${formatTime(dmInfo.updatedAt)}</span>
        </div>
        <div class="chat-item-last">${escapeHtml(dmInfo.lastMessage || (u.online ? "В сети" : "Не в сети"))}</div>
      </div>
    `;
    item.addEventListener("click", () => openDmChat(uid));
    listEl.appendChild(item);
  });
}

function renderRoomsList(rooms) {
  const listEl = $("rooms-list");
  if (!listEl) return;
  listEl.innerHTML = "";
  Object.entries(rooms).forEach(([roomId, room]) => {
    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "room" && activeChat?.id === roomId ? " active" : "");
    item.innerHTML = `
      <div class="avatar">#</div>
      <div class="chat-item-info">
        <div class="chat-item-top">
          <span class="chat-item-name">${escapeHtml(room.name || roomId)}</span>
        </div>
        <div class="chat-item-last">Комната</div>
      </div>
    `;
    item.addEventListener("click", () => openRoomChat(roomId, room.name || roomId));
    listEl.appendChild(item);
  });
}

if ($("create-room-btn")) {
  $("create-room-btn").addEventListener("click", async () => {
    const nameInput = $("new-room-name");
    const name = nameInput?.value.trim();
    if (!name) return;
    const roomId = "room_" + Date.now();
    await set(ref(db, `rooms/${roomId}`), {
      name,
      createdBy: currentUser.uid,
      createdAt: Date.now()
    });
    if (nameInput) nameInput.value = "";
    openRoomChat(roomId, name);
  });
}

// ==================== CHAT VIEW & MESSAGES ====================
function openDmChat(peerUid) {
  const dmId = getDmId(currentUser.uid, peerUid);
  const peer = usersMap[peerUid] || { nick: "Собеседник" };
  activeChat = {
    type: "dm",
    id: dmId,
    peerUid,
    title: peer.nick || "Собеседник"
  };
  showChatView();
  subscribeMessages(ref(db, `dms/${dmId}/messages`));
  renderUsersAndDms();
}

function openRoomChat(roomId, title) {
  activeChat = {
    type: "room",
    id: roomId,
    title
  };
  showChatView();
  subscribeMessages(ref(db, `rooms/${roomId}/messages`));
}

function showChatView() {
  $("empty-state")?.classList.add("hidden");
  $("chat-view")?.classList.remove("hidden");
  if ($("chat-title")) $("chat-title").textContent = activeChat.title;
  if ($("chat-avatar")) $("chat-avatar").textContent = activeChat.title[0].toUpperCase();
  if ($("chat-status")) {
    if (activeChat.type === "dm") {
      const peer = usersMap[activeChat.peerUid];
      $("chat-status").textContent = peer?.online ? "В сети" : "Не в сети";
    } else {
      $("chat-status").textContent = "Общая комната";
    }
  }
}

function subscribeMessages(dbRef) {
  if (activeMessagesRef) {
    off(activeMessagesRef);
  }
  activeMessagesRef = query(dbRef, limitToLast(100));
  onValue(activeMessagesRef, (snap) => {
    const msgs = snap.val() || {};
    renderMessages(msgs);
  });
}

function isStickerMessage(text) {
  if (!text || typeof text !== "string") return false;
  const trimmed = text.trim();
  return (
    trimmed.startsWith("stickers/") ||
    /^https?:\/\/.+\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(trimmed) ||
    trimmed.startsWith("https://encrypted-tbn0.gstatic.com/")
  );
}

function renderMessages(msgs) {
  const container = $("messages-container");
  if (!container) return;
  container.innerHTML = "";

  Object.entries(msgs).forEach(([msgId, m]) => {
    const isMe = m.senderId === currentUser.uid;
    const row = document.createElement("div");
    row.className = "msg-row " + (isMe ? "me" : "them");

    // Специальная карточка вызова в Морской бой прямо в чате
    if (m.type === "battle_invite" && m.battleId) {
      const battle = battlesMap[m.battleId];
      const status = battle?.status || "expired";
      let actionHtml = "";

      if (status === "pending") {
        if (!isMe) {
          actionHtml = `
            <div class="battle-card-actions">
              <button class="btn-primary btn-sm" data-accept-battle="${m.battleId}">⚔️ Принять бой</button>
              <button class="btn-secondary btn-sm" data-decline-battle="${m.battleId}">✕</button>
            </div>
          `;
        } else {
          actionHtml = `
            <div class="battle-card-actions">
              <span class="battle-card-status">Ожидание ответа соперника...</span>
              <button class="btn-secondary btn-sm" data-decline-battle="${m.battleId}">Отменить</button>
            </div>
          `;
        }
      } else if (status === "placing" || status === "playing") {
        actionHtml = `
          <div class="battle-card-actions">
            <button class="btn-primary btn-sm" data-open-battle="${m.battleId}">🚢 Открыть поле боя</button>
          </div>
        `;
      } else {
        actionHtml = `<div class="battle-card-status">Партия завершена или отменена</div>`;
      }

      row.innerHTML = `
        <div class="msg-bubble battle-chat-card">
          <div class="battle-card-title">🚢 Вызов в «Морской бой»</div>
          <div class="battle-card-sub">${escapeHtml(m.senderName || "Игрок")} предлагает сыграть!</div>
          ${actionHtml}
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    } else if (m.type === "sticker" || isStickerMessage(m.text)) {
      const src = m.stickerUrl || m.text;
      row.innerHTML = `
        <div class="msg-bubble sticker-bubble">
          ${!isMe && activeChat.type === "room" ? `<div class="msg-sender">${escapeHtml(m.senderName || "")}</div>` : ""}
          <img class="chat-sticker-img" src="${escapeHtml(src)}" alt="Стикер" loading="lazy" />
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    } else {
      row.innerHTML = `
        <div class="msg-bubble">
          ${!isMe && activeChat.type === "room" ? `<div class="msg-sender">${escapeHtml(m.senderName || "")}</div>` : ""}
          <div class="msg-text">${escapeHtml(m.text)}</div>
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    }

    container.appendChild(row);
  });

  // Привязка кнопок на карточках вызова в чате
  container.querySelectorAll("[data-accept-battle]").forEach((btn) => {
    btn.addEventListener("click", () => acceptBattle(btn.dataset.acceptBattle));
  });
  container.querySelectorAll("[data-decline-battle]").forEach((btn) => {
    btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.declineBattle));
  });
  container.querySelectorAll("[data-open-battle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeBattleId = btn.dataset.openBattle;
      switchToOtherTab();
      renderBattleshipUI();
    });
  });

  container.scrollTop = container.scrollHeight;
}

const msgForm = $("message-form");
if (msgForm) {
  msgForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("message-input");
    const text = input?.value.trim();
    if (!text || !activeChat) return;
    input.value = "";
    await sendChatMessage({ text });
  });
}

async function sendChatMessage(payload) {
  if (!activeChat || !currentUser) return;
  const msgData = {
    senderId: currentUser.uid,
    senderName: currentProfile?.nick || "Хомяк",
    timestamp: Date.now(),
    ...payload
  };

  if (activeChat.type === "dm") {
    const dmId = activeChat.id;
    await push(ref(db, `dms/${dmId}/messages`), msgData);
    const preview = payload.type === "sticker" ? "🖼 Стикер" : (payload.text || "Сообщение");
    await update(ref(db, `userDms/${currentUser.uid}/${activeChat.peerUid}`), {
      lastMessage: preview,
      updatedAt: Date.now()
    });
    await update(ref(db, `userDms/${activeChat.peerUid}/${currentUser.uid}`), {
      lastMessage: preview,
      updatedAt: Date.now()
    });
  } else {
    await push(ref(db, `rooms/${activeChat.id}/messages`), msgData);
  }
}

// ==================== STICKERS PICKER UI ====================
function initStickerUI() {
  const inputForm = $("message-form");
  if (!inputForm || $("sticker-toggle-btn")) return;

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.id = "sticker-toggle-btn";
  toggleBtn.className = "btn-secondary sticker-btn";
  toggleBtn.title = "Стикеры";
  toggleBtn.textContent = "🐾";
  inputForm.insertBefore(toggleBtn, inputForm.firstChild);

  const picker = document.createElement("div");
  picker.id = "sticker-picker";
  picker.className = "sticker-picker hidden";
  picker.innerHTML = `
    <div class="sticker-picker-header">
      <span>Стикеры (папка stickers)</span>
      <button type="button" id="sticker-refresh-btn" class="btn-secondary btn-sm" title="Обновить список из GitHub">↻</button>
    </div>
    <div id="sticker-grid" class="sticker-grid"></div>
  `;
  inputForm.parentElement?.insertBefore(picker, inputForm);

  toggleBtn.addEventListener("click", () => {
    picker.classList.toggle("hidden");
    if (!picker.classList.contains("hidden")) {
      renderStickerPicker();
    }
  });

  $("sticker-refresh-btn")?.addEventListener("click", async () => {
    await fetchStickersFromGitHub(true);
  });
}

function renderStickerPicker() {
  const grid = $("sticker-grid");
  if (!grid) return;
  grid.innerHTML = "";

  if (!loadedStickers.length) {
    grid.innerHTML = `<div class="sticker-empty">В папке stickers пока нет картинок</div>`;
    return;
  }

  loadedStickers.forEach((src) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "sticker-item";
    item.innerHTML = `<img src="${escapeHtml(src)}" alt="sticker" loading="lazy" />`;
    item.addEventListener("click", async () => {
      $("sticker-picker")?.classList.add("hidden");
      await sendChatMessage({
        type: "sticker",
        stickerUrl: src,
        text: src
      });
    });
    grid.appendChild(item);
  });
}

// ==================== BATTLESHIP GAME ====================
const SHIP_SIZES = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];

function switchToOtherTab() {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === "other");
  });
  document.querySelectorAll(".tab-pane").forEach((p) => {
    p.classList.toggle("hidden", p.id !== "pane-other");
  });
}

function generateRandomFleet() {
  const board = Array.from({ length: 10 }, () => Array(10).fill(0));
  const ships = [];

  for (const size of SHIP_SIZES) {
    let placed = false;
    let attempts = 0;
    while (!placed && attempts < 500) {
      attempts++;
      const horizontal = Math.random() < 0.5;
      const r = Math.floor(Math.random() * (horizontal ? 10 : 10 - size + 1));
      const c = Math.floor(Math.random() * (horizontal ? 10 - size + 1 : 10));

      let valid = true;
      const cells = [];
      for (let i = 0; i < size; i++) {
        const nr = r + (horizontal ? 0 : i);
        const nc = c + (horizontal ? i : 0);
        cells.push(`${nr},${nc}`);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const cr = nr + dr;
            const cc = nc + dc;
            if (cr >= 0 && cr < 10 && cc >= 0 && cc < 10 && board[cr][cc] !== 0) {
              valid = false;
            }
          }
        }
      }

      if (valid) {
        cells.forEach((key) => {
          const [rr, cc] = key.split(",").map(Number);
          board[rr][cc] = 1;
        });
        ships.push(cells);
        placed = true;
      }
    }
  }
  return ships;
}

function initBattleship() {
  localSetupShips = generateRandomFleet();
  renderSetupGrid();

  // Добавляем кнопку принудительного сброса зависшего боя, если её нет в HTML
  const bsCard = $("bs-lobby")?.parentElement;
  if (bsCard && !$("bs-force-reset-btn")) {
    const resetWrap = document.createElement("div");
    resetWrap.style.marginTop = "8px";
    resetWrap.style.textAlign = "center";
    resetWrap.innerHTML = `<button type="button" id="bs-force-reset-btn" class="btn-secondary btn-sm" style="width:100%;">🔄 Сбросить зависший бой</button>`;
    bsCard.appendChild(resetWrap);
  }

  $("bs-force-reset-btn")?.addEventListener("click", async () => {
    if (!currentUser) return;
    const myEntries = Object.entries(battlesMap).filter(([id]) => id.includes(currentUser.uid));
    for (const [id] of myEntries) {
      await remove(ref(db, `battles/${id}`)).catch(() => {});
    }
    activeBattleId = null;
    localSetupShips = generateRandomFleet();
    renderSetupGrid();
    renderBattleshipUI();
  });

  $("bs-challenge-btn")?.addEventListener("click", async () => {
    const peerUid = $("bs-peer-select")?.value;
    if (!peerUid || !currentUser) return;
    const battleId = getDmId(currentUser.uid, peerUid);
    const battleData = {
      id: battleId,
      challenger: currentUser.uid,
      opponent: peerUid,
      status: "pending",
      turn: currentUser.uid,
      createdAt: Date.now(),
      boards: {}
    };

    await set(ref(db, `battles/${battleId}`), battleData);
    activeBattleId = battleId;

    // Отправляем карточку вызова в личный чат с этим другом
    const dmId = getDmId(currentUser.uid, peerUid);
    await push(ref(db, `dms/${dmId}/messages`), {
      type: "battle_invite",
      battleId,
      senderId: currentUser.uid,
      senderName: currentProfile?.nick || "Хомяк",
      text: "🚢 Вызов в «Морской бой»!",
      timestamp: Date.now()
    });
    await update(ref(db, `userDms/${currentUser.uid}/${peerUid}`), {
      lastMessage: "🚢 Вызов в «Морской бой»",
      updatedAt: Date.now()
    });
    await update(ref(db, `userDms/${peerUid}/${currentUser.uid}`), {
      lastMessage: "🚢 Вызов в «Морской бой»",
      updatedAt: Date.now()
    });

    renderBattleshipUI();
  });

  $("bs-cancel-btn")?.addEventListener("click", async () => {
    if (activeBattleId) {
      await cancelOrDeclineBattle(activeBattleId);
    }
  });

  $("bs-random-btn")?.addEventListener("click", () => {
    localSetupShips = generateRandomFleet();
    renderSetupGrid();
  });

  $("bs-ready-btn")?.addEventListener("click", async () => {
    if (!currentUser) return;
    if (!activeBattleId) {
      const placingEntry = Object.entries(battlesMap).find(
        ([id, b]) => id.includes(currentUser.uid) && b.status === "placing"
      );
      if (placingEntry) activeBattleId = placingEntry[0];
    }

    if (!activeBattleId || !battlesMap[activeBattleId]) {
      alert("Сначала бросьте вызов другу или примите приглашение в чате!");
      return;
    }

    const battle = battlesMap[activeBattleId];
    if (!localSetupShips.length) {
      localSetupShips = generateRandomFleet();
    }

    const myBoardData = {
      ships: localSetupShips,
      hits: [],
      misses: [],
      ready: true
    };

    await set(ref(db, `battles/${activeBattleId}/boards/${currentUser.uid}`), myBoardData);

    const otherUid = battle.challenger === currentUser.uid ? battle.opponent : battle.challenger;
    const updatedSnap = await get(ref(db, `battles/${activeBattleId}`));
    const updatedBattle = updatedSnap.val();
    if (updatedBattle?.boards?.[otherUid]?.ready) {
      await update(ref(db, `battles/${activeBattleId}`), {
        status: "playing",
        turn: updatedBattle.challenger
      });
    }
  });

  onValue(ref(db, "battles"), (snap) => {
    battlesMap = snap.val() || {};
    syncActiveBattle();
    renderBattleshipUI();
    if (activeChat?.type === "dm") {
      // Обновляем статус кнопок на карточках вызова в открытом чате
      get(query(ref(db, `dms/${activeChat.id}/messages`), limitToLast(100))).then((mSnap) => {
        if (mSnap.exists()) renderMessages(mSnap.val());
      });
    }
  });
}

function updateBattleshipPeerSelect() {
  const select = $("bs-peer-select");
  if (!select || !currentUser) return;
  const prevVal = select.value;
  select.innerHTML = `<option value="">Выберите друга...</option>`;

  const candidateUids = new Set([...Object.keys(userDmsMap), ...Object.keys(usersMap)]);
  candidateUids.forEach((uid) => {
    if (uid === currentUser.uid) return;
    const u = usersMap[uid];
    if (!u) return;
    const opt = document.createElement("option");
    opt.value = uid;
    opt.textContent = u.nick || uid.slice(0, 6);
    select.appendChild(opt);
  });

  if (prevVal) select.value = prevVal;
}

function syncActiveBattle() {
  if (!currentUser) return;
  if (activeBattleId && battlesMap[activeBattleId]) {
    const st = battlesMap[activeBattleId].status;
    if (st === "pending" || st === "placing" || st === "playing") return;
  }

  const activeEntry = Object.entries(battlesMap).find(
    ([id, b]) =>
      id.includes(currentUser.uid) &&
      (b.status === "placing" || b.status === "playing" || (b.status === "pending" && b.challenger === currentUser.uid))
  );
  activeBattleId = activeEntry ? activeEntry[0] : null;
}

async function acceptBattle(battleId) {
  if (!battlesMap[battleId]) return;
  activeBattleId = battleId;
  await update(ref(db, `battles/${battleId}`), {
    status: "placing"
  });
  switchToOtherTab();
  renderBattleshipUI();
}

async function cancelOrDeclineBattle(battleId) {
  await remove(ref(db, `battles/${battleId}`)).catch(() => {});
  if (activeBattleId === battleId) activeBattleId = null;
  renderBattleshipUI();
}

function renderSetupGrid() {
  const grid = $("bs-setup-grid");
  if (!grid) return;
  grid.innerHTML = "";
  const shipCells = new Set(localSetupShips.flat());

  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = document.createElement("div");
      cell.className = "bs-cell" + (shipCells.has(`${r},${c}`) ? " ship" : "");
      grid.appendChild(cell);
    }
  }
}

function renderBattleshipUI() {
  const lobbyEl = $("bs-lobby");
  const waitingEl = $("bs-waiting");
  const setupEl = $("bs-setup");
  const playEl = $("bs-play");
  const invitesEl = $("bs-invites-list");

  if (!lobbyEl) return;

  // Входящие вызовы в лобби
  if (invitesEl && currentUser) {
    invitesEl.innerHTML = "";
    Object.entries(battlesMap).forEach(([id, b]) => {
      if (b.opponent === currentUser.uid && b.status === "pending") {
        const challengerName = usersMap[b.challenger]?.nick || "Друг";
        const div = document.createElement("div");
        div.className = "bs-invite-item";
        div.innerHTML = `
          <span>⚔️ <b>${escapeHtml(challengerName)}</b> вызывает вас!</span>
          <div>
            <button type="button" class="btn-primary btn-sm" data-in-accept="${id}">Принять</button>
            <button type="button" class="btn-secondary btn-sm" data-in-decline="${id}">✕</button>
          </div>
        `;
        invitesEl.appendChild(div);
      }
    });

    invitesEl.querySelectorAll("[data-in-accept]").forEach((btn) => {
      btn.addEventListener("click", () => acceptBattle(btn.dataset.inAccept));
    });
    invitesEl.querySelectorAll("[data-in-decline]").forEach((btn) => {
      btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.inDecline));
    });
  }

  const battle = activeBattleId ? battlesMap[activeBattleId] : null;
  lobbyEl.classList.add("hidden");
  waitingEl?.classList.add("hidden");
  setupEl?.classList.add("hidden");
  playEl?.classList.add("hidden");

  if (!battle) {
    lobbyEl.classList.remove("hidden");
    return;
  }

  if (battle.status === "pending") {
    waitingEl?.classList.remove("hidden");
  } else if (battle.status === "placing") {
    setupEl?.classList.remove("hidden");
    renderSetupGrid();
    const myBoard = battle.boards?.[currentUser.uid];
    if ($("bs-ready-btn")) {
      $("bs-ready-btn").textContent = myBoard?.ready ? "⏳ Ждём соперника..." : "✅ Готов";
      $("bs-ready-btn").disabled = Boolean(myBoard?.ready);
    }
  } else if (battle.status === "playing" || battle.status === "finished") {
    playEl?.classList.remove("hidden");
    renderPlayGrids(battle);
  }
}

function renderPlayGrids(battle) {
  const banner = $("bs-turn-banner");
  const enemyGrid = $("bs-enemy-grid");
  const ownGrid = $("bs-own-grid");
  if (!enemyGrid || !ownGrid) return;

  const otherUid = battle.challenger === currentUser.uid ? battle.opponent : battle.challenger;
  const myBoard = battle.boards?.[currentUser.uid] || { ships: [], hits: [], misses: [] };
  const enemyBoard = battle.boards?.[otherUid] || { ships: [], hits: [], misses: [] };

  const myShips = new Set((myBoard.ships || []).flat());
  const myHits = new Set(myBoard.hits || []);
  const myMisses = new Set(myBoard.misses || []);

  const enemyShipsList = enemyBoard.ships || [];
  const enemyShips = new Set(enemyShipsList.flat());
  const enemyHits = new Set(enemyBoard.hits || []);
  const enemyMisses = new Set(enemyBoard.misses || []);

  if (banner) {
    if (battle.status === "finished") {
      banner.textContent = battle.winner === currentUser.uid ? "🏆 Вы победили!" : "💥 Вы проиграли!";
    } else {
      banner.textContent = battle.turn === currentUser.uid ? "🎯 Ваш ход! Стреляйте" : "⏳ Ход соперника...";
    }
  }

  // Поле соперника
  enemyGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (enemyHits.has(key)) cell.classList.add("hit");
      else if (enemyMisses.has(key)) cell.classList.add("miss");

      if (
        battle.status === "playing" &&
        battle.turn === currentUser.uid &&
        !enemyHits.has(key) &&
        !enemyMisses.has(key)
      ) {
        cell.style.cursor = "pointer";
        cell.addEventListener("click", () => handleShot(battle, otherUid, key));
      }
      enemyGrid.appendChild(cell);
    }
  }

  // Своё поле
  ownGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (myShips.has(key)) cell.classList.add("ship");
      if (myHits.has(key)) cell.classList.add("hit");
      else if (myMisses.has(key)) cell.classList.add("miss");
      ownGrid.appendChild(cell);
    }
  }
}

async function handleShot(battle, otherUid, key) {
  const enemyBoard = battle.boards?.[otherUid] || { ships: [], hits: [], misses: [] };
  const shipsList = enemyBoard.ships || [];
  const allShipCells = new Set(shipsList.flat());
  const hits = new Set(enemyBoard.hits || []);
  const misses = new Set(enemyBoard.misses || []);

  if (hits.has(key) || misses.has(key)) return;

  let nextTurn = battle.turn;
  if (allShipCells.has(key)) {
    hits.add(key);
    // Проверяем, потоплен ли корабль, чтобы окружить его промахами
    const sunkShip = shipsList.find((ship) => ship.includes(key) && ship.every((cell) => hits.has(cell)));
    if (sunkShip) {
      sunkShip.forEach((cellKey) => {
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
  } else {
    misses.add(key);
    nextTurn = otherUid;
  }

  const allSunk = allShipCells.size > 0 && [...allShipCells].every((c) => hits.has(c));
  const updates = {
    [`battles/${battle.id}/boards/${otherUid}/hits`]: [...hits],
    [`battles/${battle.id}/boards/${otherUid}/misses`]: [...misses],
    [`battles/${battle.id}/turn`]: nextTurn
  };

  if (allSunk) {
    updates[`battles/${battle.id}/status`] = "finished";
    updates[`battles/${battle.id}/winner`] = currentUser.uid;
  }

  await update(ref(db), updates);
}

// ==================== FRUIT MERGE MINI-GAME ====================
function initFruitGame() {
  const canvas = $("fruit-canvas");
  if (!canvas || canvas.dataset.init) return;
  canvas.dataset.init = "1";
  const ctx = canvas.getContext("2d");
  const scoreEl = $("fruit-score");
  const nextEl = $("next-fruit-preview");
  const restartBtn = $("fruit-restart-btn");

  const FRUITS = [
    { r: 12, color: "#ff6b6b", score: 2 },
    { r: 17, color: "#ffa94d", score: 4 },
    { r: 23, color: "#ffd43b", score: 8 },
    { r: 30, color: "#69db7c", score: 16 },
    { r: 38, color: "#4dabf7", score: 32 },
    { r: 47, color: "#9775fa", score: 64 }
  ];

  let balls = [];
  let score = 0;
  let nextLevel = 0;
  let dropX = canvas.width / 2;

  function resetGame() {
    balls = [];
    score = 0;
    nextLevel = Math.floor(Math.random() * 3);
    if (scoreEl) scoreEl.textContent = "0";
    if (nextEl) nextEl.style.background = FRUITS[nextLevel].color;
  }

  restartBtn?.addEventListener("click", resetGame);

  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    dropX = Math.max(20, Math.min(canvas.width - 20, e.clientX - rect.left));
  });

  canvas.addEventListener("click", (e) => {
    const rect = canvas.getBoundingClientRect();
    dropX = Math.max(20, Math.min(canvas.width - 20, e.clientX - rect.left));
    const f = FRUITS[nextLevel];
    balls.push({ x: dropX, y: f.r + 6, vx: 0, vy: 0, level: nextLevel, r: f.r });
    nextLevel = Math.floor(Math.random() * 3);
    if (nextEl) nextEl.style.background = FRUITS[nextLevel].color;
  });

  function step() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Линия сброса
    ctx.strokeStyle = "rgba(255, 122, 0, 0.35)";
    ctx.beginPath();
    ctx.moveTo(dropX, 0);
    ctx.lineTo(dropX, canvas.height);
    ctx.stroke();

    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      b.vy += 0.35;
      b.x += b.vx;
      b.y += b.vy;
      b.vx *= 0.99;

      if (b.x - b.r < 0) { b.x = b.r; b.vx *= -0.5; }
      if (b.x + b.r > canvas.width) { b.x = canvas.width - b.r; b.vx *= -0.5; }
      if (b.y + b.r > canvas.height) { b.y = canvas.height - b.r; b.vy *= -0.3; }
    }

    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) {
        const a = balls[i];
        const b = balls[j];
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;

        if (dist < minDist && dist > 0) {
          if (a.level === b.level && a.level < FRUITS.length - 1) {
            const newLevel = a.level + 1;
            const nf = FRUITS[newLevel];
            score += nf.score;
            if (scoreEl) scoreEl.textContent = String(score);
            balls[i] = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, vx: 0, vy: -1, level: newLevel, r: nf.r };
            balls.splice(j, 1);
            j--;
          } else {
            const overlap = (minDist - dist) / 2;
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

    balls.forEach((b) => {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fillStyle = FRUITS[b.level].color;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    requestAnimationFrame(step);
  }

  resetGame();
  requestAnimationFrame(step);
}
