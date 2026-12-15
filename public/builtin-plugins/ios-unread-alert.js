export default {
  manifest: {
    id: "ios-unread-alert",
    name: "iOS 未读提醒",
    apiVersion: 1,
    version: "1.2.0",
    author: "小手机插件",
    description: "仿 iOS 的未读提醒：会话行红色数字角标、底部「消息」标签总角标、桌面聊天图标角标，新消息从顶部滑入横幅；进入会话即已读（打开看到就算，不用回复）。",
    permissions: ["chat.read", "ui"],
    settings: [
      { key: "enabled", label: "启用未读提醒（主开关）", type: "boolean", default: true },
      {
        key: "badgeStyle", label: "会话角标样式", type: "select", default: "count",
        options: [
          { value: "count", label: "红色数字（行右侧）" },
          { value: "dot", label: "蓝点（名字前，iOS 原生）" },
          { value: "none", label: "不显示" },
        ],
      },
      { key: "showTabBadge", label: "底部「消息」标签显示总数", type: "boolean", default: true },
      { key: "showDesktopBadge", label: "桌面「聊天」图标显示总数", type: "boolean", default: true },
      { key: "bannerEnabled", label: "新消息弹出顶部横幅", type: "boolean", default: true },
      { key: "bannerSeconds", label: "横幅停留秒数", type: "number", default: 4 },
      { key: "countGroup", label: "群聊也计入未读", type: "boolean", default: true },
      { key: "excludeActiveChat", label: "正在看的会话不计未读", type: "boolean", default: true },
    ],
  },

  setup(ctx) {
    // ────────────────────────── 基础工具 ──────────────────────────
    const cfg = (key, fallback) => {
      let v;
      try { v = ctx.system.settings.get(key); } catch (e) { v = undefined; }
      if (v === undefined || v === null || v === "") return fallback;
      return v;
    };
    const flag = (key, fallback) => cfg(key, fallback) !== false;
    const toMs = (value) => {
      const t = new Date(value || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    const safeList = (fn) => {
      try {
        const v = fn();
        return Array.isArray(v) ? v : [];
      } catch (e) {
        return [];
      }
    };

    // ────────────────────────── 已读时间表 ──────────────────────────
    const READ_KEY = "read_at_v1";
    const BASE_KEY = "baselined_v1";
    let readAt = {};
    try { readAt = ctx.system.storage.get(READ_KEY) || {}; } catch (e) { readAt = {}; }
    if (!readAt || typeof readAt !== "object") readAt = {};
    let baselined = false;
    try { baselined = ctx.system.storage.get(BASE_KEY) === true; } catch (e) { baselined = false; }

    let saveTimer = null;
    function persistReadAt() {
      if (saveTimer) return;
      saveTimer = ctx.system.timers.setTimeout(() => {
        saveTimer = null;
        try { ctx.system.storage.set(READ_KEY, readAt); } catch (e) { /* ignore */ }
      }, 700);
    }

    /** 首次运行时把现有会话全部标记为已读，避免历史消息一次性刷屏 */
    function ensureBaseline() {
      if (baselined) return;
      const sessions = safeList(() => ctx.data.sessions.list());
      if (!sessions.length) return;
      const t = Date.now();
      for (const s of sessions) if (s && s.id && !readAt[s.id]) readAt[s.id] = t;
      baselined = true;
      try { ctx.system.storage.set(BASE_KEY, true); } catch (e) { /* ignore */ }
      persistReadAt();
    }

    function markRead(sessionId) {
      if (!sessionId) return;
      readAt[sessionId] = Date.now();
      persistReadAt();
      countCache.delete(sessionId);
    }

    // ────────────────────────── 会话/角色信息 ──────────────────────────
    function characterOf(session) {
      if (!session || session.isGroup) return null;
      try { return ctx.data.characters.get(session.contactId) || null; } catch (e) { return null; }
    }

    function sessionTitle(session) {
      if (!session) return "聊天";
      if (session.isGroup) return session.groupName || "群聊";
      const ch = characterOf(session);
      return session.alias || (ch && ch.name) || "聊天";
    }

    function sessionAvatar(session) {
      if (!session) return "";
      if (session.isGroup) {
        const ids = Array.isArray(session.participantIds) ? session.participantIds : [];
        for (const id of ids) {
          try {
            const ch = ctx.data.characters.get(id);
            if (ch && ch.avatar) return ch.avatar;
          } catch (e) { /* ignore */ }
        }
        return "";
      }
      const ch = characterOf(session);
      return (ch && ch.avatar) || "";
    }

    const MEDIA_LABEL = {
      image: "[图片]", audio: "[语音]", video: "[视频]", sticker: "[表情]",
      red_packet: "[红包]", transfer: "[转账]", location: "[位置]", poke: "[戳一戳]",
      voice_call: "[语音通话]", video_call: "[视频通话]", music_share: "[音乐分享]",
      xiaohongshu_note_share: "[小红书笔记]", gift: "[礼物]", contact_card: "[名片]",
      app_card: "[卡片]", media_file: "[文件]",
    };

    function previewOf(message) {
      if (!message) return "";
      const mt = message.mediaType;
      if (mt && MEDIA_LABEL[mt]) return MEDIA_LABEL[mt];
      if (mt === "quote") return "[引用]";
      const text = String(message.content || "").replace(/\s+/g, " ").trim();
      return text || "[新消息]";
    }

    /** 只统计角色发来的、会显示在列表里的消息 */
    function isCountable(message) {
      if (!message || message.role !== "assistant") return false;
      if (message.origin === "reading_discuss") return false;
      const mt = message.mediaType;
      if (mt === "tool_call" || mt === "tool_result" || mt === "tool_notice") return false;
      if (mt === "memory_write_request" || mt === "system_instruction") return false;
      if (message.isRetracted) return false;
      return true;
    }

    // ────────────────────────── 当前打开的是哪个会话 ──────────────────────────
    /** 从 React fiber 上取组件 props（本项目 React 会把 session 挂在行的 props 上） */
    function propsSessionOf(node) {
      try {
        const key = Object.keys(node).find(
          (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
        );
        if (!key) return null;
        let fiber = node[key];
        let guard = 0;
        while (fiber && guard < 24) {
          const props = fiber.memoizedProps;
          if (props && props.session && props.session.id) return props.session;
          fiber = fiber.return;
          guard += 1;
        }
      } catch (e) { /* ignore */ }
      return null;
    }

    /** 聊天室根节点类名是 `session-<会话id> chat-room-wrapper ...`，直接解析最稳 */
    function sessionIdFromClass(node) {
      if (!node) return null;
      const raw = typeof node.className === "string" ? node.className : "";
      const tokens = raw.split(/\s+/);
      for (let i = 0; i < tokens.length; i += 1) {
        if (tokens[i].indexOf("session-") === 0 && tokens[i].length > 8) {
          return tokens[i].slice(8);
        }
      }
      return null;
    }

    /** 在被隐藏/显示的浮层内部找 session（聊天室的 Fiber 上挂着 session props） */
    function findSessionInside(root, budget) {
      const queue = [root];
      let visited = 0;
      let index = 0;
      while (index < queue.length && visited < budget) {
        const node = queue[index];
        index += 1;
        if (!node) continue;
        visited += 1;
        const session = propsSessionOf(node);
        if (session && session.id) return session.id;
        const kids = node.children;
        for (let i = 0; i < kids.length; i += 1) queue.push(kids[i]);
      }
      return null;
    }

    function isLayerVisible(layer) {
      if (!layer) return false;
      if (layer.style && layer.style.display === "none") return false;
      // 兼容用 class 控制隐藏的情况
      if (layer.hidden) return false;
      return true;
    }

    function activeRoomSessionId() {
      // ① 优先：可见浮层里的聊天室根节点类名
      const layers = document.querySelectorAll(".chat-room-layer");
      for (let i = 0; i < layers.length; i += 1) {
        const layer = layers[i];
        if (!isLayerVisible(layer)) continue;
        const wrapper = layer.querySelector(".chat-room-wrapper");
        const byClass = sessionIdFromClass(wrapper);
        if (byClass) return byClass;
        const direct = propsSessionOf(wrapper || layer);
        if (direct && direct.id) return direct.id;
        const inside = findSessionInside(wrapper || layer, 40);
        if (inside) return inside;
      }

      // ② 兜底：没有浮层包裹时，直接找可见的聊天室根节点
      const wrappers = document.querySelectorAll(".chat-room-wrapper");
      for (let i = 0; i < wrappers.length; i += 1) {
        const item = wrappers[i];
        const parentLayer = item.closest ? item.closest(".chat-room-layer") : null;
        if (parentLayer && !isLayerVisible(parentLayer)) continue;
        const byClass = sessionIdFromClass(item);
        if (byClass) return byClass;
      }
      return null;
    }

    // ────────────────────────── 未读计算（带缓存） ──────────────────────────
    const countCache = new Map();

    function computeCounts() {
      const out = {};
      const sessions = safeList(() => ctx.data.sessions.list());
      const activeId = flag("excludeActiveChat", true) ? activeRoomSessionId() : null;
      const withGroup = flag("countGroup", true);

      for (const session of sessions) {
        if (!session || !session.id) continue;
        if (session.id === activeId) continue;
        if (session.isGroup && !withGroup) continue;

        const since = readAt[session.id] || 0;
        // 会话最后更新时间比已读时间还早 → 不可能有未读，跳过昂贵的消息读取
        if (toMs(session.updatedAt) <= since) {
          countCache.set(session.id, { len: -1, since, count: 0, last: null });
          continue;
        }
        const messages = safeList(() => ctx.data.messages.list(session.id));
        const cache = countCache.get(session.id);
        if (cache && cache.len === messages.length && cache.since === since) {
          if (cache.count > 0) out[session.id] = { count: cache.count, last: cache.last };
          continue;
        }

        let count = 0;
        let last = null;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          if (!msg) continue;
          if (msg.role === "user") break;                 // 用户已回过话，之前的都算已读
          if (!isCountable(msg)) continue;
          if (toMs(msg.createdAt) <= since) break;         // 比已读时间更早
          count += 1;
          if (!last) last = msg;
        }
        countCache.set(session.id, { len: messages.length, since, count, last });
        if (count > 0) out[session.id] = { count, last };
      }
      return out;
    }

    // ────────────────────────── 角标渲染 ──────────────────────────
    function collectSessionRows() {
      const rows = [];
      const nodes = document.querySelectorAll(".minimal-list-item");
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const session = propsSessionOf(node);
        if (session && session.id) rows.push({ node, session });
      }
      return rows;
    }

    /** 行内部结构：头像 wrapper + 文案容器（第一行＝名字/时间，第二行＝预览） */
    function rowParts(node) {
      const content = node.children && node.children.length > 1 ? node.children[1] : null;
      return {
        content,
        firstLine: content && content.children ? content.children[0] : null,
        secondLine: content && content.children ? content.children[1] : null,
      };
    }

    function applyRowBadge(node, info) {
      const style = String(cfg("badgeStyle", "count"));
      const count = info ? info.count : 0;
      let badge = node.querySelector(".iuq-row-badge");
      let dot = node.querySelector(".iuq-name-dot");
      const parts = rowParts(node);
      const preview = parts.secondLine ? parts.secondLine.querySelector(".ts-13") : null;

      const resetPreview = () => {
        if (preview && preview.style) {
          preview.style.minWidth = "";
          preview.style.paddingRight = "";
        }
      };

      if (!count || style === "none") {
        if (badge) badge.remove();
        if (dot) dot.remove();
        resetPreview();
        return;
      }

      // iOS 消息列表原生样式：名字前一个蓝点
      if (style === "dot") {
        if (badge) badge.remove();
        if (!dot && parts.firstLine) {
          dot = document.createElement("span");
          dot.className = "iuq-name-dot";
          parts.firstLine.insertBefore(dot, parts.firstLine.firstChild);
        }
        return;
      }

      if (dot) dot.remove();

      // 数字角标：放在第二行（预览行）最右侧，与时间列右对齐
      if (!badge) {
        let host = parts.secondLine;
        if (host) {
          badge = document.createElement("span");
          badge.className = "iuq-row-badge";
          host.appendChild(badge);
        } else {
          // 兜底：行结构变了就贴在行右侧
          if (getComputedStyle(node).position === "static") node.style.position = "relative";
          badge = document.createElement("span");
          badge.className = "iuq-row-badge iuq-row-badge-fallback";
          node.appendChild(badge);
        }
      }
      if (preview && preview.style) preview.style.minWidth = "0";

      const text = count > 99 ? "99+" : String(count);
      if (badge.textContent !== text) badge.textContent = text;
    }

    function clearRowBadges() {
      const badges = document.querySelectorAll(".iuq-row-badge");
      for (let i = 0; i < badges.length; i += 1) badges[i].remove();
      const dots = document.querySelectorAll(".iuq-name-dot");
      for (let i = 0; i < dots.length; i += 1) dots[i].remove();
      const previews = document.querySelectorAll(".minimal-list-item .ts-13");
      for (let i = 0; i < previews.length; i += 1) {
        if (previews[i].style) previews[i].style.minWidth = "";
      }
    }

    function updateTabBadge(total) {
      let tab = null;
      const tabs = document.querySelectorAll(".chat-tab");
      for (let i = 0; i < tabs.length; i += 1) {
        const text = (tabs[i].textContent || "").trim();
        if (text.indexOf("消息") !== -1 || text.indexOf("Messages") !== -1) { tab = tabs[i]; break; }
      }
      if (!tab) return;
      let badge = tab.querySelector(".iuq-tab-badge");
      if (!total) {
        if (badge) badge.remove();
        return;
      }
      if (!badge) {
        if (getComputedStyle(tab).position === "static") tab.style.position = "relative";
        badge = document.createElement("span");
        badge.className = "iuq-tab-badge";
        tab.appendChild(badge);
      }
      const text = total > 99 ? "99+" : String(total);
      if (badge.textContent !== text) badge.textContent = text;
    }

    function updateDesktopBadge(total) {
      const icon = document.querySelector('button[data-flip-id="icon:chat"]');
      if (!icon) return;
      const host = icon.querySelector(".icon-glyph-box") || icon;
      let badge = host.querySelector(".iuq-desk-badge");
      if (!total) {
        if (badge) badge.remove();
        return;
      }
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "iuq-desk-badge";
        host.appendChild(badge);
      }
      const text = total > 99 ? "99+" : String(total);
      if (badge.textContent !== text) badge.textContent = text;
    }

    function refreshBadges() {
      if (disposed) return;
      if (!flag("enabled", true)) {
        clearRowBadges();
        updateTabBadge(0);
        updateDesktopBadge(0);
        return;
      }
      ensureBaseline();
      const activeId = activeRoomSessionId();
      // 人就在这个聊天室里 = 已经看到了，直接算已读
      if (activeId && flag("excludeActiveChat", true)) markRead(activeId);
      const counts = computeCounts();
      const rows = collectSessionRows();
      for (const row of rows) applyRowBadge(row.node, counts[row.session.id]);
      let total = 0;
      for (const id in counts) total += counts[id].count;
      updateTabBadge(flag("showTabBadge", true) ? total : 0);
      updateDesktopBadge(flag("showDesktopBadge", true) ? total : 0);
      return counts;
    }

    let disposed = false;
    let refreshPending = false;
    function scheduleRefresh() {
      if (refreshPending) return;
      refreshPending = true;
      ctx.system.timers.setTimeout(() => {
        refreshPending = false;
        try { refreshBadges(); } catch (e) { ctx.system.log("[未读提醒] 刷新角标失败", e); }
      }, 160);
    }

    // ────────────────────────── iOS 横幅通知 ──────────────────────────
    let bannerEl = null;
    let bannerTimer = null;

    function dismissBanner() {
      if (bannerTimer) { try { bannerTimer(); } catch (e) {} bannerTimer = null; }
      const el = bannerEl;
      bannerEl = null;
      if (!el) return;
      el.classList.remove("iuq-show");
      ctx.system.timers.setTimeout(() => {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 420);
    }

    function showBanner(message) {
      if (!message || !message.sessionId) return;
      if (!document.querySelector(".chat-app")) return;              // 只在聊天应用里弹
      const session = (() => {
        try { return ctx.data.sessions.get(message.sessionId); } catch (e) { return null; }
      })();
      if (!session) return;

      const room = document.querySelector(".chat-app") || document.body;
      let wrap = document.querySelector(".iuq-banner-wrap");
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.className = "iuq-banner-wrap";
        room.appendChild(wrap);
      }

      dismissBanner();

      const card = document.createElement("div");
      card.className = "iuq-banner";

      const avatarBox = document.createElement("div");
      avatarBox.className = "iuq-banner-avatar";
      const avatar = sessionAvatar(session);
      if (avatar) {
        const img = document.createElement("img");
        img.src = avatar;
        img.alt = "";
        avatarBox.appendChild(img);
      } else {
        avatarBox.textContent = (sessionTitle(session) || "?").slice(0, 1);
      }

      const main = document.createElement("div");
      main.className = "iuq-banner-main";

      const head = document.createElement("div");
      head.className = "iuq-banner-head";
      const appName = document.createElement("span");
      appName.className = "iuq-banner-app";
      appName.textContent = "聊天";
      const time = document.createElement("span");
      time.className = "iuq-banner-time";
      time.textContent = "现在";
      head.appendChild(appName);
      head.appendChild(time);

      const title = document.createElement("div");
      title.className = "iuq-banner-title";
      const senderName = (() => {
        if (!session.isGroup) return sessionTitle(session);
        const sender = message.characterId ? (() => {
          try { return ctx.data.characters.get(message.characterId); } catch (e) { return null; }
        })() : null;
        return sender && sender.name ? `${sessionTitle(session)} · ${sender.name}` : sessionTitle(session);
      })();
      title.textContent = senderName;

      const body = document.createElement("div");
      body.className = "iuq-banner-body";
      body.textContent = previewOf(message);

      main.appendChild(head);
      main.appendChild(title);
      main.appendChild(body);
      card.appendChild(avatarBox);
      card.appendChild(main);
      wrap.appendChild(card);
      bannerEl = card;

      // 点击进入该会话
      card.addEventListener("click", () => {
        const id = message.sessionId;
        markRead(id);
        refreshBadges();
        dismissBanner();
        try {
          window.dispatchEvent(new CustomEvent("ai-chat-open-session", { detail: { sessionId: id } }));
        } catch (e) { /* ignore */ }
      });

      // 上滑关闭
      let startY = null;
      card.addEventListener("pointerdown", (e) => { startY = e.clientY; });
      card.addEventListener("pointerup", (e) => {
        if (startY !== null && startY - e.clientY > 24) dismissBanner();
        startY = null;
      });

      ctx.system.timers.setTimeout(() => {
        if (card.parentNode) card.classList.add("iuq-show");
      }, 16);

      const seconds = Math.max(2, Number(cfg("bannerSeconds", 4)) || 4);
      bannerTimer = ctx.system.timers.setTimeout(() => {
        bannerTimer = null;
        dismissBanner();
      }, seconds * 1000);
    }

    // ────────────────────────── 全局样式 ──────────────────────────
    ctx.ui.injectCSS(`
      .iuq-row-badge {
        flex: 0 0 auto;
        box-sizing: border-box;
        min-width: 20px;
        height: 18px;
        padding: 0 6px;
        margin-left: 6px;
        border-radius: 9px;
        background: #ff3b30;
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        font-size: 11px;
        font-weight: 650;
        line-height: 18px;
        text-align: center;
        letter-spacing: -0.01em;
        white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
        pointer-events: none;
        animation: iuq-pop 0.34s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .iuq-row-badge-fallback {
        position: absolute;
        right: 22px;
        bottom: 12px;
        margin-left: 0;
        z-index: 4;
      }
      .iuq-name-dot {
        flex: 0 0 auto;
        width: 9px;
        height: 9px;
        margin-right: 5px;
        border-radius: 50%;
        background: #0a84ff;
        animation: iuq-pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes iuq-pop {
        0% { transform: scale(0.2); opacity: 0; }
        60% { transform: scale(1.12); opacity: 1; }
        100% { transform: scale(1); opacity: 1; }
      }
      .iuq-tab-badge {
        position: absolute;
        top: 1px;
        left: 50%;
        transform: translateX(4px);
        min-width: 15px;
        height: 15px;
        padding: 0 4px;
        border-radius: 8px;
        background: #ff3b30;
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        font-size: 10px;
        font-weight: 700;
        line-height: 15px;
        text-align: center;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
        pointer-events: none;
        z-index: 5;
      }
      .iuq-desk-badge {
        position: absolute;
        top: 3px;
        right: 3px;
        box-sizing: content-box;
        min-width: 13px;
        height: 15px;
        padding: 0 4px;
        border-radius: 9px;
        background: #ff3b30;
        border: 1.5px solid rgba(255, 255, 255, 0.92);
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        font-size: 10px;
        font-weight: 700;
        line-height: 15px;
        text-align: center;
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.22);
        pointer-events: none;
        z-index: 6;
      }
      .iuq-banner-wrap {
        position: absolute;
        top: calc(env(safe-area-inset-top, 0px) + 8px);
        left: 8px;
        right: 8px;
        z-index: 2147483000;
        pointer-events: none;
      }
      .iuq-banner {
        pointer-events: auto;
        display: flex;
        gap: 10px;
        padding: 11px 13px;
        border-radius: 21px;
        background: color-mix(in srgb, var(--c-card, #ffffff) 78%, transparent);
        backdrop-filter: blur(22px) saturate(180%);
        -webkit-backdrop-filter: blur(22px) saturate(180%);
        border: 0.5px solid rgba(255, 255, 255, 0.45);
        box-shadow: 0 10px 32px rgba(0, 0, 0, 0.2), 0 1px 2px rgba(0, 0, 0, 0.08);
        transform: translateY(-140%);
        opacity: 0;
        transition: transform 0.46s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.28s ease;
        cursor: pointer;
        touch-action: none;
      }
      .iuq-banner.iuq-show {
        transform: translateY(0);
        opacity: 1;
      }
      .iuq-banner-avatar {
        width: 38px;
        height: 38px;
        border-radius: 10px;
        overflow: hidden;
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--c-input, rgba(120, 120, 128, 0.12));
        color: var(--c-text-title, #1c1c1e);
        font-size: 16px;
        font-weight: 600;
      }
      .iuq-banner-avatar img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .iuq-banner-main {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .iuq-banner-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .iuq-banner-app {
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--c-icon, rgba(60, 60, 67, 0.6));
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      }
      .iuq-banner-time {
        font-size: 10px;
        color: var(--c-icon, rgba(60, 60, 67, 0.6));
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      }
      .iuq-banner-title {
        font-size: 13.5px;
        font-weight: 650;
        color: var(--c-text-title, #1c1c1e);
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .iuq-banner-body {
        font-size: 12.5px;
        line-height: 1.35;
        color: var(--c-text, rgba(60, 60, 67, 0.85));
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
    `);

    // ────────────────────────── 事件与定时刷新 ──────────────────────────
    ctx.hooks.on("session.opened", ({ sessionId }) => {
      if (!sessionId) return;
      markRead(sessionId);
      scheduleRefresh();
    });

    ctx.hooks.on("message.persisted", ({ message }) => {
      if (!message || !message.sessionId) return;
      if (!flag("enabled", true)) return;
      const activeId = activeRoomSessionId();
      const isActive = !!activeId && activeId === message.sessionId;
      if (isActive && flag("excludeActiveChat", true)) {
        // 人就在这个会话里，消息已经出现在眼前 → 立刻记已读，不留角标
        markRead(message.sessionId);
        if (flag("bannerEnabled", true)) return;
      }
      if (!isCountable(message)) return;
      if (isActive) return;                                     // 正在看这个会话，不计数不弹横幅
      countCache.delete(message.sessionId);
      scheduleRefresh();
      if (flag("bannerEnabled", true)) {
        try { showBanner(message); } catch (e) { ctx.system.log("[未读提醒] 横幅失败", e); }
      }
    });

    ctx.hooks.on("message.deleted", ({ sessionId }) => {
      if (sessionId) countCache.delete(sessionId);
      scheduleRefresh();
    });

    ctx.system.settings.onChange(() => {
      countCache.clear();
      refreshBadges();
    });

    // 轮询：兜底刷新（已读判定在 refreshBadges 里做）
    const ticker = ctx.system.timers.setInterval(() => {
      if (disposed) return;
      if (!flag("enabled", true)) return;
      try { refreshBadges(); } catch (e) { ctx.system.log("[未读提醒] 轮询失败", e); }
    }, 2000);

    // DOM 变化（列表重渲染、切换页面）时补角标
    const observer = new MutationObserver(() => scheduleRefresh());
    try {
      observer.observe(document.body, { childList: true, subtree: true });
    } catch (e) { /* ignore */ }

    // 点击（进入/退出会话、切换标签）后立刻刷新一次：进会话即已读，不用等轮询
    const onDocumentClick = () => {
      ctx.system.timers.setTimeout(() => {
        try { refreshBadges(); } catch (e) { /* ignore */ }
      }, 260);
    };
    try { document.addEventListener("click", onDocumentClick, true); } catch (e) { /* ignore */ }

    // 首次挂载时立刻跑一遍（若此时列表还没渲染，观察器会补）
    ctx.system.timers.setTimeout(() => {
      try { refreshBadges(); } catch (e) { /* ignore */ }
    }, 400);

    // ────────────────────────── 清理 ──────────────────────────
    return () => {
      disposed = true;
      try { ticker(); } catch (e) { /* ignore */ }
      try { document.removeEventListener("click", onDocumentClick, true); } catch (e) { /* ignore */ }
      try { observer.disconnect(); } catch (e) { /* ignore */ }
      clearRowBadges();
      updateTabBadge(0);
      updateDesktopBadge(0);
      dismissBanner();
      const wrap = document.querySelector(".iuq-banner-wrap");
      if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
    };
  },
};
