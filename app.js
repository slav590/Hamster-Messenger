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

    if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);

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
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function byText(selector, textPart) {
  return qsa(selector).find((el) => el.textContent.trim().includes(textPart));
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

function genRoomKey() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let res = "";
  for (let i = 0; i < 6; i++) res += chars[Math.floor(Math.random() * chars.length)];
  return res;
}

function renderAvatarContent(el, profileOrName, fallbackChar = "🐹") {
  if (!el) return;
  const avatarUrl = typeof profileOrName === "object" ? profileOrName?.avatar : null;
  const name = typeof profileOrName === "object" ? profileOrName?.nick : profileOrName;
  if (avatarUrl) {
    el.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="avatar" />`;
  } else {
    el.textContent = name ? name[0].toUpperCase() : fallbackChar;
  }
}

// ==================== AUTH & TABS ====================
const authScreen = $("auth-screen");
const appScreen = $("app-screen");
const authTabs = qsa(".auth-tab");
const authForm = qs("#auth-screen form") || qs("form");
const authInputs = authScreen ? qsa("input", authScreen) : [];
const nickGroup = authInputs[0]?.closest(".form-group") || authInputs[0]?.parentElement;
const nickInput = authInputs[0];
const emailInput = authInputs[1];
const passInput = authInputs[2];
const authSubmitBtn = authScreen ? qs(".btn-primary", authScreen) : null;
const authError = authScreen ? qs(".error-msg", authScreen) : null;

let authMode = "login"; // 'login' | 'register'

function setAuthMode(mode) {
  authMode = mode;
  authTabs.forEach((tab, idx) => {
    const isReg = tab.textContent.includes("Рег") || idx === 1;
    tab.classList.toggle("active", mode === "register" ? isReg : !isReg);
  });
  if (nickGroup) nickGroup.classList.toggle("hidden", mode === "login");
  if (authSubmitBtn) authSubmitBtn.textContent = mode === "login" ? "Войти" : "Зарегистрироваться";
  if (authError) authError.textContent = "";
}

if (authTabs.length >= 2) {
  setAuthMode("login");
  authTabs.forEach((tab) => {
    tab.addEventListener("click", (e) => {
      e.preventDefault();
      setAuthMode(tab.textContent.includes("Рег") ? "register" : "login");
    });
  });
}

if (authForm) {
  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = (emailInput?.value || "").trim();
    const password = passInput?.value || "";
    const nick = (nickInput?.value || "").trim();

    if (!email || !password) {
      if (authError) authError.textContent = "Введите Email и пароль";
      return;
    }

    try {
      if (authError) authError.textContent = "";
      if (authSubmitBtn) authSubmitBtn.disabled = true;

      if (authMode === "login") {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        if (!nick) {
          if (authError) authError.textContent = "Введите никнейм";
          return;
        }
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        await updateProfile(cred.user, { displayName: nick });
        await set(ref(db, `users/${cred.user.uid}`), {
          uid: cred.user.uid,
          nick,
          email,
          online: true,
          createdAt: Date.now()
        });
      }
    } catch (err) {
      if (authError) authError.textContent = "Ошибка: " + err.message;
    } finally {
      if (authSubmitBtn) authSubmitBtn.disabled = false;
    }
  });
}

// Кнопка Выйти в шапке сайдбара
const logoutBtn = byText(".sidebar-header button", "Выйти");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    if (currentUser) {
      await update(ref(db, `users/${currentUser.uid}`), { online: false }).catch(() => {});
    }
    await signOut(auth);
  });
}

// Кнопка звука 🔔
const soundBtn = byText(".sidebar-header button", "🔔");
if (soundBtn) {
  soundBtn.addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    soundBtn.classList.toggle("muted", !soundEnabled);
    soundBtn.textContent = soundEnabled ? "🔔" : "🔕";
  });
}

// Смена аватара по клику на свой аватар
const myAvatarEl = qs(".sidebar-header .avatar");
if (myAvatarEl) {
  const avatarFileInput = document.createElement("input");
  avatarFileInput.type = "file";
  avatarFileInput.accept = "image/*";
  avatarFileInput.className = "hidden";
  document.body.appendChild(avatarFileInput);

  myAvatarEl.title = "Нажмите, чтобы сменить аватар";
  myAvatarEl.addEventListener("click", () => avatarFileInput.click());

  avatarFileInput.addEventListener("change", async () => {
    const file = avatarFileInput.files?.[0];
    if (!file || !currentUser) return;
    const dataUrl = await compressImageToDataUrl(file, 200, 0.8);
    await update(ref(db, `users/${currentUser.uid}`), { avatar: dataUrl });
    currentProfile = { ...currentProfile, avatar: dataUrl };
    renderAvatarContent(myAvatarEl, currentProfile);
    avatarFileInput.value = "";
  });
}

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

  const myNameEl = qs(".sidebar-header .user-name");
  const myStatusEl = qs(".sidebar-header .user-status");
  if (myNameEl) myNameEl.textContent = currentProfile.nick || "Хомяк";
  if (myStatusEl) myStatusEl.textContent = "В сети";
  renderAvatarContent(myAvatarEl, currentProfile);

  initNavigationTabs();
  initDataListeners();
  initRoomModals();
  initChatInputAndLightbox();
  initBattleship();
  initFruitGame();
  fetchStickersFromGitHub();
});

// ==================== NAVIGATION TABS ====================
const navTabs = qsa(".nav-tab");
const tabPanes = qsa(".sidebar .tab-pane");

function switchSidebarTab(index) {
  navTabs.forEach((t, i) => t.classList.toggle("active", i === index));
  tabPanes.forEach((p, i) => p.classList.toggle("hidden", i !== index));
}

function initNavigationTabs() {
  if (!navTabs.length || navTabs[0].dataset.bound) return;
  navTabs.forEach((tab, idx) => {
    tab.dataset.bound = "1";
    tab.addEventListener("click", () => switchSidebarTab(idx));
  });
  switchSidebarTab(0);
}

// ==================== USERS, DMS & ROOMS ====================
const dmTabPane = tabPanes[0];
const dmSearchInput = dmTabPane ? qs("input", dmTabPane) : null;
const dmChatLists = dmTabPane ? qsa(".chat-list", dmTabPane) : [];
const foundUsersList = dmChatLists[0];
const myDmsList = dmChatLists[1];

const roomsTabPane = tabPanes[1];
const roomsListEl = roomsTabPane ? qs(".chat-list", roomsTabPane) : null;

function initDataListeners() {
  onValue(ref(db, "users"), (snap) => {
    usersMap = snap.val() || {};
    renderUsersAndDms();
    updateBattleshipPeerSelect();
    if (activeChat?.type === "dm") updateChatHeader();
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

if (dmSearchInput) {
  dmSearchInput.addEventListener("input", () => renderUsersAndDms());
}

function createChatItemElement({ avatarProfile, title, subtitle, isActive, onClick }) {
  const item = document.createElement("div");
  item.className = "chat-item" + (isActive ? " active" : "");

  const av = document.createElement("div");
  av.className = "chat-item-avatar";
  renderAvatarContent(av, avatarProfile, title?.[0]?.toUpperCase() || "?");

  const info = document.createElement("div");
  info.className = "chat-item-info";
  info.innerHTML = `
    <div class="chat-item-title">${escapeHtml(title || "Без имени")}</div>
    <div class="chat-item-sub">${escapeHtml(subtitle || "")}</div>
  `;

  item.appendChild(av);
  item.appendChild(info);
  item.addEventListener("click", onClick);
  return item;
}

function renderUsersAndDms() {
  const queryText = (dmSearchInput?.value || "").trim().toLowerCase();

  // 1. Найденные пользователи
  if (foundUsersList) {
    foundUsersList.innerHTML = "";
    const foundTitle = foundUsersList.previousElementSibling;
    const matchedUsers = Object.values(usersMap).filter((u) => {
      if (!u || u.uid === currentUser?.uid) return false;
      if (!queryText) return false;
      return (u.nick || "").toLowerCase().includes(queryText);
    });

    if (foundTitle) foundTitle.classList.toggle("hidden", matchedUsers.length === 0);
    matchedUsers.forEach((u) => {
      foundUsersList.appendChild(
        createChatItemElement({
          avatarProfile: u,
          title: u.nick || "Пользователь",
          subtitle: u.online ? "В сети" : "Не в сети",
          isActive: activeChat?.type === "dm" && activeChat?.peerUid === u.uid,
          onClick: () => openDmChat(u.uid)
        })
      );
    });
  }

  // 2. Мои переписки
  if (myDmsList) {
    myDmsList.innerHTML = "";
    const dmEntries = Object.entries(userDmsMap).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    dmEntries.forEach(([uid, dmInfo]) => {
      if (uid === currentUser?.uid) return;
      const u = usersMap[uid] || { nick: "Пользователь", online: false };
      if (queryText && !(u.nick || "").toLowerCase().includes(queryText)) return;

      const timeStr = dmInfo.updatedAt ? ` · ${formatTime(dmInfo.updatedAt)}` : "";
      myDmsList.appendChild(
        createChatItemElement({
          avatarProfile: u,
          title: u.nick || "Пользователь",
          subtitle: `${dmInfo.lastMessage || (u.online ? "В сети" : "Не в сети")}${timeStr}`,
          isActive: activeChat?.type === "dm" && activeChat?.peerUid === uid,
          onClick: () => openDmChat(uid)
        })
      );
    });
  }
}

function renderRoomsList() {
  if (!roomsListEl) return;
  roomsListEl.innerHTML = "";

  const memberRoomIds = new Set(Object.keys(userRoomsMap));
  Object.entries(roomsMap).forEach(([id, r]) => {
    if (r.createdBy === currentUser?.uid) memberRoomIds.add(id);
  });

  memberRoomIds.forEach((roomId) => {
    const room = roomsMap[roomId];
    if (!room) return;
    roomsListEl.appendChild(
      createChatItemElement({
        avatarProfile: null,
        title: room.name || roomId,
        subtitle: "Закрытая комната 🔐",
        isActive: activeChat?.type === "room" && activeChat?.id === roomId,
        onClick: () => openRoomChat(roomId, room.name || roomId)
      })
    );
  });
}

// ==================== ROOMS MODALS (2 KEYS) ====================
function initRoomModals() {
  const createRoomOpenBtn = byText(".room-actions button", "Создать");
  const joinRoomOpenBtn = byText(".room-actions button", "Войти");
  const showKeysHeaderBtn = byText(".chat-header-actions button", "Ключи");

  const modals = qsa(".modal-backdrop");
  const primaryModal = modals[0];

  if (!primaryModal || primaryModal.dataset.bound) return;
  primaryModal.dataset.bound = "1";

  const modalTitle = qs(".modal-header h3", primaryModal);
  const closeModalBtn = qs(".close-modal", primaryModal);
  const modalInputs = qsa("input", primaryModal);
  const roomNameGroup = modalInputs[0]?.closest(".form-group") || modalInputs[0]?.parentElement;
  const roomNameInput = modalInputs[0];
  const key1Input = modalInputs[1];
  const key2Input = modalInputs[2];
  const genBtns = qsa(".key-row button", primaryModal);
  const modalSubmitBtn = qs(".btn-primary", primaryModal);

  let modalMode = "create"; // 'create' | 'join' | 'view'

  function openRoomModal(mode) {
    modalMode = mode;
    primaryModal.classList.remove("hidden");

    if (mode === "create") {
      if (modalTitle) modalTitle.textContent = "Создать комнату";
      roomNameGroup?.classList.remove("hidden");
      if (roomNameInput) roomNameInput.value = "";
      if (key1Input) { key1Input.value = genRoomKey(); key1Input.readOnly = false; }
      if (key2Input) { key2Input.value = genRoomKey(); key2Input.readOnly = false; }
      genBtns.forEach((b) => b.classList.remove("hidden"));
      if (modalSubmitBtn) {
        modalSubmitBtn.classList.remove("hidden");
        modalSubmitBtn.textContent = "Открыть комнату";
      }
    } else if (mode === "join") {
      if (modalTitle) modalTitle.textContent = "Войти в комнату по ключам";
      roomNameGroup?.classList.add("hidden");
      if (key1Input) { key1Input.value = ""; key1Input.readOnly = false; }
      if (key2Input) { key2Input.value = ""; key2Input.readOnly = false; }
      genBtns.forEach((b) => b.classList.add("hidden"));
      if (modalSubmitBtn) {
        modalSubmitBtn.classList.remove("hidden");
        modalSubmitBtn.textContent = "Войти в комнату";
      }
    } else if (mode === "view" && activeChat?.type === "room") {
      const room = roomsMap[activeChat.id] || {};
      if (modalTitle) modalTitle.textContent = `Ключи: ${room.name || "Комната"}`;
      roomNameGroup?.classList.add("hidden");
      if (key1Input) { key1Input.value = room.key1 || ""; key1Input.readOnly = true; }
      if (key2Input) { key2Input.value = room.key2 || ""; key2Input.readOnly = true; }
      genBtns.forEach((b) => b.classList.add("hidden"));
      if (modalSubmitBtn) modalSubmitBtn.classList.add("hidden");
    }
  }

  closeModalBtn?.addEventListener("click", () => primaryModal.classList.add("hidden"));
  primaryModal.addEventListener("click", (e) => {
    if (e.target === primaryModal) primaryModal.classList.add("hidden");
  });

  genBtns[0]?.addEventListener("click", (e) => {
    e.preventDefault();
    if (key1Input) key1Input.value = genRoomKey();
  });
  genBtns[1]?.addEventListener("click", (e) => {
    e.preventDefault();
    if (key2Input) key2Input.value = genRoomKey();
  });

  createRoomOpenBtn?.addEventListener("click", () => openRoomModal("create"));
  joinRoomOpenBtn?.addEventListener("click", () => openRoomModal("join"));
  showKeysHeaderBtn?.addEventListener("click", () => openRoomModal("view"));

  modalSubmitBtn?.addEventListener("click", async (e) => {
    e.preventDefault();
    const k1 = (key1Input?.value || "").trim().toUpperCase();
    const k2 = (key2Input?.value || "").trim().toUpperCase();

    if (!k1 || !k2) {
      alert("Заполните оба ключа!");
      return;
    }

    if (modalMode === "create") {
      const name = (roomNameInput?.value || "").trim() || "Закрытая комната";
      const roomId = "room_" + Date.now();
      await set(ref(db, `rooms/${roomId}`), {
        name,
        key1: k1,
        key2: k2,
        createdBy: currentUser.uid,
        createdAt: Date.now()
      });
      await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), true);
      primaryModal.classList.add("hidden");
      openRoomChat(roomId, name);
    } else if (modalMode === "join") {
      const foundEntry = Object.entries(roomsMap).find(
        ([, r]) => (r.key1 || "").toUpperCase() === k1 && (r.key2 || "").toUpperCase() === k2
      );
      if (!foundEntry) {
        alert("Комната с такими ключами не найдена!");
        return;
      }
      const [roomId, room] = foundEntry;
      await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), true);
      primaryModal.classList.add("hidden");
      openRoomChat(roomId, room.name || roomId);
    }
  });
}

// ==================== CHAT VIEW & MESSAGES ====================
const emptyStateEl = qs(".empty-state");
const chatViewEl = qs(".chat-view");
const backBtn = qs(".back-btn");
const chatHeaderAvatar = qs(".chat-header .chat-item-avatar");
const chatTitleEl = qs(".chat-title");
const chatSubtitleEl = qs(".chat-subtitle");
const showKeysBtn = byText(".chat-header-actions button", "Ключи");
const messagesBox = qs(".messages-box");

backBtn?.addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

function updateChatHeader() {
  if (!activeChat) return;
  if (chatTitleEl) chatTitleEl.textContent = activeChat.title;

  if (activeChat.type === "dm") {
    const peer = usersMap[activeChat.peerUid];
    renderAvatarContent(chatHeaderAvatar, peer, activeChat.title[0]?.toUpperCase() || "?");
    if (chatSubtitleEl) chatSubtitleEl.textContent = peer?.online ? "Онлайн" : "Не в сети";
    showKeysBtn?.classList.add("hidden");
  } else {
    renderAvatarContent(chatHeaderAvatar, null, "#");
    if (chatSubtitleEl) chatSubtitleEl.textContent = "Закрытая комната";
    showKeysBtn?.classList.remove("hidden");
  }
}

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
  emptyStateEl?.classList.add("hidden");
  chatViewEl?.classList.remove("hidden");
  document.body.classList.add("mobile-chat-open");
  updateChatHeader();
}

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
  if (!messagesBox) return;
  messagesBox.innerHTML = "";

  Object.entries(msgs).forEach(([, m]) => {
    const isMe = m.senderId === currentUser?.uid;
    const row = document.createElement("div");
    row.className = "msg-row " + (isMe ? "own" : "other");

    const authorHtml =
      !isMe && activeChat?.type === "room"
        ? `<div class="msg-author">${escapeHtml(m.senderName || "Участник")}</div>`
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
    } else if (m.type === "image" && m.imageUrl) {
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <img class="msg-img" src="${escapeHtml(m.imageUrl)}" alt="Фото" loading="lazy" />
          ${m.text ? `<div class="msg-text">${escapeHtml(m.text)}</div>` : ""}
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
    } else {
      row.innerHTML = `
        ${authorHtml}
        <div class="msg-bubble">
          <div class="msg-text">${escapeHtml(m.text)}</div>
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    }

    messagesBox.appendChild(row);
  });

  qsa("[data-accept-battle]", messagesBox).forEach((btn) => {
    btn.addEventListener("click", () => acceptBattle(btn.dataset.acceptBattle));
  });
  qsa("[data-decline-battle]", messagesBox).forEach((btn) => {
    btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.declineBattle));
  });
  qsa("[data-open-battle]", messagesBox).forEach((btn) => {
    btn.addEventListener("click", () => {
      activeBattleId = btn.dataset.openBattle;
      switchSidebarTab(2);
      document.body.classList.remove("mobile-chat-open");
      renderBattleshipUI();
    });
  });

  qsa(".msg-img", messagesBox).forEach((img) => {
    img.addEventListener("click", () => openLightbox(img.src));
  });

  messagesBox.scrollTop = messagesBox.scrollHeight;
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
    const preview =
      payload.type === "sticker"
        ? "🐾 Стикер"
        : payload.type === "image"
          ? "🖼 Фото"
          : payload.text || "Сообщение";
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

// ==================== CHAT INPUT, ATTACH, STICKERS & LIGHTBOX ====================
const stickerPickerEl = qs(".sticker-picker");
const stickerGridEl = qs(".sticker-grid");
const lightboxEl = qs(".lightbox-backdrop");
const lightboxImg = lightboxEl ? qs("img", lightboxEl) : null;

function openLightbox(src) {
  if (!lightboxEl || !lightboxImg) return;
  lightboxImg.src = src;
  lightboxEl.classList.remove("hidden");
}

function compressImageToDataUrl(file, maxSide = 900, quality = 0.8) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width > height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function initChatInputAndLightbox() {
  const inputBar = qs(".chat-input-bar");
  if (!inputBar || inputBar.dataset.bound) return;
  inputBar.dataset.bound = "1";

  const attachBtn = byText(".chat-input-bar button", "📎");
  const stickerBtn = byText(".chat-input-bar button", "🐾");
  const textarea = qs("textarea", inputBar);
  const sendBtn = qs(".send-btn", inputBar);
  const closeStickerBtn = stickerPickerEl ? qs("button", stickerPickerEl) : null;

  const photoInput = document.createElement("input");
  photoInput.type = "file";
  photoInput.accept = "image/*";
  photoInput.className = "hidden";
  document.body.appendChild(photoInput);

  attachBtn?.addEventListener("click", () => photoInput.click());
  photoInput.addEventListener("change", async () => {
    const file = photoInput.files?.[0];
    if (!file || !activeChat) return;
    const dataUrl = await compressImageToDataUrl(file, 960, 0.82);
    await sendChatMessage({
      type: "image",
      imageUrl: dataUrl,
      text: ""
    });
    photoInput.value = "";
  });

  stickerBtn?.addEventListener("click", () => {
    if (!stickerPickerEl) return;
    stickerPickerEl.classList.toggle("hidden");
    if (!stickerPickerEl.classList.contains("hidden")) {
      renderStickerPicker();
    }
  });

  closeStickerBtn?.addEventListener("click", () => {
    stickerPickerEl?.classList.add("hidden");
  });

  lightboxEl?.addEventListener("click", () => {
    lightboxEl.classList.add("hidden");
  });

  async function handleSend() {
    const text = (textarea?.value || "").trim();
    if (!text || !activeChat) return;
    textarea.value = "";
    textarea.style.height = "42px";
    await sendChatMessage({ text });
  }

  sendBtn?.addEventListener("click", handleSend);
  textarea?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });
  textarea?.addEventListener("input", () => {
    textarea.style.height = "42px";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  });
}

function renderStickerPicker() {
  if (!stickerGridEl) return;
  stickerGridEl.innerHTML = "";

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

const bsCard = tabPanes[2] ? qsa(".game-card", tabPanes[2])[0] : null;
const bsSections = bsCard ? qsa(".bs-section", bsCard) : [];
const bsLobbySec = bsSections[0];
const bsWaitingSec = bsSections[1];
const bsSetupSec = bsSections[2];
const bsPlaySec = bsSections[3];

const bsExitBtn = bsCard ? byText(".game-top button", "Выйти") : null;
const bsPeerSelect = bsLobbySec ? qs("select", bsLobbySec) : null;
const bsChallengeBtn = bsLobbySec ? qs(".btn-primary", bsLobbySec) : null;
const bsInvitesList = bsLobbySec ? qs(".bs-invites-list", bsLobbySec) : null;
const bsCancelBtn = bsWaitingSec ? qs("button", bsWaitingSec) : null;
const bsSetupGrid = bsSetupSec ? qs(".bs-grid", bsSetupSec) : null;
const bsRandomBtn = bsSetupSec ? byText("button", "Случайно") : null;
const bsReadyBtn = bsSetupSec ? byText("button", "Готов") : null;
const bsTurnBanner = bsPlaySec ? qs(".bs-turn-banner", bsPlaySec) : null;
const bsPlayGrids = bsPlaySec ? qsa(".bs-grid", bsPlaySec) : [];
const bsEnemyGrid = bsPlayGrids[0];
const bsOwnGrid = bsPlayGrids[1];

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
  if (!bsCard || bsCard.dataset.bound) return;
  bsCard.dataset.bound = "1";

  localSetupShips = generateRandomFleet();
  renderSetupGrid();

  bsExitBtn?.addEventListener("click", async () => {
    if (activeBattleId) {
      await cancelOrDeclineBattle(activeBattleId);
    }
  });

  bsChallengeBtn?.addEventListener("click", async () => {
    const peerUid = bsPeerSelect?.value;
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

  bsCancelBtn?.addEventListener("click", async () => {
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
      alert("Сначала бросьте вызов другу или примите приглашение в чате!");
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
    if (activeChat?.type === "dm") {
      get(query(ref(db, `dms/${activeChat.id}/messages`), limitToLast(100))).then((mSnap) => {
        if (mSnap.exists()) renderMessages(mSnap.val());
      });
    }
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
    opt.textContent = u.nick || uid.slice(0, 6);
    bsPeerSelect.appendChild(opt);
  });

  if (prevVal) bsPeerSelect.value = prevVal;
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
  await update(ref(db, `battles/${battleId}`), { status: "placing" });
  switchSidebarTab(2);
  document.body.classList.remove("mobile-chat-open");
  renderBattleshipUI();
}

async function cancelOrDeclineBattle(battleId) {
  await remove(ref(db, `battles/${battleId}`)).catch(() => {});
  if (activeBattleId === battleId) activeBattleId = null;
  renderBattleshipUI();
}

function renderSetupGrid() {
  if (!bsSetupGrid) return;
  bsSetupGrid.innerHTML = "";
  const shipCells = new Set(localSetupShips.flat());

  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = document.createElement("div");
      cell.className = "bs-cell" + (shipCells.has(`${r},${c}`) ? " ship" : "");
      bsSetupGrid.appendChild(cell);
    }
  }
}

function renderBattleshipUI() {
  if (!bsLobbySec) return;

  if (bsInvitesList && currentUser) {
    bsInvitesList.innerHTML = "";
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
        bsInvitesList.appendChild(div);
      }
    });

    qsa("[data-in-accept]", bsInvitesList).forEach((btn) => {
      btn.addEventListener("click", () => acceptBattle(btn.dataset.inAccept));
    });
    qsa("[data-in-decline]", bsInvitesList).forEach((btn) => {
      btn.addEventListener("click", () => cancelOrDeclineBattle(btn.dataset.inDecline));
    });
  }

  const battle = activeBattleId ? battlesMap[activeBattleId] : null;
  bsLobbySec.classList.add("hidden");
  bsWaitingSec?.classList.add("hidden");
  bsSetupSec?.classList.add("hidden");
  bsPlaySec?.classList.add("hidden");
  bsExitBtn?.classList.toggle("hidden", !battle);

  if (!battle) {
    bsLobbySec.classList.remove("hidden");
    return;
  }

  if (battle.status === "pending") {
    bsWaitingSec?.classList.remove("hidden");
  } else if (battle.status === "placing") {
    bsSetupSec?.classList.remove("hidden");
    renderSetupGrid();
    const myBoard = battle.boards?.[currentUser.uid];
    if (bsReadyBtn) {
      bsReadyBtn.textContent = myBoard?.ready ? "⏳ Ждём соперника..." : "✅ Готов";
      bsReadyBtn.disabled = Boolean(myBoard?.ready);
    }
  } else if (battle.status === "playing" || battle.status === "finished") {
    bsPlaySec?.classList.remove("hidden");
    renderPlayGrids(battle);
  }
}

function renderPlayGrids(battle) {
  if (!bsEnemyGrid || !bsOwnGrid) return;

  const otherUid = battle.challenger === currentUser.uid ? battle.opponent : battle.challenger;
  const myBoard = battle.boards?.[currentUser.uid] || { ships: [], hits: [], misses: [] };
  const enemyBoard = battle.boards?.[otherUid] || { ships: [], hits: [], misses: [] };

  const myShips = new Set((myBoard.ships || []).flat());
  const myHits = new Set(myBoard.hits || []);
  const myMisses = new Set(myBoard.misses || []);

  const enemyShipsList = enemyBoard.ships || [];
  const enemyHits = new Set(enemyBoard.hits || []);
  const enemyMisses = new Set(enemyBoard.misses || []);

  const sunkEnemyCells = new Set();
  enemyShipsList.forEach((ship) => {
    if (ship.every((c) => enemyHits.has(c))) {
      ship.forEach((c) => sunkEnemyCells.add(c));
    }
  });

  if (bsTurnBanner) {
    bsTurnBanner.classList.remove("my-turn", "enemy-turn");
    if (battle.status === "finished") {
      bsTurnBanner.textContent = battle.winner === currentUser.uid ? "🏆 Вы победили!" : "💥 Вы проиграли!";
      bsTurnBanner.classList.add(battle.winner === currentUser.uid ? "my-turn" : "enemy-turn");
    } else if (battle.turn === currentUser.uid) {
      bsTurnBanner.textContent = "🎯 Ваш ход! Стреляйте";
      bsTurnBanner.classList.add("my-turn");
    } else {
      bsTurnBanner.textContent = "⏳ Ход соперника...";
      bsTurnBanner.classList.add("enemy-turn");
    }
  }

  bsEnemyGrid.classList.add("enemy");
  bsEnemyGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (sunkEnemyCells.has(key)) cell.classList.add("sunk");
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
      bsEnemyGrid.appendChild(cell);
    }
  }

  bsOwnGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (myShips.has(key)) cell.classList.add("ship");
      if (myHits.has(key)) cell.classList.add("hit");
      else if (myMisses.has(key)) cell.classList.add("miss");
      bsOwnGrid.appendChild(cell);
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
  const fruitCard = canvas.closest(".game-card");
  const topSpans = fruitCard ? qsa(".game-top span", fruitCard) : [];
  const scoreEl = topSpans[0] ? qs("b", topSpans[0]) : null;
  const nextEl = topSpans[1] ? qs("b", topSpans[1]) : null;
  const restartBtn = fruitCard ? byText(".game-top button", "Заново") : null;

  const FRUITS = [
    { r: 12, color: "#6366f1", emoji: "🫐", score: 2 },
    { r: 17, color: "#f43f5e", emoji: "🍓", score: 4 },
    { r: 23, color: "#fb923c", emoji: "🍊", score: 8 },
    { r: 30, color: "#facc15", emoji: "🍋", score: 16 },
    { r: 38, color: "#4ade80", emoji: "🍏", score: 32 },
    { r: 47, color: "#16a34a", emoji: "🍉", score: 64 }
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

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    dropX = Math.max(20, Math.min(canvas.width - 20, (e.clientX - rect.left) * scaleX));
  });

  canvas.addEventListener("pointerdown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    dropX = Math.max(20, Math.min(canvas.width - 20, (e.clientX - rect.left) * scaleX));
    const f = FRUITS[nextLevel];
    balls.push({ x: dropX, y: f.r + 6, vx: 0, vy: 0, level: nextLevel, r: f.r });
    nextLevel = Math.floor(Math.random() * 3);
    if (nextEl) nextEl.textContent = FRUITS[nextLevel].emoji;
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
      const f = FRUITS[b.level];
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fillStyle = f.color;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `${Math.round(b.r * 1.1)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(f.emoji, b.x, b.y + 1);
    });

    requestAnimationFrame(step);
  }

  resetGame();
  requestAnimationFrame(step);
}
