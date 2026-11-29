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
const STICKERS_CACHE_TTL = 10 * 60 * 1000;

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
let userRoomsMap = {};
let roomsMap = {};
let activeChat = null; // { type: 'dm' | 'room', id: string, peerUid?: string, title: string }
let activeMessagesRef = null;
let activeBattleId = null;
let battlesMap = {};
let localSetupShips = [];
let soundEnabled = true;

// ==================== DOM HELPERS ====================
const $ = (id) => document.getElementById(id);

function getByIdOrSelector(ids, selectors = []) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) return el;
  }
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return null;
}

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

function generateRoomKey(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let res = "";
  for (let i = 0; i < len; i++) {
    res += chars[Math.floor(Math.random() * chars.length)];
  }
  return res;
}

function setAvatarContent(el, nick, avatarUrl) {
  if (!el) return;
  if (avatarUrl) {
    el.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="avatar" />`;
  } else {
    el.textContent = (nick || "Х")[0].toUpperCase();
  }
}

// ==================== AUTH & PROFILE ====================
const authScreen = getByIdOrSelector(["auth-screen", "auth-overlay"]);
const appScreen = getByIdOrSelector(["app-screen", "app-container"]);
const loginForm = $("login-form");
const registerForm = $("register-form");
const authError = $("auth-error");

const authTabs = document.querySelectorAll(".auth-tab");
authTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    authTabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const mode = tab.dataset.tab || tab.dataset.auth || (tab.textContent.includes("Рег") ? "register" : "login");
    if (mode === "register") {
      loginForm?.classList.add("hidden");
      registerForm?.classList.remove("hidden");
    } else {
      registerForm?.classList.add("hidden");
      loginForm?.classList.remove("hidden");
    }
    if (authError) authError.textContent = "";
  });
});

$("show-register")?.addEventListener("click", (e) => {
  e.preventDefault();
  loginForm?.classList.add("hidden");
  registerForm?.classList.remove("hidden");
  if (authError) authError.textContent = "";
});

$("show-login")?.addEventListener("click", (e) => {
  e.preventDefault();
  registerForm?.classList.add("hidden");
  loginForm?.classList.remove("hidden");
  if (authError) authError.textContent = "";
});

loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("login-email")?.value.trim();
  const password = $("login-password")?.value;
  try {
    if (authError) authError.textContent = "";
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    if (authError) authError.textContent = "Ошибка входа: " + err.message;
  }
});

registerForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nick = $("reg-nick")?.value.trim();
  const email = $("reg-email")?.value.trim();
  const password = $("reg-password")?.value;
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

const logoutBtn = getByIdOrSelector(["logout-btn"], [".logout-btn:last-child"]);
logoutBtn?.addEventListener("click", async () => {
  if (currentUser) {
    await update(ref(db, `users/${currentUser.uid}`), { online: false }).catch(() => {});
  }
  await signOut(auth);
});

const soundBtn = $("sound-toggle-btn");
soundBtn?.addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  soundBtn.classList.toggle("muted", !soundEnabled);
});

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (!user) {
    authScreen?.classList.remove("hidden");
    appScreen?.classList.add("hidden");
    return;
  }

  authScreen?.classList.add("hidden");
  appScreen?.classList.remove("hidden");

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

  const myNickEl = getByIdOrSelector(["my-nick", "current-user-name"], [".user-name"]);
  const myAvatarEl = getByIdOrSelector(["my-avatar", "current-user-avatar"], [".sidebar-header .avatar"]);
  if (myNickEl) myNickEl.textContent = currentProfile.nick || "Хомяк";
  setAvatarContent(myAvatarEl, currentProfile.nick, currentProfile.avatarUrl);

  initDataListeners();
  initModalsAndLightbox();
  initBattleship();
  initFruitGame();
  initStickerUI();
  fetchStickersFromGitHub();
});

// ==================== SIDEBAR TABS & MOBILE NAV ====================
document.querySelectorAll(".nav-tab, .tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    if (!target) return;
    document.querySelectorAll(".nav-tab, .tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.add("hidden"));
    const pane = $(`pane-${target}`);
    if (pane) pane.classList.remove("hidden");
  });
});

const backBtn = getByIdOrSelector(["back-btn"], [".back-btn"]);
backBtn?.addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

// ==================== USERS, DMS & ROOMS ====================
function initDataListeners() {
  onValue(ref(db, "users"), (snap) => {
    usersMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
    if (activeChat?.type === "dm") {
      const peer = usersMap[activeChat.peerUid];
      const statusEl = getByIdOrSelector(["chat-status", "chat-subtitle"], [".chat-subtitle"]);
      if (statusEl) statusEl.textContent = peer?.online ? "Онлайн" : "Не в сети";
    }
  });

  onValue(ref(db, `userDms/${currentUser.uid}`), (snap) => {
    userDmsMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
  });

  onValue(ref(db, `userRooms/${currentUser.uid}`), (snap) => {
    userRoomsMap = snap.val() || {};
    renderRoomsList();
  });

  onValue(ref(db, "rooms"), (snap) => {
    roomsMap = snap.val() || {};
    renderRoomsList();
  });
}

const searchInput = getByIdOrSelector(["user-search", "search-users"], ["#pane-dms input"]);
searchInput?.addEventListener("input", () => renderUsersAndDms());

function renderUsersAndDms() {
  const dmListEl = $("dm-list");
  const foundListEl = $("found-users-list");
  const queryText = (searchInput?.value || "").trim().toLowerCase();

  if (foundListEl) {
    foundListEl.innerHTML = "";
    if (queryText) {
      Object.entries(usersMap).forEach(([uid, u]) => {
        if (uid === currentUser.uid) return;
        const nick = (u.nick || "").toLowerCase();
        if (!nick.includes(queryText)) return;

        const item = document.createElement("div");
        item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
        item.innerHTML = `
          <div class="chat-item-avatar">${escapeHtml((u.nick || "?")[0].toUpperCase())}</div>
          <div class="chat-item-info">
            <div class="chat-item-title">${escapeHtml(u.nick || "Без имени")}</div>
            <div class="chat-item-sub">${u.online ? "Онлайн" : "Не в сети"}</div>
          </div>
        `;
        item.addEventListener("click", () => openDmChat(uid));
        foundListEl.appendChild(item);
      });
    }
  }

  if (!dmListEl) return;
  dmListEl.innerHTML = "";

  const peerUids = new Set(Object.keys(userDmsMap));
  if (!foundListEl && queryText) {
    Object.keys(usersMap).forEach((uid) => {
      if (uid !== currentUser.uid && (usersMap[uid].nick || "").toLowerCase().includes(queryText)) {
        peerUids.add(uid);
      }
    });
  }

  const sortedPeers = [...peerUids].sort((a, b) => (userDmsMap[b]?.updatedAt || 0) - (userDmsMap[a]?.updatedAt || 0));

  sortedPeers.forEach((uid) => {
    if (uid === currentUser.uid) return;
    const u = usersMap[uid] || { nick: "Пользователь", online: false };
    const dmInfo = userDmsMap[uid] || {};
    if (!foundListEl && queryText && !(u.nick || "").toLowerCase().includes(queryText)) return;

    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">${escapeHtml((u.nick || "?")[0].toUpperCase())}</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(u.nick || "Без имени")}</div>
        <div class="chat-item-sub">${escapeHtml(dmInfo.lastMessage || (u.online ? "Онлайн" : "Не в сети"))}</div>
      </div>
    `;
    item.addEventListener("click", () => openDmChat(uid));
    dmListEl.appendChild(item);
  });
}

function renderRoomsList() {
  const listEl = $("rooms-list");
  if (!listEl) return;
  listEl.innerHTML = "";

  const joinedRoomIds = new Set(Object.keys(userRoomsMap));
  Object.entries(roomsMap).forEach(([id, r]) => {
    if (r.createdBy === currentUser.uid || !r.key1) {
      joinedRoomIds.add(id);
    }
  });

  joinedRoomIds.forEach((roomId) => {
    const room = roomsMap[roomId] || userRoomsMap[roomId];
    if (!room) return;
    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "room" && activeChat?.id === roomId ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">🔐</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(room.name || roomId)}</div>
        <div class="chat-item-sub">Закрытая комната</div>
      </div>
    `;
    item.addEventListener("click", () => openRoomChat(roomId, room.name || roomId));
    listEl.appendChild(item);
  });
}

// ==================== MODALS & LIGHTBOX ====================
function initModalsAndLightbox() {
  const createModal = $("create-room-modal");
  const joinModal = $("join-room-modal");
  const keysModal = $("room-keys-modal");

  $("open-create-room-btn")?.addEventListener("click", () => {
    if ($("room-key-1")) $("room-key-1").value = generateRoomKey();
    if ($("room-key-2")) $("room-key-2").value = generateRoomKey();
    createModal?.classList.remove("hidden");
  });

  $("gen-key-1")?.addEventListener("click", () => {
    if ($("room-key-1")) $("room-key-1").value = generateRoomKey();
  });

  $("gen-key-2")?.addEventListener("click", () => {
    if ($("room-key-2")) $("room-key-2").value = generateRoomKey();
  });

  $("create-room-submit")?.addEventListener("click", async () => {
    const name = $("new-room-name")?.value.trim();
    const key1 = ($("room-key-1")?.value.trim() || generateRoomKey()).toUpperCase();
    const key2 = ($("room-key-2")?.value.trim() || generateRoomKey()).toUpperCase();
    if (!name) return;

    const roomId = "room_" + Date.now();
    const roomObj = {
      id: roomId,
      name,
      key1,
      key2,
      createdBy: currentUser.uid,
      createdAt: Date.now()
    };

    await set(ref(db, `rooms/${roomId}`), roomObj);
    await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), {
      name,
      joinedAt: Date.now()
    });

    if ($("new-room-name")) $("new-room-name").value = "";
    createModal?.classList.add("hidden");
    openRoomChat(roomId, name);
  });

  $("open-join-room-btn")?.addEventListener("click", () => {
    joinModal?.classList.remove("hidden");
  });

  $("join-room-submit")?.addEventListener("click", async () => {
    const k1 = ($("join-key-1")?.value.trim() || "").toUpperCase();
    const k2 = ($("join-key-2")?.value.trim() || "").toUpperCase();
    if (!k1 || !k2) return;

    const matched = Object.entries(roomsMap).find(
      ([, r]) => (r.key1 || "").toUpperCase() === k1 && (r.key2 || "").toUpperCase() === k2
    );

    if (!matched) {
      alert("Комната с такими ключами не найдена!");
      return;
    }

    const [roomId, roomData] = matched;
    await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), {
      name: roomData.name,
      joinedAt: Date.now()
    });

    if ($("join-key-1")) $("join-key-1").value = "";
    if ($("join-key-2")) $("join-key-2").value = "";
    joinModal?.classList.add("hidden");
    openRoomChat(roomId, roomData.name);
  });

  $("show-keys-btn")?.addEventListener("click", () => {
    if (activeChat?.type !== "room") return;
    const room = roomsMap[activeChat.id];
    if (!room) return;
    if ($("display-key-1")) $("display-key-1").textContent = room.key1 || "—";
    if ($("display-key-2")) $("display-key-2").textContent = room.key2 || "—";
    keysModal?.classList.remove("hidden");
  });

  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.closest(".modal-backdrop")?.classList.add("hidden");
    });
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.classList.add("hidden");
    });
  });

  const lightbox = getByIdOrSelector(["lightbox"], [".lightbox-backdrop"]);
  lightbox?.addEventListener("click", () => {
    lightbox.classList.add("hidden");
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
  renderRoomsList();
}

function showChatView() {
  $("empty-state")?.classList.add("hidden");
  $("chat-view")?.classList.remove("hidden");
  document.body.classList.add("mobile-chat-open");

  const titleEl = getByIdOrSelector(["chat-title"], [".chat-title"]);
  const avatarEl = getByIdOrSelector(["chat-avatar"], [".chat-header .chat-item-avatar", ".chat-header .avatar"]);
  const statusEl = getByIdOrSelector(["chat-status", "chat-subtitle"], [".chat-subtitle"]);
  const keysBtn = $("show-keys-btn");

  if (titleEl) titleEl.textContent = activeChat.title;
  if (avatarEl) {
    avatarEl.textContent = activeChat.type === "room" ? "🔐" : activeChat.title[0].toUpperCase();
  }
  if (statusEl) {
    if (activeChat.type === "dm") {
      const peer = usersMap[activeChat.peerUid];
      statusEl.textContent = peer?.online ? "Онлайн" : "Не в сети";
    } else {
      statusEl.textContent = "Закрытая комната";
    }
  }
  if (keysBtn) {
    keysBtn.classList.toggle("hidden", activeChat.type !== "room");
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
  const container = getByIdOrSelector(["messages-container", "messages-box"], [".messages-box"]);
  if (!container) return;
  container.innerHTML = "";

  Object.entries(msgs).forEach(([, m]) => {
    const isMe = m.senderId === currentUser.uid;
    const row = document.createElement("div");
    row.className = "msg-row " + (isMe ? "own" : "other");

    const authorHtml = !isMe && activeChat?.type === "room"
      ? `<div class="msg-author">${escapeHtml(m.senderName || "")}</div>`
      : "";

    if (m.type === "battle_invite" && m.battleId) {
      const battle = battlesMap[m.battleId];
      const status = battle?.status || "expired";
      let actionHtml = "";

      if (status === "pending") {
        if (!isMe) {
          actionHtml = `
            <div class="battle-chat-actions">
              <button type="button" class="btn-primary btn-small" data-accept-battle="${m.battleId}">⚔️ Принять бой</button>
              <button type="button" class="btn-secondary btn-small" data-decline-battle="${m.battleId}">✕</button>
            </div>
          `;
        } else {
          actionHtml = `
            <div class="battle-chat-actions">
              <span class="battle-chat-desc">Ожидание ответа соперника...</span>
              <button type="button" class="btn-secondary btn-small" data-decline-battle="${m.battleId}">Отменить</button>
            </div>
          `;
        }
      } else if (status === "placing" || status === "playing") {
        actionHtml = `
          <div class="battle-chat-actions">
            <button type="button" class="btn-primary btn-small" data-open-battle="${m.battleId}">🚢 Открыть поле боя</button>
          </div>
        `;
      } else {
        actionHtml = `<div class="battle-chat-desc">Партия завершена или отменена</div>`;
      }

      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <div class="battle-chat-card">
            <div class="battle-chat-title">🚢 Вызов в «Морской бой»</div>
            <div class="battle-chat-desc">${escapeHtml(m.senderName || "Игрок")} предлагает сыграть!</div>
            ${actionHtml}
          </div>
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    } else if (m.type === "sticker" || isStickerMessage(m.text)) {
      const src = m.stickerUrl || m.text;
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble sticker-bubble">
          <img class="chat-sticker-img" src="${escapeHtml(src)}" alt="Стикер" loading="lazy" />
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    } else if (m.imageUrl) {
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <img class="msg-img" src="${escapeHtml(m.imageUrl)}" alt="Фото" loading="lazy" />
          ${m.text ? `<div class="msg-text">${escapeHtml(m.text)}</div>` : ""}
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    } else {
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <div class="msg-text">${escapeHtml(m.text)}</div>
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    }

    container.appendChild(row);
  });

  container.querySelectorAll(".msg-img").forEach((img) => {
    img.addEventListener("click", () => {
      const lightbox = getByIdOrSelector(["lightbox"], [".lightbox-backdrop"]);
      const lbImg = lightbox?.querySelector("img");
      if (lightbox && lbImg) {
        lbImg.src = img.src;
        lightbox.classList.remove("hidden");
      }
    });
  });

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
      document.body.classList.remove("mobile-chat-open");
      renderBattleshipUI();
    });
  });

  container.scrollTop = container.scrollHeight;
}

const msgForm = getByIdOrSelector(["message-form", "chat-input-form"], [".chat-input-bar"]);
const msgInput = getByIdOrSelector(["message-input", "msg-input"], [".chat-input-bar textarea", ".chat-input-bar input[type='text']"]);
const sendBtn = getByIdOrSelector(["send-btn"], [".send-btn"]);

async function handleSendFromInput() {
  const text = msgInput?.value.trim();
  if (!text || !activeChat) return;
  msgInput.value = "";
  if (msgInput.tagName === "TEXTAREA") {
    msgInput.style.height = "auto";
  }
  await sendChatMessage({ text });
}

if (msgForm && msgForm.tagName === "FORM") {
  msgForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    await handleSendFromInput();
  });
}

sendBtn?.addEventListener("click", async (e) => {
  if (msgForm?.tagName === "FORM") return;
  e.preventDefault();
  await handleSendFromInput();
});

msgInput?.addEventListener("keydown", async (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    await handleSendFromInput();
  }
});

msgInput?.addEventListener("input", () => {
  if (msgInput.tagName === "TEXTAREA") {
    msgInput.style.height = "auto";
    msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + "px";
  }
});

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
  const inputBar = getByIdOrSelector(["message-form", "chat-input-form"], [".chat-input-bar"]);
  if (!inputBar) return;

  let toggleBtn = getByIdOrSelector(["sticker-toggle-btn", "stickers-btn"], [".chat-input-bar .attach-btn:nth-of-type(2)"]);
  if (!toggleBtn) {
    toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.id = "sticker-toggle-btn";
    toggleBtn.className = "attach-btn";
    toggleBtn.title = "Стикеры";
    toggleBtn.textContent = "🐾";
    inputBar.insertBefore(toggleBtn, inputBar.firstChild);
  }

  let picker = $("sticker-picker");
  if (!picker) {
    picker = document.createElement("div");
    picker.id = "sticker-picker";
    picker.className = "sticker-picker hidden";
    picker.innerHTML = `
      <div class="sticker-picker-header">
        <span>🐾 Стикеры</span>
        <div style="display:flex;gap:6px;">
          <button type="button" id="sticker-refresh-btn" class="btn-secondary btn-small" title="Обновить">↻</button>
          <button type="button" id="sticker-close-btn" class="btn-secondary btn-small" title="Закрыть">✕</button>
        </div>
      </div>
      <div id="sticker-grid" class="sticker-grid"></div>
    `;
    inputBar.parentElement?.insertBefore(picker, inputBar);
  }

  toggleBtn.addEventListener("click", () => {
    picker.classList.toggle("hidden");
    if (!picker.classList.contains("hidden")) {
      renderStickerPicker();
    }
  });

  $("sticker-close-btn")?.addEventListener("click", () => {
    picker.classList.add("hidden");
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
    grid.innerHTML = `<div class="game-legend">В папке stickers пока нет картинок</div>`;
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
  document.querySelectorAll(".nav-tab, .tab-btn").forEach((b) => {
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

  const bsCard = $("bs-lobby")?.parentElement;
  if (bsCard && !$("bs-force-reset-btn")) {
    const resetWrap = document.createElement("div");
    resetWrap.style.width = "100%";
    resetWrap.innerHTML = `<button type="button" id="bs-force-reset-btn" class="btn-secondary btn-small" style="width:100%;">🔄 Сбросить зависший бой</button>`;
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

  $("bs-leave-btn")?.addEventListener("click", async () => {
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
  select.innerHTML = `<option value="">Выберите контакт...</option>`;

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
    if (st === "pending" || st === "placing" || st === "playing" || st === "finished") return;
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

  if (invitesEl && currentUser) {
    invitesEl.innerHTML = "";
    Object.entries(battlesMap).forEach(([id, b]) => {
      if (b.opponent === currentUser.uid && b.status === "pending") {
        const challengerName = usersMap[b.challenger]?.nick || "Друг";
        const div = document.createElement("div");
        div.className = "bs-invite-item";
        div.innerHTML = `
          <span>⚔️ <b>${escapeHtml(challengerName)}</b> вызывает вас!</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn-primary btn-small" data-in-accept="${id}">Принять</button>
            <button type="button" class="btn-secondary btn-small" data-in-decline="${id}">✕</button>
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

function getSunkCells(shipsList, hitsSet) {
  const sunk = new Set();
  shipsList.forEach((ship) => {
    if (ship.length > 0 && ship.every((cell) => hitsSet.has(cell))) {
      ship.forEach((cell) => sunk.add(cell));
    }
  });
  return sunk;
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
  const mySunk = getSunkCells(myBoard.ships || [], myHits);

  const enemyShipsList = enemyBoard.ships || [];
  const enemyHits = new Set(enemyBoard.hits || []);
  const enemyMisses = new Set(enemyBoard.misses || []);
  const enemySunk = getSunkCells(enemyShipsList, enemyHits);

  if (banner) {
    banner.classList.remove("my-turn", "enemy-turn");
    if (battle.status === "finished") {
      banner.textContent = battle.winner === currentUser.uid ? "🏆 Вы победили!" : "💥 Вы проиграли!";
      banner.classList.add(battle.winner === currentUser.uid ? "my-turn" : "enemy-turn");
    } else if (battle.turn === currentUser.uid) {
      banner.textContent = "🎯 Ваш ход! Стреляйте";
      banner.classList.add("my-turn");
    } else {
      banner.textContent = "⏳ Ход соперника...";
      banner.classList.add("enemy-turn");
    }
  }

  enemyGrid.classList.add("enemy");
  enemyGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (enemySunk.has(key)) cell.classList.add("sunk");
      else if (enemyHits.has(key)) cell.classList.add("hit");
      else if (enemyMisses.has(key)) cell.classList.add("miss");

      if (
        battle.status === "playing" &&
        battle.turn === currentUser.uid &&
        !enemyHits.has(key) &&
        !enemyMisses.has(key)
      ) {
        cell.classList.add("clickable");
        cell.addEventListener("click", () => handleShot(battle, otherUid, key));
      }
      enemyGrid.appendChild(cell);
    }
  }

  ownGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (myShips.has(key)) cell.classList.add("ship");
      if (mySunk.has(key)) cell.classList.add("sunk");
      else if (myHits.has(key)) cell.classList.add("hit");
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
    { r: 12, color: "#ff6b6b", emoji: "🍒", score: 2 },
    { r: 17, color: "#ffa94d", emoji: "🍊", score: 4 },
    { r: 23, color: "#ffd43b", emoji: "🍋", score: 8 },
    { r: 30, color: "#69db7c", emoji: "🍏", score: 16 },
    { r: 38, color: "#4dabf7", emoji: "🫐", score: 32 },
    { r: 47, color: "#9775fa", emoji: "🍉", score: 64 }
  ];

  let balls = [];
  let score = 0;
  let nextLevel = 0;
  let dropX = canvas.width / 2;

  function updateNextPreview() {
    if (!nextEl) return;
    if (nextEl.tagName === "SPAN" || nextEl.tagName === "B") {
      nextEl.textContent = FRUITS[nextLevel].emoji;
    } else {
      nextEl.style.background = FRUITS[nextLevel].color;
    }
  }

  function resetGame() {
    balls = [];
    score = 0;
    nextLevel = Math.floor(Math.random() * 3);
    if (scoreEl) scoreEl.textContent = "0";
    updateNextPreview();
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
    updateNextPreview();
  });

  function step() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = "rgba(249, 115, 22, 0.35)";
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
