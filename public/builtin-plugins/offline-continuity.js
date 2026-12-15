// 线下模式 · 接上线上 / 日程 / 朋友圈 / 真实时间 v1.1.0
// 小手机聊天插件（apiVersion 1）
//
// 症状：点「线下推进」时，模型只顺着上一段线下内容往下写，不管线上刚聊到哪、
// 不管角色今天什么日程、也不管隔了几天，都当成刚挂完上一句话接着写。
//
// 宿主侧原因：
//   1. 线下生成的 history 只有「线下轮次」，线上消息只作为时间线条目混在
//      <shortTermMemory> 里，权重很低；
//   2. 日程宏 {{当前日程}} 取「此刻正在进行」的条目，没有就展开成「无」；
//   3. 提示词里没有「距上次线下过了多久」这个信号，模型默认按连续时间写；
//   4. 朋友圈完全不在线下提示词的取材范围内。
//
// 这个插件在请求发出前（llm.request）识别线下请求，把下面这些显式写进 system
// 提示词末尾（最靠近生成的位置）：
//   【现在】真实本地时间　【时间间隔】距上次线下/线上多久
//   【日程】角色今天/本周的安排（读本地日历库）
//   【朋友圈】对方与自己最近发的朋友圈（读本地朋友圈库）
//   【线上】最近 N 条线上消息
//   【本轮要求】承接 + 时间已跳过的写法约束

const DAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const MEDIA_LABEL = {
  image: "[图片]", sticker: "[表情包]", audio: "[语音条]", video: "[视频]",
  red_packet: "[红包]", transfer: "[转账]", location: "[位置]", contact_card: "[名片]",
  music_share: "[音乐分享]", gift: "[礼物]", system_instruction: "[系统指令]",
};

export default {
  manifest: {
    id: "offline-continuity",
    name: "线下模式 · 接上线上/日程/朋友圈",
    apiVersion: 1,
    version: "1.1.0",
    author: "you",
    description: "线下推进前带上线上进展、当日日程、朋友圈和真实时间间隔",
    permissions: ["chat.read", "ai", "storage"],
    settings: [
      { key: "includeTime", label: "注入真实时间与间隔", type: "boolean", default: true },
      { key: "includeOnline", label: "注入线上最近消息", type: "boolean", default: true },
      { key: "onlineCount", label: "线上消息条数", type: "number", default: 30 },
      { key: "onlineChars", label: "单条最多字数", type: "number", default: 140 },
      { key: "includeSchedule", label: "注入角色日程", type: "boolean", default: true },
      { key: "includeMoments", label: "注入朋友圈", type: "boolean", default: true },
      { key: "momentCount", label: "朋友圈条数", type: "number", default: 5 },
      { key: "strength", label: "承接强度", type: "select", default: "strong", options: [{ value: "normal", label: "普通" }, { value: "strong", label: "强约束" }] },
    ],
  },

  setup(ctx) {
    const MAX_BLOCK_CHARS = 6000;

    // ── 日期时间 ─────────────────────────────────────────
    const pad = n => String(n).padStart(2, "0");
    const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const weekStartIso = d => {
      const base = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const day = base.getDay();
      base.setDate(base.getDate() + (day === 0 ? -6 : 1 - day));
      return isoDate(base);
    };
    const toMinutes = text => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || "").trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    };
    const parseDate = value => {
      if (!value) return null;
      const d = value instanceof Date ? value : new Date(value);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const clockLabel = value => {
      const d = parseDate(value);
      if (!d) return "";
      const now = new Date();
      return isoDate(d) === isoDate(now)
        ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
        : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    const humanGap = ms => {
      if (!Number.isFinite(ms) || ms < 0) return "";
      const min = Math.round(ms / 60_000);
      if (min < 2) return "刚刚";
      if (min < 60) return `${min} 分钟前`;
      const hours = Math.round(min / 60);
      if (hours < 24) return `${hours} 小时前`;
      const days = Math.round(hours / 24);
      if (days < 30) return `${days} 天前`;
      return `${Math.round(days / 30)} 个月前`;
    };

    // ── 只读 IDB 访问（不写宿主数据） ─────────────────────
    const openDb = (name, upgrade) => new Promise(resolve => {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      const openAt = version => new Promise((res, rej) => {
        let req;
        try {
          req = version ? indexedDB.open(name, version) : indexedDB.open(name);
        } catch (e) { rej(e); return; }
        req.onupgradeneeded = () => {
          try { upgrade && upgrade(req.result); } catch { /* ignore */ }
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
        req.onblocked = () => rej(new Error("blocked"));
      });
      openAt(1)
        .catch(err => (err && err.name === "VersionError" ? openAt(undefined) : Promise.reject(err)))
        .then(db => resolve(db))
        .catch(() => resolve(null));
    });

    const readAllStores = db => new Promise(resolve => {
      const rows = {};
      const names = ["posts", "comments"].filter(n => db.objectStoreNames.contains(n));
      if (!names.length) { db.close(); resolve(rows); return; }
      try {
        const tx = db.transaction(names, "readonly");
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          try { db.close(); } catch { /* ignore */ }
          resolve(rows);
        };
        names.forEach(name => {
          const req = tx.objectStore(name).getAll();
          req.onsuccess = () => { rows[name] = req.result || []; };
          req.onerror = () => { rows[name] = []; };
        });
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
        setTimeout(finish, 900);
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve(rows);
      }
    });

    const readKv = key => new Promise(async resolve => {
      const db = await openDb("AiPhoneKvDB", res => {
        if (!res.objectStoreNames.contains("entries")) res.createObjectStore("entries", { keyPath: "key" });
      });
      if (!db) { resolve(null); return; }
      try {
        if (!db.objectStoreNames.contains("entries")) { db.close(); resolve(null); return; }
        const tx = db.transaction("entries", "readonly");
        const req = tx.objectStore("entries").get(key);
        req.onsuccess = () => {
          const row = req.result;
          db.close();
          resolve(row && typeof row.value === "string" ? row.value : null);
        };
        req.onerror = () => { db.close(); resolve(null); };
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve(null);
      }
    });

    const readJsonKv = async key => {
      const raw = await readKv(key);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    };

    // ── 日程 ─────────────────────────────────────────────
    const CALENDAR_KEY = "ai_phone_calendar_plans_v1";
    let calendarCache = { at: 0, plans: null };
    const loadCalendarPlans = async () => {
      if (calendarCache.plans && Date.now() - calendarCache.at < 60_000) return calendarCache.plans;
      const parsed = await readJsonKv(CALENDAR_KEY);
      const plans = parsed && Array.isArray(parsed.plans) ? parsed.plans : [];
      calendarCache = { at: Date.now(), plans };
      return plans;
    };

    const ownersOf = session => {
      const owners = [];
      if (session.isGroup) {
        for (const id of session.participantIds || []) {
          const character = ctx.data.characters.get(id);
          if (character) owners.push({ id, name: character.name });
        }
      } else if (session.contactId) {
        const character = ctx.data.characters.get(session.contactId);
        owners.push({ id: session.contactId, name: character ? character.name : "角色" });
      }
      return owners;
    };

    const buildScheduleText = async (session, now) => {
      const plans = await loadCalendarPlans();
      if (!plans.length) return "";
      const today = isoDate(now);
      const weekStart = weekStartIso(now);
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      const owners = ownersOf(session);

      const blocks = [];
      for (const owner of owners) {
        const plan = plans.find(p => p.ownerType === "character" && p.ownerId === owner.id && p.weekStart === weekStart);
        const items = (plan && Array.isArray(plan.items) ? plan.items : [])
          .filter(item => item && item.date === today && toMinutes(item.startTime) < toMinutes(item.endTime))
          .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
        if (!items.length) continue;
        const lines = items.map(item => {
          const start = toMinutes(item.startTime);
          const end = toMinutes(item.endTime);
          const state = nowMinutes >= end ? "已结束" : nowMinutes < start ? "未开始" : "进行中";
          return `- ${item.startTime}-${item.endTime}${item.location ? ` @${item.location}` : ""} ${item.title}（${state}）`;
        });
        blocks.push(owners.length > 1 ? `【${owner.name}】\n${lines.join("\n")}` : lines.join("\n"));
      }
      return blocks.join("\n");
    };

    // ── 线上消息 ─────────────────────────────────────────
    const messageLine = (msg, session, maxChars) => {
      if (!msg || msg.role === "tool") return "";
      let text = String(msg.content || "").replace(/\s+/g, " ").trim();
      if (msg.mediaType && !text) text = MEDIA_LABEL[msg.mediaType] || "";
      else if (msg.mediaType === "sticker" && text) text = `[表情包:${text}]`;
      if (!text) return "";
      if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
      let speaker;
      if (msg.role === "user") speaker = "你";
      else if (msg.role === "system") speaker = "系统";
      else if (session.isGroup) speaker = msg.senderName || (msg.senderCharacterId && ctx.data.characters.get(msg.senderCharacterId)?.name) || "成员";
      else speaker = ctx.data.characters.get(session.contactId)?.name || "对方";
      return `${clockLabel(msg.createdAt)} ${speaker}：${text}`;
    };

    const loadOnline = (sessionId, session, limit, maxChars) => {
      const all = ctx.data.messages.list(sessionId) || [];
      const lines = [];
      for (let i = all.length - 1; i >= 0 && lines.length < limit; i -= 1) {
        const line = messageLine(all[i], session, maxChars);
        if (line) lines.push(line);
      }
      return { text: lines.reverse().join("\n"), count: lines.length, latest: all.length ? all[all.length - 1] : null };
    };

    // ── 朋友圈（AiPhoneMomentsDB: posts / comments） ──────
    let momentsCache = { at: 0, posts: null, comments: null };
    const loadMoments = async () => {
      if (momentsCache.posts && Date.now() - momentsCache.at < 60_000) return momentsCache;
      const db = await openDb("AiPhoneMomentsDB", res => {
        if (!res.objectStoreNames.contains("posts")) {
          const store = res.createObjectStore("posts", { keyPath: "id" });
          store.createIndex("authorId", "authorId");
          store.createIndex("createdAt", "createdAt");
        }
        if (!res.objectStoreNames.contains("comments")) {
          const store = res.createObjectStore("comments", { keyPath: "id" });
          store.createIndex("postId", "postId");
          store.createIndex("createdAt", "createdAt");
        }
      });
      const rows = db ? await readAllStores(db) : {};
      momentsCache = { at: Date.now(), posts: rows.posts || [], comments: rows.comments || [] };
      return momentsCache;
    };

    const buildMomentsText = async (session, limit) => {
      const { posts, comments } = await loadMoments();
      if (!posts.length) return "";
      const owners = ownersOf(session);

      const visible = posts.filter(post => {
        if (!post || !post.content) return false;
        if (post.authorType === "user") {
          const allowed = Array.isArray(post.visibility) ? post.visibility : [];
          if (allowed.length && owners.length && !owners.some(o => allowed.includes(o.id))) return false;
        } else if (post.authorType === "character" && owners.length) {
          if (!owners.some(o => o.id === post.authorId)) return false;
        }
        return true;
      });

      visible.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      const picked = visible.slice(0, limit);
      if (!picked.length) return "";

      return picked.map(post => {
        const who = post.authorType === "user" ? "你" : (ctx.data.characters.get(post.authorId)?.name || "角色");
        let text = String(post.content).replace(/\s+/g, " ").trim();
        if (text.length > 120) text = `${text.slice(0, 120)}…`;
        const extras = [];
        if (post.photoUrl || post.photoDescription) extras.push("配图");
        if (post.location) extras.push(`位置 ${post.location}`);
        if (Array.isArray(post.likes) && post.likes.length) extras.push(`${post.likes.length} 个赞`);
        const mine = (comments || [])
          .filter(c => c && c.postId === post.id)
          .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
        if (mine.length) extras.push(`评论 ${mine.length} 条`);
        const tail = mine.slice(-2).map(c => {
          const name = c.authorType === "user" ? "你" : (c.authorName || ctx.data.characters.get(c.authorId)?.name || "好友");
          return `  ↳ ${name}：${String(c.content || "").slice(0, 60)}`;
        });
        return [
          `${clockLabel(post.createdAt)} ${who}${extras.length ? `（${extras.join("、")}）` : ""}：${text}`,
          ...tail,
        ].join("\n");
      }).join("\n");
    };

    // ── 时间间隔 ─────────────────────────────────────────
    const buildTimeFacts = async (sessionId, session, now) => {
      const facts = {};
      const turns = await readJsonKv(`ai_phone_chat_offline_turns:${sessionId}`);
      if (Array.isArray(turns) && turns.length) {
        const last = turns.map(t => parseDate(t && t.createdAt)).filter(Boolean).sort((a, b) => b - a)[0];
        if (last) facts.offlineAt = last;
      }
      const online = ctx.data.messages.list(sessionId) || [];
      for (let i = online.length - 1; i >= 0; i -= 1) {
        const at = parseDate(online[i] && online[i].createdAt);
        if (at) { facts.onlineAt = at; break; }
      }
      if (!facts.offlineAt && facts.onlineAt) facts.offlineAt = null;
      return facts;
    };

    // ── 组装 ─────────────────────────────────────────────
    const isOfflinePrompt = messages => messages.some(msg => {
      const content = msg && msg.content;
      const text = typeof content === "string"
        ? content
        : Array.isArray(content) ? content.map(part => (part && typeof part.text === "string" ? part.text : "")).join("\n") : "";
      return /<(?:group_chat|chat)_offline_format>/.test(text);
    });

    const injectIntoMessages = (messages, block) => {
      let lastSystem = -1;
      for (let i = 0; i < messages.length; i += 1) {
        if (messages[i] && messages[i].role === "system") lastSystem = i;
        else break;
      }
      if (lastSystem >= 0) {
        const target = messages[lastSystem];
        if (typeof target.content === "string") {
          target.content = `${target.content}\n\n${block}`;
          return;
        }
        messages.splice(lastSystem + 1, 0, { role: "system", content: block });
        return;
      }
      messages.unshift({ role: "system", content: block });
    };

    const buildBlock = async sessionId => {
      const session = ctx.data.sessions.get(sessionId);
      if (!session) return "";
      const now = new Date();
      const flag = (key, fallback) => {
        const value = ctx.system.settings.get(key);
        return value === undefined || value === null ? fallback : Boolean(value);
      };
      const num = (key, fallback, min, max) => {
        const value = Number(ctx.system.settings.get(key));
        return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
      };

      const parts = [];
      parts.push(`【现在】${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${DAY_LABELS[now.getDay()]} ${pad(now.getHours())}:${pad(now.getMinutes())}`);

      let offlineGapHours = null;
      let onlineGapHours = null;
      if (flag("includeTime", true)) {
        const facts = await buildTimeFacts(sessionId, session, now);
        const lines = [];
        if (facts.offlineAt) {
          offlineGapHours = (now - facts.offlineAt) / 3_600_000;
          lines.push(`- 上一次线下推进：${humanGap(now - facts.offlineAt)}（${clockLabel(facts.offlineAt)}）`);
        }
        if (facts.onlineAt) {
          onlineGapHours = (now - facts.onlineAt) / 3_600_000;
          lines.push(`- 线上最后一条消息：${humanGap(now - facts.onlineAt)}（${clockLabel(facts.onlineAt)}）`);
        }
        if (lines.length) parts.push(`【时间间隔】真实时间已经往前走过了\n${lines.join("\n")}`);
      }

      if (flag("includeSchedule", true)) {
        const scheduleText = await buildScheduleText(session, now);
        if (scheduleText) {
          const who = session.isGroup ? "各成员" : (ctx.data.characters.get(session.contactId)?.name || "角色");
          parts.push(`【${who}今天的日程】\n${scheduleText}`);
        } else {
          parts.push("【今天的日程】今天没有登记日程安排。");
        }
      }

      if (flag("includeMoments", true)) {
        const momentsText = await buildMomentsText(session, num("momentCount", 5, 1, 15));
        if (momentsText) parts.push(`【最近的朋友圈${session.isGroup ? "（群成员和你）" : "（对方和你）"}】\n${momentsText}`);
      }

      if (flag("includeOnline", true)) {
        const { text, count } = loadOnline(sessionId, session, num("onlineCount", 30, 4, 80), num("onlineChars", 140, 40, 400));
        parts.push(text
          ? `【线上最近 ${count} 条消息（按时间正序）】\n${text}`
          : "【线上最近消息】这个会话还没有线上聊天记录。");
      }

      const strong = ctx.system.settings.get("strength") !== "normal";
      const rules = [
        "【本轮线下推进要求】",
        "- 这是接着之前的故事往下写，不是新开一段：先沿用线上最后一次交流留下的进展、情绪和约定。",
        "- 时间、地点、在场人物必须和上面的「现在」和日程一致：该在上班就别写成在家，正在进行的事要体现在场景里。",
        "- 线上已经说过、已经交代过的内容不要再复述一遍，当作双方已知的前提。",
        "- 朋友圈里的内容只能在对话里自然带过一句，不要整段复述原文。",
      ];
      const gapHours = offlineGapHours ?? onlineGapHours;
      if (gapHours !== null && gapHours >= 24) {
        const days = Math.round(gapHours / 24);
        rules.push(`- 距离上一次线下已经 ${days} 天，时间是真的跳过去了：不要写成「刚挂完上一句话」的同一时刻。先用一两句话交代这段时间各自怎么过、状态发生了什么变化，再落到当下的场景。上一段的悬念如果没有推进，要体现为「这些天一直没解决」。`);
      } else if (gapHours !== null && gapHours >= 6) {
        rules.push(`- 距离上一次线下已经 ${Math.round(gapHours)} 个小时，场景要落在现在这个时间点，不要停在上一段的时刻。`);
      } else if (gapHours !== null && gapHours <= 0.5) {
        rules.push("- 距离上一次线下只有几分钟，可以直接顺着上一段的动作继续说。");
      }
      rules.push(strong
        ? "- 与线上内容、日程、当前时间冲突时，以它们为准；宁可少写，也不要自创矛盾信息。"
        : "- 尽量和线上内容、日程、当前时间保持一致。");
      parts.push(rules.join("\n"));

      let block = `<offline_sync>\n${parts.join("\n\n")}\n</offline_sync>`;
      if (block.length > MAX_BLOCK_CHARS) block = `${block.slice(0, MAX_BLOCK_CHARS)}…\n</offline_sync>`;
      return block;
    };

    ctx.hooks.transform("llm.request", async payload => {
      try {
        const sessionId = payload && payload.sessionId;
        if (!sessionId) return payload;
        if (!Array.isArray(payload.messages) || !payload.messages.length) return payload;
        if (!isOfflinePrompt(payload.messages)) return payload;
        if (payload.messages.some(msg => typeof msg.content === "string" && msg.content.includes("<offline_sync>"))) return payload;

        const block = await buildBlock(sessionId);
        if (!block) return payload;
        injectIntoMessages(payload.messages, block);
      } catch (error) {
        ctx.system.log("线下接续注入失败", error && error.message ? error.message : String(error));
      }
      return payload;
    }, { priority: 60, timeoutMs: 5000 });

    ctx.hooks.on("plugins.changed", () => {
      calendarCache = { at: 0, plans: null };
      momentsCache = { at: 0, posts: null, comments: null };
    });

    ctx.system.log("线下接续插件已就绪（v1.1.0）");
  },
};
