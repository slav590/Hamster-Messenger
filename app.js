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
let activeChat = null; // { type: 'dm' | 'room', id: string, peerUid?: string, title: string, key1?: string, key2?: string }
let activeMessagesRef = null;
let activeBattleId = null;
let battlesMap = {};
let localSetupShips = [];
let isRegisterMode = false;
let roomModalMode = "create"; // 'create' | 'join'
let lastSeenMsgTimestamp = Date.now();
let notificationsMuted = false;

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

function getUserDisplayName(userObj, fallback = "Хомяк") {
  if (!userObj) return fallback;
  return userObj.nick || userObj.nickname || userObj.username || userObj.displayName || (userObj.email ? userObj.email.split("@")[0] : fallback);
}

function renderAvatarHtml(userObj, fallbackText = "🐹", isSidebarAvatar = false) {
  const avatarUrl = userObj?.avatar || userObj?.photoURL;
  if (avatarUrl) {
    return `<img src="${escapeHtml(avatarUrl)}" alt="avatar" />`;
  }
  if (isSidebarAvatar && !userObj) return "🐹";
  const name = typeof userObj === "string" ? userObj : getUserDisplayName(userObj, fallbackText);
  return escapeHtml((name || fallbackText)[0].toUpperCase());
}

function getDmId(uid1, uid2) {
  return [uid1, uid2].sort().join("_");
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function generateRandomKey(length = 8) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let res = "";
  for (let i = 0; i < length; i++) {
    res += chars[Math.floor(Math.random() * chars.length)];
  }
  return res;
}

function compressImageToDataUrl(file, maxSize = 900, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width > height) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          } else {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function playNotificationBeep() {
  if (notificationsMuted) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(680, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(920, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch (_) {}
}

// ==================== AUTH & PROFILE ====================
const authScreen = $("auth-screen");
const appScreen = $("app-screen");
const authForm = $("auth-form");
const authError = $("auth-error");
const tabLogin = $("tab-login");
const tabRegister = $("tab-register");
const nickGroup = $("nick-group");
const authSubmit = $("auth-submit");

function setAuthMode(register) {
  isRegisterMode = register;
  tabLogin?.classList.toggle("active", !register);
  tabRegister?.classList.toggle("active", register);
  nickGroup?.classList.toggle("hidden", !register);
  if (authSubmit) authSubmit.textContent = register ? "Зарегистрироваться" : "Войти";
  if (authError) authError.textContent = "";
}

tabLogin?.addEventListener("click", () => setAuthMode(false));
tabRegister?.addEventListener("click", () => setAuthMode(true));

authForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("auth-email")?.value.trim();
  const password = $("auth-pass")?.value;
  const nick = $("auth-nick")?.value.trim();

  if (authError) authError.textContent = "";
  if (authSubmit) authSubmit.disabled = true;

  try {
    if (isRegisterMode) {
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
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (err) {
    if (authError) authError.textContent = "Ошибка: " + err.message;
  } finally {
    if (authSubmit) authSubmit.disabled = false;
  }
});

$("logout-btn")?.addEventListener("click", async () => {
  if (currentUser) {
    await update(ref(db, `users/${currentUser.uid}`), { online: false }).catch(() => {});
  }
  activeChat = null;
  document.body.classList.remove("mobile-chat-open");
  await signOut(auth);
});

$("notif-btn")?.addEventListener("click", async () => {
  if ("Notification" in window && Notification.permission === "default") {
    await Notification.requestPermission().catch(() => {});
  }
  notificationsMuted = !notificationsMuted;
  $("notif-btn").classList.toggle("muted", notificationsMuted);
  $("notif-btn").title = notificationsMuted ? "Звук выключен" : "Уведомления включены";
});

// Смена аватара
$("my-avatar")?.addEventListener("click", () => {
  $("avatar-file-input")?.click();
});

$("avatar-file-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file || !currentUser) return;
  try {
    const dataUrl = await compressImageToDataUrl(file, 256, 0.82);
    await update(ref(db, `users/${currentUser.uid}`), { avatar: dataUrl });
    if (currentProfile) currentProfile.avatar = dataUrl;
    if ($("my-avatar")) $("my-avatar").innerHTML = renderAvatarHtml(currentProfile, "🐹", true);
  } catch (err) {
    alert("Не удалось загрузить аватар: " + err.message);
  } finally {
    e.target.value = "";
  }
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
  lastSeenMsgTimestamp = Date.now();

  const userRef = ref(db, `users/${user.uid}`);
  try {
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
    $("db-warning")?.classList.add("hidden");
  } catch (err) {
    currentProfile = {
      uid: user.uid,
      nick: user.displayName || user.email.split("@")[0],
      email: user.email
    };
    const warn = $("db-warning");
    if (warn) {
      warn.textContent = "Проблема с доступом к базе данных: " + err.message;
      warn.classList.remove("hidden");
    }
  }

  const myNick = getUserDisplayName(currentProfile, "Хомяк");
  if ($("my-name")) $("my-name").textContent = myNick;
  if ($("my-avatar")) $("my-avatar").innerHTML = renderAvatarHtml(currentProfile, myNick, true);

  initDataListeners();
  initBattleship();
  initFruitGame();
  initStickerUI();
  fetchStickersFromGitHub();
});

// ==================== SIDEBAR NAVIGATION ====================
document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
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
    if (currentUser && usersMap[currentUser.uid]) {
      currentProfile = usersMap[currentUser.uid];
      const myNick = getUserDisplayName(currentProfile, "Хомяк");
      if ($("my-name")) $("my-name").textContent = myNick;
      if ($("my-avatar")) $("my-avatar").innerHTML = renderAvatarHtml(currentProfile, myNick, true);
    }
    renderUsersAndDms();
    updateBattleshipPeerSelect();
    if (activeChat?.type === "dm") {
      const peer = usersMap[activeChat.peerUid];
      if ($("chat-header-sub") && !$("chat-header-sub").classList.contains("typing-active")) {
        $("chat-header-sub").textContent = peer?.online ? "В сети" : "Не в сети";
      }
    }
  });

  onValue(ref(db, `userDms/${currentUser.uid}`), (snap) => {
    const prevMap = userDmsMap;
    userDmsMap = snap.val() || {};

    Object.entries(userDmsMap).forEach(([peerUid, info]) => {
      const prevTs = prevMap[peerUid]?.updatedAt || 0;
      if (
        info?.updatedAt &&
        info.updatedAt > prevTs &&
        info.updatedAt > lastSeenMsgTimestamp &&
        info.lastSenderId &&
        info.lastSenderId !== currentUser.uid &&
        !(activeChat?.type === "dm" && activeChat?.peerUid === peerUid)
      ) {
        playNotificationBeep();
      }
    });

    renderUsersAndDms();
    updateBattleshipPeerSelect();
  });

  onValue(ref(db, `userRooms/${currentUser.uid}`), (snap) => {
    userRoomsMap = snap.val() || {};
    renderRoomsList();
  });
}

const searchInput = $("user-search");
searchInput?.addEventListener("input", () => renderUsersAndDms());

function renderUsersAndDms() {
  const searchWrap = $("search-results-wrap");
  const searchResultsEl = $("search-results");
  const dmListEl = $("dm-list");
  if (!dmListEl) return;

  const queryText = (searchInput?.value || "").trim().toLowerCase();

  if (searchWrap && searchResultsEl) {
    searchResultsEl.innerHTML = "";
    if (queryText.length > 0) {
      const matchedUids = Object.keys(usersMap).filter((uid) => {
        if (uid === currentUser.uid) return false;
        const u = usersMap[uid];
        const nick = getUserDisplayName(u, "").toLowerCase();
        const email = (u.email || "").toLowerCase();
        return nick.includes(queryText) || email.includes(queryText);
      });

      searchWrap.classList.remove("hidden");
      if (matchedUids.length === 0) {
        searchResultsEl.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px 4px;">Никого не найдено</div>`;
      } else {
        matchedUids.forEach((uid) => {
          const u = usersMap[uid];
          const nick = getUserDisplayName(u, "Пользователь");
          const item = document.createElement("div");
          item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
          item.innerHTML = `
            <div class="chat-item-avatar">${renderAvatarHtml(u, nick)}</div>
            <div class="chat-item-info">
              <div class="chat-item-title">${escapeHtml(nick)}</div>
              <div class="chat-item-sub">${u.online ? "В сети" : "Нажмите, чтобы написать"}</div>
            </div>
          `;
          item.addEventListener("click", () => openDmChat(uid));
          searchResultsEl.appendChild(item);
        });
      }
    } else {
      searchWrap.classList.add("hidden");
    }
  }

  dmListEl.innerHTML = "";
  const dmEntries = Object.entries(userDmsMap)
    .filter(([uid]) => uid !== currentUser.uid)
    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));

  if (dmEntries.length === 0) {
    dmListEl.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px 4px;">Пока нет переписок. Найдите друга через поиск выше!</div>`;
    return;
  }

  dmEntries.forEach(([uid, dmInfo]) => {
    const u = usersMap[uid] || { nick: dmInfo.peerName || "Пользователь", online: false };
    const nick = getUserDisplayName(u, dmInfo.peerName || "Пользователь");
    const timeStr = formatTime(dmInfo.updatedAt);
    const subText = dmInfo.lastMessage
      ? `${dmInfo.lastMessage}${timeStr ? " • " + timeStr : ""}`
      : (u.online ? "В сети" : "Не в сети");

    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "dm" && activeChat?.peerUid === uid ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">${renderAvatarHtml(u, nick)}</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(nick)}</div>
        <div class="chat-item-sub">${escapeHtml(subText)}</div>
      </div>
    `;
    item.addEventListener("click", () => openDmChat(uid));
    dmListEl.appendChild(item);
  });
}

// ==================== ROOMS WITH TWO KEYS ====================
function renderRoomsList() {
  const listEl = $("room-list");
  if (!listEl) return;
  listEl.innerHTML = "";

  const entries = Object.entries(userRoomsMap).sort((a, b) => (b[1]?.joinedAt || 0) - (a[1]?.joinedAt || 0));
  if (entries.length === 0) {
    listEl.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px 4px;">Нет сохранённых комнат. Создайте новую или войдите по двум ключам.</div>`;
    return;
  }

  entries.forEach(([roomId, roomInfo]) => {
    const title = roomInfo.name || roomId;
    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat?.type === "room" && activeChat?.id === roomId ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">🔐</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(title)}</div>
        <div class="chat-item-sub">Закрытая комната (2 ключа)</div>
      </div>
    `;
    item.addEventListener("click", () => openRoomChat(roomId, title, roomInfo.key1, roomInfo.key2));
    listEl.appendChild(item);
  });
}

function openRoomModal(mode) {
  roomModalMode = mode;
  const modal = $("room-modal");
  const titleEl = $("room-modal-title");
  const submitEl = $("room-modal-submit");
  const nameInput = $("room-name-input");
  const key1Input = $("room-key1-input");
  const key2Input = $("room-key2-input");

  if (nameInput) nameInput.value = "";
  if (mode === "create") {
    if (titleEl) titleEl.textContent = "Создать комнату";
    if (submitEl) submitEl.textContent = "Создать и открыть";
    if (key1Input) key1Input.value = generateRandomKey(8);
    if (key2Input) key2Input.value = generateRandomKey(8);
  } else {
    if (titleEl) titleEl.textContent = "Войти в комнату по ключам";
    if (submitEl) submitEl.textContent = "Войти в комнату";
    if (key1Input) key1Input.value = "";
    if (key2Input) key2Input.value = "";
  }

  modal?.classList.remove("hidden");
}

$("open-create-room")?.addEventListener("click", () => openRoomModal("create"));
$("open-join-room")?.addEventListener("click", () => openRoomModal("join"));
$("close-room-modal")?.addEventListener("click", () => $("room-modal")?.classList.add("hidden"));

$("room-modal")?.addEventListener("click", (e) => {
  if (e.target === $("room-modal")) {
    $("room-modal")?.classList.add("hidden");
  }
});

document.querySelectorAll(".gen-key-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetInput = $(btn.dataset.target);
    if (targetInput) targetInput.value = generateRandomKey(8);
  });
});

$("room-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return;

  const name = $("room-name-input")?.value.trim();
  const key1 = $("room-key1-input")?.value.trim();
  const key2 = $("room-key2-input")?.value.trim();
  if (!name || !key1 || !key2) return;

  const submitBtn = $("room-modal-submit");
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (roomModalMode === "create") {
      const roomId = "room_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
      const roomData = {
        name,
        key1,
        key2,
        createdBy: currentUser.uid,
        createdAt: Date.now()
      };
      await set(ref(db, `rooms/${roomId}`), roomData);
      await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), {
        name,
        key1,
        key2,
        joinedAt: Date.now()
      });
      $("room-modal")?.classList.add("hidden");
      openRoomChat(roomId, name, key1, key2);
    } else {
      const roomsSnap = await get(ref(db, "rooms"));
      const allRooms = roomsSnap.val() || {};
      const foundEntry = Object.entries(allRooms).find(([, r]) => {
        return (
          (r.name || "").trim().toLowerCase() === name.toLowerCase() &&
          String(r.key1 || "").trim() === key1 &&
          String(r.key2 || "").trim() === key2
        );
      });

      if (!foundEntry) {
        alert("Комната не найдена! Проверьте точное название и оба кода-ключа.");
        return;
      }

      const [roomId, roomObj] = foundEntry;
      await set(ref(db, `userRooms/${currentUser.uid}/${roomId}`), {
        name: roomObj.name,
        key1: roomObj.key1,
        key2: roomObj.key2,
        joinedAt: Date.now()
      });
      $("room-modal")?.classList.add("hidden");
      openRoomChat(roomId, roomObj.name, roomObj.key1, roomObj.key2);
    }
  } catch (err) {
    alert("Ошибка при работе с комнатой: " + err.message);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

$("copy-room-btn")?.addEventListener("click", async () => {
  if (!activeChat || activeChat.type !== "room") return;
  let { title, key1, key2 } = activeChat;
  if (!key1 || !key2) {
    const snap = await get(ref(db, `rooms/${activeChat.id}`));
    if (snap.exists()) {
      key1 = snap.val().key1 || "";
      key2 = snap.val().key2 || "";
      activeChat.key1 = key1;
      activeChat.key2 = key2;
    }
  }
  const shareText = `Комната: ${title}\nКод-ключ №1: ${key1}\nКод-ключ №2: ${key2}`;
  try {
    await navigator.clipboard.writeText(shareText);
    alert("Данные комнаты скопированы в буфер обмена:\n\n" + shareText);
  } catch (_) {
    prompt("Скопируйте данные комнаты вручную:", shareText);
  }
});

// ==================== CHAT VIEW & MESSAGES ====================
function openDmChat(peerUid) {
  const dmId = getDmId(currentUser.uid, peerUid);
  const peer = usersMap[peerUid] || { nick: userDmsMap[peerUid]?.peerName || "Собеседник" };
  activeChat = {
    type: "dm",
    id: dmId,
    peerUid,
    title: getUserDisplayName(peer, "Собеседник")
  };
  showChatView();
  subscribeMessages(ref(db, `dms/${dmId}/messages`));
  renderUsersAndDms();
}

function openRoomChat(roomId, title, key1 = "", key2 = "") {
  activeChat = {
    type: "room",
    id: roomId,
    title,
    key1,
    key2
  };
  showChatView();
  subscribeMessages(ref(db, `rooms/${roomId}/messages`));
  renderRoomsList();
}

function showChatView() {
  $("empty-chat")?.classList.add("hidden");
  $("active-chat")?.classList.remove("hidden");
  document.body.classList.add("mobile-chat-open");

  if ($("chat-header-title")) $("chat-header-title").textContent = activeChat.title;

  const roomTools = $("room-tools");
  if (activeChat.type === "dm") {
    roomTools?.classList.add("hidden");
    const peer = usersMap[activeChat.peerUid];
    if ($("chat-header-sub")) {
      $("chat-header-sub").textContent = peer?.online ? "В сети" : "Не в сети";
    }
  } else {
    roomTools?.classList.remove("hidden");
    if ($("chat-header-sub")) {
      $("chat-header-sub").textContent = "Закрытая комната (2 ключа)";
    }
  }
}

$("mobile-back-btn")?.addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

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
  const container = $("messages-box");
  if (!container) return;
  container.innerHTML = "";

  Object.entries(msgs).forEach(([, m]) => {
    const isMe = m.senderId === currentUser.uid;
    const row = document.createElement("div");
    row.className = "msg-row " + (isMe ? "own" : "other");

    const authorHtml = !isMe && activeChat?.type === "room"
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
        <div class="msg-bubble battle-chat-card">
          <div class="battle-chat-title">🚢 Вызов в «Морской бой»</div>
          <div class="battle-chat-desc">${escapeHtml(m.senderName || "Игрок")} предлагает сыграть!</div>
          ${actionHtml}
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
    } else if (m.type === "image" && m.imageUrl) {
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
          <div class="msg-text">${escapeHtml(m.text || "")}</div>
          <div class="msg-time">${formatTime(m.timestamp)}</div>
        </div>
      `;
    }

    container.appendChild(row);
  });

  container.querySelectorAll(".msg-img").forEach((img) => {
    img.addEventListener("click", () => {
      if ($("lightbox-img")) $("lightbox-img").src = img.src;
      $("image-lightbox")?.classList.remove("hidden");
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
      document.body.classList.remove("mobile-chat-open");
      switchToOtherTab();
      renderBattleshipUI();
    });
  });

  container.scrollTop = container.scrollHeight;
}

$("image-lightbox")?.addEventListener("click", () => {
  $("image-lightbox")?.classList.add("hidden");
});

// ==================== SENDING MESSAGES & IMAGES ====================
const msgForm = $("message-form");
const msgInput = $("message-input");

function autoResizeTextarea() {
  if (!msgInput) return;
  msgInput.style.height = "auto";
  msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + "px";
}

msgInput?.addEventListener("input", autoResizeTextarea);

msgInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    msgForm?.requestSubmit();
  }
});

msgForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = msgInput?.value.trim();
  if (!text || !activeChat) return;
  msgInput.value = "";
  autoResizeTextarea();
  await sendChatMessage({ text });
});

$("attach-img-btn")?.addEventListener("click", () => {
  if (!activeChat) {
    alert("Сначала выберите чат или комнату!");
    return;
  }
  $("chat-image-input")?.click();
});

$("chat-image-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file || !activeChat) return;
  try {
    const dataUrl = await compressImageToDataUrl(file, 960, 0.82);
    await sendChatMessage({
      type: "image",
      imageUrl: dataUrl,
      text: ""
    });
  } catch (err) {
    alert("Ошибка отправки фото: " + err.message);
  } finally {
    e.target.value = "";
  }
});

async function sendChatMessage(payload) {
  if (!activeChat || !currentUser) return;
  const senderName = getUserDisplayName(currentProfile, "Хомяк");
  const now = Date.now();
  const msgData = {
    senderId: currentUser.uid,
    senderName,
    timestamp: now,
    ...payload
  };

  if (activeChat.type === "dm") {
    const dmId = activeChat.id;
    await push(ref(db, `dms/${dmId}/messages`), msgData);
    const preview =
      payload.type === "sticker"
        ? "🐾 Стикер"
        : payload.type === "image"
        ? "🖼 Фотография"
        : (payload.text || "Сообщение");

    await update(ref(db, `userDms/${currentUser.uid}/${activeChat.peerUid}`), {
      peerName: activeChat.title,
      lastMessage: preview,
      lastSenderId: currentUser.uid,
      updatedAt: now
    });
    await update(ref(db, `userDms/${activeChat.peerUid}/${currentUser.uid}`), {
      peerName: senderName,
      lastMessage: preview,
      lastSenderId: currentUser.uid,
      updatedAt: now
    });
  } else {
    await push(ref(db, `rooms/${activeChat.id}/messages`), msgData);
  }
}

// ==================== STICKERS PICKER UI ====================
function initStickerUI() {
  const stickerBtn = $("sticker-btn");
  const picker = $("sticker-picker");
  const closeBtn = $("close-sticker-picker");
  if (!stickerBtn || !picker || stickerBtn.dataset.init) return;
  stickerBtn.dataset.init = "1";

  stickerBtn.addEventListener("click", () => {
    picker.classList.toggle("hidden");
    if (!picker.classList.contains("hidden")) {
      renderStickerPicker();
    }
  });

  closeBtn?.addEventListener("click", () => {
    picker.classList.add("hidden");
  });
}

function renderStickerPicker() {
  const grid = $("sticker-grid");
  if (!grid) return;
  grid.innerHTML = "";

  if (!loadedStickers.length) {
    grid.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:8px;">Стикеры не найдены</div>`;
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
  document.querySelectorAll(".nav-tab").forEach((b) => {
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

  $("bs-leave-btn")?.addEventListener("click", async () => {
    if (activeBattleId) {
      await cancelOrDeclineBattle(activeBattleId);
    }
  });

  $("bs-challenge-btn")?.addEventListener("click", async () => {
    const peerUid = $("bs-peer-select")?.value;
    if (!peerUid || !currentUser) {
      alert("Выберите соперника из списка!");
      return;
    }
    const battleId = getDmId(currentUser.uid, peerUid);
    const senderName = getUserDisplayName(currentProfile, "Хомяк");
    const peerName = getUserDisplayName(usersMap[peerUid], "Соперник");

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
    const now = Date.now();
    await push(ref(db, `dms/${dmId}/messages`), {
      type: "battle_invite",
      battleId,
      senderId: currentUser.uid,
      senderName,
      text: "🚢 Вызов в «Морской бой»!",
      timestamp: now
    });
    await update(ref(db, `userDms/${currentUser.uid}/${peerUid}`), {
      peerName,
      lastMessage: "🚢 Вызов в «Морской бой»",
      lastSenderId: currentUser.uid,
      updatedAt: now
    });
    await update(ref(db, `userDms/${peerUid}/${currentUser.uid}`), {
      peerName: senderName,
      lastMessage: "🚢 Вызов в «Морской бой»",
      lastSenderId: currentUser.uid,
      updatedAt: now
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
    opt.textContent = getUserDisplayName(u, uid.slice(0, 6));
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
  document.body.classList.remove("mobile-chat-open");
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
  const leaveBtn = $("bs-leave-btn");
  const invitesEl = $("bs-invites-list");

  if (!lobbyEl) return;

  if (invitesEl && currentUser) {
    invitesEl.innerHTML = "";
    Object.entries(battlesMap).forEach(([id, b]) => {
      if (b.opponent === currentUser.uid && b.status === "pending") {
        const challengerName = getUserDisplayName(usersMap[b.challenger], "Друг");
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
  leaveBtn?.classList.add("hidden");

  if (!battle) {
    lobbyEl.classList.remove("hidden");
    return;
  }

  leaveBtn?.classList.remove("hidden");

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
  const enemyHits = new Set(enemyBoard.hits || []);
  const enemyMisses = new Set(enemyBoard.misses || []);
  const enemySunkCells = new Set(
    enemyShipsList.filter((ship) => ship.every((c) => enemyHits.has(c))).flat()
  );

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

  enemyGrid.innerHTML = "";
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (enemySunkCells.has(key)) cell.classList.add("sunk");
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
  const scoreEl = $("game-score");
  const nextEl = $("next-fruit-label");
  const restartBtn = $("restart-game-btn");

  const FRUITS = [
    { r: 13, emoji: "🫐", color: "#818cf8", score: 2 },
    { r: 18, emoji: "🍒", color: "#f87171", score: 4 },
    { r: 24, emoji: "🍊", color: "#fb923c", score: 8 },
    { r: 31, emoji: "🍎", color: "#ef4444", score: 16 },
    { r: 39, emoji: "🍑", color: "#f472b6", score: 32 },
    { r: 48, emoji: "🍉", color: "#4ade80", score: 64 }
  ];

  let balls = [];
  let score = 0;
  let nextLevel = 0;
  let dropX = canvas.width / 2;

  function updateNextLabel() {
    if (nextEl) nextEl.textContent = FRUITS[nextLevel].emoji;
  }

  function resetGame() {
    balls = [];
    score = 0;
    nextLevel = Math.floor(Math.random() * 3);
    if (scoreEl) scoreEl.textContent = "0";
    updateNextLabel();
  }

  restartBtn?.addEventListener("click", resetGame);

  function setDropPos(clientX) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const x = (clientX - rect.left) * scaleX;
    dropX = Math.max(20, Math.min(canvas.width - 20, x));
  }

  function dropFruit() {
    const f = FRUITS[nextLevel];
    balls.push({ x: dropX, y: f.r + 6, vx: 0, vy: 0, level: nextLevel, r: f.r });
    nextLevel = Math.floor(Math.random() * 3);
    updateNextLabel();
  }

  canvas.addEventListener("mousemove", (e) => setDropPos(e.clientX));
  canvas.addEventListener("click", (e) => {
    setDropPos(e.clientX);
    dropFruit();
  });
  canvas.addEventListener("touchmove", (e) => {
    if (e.touches[0]) setDropPos(e.touches[0].clientX);
  }, { passive: true });
  canvas.addEventListener("touchend", (e) => {
    if (e.changedTouches[0]) setDropPos(e.changedTouches[0].clientX);
    dropFruit();
  });

  function step() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = "rgba(249, 115, 22, 0.35)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(dropX, 0);
    ctx.lineTo(dropX, canvas.height);
    ctx.stroke();
    ctx.setLineDash([]);

    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      b.vy += 0.35;
      b.x += b.vx;
      b.y += b.vy;
      b.vx *= 0.99;

      if (b.x - b.r < 0) { b.x = b.r; b.vx *= -0.4; }
      if (b.x + b.r > canvas.width) { b.x = canvas.width - b.r; b.vx *= -0.4; }
      if (b.y + b.r > canvas.height) { b.y = canvas.height - b.r; b.vy *= -0.25; }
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

      ctx.font = `${Math.round(b.r * 1.1)}px serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(f.emoji, b.x, b.y + 1);
    });

    requestAnimationFrame(step);
  }

  resetGame();
  requestAnimationFrame(step);
}
