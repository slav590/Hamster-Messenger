import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  update,
  get,
  push,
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
  messagingSenderId: "527629900990",
  appId: "1:527629900990:web:a6ddf49d317fc1f5a012ef"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let currentUser = null;
let isRegisterMode = false;
let allUsers = {};
let userDmsMap = {};
let savedRooms = [];
let activeChat = null;
let currentMessagesRef = null;
let usersUnsubscribe = null;
let dmsUnsubscribe = null;

let replyToDraft = null;
let editingMsgKey = null;
let lastNotifiedTs = Date.now();
let deferredInstallPrompt = null;
let swRegistration = null;
let availableStickers = [];
let lastRenderedMsgs = [];
let keysRevealTimer = null;

const gameHooks = {
  onLogin: null,
  onLogout: null,
  onOpenOtherTab: null,
  onUsersOrDmsUpdated: null,
  buildChatBattleCard: null
};

export function registerGamesHooks(hooks) {
  Object.assign(gameHooks, hooks);
}

export function getState() {
  return {
    currentUser,
    allUsers,
    userDmsMap,
    activeChat
  };
}

export function rerenderMessages() {
  renderMessagesList();
}

export {
  db,
  ref,
  set,
  update,
  get,
  push,
  remove,
  onValue,
  off,
  getDmId,
  showDbWarning,
  switchSidebarTab,
  escapeHtml
};

// ==========================================
// SERVICE WORKER И PWA
// ==========================================

if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      swRegistration = await navigator.serviceWorker.register("./sw.js");
    } catch (err) {
      console.warn("SW registration failed:", err);
    }
  });
}

const installPwaBtn = document.getElementById("install-pwa-btn");
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (installPwaBtn) installPwaBtn.classList.remove("hidden");
});

installPwaBtn?.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installPwaBtn.classList.add("hidden");
});

const notifyBtn = document.getElementById("notify-btn");
function updateNotifyBtnUI() {
  if (!notifyBtn) return;
  if (!("Notification" in window)) {
    notifyBtn.classList.add("hidden");
    return;
  }
  notifyBtn.classList.toggle("muted", Notification.permission !== "granted");
  notifyBtn.title =
    Notification.permission === "granted"
      ? "Уведомления включены"
      : "Включить уведомления";
}

notifyBtn?.addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    await Notification.requestPermission();
  } else if (Notification.permission === "denied") {
    showDbWarning("Уведомления заблокированы в настройках браузера.");
  }
  updateNotifyBtnUI();
});
updateNotifyBtnUI();

async function triggerPushNotification(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible") return;

  try {
    if (swRegistration && swRegistration.showNotification) {
      await swRegistration.showNotification(title, {
        body,
        tag: "hamster-msg",
        renotify: true
      });
    } else {
      new Notification(title, { body });
    }
  } catch {}
}

// ==========================================
// АВТОЗАГРУЗКА СТИКЕРОВ ИЗ ПАПКИ /stickers
// ==========================================

function checkImageExists(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(url);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function discoverStickers() {
  const found = new Set();

  // 1. GitHub Contents API (автоматически находит любые .png в папке stickers)
  try {
    const host = window.location.hostname;
    if (host.endsWith(".github.io")) {
      const owner = host.split(".")[0];
      const pathParts = window.location.pathname.split("/").filter(Boolean);
      const repo = pathParts[0] || `${owner}.github.io`;
      const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/stickers`;
      const res = await fetch(apiUrl, { headers: { Accept: "application/vnd.github.v3+json" } });
      if (res.ok) {
        const items = await res.json();
        if (Array.isArray(items)) {
          items.forEach((item) => {
            if (item && item.type === "file" && /\.png$/i.test(item.name)) {
              found.add(`./stickers/${encodeURIComponent(item.name)}`);
            }
          });
        }
      }
    }
  } catch {}

  // 2. Попытка прочитать stickers/manifest.json
  if (found.size === 0) {
    try {
      const res = await fetch("./stickers/manifest.json", { cache: "no-store" });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          list.forEach((name) => {
            if (typeof name === "string" && name.toLowerCase().endsWith(".png")) {
              found.add(name.startsWith("./") || name.startsWith("stickers/") ? name : `./stickers/${name}`);
            }
          });
        }
      }
    } catch {}
  }

  // 3. Зондирование стандартных имён (1.png..60.png, sticker1.png..30.png)
  if (found.size === 0) {
    const candidates = [];
    for (let i = 1; i <= 60; i++) candidates.push(`./stickers/${i}.png`);
    for (let i = 1; i <= 30; i++) candidates.push(`./stickers/sticker${i}.png`);
    for (let i = 1; i <= 30; i++) candidates.push(`./stickers/sticker_${i}.png`);

    const results = await Promise.all(candidates.map(checkImageExists));
    results.forEach((url) => {
      if (url) found.add(url);
    });
  }

  availableStickers = Array.from(found);
  renderStickerPickerGrid();
}

function initStickerPickerUI() {
  const form = document.getElementById("message-form");
  const attachBtn = document.getElementById("attach-img-btn");
  if (!form || !attachBtn) return;

  const stickerToggleBtn = document.createElement("button");
  stickerToggleBtn.type = "button";
  stickerToggleBtn.id = "sticker-toggle-btn";
  stickerToggleBtn.className = "attach-btn";
  stickerToggleBtn.title = "Стикеры";
  stickerToggleBtn.textContent = "😊";
  attachBtn.insertAdjacentElement("afterend", stickerToggleBtn);

  const popover = document.createElement("div");
  popover.id = "sticker-popover";
  popover.className = "hidden";
  popover.style.cssText = [
    "position:relative",
    "background:var(--bg-panel)",
    "border-top:1px solid var(--border)",
    "padding:10px 14px",
    "max-height:210px",
    "overflow-y:auto"
  ].join(";");

  popover.innerHTML = `<div id="sticker-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:8px;"></div>`;
  form.parentElement.insertBefore(popover, form);

  stickerToggleBtn.addEventListener("click", () => {
    if (!activeChat || !currentUser) return;
    popover.classList.toggle("hidden");
    if (!popover.classList.contains("hidden") && availableStickers.length === 0) {
      discoverStickers();
    }
  });
}

function renderStickerPickerGrid() {
  const grid = document.getElementById("sticker-grid");
  if (!grid) return;
  grid.innerHTML = "";

  if (availableStickers.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);text-align:center;padding:8px;">В папке <b>stickers</b> не найдено PNG-файлов.</div>`;
    return;
  }

  availableStickers.forEach((src) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.style.cssText = "background:var(--bg-main);border:1px solid var(--border);border-radius:12px;padding:6px;display:flex;align-items:center;justify-content:center;aspect-ratio:1/1;";
    btn.innerHTML = `<img src="${src}" alt="sticker" style="width:100%;height:100%;object-fit:contain;pointer-events:none;" />`;
    btn.addEventListener("click", async () => {
      document.getElementById("sticker-popover")?.classList.add("hidden");
      await sendStickerMessage(src);
    });
    grid.appendChild(btn);
  });
}

async function sendStickerMessage(stickerUrl) {
  if (!activeChat || !currentUser) return;
  if (editingMsgKey) cancelEditingDraft();

  const author = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");
  const payload = {
    uid: currentUser.uid,
    author,
    sticker: stickerUrl,
    ts: Date.now()
  };
  if (replyToDraft) {
    payload.replyTo = replyToDraft;
    clearReplyDraft();
  }
  try {
    await push(ref(db, activeChat.dbPath), payload);
  } catch (err) {
    showDbWarning("Не удалось отправить стикер: " + err.message);
  }
}

initStickerPickerUI();
discoverStickers();

// ==========================================
// АВТОРИЗАЦИЯ И ПРОФИЛЬ
// ==========================================

const authScreen = document.getElementById("auth-screen");
const appScreen = document.getElementById("app-screen");
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");
const nickGroup = document.getElementById("nick-group");
const authSubmit = document.getElementById("auth-submit");
const authError = document.getElementById("auth-error");
const dbWarning = document.getElementById("db-warning");

function showDbWarning(text) {
  dbWarning.textContent = text;
  dbWarning.classList.remove("hidden");
}

function clearDbWarning() {
  dbWarning.textContent = "";
  dbWarning.classList.add("hidden");
}

tabLogin.addEventListener("click", () => {
  isRegisterMode = false;
  tabLogin.classList.add("active");
  tabRegister.classList.remove("active");
  nickGroup.classList.add("hidden");
  authSubmit.textContent = "Войти";
  authError.textContent = "";
});

tabRegister.addEventListener("click", () => {
  isRegisterMode = true;
  tabRegister.classList.add("active");
  tabLogin.classList.remove("active");
  nickGroup.classList.remove("hidden");
  authSubmit.textContent = "Создать аккаунт";
  authError.textContent = "";
});

document.getElementById("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  authError.textContent = "";
  const email = document.getElementById("auth-email").value.trim();
  const pass = document.getElementById("auth-pass").value;
  const nick = document.getElementById("auth-nick").value.trim();

  authSubmit.disabled = true;
  const prevText = authSubmit.textContent;
  authSubmit.textContent = "Подождите...";

  try {
    if (isRegisterMode) {
      if (!nick) {
        authError.textContent = "Введите никнейм";
        return;
      }
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: nick });
      await update(ref(db, `users/${cred.user.uid}`), {
        uid: cred.user.uid,
        nick,
        nickLower: nick.toLowerCase(),
        email
      });
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
  } catch (err) {
    authError.textContent = translateAuthError(err.code);
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = prevText;
  }
});

function translateAuthError(code) {
  const map = {
    "auth/email-already-in-use": "Этот email уже зарегистрирован",
    "auth/invalid-email": "Некорректный формат email",
    "auth/weak-password": "Пароль должен быть не менее 6 символов",
    "auth/invalid-credential": "Неверный email или пароль",
    "auth/user-not-found": "Пользователь не найден",
    "auth/wrong-password": "Неверный пароль",
    "auth/unauthorized-domain": "Добавьте домен сайта в Authorized domains в Firebase"
  };
  return map[code] || "Ошибка авторизации: " + (code || "неизвестная ошибка");
}

document.getElementById("logout-btn").addEventListener("click", () => {
  signOut(auth);
});

onAuthStateChanged(auth, async (user) => {
  if (user) {
    currentUser = user;
    clearDbWarning();
    const displayNick = user.displayName || (user.email ? user.email.split("@")[0] : "Хомяк");
    document.getElementById("my-name").textContent = displayNick;
    document.getElementById("my-avatar").textContent = displayNick.charAt(0).toUpperCase();

    authScreen.classList.add("hidden");
    appScreen.classList.remove("hidden");

    loadSavedRooms();
    listenUsers();
    listenUserDms();
    if (gameHooks.onLogin) gameHooks.onLogin();

    update(ref(db, `users/${user.uid}`), {
      uid: user.uid,
      nick: displayNick,
      nickLower: displayNick.toLowerCase(),
      email: user.email || ""
    }).catch((err) => {
      showDbWarning("Нет доступа к ветке users в Firebase Rules: " + err.message);
    });

    get(ref(db, `users/${user.uid}/avatar`))
      .then((snap) => {
        if (snap.exists() && snap.val()) {
          document.getElementById("my-avatar").innerHTML = `<img src="${snap.val()}" alt="ava" />`;
        }
      })
      .catch(() => {});
  } else {
    currentUser = null;
    if (currentMessagesRef) {
      off(currentMessagesRef);
      currentMessagesRef = null;
    }
    if (usersUnsubscribe) {
      usersUnsubscribe();
      usersUnsubscribe = null;
    }
    if (dmsUnsubscribe) {
      dmsUnsubscribe();
      dmsUnsubscribe = null;
    }
    if (gameHooks.onLogout) gameHooks.onLogout();
    activeChat = null;
    clearReplyDraft();
    cancelEditingDraft();
    document.body.classList.remove("mobile-chat-open");
    appScreen.classList.add("hidden");
    authScreen.classList.remove("hidden");
  }
});

const avatarInput = document.getElementById("avatar-file-input");
const myAvatarEl = document.getElementById("my-avatar");

myAvatarEl.addEventListener("click", () => avatarInput.click());

avatarInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file || !currentUser) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = async () => {
      const c = document.createElement("canvas");
      c.width = 160;
      c.height = 160;
      const ctx = c.getContext("2d");
      const size = Math.min(img.width, img.height);
      const sx = (img.width - size) / 2;
      const sy = (img.height - size) / 2;
      ctx.drawImage(img, sx, sy, size, size, 0, 0, 160, 160);
      const dataUrl = c.toDataURL("image/jpeg", 0.78);
      try {
        await update(ref(db, `users/${currentUser.uid}`), { avatar: dataUrl });
        myAvatarEl.innerHTML = `<img src="${dataUrl}" alt="ava" />`;
      } catch (err) {
        showDbWarning("Не удалось сохранить аватар: " + err.message);
      }
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

// ==========================================
// НАВИГАЦИЯ, ПОИСК, ЛС И КОМНАТЫ
// ==========================================

function switchSidebarTab(target) {
  document.querySelectorAll(".nav-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  document.getElementById("pane-dms").classList.toggle("hidden", target !== "dms");
  document.getElementById("pane-rooms").classList.toggle("hidden", target !== "rooms");
  document.getElementById("pane-other").classList.toggle("hidden", target !== "other");
  if (target === "other" && gameHooks.onOpenOtherTab) {
    gameHooks.onOpenOtherTab();
  }
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchSidebarTab(btn.dataset.tab));
});

function listenUsers() {
  if (usersUnsubscribe) usersUnsubscribe();
  usersUnsubscribe = onValue(
    ref(db, "users"),
    (snap) => {
      allUsers = snap.val() || {};
      renderUserSearch();
      if (gameHooks.onUsersOrDmsUpdated) gameHooks.onUsersOrDmsUpdated();
    },
    (err) => {
      showDbWarning("Поиск по никам заблокирован правилами Firebase (users): " + err.message);
    }
  );
}

const userSearchInput = document.getElementById("user-search");
userSearchInput.addEventListener("input", renderUserSearch);

function renderAvatarContent(nick, avatarUrl) {
  if (avatarUrl) {
    return `<img src="${avatarUrl}" alt="ava" />`;
  }
  return escapeHtml((nick || "?").charAt(0).toUpperCase());
}

function renderUserSearch() {
  const q = userSearchInput.value.trim().toLowerCase();
  const wrap = document.getElementById("search-results-wrap");
  const list = document.getElementById("search-results");
  list.innerHTML = "";

  if (!q) {
    wrap.classList.add("hidden");
    return;
  }

  wrap.classList.remove("hidden");
  const matches = Object.entries(allUsers)
    .map(([key, val]) => {
      const obj = val && typeof val === "object" ? val : {};
      const uid = obj.uid || key;
      const nick = obj.nick || (obj.email ? obj.email.split("@")[0] : "");
      return { ...obj, uid, nick };
    })
    .filter((u) => u.uid && u.uid !== currentUser.uid && u.nick && u.nick.toLowerCase().includes(q));

  if (matches.length === 0) {
    list.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px;">Никого не найдено</div>`;
    return;
  }

  matches.forEach((u) => {
    const item = document.createElement("div");
    item.className = "chat-item";
    item.innerHTML = `
      <div class="chat-item-avatar">${renderAvatarContent(u.nick, u.avatar)}</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(u.nick)}</div>
        <div class="chat-item-sub">Нажмите, чтобы написать</div>
      </div>
    `;
    item.addEventListener("click", () => {
      userSearchInput.value = "";
      wrap.classList.add("hidden");
      openDmChat(u);
    });
    list.appendChild(item);
  });
}

function getDmId(uid1, uid2) {
  return [uid1, uid2].sort().join("_");
}

async function openDmChat(peerUser) {
  const peerUid = peerUser.uid;
  const peerNick = peerUser.nick || "Собеседник";
  if (!peerUid) return;

  const dmId = getDmId(currentUser.uid, peerUid);
  const myNick = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");

  activateChat({
    type: "dm",
    id: dmId,
    peerUid,
    title: peerNick,
    subtitle: "Личный чат",
    dbPath: `dms/${dmId}/messages`
  });

  try {
    await set(ref(db, `userDms/${currentUser.uid}/${dmId}`), {
      dmId,
      peerUid,
      peerNick,
      updatedAt: Date.now()
    });

    await set(ref(db, `userDms/${peerUid}/${dmId}`), {
      dmId,
      peerUid: currentUser.uid,
      peerNick: myNick,
      updatedAt: Date.now()
    });
  } catch (err) {
    showDbWarning("Ошибка записи в userDms (проверьте правила Firebase): " + err.message);
  }
}

function listenUserDms() {
  if (dmsUnsubscribe) dmsUnsubscribe();
  dmsUnsubscribe = onValue(
    ref(db, `userDms/${currentUser.uid}`),
    (snap) => {
      userDmsMap = snap.val() || {};
      if (gameHooks.onUsersOrDmsUpdated) gameHooks.onUsersOrDmsUpdated();
      const dmList = document.getElementById("dm-list");
      dmList.innerHTML = "";
      const items = Object.values(userDmsMap).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

      if (items.length === 0) {
        dmList.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px;">Пока нет личных чатов. Найдите друга через поиск выше.</div>`;
        return;
      }

      items.forEach((dm) => {
        const peerProfile = allUsers[dm.peerUid] || {};
        const item = document.createElement("div");
        item.className = "chat-item" + (activeChat && activeChat.id === dm.dmId ? " active" : "");
        item.innerHTML = `
          <div class="chat-item-avatar">${renderAvatarContent(dm.peerNick, peerProfile.avatar)}</div>
          <div class="chat-item-info">
            <div class="chat-item-title">${escapeHtml(dm.peerNick || "Собеседник")}</div>
            <div class="chat-item-sub">Личная переписка</div>
          </div>
        `;
        item.addEventListener("click", () => {
          activateChat({
            type: "dm",
            id: dm.dmId,
            peerUid: dm.peerUid,
            title: dm.peerNick || "Собеседник",
            subtitle: "Личный чат",
            dbPath: `dms/${dm.dmId}/messages`
          });
        });
        dmList.appendChild(item);
      });
    },
    (err) => {
      showDbWarning("Нет доступа к списку ЛС (userDms): " + err.message);
    }
  );
}

const roomModal = document.getElementById("room-modal");
const roomModalTitle = document.getElementById("room-modal-title");
const roomModalSubmit = document.getElementById("room-modal-submit");

document.getElementById("open-create-room").addEventListener("click", () => {
  roomModalTitle.textContent = "Создать комнату";
  roomModalSubmit.textContent = "Создать и войти";
  document.getElementById("room-form").reset();
  document.querySelectorAll(".gen-key-btn").forEach((b) => b.classList.remove("hidden"));
  roomModal.classList.remove("hidden");
});

document.getElementById("open-join-room").addEventListener("click", () => {
  roomModalTitle.textContent = "Войти в комнату";
  roomModalSubmit.textContent = "Подключиться";
  document.getElementById("room-form").reset();
  document.querySelectorAll(".gen-key-btn").forEach((b) => b.classList.add("hidden"));
  roomModal.classList.remove("hidden");
});

document.getElementById("close-room-modal").addEventListener("click", () => {
  roomModal.classList.add("hidden");
});

document.querySelectorAll(".gen-key-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let res = "";
    for (let i = 0; i < 6; i++) {
      res += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    document.getElementById(btn.dataset.target).value = res;
  });
});

async function computeRoomHash(name, key1, key2) {
  const raw = `${name.trim().toLowerCase()}::${key1.trim()}::${key2.trim()}`;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

document.getElementById("room-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("room-name-input").value.trim();
  const key1 = document.getElementById("room-key1-input").value.trim();
  const key2 = document.getElementById("room-key2-input").value.trim();
  if (!name || !key1 || !key2) return;

  const roomId = await computeRoomHash(name, key1, key2);
  const roomObj = { roomId, name, key1, key2 };

  savedRooms = savedRooms.filter((r) => r.roomId !== roomId);
  savedRooms.unshift(roomObj);
  localStorage.setItem(`hamster_rooms_${currentUser.uid}`, JSON.stringify(savedRooms));
  renderRoomList();

  roomModal.classList.add("hidden");
  openRoomChat(roomObj);
});

function loadSavedRooms() {
  try {
    savedRooms = JSON.parse(localStorage.getItem(`hamster_rooms_${currentUser.uid}`)) || [];
  } catch {
    savedRooms = [];
  }
  renderRoomList();
}

function renderRoomList() {
  const list = document.getElementById("room-list");
  list.innerHTML = "";
  if (savedRooms.length === 0) {
    list.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px;">Нет сохранённых комнат. Создайте новую или войдите по ключам.</div>`;
    return;
  }

  savedRooms.forEach((r) => {
    const item = document.createElement("div");
    item.className = "chat-item" + (activeChat && activeChat.id === r.roomId ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">🔐</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(r.name)}</div>
        <div class="chat-item-sub">Секретная комната</div>
      </div>
    `;
    item.addEventListener("click", () => openRoomChat(r));
    list.appendChild(item);
  });
}

function openRoomChat(roomObj) {
  activateChat({
    type: "room",
    id: roomObj.roomId,
    title: roomObj.name,
    subtitle: "Нажмите «🔑 Ключи», чтобы посмотреть",
    roomData: roomObj,
    dbPath: `rooms/${roomObj.roomId}/messages`
  });
  renderRoomList();
}

// ==========================================
// ЧАТ, ЦИТАТЫ, РЕДАКТИРОВАНИЕ, УДАЛЕНИЕ И РЕАКЦИИ
// ==========================================

const lightbox = document.getElementById("image-lightbox");
const lightboxImg = document.getElementById("lightbox-img");
lightbox.addEventListener("click", () => {
  lightbox.classList.add("hidden");
  lightboxImg.src = "";
});

const replyPreviewEl = document.getElementById("reply-preview");
const replyPreviewAuthor = document.getElementById("reply-preview-author");
const replyPreviewText = document.getElementById("reply-preview-text");

function setReplyDraft(msg) {
  cancelEditingDraft();
  replyToDraft = {
    author: msg.author || "Хомяк",
    text: msg.text || (msg.sticker ? "Стикер" : msg.image ? "Фотография" : "Сообщение")
  };
  replyPreviewAuthor.textContent = replyToDraft.author;
  replyPreviewText.textContent = replyToDraft.text;
  replyPreviewEl.classList.remove("hidden");
  document.getElementById("message-input").focus();
}

function clearReplyDraft() {
  replyToDraft = null;
  if (!editingMsgKey) {
    replyPreviewEl?.classList.add("hidden");
  }
}

function startEditingMessage(msg) {
  if (!msg || !msg._key || !msg.text) return;
  replyToDraft = null;
  editingMsgKey = msg._key;
  replyPreviewAuthor.textContent = "✏️ Редактирование сообщения";
  replyPreviewText.textContent = msg.text;
  replyPreviewEl.classList.remove("hidden");

  const input = document.getElementById("message-input");
  const sendBtn = document.getElementById("send-btn");
  input.value = msg.text;
  if (sendBtn) sendBtn.textContent = "✔";
  input.focus();
}

function cancelEditingDraft() {
  editingMsgKey = null;
  const sendBtn = document.getElementById("send-btn");
  if (sendBtn) sendBtn.textContent = "➤";
  if (!replyToDraft) {
    replyPreviewEl?.classList.add("hidden");
  }
}

document.getElementById("reply-cancel-btn")?.addEventListener("click", () => {
  if (editingMsgKey) {
    document.getElementById("message-input").value = "";
    cancelEditingDraft();
  }
  clearReplyDraft();
});

async function deleteOwnMessage(msgKey) {
  if (!activeChat || !currentUser || !msgKey) return;
  const ok = window.confirm("Удалить это сообщение для всех участников?");
  if (!ok) return;

  if (editingMsgKey === msgKey) {
    document.getElementById("message-input").value = "";
    cancelEditingDraft();
  }

  try {
    await remove(ref(db, `${activeChat.dbPath}/${msgKey}`));
  } catch (err) {
    showDbWarning("Не удалось удалить сообщение: " + err.message);
  }
}

function activateChat(chatObj) {
  if (currentMessagesRef) {
    off(currentMessagesRef);
  }
  if (keysRevealTimer) {
    clearTimeout(keysRevealTimer);
    keysRevealTimer = null;
  }
  activeChat = chatObj;
  clearReplyDraft();
  cancelEditingDraft();
  document.getElementById("sticker-popover")?.classList.add("hidden");

  document.getElementById("empty-chat").classList.add("hidden");
  document.getElementById("active-chat").classList.remove("hidden");
  document.getElementById("chat-header-title").textContent = chatObj.title;
  document.getElementById("chat-header-sub").textContent = chatObj.subtitle;
  document.getElementById("room-tools").classList.toggle("hidden", chatObj.type !== "room");
  const copyBtn = document.getElementById("copy-room-btn");
  if (copyBtn) copyBtn.textContent = "🔑 Ключи";
  document.body.classList.add("mobile-chat-open");

  const box = document.getElementById("messages-box");
  box.innerHTML = "";

  currentMessagesRef = query(ref(db, chatObj.dbPath), limitToLast(80));
  onValue(
    currentMessagesRef,
    (snap) => {
      const data = snap.val() || {};
      lastRenderedMsgs = Object.entries(data)
        .map(([key, val]) => ({ ...val, _key: key }))
        .sort((a, b) => (a.ts || 0) - (b.ts || 0));

      const newest = lastRenderedMsgs[lastRenderedMsgs.length - 1];
      if (newest && newest.uid !== currentUser.uid && (newest.ts || 0) > lastNotifiedTs) {
        lastNotifiedTs = newest.ts;
        const preview = newest.text || (newest.sticker ? "Отправил(а) стикер" : "Отправил(а) фото");
        triggerPushNotification(newest.author || chatObj.title, preview);
      }

      renderMessagesList();
    },
    (err) => {
      box.innerHTML = `<div class="db-warning" style="margin:auto;">Нет доступа к сообщениям (${chatObj.dbPath}): ${escapeHtml(err.message)}</div>`;
    }
  );
}

async function toggleMessageReaction(msgKey, emoji) {
  if (!activeChat || !currentUser || !msgKey) return;
  const rRef = ref(db, `${activeChat.dbPath}/${msgKey}/reactions/${emoji}/${currentUser.uid}`);
  try {
    const snap = await get(rRef);
    if (snap.exists()) {
      await remove(rRef);
    } else {
      await set(rRef, true);
    }
  } catch (err) {
    showDbWarning("Не удалось обновить реакцию: " + err.message);
  }
}

function renderMessagesList() {
  if (!activeChat) return;
  const box = document.getElementById("messages-box");
  box.innerHTML = "";

  lastRenderedMsgs.forEach((m) => {
    const isOwn = m.uid === currentUser.uid;
    const row = document.createElement("div");
    row.className = "msg-row " + (isOwn ? "own" : "other");
    const timeStr = m.ts
      ? new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "";

    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";

    if (m.replyTo && m.replyTo.text) {
      const quote = document.createElement("div");
      quote.className = "msg-quote";
      quote.innerHTML = `
        <div class="msg-quote-author">${escapeHtml(m.replyTo.author || "Хомяк")}</div>
        <div class="msg-quote-text">${escapeHtml(m.replyTo.text)}</div>
      `;
      bubble.appendChild(quote);
    }

    if (m.battleInvite && m.battleId && gameHooks.buildChatBattleCard) {
      const card = gameHooks.buildChatBattleCard(m.battleId, isOwn);
      bubble.appendChild(card);
    } else if (m.sticker && typeof m.sticker === "string") {
      bubble.style.background = "transparent";
      bubble.style.padding = "4px";
      bubble.style.color = "var(--text-main)";
      const stImg = document.createElement("img");
      stImg.src = m.sticker;
      stImg.alt = "Стикер";
      stImg.style.cssText = "width:136px;height:136px;object-fit:contain;display:block;";
      stImg.addEventListener("load", () => {
        box.scrollTop = box.scrollHeight;
      });
      bubble.appendChild(stImg);
    } else {
      if (m.image && typeof m.image === "string" && m.image.startsWith("data:image/")) {
        const imgEl = document.createElement("img");
        imgEl.src = m.image;
        imgEl.className = "msg-img";
        imgEl.alt = "Изображение";
        imgEl.addEventListener("click", () => {
          lightboxImg.src = m.image;
          lightbox.classList.remove("hidden");
        });
        imgEl.addEventListener("load", () => {
          box.scrollTop = box.scrollHeight;
        });
        bubble.appendChild(imgEl);
      }

      if (m.text) {
        const textDiv = document.createElement("div");
        textDiv.textContent = m.text;
        bubble.appendChild(textDiv);
      }
    }

    const timeDiv = document.createElement("div");
    timeDiv.className = "msg-time";
    timeDiv.textContent = (m.edited ? "ред. • " : "") + timeStr;
    bubble.appendChild(timeDiv);

    if (!isOwn) {
      const authorDiv = document.createElement("div");
      authorDiv.className = "msg-author";
      authorDiv.textContent = m.author || "Хомяк";
      row.appendChild(authorDiv);
    }

    row.appendChild(bubble);

    if (m.reactions && typeof m.reactions === "object") {
      const rxWrap = document.createElement("div");
      rxWrap.className = "msg-reactions";
      Object.entries(m.reactions).forEach(([emoji, usersObj]) => {
        if (!usersObj || typeof usersObj !== "object") return;
        const count = Object.keys(usersObj).length;
        if (count === 0) return;
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "reaction-pill" + (usersObj[currentUser.uid] ? " active" : "");
        pill.textContent = `${emoji} ${count}`;
        pill.addEventListener("click", () => toggleMessageReaction(m._key, emoji));
        rxWrap.appendChild(pill);
      });
      if (rxWrap.children.length > 0) row.appendChild(rxWrap);
    }

    if (!m.battleInvite) {
      const actionsBar = document.createElement("div");
      actionsBar.className = "msg-actions";

      const replyBtn = document.createElement("button");
      replyBtn.type = "button";
      replyBtn.className = "reply-msg-btn";
      replyBtn.title = "Ответить";
      replyBtn.textContent = "↩";
      replyBtn.addEventListener("click", () => setReplyDraft(m));
      actionsBar.appendChild(replyBtn);

      if (isOwn && m.text && !m.sticker) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "reply-msg-btn";
        editBtn.title = "Редактировать";
        editBtn.textContent = "✏️";
        editBtn.addEventListener("click", () => startEditingMessage(m));
        actionsBar.appendChild(editBtn);
      }

      if (isOwn) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "reply-msg-btn";
        delBtn.title = "Удалить";
        delBtn.textContent = "🗑️";
        delBtn.addEventListener("click", () => deleteOwnMessage(m._key));
        actionsBar.appendChild(delBtn);
      }

      ["❤️", "😂", "👍"].forEach((em) => {
        const rBtn = document.createElement("button");
        rBtn.type = "button";
        rBtn.className = "react-btn";
        rBtn.textContent = em;
        rBtn.addEventListener("click", () => toggleMessageReaction(m._key, em));
        actionsBar.appendChild(rBtn);
      });

      row.appendChild(actionsBar);
    }

    box.appendChild(row);
  });
  box.scrollTop = box.scrollHeight;
}

document.getElementById("mobile-back-btn").addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

document.getElementById("copy-room-btn").addEventListener("click", () => {
  if (!activeChat || activeChat.type !== "room") return;
  const r = activeChat.roomData;
  const invite = `Комната: ${r.name}\nКлюч 1: ${r.key1}\nКлюч 2: ${r.key2}`;
  navigator.clipboard?.writeText(invite).catch(() => {});

  const subEl = document.getElementById("chat-header-sub");
  const btn = document.getElementById("copy-room-btn");

  subEl.textContent = `Ключи: ${r.key1} • ${r.key2} (скопировано)`;
  btn.textContent = "✅ Показано";

  if (keysRevealTimer) clearTimeout(keysRevealTimer);
  keysRevealTimer = setTimeout(() => {
    if (activeChat && activeChat.id === r.roomId) {
      subEl.textContent = "Нажмите «🔑 Ключи», чтобы посмотреть";
      btn.textContent = "🔑 Ключи";
    }
  }, 6000);
});

const attachImgBtn = document.getElementById("attach-img-btn");
const chatImageInput = document.getElementById("chat-image-input");
const messageInput = document.getElementById("message-input");

attachImgBtn.addEventListener("click", () => {
  if (!activeChat || !currentUser) return;
  chatImageInput.click();
});

function compressAndSendImage(file) {
  if (!file || !activeChat || !currentUser) return;
  if (editingMsgKey) cancelEditingDraft();

  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = async () => {
      const maxSide = 720;
      let w = img.width;
      let h = img.height;
      if (w > maxSide || h > maxSide) {
        if (w > h) {
          h = Math.round((h * maxSide) / w);
          w = maxSide;
        } else {
          w = Math.round((w * maxSide) / h);
          h = maxSide;
        }
      }
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = c.toDataURL("image/jpeg", 0.72);

      const caption = messageInput.value.trim();
      messageInput.value = "";
      const author = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");

      const payload = {
        uid: currentUser.uid,
        author,
        text: caption,
        image: dataUrl,
        ts: Date.now()
      };
      if (replyToDraft) {
        payload.replyTo = replyToDraft;
        clearReplyDraft();
      }

      try {
        await push(ref(db, activeChat.dbPath), payload);
      } catch (err) {
        showDbWarning("Не удалось отправить картинку: " + err.message);
      }
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

chatImageInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) compressAndSendImage(file);
  chatImageInput.value = "";
});

messageInput.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      e.preventDefault();
      const file = item.getAsFile();
      if (file) compressAndSendImage(file);
      break;
    }
  }
});

document.getElementById("message-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeChat || !currentUser) return;
  const text = messageInput.value.trim();
  if (!text) return;

  messageInput.value = "";

  // Режим редактирования существующего сообщения
  if (editingMsgKey) {
    const targetKey = editingMsgKey;
    cancelEditingDraft();
    try {
      await update(ref(db, `${activeChat.dbPath}/${targetKey}`), {
        text,
        edited: true,
        editedAt: Date.now()
      });
    } catch (err) {
      showDbWarning("Не удалось отредактировать сообщение: " + err.message);
    }
    return;
  }

  // Режим отправки нового сообщения
  const author = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");
  const payload = {
    uid: currentUser.uid,
    author,
    text,
    ts: Date.now()
  };
  if (replyToDraft) {
    payload.replyTo = replyToDraft;
    clearReplyDraft();
  }

  try {
    await push(ref(db, activeChat.dbPath), payload);
  } catch (err) {
    showDbWarning("Не удалось отправить сообщение: " + err.message);
  }
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
