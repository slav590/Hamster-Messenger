import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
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
  messagingSenderId: "849422770016",
  appId: "1:849422770016:web:c06fc67f2827f418389cf0",
  measurementId: "G-T428L9B8S8"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let currentUser = null;
let currentProfile = null;
let activeChat = null; // { type: 'dm'|'room', id, title, peerUid, keyStr }
let messagesUnsub = null;
let dmListUnsub = null;
let battlesUnsub = null;
let allUsersCache = {};
let allBattlesCache = {};

// Battleship state
const BS_SIZE = 10;
const BS_FLEET_SPEC = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
let bsLocalShips = [];
let bsActiveBattleId = null;

// Elements
const authScreen = document.getElementById("auth-screen");
const mainScreen = document.getElementById("main-screen");
const authError = document.getElementById("auth-error");

const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const showRegisterBtn = document.getElementById("show-register");
const showLoginBtn = document.getElementById("show-login");

const myAvatarEl = document.getElementById("my-avatar");
const myNicknameEl = document.getElementById("my-nickname");
const logoutBtn = document.getElementById("logout-btn");
const editProfileBtn = document.getElementById("edit-profile-btn");

const navBtns = document.querySelectorAll(".nav-btn");
const panes = document.querySelectorAll(".tab-pane");

const userSearchInput = document.getElementById("user-search");
const searchResultsEl = document.getElementById("search-results");
const dmListEl = document.getElementById("dm-list");

const roomNameInput = document.getElementById("room-name-input");
const createRoomBtn = document.getElementById("create-room-btn");
const joinRoomIdInput = document.getElementById("join-room-id-input");
const joinRoomBtn = document.getElementById("join-room-btn");
const createdRoomBox = document.getElementById("created-room-box");

const chatEmpty = document.getElementById("chat-empty");
const chatActive = document.getElementById("chat-active");
const chatTitle = document.getElementById("chat-title");
const chatSubtitle = document.getElementById("chat-subtitle");
const chatAvatar = document.getElementById("chat-avatar");
const messagesEl = document.getElementById("messages");
const msgForm = document.getElementById("message-form");
const msgInput = document.getElementById("message-input");
const attachBtn = document.getElementById("attach-btn");
const fileInput = document.getElementById("file-input");

const profileModal = document.getElementById("profile-modal");
const closeModalBtn = document.getElementById("close-modal");
const editNicknameInput = document.getElementById("edit-nickname");
const avatarFileInput = document.getElementById("avatar-file");
const saveProfileBtn = document.getElementById("save-profile-btn");
const avatarPreview = document.getElementById("avatar-preview");
let pendingAvatarBase64 = null;

// --- Helpers ---
function getDmId(uid1, uid2) {
  return uid1 < uid2 ? `${uid1}_${uid2}` : `${uid2}_${uid1}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function renderAvatar(el, profile, fallbackText = "🐹") {
  if (!el) return;
  if (profile && profile.avatar) {
    el.innerHTML = `<img src="${profile.avatar}" alt="avatar" />`;
  } else {
    const letter = (profile?.nickname || fallbackText || "🐹").slice(0, 2).toUpperCase();
    el.textContent = letter;
  }
}

async function deriveRoomKey(roomId, key1, key2) {
  const combined = `${roomId}:${key1.trim()}:${key2.trim()}`;
  const enc = new TextEncoder().encode(combined);
  const hash = await crypto.subtle.digest("SHA-256", enc);
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptText(cryptoKey, plainText) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plainText);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, encoded);
  return {
    iv: btoa(String.fromCharCode(...iv)),
    data: btoa(String.fromCharCode(...new Uint8Array(cipher)))
  };
}

async function decryptText(cryptoKey, payload) {
  try {
    const iv = Uint8Array.from(atob(payload.iv), c => c.charCodeAt(0));
    const data = Uint8Array.from(atob(payload.data), c => c.charCodeAt(0));
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, data);
    return new TextDecoder().decode(plain);
  } catch {
    return "🔒 [Не удалось расшифровать сообщение]";
  }
}

function compressImage(file, maxDim = 256, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// --- Auth UI Switching ---
if (showRegisterBtn) {
  showRegisterBtn.addEventListener("click", () => {
    loginForm.classList.add("hidden");
    registerForm.classList.remove("hidden");
    authError.textContent = "";
  });
}

if (showLoginBtn) {
  showLoginBtn.addEventListener("click", () => {
    registerForm.classList.add("hidden");
    loginForm.classList.remove("hidden");
    authError.textContent = "";
  });
}

if (registerForm) {
  registerForm.addEventListener("submit", async e => {
    e.preventDefault();
    authError.textContent = "";
    const nickname = document.getElementById("reg-nickname").value.trim();
    const email = document.getElementById("reg-email").value.trim();
    const password = document.getElementById("reg-password").value;

    if (!nickname) {
      authError.textContent = "Введите никнейм";
      return;
    }
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await set(ref(db, `users/${cred.user.uid}`), {
        uid: cred.user.uid,
        nickname,
        nicknameLower: nickname.toLowerCase(),
        avatar: "",
        createdAt: Date.now()
      });
    } catch (err) {
      authError.textContent = err.message;
    }
  });
}

if (loginForm) {
  loginForm.addEventListener("submit", async e => {
    e.preventDefault();
    authError.textContent = "";
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      authError.textContent = "Неверный email или пароль";
    }
  });
}

if (logoutBtn) {
  logoutBtn.addEventListener("click", () => signOut(auth));
}

// --- Auth State ---
onAuthStateChanged(auth, async user => {
  if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
  if (dmListUnsub) { dmListUnsub(); dmListUnsub = null; }
  if (battlesUnsub) { battlesUnsub(); battlesUnsub = null; }

  currentUser = user;
  if (!user) {
    authScreen.classList.remove("hidden");
    mainScreen.classList.add("hidden");
    activeChat = null;
    return;
  }

  authScreen.classList.add("hidden");
  mainScreen.classList.remove("hidden");

  const snap = await get(ref(db, `users/${user.uid}`));
  if (snap.exists()) {
    currentProfile = snap.val();
  } else {
    currentProfile = {
      uid: user.uid,
      nickname: user.email.split("@")[0],
      nicknameLower: user.email.split("@")[0].toLowerCase(),
      avatar: ""
    };
    await set(ref(db, `users/${user.uid}`), currentProfile);
  }

  myNicknameEl.textContent = currentProfile.nickname;
  renderAvatar(myAvatarEl, currentProfile);

  subscribeUsersAndDms();
  subscribeBattles();
  initBattleshipUI();
});

// --- Tabs ---
function switchTab(tabName) {
  navBtns.forEach(b => b.classList.toggle("active", b.dataset.tab === tabName));
  panes.forEach(p => p.classList.toggle("active", p.id === `pane-${tabName}`));
}

navBtns.forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// --- Users & DMs ---
function subscribeUsersAndDms() {
  const usersRef = ref(db, "users");
  onValue(usersRef, snap => {
    allUsersCache = snap.val() || {};
    renderDmList();
    renderBattleshipLobby();
  });

  const userDmsRef = ref(db, `userDms/${currentUser.uid}`);
  const cb = onValue(userDmsRef, () => {
    renderDmList();
    renderBattleshipLobby();
  });
  dmListUnsub = () => off(userDmsRef, "value", cb);
}

async function renderDmList() {
  if (!currentUser || !dmListEl) return;
  const snap = await get(ref(db, `userDms/${currentUser.uid}`));
  const dms = snap.val() || {};
  const entries = Object.values(dms).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (!entries.length) {
    dmListEl.innerHTML = `<div class="muted-hint">Пока нет диалогов. Найдите друга через поиск выше!</div>`;
    return;
  }

  dmListEl.innerHTML = "";
  entries.forEach(item => {
    const peer = allUsersCache[item.peerUid] || { uid: item.peerUid, nickname: item.peerName || "Пользователь" };
    const div = document.createElement("div");
    div.className = "chat-item" + (activeChat?.id === item.dmId ? " active" : "");
    div.innerHTML = `
      <div class="avatar small"></div>
      <div class="chat-item-info">
        <div class="chat-item-name">${escapeHtml(peer.nickname)}</div>
        <div class="chat-item-last">${escapeHtml(item.lastMessage || "Открыть чат")}</div>
      </div>
    `;
    renderAvatar(div.querySelector(".avatar"), peer);
    div.addEventListener("click", () => openDmChat(peer));
    dmListEl.appendChild(div);
  });
}

if (userSearchInput) {
  userSearchInput.addEventListener("input", () => {
    const q = userSearchInput.value.trim().toLowerCase();
    searchResultsEl.innerHTML = "";
    if (!q) return;

    const matches = Object.values(allUsersCache).filter(
      u => u.uid !== currentUser.uid && (u.nicknameLower || "").includes(q)
    );

    if (!matches.length) {
      searchResultsEl.innerHTML = `<div class="muted-hint">Никого не найдено</div>`;
      return;
    }

    matches.slice(0, 8).forEach(u => {
      const div = document.createElement("div");
      div.className = "chat-item";
      div.innerHTML = `
        <div class="avatar small"></div>
        <div class="chat-item-info">
          <div class="chat-item-name">${escapeHtml(u.nickname)}</div>
          <div class="chat-item-last">Нажмите, чтобы написать</div>
        </div>
      `;
      renderAvatar(div.querySelector(".avatar"), u);
      div.addEventListener("click", () => {
        userSearchInput.value = "";
        searchResultsEl.innerHTML = "";
        openDmChat(u);
      });
      searchResultsEl.appendChild(div);
    });
  });
}

async function openDmChat(peer) {
  const dmId = getDmId(currentUser.uid, peer.uid);
  activeChat = {
    type: "dm",
    id: dmId,
    title: peer.nickname,
    peerUid: peer.uid
  };

  await update(ref(db, `userDms/${currentUser.uid}/${dmId}`), {
    dmId,
    peerUid: peer.uid,
    peerName: peer.nickname,
    updatedAt: Date.now()
  });

  chatEmpty.classList.add("hidden");
  chatActive.classList.remove("hidden");
  chatTitle.textContent = peer.nickname;
  chatSubtitle.textContent = "Личный чат";
  renderAvatar(chatAvatar, peer);

  renderDmList();
  subscribeMessages(`dms/${dmId}/messages`);
}

// --- Secret Rooms ---
if (createRoomBtn) {
  createRoomBtn.addEventListener("click", async () => {
    const name = roomNameInput.value.trim() || "Секретная комната";
    const k1 = document.getElementById("create-key1").value;
    const k2 = document.getElementById("create-key2").value;
    if (!k1 || !k2) {
      alert("Введите оба ключа шифрования!");
      return;
    }
    const newRoomRef = push(ref(db, "rooms"));
    const roomId = newRoomRef.key;
    await set(newRoomRef, {
      id: roomId,
      name,
      createdBy: currentUser.uid,
      createdAt: Date.now()
    });
    createdRoomBox.classList.remove("hidden");
    createdRoomBox.innerHTML = `ID комнаты: <b>${roomId}</b> (передайте его и два ключа собеседнику)`;
    openSecretRoom(roomId, name, k1, k2);
  });
}

if (joinRoomBtn) {
  joinRoomBtn.addEventListener("click", async () => {
    const roomId = joinRoomIdInput.value.trim();
    const k1 = document.getElementById("join-key1").value;
    const k2 = document.getElementById("join-key2").value;
    if (!roomId || !k1 || !k2) {
      alert("Заполните ID комнаты и оба ключа!");
      return;
    }
    const snap = await get(ref(db, `rooms/${roomId}`));
    if (!snap.exists()) {
      alert("Комната не найдена");
      return;
    }
    openSecretRoom(roomId, snap.val().name || "Секретная комната", k1, k2);
  });
}

async function openSecretRoom(roomId, title, k1, k2) {
  const cryptoKey = await deriveRoomKey(roomId, k1, k2);
  activeChat = {
    type: "room",
    id: roomId,
    title,
    cryptoKey
  };
  chatEmpty.classList.add("hidden");
  chatActive.classList.remove("hidden");
  chatTitle.textContent = title;
  chatSubtitle.textContent = `Комната • ID: ${roomId}`;
  chatAvatar.textContent = "🔐";
  subscribeMessages(`rooms/${roomId}/messages`);
}

// --- Messages ---
function subscribeMessages(path) {
  if (messagesUnsub) {
    messagesUnsub();
    messagesUnsub = null;
  }
  messagesEl.innerHTML = "";
  const q = query(ref(db, path), limitToLast(80));
  const cb = onValue(q, async snap => {
    const val = snap.val() || {};
    const list = Object.entries(val).map(([id, m]) => ({ id, ...m }));
    list.sort((a, b) => (a.ts || 0) - (b.ts || 0));

    messagesEl.innerHTML = "";
    for (const msg of list) {
      const isMe = msg.senderUid === currentUser.uid;
      const row = document.createElement("div");
      row.className = "msg " + (isMe ? "me" : "them");

      if (msg.type === "battle_invite") {
        row.innerHTML = renderBattleInviteMessage(msg, isMe);
        bindBattleCardEvents(row, msg);
      } else {
        let text = msg.text || "";
        if (activeChat?.type === "room" && msg.encrypted) {
          text = await decryptText(activeChat.cryptoKey, msg.encrypted);
        }
        const imgHtml = msg.image ? `<img class="msg-img" src="${msg.image}" alt="img" />` : "";
        row.innerHTML = `
          ${!isMe ? `<div class="msg-sender">${escapeHtml(msg.senderName || "")}</div>` : ""}
          ${text ? `<div class="msg-text">${escapeHtml(text)}</div>` : ""}
          ${imgHtml}
          <div class="msg-time">${formatTime(msg.ts)}</div>
        `;
      }
      messagesEl.appendChild(row);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  });
  messagesUnsub = () => off(q, "value", cb);
}

function renderBattleInviteMessage(msg, isMe) {
  const battle = allBattlesCache[msg.battleId];
  let statusText = "Вызов на партию в Морской бой!";
  let actionsHtml = "";

  if (!battle) {
    statusText = "Партия завершена или сброшена.";
  } else if (battle.status === "pending") {
    if (isMe) {
      statusText = "Ожидаем ответа соперника...";
      actionsHtml = `<button type="button" class="btn-secondary btn-xs bs-msg-cancel" data-bid="${msg.battleId}">Отменить вызов</button>`;
    } else {
      statusText = `${escapeHtml(msg.senderName || "Игрок")} вызывает вас на бой!`;
      actionsHtml = `
        <button type="button" class="btn-primary btn-xs bs-msg-accept" data-bid="${msg.battleId}">⚔️ Принять бой</button>
        <button type="button" class="btn-danger btn-xs bs-msg-decline" data-bid="${msg.battleId}">✕</button>
      `;
    }
  } else if (battle.status === "placing") {
    statusText = "Вызов принят! Идёт расстановка кораблей.";
    actionsHtml = `<button type="button" class="btn-primary btn-xs bs-msg-open" data-bid="${msg.battleId}">🚢 Открыть поле</button>`;
  } else if (battle.status === "playing") {
    statusText = "Бой в самом разгаре!";
    actionsHtml = `<button type="button" class="btn-primary btn-xs bs-msg-open" data-bid="${msg.battleId}">🎯 К бою</button>`;
  } else if (battle.status === "finished") {
    const won = battle.winner === currentUser.uid;
    statusText = won ? "🏆 Вы победили в этой партии!" : "💥 Партия завершена.";
  }

  return `
    <div class="battle-chat-card">
      <div class="battle-chat-title">🚢 Морской бой</div>
      <div class="battle-chat-status">${statusText}</div>
      ${actionsHtml ? `<div class="battle-chat-actions">${actionsHtml}</div>` : ""}
    </div>
    <div class="msg-time">${formatTime(msg.ts)}</div>
  `;
}

function bindBattleCardEvents(container, msg) {
  const acceptBtn = container.querySelector(".bs-msg-accept");
  if (acceptBtn) {
    acceptBtn.addEventListener("click", () => acceptBattle(msg.battleId));
  }
  const declineBtn = container.querySelector(".bs-msg-decline");
  if (declineBtn) {
    declineBtn.addEventListener("click", () => resetOrCancelBattle(msg.battleId));
  }
  const cancelBtn = container.querySelector(".bs-msg-cancel");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => resetOrCancelBattle(msg.battleId));
  }
  const openBtn = container.querySelector(".bs-msg-open");
  if (openBtn) {
    openBtn.addEventListener("click", () => {
      bsActiveBattleId = msg.battleId;
      switchTab("other");
      renderBattleshipState();
    });
  }
}

if (msgForm) {
  msgForm.addEventListener("submit", async e => {
    e.preventDefault();
    if (!activeChat) return;
    const text = msgInput.value.trim();
    if (!text) return;
    msgInput.value = "";
    await sendMessage({ text });
  });
}

if (attachBtn && fileInput) {
  attachBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file || !activeChat) return;
    const image = await compressImage(file, 720, 0.8);
    await sendMessage({ image });
  });
}

async function sendMessage({ text = "", image = "" }) {
  if (!activeChat || !currentUser) return;
  const path = activeChat.type === "dm"
    ? `dms/${activeChat.id}/messages`
    : `rooms/${activeChat.id}/messages`;

  const payload = {
    senderUid: currentUser.uid,
    senderName: currentProfile?.nickname || "Хомяк",
    ts: Date.now()
  };

  if (activeChat.type === "room") {
    payload.encrypted = await encryptText(activeChat.cryptoKey, text || "[Фото]");
  } else {
    payload.text = text;
    if (image) payload.image = image;
  }

  await push(ref(db, path), payload);

  if (activeChat.type === "dm") {
    const preview = text || "📷 Фото";
    await update(ref(db, `userDms/${currentUser.uid}/${activeChat.id}`), {
      dmId: activeChat.id,
      peerUid: activeChat.peerUid,
      peerName: activeChat.title,
      lastMessage: preview,
      updatedAt: Date.now()
    });
    await update(ref(db, `userDms/${activeChat.peerUid}/${activeChat.id}`), {
      dmId: activeChat.id,
      peerUid: currentUser.uid,
      peerName: currentProfile?.nickname || "Хомяк",
      lastMessage: preview,
      updatedAt: Date.now()
    });
  }
}

// --- Profile Modal ---
if (editProfileBtn) {
  editProfileBtn.addEventListener("click", () => {
    editNicknameInput.value = currentProfile?.nickname || "";
    pendingAvatarBase64 = null;
    renderAvatar(avatarPreview, currentProfile);
    profileModal.classList.remove("hidden");
  });
}

if (closeModalBtn) {
  closeModalBtn.addEventListener("click", () => profileModal.classList.add("hidden"));
}

if (avatarFileInput) {
  avatarFileInput.addEventListener("change", async () => {
    const f = avatarFileInput.files[0];
    if (!f) return;
    pendingAvatarBase64 = await compressImage(f, 200, 0.8);
    avatarPreview.innerHTML = `<img src="${pendingAvatarBase64}" alt="preview" />`;
  });
}

if (saveProfileBtn) {
  saveProfileBtn.addEventListener("click", async () => {
    const nick = editNicknameInput.value.trim();
    if (!nick) return;
    const updates = {
      nickname: nick,
      nicknameLower: nick.toLowerCase()
    };
    if (pendingAvatarBase64 !== null) {
      updates.avatar = pendingAvatarBase64;
    }
    await update(ref(db, `users/${currentUser.uid}`), updates);
    currentProfile = { ...currentProfile, ...updates };
    myNicknameEl.textContent = currentProfile.nickname;
    renderAvatar(myAvatarEl, currentProfile);
    profileModal.classList.add("hidden");
  });
}

// ============================================================================
// BATTLESHIP (МОРСКОЙ БОЙ) WITH FORCE RESET & LIVE SYNC
// ============================================================================

function generateRandomShips() {
  const grid = Array.from({ length: BS_SIZE }, () => Array(BS_SIZE).fill(0));
  const ships = [];

  function canPlace(r, c, len, horiz) {
    for (let i = 0; i < len; i++) {
      const nr = horiz ? r : r + i;
      const nc = horiz ? c + i : c;
      if (nr < 0 || nr >= BS_SIZE || nc < 0 || nc >= BS_SIZE) return false;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const cr = nr + dr;
          const cc = nc + dc;
          if (cr >= 0 && cr < BS_SIZE && cc >= 0 && cc < BS_SIZE && grid[cr][cc] !== 0) {
            return false;
          }
        }
      }
    }
    return true;
  }

  for (const len of BS_FLEET_SPEC) {
    let placed = false;
    let attempts = 0;
    while (!placed && attempts < 300) {
      attempts++;
      const horiz = Math.random() < 0.5;
      const r = Math.floor(Math.random() * BS_SIZE);
      const c = Math.floor(Math.random() * BS_SIZE);
      if (canPlace(r, c, len, horiz)) {
        const cells = [];
        for (let i = 0; i < len; i++) {
          const nr = horiz ? r : r + i;
          const nc = horiz ? c + i : c;
          grid[nr][nc] = 1;
          cells.push(`${nr},${nc}`);
        }
        ships.push(cells);
        placed = true;
      }
    }
  }
  return ships;
}

function subscribeBattles() {
  const bRef = ref(db, "battles");
  const cb = onValue(bRef, snap => {
    allBattlesCache = snap.val() || {};
    detectActiveBattle();
    renderBattleshipState();
  });
  battlesUnsub = () => off(bRef, "value", cb);
}

function detectActiveBattle() {
  if (!currentUser) return;
  const myBattles = Object.entries(allBattlesCache)
    .filter(([id, b]) => b && (b.challenger === currentUser.uid || b.opponent === currentUser.uid || id.includes(currentUser.uid)))
    .map(([id, b]) => ({ id, ...b }));

  if (!myBattles.length) {
    bsActiveBattleId = null;
    return;
  }

  // Prefer active non-finished battle
  const active = myBattles.find(b => ["pending", "placing", "playing"].includes(b.status));
  if (active) {
    bsActiveBattleId = active.id;
  } else {
    myBattles.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    bsActiveBattleId = myBattles[0].id;
  }
}

function initBattleshipUI() {
  if (!bsLocalShips.length) {
    bsLocalShips = generateRandomShips();
  }
  renderSetupGrid();

  // Ensure Reset Battle button always exists in the Battleship card
  const bsCard = document.getElementById("battleship-card") || document.querySelector("#pane-other .game-card");
  if (bsCard && !document.getElementById("bs-force-reset-btn")) {
    const resetWrap = document.createElement("div");
    resetWrap.style.marginTop = "10px";
    resetWrap.style.textAlign = "center";
    resetWrap.innerHTML = `
      <button type="button" id="bs-force-reset-btn" class="btn-secondary" style="width:100%;font-size:12px;padding:7px 10px;">
        🔄 Сбросить зависший бой
      </button>
    `;
    bsCard.appendChild(resetWrap);
  }

  const randomBtn = document.getElementById("bs-random-btn");
  if (randomBtn && !randomBtn.dataset.bound) {
    randomBtn.dataset.bound = "1";
    randomBtn.addEventListener("click", () => {
      bsLocalShips = generateRandomShips();
      renderSetupGrid();
    });
  }

  const readyBtn = document.getElementById("bs-ready-btn");
  if (readyBtn && !readyBtn.dataset.bound) {
    readyBtn.dataset.bound = "1";
    readyBtn.addEventListener("click", submitReadyFleet);
  }

  const challengeBtn = document.getElementById("bs-challenge-btn");
  if (challengeBtn && !challengeBtn.dataset.bound) {
    challengeBtn.dataset.bound = "1";
    challengeBtn.addEventListener("click", () => {
      const sel = document.getElementById("bs-peer-select");
      const peerUid = sel?.value;
      if (!peerUid) {
        alert("Выберите друга из списка!");
        return;
      }
      sendBattleChallenge(peerUid);
    });
  }

  const cancelBtn = document.getElementById("bs-cancel-btn");
  if (cancelBtn && !cancelBtn.dataset.bound) {
    cancelBtn.dataset.bound = "1";
    cancelBtn.addEventListener("click", () => resetOrCancelBattle(bsActiveBattleId));
  }

  const forceResetBtn = document.getElementById("bs-force-reset-btn");
  if (forceResetBtn && !forceResetBtn.dataset.bound) {
    forceResetBtn.dataset.bound = "1";
    forceResetBtn.addEventListener("click", () => forceResetAllMyBattles());
  }
}

async function forceResetAllMyBattles() {
  if (!currentUser) return;
  const targets = Object.entries(allBattlesCache)
    .filter(([id, b]) => b && (b.challenger === currentUser.uid || b.opponent === currentUser.uid || id.includes(currentUser.uid)))
    .map(([id]) => id);

  if (bsActiveBattleId && !targets.includes(bsActiveBattleId)) {
    targets.push(bsActiveBattleId);
  }

  for (const bid of targets) {
    await remove(ref(db, `battles/${bid}`));
  }

  bsActiveBattleId = null;
  bsLocalShips = generateRandomShips();
  renderSetupGrid();

  const readyBtn = document.getElementById("bs-ready-btn");
  if (readyBtn) {
    readyBtn.disabled = false;
    readyBtn.textContent = "✅ Готов";
  }
  renderBattleshipState();
}

async function resetOrCancelBattle(battleId) {
  if (!battleId) {
    await forceResetAllMyBattles();
    return;
  }
  await remove(ref(db, `battles/${battleId}`));
  if (bsActiveBattleId === battleId) {
    bsActiveBattleId = null;
  }
  bsLocalShips = generateRandomShips();
  renderSetupGrid();
  renderBattleshipState();
}

async function sendBattleChallenge(peerUid) {
  if (!currentUser || !peerUid) return;
  const battleId = getDmId(currentUser.uid, peerUid);

  // Overwrite any stuck battle between these two users
  await set(ref(db, `battles/${battleId}`), {
    id: battleId,
    status: "pending",
    challenger: currentUser.uid,
    opponent: peerUid,
    turn: currentUser.uid,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    boards: {}
  });

  bsActiveBattleId = battleId;

  // Also send interactive invite card into DM chat
  const peer = allUsersCache[peerUid] || { uid: peerUid, nickname: "Друг" };
  await push(ref(db, `dms/${battleId}/messages`), {
    type: "battle_invite",
    battleId,
    senderUid: currentUser.uid,
    senderName: currentProfile?.nickname || "Хомяк",
    text: "⚔️ Вызов на Морской бой!",
    ts: Date.now()
  });

  await update(ref(db, `userDms/${currentUser.uid}/${battleId}`), {
    dmId: battleId,
    peerUid,
    peerName: peer.nickname,
    lastMessage: "⚔️ Вызов на Морской бой!",
    updatedAt: Date.now()
  });

  await update(ref(db, `userDms/${peerUid}/${battleId}`), {
    dmId: battleId,
    peerUid: currentUser.uid,
    peerName: currentProfile?.nickname || "Хомяк",
    lastMessage: "⚔️ Вызов на Морской бой!",
    updatedAt: Date.now()
  });

  renderBattleshipState();
}

async function acceptBattle(battleId) {
  if (!battleId || !currentUser) return;
  const snap = await get(ref(db, `battles/${battleId}`));
  if (!snap.exists()) {
    alert("Этот вызов уже устарел или был отменён. Отправьте новый вызов!");
    return;
  }
  await update(ref(db, `battles/${battleId}`), {
    status: "placing",
    updatedAt: Date.now()
  });
  bsActiveBattleId = battleId;
  bsLocalShips = generateRandomShips();
  renderSetupGrid();
  switchTab("other");
  renderBattleshipState();
}

async function submitReadyFleet() {
  if (!currentUser) return;

  // Re-detect active battle in case state wasn't bound yet
  if (!bsActiveBattleId) {
    detectActiveBattle();
  }

  if (!bsActiveBattleId || !allBattlesCache[bsActiveBattleId]) {
    alert("Нет принятого боя! Сначала отправьте вызов другу из списка контактов или примите приглашение в чате.");
    return;
  }

  const battle = allBattlesCache[bsActiveBattleId];
  if (battle.status === "pending") {
    alert("Дождитесь, пока соперник нажмёт «Принять бой»!");
    return;
  }

  const readyBtn = document.getElementById("bs-ready-btn");
  if (readyBtn) {
    readyBtn.disabled = true;
    readyBtn.textContent = "⏳ Ждём соперника...";
  }

  await set(ref(db, `battles/${bsActiveBattleId}/boards/${currentUser.uid}`), {
    ships: bsLocalShips,
    hits: [],
    misses: [],
    ready: true
  });

  // Check if opponent is already ready
  const freshSnap = await get(ref(db, `battles/${bsActiveBattleId}`));
  if (freshSnap.exists()) {
    const fresh = freshSnap.val();
    const boards = fresh.boards || {};
    const p1 = fresh.challenger;
    const p2 = fresh.opponent;
    if (boards[p1]?.ready && boards[p2]?.ready && fresh.status === "placing") {
      await update(ref(db, `battles/${bsActiveBattleId}`), {
        status: "playing",
        turn: p1,
        updatedAt: Date.now()
      });
    }
  }
}

function renderBattleshipLobby() {
  const selectEl = document.getElementById("bs-peer-select");
  const invitesEl = document.getElementById("bs-invites-list");
  if (!currentUser) return;

  if (selectEl) {
    const prevVal = selectEl.value;
    const peers = Object.values(allUsersCache).filter(u => u.uid !== currentUser.uid);
    selectEl.innerHTML = `<option value="">— Выберите друга —</option>`;
    peers.forEach(p => {
      const opt = document.createElement("option");
      opt.value = p.uid;
      opt.textContent = p.nickname || p.uid;
      selectEl.appendChild(opt);
    });
    if (prevVal) selectEl.value = prevVal;
  }

  if (invitesEl) {
    const incoming = Object.entries(allBattlesCache)
      .filter(([id, b]) => b && b.status === "pending" && (b.opponent === currentUser.uid || (id.includes(currentUser.uid) && b.challenger !== currentUser.uid)))
      .map(([id, b]) => ({ id, ...b }));

    invitesEl.innerHTML = "";
    incoming.forEach(inv => {
      const sender = allUsersCache[inv.challenger] || { nickname: "Игрок" };
      const div = document.createElement("div");
      div.className = "bs-invite-item";
      div.innerHTML = `
        <span>⚔️ <b>${escapeHtml(sender.nickname)}</b> вызывает вас!</span>
        <div>
          <button type="button" class="btn-primary btn-xs bs-acc">Принять</button>
          <button type="button" class="btn-danger btn-xs bs-dec">✕</button>
        </div>
      `;
      div.querySelector(".bs-acc").addEventListener("click", () => acceptBattle(inv.id));
      div.querySelector(".bs-dec").addEventListener("click", () => resetOrCancelBattle(inv.id));
      invitesEl.appendChild(div);
    });
  }
}

function renderSetupGrid() {
  const gridEl = document.getElementById("bs-setup-grid");
  if (!gridEl) return;
  const shipSet = new Set(bsLocalShips.flat());
  gridEl.innerHTML = "";
  for (let r = 0; r < BS_SIZE; r++) {
    for (let c = 0; c < BS_SIZE; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell" + (shipSet.has(key) ? " ship" : "");
      gridEl.appendChild(cell);
    }
  }
}

function renderBattleshipState() {
  const lobbyEl = document.getElementById("bs-lobby");
  const waitingEl = document.getElementById("bs-waiting");
  const setupEl = document.getElementById("bs-setup");
  const playEl = document.getElementById("bs-play");
  if (!lobbyEl || !setupEl || !playEl) return;

  renderBattleshipLobby();

  const battle = bsActiveBattleId ? allBattlesCache[bsActiveBattleId] : null;

  lobbyEl.classList.add("hidden");
  if (waitingEl) waitingEl.classList.add("hidden");
  setupEl.classList.add("hidden");
  playEl.classList.add("hidden");

  if (!battle || battle.status === "finished") {
    lobbyEl.classList.remove("hidden");
    const readyBtn = document.getElementById("bs-ready-btn");
    if (readyBtn) {
      readyBtn.disabled = false;
      readyBtn.textContent = "✅ Готов";
    }
    if (battle && battle.status === "finished") {
      const won = battle.winner === currentUser.uid;
      let banner = document.getElementById("bs-last-result");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "bs-last-result";
        banner.className = "bs-turn-banner";
        lobbyEl.prepend(banner);
      }
      banner.textContent = won ? "🏆 Вы победили в прошлой игре!" : "💥 Вы проиграли в прошлой игре.";
    }
    return;
  }

  if (battle.status === "pending") {
    if (battle.challenger === currentUser.uid && waitingEl) {
      waitingEl.classList.remove("hidden");
    } else {
      lobbyEl.classList.remove("hidden");
    }
    return;
  }

  if (battle.status === "placing") {
    setupEl.classList.remove("hidden");
    const myBoard = battle.boards?.[currentUser.uid];
    const readyBtn = document.getElementById("bs-ready-btn");
    if (readyBtn) {
      if (myBoard?.ready) {
        readyBtn.disabled = true;
        readyBtn.textContent = "⏳ Ждём соперника...";
      } else {
        readyBtn.disabled = false;
        readyBtn.textContent = "✅ Готов";
      }
    }
    renderSetupGrid();
    return;
  }

  if (battle.status === "playing") {
    playEl.classList.remove("hidden");
    renderPlayBoards(battle);
  }
}

function renderPlayBoards(battle) {
  const bannerEl = document.getElementById("bs-turn-banner");
  const enemyGridEl = document.getElementById("bs-enemy-grid");
  const ownGridEl = document.getElementById("bs-own-grid");
  if (!enemyGridEl || !ownGridEl) return;

  const isMyTurn = battle.turn === currentUser.uid;
  const enemyUid = battle.challenger === currentUser.uid ? battle.opponent : battle.challenger;
  const myBoard = battle.boards?.[currentUser.uid] || { ships: [], hits: [], misses: [] };
  const enemyBoard = battle.boards?.[enemyUid] || { ships: [], hits: [], misses: [] };

  if (bannerEl) {
    bannerEl.textContent = isMyTurn ? "🎯 Ваш ход! Стреляйте по полю врага" : "⏳ Ход соперника...";
    bannerEl.classList.toggle("my-turn", isMyTurn);
  }

  // Own board (shows my ships + enemy hits/misses on me)
  const myShipsSet = new Set((myBoard.ships || []).flat());
  const myHitsSet = new Set(myBoard.hits || []);
  const myMissesSet = new Set(myBoard.misses || []);

  ownGridEl.innerHTML = "";
  for (let r = 0; r < BS_SIZE; r++) {
    for (let c = 0; c < BS_SIZE; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      if (myShipsSet.has(key)) cell.classList.add("ship");
      if (myHitsSet.has(key)) cell.classList.add("hit");
      else if (myMissesSet.has(key)) cell.classList.add("miss");
      ownGridEl.appendChild(cell);
    }
  }

  // Enemy board (shows my hits/misses on enemy)
  const enemyHitsSet = new Set(enemyBoard.hits || []);
  const enemyMissesSet = new Set(enemyBoard.misses || []);

  enemyGridEl.innerHTML = "";
  for (let r = 0; r < BS_SIZE; r++) {
    for (let c = 0; c < BS_SIZE; c++) {
      const key = `${r},${c}`;
      const cell = document.createElement("div");
      cell.className = "bs-cell";
      const alreadyShot = enemyHitsSet.has(key) || enemyMissesSet.has(key);
      if (enemyHitsSet.has(key)) cell.classList.add("hit");
      else if (enemyMissesSet.has(key)) cell.classList.add("miss");

      if (isMyTurn && !alreadyShot) {
        cell.classList.add("shootable");
        cell.addEventListener("click", () => handleFireShot(battle, enemyUid, key));
      }
      enemyGridEl.appendChild(cell);
    }
  }
}

async function handleFireShot(battle, enemyUid, cellKey) {
  if (!battle || battle.turn !== currentUser.uid) return;
  const enemyBoard = battle.boards?.[enemyUid] || { ships: [], hits: [], misses: [] };
  const hits = new Set(enemyBoard.hits || []);
  const misses = new Set(enemyBoard.misses || []);
  if (hits.has(cellKey) || misses.has(cellKey)) return;

  const enemyShips = enemyBoard.ships || [];
  const allEnemyCells = new Set(enemyShips.flat());
  const isHit = allEnemyCells.has(cellKey);

  if (isHit) {
    hits.add(cellKey);
    // Check if any ship was completely sunk -> mark surrounding cells as misses
    for (const ship of enemyShips) {
      if (ship.includes(cellKey) && ship.every(sc => hits.has(sc))) {
        for (const sc of ship) {
          const [sr, scCol] = sc.split(",").map(Number);
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const nr = sr + dr;
              const nc = scCol + dc;
              const adj = `${nr},${nc}`;
              if (nr >= 0 && nr < BS_SIZE && nc >= 0 && nc < BS_SIZE && !hits.has(adj)) {
                misses.add(adj);
              }
            }
          }
        }
      }
    }
  } else {
    misses.add(cellKey);
  }

  const allSunk = [...allEnemyCells].every(sc => hits.has(sc));

  const updates = {
    [`boards/${enemyUid}/hits`]: [...hits],
    [`boards/${enemyUid}/misses`]: [...misses],
    updatedAt: Date.now()
  };

  if (allSunk) {
    updates.status = "finished";
    updates.winner = currentUser.uid;
  } else {
    updates.turn = isHit ? currentUser.uid : enemyUid;
  }

  await update(ref(db, `battles/${bsActiveBattleId}`), updates);
}

// ============================================================================
// FRUIT MERGE MINI-GAME (ФРУКТОВЫЙ СИНТЕЗ)
// ============================================================================
(function initFruitGame() {
  const canvas = document.getElementById("fruit-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const scoreEl = document.getElementById("fruit-score");
  const nextEl = document.getElementById("fruit-next");
  const resetBtn = document.getElementById("fruit-reset");

  const FRUITS = [
    { r: 12, color: "#ff595e", label: "🍒" },
    { r: 17, color: "#ff924c", label: "🍊" },
    { r: 23, color: "#ffca3a", label: "🍋" },
    { r: 30, color: "#8ac926", label: "🍏" },
    { r: 38, color: "#1982c4", label: "🫐" },
    { r: 46, color: "#6a4c93", label: "🍇" },
    { r: 56, color: "#f15bb5", label: "🍉" }
  ];

  let balls = [];
  let score = 0;
  let nextIdx = 0;
  let dropX = canvas.width / 2;

  function reset() {
    balls = [];
    score = 0;
    nextIdx = Math.floor(Math.random() * 3);
    if (scoreEl) scoreEl.textContent = "0";
    if (nextEl) nextEl.textContent = FRUITS[nextIdx].label;
  }

  if (resetBtn) resetBtn.addEventListener("click", reset);

  canvas.addEventListener("mousemove", e => {
    const rect = canvas.getBoundingClientRect();
    dropX = Math.max(20, Math.min(canvas.width - 20, ((e.clientX - rect.left) / rect.width) * canvas.width));
  });

  canvas.addEventListener("click", () => {
    const spec = FRUITS[nextIdx];
    balls.push({ x: dropX, y: 26, vx: 0, vy: 0, idx: nextIdx, r: spec.r });
    nextIdx = Math.floor(Math.random() * 3);
    if (nextEl) nextEl.textContent = FRUITS[nextIdx].label;
  });

  function step() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Drop preview
    const preview = FRUITS[nextIdx];
    ctx.beginPath();
    ctx.arc(dropX, 22, preview.r, 0, Math.PI * 2);
    ctx.fillStyle = preview.color + "55";
    ctx.fill();

    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      b.vy += 0.35;
      b.x += b.vx;
      b.y += b.vy;
      b.vx *= 0.99;

      if (b.x - b.r < 0) { b.x = b.r; b.vx *= -0.4; }
      if (b.x + b.r > canvas.width) { b.x = canvas.width - b.r; b.vx *= -0.4; }
      if (b.y + b.r > canvas.height) { b.y = canvas.height - b.r; b.vy *= -0.3; }

      for (let j = i + 1; j < balls.length; j++) {
        const o = balls[j];
        const dx = o.x - b.x;
        const dy = o.y - b.y;
        const dist = Math.hypot(dx, dy);
        const minDist = b.r + o.r;
        if (dist < minDist && dist > 0) {
          if (b.idx === o.idx && b.idx < FRUITS.length - 1) {
            const newIdx = b.idx + 1;
            const ns = FRUITS[newIdx];
            balls.splice(j, 1);
            balls.splice(i, 1);
            balls.push({ x: (b.x + o.x) / 2, y: (b.y + o.y) / 2, vx: 0, vy: -1, idx: newIdx, r: ns.r });
            score += (newIdx + 1) * 10;
            if (scoreEl) scoreEl.textContent = String(score);
            break;
          } else {
            const nx = dx / dist;
            const ny = dy / dist;
            const overlap = (minDist - dist) * 0.5;
            b.x -= nx * overlap;
            b.y -= ny * overlap;
            o.x += nx * overlap;
            o.y += ny * overlap;
          }
        }
      }
    }

    for (const b of balls) {
      const spec = FRUITS[b.idx];
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fillStyle = spec.color;
      ctx.fill();
      ctx.font = `${Math.round(b.r)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(spec.label, b.x, b.y);
    }

    requestAnimationFrame(step);
  }

  reset();
  step();
})();
