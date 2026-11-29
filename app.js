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
  off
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
let battlesUnsubscribe = null;

let allBattles = {};
let currentBattleId = null;
let draftFleet = [];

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
    listenBattles();

    update(ref(db, `users/${user.uid}`), {
      uid: user.uid,
      nick: displayNick,
      nickLower: displayNick.toLowerCase(),
      email: user.email || ""
    }).catch((err) => {
      showDbWarning("Нет доступа к ветке users в Firebase Rules: " + err.message);
    });

    get(ref(db, `users/${user.uid}/avatar`)).then((snap) => {
      if (snap.exists() && snap.val()) {
        document.getElementById("my-avatar").innerHTML = `<img src="${snap.val()}" alt="ava" />`;
      }
    }).catch(() => {});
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
    if (battlesUnsubscribe) {
      battlesUnsubscribe();
      battlesUnsubscribe = null;
    }
    activeChat = null;
    allBattles = {};
    currentBattleId = null;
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

function switchSidebarTab(target) {
  document.querySelectorAll(".nav-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  document.getElementById("pane-dms").classList.toggle("hidden", target !== "dms");
  document.getElementById("pane-rooms").classList.toggle("hidden", target !== "rooms");
  document.getElementById("pane-other").classList.toggle("hidden", target !== "other");
  if (target === "other") {
    startFruitGame();
    renderBattleshipUI();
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
      updateBattlePeerSelect();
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
      updateBattlePeerSelect();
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

const lightbox = document.getElementById("image-lightbox");
const lightboxImg = document.getElementById("lightbox-img");
lightbox.addEventListener("click", () => {
  lightbox.classList.add("hidden");
  lightboxImg.src = "";
});

let lastRenderedMsgs = [];

function activateChat(chatObj) {
  if (currentMessagesRef) {
    off(currentMessagesRef);
  }
  activeChat = chatObj;

  document.getElementById("empty-chat").classList.add("hidden");
  document.getElementById("active-chat").classList.remove("hidden");
  document.getElementById("chat-header-title").textContent = chatObj.title;
  document.getElementById("chat-header-sub").textContent = chatObj.subtitle;
  document.getElementById("room-tools").classList.toggle("hidden", chatObj.type !== "room");
  document.body.classList.add("mobile-chat-open");

  const box = document.getElementById("messages-box");
  box.innerHTML = "";

  currentMessagesRef = ref(db, chatObj.dbPath);
  onValue(
    currentMessagesRef,
    (snap) => {
      const data = snap.val() || {};
      lastRenderedMsgs = Object.values(data).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      renderMessagesList();
    },
    (err) => {
      box.innerHTML = `<div class="db-warning" style="margin:auto;">Нет доступа к сообщениям (${chatObj.dbPath}): ${escapeHtml(err.message)}</div>`;
    }
  );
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

    if (m.battleInvite && m.battleId) {
      const card = buildChatBattleCard(m.battleId, isOwn);
      bubble.appendChild(card);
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
    box.appendChild(row);
  });
  box.scrollTop = box.scrollHeight;
}

function buildChatBattleCard(battleId, isOwn) {
  const card = document.createElement("div");
  card.className = "battle-chat-card";

  const battle = allBattles[battleId];
  const title = document.createElement("div");
  title.className = "battle-chat-title";
  title.textContent = "🚢 Вызов в Морской бой";
  card.appendChild(title);

  const desc = document.createElement("div");
  desc.className = "battle-chat-desc";

  const actions = document.createElement("div");
  actions.className = "battle-chat-actions";

  if (!battle) {
    desc.textContent = "Вызов отменён или партия завершена.";
    card.appendChild(desc);
    return card;
  }

  if (battle.status === "pending") {
    if (isOwn || battle.challenger === currentUser.uid) {
      desc.textContent = "Ожидаем подтверждения от соперника...";
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "btn btn-secondary btn-small";
      cancelBtn.textContent = "Отменить вызов";
      cancelBtn.addEventListener("click", () => remove(ref(db, `battles/${battleId}`)));
      actions.appendChild(cancelBtn);
    } else {
      desc.textContent = "Собеседник приглашает вас сыграть!";
      const acceptBtn = document.createElement("button");
      acceptBtn.className = "btn btn-primary btn-small";
      acceptBtn.textContent = "⚔️ Принять бой";
      acceptBtn.addEventListener("click", async () => {
        await acceptBattleInvite(battleId);
      });

      const declineBtn = document.createElement("button");
      declineBtn.className = "btn btn-secondary btn-small";
      declineBtn.textContent = "✕";
      declineBtn.addEventListener("click", () => remove(ref(db, `battles/${battleId}`)));

      actions.appendChild(acceptBtn);
      actions.appendChild(declineBtn);
    }
  } else if (battle.status === "placing" || battle.status === "playing") {
    desc.textContent = battle.status === "placing" ? "Идёт расстановка флота!" : "Бой уже идёт!";
    const openBtn = document.createElement("button");
    openBtn.className = "btn btn-primary btn-small";
    openBtn.textContent = "🎯 Открыть поле боя";
    openBtn.addEventListener("click", () => {
      currentBattleId = battleId;
      document.body.classList.remove("mobile-chat-open");
      switchSidebarTab("other");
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

document.getElementById("mobile-back-btn").addEventListener("click", () => {
  document.body.classList.remove("mobile-chat-open");
});

document.getElementById("copy-room-btn").addEventListener("click", () => {
  if (!activeChat || activeChat.type !== "room") return;
  const r = activeChat.roomData;
  const invite = `Комната: ${r.name}
Ключ 1: ${r.key1}
Ключ 2: ${r.key2}`;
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
  if (!activeChat || !currentUser) return;
  chatImageInput.click();
});

function compressAndSendImage(file) {
  if (!file || !activeChat || !currentUser) return;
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

      try {
        await push(ref(db, activeChat.dbPath), {
          uid: currentUser.uid,
          author,
          text: caption,
          image: dataUrl,
          ts: Date.now()
        });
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
  const author = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");
  try {
    await push(ref(db, activeChat.dbPath), {
      uid: currentUser.uid,
      author,
      text,
      ts: Date.now()
    });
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

// ==========================================
// МОРСКОЙ БОЙ (BATTLESHIP)
// ==========================================

const bsPeerSelect = document.getElementById("bs-peer-select");
const bsChallengeBtn = document.getElementById("bs-challenge-btn");
const bsInvitesList = document.getElementById("bs-invites-list");

function updateBattlePeerSelect() {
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

function listenBattles() {
  if (battlesUnsubscribe) battlesUnsubscribe();
  battlesUnsubscribe = onValue(
    ref(db, "battles"),
    (snap) => {
      const raw = snap.val() || {};
      const mine = {};
      Object.entries(raw).forEach(([id, b]) => {
        if (b && (b.p1 === currentUser.uid || b.p2 === currentUser.uid || id.includes(currentUser.uid))) {
          mine[id] = b;
        }
      });
      allBattles = mine;

      if (currentBattleId && !allBattles[currentBattleId]) {
        currentBattleId = null;
      }
      if (!currentBattleId) {
        const activeEntry = Object.entries(allBattles).find(
          ([, b]) => b.status === "placing" || b.status === "playing" || (b.status === "pending" && b.challenger === currentUser.uid)
        );
        if (activeEntry) {
          currentBattleId = activeEntry[0];
        }
      }

      renderBattleshipUI();
      renderMessagesList();
    },
    (err) => {
      showDbWarning("Нет доступа к ветке battles в Firebase Rules: " + err.message);
    }
  );
}

async function acceptBattleInvite(battleId) {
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
  } catch (err) {
    showDbWarning("Не удалось принять вызов: " + err.message);
  }
}

if (bsChallengeBtn) {
  bsChallengeBtn.addEventListener("click", async () => {
    const peerUid = bsPeerSelect.value;
    if (!peerUid || !currentUser) return;

    const battleId = getDmId(currentUser.uid, peerUid);
    const myNick = currentUser.displayName || (currentUser.email ? currentUser.email.split("@")[0] : "Хомяк");
    const peerProfile = allUsers[peerUid] || {};
    const peerNick = peerProfile.nick || bsPeerSelect.options[bsPeerSelect.selectedIndex]?.text || "Собеседник";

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

function renderBattleshipUI() {
  const lobbyEl = document.getElementById("bs-lobby");
  const waitingEl = document.getElementById("bs-waiting");
  const setupEl = document.getElementById("bs-setup");
  const playEl = document.getElementById("bs-play");
  if (!lobbyEl || !currentUser) return;

  lobbyEl.classList.add("hidden");
  waitingEl.classList.add("hidden");
  setupEl.classList.add("hidden");
  playEl.classList.add("hidden");

  const battle = currentBattleId ? allBattles[currentBattleId] : null;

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
    const setupHint = document.getElementById("bs-setup-hint");
    if (myBoard && myBoard.ready) {
      if (readyBtn) readyBtn.disabled = true;
      if (randomBtn) randomBtn.disabled = true;
      if (setupHint) setupHint.textContent = `Вы готовы! Ожидаем ${peerNick || "соперника"}...`;
    } else {
      if (readyBtn) readyBtn.disabled = false;
      if (randomBtn) randomBtn.disabled = false;
      if (setupHint) setupHint.textContent = "Расставьте корабли и нажмите «Готов к бою»";
    }
    return;
  }

  if (battle.status === "playing" || battle.status === "finished") {
    playEl.classList.remove("hidden");
    const banner = document.getElementById("bs-turn-banner");
    const isMyTurn = battle.status === "playing" && battle.turn === currentUser.uid;

    if (banner) {
      banner.classList.remove("my-turn", "enemy-turn");
      if (battle.status === "finished") {
        const won = battle.winner === currentUser.uid;
        banner.textContent = won ? "🏆 Победа! Флот соперника потоплен!" : "💥 Поражение! Ваш флот уничтожен.";
        banner.classList.add(won ? "my-turn" : "enemy-turn");
      } else if (isMyTurn) {
        banner.textContent = `🎯 Ваш ход! Стреляйте по полю (${peerNick || "соперник"})`;
        banner.classList.add("my-turn");
      } else {
        banner.textContent = `⏳ Ход соперника (${peerNick || "соперник"})...`;
        banner.classList.add("enemy-turn");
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
            cell.classList.add("clickable");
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
      <div style="display:flex;gap:4px;">
        <button class="btn btn-primary btn-small bs-acc">Принять</button>
        <button class="btn btn-secondary btn-small bs-dec">✕</button>
      </div>
    `;
    item.querySelector(".bs-acc").addEventListener("click", () => acceptBattleInvite(id));
    item.querySelector(".bs-dec").addEventListener("click", () => remove(ref(db, `battles/${id}`)));
    bsInvitesList.appendChild(item);
  });
}

// ==========================================
// ФРУКТОВЫЙ СИНТЕЗ
// ==========================================

const canvas = document.getElementById("fruit-canvas");
const ctx = canvas.getContext("2d");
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
let dropX = canvas.width / 2;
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
  document.getElementById("game-score").textContent = "0";
  document.getElementById("next-fruit-label").textContent = FRUITS[nextFruitIdx].emoji;
}

document.getElementById("restart-game-btn").addEventListener("click", resetFruitGame);

function spawnBall(x, y, idx) {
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
  const rect = canvas.getBoundingClientRect();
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
  document.getElementById("next-fruit-label").textContent = FRUITS[nextFruitIdx].emoji;
  setTimeout(() => {
    canDrop = true;
  }, 380);
}

canvas.addEventListener("mousemove", (e) => updateDropPos(e.clientX));
canvas.addEventListener("click", (e) => {
  updateDropPos(e.clientX);
  releaseFruit();
});

canvas.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (e.touches && e.touches[0]) updateDropPos(e.touches[0].clientX);
}, { passive: false });

canvas.addEventListener("touchend", (e) => {
  e.preventDefault();
  releaseFruit();
});

function startFruitGame() {
  if (gameLoopRunning) return;
  gameLoopRunning = true;
  resetFruitGame();
  lastTimestamp = performance.now();
  requestAnimationFrame(stepFruitGame);
}

function updatePhysicsTick() {
  if (isGameOver) return;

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
        document.getElementById("game-score").textContent = String(score);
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
