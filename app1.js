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
export const auth = getAuth(app);
export const db = getDatabase(app);

export const state = {
  currentUser: null,
  allUsers: {},
  userDmsMap: {},
  savedRooms: [],
  activeChat: null,
  lastRenderedMsgs: [],
  allBattles: {},
  currentBattleId: null,
  draftFleet: []
};

let isRegisterMode = false;
let currentMessagesRef = null;
let usersUnsubscribe = null;
let dmsUnsubscribe = null;
let battlesUnsubscribe = null;
let replyToDraft = null;
let lastNotifiedTs = Date.now();
let deferredInstallPrompt = null;
let swRegistration = null;
let availableStickers = [];

const hooks = {
  onGamesTabOpen: null,
  onUsersOrDmsUpdated: null,
  onBattlesUpdated: null,
  onAcceptBattleInvite: null
};

export function registerGameHooks(newHooks) {
  Object.assign(hooks, newHooks);
}

// ==========================================
// УТИЛИТЫ И УВЕДОМЛЕНИЯ
// ==========================================

const dbWarning = document.getElementById("db-warning");

export function showDbWarning(text) {
  if (!dbWarning) return;
  dbWarning.textContent = text;
  dbWarning.classList.remove("hidden");
}

export function clearDbWarning() {
  if (!dbWarning) return;
  dbWarning.textContent = "";
  dbWarning.classList.add("hidden");
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function getDmId(uid1, uid2) {
  return [uid1, uid2].sort().join("_");
}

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
// АВТОЗАГРУЗКА СТИКЕРОВ ДЛЯ GITHUB PAGES
// ==========================================

function checkImageExists(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(url);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function getGitHubRepoInfo() {
  const host = window.location.hostname;
  const pathParts = window.location.pathname.split("/").filter(Boolean);
  if (host.endsWith(".github.io")) {
    const owner = host.replace(".github.io", "");
    const repo = pathParts.length > 0 ? pathParts[0] : `${owner}.github.io`;
    return { owner, repo };
  }
  return null;
}

async function discoverStickers() {
  const found = new Set();

  // 1. GitHub Contents API (автоматически читает любые имена PNG в папке stickers/ на GitHub Pages)
  const gh = getGitHubRepoInfo();
  if (gh) {
    try {
      const apiUrl = `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/stickers`;
      const res = await fetch(apiUrl, { headers: { Accept: "application/vnd.github.v3+json" } });
      if (res.ok) {
        const files = await res.json();
        if (Array.isArray(files)) {
          files.forEach((f) => {
            if (f && f.type === "file" && typeof f.name === "string" && f.name.toLowerCase().endsWith(".png")) {
              found.add(`./stickers/${encodeURIComponent(f.name)}`);
            }
          });
        }
      }
    } catch {}
  }

  // 2. Попытка прочитать stickers/manifest.json (запасной вариант)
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

  // 3. Зондирование нумерованных PNG (1.png..60.png, sticker1.png..30.png) для локального запуска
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
    if (!state.activeChat || !state.currentUser) return;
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
    grid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;color:var(--text-muted);text-align:center;padding:8px;">В папке <b>stickers</b> пока не найдено PNG-файлов.</div>`;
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
  if (!state.activeChat || !state.currentUser) return;
  const author =
    state.currentUser.displayName ||
    (state.currentUser.email ? state.currentUser.email.split("@")[0] : "Хомяк");
  const payload = {
    uid: state.currentUser.uid,
    author,
    sticker: stickerUrl,
    ts: Date.now()
  };
  if (replyToDraft) {
    payload.replyTo = replyToDraft;
    clearReplyDraft();
  }
  try {
    await push(ref(db, state.activeChat.dbPath), payload);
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
    state.currentUser = user;
    clearDbWarning();
    const displayNick = user.displayName || (user.email ? user.email.split("@")[0] : "Хомяк");
    document.getElementById("my-name").textContent = displayNick;
    document.getElementById("my-avatar").textContent = displayNick.charAt(0).toUpperCase();

    authScreen.classList.add("hidden");
    appScreen.classList.remove("hidden");

    loadSavedRooms();
    listenUsers();
    listenUserDms();
    listenBattles();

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
    state.currentUser = null;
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
    if (battlesUnsubscribe) {
      battlesUnsubscribe();
      battlesUnsubscribe = null;
    }
    state.activeChat = null;
    state.allBattles = {};
    state.currentBattleId = null;
    clearReplyDraft();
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
  if (!file || !state.currentUser) return;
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
        await update(ref(db, `users/${state.currentUser.uid}`), { avatar: dataUrl });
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

export function switchSidebarTab(target) {
  document.querySelectorAll(".nav-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  document.getElementById("pane-dms").classList.toggle("hidden", target !== "dms");
  document.getElementById("pane-rooms").classList.toggle("hidden", target !== "rooms");
  document.getElementById("pane-other").classList.toggle("hidden", target !== "other");
  if (target === "other" && hooks.onGamesTabOpen) {
    hooks.onGamesTabOpen();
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
      state.allUsers = snap.val() || {};
      renderUserSearch();
      if (hooks.onUsersOrDmsUpdated) hooks.onUsersOrDmsUpdated();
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

  if (!q || !state.currentUser) {
    wrap.classList.add("hidden");
    return;
  }

  wrap.classList.remove("hidden");
  const matches = Object.entries(state.allUsers)
    .map(([key, val]) => {
      const obj = val && typeof val === "object" ? val : {};
      const uid = obj.uid || key;
      const nick = obj.nick || (obj.email ? obj.email.split("@")[0] : "");
      return { ...obj, uid, nick };
    })
    .filter((u) => u.uid && u.uid !== state.currentUser.uid && u.nick && u.nick.toLowerCase().includes(q));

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

async function openDmChat(peerUser) {
  const peerUid = peerUser.uid;
  const peerNick = peerUser.nick || "Собеседник";
  if (!peerUid || !state.currentUser) return;

  const dmId = getDmId(state.currentUser.uid, peerUid);
  const myNick =
    state.currentUser.displayName ||
    (state.currentUser.email ? state.currentUser.email.split("@")[0] : "Хомяк");

  activateChat({
    type: "dm",
    id: dmId,
    peerUid,
    title: peerNick,
    subtitle: "Личный чат",
    dbPath: `dms/${dmId}/messages`
  });

  try {
    await set(ref(db, `userDms/${state.currentUser.uid}/${dmId}`), {
      dmId,
      peerUid,
      peerNick,
      updatedAt: Date.now()
    });

    await set(ref(db, `userDms/${peerUid}/${dmId}`), {
      dmId,
      peerUid: state.currentUser.uid,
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
    ref(db, `userDms/${state.currentUser.uid}`),
    (snap) => {
      state.userDmsMap = snap.val() || {};
      if (hooks.onUsersOrDmsUpdated) hooks.onUsersOrDmsUpdated();
      const dmList = document.getElementById("dm-list");
      dmList.innerHTML = "";
      const items = Object.values(state.userDmsMap).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

      if (items.length === 0) {
        dmList.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px;">Пока нет личных чатов. Найдите друга через поиск выше.</div>`;
        return;
      }

      items.forEach((dm) => {
        const peerProfile = state.allUsers[dm.peerUid] || {};
        const item = document.createElement("div");
        item.className = "chat-item" + (state.activeChat && state.activeChat.id === dm.dmId ? " active" : "");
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

  state.savedRooms = state.savedRooms.filter((r) => r.roomId !== roomId);
  state.savedRooms.unshift(roomObj);
  localStorage.setItem(`hamster_rooms_${state.currentUser.uid}`, JSON.stringify(state.savedRooms));
  renderRoomList();

  roomModal.classList.add("hidden");
  openRoomChat(roomObj);
});

function loadSavedRooms() {
  try {
    state.savedRooms = JSON.parse(localStorage.getItem(`hamster_rooms_${state.currentUser.uid}`)) || [];
  } catch {
    state.savedRooms = [];
  }
  renderRoomList();
}

function renderRoomList() {
  const list = document.getElementById("room-list");
  list.innerHTML = "";
  if (state.savedRooms.length === 0) {
    list.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:6px;">Нет сохранённых комнат. Создайте новую или войдите по ключам.</div>`;
    return;
  }

  state.savedRooms.forEach((r) => {
    const item = document.createElement("div");
    item.className = "chat-item" + (state.activeChat && state.activeChat.id === r.roomId ? " active" : "");
    item.innerHTML = `
      <div class="chat-item-avatar">🔐</div>
      <div class="chat-item-info">
        <div class="chat-item-title">${escapeHtml(r.name)}</div>
        <div class="chat-item-sub">Ключи: ${escapeHtml(r.key1)} / ${escapeHtml(r.key2)}</div>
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
    subtitle: `Ключи: ${roomObj.key1} • ${roomObj.key2}`,
    roomData: roomObj,
    dbPath: `rooms/${roomObj.roomId}/messages`
  });
  renderRoomList();
}

// ==========================================
// ПОДПИСКА НА БОИ (СИНХРОНИЗАЦИЯ КАРТОЧЕК В ЧАТЕ)
// ==========================================

function listenBattles() {
  if (battlesUnsubscribe) battlesUnsubscribe();
  battlesUnsubscribe = onValue(
    ref(db, "battles"),
    (snap) => {
      const raw = snap.val() || {};
      const mine = {};
      Object.entries(raw).forEach(([id, b]) => {
        if (b && (b.p1 === state.currentUser.uid || b.p2 === state.currentUser.uid || id.includes(state.currentUser.uid))) {
          mine[id] = b;
        }
      });
      state.allBattles = mine;

      if (state.currentBattleId && !state.allBattles[state.currentBattleId]) {
        state.currentBattleId = null;
      }
      if (!state.currentBattleId) {
        const activeEntry = Object.entries(state.allBattles).find(
          ([, b]) =>
            b.status === "placing" ||
            b.status === "playing" ||
            (b.status === "pending" && b.challenger === state.currentUser.uid)
        );
        if (activeEntry) {
          state.currentBattleId = activeEntry[0];
        }
      }

      if (hooks.onBattlesUpdated) hooks.onBattlesUpdated();
      renderMessagesList();
    },
    (err) => {
      showDbWarning("Нет доступа к ветке battles в Firebase Rules: " + err.message);
    }
  );
}

// ==========================================
// ЧАТ, ЦИТАТЫ, РЕАКЦИИ И СООБЩЕНИЯ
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
  replyPreviewEl?.classList.add("hidden");
}

document.getElementById("reply-cancel-btn")?.addEventListener("click", clearReplyDraft);

export function activateChat(chatObj) {
  if (currentMessagesRef) {
    off(currentMessagesRef);
  }
  state.activeChat = chatObj;
  clearReplyDraft();
  document.getElementById("sticker-popover")?.classList.add("hidden");

  document.getElementById("empty-chat").classList.add("hidden");
  document.getElementById("active-chat").classList.remove("hidden");
  document.getElementById("chat-header-title").textContent = chatObj.title;
  document.getElementById("chat-header-sub").textContent = chatObj.subtitle;
  document.getElementById("room-tools").classList.toggle("hidden", chatObj.type !== "room");
  document.body.classList.add("mobile-chat-open");

  const box = document.getElementById("messages-box");
  box.innerHTML = "";

  currentMessagesRef = query(ref(db, chatObj.dbPath), limitToLast(80));
  onValue(
    currentMessagesRef,
    (snap) => {
      const data = snap.val() || {};
      state.lastRenderedMsgs = Object.entries(data)
        .map(([key, val]) => ({ ...val, _key: key }))
        .sort((a, b) => (a.ts || 0) - (b.ts || 0));

      const newest = state.lastRenderedMsgs[state.lastRenderedMsgs.length - 1];
      if (newest && newest.uid !== state.currentUser.uid && (newest.ts || 0) > lastNotifiedTs) {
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
  if (!state.activeChat || !state.currentUser || !msgKey) return;
  const rRef = ref(db, `${state.activeChat.dbPath}/${msgKey}/reactions/${emoji}/${state.currentUser.uid}`);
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

export function renderMessagesList() {
  if (!state.activeChat || !state.currentUser) return;
  const box = document.getElementById("messages-box");
  box.innerHTML = "";

  state.lastRenderedMsgs.forEach((m) => {
    const isOwn = m.uid === state.currentUser.uid;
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

    if (m.battleInvite && m.battleId) {
      const card = buildChatBattleCard(m.battleId, isOwn);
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
    timeDiv.textContent = timeStr;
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
        pill.className = "reaction-pill" + (usersObj[state.currentUser.uid] ? " active" : "");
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

function buildChatBattleCard(battleId, isOwn) {
  const card = document.createElement("div");
  card.className = "battle-chat-card";

  const battle = state.allBattles[battleId];
  const title = document.createElement("div");
  title.className = "battle-chat-title";
  title.textContent = "🚢 Вызов в Морской бой";
  card.appendChild(title);

  const desc = document.createElement("div");
  desc.style.fontSize = "13px";

  const actions = document.createElement("div");
  actions.className = "battle-chat-btns";

  if (!battle) {
    desc.textContent = "Вызов отменён или партия завершена.";
    card.appendChild(desc);
    return card;
  }

  if (battle.status === "pending") {
    if (isOwn || battle.challenger === state.currentUser.uid) {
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
        if (hooks.onAcceptBattleInvite) {
          await hooks.onAcceptBattleInvite(battleId);
        }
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
      state.currentBattleId = battleId;
      document.body.classList.remove("mobile-chat-open");
      switchSidebarTab("other");
    });
    actions.appendChild(openBtn);
  } else if (battle.status === "finished") {
    const won = battle.winner === state.currentUser.uid;
    desc.textContent = won ? "🏆 Вы победили в этой партии!" : "💥 Партия завершена.";
  }

  card.appendChild(desc);
  if (actions.children.length > 0) {
    card.appendChild(actions);
  }
  return card;
}

document.getElementById("mobile-back-btn").addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

document.getElementById("copy-room-btn").addEventListener("click", () => {
  if (!state.activeChat || state.activeChat.type !== "room") return;
  const r = state.activeChat.roomData;
  const invite = `Комната: ${r.name}\nКлюч 1: ${r.key1}\nКлюч 2: ${r.key2}`;
  navigator.clipboard.writeText(invite);
  const btn = document.getElementById("copy-room-btn");
  btn.textContent = "✅ Скопировано";
  setTimeout(() => {
    btn.textContent = "📋 Ключи";
  }, 1500);
});

const attachImgBtn = document.getElementById("attach-img-btn");
const chatImageInput = document.getElementById("chat-image-input");
const messageInput = document.getElementById("message-input");

attachImgBtn.addEventListener("click", () => {
  if (!state.activeChat || !state.currentUser) return;
  chatImageInput.click();
});

function compressAndSendImage(file) {
  if (!file || !state.activeChat || !state.currentUser) return;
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
      const author =
        state.currentUser.displayName ||
        (state.currentUser.email ? state.currentUser.email.split("@")[0] : "Хомяк");

      const payload = {
        uid: state.currentUser.uid,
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
        await push(ref(db, state.activeChat.dbPath), payload);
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
  if (!state.activeChat || !state.currentUser) return;
  const text = messageInput.value.trim();
  if (!text) return;

  messageInput.value = "";
  const author =
    state.currentUser.displayName ||
    (state.currentUser.email ? state.currentUser.email.split("@")[0] : "Хомяк");
  const payload = {
    uid: state.currentUser.uid,
    author,
    text,
    ts: Date.now()
  };
  if (replyToDraft) {
    payload.replyTo = replyToDraft;
    clearReplyDraft();
  }

  try {
    await push(ref(db, state.activeChat.dbPath), payload);
  } catch (err) {
    showDbWarning("Не удалось отправить сообщение: " + err.message);
  }
});
