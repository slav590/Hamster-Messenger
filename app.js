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
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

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
    console.warn("Не удалось загрузить стикеры через GitHub API:", err);
  }
  renderStickerPicker();
  return loadedStickers;
}

// ==================== GLOBAL STATE ====================
let currentUser = null;
let currentProfile = null;
let usersMap = {};
let userDmsMap = {};
let roomsMap = {};
let userRoomsMap = {};
let activeChat = null; // { type: 'dm' | 'room', id: string, peerUid?: string, title: string }
let activeMessagesRef = null;
let activeBattleId = null;
let battlesMap = {};
let localSetupShips = [];
let soundEnabled = true;

// ==================== HELPERS ====================
function escapeHtml(str) {
  if (str == null) return "";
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
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getUserDisplayName(u) {
  if (!u) return "Без имени";
  return u.nick || u.nickname || u.username || u.name || u.displayName || (u.email ? u.email.split("@")[0] : "Хомяк");
}

function randomKey(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let res = "";
  for (let i = 0; i < len; i++) res += chars[Math.floor(Math.random() * chars.length)];
  return res;
}

function findBtnByText(root, textPart) {
  return Array.from(root.querySelectorAll("button")).find(b => b.textContent.includes(textPart));
}

// ==================== DOM MAPPING (BY ACTUAL STRUCTURE) ====================
const authScreen = document.getElementById("auth-screen");
const appScreen = document.getElementById("app-screen");

// Auth elements
const authCard = authScreen?.querySelector(".auth-card");
const authTabs = authCard ? Array.from(authCard.querySelectorAll(".auth-tab")) : [];
const authInputs = authCard ? Array.from(authCard.querySelectorAll("input")) : [];
// В index.html поля: [0] Никнейм, [1] Email, [2] Пароль
const nickGroup = authInputs[0]?.closest(".form-group");
const nickInput = authInputs[0];
const emailInput = authInputs[1];
const passInput = authInputs[2];
const authSubmitBtn = authCard?.querySelector(".btn-primary");
const authErrorEl = authCard?.querySelector(".error-msg");
let isRegisterMode = false;

function setAuthMode(register) {
  isRegisterMode = register;
  authTabs.forEach((t, idx) => t.classList.toggle("active", register ? idx === 1 : idx === 0));
  if (nickGroup) nickGroup.classList.toggle("hidden", !register);
  if (authSubmitBtn) authSubmitBtn.textContent = register ? "Зарегистрироваться" : "Войти";
  if (authErrorEl) authErrorEl.textContent = "";
}

setAuthMode(false);
authTabs[0]?.addEventListener("click", () => setAuthMode(false));
authTabs[1]?.addEventListener("click", () => setAuthMode(true));

async function handleAuthSubmit(e) {
  if (e) e.preventDefault();
  const email = (emailInput?.value || "").trim();
  const password = passInput?.value || "";
  const nick = (nickInput?.value || "").trim();

  if (!email || !password) {
    if (authErrorEl) authErrorEl.textContent = "Введите Email и пароль";
    return;
  }

  try {
    if (authErrorEl) authErrorEl.textContent = "";
    if (isRegisterMode) {
      if (!nick) {
        if (authErrorEl) authErrorEl.textContent = "Введите никнейм";
        return;
      }
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: nick });
      await set(ref(db, `users/${cred.user.uid}`), {
        uid: cred.user.uid,
        nick,
        nickname: nick,
        email,
        online: true,
        createdAt: Date.now()
      });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (err) {
    if (authErrorEl) authErrorEl.textContent = "Ошибка: " + err.message;
  }
}

authSubmitBtn?.addEventListener("click", handleAuthSubmit);
authCard?.querySelector("form")?.addEventListener("submit", handleAuthSubmit);

// Sidebar & Header elements
const sidebar = appScreen?.querySelector(".sidebar");
const myAvatarEl = sidebar?.querySelector(".sidebar-header .avatar");
const myNameEl = sidebar?.querySelector(".sidebar-header .user-name");
const myStatusEl = sidebar?.querySelector(".sidebar-header .user-status");
const headerBtns = sidebar ? Array.from(sidebar.querySelectorAll(".sidebar-header .logout-btn")) : [];
const soundBtn = headerBtns.find(b => b.textContent.includes("🔔") || b.textContent.includes("🔕"));
const logoutBtn = headerBtns.find(b => b.textContent.includes("Выйти"));

soundBtn?.addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  soundBtn.classList.toggle("muted", !soundEnabled);
  soundBtn.textContent = soundEnabled ? "🔔" : "🔕";
});

logoutBtn?.addEventListener("click", async () => {
  if (currentUser) {
    await update(ref(db, `users/${currentUser.uid}`), { online: false }).catch(() => {});
  }
  await signOut(auth);
});

// Nav tabs & Panes
const navTabs = sidebar ? Array.from(sidebar.querySelectorAll(".nav-tab")) : [];
const tabPanes = sidebar ? Array.from(sidebar.querySelectorAll(".tab-pane")) : [];

function switchSidebarTab(index) {
  navTabs.forEach((t, i) => t.classList.toggle("active", i === index));
  tabPanes.forEach((p, i) => p.classList.toggle("hidden", i !== index));
}

navTabs.forEach((tab, idx) => {
  tab.addEventListener("click", () => switchSidebarTab(idx));
});

// Pane 0: Личные
const dmPane = tabPanes[0];
const userSearchInput = dmPane?.querySelector("input");
const dmLists = dmPane ? Array.from(dmPane.querySelectorAll(".chat-list")) : [];
const foundUsersListEl = dmLists[0];
const myDmsListEl = dmLists[1];

userSearchInput?.addEventListener("input", () => renderUsersAndDms());

// Pane 1: Комнаты
const roomsPane = tabPanes[1];
const createRoomOpenBtn = roomsPane ? findBtnByText(roomsPane, "Создать") : null;
const joinRoomOpenBtn = roomsPane ? findBtnByText(roomsPane, "Войти") : null;
const myRoomsListEl = roomsPane?.querySelector(".chat-list");

// Pane 2: Другое (Игры)
const otherPane = tabPanes[2];

// Main Area & Chat View
const mainArea = appScreen?.querySelector(".main-area");
const emptyStateEl = mainArea?.querySelector(".empty-state");
const chatViewEl = mainArea?.querySelector(".chat-view");
const backBtn = chatViewEl?.querySelector(".back-btn");
const chatHeaderTitleEl = chatViewEl?.querySelector(".chat-title");
const chatHeaderSubEl = chatViewEl?.querySelector(".chat-subtitle");
const showKeysBtn = chatViewEl ? findBtnByText(chatViewEl, "Ключи") : null;
const messagesBoxEl = chatViewEl?.querySelector(".messages-box");

// Встроенная в HTML панель стикеров
const stickerPickerEl = chatViewEl?.querySelector(".sticker-picker");
const stickerGridEl = stickerPickerEl?.querySelector(".sticker-grid");
const stickerCloseBtn = stickerPickerEl ? findBtnByText(stickerPickerEl, "✕") : null;

// Нижняя панель ввода
const chatInputBar = chatViewEl?.querySelector(".chat-input-bar");
const attachBtn = chatInputBar ? findBtnByText(chatInputBar, "📎") : null;
const stickerToggleBtn = chatInputBar ? findBtnByText(chatInputBar, "🐾") : null;
const msgTextarea = chatInputBar?.querySelector("textarea");
const sendMsgBtn = chatInputBar?.querySelector(".send-btn");

// Модальное окно создания / входа в комнату и просмотра ключей
const modalBackdrop = document.querySelector(".modal-backdrop");
const modalCard = modalBackdrop?.querySelector(".modal-card");
const modalTitleEl = modalCard?.querySelector(".modal-header h3");
const modalCloseBtn = modalCard?.querySelector(".close-modal");
const modalInputs = modalCard ? Array.from(modalCard.querySelectorAll("input")) : [];
const modalNameGroup = modalInputs[0]?.closest(".form-group");
const modalRoomNameInput = modalInputs[0];
const modalKey1Input = modalInputs[1];
const modalKey2Input = modalInputs[2];
const modalKeyRows = modalCard ? Array.from(modalCard.querySelectorAll(".key-row")) : [];
const modalGenKey1Btn = modalKeyRows[0]?.querySelector("button");
const modalGenKey2Btn = modalKeyRows[1]?.querySelector("button");
const modalSubmitBtn = modalCard?.querySelector(".btn-primary");
let modalMode = "create"; // 'create' | 'join' | 'view'

// Lightbox
const lightboxBackdrop = document.querySelector(".lightbox-backdrop");
const lightboxImg = lightboxBackdrop?.querySelector("img");
lightboxBackdrop?.addEventListener("click", () => lightboxBackdrop.classList.add("hidden"));

// ==================== ROOMS MODAL LOGIC ====================
function openRoomModal(mode) {
  if (!modalBackdrop) return;
  modalMode = mode;
  modalBackdrop.classList.remove("hidden");

  if (mode === "create") {
    if (modalTitleEl) modalTitleEl.textContent = "Создать комнату";
    modalNameGroup?.classList.remove("hidden");
    if (modalRoomNameInput) { modalRoomNameInput.value = ""; modalRoomNameInput.readOnly = false; }
    if (modalKey1Input) { modalKey1Input.value = randomKey(6); modalKey1Input.readOnly = false; }
    if (modalKey2Input) { modalKey2Input.value = randomKey(6); modalKey2Input.readOnly = false; }
    modalGenKey1Btn?.classList.remove("hidden");
    modalGenKey2Btn?.classList.remove("hidden");
    if (modalSubmitBtn) { modalSubmitBtn.textContent = "Открыть комнату"; modalSubmitBtn.classList.remove("hidden"); }
  } else if (mode === "join") {
    if (modalTitleEl) modalTitleEl.textContent = "Войти в закрытую комнату";
    modalNameGroup?.classList.add("hidden");
    if (modalKey1Input) { modalKey1Input.value = ""; modalKey1Input.readOnly = false; }
    if (modalKey2Input) { modalKey2Input.value = ""; modalKey2Input.readOnly = false; }
    modalGenKey1Btn?.classList.add("hidden");
    modalGenKey2Btn?.classList.add("hidden");
    if (modalSubmitBtn) { modalSubmitBtn.textContent = "Войти по ключам"; modalSubmitBtn.classList.remove("hidden"); }
  } else if (mode === "view" && activeChat?.type === "room") {
    const room = roomsMap[activeChat.id];
    if (modalTitleEl) modalTitleEl.textContent = `Ключи комнаты «${activeChat.title}»`;
    modalNameGroup?.classList.add("hidden");
    if (modalKey1Input) { modalKey1Input.value = room?.key1 || "—"; modalKey1Input.readOnly = true; }
    if (modalKey2Input) { modalKey2Input.value = room?.key2 || "—"; modalKey2Input.readOnly = true; }
    modalGenKey1Btn?.classList.add("hidden");
    modalGenKey2Btn?.classList.add("hidden");
    modalSubmitBtn?.classList.add("hidden");
  }
}

createRoomOpenBtn?.addEventListener("click", () => openRoomModal("create"));
joinRoomOpenBtn?.addEventListener("click", () => openRoomModal("join"));
showKeysBtn?.addEventListener("click", () => openRoomModal("view"));
modalCloseBtn?.addEventListener("click", () => modalBackdrop?.classList.add("hidden"));
modalBackdrop?.addEventListener("click", (e) => {
  if (e.target === modalBackdrop) modalBackdrop.classList.add("hidden");
});

modalGenKey1Btn?.addEventListener("click", () => {
  if (modalKey1Input) modalKey1Input.value = randomKey(6);
});
modalGenKey2Btn?.addEventListener("click", () => {
  if (modalKey2Input) modalKey2Input.value = randomKey(6);
});

modalSubmitBtn?.addEventListener("click", async () => {
  if (!currentUser) return;
  const key1 = (modalKey1Input?.value || "").trim().toUpperCase();
  const key2 = (modalKey2Input?.value || "").trim().toUpperCase();

  if (modalMode === "create") {
    const name = (modalRoomNameInput?.value || "").trim();
    if (!name || !key1 || !key2) {
      alert("Заполните название комнаты и оба ключа!");
      return;
    }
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
      joinedAt: Date.now(),
      name
    });
    modalBackdrop?.classList.add("hidden");
    openRoomChat(roomId, name);
  } else if (modalMode === "join") {
    if (!key1 || !key2) {
      alert("Введите оба ключа доступа!");
      return;
    }
    const snap = await get(ref(db, "rooms"));
    const allRooms = snap.val() || {};
    const foundEntry = Object.entries(allRooms).find(([, r]) => {
      const rk1 = String(r.key1 || "").trim().toUpperCase();
      const rk2 = String(r.key2 || "").trim().toUpperCase();
      return (rk1 === key1 && rk2 === key2) || (rk1 === key2 && rk2 === key1);
    });

    if (!foundEntry) {
      alert("Комната с такими ключами не найдена!");
      return;
    }

    const [roomId, room] = foundEntry;
    await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), {
      joinedAt: Date.now(),
      name: room.name || roomId
    });
    modalBackdrop?.classList.add("hidden");
    openRoomChat(roomId, room.name || roomId);
  }
});

// ==================== AUTH STATE & DATA SYNC ====================
onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (!user) {
    authScreen?.classList.remove("hidden");
    appScreen?.classList.add("hidden");
    document.body.classList.remove("mobile-chat-open");
    return;
  }

  authScreen?.classList.add("hidden");
  appScreen?.classList.remove("hidden");

  const userRef = ref(db, `users/${user.uid}`);
  const snap = await get(userRef);
  if (!snap.exists()) {
    const fallbackNick = user.displayName || (user.email ? user.email.split("@")[0] : "Хомяк");
    currentProfile = {
      uid: user.uid,
      nick: fallbackNick,
      nickname: fallbackNick,
      email: user.email || "",
      online: true
    };
    await set(userRef, currentProfile);
  } else {
    currentProfile = snap.val();
    await update(userRef, { online: true });
  }

  const displayNick = getUserDisplayName(currentProfile);
  if (myNameEl) myNameEl.textContent = displayNick;
  if (myStatusEl) myStatusEl.textContent = "В сети";
  if (myAvatarEl) myAvatarEl.textContent = displayNick[0].toUpperCase();

  initDataListeners();
  initStickerUI();
  fetchStickersFromGitHub();
  initBattleship();
  initFruitGame();
});

function initDataListeners() {
  onValue(ref(db, "users"), (snap) => {
    usersMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
    if (activeChat?.type === "dm" && chatHeaderSubEl) {
      const peer = usersMap[activeChat.peerUid];
      chatHeaderSubEl.textContent = peer?.online ? "Онлайн" : "Не в сети";
    }
  });

  onValue(ref(db, `userDms/${currentUser.uid}`), (snap) => {
    userDmsMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
  });

  onValue(ref(db, "rooms"), (snap) => {
    roomsMap = snap.val() || {};
    renderRoomsList();
  });

  onValue(ref(db, `userRooms/${currentUser.uid}`), (snap) => {
    userRoomsMap = snap.val() || {};
    renderRoomsList();
  });
}

// ==================== RENDER USERS, DMS & ROOMS ====================
function renderUsersAndDms() {
  if (!currentUser) return;
  const q = (userSearchInput?.value || "").trim().toLowerCase();

  // 1. Найденные пользователи (поиск по никам)
  if (foundUsersListEl) {
    foundUsersListEl.innerHTML = "";
    const foundTitle = foundUsersListEl.previousElementSibling;
    const matches = Object.entries(usersMap).filter(([uid, u]) => {
      if (uid === currentUser.uid) return false;
      if (!q) return false;
      const name = getUserDisplayName(u).toLowerCase();
      return name.includes(q);
    });

    if (foundTitle) foundTitle.classList.toggle("hidden", matches.length === 0);
    foundUsersListEl.classList.toggle("hidden", matches.length === 0);

    matches.forEach(([uid, u]) => {
      const name = getUserDisplayName(u);
      const item = document.createElement("div");
      item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
      item.innerHTML = `
        <div class="chat-item-avatar">${escapeHtml(name[0].toUpperCase())}</div>
        <div class="chat-item-info">
          <div class="chat-item-title">${escapeHtml(name)}</div>
          <div class="chat-item-sub">${u.online ? "Онлайн" : "Не в сети"}</div>
        </div>
      `;
      item.addEventListener("click", () => openDmChat(uid));
      foundUsersListEl.appendChild(item);
    });
  }

  // 2. Мои переписки
  if (myDmsListEl) {
    myDmsListEl.innerHTML = "";
    const dmEntries = Object.entries(userDmsMap)
      .filter(([uid]) => uid !== currentUser.uid)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));

    if (dmEntries.length === 0) {
      myDmsListEl.innerHTML = `<div class="chat-item-sub" style="padding: 8px 4px;">Пока нет переписок. Введите ник в поиске выше!</div>`;
      return;
    }

    dmEntries.forEach(([uid, dmInfo]) => {
      const u = usersMap[uid];
      const name = getUserDisplayName(u);
      if (q && !name.toLowerCase().includes(q)) return;

      const item = document.createElement("div");
      item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
      item.innerHTML = `
        <div class="chat-item-avatar">${escapeHtml(name[0].toUpperCase())}</div>
        <div class="chat-item-info">
          <div class="chat-item-title">${escapeHtml(name)}</div>
          <div class="chat-item-sub">${escapeHtml(dmInfo.lastMessage || (u?.online ? "Онлайн" : "Не в сети"))}</div>
        </div>
      `;
      item.addEventListener("click", () => openDmChat(uid));
      myDmsListEl.appendChild(item);
    });
  }
}

function renderRoomsList() {
  if (!myRoomsListEl || !currentUser) return;
  myRoomsListEl.innerHTML = "";

  // Показываем комнаты, в которые пользователь вошёл, или которые создал
  const visibleRooms = Object.entries(roomsMap).filter(([roomId, room]) => {
    return Boolean(userRoomsMap[roomId]) || room.createdBy === currentUser.uid;
  });

  if (visibleRooms.length === 0) {
    myRoomsListEl.innerHTML = `<div class="chat-item-sub" style="padding: 8px 4px;">Нет открытых комнат. Создайте комнату или войдите по двум ключам!</div>`;
    return;
  }

  visibleRooms.forEach(([roomId, room]) => {
    const title = room.name || roomId;
    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "room" && activeChat?.id === roomId ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">🔐</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(title)}</div>
        <div class="chat-item-sub">Закрытая комната</div>
      </div>
    `;
    item.addEventListener("click", () => openRoomChat(roomId, title));
    myRoomsListEl.appendChild(item);
  });
}

// ==================== CHAT VIEW & MESSAGES ====================
function openDmChat(peerUid) {
  const dmId = getDmId(currentUser.uid, peerUid);
  const peer = usersMap[peerUid];
  const title = getUserDisplayName(peer);
  activeChat = {
    type: "dm",
    id: dmId,
    peerUid,
    title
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
  emptyStateEl?.classList.add("hidden");
  chatViewEl?.classList.remove("hidden");
  document.body.classList.add("mobile-chat-open");

  if (chatHeaderTitleEl) chatHeaderTitleEl.textContent = activeChat.title;
  if (chatHeaderSubEl) {
    if (activeChat.type === "dm") {
      const peer = usersMap[activeChat.peerUid];
      chatHeaderSubEl.textContent = peer?.online ? "Онлайн" : "Не в сети";
    } else {
      chatHeaderSubEl.textContent = "Закрытая комната с двумя ключами";
    }
  }
  if (showKeysBtn) {
    showKeysBtn.classList.toggle("hidden", activeChat.type !== "room");
  }
}

backBtn?.addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

function subscribeMessages(dbRef) {
  if (activeMessagesRef) off(activeMessagesRef);
  activeMessagesRef = query(dbRef, limitToLast(100));
  onValue(activeMessagesRef, (snap) => {
    renderMessages(snap.val() || {});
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
  if (!messagesBoxEl) return;
  messagesBoxEl.innerHTML = "";

  Object.entries(msgs).forEach(([, m]) => {
    const isOwn = m.senderId === currentUser.uid;
    const row = document.createElement("div");
    // Классы строго из style.css: msg-row own / msg-row other
    row.className = "msg-row " + (isOwn ? "own" : "other");

    const senderName = m.senderName || getUserDisplayName(usersMap[m.senderId]);
    const authorHtml = (!isOwn && activeChat?.type === "room")
      ? `<div class="msg-author">${escapeHtml(senderName)}</div>`
      : "";

    if (m.type === "battle_invite" && m.battleId) {
      const battle = battlesMap[m.battleId];
      const status = battle?.status || "expired";
      let actionHtml = "";

      if (status === "pending") {
        if (!isOwn) {
          actionHtml = `
            <div class="battle-chat-actions">
              <button type="button" class="btn-primary btn-small" data-accept-battle="${m.battleId}">⚔️ Принять бой</button>
              <button type="button" class="btn-secondary btn-small" data-decline-battle="${m.battleId}">✕</button>
            </div>
          `;
        } else {
          actionHtml = `
            <div class="battle-chat-actions">
              <span class="battle-chat-desc">Ожидание соперника...</span>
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
        actionHtml = `<div class="battle-chat-desc">Партия завершена</div>`;
      }

      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <div class="battle-chat-card">
            <div class="battle-chat-title">🚢 Вызов в «Морской бой»</div>
            <div class="battle-chat-desc">${escapeHtml(senderName)} предлагает сыграть!</div>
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
    } else if (m.imageUrl || m.image) {
      const imgSrc = m.imageUrl || m.image;
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <img class="msg-img" src="${escapeHtml(imgSrc)}" alt="Фото" loading="lazy" />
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

    messagesBoxEl.appendChild(row);
  });

  messagesBoxEl.querySelectorAll(".msg-img").forEach((img) => {
    img.addEventListener("click", () => {
      if (lightboxImg && lightboxBackdrop) {
        lightboxImg.src = img.src;
        lightboxBackdrop.classList.remove("hidden");
      }
    });
  });

  messagesBoxEl.querySelectorAll("[data-accept-battle]").forEach((btn) => {
    btn.addEventListener("click", () => acceptBattle(btn.dataset.acceptBattle));
  });
  messagesBoxEl.querySelectorAll("[data-decline-battle]").forEach((btn) => {
    btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.declineBattle));
  });
  messagesBoxEl.querySelectorAll("[data-open-battle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeBattleId = btn.dataset.openBattle;
      switchSidebarTab(2);
      renderBattleshipUI();
    });
  });

  messagesBoxEl.scrollTop = messagesBoxEl.scrollHeight;
}

async function handleSendText() {
  const text = (msgTextarea?.value || "").trim();
  if (!text || !activeChat) return;
  msgTextarea.value = "";
  msgTextarea.style.height = "42px";
  await sendChatMessage({ text });
}

sendMsgBtn?.addEventListener("click", handleSendText);
msgTextarea?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    handleSendText();
  }
});
msgTextarea?.addEventListener("input", () => {
  msgTextarea.style.height = "42px";
  msgTextarea.style.height = Math.min(msgTextarea.scrollHeight, 120) + "px";
});

// Прикрепление фото через скрытый file input
attachBtn?.addEventListener("click", () => {
  if (!activeChat) return;
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      await sendChatMessage({ imageUrl: reader.result, text: "" });
    };
    reader.readAsDataURL(file);
  };
  fileInput.click();
});

async function sendChatMessage(payload) {
  if (!activeChat || !currentUser) return;
  const senderName = getUserDisplayName(currentProfile);
  const msgData = {
    senderId: currentUser.uid,
    senderName,
    timestamp: Date.now(),
    ...payload
  };

  if (activeChat.type === "dm") {
    const dmId = activeChat.id;
    await push(ref(db, `dms/${dmId}/messages`), msgData);
    const preview = payload.type === "sticker" ? "🐾 Стикер" : (payload.imageUrl ? "📷 Фото" : (payload.text || "Сообщение"));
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
  if (!stickerPickerEl || stickerPickerEl.dataset.init) return;
  stickerPickerEl.dataset.init = "1";

  stickerToggleBtn?.addEventListener("click", () => {
    stickerPickerEl.classList.toggle("hidden");
    if (!stickerPickerEl.classList.contains("hidden")) {
      renderStickerPicker();
    }
  });

  stickerCloseBtn?.addEventListener("click", () => {
    stickerPickerEl.classList.add("hidden");
  });
}

function renderStickerPicker() {
  if (!stickerGridEl) return;
  stickerGridEl.innerHTML = "";

  if (!loadedStickers.length) {
    stickerGridEl.innerHTML = `<div class="chat-item-sub">Нет стикеров</div>`;
    return;
  }

  loadedStickers.forEach((src) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "sticker-item";
    item.innerHTML = `<img src="${escapeHtml(src)}" alt="sticker" loading="lazy" />`;
    item.addEventListener("click", async () => {
      stickerPickerEl?.classList.add("hidden");
      await sendChatMessage({
        type: "sticker",
        stickerUrl: src,
        text: src
      });
    });
    stickerGridEl.appendChild(item);
  });
}

// ==================== BATTLESHIP GAME ====================
const SHIP_SIZES = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];

const bsCard = otherPane?.querySelectorAll(".game-card")[0];
const bsSections = bsCard ? Array.from(bsCard.querySelectorAll(".bs-section")) : [];
const bsLobbyEl = bsSections[0];
const bsWaitingEl = bsSections[1];
const bsSetupEl = bsSections[2];
const bsPlayEl = bsSections[3];

const bsResetTopBtn = bsCard ? findBtnByText(bsCard, "Выйти") : null;
const bsPeerSelect = bsLobbyEl?.querySelector("select");
const bsChallengeBtn = bsLobbyEl ? findBtnByText(bsLobbyEl, "Вызов") : null;
const bsInvitesListEl = bsLobbyEl?.querySelector(".bs-invites-list");
const bsCancelWaitBtn = bsWaitingEl ? findBtnByText(bsWaitingEl, "Отменить") : null;

const bsGrids = bsCard ? Array.from(bsCard.querySelectorAll(".bs-grid")) : [];
const bsSetupGridEl = bsGrids[0];
const bsEnemyGridEl = bsGrids[1];
const bsOwnGridEl = bsGrids[2];

const bsRandomBtn = bsSetupEl ? findBtnByText(bsSetupEl, "Случайно") : null;
const bsReadyBtn = bsSetupEl ? findBtnByText(bsSetupEl, "Готов") : null;
const bsTurnBannerEl = bsPlayEl?.querySelector(".bs-turn-banner");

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
  if (!bsCard || bsCard.dataset.init) return;
  bsCard.dataset.init = "1";

  localSetupShips = generateRandomFleet();
  renderSetupGrid();

  bsResetTopBtn?.addEventListener("click", async () => {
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

  bsChallengeBtn?.addEventListener("click", async () => {
    const peerUid = bsPeerSelect?.value;
    if (!peerUid || !currentUser) return;
    const battleId = getDmId(currentUser.uid, peerUid);
    await set(ref(db, `battles/${battleId}`), {
      id: battleId,
      challenger: currentUser.uid,
      opponent: peerUid,
      status: "pending",
      turn: currentUser.uid,
      createdAt: Date.now(),
      boards: {}
    });
    activeBattleId = battleId;

    const dmId = getDmId(currentUser.uid, peerUid);
    const senderName = getUserDisplayName(currentProfile);
    await push(ref(db, `dms/${dmId}/messages`), {
      type: "battle_invite",
      battleId,
      senderId: currentUser.uid,
      senderName,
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

  bsCancelWaitBtn?.addEventListener("click", async () => {
    if (activeBattleId) await cancelOrDeclineBattle(activeBattleId);
  });

  bsRandomBtn?.addEventListener("click", () => {
    localSetupShips = generateRandomFleet();
    renderSetupGrid();
  });

  bsReadyBtn?.addEventListener("click", async () => {
    if (!currentUser) return;
    if (!activeBattleId) {
      const placingEntry = Object.entries(battlesMap).find(
        ([id, b]) => id.includes(currentUser.uid) && b.status === "placing"
      );
      if (placingEntry) activeBattleId = placingEntry[0];
    }

    if (!activeBattleId || !battlesMap[activeBattleId]) {
      alert("Сначала бросьте вызов другу или примите приглашение!");
      return;
    }

    const battle = battlesMap[activeBattleId];
    if (!localSetupShips.length) localSetupShips = generateRandomFleet();

    await set(ref(db, `battles/${activeBattleId}/boards/${currentUser.uid}`), {
      ships: localSetupShips,
      hits: [],
      misses: [],
      ready: true
    });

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
  });
}

function updateBattleshipPeerSelect() {
  if (!bsPeerSelect || !currentUser) return;
  const prevVal = bsPeerSelect.value;
  bsPeerSelect.innerHTML = `<option value="">Выберите контакт...</option>`;

  const candidateUids = new Set([...Object.keys(userDmsMap), ...Object.keys(usersMap)]);
  candidateUids.forEach((uid) => {
    if (uid === currentUser.uid) return;
    const u = usersMap[uid];
    if (!u) return;
    const opt = document.createElement("option");
    opt.value = uid;
    opt.textContent = getUserDisplayName(u);
    bsPeerSelect.appendChild(opt);
  });

  if (prevVal) bsPeerSelect.value = prevVal;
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
  await update(ref(db, `battles/${battleId}`), { status: "placing" });
  switchSidebarTab(2);
  renderBattleshipUI();
}

async function cancelOrDeclineBattle(battleId) {
  await remove(ref(db, `battles/${battleId}`)).catch(() => {});
  if (activeBattleId === battleId) activeBattleId = null;
  renderBattleshipUI();
}

function renderSetupGrid() {
  if (!bsSetupGridEl) return;
  bsSetupGridEl.innerHTML = "";
  const shipCells = new Set(localSetupShips.flat());

  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = document.createElement("div");
      cell.className = "bs-cell" + (shipCells.has(`${r},${c}`) ? " ship" : "");
      bsSetupGridEl.appendChild(cell);
    }
  }
}

function renderBattleshipUI() {
  if (!bsLobbyEl) return;

  if (bsInvitesListEl && currentUser) {
    bsInvitesListEl.innerHTML = "";
    Object.entries(battlesMap).forEach(([id, b]) => {
      if (b.opponent === currentUser.uid && b.status === "pending") {
        const challengerName = getUserDisplayName(usersMap[b.challenger]);
        const div = document.createElement("div");
        div.className = "bs-invite-item";
        div.innerHTML = `
          <span>⚔️ <b>${escapeHtml(challengerName)}</b> вызывает вас!</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn-primary btn-small" data-in-accept="${id}">Принять</button>
            <button type="button" class="btn-secondary btn-small" data-in-decline="${id}">✕</button>
          </div>
        `;
        bsInvitesListEl.appendChild(div);
      }
    });

    bsInvitesListEl.querySelectorAll("[data-in-accept]").forEach((btn) => {
      btn.addEventListener("click", () => acceptBattle(btn.dataset.inAccept));
    });
    bsInvitesListEl.querySelectorAll("[data-in-decline]").forEach((btn) => {
      btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.inDecline));
    });
  }

  const battle = activeBattleId ? battlesMap[activeBattleId] : null;
  bsLobbyEl.classList.add("hidden");
  bsWaitingEl?.classList.add("hidden");
  bsSetupEl?.classList.add("hidden");
  bsPlayEl?.classList.add("hidden");

  if (!battle) {
    bsLobbyEl.classList.remove("hidden");
    return;
  }

  if (battle.status === "pending") {
    bsWaitingEl?.classList.remove("hidden");
  } else if (battle.status === "placing") {
    bsSetupEl?.classList.remove("hidden");
    renderSetupGrid();
    const myBoard = battle.boards?.[currentUser.uid];
    if (bsReadyBtn) {
      bsReadyBtn.textContent = myBoard?.ready ? "⏳ Ждём соперника..." : "✅ Готов";
      bsReadyBtn.disabled = Boolean(myBoard?.ready);
    }
  } else if (battle.status === "playing" || battle.status === "finished") {
    bsPlayEl?.classList.remove("hidden");
    renderPlayGrids(battle);
  }
}

function renderPlayGrids(battle) {
  if (!bsEnemyGridEl || !bsOwnGridEl) return;

  const otherUid = battle.challenger === currentUser.uid ? battle.opponent : battle.challenger;
  const myBoard = battle.boards?.[currentUser.uid] || { ships: [], hits: [], misses: [] };
  const enemyBoard = battle.boards?.[otherUid] || { ships: [], hits: [], misses: [] };

  const myShips = new Set((myBoard.ships || []).flat());
  const myHits = new Set(myBoard.hits || []);
  const myMisses = new Set(myBoard.misses || []);

  const enemyHits = new Set(enemyBoard.hits || []);
  const enemyMisses = new Set(enemyBoard.misses || []);

  if (bsTurnBannerEl) {
    bsTurnBannerEl.classList.remove("my-turn", "enemy-turn");
    if (battle.status === "finished") {
      bsTurnBannerEl.textContent = battle.winner === currentUser.uid ? "🏆 Вы победили!" : "💥 Вы проиграли!";
      bsTurnBannerEl.classList.add(battle.winner === currentUser.uid ? "my-turn" : "enemy-turn");
    } else if (battle.turn === currentUser.uid) {
      bsTurnBannerEl.textContent = "🎯 Ваш ход! Стреляйте";
      bsTurnBannerEl.classList.add("my-turn");
    } else {
      bsTurnBannerEl.textContent = "⏳ Ход соперника...";
      bsTurnBannerEl.classList.add("enemy-turn");
    }
  }

  bsEnemyGridEl.innerHTML = "";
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
        cell.classList.add("clickable");
        cell.addEventListener("click", () => handleShot(battle, otherUid, key));
      }
      bsEnemyGridEl.appendChild(cell);
    }
  }

  bsOwnGridEl.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (myShips.has(key)) cell.classList.add("ship");
      if (myHits.has(key)) cell.classList.add("hit");
      else if (myMisses.has(key)) cell.classList.add("miss");
      bsOwnGridEl.appendChild(cell);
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
  const canvas = document.getElementById("fruit-canvas");
  if (!canvas || canvas.dataset.init) return;
  canvas.dataset.init = "1";
  const ctx = canvas.getContext("2d");

  const fruitCard = canvas.closest(".game-card");
  const strongEls = fruitCard ? Array.from(fruitCard.querySelectorAll("strong")) : [];
  const scoreEl = strongEls[0];
  const nextEl = strongEls[1];
  const restartBtn = fruitCard ? findBtnByText(fruitCard, "Заново") : null;

  const FRUITS = [
    { r: 12, color: "#ff6b6b", emoji: "🍒", score: 2 },
    { r: 17, color: "#ffa94d", emoji: "🍊", score: 4 },
    { r: 23, color: "#ffd43b", emoji: "🍋", score: 8 },
    { r: 30, color: "#69db7c", emoji: "🍏", score: 16 },
    { r: 38, color: "#4dabf7", emoji: "🫐", score: 32 },
    { r: 47, color: "#9775fa", emoji: "🍇", score: 64 }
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
    if (nextEl) nextEl.textContent = FRUITS[nextLevel].emoji;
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
    if (nextEl) nextEl.textContent = FRUITS[nextLevel].emoji;
  });

  function step() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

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
