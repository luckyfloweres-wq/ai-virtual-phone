// 查手机联动 · 纯插件版（apiVersion 1，无需修改宿主）
//
// 解决两件事：
//   1) 角色知道自己手机里生成了什么（聊天、相册、备忘录、外卖……），被问到时能接得住；
//   2) 用户翻角色手机、点开 APP 时，角色有机会发现，并按配置主动发难 / 下一轮发作 / 只记在心里。
//
// 实现方式（都在插件侧完成）：
//   - 直接读查手机的本地数据库 AiPhoneCheckPhoneDB（只读，不写入）
//   - 监听查手机界面的点击：.cp-roster-card（选角色）、.cp-app-btn（点 APP）
//   - 主动回复：派发应用已有的 chat-request-reply 事件，让角色走完整聊天管线
//   - 如果事件没有生效，会退化成「下一轮回复时发作」，不会丢事件

const DB_NAME = "AiPhoneCheckPhoneDB";
const REPLY_EVENT = "chat-request-reply";

const APP_LABELS = {
  home: "手机",
  phone: "电话",
  messages: "信息",
  browser: "浏览器",
  photos: "相册",
  chat: "聊天",
  shopping: "购物",
  assets: "资产",
  notes: "备忘录",
  reading: "阅读",
  xiaohongshu: "小红书",
  takeout: "外卖",
  weibo: "微博",
  douyin: "抖音",
  email: "邮箱",
  music: "音乐",
  x: "X",
  reddit: "Reddit",
  youtube: "YouTube",
  bilibili: "B站",
  instagram: "Instagram",
  telegram: "Telegram",
  steam: "游戏库",
  douban: "豆瓣",
};

const LABEL_TO_APP = Object.fromEntries(
  Object.entries(APP_LABELS)
    .filter(([id]) => id !== "home")
    .map(([id, label]) => [label, id]),
);

const DEFAULTS = {
  knowledgeEnabled: true,
  snoopEnabled: true,
  snoopChance: 35,
  reactionMode: "proactive",
  cooldownMinutes: 180,
  rollWindowMinutes: 10,
  entryDetectSeconds: 15,
  snoopTargetMode: "all",
  snoopTargetNames: "",
  permissionMinutes: 15,
  consentWindow: true,
  awarenessHours: 48,
  maxChars: 1600,
  reactionHint: "",
  debugToast: false,
};

function clip(value, max = 80) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function arr(value, max) {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function joinParts(parts, sep = "；") {
  return parts.map((item) => clip(item, 220)).filter(Boolean).join(sep);
}

function lastMessageText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const text = clip(list[i]?.text ?? list[i]?.transcript ?? "", 70);
    if (text) return text;
  }
  return "";
}

/** 把某个 APP 的 payload 压成 1~3 行可读摘要 */
function summarizeApp(appId, payload) {
  if (!payload || typeof payload !== "object") return "";
  const p = payload;

  switch (appId) {
    case "messages":
      return joinParts(arr(p.threads, 4).map((t) =>
        `${clip(t?.sender, 20)}：${lastMessageText(t?.messages) || clip(t?.preview, 50)}`));

    case "chat": {
      const parts = [];
      for (const c of arr(p.conversations, 3)) {
        parts.push(`${clip(c?.name, 16)}：${lastMessageText(c?.messages) || clip(c?.preview, 50)}`);
      }
      for (const g of arr(p.groups, 2)) {
        parts.push(`群「${clip(g?.name, 16)}」：${lastMessageText(g?.messages) || clip(g?.preview, 50)}`);
      }
      for (const m of arr(p.momentsFeed, 2)) {
        parts.push(`朋友圈 ${clip(m?.authorLabel, 12)}：${clip(m?.body, 60)}`);
      }
      return joinParts(parts);
    }

    case "photos": {
      const albums = arr(p.albums, 3).map((a) => `《${clip(a?.title, 16)}》${clip(a?.count, 4)}张（${clip(a?.moodLabel, 10)}）`);
      const photos = arr(p.photos, 4).map((ph) =>
        `${clip(ph?.title, 18)}${ph?.locationLabel ? `@${clip(ph.locationLabel, 12)}` : ""}：${clip(ph?.description, 50)}`);
      return joinParts([...albums, ...photos]);
    }

    case "notes":
      return joinParts(arr(p.notes, 5).map((n) =>
        `${n?.pinned ? "【置顶】" : ""}${clip(n?.title, 20)}：${clip(n?.preview || n?.body, 50)}`));

    case "browser": {
      const history = arr(p.history, 4).map((h) => `${clip(h?.title, 24)}（${clip(h?.context, 30)}）`);
      const marks = arr(p.bookmarks, 2).map((b) => `收藏「${clip(b?.title, 20)}」`);
      return joinParts([...history, ...marks]);
    }

    case "shopping": {
      const orders = arr(p.orders, 3).map((o) =>
        `${clip(o?.summary, 30)} ${clip(o?.totalLabel, 12)} ${clip(o?.statusLabel, 10)}`);
      const cart = arr(p.cartItems, 3).map((c) => `购物车：${clip(c?.title, 18)}`);
      const saved = arr(p.savedItems, 2).map((s) => `收藏：${clip(s?.title, 18)}`);
      return joinParts([...orders, ...cart, ...saved]);
    }

    case "assets": {
      const accounts = arr(p.accounts, 3).map((a) => `${clip(a?.title, 16)} ${clip(a?.balance, 14)}`);
      const activities = arr(p.activities, 3).map((a) =>
        `${clip(a?.title, 18)} ${clip(a?.amount, 12)}（${clip(a?.category, 10)}）`);
      return joinParts([...accounts, ...activities]);
    }

    case "email":
      return joinParts(arr(p.emails, 4).map((e) =>
        `${clip(e?.senderName, 14)}：${clip(e?.subject, 26)}${e?.unread ? "（未读）" : ""}`));

    case "takeout":
      return joinParts(arr(p.orders, 4).map((o) =>
        `${clip(o?.shopName, 16)} ${arr(o?.items, 3).map((i) => clip(i?.name, 10)).join("/")} ¥${clip(o?.amount, 8)} ${clip(o?.status, 8)}`));

    case "music": {
      const now = p.nowPlayingTrackId
        ? arr(p.recentTracks, 8).find((t) => t?.id === p.nowPlayingTrackId)
        : null;
      const parts = [];
      if (now) parts.push(`正在听：${clip(now?.title, 20)} - ${clip(now?.artist, 16)}`);
      for (const t of arr(p.recentTracks, 4)) {
        if (now && t?.id === now.id) continue;
        parts.push(`${clip(t?.title, 20)} - ${clip(t?.artist, 16)}`);
      }
      for (const t of arr(p.likedTracks, 3)) parts.push(`喜欢：${clip(t?.title, 18)}`);
      for (const pl of arr(p.playlists, 2)) parts.push(`歌单《${clip(pl?.title, 16)}》`);
      return joinParts(parts);
    }

    case "reading": {
      const books = arr(p.currentBooks, 3).map((b) =>
        `在读《${clip(b?.title, 18)}》${clip(b?.progressLabel, 8)}：${clip(b?.summary, 40)}`);
      const quotes = arr(p.highlights, 2).map((h) => `划线「${clip(h?.quote, 30)}」`);
      const notes = arr(p.notes, 2).map((n) => `笔记《${clip(n?.title, 16)}》`);
      return joinParts([...books, ...quotes, ...notes]);
    }

    case "weibo": {
      const mine = arr(p.myPosts, 3).map((post) => `我发：${clip(post?.body, 50)}`);
      const home = arr(p.homePosts, 2).map((post) => `关注 ${clip(post?.authorName, 12)}：${clip(post?.body, 40)}`);
      const trend = arr(p.trendingTopics, 2).map((t) => `热搜「${clip(t?.title, 18)}」`);
      return joinParts([...mine, ...home, ...trend]);
    }

    case "xiaohongshu": {
      const mine = arr(p.myNotes, 3).map((n) => `我发《${clip(n?.title, 20)}》`);
      const home = arr(p.homeNotes, 3).map((n) => `${clip(n?.authorName, 12)}《${clip(n?.title, 18)}》`);
      const threads = arr(p.messageThreads, 2).map((t) => `私信 ${clip(t?.name, 12)}：${lastMessageText(t?.messages)}`);
      return joinParts([...mine, ...home, ...threads]);
    }

    case "douyin": {
      const parts = [];
      if (p.profile?.bio) parts.push(`简介：${clip(p.profile.bio, 30)}`);
      for (const v of arr(p.works, 3)) parts.push(`我发：${clip(v?.title, 24)}`);
      for (const v of arr(p.likedVideos, 3)) parts.push(`点赞：${clip(v?.title, 22)}`);
      for (const v of arr(p.savedVideos, 2)) parts.push(`收藏：${clip(v?.title, 22)}`);
      return joinParts(parts);
    }

    case "bilibili":
      return joinParts([
        ...arr(p.watchHistory, 4).map((v) => `看：${clip(v?.title, 24)}（${clip(v?.stateNote, 16)}）`),
        ...arr(p.favorites, 3).map((v) => `收藏：${clip(v?.title, 22)}`),
      ]);

    case "youtube":
      return joinParts([
        ...arr(p.watchHistory, 4).map((v) => `看：${clip(v?.title, 24)}`),
        ...arr(p.likedVideos, 3).map((v) => `喜欢：${clip(v?.title, 22)}`),
      ]);

    case "instagram":
      return joinParts([
        p.profile?.bio ? `简介：${clip(p.profile.bio, 30)}` : "",
        ...arr(p.posts, 3).map((post) => `${clip(post?.location, 12)}：${clip(post?.caption, 50)}`),
        ...arr(p.highlights, 2).map((h) => `精选「${clip(h?.title, 14)}」`),
      ]);

    case "telegram":
      return joinParts(arr(p.threads, 4).map((t) =>
        `${clip(t?.title, 16)}：${lastMessageText(t?.messages)}`));

    case "x":
      return joinParts([
        ...arr(p.posts, 3).map((post) => `我发：${clip(post?.body, 50)}`),
        ...arr(p.likes, 3).map((like) => `点赞 ${clip(like?.authorName, 12)}：${clip(like?.body, 40)}`),
      ]);

    case "reddit":
      return joinParts([
        ...arr(p.posts, 2).map((post) => `r/${clip(post?.communityName, 16)}：${clip(post?.title, 26)}`),
        ...arr(p.comments, 2).map((c) => `回复：${clip(c?.body, 40)}`),
      ]);

    case "steam":
      return joinParts([
        ...arr(p.recentlyPlayed, 4).map((g) => `${clip(g?.title, 20)} 近两周${clip(g?.recentHours, 6)}h`),
        ...arr(p.wishlist, 3).map((g) => `愿望单：${clip(g?.title, 20)}`),
      ]);

    case "douban":
      return joinParts([
        ...arr(p.activities, 4).map((a) => `${clip(a?.actionLabel, 10)}《${clip(a?.title, 18)}》`),
        ...arr(p.publishedTopics, 2).map((t) => `发帖：${clip(t?.title, 22)}`),
      ]);

    case "phone":
      return joinParts(arr(p.recents, 4).map((c) =>
        `${clip(c?.name, 14)}（${c?.direction === "missed" ? "未接" : c?.direction === "incoming" ? "来电" : "呼出"}）：${clip(c?.summary, 40)}`));

    default: {
      const raw = JSON.stringify(payload);
      return raw && raw !== "{}" ? clip(raw, 160) : "";
    }
  }
}

function buildDigest(snapshots, maxChars) {
  const lines = [];
  for (const snap of snapshots) {
    const label = APP_LABELS[snap?.appId] || snap?.appId;
    const text = summarizeApp(snap?.appId, snap?.payload) || clip(snap?.summary, 120);
    if (!label || !text) continue;
    lines.push(`- ${label}：${text}`);
  }
  if (!lines.length) return "";

  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length > maxChars) {
      const remain = maxChars - used;
      if (remain > 30) kept.push(`${line.slice(0, remain - 1)}…`);
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }
  return kept.join("\n");
}

function humanAgo(timestamp) {
  const diff = Math.max(0, Date.now() - Number(timestamp || 0));
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  return days === 1 ? "昨天" : `${days} 天前`;
}

function pickNumber(raw, fallback, min, max) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function readSettings(ctx) {
  const all = ctx.system.settings.all() || {};
  return {
    knowledgeEnabled: all.knowledgeEnabled !== false,
    snoopEnabled: all.snoopEnabled !== false,
    snoopChance: pickNumber(all.snoopChance, DEFAULTS.snoopChance, 0, 100),
    reactionMode: ["proactive", "nextReply", "silent"].includes(all.reactionMode)
      ? all.reactionMode
      : DEFAULTS.reactionMode,
    cooldownMinutes: pickNumber(all.cooldownMinutes, DEFAULTS.cooldownMinutes, 0, 10080),
    rollWindowMinutes: pickNumber(all.rollWindowMinutes, DEFAULTS.rollWindowMinutes, 0, 1440),
    entryDetectSeconds: pickNumber(all.entryDetectSeconds, DEFAULTS.entryDetectSeconds, 0, 120),
    snoopTargetMode: ["all", "only", "except"].includes(all.snoopTargetMode)
      ? all.snoopTargetMode
      : DEFAULTS.snoopTargetMode,
    snoopTargetNames: String(all.snoopTargetNames ?? "").trim(),
    permissionMinutes: pickNumber(all.permissionMinutes, DEFAULTS.permissionMinutes, 1, 240),
    consentWindow: all.consentWindow !== false,
    awarenessHours: pickNumber(all.awarenessHours, DEFAULTS.awarenessHours, 1, 720),
    maxChars: pickNumber(all.maxChars, DEFAULTS.maxChars, 200, 6000),
    reactionHint: clip(all.reactionHint, 200),
    debugToast: all.debugToast === true,
  };
}

// ── 只读访问查手机数据库 ────────────────────────────────

async function databaseExists() {
  if (typeof indexedDB === "undefined") return false;
  try {
    if (typeof indexedDB.databases === "function") {
      const list = await indexedDB.databases();
      return list.some((item) => item?.name === DB_NAME);
    }
  } catch {
    // 某些浏览器不支持 databases()，退回尝试打开
  }
  return true;
}

function openExistingDb() {
  return new Promise((resolve, reject) => {
    let upgrading = false;
    let request;
    try {
      request = indexedDB.open(DB_NAME);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      // 数据库不存在时不要替宿主创建，直接中止本次升级
      upgrading = true;
      try {
        request.transaction?.abort();
      } catch {
        // ignore
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (upgrading) {
        try { db.close(); } catch { /* ignore */ }
        reject(new Error("checkphone-db-not-found"));
        return;
      }
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error("checkphone-db-open-failed"));
    request.onblocked = () => reject(new Error("checkphone-db-blocked"));
  });
}

function readPhoneDataFromDb(characterId) {
  return new Promise((resolve) => {
    let db;
    openExistingDb().then((opened) => {
      db = opened;
      const stores = [];
      if (db.objectStoreNames.contains("snapshots")) stores.push("snapshots");
      if (db.objectStoreNames.contains("manifests")) stores.push("manifests");
      if (!stores.length) {
        try { db.close(); } catch { /* ignore */ }
        resolve({ snapshots: [], manifest: null });
        return;
      }

      let tx;
      try {
        tx = db.transaction(stores, "readonly");
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve({ snapshots: [], manifest: null });
        return;
      }

      let snapshots = [];
      let manifest = null;
      const snapStore = tx.objectStore("snapshots");
      if (snapStore) {
        const request = snapStore.indexNames.contains("characterId")
          ? snapStore.index("characterId").getAll(characterId)
          : snapStore.getAll();
        request.onsuccess = () => {
          snapshots = (request.result || []).filter((row) => row?.characterId === characterId);
        };
      }
      const manStore = tx.objectStore("manifests");
      if (manStore) {
        const request = manStore.get(characterId);
        request.onsuccess = () => {
          manifest = request.result || null;
        };
      }

      tx.oncomplete = () => {
        try { db.close(); } catch { /* ignore */ }
        snapshots.sort((a, b) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")));
        resolve({ snapshots, manifest });
      };
      tx.onerror = tx.onabort = () => {
        try { db.close(); } catch { /* ignore */ }
        resolve({ snapshots: [], manifest: null });
      };
    }).catch(() => {
      resolve({ snapshots: [], manifest: null });
    });
  });
}

// ── 插件主体 ────────────────────────────────────────────

export default {
  manifest: {
    id: "checkphone-awareness",
    name: "查手机联动",
    apiVersion: 1,
    version: "2.1.2",
    author: "小手机",
    description: "角色知道自己手机里的内容；你翻 TA 手机、点开 APP 时，TA 有机会发现并当场发难（可开关、可调概率）。纯插件，无需改宿主。",
    permissions: ["chat.read", "chat.write", "ui", "storage"],
    settings: [
      { key: "knowledgeEnabled", label: "角色知道自己手机里的内容", type: "boolean", default: true,
        description: "把已生成的手机内容摘要注入角色提示词，被问起时能自然接话" },
      { key: "snoopEnabled", label: "偷看会被发现", type: "boolean", default: true,
        description: "关闭后只保留内容知识，角色不会因为你翻手机而发作" },
      { key: "snoopChance", label: "被发现概率（%）", type: "number", default: 35,
        description: "每次查手机（约 10 分钟窗口内）掷一次骰子；100 = 每次必抓" },
      { key: "reactionMode", label: "发现后的反应方式", type: "select", default: "proactive",
        options: [
          { value: "proactive", label: "主动发消息质问" },
          { value: "nextReply", label: "下一轮回复时发作" },
          { value: "silent", label: "只记在心里" },
        ] },
      { key: "cooldownMinutes", label: "抓包冷却（分钟）", type: "number", default: 180,
        description: "两次抓包之间至少间隔多久，避免连续轰炸" },
      { key: "rollWindowMinutes", label: "同一次查手机的判定窗口（分钟）", type: "number", default: 10,
        description: "连续点开多个 APP 只算一次，不会越翻越容易被抓" },
      { key: "entryDetectSeconds", label: "进入手机后停留多久也算偷看（秒，0=关闭）", type: "number", default: 15,
        description: "进入角色手机后一直没点 APP，停留超过这个时间也会掷一次骰子；点开 APP 则以 APP 为准" },
      { key: "snoopTargetMode", label: "哪些角色会被发现", type: "select", default: "all",
        options: [
          { value: "all", label: "所有角色" },
          { value: "only", label: "只对下面列出的角色" },
          { value: "except", label: "下面列出的角色除外" },
        ],
        description: "默认所有角色。想只让部分角色触发，选「只对」并填名字；想放过几个角色，选「除外」" },
      { key: "snoopTargetNames", label: "角色名单", type: "text", default: "",
        description: "填角色名或角色 ID，逗号/顿号/换行分隔。例：沈砚，林晚。仅对上面的「只对」或「除外」生效" },
      { key: "permissionMinutes", label: "角色同意后可查看多久（分钟）", type: "number", default: 15,
        description: "角色在聊天里同意你看手机后，这段时间内不会被抓；过期后恢复概率判定" },
      { key: "consentWindow", label: "角色同意后自动弹出查看窗口", type: "boolean", default: true,
        description: "同意后自动弹一个小窗口，点一下直接进 TA 的手机；关闭后只显示聊天顶部的入口条" },
      { key: "awarenessHours", label: "记仇时长（小时）", type: "number", default: 48,
        description: "抓包后角色在提示词里记着这件事多久" },
      { key: "maxChars", label: "手机内容注入上限（字）", type: "number", default: 1600,
        description: "摘要太长会挤占上下文；建议 1000~2000" },
      { key: "reactionHint", label: "抓包反应要求（可选）", type: "text", default: "",
        description: "例如「先冷笑，再阴阳两句，不要直接承认生气」，会拼进抓包的提示词" },
      { key: "debugToast", label: "调试提示", type: "boolean", default: false,
        description: "抓包触发时在聊天顶部弹一条提示，方便测试概率" },
    ],
  },

  setup(ctx) {
    const stateKey = (characterId) => `cp_state_${characterId}`;
    const dataCache = new Map(); // characterId -> { at, snapshots, manifest }
    const digestCache = new Map(); // characterId -> { at, text, maxChars }
    let lastVisitedCharacterId = null;
    let lastVisitAt = 0;
    let cancelVisitTimer = null;

    function clearVisitTimer() {
      if (cancelVisitTimer) {
        try { cancelVisitTimer(); } catch { /* ignore */ }
        cancelVisitTimer = null;
      }
    }

    // ── 指定角色 / 同意查看 ───────────────────────────────

    const PERMISSION_TTL_MS = 3 * 60 * 1000;
    const consentTimers = new Map();
    let activePhoneModal = null;

    // 查手机浮层的玻璃外观：只影响本插件自己的浮层，不碰聊天室
    const offPhoneModalCss = ctx.ui.injectCSS(`
      div[data-chat-plugin="checkphone-awareness"] {
        background: rgba(9, 15, 23, .34) !important;
        -webkit-backdrop-filter: blur(9px) saturate(125%);
        backdrop-filter: blur(9px) saturate(125%);
      }
      .chat-room-wrapper .cp-phone-header-slot,
      .chat-room-wrapper .cp-phone-header-slot::before,
      .chat-room-wrapper .cp-phone-header-slot::after {
        background: transparent !important;
        background-image: none !important;
        box-shadow: none !important;
        border: 0 !important;
        -webkit-backdrop-filter: none !important;
        backdrop-filter: none !important;
      }
      .cp-phone-card { isolation: isolate; }
      .cp-phone-card::before {
        content: "";
        position: absolute;
        inset: 0;
        z-index: 0;
        border-radius: inherit;
        pointer-events: none;
        background:
          radial-gradient(120% 70% at 18% 0%, rgba(255,255,255,.72), rgba(255,255,255,0) 55%),
          linear-gradient(112deg, rgba(255,255,255,.42) 0%, rgba(255,255,255,0) 26%, rgba(255,255,255,0) 72%, rgba(255,255,255,.20) 100%);
        mix-blend-mode: screen;
      }
      .cp-phone-inner {
        position: relative;
        z-index: 1;
        padding: 22px 22px 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
        font-family: inherit;
        text-align: left;
      }
      .cp-phone-head { display: flex; align-items: center; gap: 10px; }
      .cp-phone-title {
        flex: 1; min-width: 0;
        font-size: 17px; font-weight: 650; letter-spacing: -.01em; line-height: 1.35;
        color: #0b1218;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .cp-phone-status {
        display: flex; align-items: flex-start; gap: 8px;
        font-size: 13px; line-height: 1.62; color: rgba(13,21,28,.64);
      }
      .cp-phone-status-text { flex: 1; min-width: 0; }
      .cp-phone-dot {
        flex: 0 0 auto; width: 7px; height: 7px; margin-top: 7px; border-radius: 50%;
        box-shadow: 0 0 0 3px rgba(47,191,113,.10);
      }
      .cp-phone-dot.is-ok { background: #2fbf71; }
      .cp-phone-dot.is-wait { background: #e0a63a; box-shadow: 0 0 0 3px rgba(224,166,58,.12); }
      .cp-phone-dot.is-off { background: rgba(13,21,28,.28); box-shadow: 0 0 0 3px rgba(13,21,28,.05); }
      .cp-phone-actions { display: flex; flex-direction: column; gap: 9px; }
      .cp-phone-subactions { display: flex; gap: 8px; }
      .cp-phone-btn {
        appearance: none; -webkit-appearance: none;
        font-family: inherit; cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition: transform .14s ease, background .14s ease, opacity .14s ease;
      }
      .cp-phone-btn:active { transform: scale(.985); }
      .cp-phone-btn--primary {
        width: 100%; min-height: 44px; padding: 0 14px;
        border: 0; border-radius: 15px;
        background: linear-gradient(180deg, #1c252e 0%, #0b1117 100%);
        color: #fff; font-size: 14px; font-weight: 600; letter-spacing: .01em;
        box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 9px 22px -9px rgba(6,14,24,.62);
      }
      .cp-phone-btn--secondary {
        flex: 1 1 0; min-width: 0; min-height: 36px; padding: 0 10px;
        border: .5px solid rgba(255,255,255,.72); border-radius: 12px;
        background: rgba(255,255,255,.38);
        color: rgba(13,21,28,.76);
        font-size: 12.5px; font-weight: 550;
        box-shadow: inset 0 1px 0 rgba(255,255,255,.82);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .cp-phone-btn--ghost {
        width: 100%; min-height: 34px; padding: 0 10px;
        border: 0; border-radius: 12px; background: transparent;
        color: rgba(13,21,28,.46); font-size: 12.5px; font-weight: 500;
      }
      .cp-phone-btn--header {
        flex: 0 0 auto; width: auto; min-height: 28px; padding: 0 12px;
        border: .5px solid rgba(255,255,255,.55); border-radius: 999px;
        background: rgba(10,18,26,.07);
        color: #0d151c;
        font-size: 12px; font-weight: 600;
      }
      .cp-phone-btn--icon {
        flex: 0 0 auto; width: 30px; height: 30px; min-height: 30px; padding: 0;
        border: 0; border-radius: 50%;
        background: rgba(10,18,26,.06); color: rgba(10,18,26,.52);
        font-size: 19px; font-weight: 400; line-height: 30px; text-align: center;
      }
      .cp-phone-toggle {
        display: flex; align-items: center; gap: 10px;
        min-height: 42px; padding: 10px 12px;
        border-radius: 14px;
        background: rgba(255,255,255,.34);
        border: .5px solid rgba(255,255,255,.62);
        box-shadow: inset 0 1px 0 rgba(255,255,255,.75);
      }
      .cp-phone-checkbox {
        flex: 0 0 auto; width: 18px; height: 18px; margin: 0;
        accent-color: #0a84ff;
      }
      .cp-phone-toggle-text { font-size: 13px; line-height: 1.45; color: rgba(13,21,28,.78); }
      .cp-phone-note {
        padding: 12px 2px 0;
        border-top: .5px solid rgba(13,21,28,.08);
        font-size: 12px; line-height: 1.66; color: rgba(13,21,28,.44);
      }
      @media (max-width: 360px) {
        .cp-phone-inner { padding: 20px 18px 16px; gap: 13px; }
        .cp-phone-btn--secondary { font-size: 12px; padding: 0 8px; }
      }
      @media (prefers-reduced-transparency: reduce) {
        .cp-phone-card {
          background: #f7fbff !important;
          -webkit-backdrop-filter: none;
          backdrop-filter: none;
        }
        div[data-chat-plugin="checkphone-awareness"] {
          -webkit-backdrop-filter: none;
          backdrop-filter: none;
        }
      }
    `);

    function readKey(key, fallback = null) {
      try {
        const value = ctx.system.storage.get(key);
        return value ?? fallback;
      } catch {
        return fallback;
      }
    }

    function writeKey(key, value) {
      try {
        ctx.system.storage.set(key, value);
      } catch (error) {
        ctx.system.log("保存查手机设置失败", error);
      }
    }

    function removeKey(key) {
      try {
        ctx.system.storage.remove(key);
      } catch {
        // ignore
      }
    }

    function parseTargetNames(raw) {
      return String(raw || "")
        .split(/[,，、;；\n\r]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    }

    function characterKeys(characterId) {
      const character = ctx.data.characters.get(characterId);
      return [characterId, character?.name, character?.wechatID]
        .filter(Boolean)
        .map((item) => String(item).trim())
        .filter(Boolean);
    }

    function matchesNameList(characterId, entries) {
      if (!entries.length) return false;
      const keys = characterKeys(characterId);
      return entries.some((entry) => keys.some((key) =>
        key === entry || (entry.length >= 2 && key.includes(entry))));
    }

    function snoopOverrideKey(characterId) {
      return `cp_snoop_override_${characterId}`;
    }

    function getSnoopOverride(characterId) {
      const value = readKey(snoopOverrideKey(characterId), null);
      return value === true || value === false ? value : null;
    }

    function setSnoopOverride(characterId, value) {
      if (value === null) removeKey(snoopOverrideKey(characterId));
      else writeKey(snoopOverrideKey(characterId), value);
    }

    function isSnoopTarget(characterId, cfg) {
      const override = getSnoopOverride(characterId);
      if (override !== null) return override;
      const entries = parseTargetNames(cfg.snoopTargetNames);
      if (cfg.snoopTargetMode === "only") return matchesNameList(characterId, entries);
      if (cfg.snoopTargetMode === "except") return !matchesNameList(characterId, entries);
      return true;
    }

    function permissionKey(characterId) {
      return `cp_permission_${characterId}`;
    }

    function getPermission(characterId) {
      const permission = readKey(permissionKey(characterId), null);
      const expiresAt = Number(permission?.expiresAt || 0);
      if (!expiresAt) return null;
      if (expiresAt <= Date.now()) {
        removeKey(permissionKey(characterId));
        return null;
      }
      return permission;
    }

    function grantPermission(characterId, minutes, source = "manual") {
      const now = Date.now();
      const permission = {
        grantedAt: now,
        expiresAt: now + Math.max(1, Number(minutes) || 15) * 60000,
        source,
      };
      writeKey(permissionKey(characterId), permission);
      // 同意之后，之前挂着的"下一轮发作"就不该再发作了
      const state = loadState(characterId);
      if (state.pendingNextReply) {
        const next = { ...state };
        delete next.pendingNextReply;
        saveState(characterId, next);
      }
      return permission;
    }

    function revokePermission(characterId) {
      removeKey(permissionKey(characterId));
    }

    function phoneRequestKey(characterId) {
      return `cp_phone_request_${characterId}`;
    }

    function loadPhoneRequest(characterId) {
      const request = readKey(phoneRequestKey(characterId), null);
      if (!request || !Number.isFinite(Number(request.at))) return null;
      if (Date.now() - Number(request.at) > PERMISSION_TTL_MS) {
        removeKey(phoneRequestKey(characterId));
        return null;
      }
      return request;
    }

    function savePhoneRequest(characterId, sessionId) {
      writeKey(phoneRequestKey(characterId), { at: Date.now(), sessionId });
    }

    function clearPhoneRequest(characterId) {
      removeKey(phoneRequestKey(characterId));
    }

    function asksToSeePhone(text) {
      const value = String(text || "");
      if (!value) return false;
      if (!/(手机|电话|相册|聊天记录|备忘录)/.test(value)) return false;
      if (/查(一下|查)?(你的|你)?手机/.test(value)) return true;
      const requester = /(我|让我|给我|借我|我要|我想|能不能|可不可以|能|可以|允许我|翻翻|看看|查查|拿来看看)/;
      const action = /(看|查|翻|瞄|瞅|借|拿|给)/;
      return requester.test(value) && action.test(value);
    }

    function classifyConsent(text) {
      const value = String(text || "").replace(/\s+/g, "");
      if (!value) return "unknown";
      if (/^(好|嗯|行|可以|给|拿去吧?|看吧)[。！!…]*$/.test(value)) return "yes";

      const negative = /(不行|不可以|不给|不让|别想|休想|没门|做梦|想得美|凭什么|拒绝|不准|不能看|不给看|免谈|滚|少来|不方便|隐私|下次|以后再说|不可能)/;
      const positive = /(可以|行啊|行吧|好啊|好呀|好吧|给你|拿去吧|拿去看|看吧|随便看|随你|当然|同意|允许|准了|仅此一次|下不为例|看完还我|只准|只能看|可以看|能看|就这一次)/;
      const negativeMatch = negative.exec(value);
      const positiveMatch = positive.exec(value);

      // 先拒绝、后面又松口（"不行……好吧"）算同意；先说可以、后面反悔算拒绝
      // 注意"不可以"里的"可以"、"不能看"里的"能看"是负词的一部分，不能当成同意
      if (negativeMatch) {
        const negativeEnd = negativeMatch.index + negativeMatch[0].length;
        const laterPositive = positive.exec(value.slice(negativeEnd));
        if (!laterPositive) return "no";
      }
      if (positiveMatch) return "yes";
      return "unknown";
    }

    function characterName(characterId) {
      return ctx.data.characters.get(characterId)?.name || "TA";
    }

    function permissionMinutesLeft(permission) {
      return Math.max(0, Math.ceil((Number(permission?.expiresAt || 0) - Date.now()) / 60000));
    }

    function findRosterCard(characterId) {
      const name = ctx.data.characters.get(characterId)?.name;
      if (!name) return null;
      return Array.from(document.querySelectorAll(".cp-roster-card")).find((card) =>
        (card.querySelector(".cp-name-badge")?.textContent || "").trim() === name) || null;
    }

    function sleep(ms) {
      return new Promise((resolve) => {
        window.setTimeout(resolve, ms);
      });
    }

    async function openCharacterPhone(characterId) {
      const character = ctx.data.characters.get(characterId);
      if (!character) {
        ctx.ui.toast("找不到这个角色");
        return;
      }

      // 如果当前已经在某个角色的手机里，先退回角色列表
      if (document.querySelector(".cp-fullscreen-simulator")) {
        const back = document.querySelector(".cp-float-back");
        if (back) back.click();
        await sleep(260);
      }

      let card = findRosterCard(characterId);
      if (!card) {
        window.dispatchEvent(new CustomEvent("mascot-navigate", { detail: { app: "checkphone" } }));
        const deadline = Date.now() + 3500;
        while (Date.now() < deadline && !card) {
          await sleep(120);
          card = findRosterCard(characterId);
        }
      }

      if (!card) {
        ctx.ui.toast(`没找到${character.name || "角色"}的手机入口`);
        return;
      }
      try {
        card.scrollIntoView({ block: "center" });
      } catch {
        // ignore
      }
      card.click();
    }

    function makeEl(tag, style, text) {
      const node = document.createElement(tag);
      if (style) node.style.cssText = style;
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    }

    function makeButton(label, onClick, variant = "secondary") {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      const kind = variant === true || variant === "primary"
        ? "primary"
        : variant === "ghost" || variant === "icon" || variant === "header"
          ? variant
          : "secondary";
      button.className = `cp-phone-btn cp-phone-btn--${kind}`;
      button.addEventListener("click", onClick);
      return button;
    }

    function openPhoneModal(characterId, options = {}) {
      if (activePhoneModal) {
        try { activePhoneModal.close(); } catch { /* ignore */ }
        activePhoneModal = null;
      }

      const character = ctx.data.characters.get(characterId);
      const name = character?.name || "TA";
      let modalHandle = null;

      modalHandle = ctx.ui.openModal((container, api) => {
        container.className = "cp-phone-card";
        container.style.cssText = [
          "position:relative",
          "box-sizing:border-box",
          "width:min(90vw,372px)",
          "max-width:372px",
          "max-height:88vh",
          "overflow:auto",
          "padding:0",
          "border-radius:28px",
          "color:#0d151c",
          "background:linear-gradient(158deg, rgba(255,255,255,.93) 0%, rgba(248,252,255,.84) 46%, rgba(236,246,253,.80) 100%)",
          "border:0.5px solid rgba(255,255,255,.82)",
          "box-shadow:inset 0 1px 0 rgba(255,255,255,.95), inset 0 0 0 1px rgba(255,255,255,.35), 0 24px 70px -24px rgba(4,12,22,.6), 0 4px 16px -6px rgba(4,12,22,.25)",
          "-webkit-backdrop-filter:blur(26px) saturate(165%)",
          "backdrop-filter:blur(26px) saturate(165%)",
        ].join(";");

        const root = makeEl("div", null, null);
        root.className = "cp-phone-inner";
        container.replaceChildren(root);

        const render = () => {
          root.replaceChildren();
          const cfg = readSettings(ctx);
          const permission = getPermission(characterId);
          const request = loadPhoneRequest(characterId);

          const head = makeEl("div", null, null);
          head.className = "cp-phone-head";
          const title = makeEl("div", null, `查手机 · ${name}`);
          title.className = "cp-phone-title";
          const closeX = makeButton("×", api.close, "icon");
          closeX.setAttribute("aria-label", "关闭");
          head.append(title, closeX);

          const dot = makeEl("span", null, null);
          dot.className = `cp-phone-dot ${permission ? "is-ok" : request ? "is-wait" : "is-off"}`;
          const statusText = makeEl(
            "span",
            null,
            permission
              ? `TA 已同意你看手机，还剩 ${permissionMinutesLeft(permission)} 分钟。`
              : request
                ? "已经问过 TA 了，等 TA 回应…"
                : "TA 还没同意。在聊天里问 TA「能看看你手机吗？」",
          );
          statusText.className = "cp-phone-status-text";
          const status = makeEl("div", null, null);
          status.className = "cp-phone-status";
          status.append(dot, statusText);
          root.append(head, status);

          const actions = makeEl("div", null, null);
          actions.className = "cp-phone-actions";
          const subactions = makeEl("div", null, null);
          subactions.className = "cp-phone-subactions";

          if (permission) {
            actions.append(
              makeButton(`打开 ${name} 的手机`, () => {
                api.close();
                void openCharacterPhone(characterId);
              }, true),
            );
            subactions.append(
              makeButton(`续期 ${cfg.permissionMinutes} 分钟`, () => {
                grantPermission(characterId, cfg.permissionMinutes, "extend");
                render();
              }),
              makeButton("撤销许可", () => {
                revokePermission(characterId);
                render();
              }),
            );
          } else {
            actions.append(
              makeButton("直接授权并打开", () => {
                grantPermission(characterId, cfg.permissionMinutes, "manual");
                api.close();
                void openCharacterPhone(characterId);
              }, true),
            );
            subactions.append(
              makeButton(`只授权 ${cfg.permissionMinutes} 分钟`, () => {
                grantPermission(characterId, cfg.permissionMinutes, "manual");
                render();
              }),
            );
            if (request) {
              subactions.append(makeButton("取消申请", () => {
                clearPhoneRequest(characterId);
                render();
              }));
            }
          }
          actions.append(subactions);
          root.append(actions);

          const targetRow = makeEl("label", null, null);
          targetRow.className = "cp-phone-toggle";
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.className = "cp-phone-checkbox";
          checkbox.checked = isSnoopTarget(characterId, cfg);
          checkbox.addEventListener("change", () => {
            setSnoopOverride(characterId, checkbox.checked);
            ctx.ui.toast(checkbox.checked ? `${name} 翻手机会被发现` : `${name} 翻手机不会被发现`);
            render();
          });
          const toggleText = makeEl("span", null, "这个角色偷看会被发现");
          toggleText.className = "cp-phone-toggle-text";
          targetRow.append(checkbox, toggleText);
          root.append(targetRow);

          if (getSnoopOverride(characterId) !== null) {
            root.append(makeButton("恢复跟随全局设置", () => {
              setSnoopOverride(characterId, null);
              render();
            }, "ghost"));
          }

          const note = makeEl(
            "div",
            null,
            permission
              ? "这次是 TA 同意后打开的，不算偷看；到期后恢复概率判定。"
              : "在聊天里直接问 TA「能看看你手机吗？」，TA 同意后这里会出现入口。也可以直接授权，跳过角色表态。",
          );
          note.className = "cp-phone-note";
          root.append(note);
        };

        render();
        return () => {
          if (activePhoneModal === modalHandle) activePhoneModal = null;
        };
      });

      activePhoneModal = modalHandle;
    }

    function scheduleConsentCheck(characterId, sessionId) {
      const previous = consentTimers.get(characterId);
      if (previous) {
        try { previous(); } catch { /* ignore */ }
      }
      const cancel = ctx.system.timers.setTimeout(() => {
        consentTimers.delete(characterId);
        evaluateConsent(characterId, sessionId);
      }, 700);
      consentTimers.set(characterId, cancel);
    }

    function evaluateConsent(characterId, sessionId) {
      const request = loadPhoneRequest(characterId);
      if (!request || request.sessionId !== sessionId) return;

      const messages = ctx.data.messages.list(sessionId) || [];
      const cutoff = Number(request.at) - 500;
      const replyText = messages
        .filter((message) => {
          if (message.role !== "assistant" || message.isRetracted || message.mediaType) return false;
          if (message.origin && message.origin !== "chat") return false;
          const createdAt = Date.parse(message.createdAt);
          return Number.isFinite(createdAt) ? createdAt >= cutoff : true;
        })
        .map((message) => message.content || "")
        .join("\n");

      const verdict = classifyConsent(replyText);
      if (verdict === "unknown") return;

      clearPhoneRequest(characterId);
      const cfg = readSettings(ctx);
      if (verdict === "no") {
        ctx.ui.toast(`${characterName(characterId)} 没同意你看手机`);
        return;
      }

      grantPermission(characterId, cfg.permissionMinutes, "consent");
      ctx.ui.toast(`${characterName(characterId)} 同意你看手机了`);
      if (cfg.consentWindow) {
        ctx.system.timers.setTimeout(() => {
          openPhoneModal(characterId, { fromConsent: true });
        }, 700);
      }
    }

    function loadState(characterId) {
      try {
        return ctx.system.storage.get(stateKey(characterId)) || {};
      } catch {
        return {};
      }
    }

    function saveState(characterId, state) {
      try {
        ctx.system.storage.set(stateKey(characterId), state);
      } catch (error) {
        ctx.system.log("保存查手机状态失败", error);
      }
    }

    function invalidate(characterId) {
      if (!characterId) return;
      dataCache.delete(characterId);
      digestCache.delete(characterId);
    }

    async function readPhoneData(characterId) {
      const cached = dataCache.get(characterId);
      if (cached && Date.now() - cached.at < 8000) return cached;
      const fresh = await readPhoneDataFromDb(characterId);
      const entry = { at: Date.now(), ...fresh };
      dataCache.set(characterId, entry);
      return entry;
    }

    async function buildKnowledge(characterId, cfg) {
      const cached = digestCache.get(characterId);
      if (cached && Date.now() - cached.at < 8000 && cached.maxChars === cfg.maxChars) {
        return cached.text;
      }
      const { snapshots, manifest } = await readPhoneData(characterId);
      const digest = buildDigest(snapshots || [], cfg.maxChars);
      const apps = Array.isArray(manifest?.allAppIds)
        ? manifest.allAppIds.map((id) => APP_LABELS[id] || id).filter(Boolean)
        : [];
      const appLine = apps.length ? `你手机上装着这些 APP：${apps.join("、")}。` : "";
      const text = (digest || appLine)
        ? [
          "<my_phone_content>",
          "以下内容真实存在于你自己的手机里，是你自己的经历和记忆（不是别人告诉你的）。",
          "当对方问到或提起这些内容时，你要像手机主人一样自然、准确地接话；可以带自己的态度和情绪。",
          "你也可以在合适的时候主动提起手机里的事（刚点的外卖、在听的歌、相册里的照片），让对话更生活化，但不要每轮都报备。",
          "不要把这份清单一次性念出来，也不要提「设定」「生成」「数据」之类的字眼；清单之外没提到的细节不要硬编，含糊带过即可。",
          appLine,
          digest,
          "</my_phone_content>",
        ].filter(Boolean).join("\n")
        : "";
      digestCache.set(characterId, { at: Date.now(), text, maxChars: cfg.maxChars });
      return text;
    }

    function buildAwareness(characterId, cfg, consumePending) {
      if (!cfg.snoopEnabled) return "";
      const state = loadState(characterId);
      const now = Date.now();
      const catches = Array.isArray(state.catches) ? state.catches : [];
      const fresh = catches.filter((item) => now - Number(item?.at || 0) <= cfg.awarenessHours * 3600000);

      const pending = state.pendingNextReply;
      const pendingFresh = pending && now - Number(pending.at || 0) <= 30 * 60000;

      const parts = [];
      if (pendingFresh) {
        const appLabel = APP_LABELS[pending.appId] || "手机";
        parts.push([
          "<snoop_reaction>",
          `你刚刚发现 TA 偷看了你的手机（${appLabel}），这件事你已经知道了。`,
          "这一轮你必须先就这件事作出反应：质问、冷笑、试探、阴阳、装作不在意地敲打，都行，但绝不能当作没发生。",
          "不要解释你是怎么知道的，直接用角色平时的聊天口吻发难。",
          cfg.reactionHint ? `额外要求：${cfg.reactionHint}` : "",
          "</snoop_reaction>",
        ].filter(Boolean).join("\n"));
        if (consumePending) {
          const next = { ...state };
          delete next.pendingNextReply;
          saveState(characterId, next);
        }
      } else if (fresh.length) {
        const summary = fresh
          .slice(-3)
          .map((item) => `${humanAgo(item.at)}看了${APP_LABELS[item.appId] || "手机"}`)
          .join("、");
        parts.push([
          "<snoop_awareness>",
          `你记得 TA 翻过你的手机：${summary}。这件事你心里有数，可以偶尔在语气里带出来，但不要每轮都提。`,
          "</snoop_awareness>",
        ].join("\n"));
      }
      return parts.join("\n");
    }

    function buildPermissionRequest(characterId) {
      if (getPermission(characterId)) return "";
      const request = loadPhoneRequest(characterId);
      if (!request) return "";
      return [
        "<phone_permission_request>",
        "TA 正在向你借手机看。请按你的性格明确表态：同意就明确说「可以 / 拿去吧」，不同意就明确拒绝，不要含糊其辞。",
        "</phone_permission_request>",
      ].join("\n");
    }

    function requestReply(characterId) {
      const sessions = ctx.data.sessions.list() || [];
      const session = sessions.find((s) => !s.isGroup && s.contactId === characterId);
      if (!session) return false;
      try {
        // 应用里已有的「请求角色回复」事件：custom app / 现实桥都在用。
        // 由它走完整聊天管线（预设、世界书、正则、插件提示词）。
        window.dispatchEvent(new CustomEvent(REPLY_EVENT, {
          detail: { sessionId: session.id, characterId },
        }));
        return true;
      } catch (error) {
        ctx.system.log("请求角色主动回复失败", error);
        return false;
      }
    }

    function onCatch(characterId, appId, cfg) {
      const state = loadState(characterId);
      const now = Date.now();
      const catches = Array.isArray(state.catches) ? state.catches : [];
      const nextState = {
        ...state,
        lastCatchAt: now,
        catches: [...catches, { at: now, appId }]
          .filter((item) => now - Number(item?.at || 0) <= cfg.awarenessHours * 3600000)
          .slice(-8),
      };

      if (cfg.debugToast) {
        ctx.ui.toast(`抓包触发：TA 发现你翻了${APP_LABELS[appId] || "手机"}`);
      }

      // proactive / nextReply 都先挂一个"待发作"标记：
      // 主动模式会请求角色在后台生成一条完整回复；如果请求没有生效，标记会留给下一轮用户消息兜底。
      if (cfg.reactionMode !== "silent") {
        nextState.pendingNextReply = { at: now, appId };
      }
      saveState(characterId, nextState);

      if (cfg.reactionMode === "proactive") {
        const pendingAt = nextState.pendingNextReply?.at;
        const delay = 2000 + Math.round(Math.random() * 4000);
        ctx.system.timers.setTimeout(() => {
          // 如果这段时间里用户先发了消息，pending 已经被下一轮回复消费掉，就不要再补一条
          const latest = loadState(characterId);
          if (!latest.pendingNextReply || latest.pendingNextReply.at !== pendingAt) return;
          const ok = requestReply(characterId);
          if (!ok) ctx.system.log("角色还没有单聊会话，改为下一轮回复时发作");
        }, delay);
      }
    }

    async function handleSnoop(characterId, appId) {
      const cfg = readSettings(ctx);
      if (!cfg.snoopEnabled) return;
      // 已经获得本人同意：这段时间内不算偷看
      if (getPermission(characterId)) return;
      // 只对指定角色生效 / 指定角色除外
      if (!isSnoopTarget(characterId, cfg)) return;

      const state = loadState(characterId);
      const now = Date.now();

      // 同一次"查手机"窗口内只掷一次骰子，避免连点 APP 把概率叠满
      if (state.lastRollAt && now - Number(state.lastRollAt) < cfg.rollWindowMinutes * 60000) {
        return;
      }
      state.lastRollAt = now;
      saveState(characterId, state);

      // 冷却期内不抓
      if (state.lastCatchAt && now - Number(state.lastCatchAt) < cfg.cooldownMinutes * 60000) {
        return;
      }

      if (Math.random() * 100 >= cfg.snoopChance) return;
      onCatch(characterId, appId, cfg);
    }

    function findCharacterIdFromCard(card) {
      const name = card.querySelector(".cp-name-badge")?.textContent?.trim() || "";
      const avatar = card.querySelector(".cp-roster-avatar img")?.getAttribute("src") || "";
      const characters = ctx.data.characters.list() || [];
      let hit = characters.find((item) => item?.name === name && (!avatar || !item.avatar || item.avatar === avatar));
      if (!hit) hit = characters.find((item) => item?.name === name);
      if (!hit && avatar) hit = characters.find((item) => item?.avatar === avatar);
      return hit?.id || null;
    }

    function rememberRosterCard(card) {
      const characterId = findCharacterIdFromCard(card);
      if (!characterId) return;
      lastVisitedCharacterId = characterId;
      lastVisitAt = Date.now();
      invalidate(characterId);
      clearVisitTimer();

      // 进入手机后一直停在主屏、不点 APP，也算在翻手机；
      // 点开 APP 会取消这个计时，改用更精确的 APP 判定。
      const cfg = readSettings(ctx);
      if (cfg.snoopEnabled && cfg.entryDetectSeconds > 0) {
        cancelVisitTimer = ctx.system.timers.setTimeout(() => {
          cancelVisitTimer = null;
          if (lastVisitedCharacterId !== characterId) return;
          if (!document.querySelector(".cp-fullscreen-simulator")) return;
          void handleSnoop(characterId, "phone");
        }, cfg.entryDetectSeconds * 1000);
      }
    }

    function appIdFromButton(button) {
      const label = (button.textContent || "").replace(/\s+/g, "").trim();
      if (!label) return "";
      const direct = LABEL_TO_APP[label];
      if (direct) return direct;
      const matched = Object.keys(LABEL_TO_APP).find((key) => label.includes(key));
      return matched ? LABEL_TO_APP[matched] : "";
    }

    async function resolveAppId(button, characterId) {
      const byLabel = appIdFromButton(button);
      if (byLabel) return byLabel;

      // Dock 图标没有文字，用 dockAppIds 的顺序反推是哪个 APP
      const dock = button.closest(".cp-dock-area");
      if (dock) {
        const buttons = Array.from(dock.querySelectorAll(".cp-app-btn"));
        const index = buttons.indexOf(button);
        if (index >= 0) {
          const { manifest } = await readPhoneData(characterId);
          const dockApps = Array.isArray(manifest?.dockAppIds) ? manifest.dockAppIds : [];
          if (dockApps[index]) return dockApps[index];
        }
      }
      return "phone";
    }

    async function onClick(event) {
      try {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        const card = target.closest(".cp-roster-card");
        if (card) {
          rememberRosterCard(card);
          return;
        }

        const appButton = target.closest(".cp-app-btn");
        if (appButton) {
          if (!document.querySelector(".cp-fullscreen-simulator")) return;
          if (!lastVisitedCharacterId) return;
          // 超过 2 小时没重新选角色，视为失效，避免误伤
          if (Date.now() - lastVisitAt > 2 * 3600000) return;
          const characterId = lastVisitedCharacterId;
          clearVisitTimer();
          invalidate(characterId);
          const appId = await resolveAppId(appButton, characterId);
          void handleSnoop(characterId, appId);
          return;
        }

        // 刷新桌面 / 清空桌面后，内容缓存要失效
        if (target.closest(".cp-float-refresh") || target.closest(".cp-float-clear")) {
          if (lastVisitedCharacterId) invalidate(lastVisitedCharacterId);
        }
      } catch (error) {
        ctx.system.log("查手机点击检测失败", error);
      }
    }

    function onKeyDown(event) {
      if (event.key !== "Enter" && event.key !== " ") return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const card = target.closest(".cp-roster-card");
      if (card) {
        event.preventDefault();
        rememberRosterCard(card);
      }
    }

    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);

    const offPrompt = ctx.hooks.transform("prompt.system", async (payload) => {
      if (payload.isGroup || !payload.characterId) return payload;
      const cfg = readSettings(ctx);
      const blocks = [];
      try {
        if (cfg.knowledgeEnabled) {
          const knowledge = await buildKnowledge(payload.characterId, cfg);
          if (knowledge) blocks.push(knowledge);
        }
        const awareness = buildAwareness(payload.characterId, cfg, true);
        if (awareness) blocks.push(awareness);
        const permissionRequest = buildPermissionRequest(payload.characterId);
        if (permissionRequest) blocks.push(permissionRequest);
      } catch (error) {
        ctx.system.log("查手机提示词注入失败", error);
      }
      if (blocks.length) {
        payload.hint = [payload.hint || "", ...blocks].filter(Boolean).join("\n\n");
      }
      return payload;
    }, { timeoutMs: 6000 });

    const offSettings = ctx.system.settings.onChange(() => {
      dataCache.clear();
      digestCache.clear();
    });

    // 用户在聊天里向角色借手机 → 记一笔"申请"，下一轮提示词会要求角色明确表态
    const offUserSend = ctx.hooks.transform("user.beforeSend", (payload) => {
      if (payload.isGroup || !payload.text) return payload;
      const session = ctx.data.sessions.get(payload.sessionId);
      if (!session || session.isGroup) return payload;
      if (getPermission(session.contactId)) return payload;
      if (asksToSeePhone(payload.text)) {
        savePhoneRequest(session.contactId, payload.sessionId);
      }
      return payload;
    });

    // 角色回复落库后，判断 TA 是同意还是拒绝
    const offPersisted = ctx.hooks.on("message.persisted", ({ message }) => {
      if (!message || message.role !== "assistant" || message.isRetracted || message.mediaType) return;
      if (message.origin && message.origin !== "chat") return;
      const session = ctx.data.sessions.get(message.sessionId);
      if (!session || session.isGroup) return;
      if (!loadPhoneRequest(session.contactId)) return;
      scheduleConsentCheck(session.contactId, session.id);
    });

    // 聊天标题栏下方的入口条：只有"已申请"或"已同意"时才出现
    const offHeaderSlot = ctx.ui.slot("chat.header", (el, props) => {
      // 有些主题会给插件坑位本身加一层灰底/模糊，这里只保留我们自己画的胶囊
      el.className = `${el.className || ""} cp-phone-header-slot`.trim();
      el.style.background = "transparent";
      el.style.backgroundImage = "none";
      el.style.boxShadow = "none";
      el.style.border = "0";
      el.style.backdropFilter = "none";
      el.style.webkitBackdropFilter = "none";
      const session = props.sessionId ? ctx.data.sessions.get(props.sessionId) : null;
      const characterId = session && !session.isGroup ? session.contactId : null;
      if (!characterId) {
        el.replaceChildren();
        return;
      }

      let interval = null;
      const render = () => {
        const permission = getPermission(characterId);
        const request = loadPhoneRequest(characterId);
        if (!permission && !request) {
          el.replaceChildren();
          return;
        }

        el.replaceChildren();
        const bar = makeEl(
          "div",
          "display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;font-size:12px;line-height:1.5;color:#0d151c;background:linear-gradient(180deg,rgba(255,255,255,.82),rgba(255,255,255,.56));border:.5px solid rgba(255,255,255,.86);border-radius:999px;box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 6px 18px -12px rgba(4,12,22,.38);overflow:hidden;isolation:isolate;",
        );
        const dot = makeEl(
          "span",
          `flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:${permission ? "#2fbf71" : "#e0a63a"};box-shadow:0 0 0 3px ${permission ? "rgba(47,191,113,.12)" : "rgba(224,166,58,.12)"};`,
        );
        const text = makeEl(
          "span",
          "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
          permission
            ? `TA 已同意你看手机 · 还剩 ${permissionMinutesLeft(permission)} 分钟`
            : `已向 ${characterName(characterId)} 申请查看手机，等回应…`,
        );
        const button = makeButton(permission ? "打开" : "查看", () => openPhoneModal(characterId), "header");
        bar.append(dot, text, button);
        const wrap = makeEl("div", "padding:8px 12px 0;box-sizing:border-box;");
        wrap.append(bar);
        el.append(wrap);
      };

      render();
      interval = ctx.system.timers.setInterval(render, 1000);
      return () => {
        if (interval) interval();
        el.replaceChildren();
      };
    });

    // 长按角色消息 →「查手机」，手动打开查看窗口
    const offMessageAction = ctx.ui.messageAction({
      id: "checkphone-open",
      label: "查手机",
      filter: (msg) => {
        if (msg.role !== "assistant" || msg.isRetracted || msg.mediaType) return false;
        const session = ctx.data.sessions.get(msg.sessionId);
        return !!session && !session.isGroup;
      },
      onSelect: async (msg) => {
        const session = ctx.data.sessions.get(msg.sessionId);
        if (session && !session.isGroup) openPhoneModal(session.contactId);
      },
    });

    return () => {
      clearVisitTimer();
      for (const cancel of consentTimers.values()) {
        try { cancel(); } catch { /* ignore */ }
      }
      consentTimers.clear();
      if (activePhoneModal) {
        try { activePhoneModal.close(); } catch { /* ignore */ }
        activePhoneModal = null;
      }
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      offPrompt();
      offSettings();
      offUserSend();
      offPersisted();
      offHeaderSlot();
      offMessageAction();
      offPhoneModalCss();
    };
  },
};
