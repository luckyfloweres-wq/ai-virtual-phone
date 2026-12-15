// 聊天 · 记忆罐子（memory-jar）v1.5.0
// 把角色的「短期记忆」（聊天记录）用一次 AI 调用整理成一条条事实卡片，存成罐子；
// 罐子内容再作为会话级提示词片段常驻注入，等于参与演出的长期记忆。
// 纯插件：不改仓库、不碰宿主记忆库。
// v1.4.0：弹层换成 App 主题的液体玻璃质感（--lg-* 变量 + 兜底），列表滚动链保持不变。
// v1.5.0：提取改成「严格准入」——四条门槛 + 垃圾清单 + 宁少勿滥，
//         并在代码里补了三道闸：同义去重、置顶条目丢失补回、总量上限。

const CATS = [
    { key: "about_you", label: "关于你" },
    { key: "between", label: "我们之间" },
    { key: "people", label: "身边的人" },
    { key: "self", label: "TA 自己" },
    { key: "past", label: "往事" },
];
const CAT_KEYS = CATS.map(c => c.key);
const CAT_LABEL = {};
CATS.forEach(c => { CAT_LABEL[c.key] = c.label; });

const DEFAULT_MAX_FACTS = 60;

const EXTRACT_SYSTEM = [
    "你是一名严格的记忆整理员：从聊天记录里只挑「以后还用得上」的事实入库。",
    "判断标准是「过几天、过几个月还成立吗、以后知道这件事会改变 TA 怎么说话吗」；",
    "从一次行为推不出习惯，猜的、玩笑、客套、当下的动作和天气都不算事实。宁可漏记，也不许记垃圾。",
    "只输出 JSON，不要解释、不要代码块。",
].join("\n");

const CSS = `
/* 玻璃质感：跟随 App 主题里的 --lg-* 变量，取不到就用一套等价的兜底值 */
.mj-wrap{
  --mj-ink:var(--lg-ink,rgba(9,14,20,.92));
  --mj-ink-soft:var(--lg-ink-soft,rgba(9,14,20,.60));
  --mj-accent:var(--lg-accent,#35d067);
  display:flex;flex-direction:column;gap:12px;width:100%;flex:1 1 auto;min-height:0;overflow:hidden;
  color:var(--mj-ink);font-size:14px;-webkit-font-smoothing:antialiased;
}
.mj-head{display:flex;align-items:center;gap:8px;flex:0 0 auto;}
.mj-title{flex:1 1 auto;min-width:0;display:flex;align-items:baseline;gap:8px;font-size:19px;font-weight:650;letter-spacing:.2px;color:var(--mj-ink);}
.mj-count{font-size:11.5px;font-weight:500;color:var(--mj-ink-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.mj-switch{flex:0 0 auto;border:.5px solid rgba(255,255,255,.72);background:rgba(255,255,255,.46);color:var(--mj-ink);
  border-radius:999px;padding:6px 11px;font-size:12px;font-weight:600;cursor:pointer;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.92),0 2px 8px rgba(18,42,62,.10);}
.mj-switch:active{transform:scale(.96);}
.mj-close{flex:0 0 auto;width:30px;height:30px;border-radius:50%;border:.5px solid rgba(255,255,255,.72);
  background:rgba(255,255,255,.44);color:var(--mj-ink);font-size:17px;line-height:1;display:flex;align-items:center;
  justify-content:center;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.92),0 2px 8px rgba(18,42,62,.10);}
.mj-close:active{transform:scale(.94);}
.mj-tools{display:flex;gap:8px;align-items:center;flex:0 0 auto;}
.mj-btn{flex:0 0 auto;border:.5px solid rgba(255,255,255,.72);background:rgba(255,255,255,.44);color:var(--mj-ink);
  border-radius:13px;padding:9px 13px;font-size:12.5px;font-weight:600;cursor:pointer;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.92),0 3px 10px -4px rgba(18,42,62,.28);}
.mj-btn:active{transform:scale(.97);}
.mj-btn-primary{flex:1 1 auto;border:0;color:#06301a;
  background:linear-gradient(180deg,#63e88c,#2fca63);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 8px 18px -8px rgba(47,202,99,.75);}
.mj-btn[disabled]{opacity:.6;}
.mj-tabs{display:flex;flex-wrap:nowrap;gap:6px;flex:0 0 auto;overflow-x:auto;overflow-y:hidden;
  -webkit-overflow-scrolling:touch;scrollbar-width:none;padding:1px 0 2px;}
.mj-tabs::-webkit-scrollbar{display:none;}
.mj-tab{flex:0 0 auto;white-space:nowrap;border:.5px solid rgba(255,255,255,.66);border-radius:999px;
  padding:6px 12px;font-size:12px;font-weight:600;background:rgba(255,255,255,.34);color:rgba(9,14,20,.62);cursor:pointer;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.8);transition:background .16s ease,color .16s ease;}
.mj-tab[data-on]{background:linear-gradient(180deg,rgba(99,232,140,.95),rgba(47,202,99,.92));
  border-color:rgba(255,255,255,.9);color:#06301a;box-shadow:0 6px 14px -8px rgba(47,202,99,.85),inset 0 1px 0 rgba(255,255,255,.6);}
.mj-search{width:100%;box-sizing:border-box;flex:0 0 auto;border-radius:13px;border:.5px solid rgba(255,255,255,.62);
  background:rgba(255,255,255,.36);color:var(--mj-ink);padding:11px 12px;font-size:13.5px;outline:none;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 2px 8px -6px rgba(18,42,62,.35);}
.mj-search::placeholder{color:rgba(9,14,20,.36);}
.mj-search:focus{background:rgba(255,255,255,.52);border-color:rgba(255,255,255,.95);}
.mj-list{display:flex;flex-direction:column;gap:9px;flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;
  -webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;padding:2px 2px 18px 1px;scrollbar-width:none;}
.mj-list::-webkit-scrollbar{width:0;height:0;}
.mj-card{position:relative;border:.5px solid rgba(255,255,255,.6);border-radius:16px;padding:12px 13px;
  background:linear-gradient(168deg,rgba(255,255,255,.46),rgba(255,255,255,.28));
  display:flex;flex-direction:column;gap:8px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 8px 20px -16px rgba(18,42,62,.55);}
.mj-card[data-pinned]{border-color:rgba(255,255,255,.85);
  background:linear-gradient(168deg,rgba(255,255,255,.56),rgba(232,255,240,.40));
  box-shadow:inset 3px 0 0 var(--mj-accent),inset 0 1px 0 rgba(255,255,255,.95),0 8px 20px -16px rgba(47,202,99,.6);}
.mj-card-top{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;}
.mj-chip{flex:0 0 auto;font-size:10.5px;font-weight:700;letter-spacing:.3px;padding:3px 8px;border-radius:999px;
  background:rgba(255,255,255,.68);border:.5px solid rgba(255,255,255,.9);color:rgba(9,14,20,.72);}
.mj-doubt{flex:0 0 auto;font-size:10.5px;color:#b26a1f;}
.mj-body{line-height:1.65;font-size:14px;color:var(--mj-ink);white-space:pre-wrap;word-break:break-word;}
.mj-acts{display:flex;gap:2px;margin-left:auto;flex:0 0 auto;}
.mj-act{border:0;background:transparent;cursor:pointer;font-size:13px;opacity:.5;padding:3px 5px;border-radius:8px;line-height:1;}
.mj-act:active{opacity:1;background:rgba(255,255,255,.6);}
.mj-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;
  color:var(--mj-ink-soft);font-size:13px;line-height:1.7;padding:34px 10px;border-radius:16px;
  border:1px dashed rgba(255,255,255,.65);background:rgba(255,255,255,.22);}
.mj-foot{font-size:11px;color:var(--mj-ink-soft);line-height:1.65;flex:0 0 auto;
  border-top:.5px solid rgba(255,255,255,.55);padding-top:9px;}
.mj-sec-title{font-size:11.5px;font-weight:600;letter-spacing:.4px;color:var(--mj-ink-soft);margin:0;}
/* 记忆库里的角标与入口卡，跟着同一套玻璃走 */
.mj-chip-badge{margin-left:5px;font-size:10px;font-weight:700;letter-spacing:.2px;padding:2px 6px;border-radius:999px;
  background:rgba(53,208,103,.16);color:#1d7a44;border:.5px solid rgba(255,255,255,.75);}
.mj-entry-card{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;margin:6px 0 10px;padding:12px 13px;
  border:.5px solid rgba(255,255,255,.72);border-radius:16px;
  background:linear-gradient(168deg,rgba(255,255,255,.52),rgba(255,255,255,.30));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.94),0 8px 20px -16px rgba(18,42,62,.5);
  cursor:pointer;text-align:left;color:rgba(9,14,20,.92);}
.mj-entry-card:active{transform:scale(.99);}
.mj-entry-ic{font-size:20px;line-height:1;}
.mj-entry-text{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0;}
.mj-entry-text b{font-size:14px;font-weight:650;}
.mj-entry-sub{font-size:11px;font-style:normal;color:rgba(9,14,20,.55);}
.mj-entry-go{font-size:16px;color:rgba(9,14,20,.35);}
`;

export default {
    manifest: {
        id: "memory-jar",
        name: "记忆罐子",
        apiVersion: 1,
        version: "1.5.0",
        description: "每个角色一个「柜中罐子」：一次 AI 调用把聊天整理成事实卡片，并写进该角色的长期记忆库，跟原生记忆一起注入。",
        permissions: ["ui", "ai", "storage", "prompt"],
        settings: [
            { key: "enabled", label: "启用", type: "boolean", default: true },
            { key: "writeLongTerm", label: "写入长期记忆库", type: "boolean", default: true, description: "把事实写成该角色的 long_term 记忆条目，和原生长期记忆一起注入" },
            { key: "injectEnabled", label: "额外再挂提示词片段", type: "boolean", default: false, description: "已写入长期记忆时不用开，开了会重复说两遍" },
            { key: "injectLimit", label: "最多注入几条", type: "number", default: 30 },
            { key: "maxFacts", label: "罐子上限（条）", type: "number", default: 60 },
            { key: "maxNew", label: "每次最多新增几条", type: "number", default: 6, description: "宁少勿滥：这次整理最多加几条新事实，没有够格的就不加" },
            { key: "autoBuild", label: "自动整理", type: "boolean", default: true, description: "新消息攒够阈值自动整理一次，每次只花一次请求" },
            { key: "autoThreshold", label: "自动整理阈值（条新消息）", type: "number", default: 30 },
            { key: "autoCooldownMin", label: "自动整理最短间隔（分钟）", type: "number", default: 15 },
            { key: "historyLimit", label: "整理时读最近多少条消息", type: "number", default: 120 },
            { key: "showEntry", label: "在「聊天信息」页显示入口", type: "boolean", default: true },
        ],
    },

    setup(ctx) {
        const doc = typeof document !== "undefined" ? document : null;
        if (!doc) return () => {};

        const css = ctx.ui.injectCSS(CSS);
        let stopped = false;
        let mo = null;
        let moTimer = null;
        let building = null;
        let injectedRow = null;
        let openModalApi = null;
        let modalEl = null;

        const num = (key, fallback) => {
            const raw = ctx.system.settings.get(key);
            const v = typeof raw === "number" ? raw : parseFloat(String(raw));
            return Number.isFinite(v) ? v : fallback;
        };
        const flag = (key, fallback) => {
            const raw = ctx.system.settings.get(key);
            return typeof raw === "boolean" ? raw : fallback;
        };
        const clip = (t, n) => {
            const s = String(t || "").replace(/\s+/g, " ").trim();
            return s.length > n ? s.slice(0, n) + "…" : s;
        };

        const jarKey = (charId) => `jar:${charId}`;
        // ── 时间：全部按本地时间算，createdAt 用事实发生的时间，不是同步时刻 ──
        function isoToLocal(iso) {
            const d = new Date(iso);
            if (isNaN(d.getTime())) return "";
            const p = (n) => String(n).padStart(2, "0");
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
        }

        function localToIso(text) {
            const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:[日\sT]+(\d{1,2})[:：](\d{2}))?/.exec(String(text || "").trim());
            if (!m) return "";
            const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
                m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0, 0);
            return isNaN(d.getTime()) ? "" : d.toISOString();
        }

        function extractDateFromText(text) {
            const m = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(String(text || ""));
            if (!m) return "";
            return localToIso(`${m[1]}-${m[2]}-${m[3]}`);
        }

        // 事实的 createdAt：自己带的时间 > 事实里的日期 > 文本里的日期
        function factTime(fact) {
            if (fact.createdAt) return fact.createdAt;
            const byDate = localToIso(fact.date);
            if (byDate) return byDate;
            return extractDateFromText(fact.text);
        }

        // 旧数据里的 createdAt 是同步时刻，只要和事实日期差一天以上就用日期回填
        function alignFactTime(fact) {
            const fromDate = localToIso(fact.date) || extractDateFromText(fact.text);
            if (!fromDate) return false;
            if (!fact.createdAt) { fact.createdAt = fromDate; return true; }
            const a = new Date(fact.createdAt);
            const b = new Date(fromDate);
            if (isNaN(a.getTime())) { fact.createdAt = fromDate; return true; }
            const sameDay = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
            if (!sameDay) { fact.createdAt = fromDate; return true; }
            return false;
        }

        function loadJar(charId) {
            const raw = ctx.system.storage.get(jarKey(charId));
            if (!raw || typeof raw !== "object") return { facts: [], lastTs: "", builtAt: 0, pending: 0 };
            const facts = Array.isArray(raw.facts) ? raw.facts.filter(f => f && f.text) : [];
            let repaired = false;
            for (const f of facts) {
                if (alignFactTime(f)) repaired = true;
            }
            const jar = {
                facts,
                lastTs: raw.lastTs || "",
                builtAt: raw.builtAt || 0,
                pending: raw.pending || 0,
            };
            if (repaired) {
                ctx.system.storage.set(jarKey(charId), { ...raw, facts });
            }
            return jar;
        }
        function saveJar(charId, jar) {
            ctx.system.storage.set(jarKey(charId), jar);
            syncPrompts(charId, jar);
            syncLongTerm(charId).catch(() => {});
            try { schedule(); } catch (e) { /* ignore */ }
        }

        // ── 长期记忆库：把罐子事实写成该角色的 long_term 条目 ──
        // 只做「打开已有库」，绝不带版本号升级，避免和宿主 Dexie 抢版本。
        const MEM_DB = "ai_phone_memory_db_v1";
        const MEM_STORE = "memories";
        const jarPrefix = (charId) => `mem_lt_jar_${charId}_`;

        function openMemDb() {
            return new Promise((resolve) => {
                if (typeof indexedDB === "undefined") { resolve(null); return; }
                let req;
                try { req = indexedDB.open(MEM_DB); } catch (e) { resolve(null); return; }
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(MEM_STORE)) {
                        const store = db.createObjectStore(MEM_STORE, { keyPath: "id" });
                        store.createIndex("by_character", "characterId", { unique: false });
                        store.createIndex("by_character_type", ["characterId", "type"], { unique: false });
                        store.createIndex("by_character_created", ["characterId", "createdAt"], { unique: false });
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            });
        }

        function memReq(req) {
            return new Promise((resolve, reject) => {
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        }

        async function readJarEntries(charId) {
            const db = await openMemDb();
            if (!db) return [];
            const prefix = jarPrefix(charId);
            try {
                const tx = db.transaction(MEM_STORE, "readonly");
                const idx = tx.objectStore(MEM_STORE).index("by_character");
                const all = await memReq(idx.getAll(charId));
                return (all || []).filter(e => e && String(e.id).startsWith(prefix));
            } catch (e) {
                return [];
            } finally {
                db.close();
            }
        }

        let syncing = new Set();

        async function syncLongTerm(charId) {
            if (!flag("writeLongTerm", true)) return;
            if (syncing.has(charId)) return;
            syncing.add(charId);
            try {
                const jar = loadJar(charId);
                const prefix = jarPrefix(charId);
                const existing = await readJarEntries(charId);
                const db = await openMemDb();
                if (!db) return;
                try {
                    const tx = db.transaction(MEM_STORE, "readwrite");
                    const store = tx.objectStore(MEM_STORE);
                    const now = new Date().toISOString();
                    const keep = new Set();
                    for (const f of jar.facts) {
                        const id = prefix + f.id;
                        keep.add(id);
                        store.put({
                            id,
                            characterId: charId,
                            sourceApp: "chat",
                            type: "long_term",
                            content: f.text,
                            importance: f.pinned ? 0.9 : (f.certain === false ? 0.4 : 0.6),
                            createdAt: f.createdAt || factTime(f) || now,
                            updatedAt: now,
                            metadata: {
                                origin: "memory_jar",
                                category: f.cat,
                                certain: f.certain !== false,
                                doubt: f.certain === false,
                                date: f.date || "",
                                factId: f.id,
                            },
                        });
                    }
                    for (const e of existing) {
                        if (!keep.has(e.id)) store.delete(e.id);
                    }
                    await new Promise((res, rej) => {
                        tx.oncomplete = () => res();
                        tx.onerror = () => rej(tx.error);
                    });
                } finally {
                    db.close();
                }
                jar.lastSyncAt = Date.now();
                jar.lastSyncCount = jar.facts.length;
                ctx.system.storage.set(jarKey(charId), jar);
                if (modalEl && modalEl.__mjRender) modalEl.__mjRender();
            } catch (e) {
                /* 库被占用或版本冲突时静默放弃，罐子本身照常可用 */
            } finally {
                syncing.delete(charId);
            }
        }

        // 罐子空了但库里还有（重装/换设备）：从长期记忆反读回来
        async function pullFromLongTerm(charId) {
            const jar = loadJar(charId);
            if (jar.facts.length) return false;
            const entries = await readJarEntries(charId);
            if (!entries.length) return false;
            const prefix = jarPrefix(charId);
            jar.facts = entries.map(e => ({
                id: (e.metadata && e.metadata.factId) || String(e.id).slice(prefix.length),
                text: String(e.content || ""),
                cat: (e.metadata && e.metadata.category) || "between",
                certain: !(e.metadata && e.metadata.certain === false),
                date: (e.metadata && e.metadata.date) || "",
                pinned: (e.importance || 0) >= 0.85,
                createdAt: e.createdAt || "",
                updatedAt: Date.now(),
            })).filter(f => f.text);
            ctx.system.storage.set(jarKey(charId), jar);
            return true;
        }

        // ── 取这个角色的短期记忆（他所有单聊的消息） ──
        function charSessions(charId) {
            try {
                return (ctx.data.sessions.list() || []).filter(s => s && !s.isGroup && s.contactId === charId);
            } catch (e) { return []; }
        }

        function collectMessages(charId, limit) {
            const map = new Map();
            for (const s of charSessions(charId)) {
                let list = [];
                try { list = ctx.data.messages.list(s.id) || []; } catch (e) { list = []; }
                for (const m of list) {
                    if (!m || !m.content) continue;
                    if (m.role !== "user" && m.role !== "assistant") continue;
                    if (m.mediaType) continue;
                    if (map.has(m.id)) continue;
                    map.set(m.id, m);
                }
            }
            const all = [...map.values()].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
            return limit > 0 ? all.slice(-limit) : all;
        }

        function formatMessages(messages, userName, charName) {
            return messages.map(m => {
                const who = m.role === "user" ? (m.senderName || userName || "用户") : (m.senderName || charName || "角色");
                const when = m.createdAt ? isoToLocal(m.createdAt) : "";
                return `[${when}] ${who}：${clip(m.content, 180)}`;
            }).join("\n");
        }

        // ── 一次 AI 调用：把对话 + 旧罐子整理成新罐子 ──
        async function buildJar(charId, opts) {
            if (building) return building;
            const character = (() => { try { return ctx.data.characters.get(charId); } catch (e) { return null; } })();
            if (!character) return null;
            const jar = loadJar(charId);
            const limit = Math.max(20, num("historyLimit", 120));
            const messages = collectMessages(charId, limit);
            if (messages.length === 0) {
                if (opts && opts.toast) ctx.ui.toast("还没有聊天记录，罐子先空着");
                return null;
            }
            const userName = (() => {
                const s = charSessions(charId)[0];
                return s && s.alias ? "" : "";
            })() || "用户";

            const existing = jar.facts.filter(f => !f.pinned).slice(0, 80).map(f => ({
                t: f.text,
                c: f.cat,
                d: f.certain === false ? 1 : 0,
                p: f.pinned ? 1 : 0,
                ts: f.createdAt ? isoToLocal(f.createdAt) : (f.date || ""),
            }));

            const maxNew = Math.max(1, num("maxNew", 6));
            const prompt = [
                `【角色】${character.name}`,
                character.personality ? `【性格】${clip(character.personality, 200)}` : "",
                character.persona ? `【人设】${clip(character.persona, 900)}` : "",
                existing.length ? `【已有罐子】\n${JSON.stringify(existing)}` : "【已有罐子】空",
                `【最近对话】\n${formatMessages(messages, userName, character.name)}`,
                "【任务】",
                "把【最近对话】里值得长期记住的东西，整理进【已有罐子】：同义合并、被推翻的更新、仍然成立的保留。",
                "（用户钉住的置顶条目由系统单独保管，不在【已有罐子】里，你既不用管、也不用凭印象补写。）",
                "【准入门槛 · 四条全中才算】",
                "1 稳定：过几天、过几个月依然成立——身份、职业、住址、外貌、长期习惯、关系的性质、明确说过的偏好与底线；",
                "2 有据：本人明确说出口，或正文明确写出来。推断、猜测、玩笑、客套、反讽一律不算；",
                "3 有用：以后知道这件事，会改变 TA 怎么说话、怎么做——答应了什么、忌讳什么、在意什么、发生过什么；",
                "4 有主：能说清这是谁的事——你、TA、还是第三个人。",
                "【一律不记 · 这些是最常见的垃圾】",
                "- 天气、环境、气氛、一次性的动作（倒了杯水、笑了笑、看了眼手机）；",
                "- 临时状态与穿着（今天穿什么、刚洗完澡、正在开车），除非明确说成长期如此；",
                "- 从单次行为推出的习惯：一次喝咖啡 ≠ 爱喝咖啡，一次熬夜 ≠ 作息乱；",
                "- 寒暄、客套、口头敷衍（改天请你吃饭、有空再聊、路上小心）；",
                "- 猜测、玩笑、反讽、假设（「要是……就好了」）；",
                "- 心理活动转述与评价（他很温柔、气氛微妙）；",
                "- 跟【已有罐子】同义的内容，换个词重写一遍也算重复；",
                "- 只在当时成立、事后没意义的事（正在排队、刚点完单、在等电梯）。",
                "【宁少勿滥】",
                `这次最多新增 ${maxNew} 条。对话里没有够格的，就一条都别加——facts 里只保留【已有罐子】中仍然成立的条目。宁可漏记，也不要塞一条以后永远用不上的东西。`,
                "【写法】",
                "1. 一条只讲一件事，第三人称，20-40 字；主语写清楚是谁（角色名、你、第三个人的名字），不要用含糊的「他」；",
                "2. 涉及用户的写「你」，涉及角色的写角色名，涉及别人的写那个人的名字；",
                "3. 不写修辞、不写评价、不写心理活动；",
                "4. certain 只在「角色明确说过但可能不实」（吹嘘、撒谎、他人转述）时设 false；自己没把握的一律不要写；",
                "5. category 只能是 about_you（关于你）、between（两人之间）、people（身边的人）、self（角色自己）、past（往事）；",
                "6. time 必填：这条事实发生的时间，格式 YYYY-MM-DD HH:mm，取对话里对应那句【[时间]】的时间；如果事实是常识或长期状态，取它被第一次提到的那句的时间；不能瞎编成今天；",
                "7. 【已有罐子】里带 ts 的条目，如果内容没变就沿用原来的 ts；只有新事实或被更新的事实才用新时间；",
                `8. 总条数不超过 ${Math.max(10, num("maxFacts", DEFAULT_MAX_FACTS))}，优先保留重要、稳定、最近的事实。`,
                "【输出】严格 JSON：",
                '{"facts":[{"text":"…","category":"between","certain":true,"time":"2026-11-26 20:30","pinned":false}]}',
            ].filter(Boolean).join("\n\n");

            building = (async () => {
                let raw = "";
                try {
                    raw = await ctx.ai.chat({ prompt, system: EXTRACT_SYSTEM, temperature: 0.3, maxTokens: 1800 });
                } catch (e) {
                    if (opts && opts.toast) ctx.ui.toast("整理失败：请求没发出去");
                    return null;
                }
                const facts = parseFacts(raw);
                if (!facts) {
                    if (opts && opts.toast) ctx.ui.toast("整理失败：模型没给合规 JSON");
                    return null;
                }
                const mapped = facts.map((f, i) => ({
                    id: `f_${Date.now()}_${i}`,
                    text: f.text,
                    cat: CAT_KEYS.indexOf(f.category) >= 0 ? f.category : "between",
                    certain: f.certain !== false,
                    date: f.date || "",
                    pinned: f.pinned === true || jar.facts.some(o => o.pinned && sameFact(o.text, f.text)),
                    createdAt: (() => {
                        const fromModel = localToIso(f.time);
                        const old = jar.facts.find(o => sameFact(o.text, f.text));
                        return fromModel
                            || (old && (old.createdAt || factTime(old)))
                            || localToIso(f.date)
                            || extractDateFromText(f.text)
                            || new Date().toISOString();
                    })(),
                    updatedAt: Date.now(),
                }));

                // 闸一：置顶条目原文优先（用户亲手钉的，既不能被改写，也不能因为模型这次没提到就消失）
                const pinnedOld = jar.facts.filter(o => o.pinned);
                const merged = [];
                pinnedOld.forEach(o => merged.push(o));
                mapped.forEach(m => {
                    if (!merged.some(d => sameFact(d.text, m.text))) merged.push(m);
                });
                // 闸二：新增条数硬上限（prompt 说了，模型不听话时兜底）
                const maxNewCap = Math.max(1, num("maxNew", 6));
                let addedCount = 0;
                const kept = [];
                merged.forEach(m => {
                    if (pinnedOld.indexOf(m) >= 0) { kept.push(m); return; }
                    const isNew = !jar.facts.some(o => sameFact(o.text, m.text));
                    if (isNew) {
                        if (addedCount >= maxNewCap) return;
                        addedCount++;
                    }
                    kept.push(m);
                });
                // 闸三：超上限时先留置顶，再留最近更新的
                const cap = Math.max(10, num("maxFacts", DEFAULT_MAX_FACTS));
                if (kept.length > cap) {
                    kept.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
                    kept.length = cap;
                }
                merged.length = 0;
                kept.forEach(k => merged.push(k));

                const next = {
                    facts: merged,
                    lastTs: messages[messages.length - 1].createdAt || "",
                    builtAt: Date.now(),
                    pending: 0,
                };
                saveJar(charId, next);
                const delta = merged.length - jar.facts.length;
                if (opts && opts.toast) {
                    ctx.ui.toast(delta >= 0 ? `罐子整理好了：${merged.length} 条（+${delta}）` : `罐子整理好了：${merged.length} 条（合并掉 ${-delta} 条）`);
                }
                if (modalEl && modalEl.__mjRender) modalEl.__mjRender();
                refreshRow();
                return next;
            })();

            try { return await building; } finally { building = null; }
        }

        function sameFact(a, b) {
            const norm = (s) => String(s || "").replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
            const x = norm(a), y = norm(b);
            if (!x || !y) return false;
            if (x === y) return true;
            const short = x.length <= y.length ? x : y;
            const long = x.length <= y.length ? y : x;
            if (short.length < 4) return false;
            if (long.indexOf(short) >= 0) return true;
            // 语序换了也算同一条：取字的二元组，七成以上落在另一句里
            const grams = new Set();
            for (let i = 0; i < short.length - 1; i++) grams.add(short.slice(i, i + 2));
            if (!grams.size) return false;
            let hit = 0;
            grams.forEach(g => { if (long.indexOf(g) >= 0) hit++; });
            return hit / grams.size >= 0.7;
        }

        function parseFacts(raw) {
            const text = String(raw || "").replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```$/, "").trim();
            const start = text.indexOf("{");
            const end = text.lastIndexOf("}");
            if (start < 0 || end <= start) return null;
            let data = null;
            try { data = JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
            const arr = Array.isArray(data) ? data : (Array.isArray(data.facts) ? data.facts : null);
            if (!arr) return null;
            const facts = arr
                .map(f => ({
                    text: clip(typeof f === "string" ? f : (f.text || f.content || ""), 120),
                    category: typeof f === "object" ? String(f.category || f.cat || "") : "",
                    certain: typeof f === "object" ? f.certain !== false && f.confidence !== "doubtful" : true,
                    date: typeof f === "object" ? String(f.date || "") : "",
                    time: typeof f === "object" ? String(f.time || f.ts || f.when || "") : "",
                    pinned: typeof f === "object" ? !!f.pinned : false,
                }))
                .filter(f => f.text.length >= 4);
            const dedup = [];
            facts.forEach(f => {
                if (!dedup.some(d => sameFact(d.text, f.text))) dedup.push(f);
            });
            return dedup.length ? dedup : null;
        }

        // ── 注入：罐子 → 会话级提示词片段 ──
        function jarPromptText(jar) {
            if (!jar.facts.length) return "";
            const limit = Math.max(1, num("injectLimit", 30));
            const ordered = [...jar.facts].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
            const sure = ordered.filter(f => f.certain !== false).slice(0, limit);
            const doubt = ordered.filter(f => f.certain === false).slice(0, Math.max(3, Math.floor(limit / 3)));
            const lines = ["<memory_jar>", "以下是你与对方之间已经确认的事实，请当作你确实知道的事：只用它提醒自己，不要复述成清单，也不要说“根据记忆”之类的话。"];
            sure.forEach(f => lines.push(`- ${f.text}`));
            if (doubt.length) {
                lines.push("", "以下内容尚不确定，最多含糊提及，不要说成既定事实：");
                doubt.forEach(f => lines.push(`- ${f.text}`));
            }
            lines.push("</memory_jar>");
            return lines.join("\n");
        }

        function syncPrompts(charId, jar) {
            if (stopped) return;
            const sessions = charSessions(charId);
            if (!flag("injectEnabled", true)) {
                for (const s of sessions) {
                    try { ctx.prompts.set("", { sessionId: s.id }); } catch (e) { /* ignore */ }
                }
                return;
            }
            const body = jarPromptText(jar);
            for (const s of sessions) {
                try { ctx.prompts.set(body, { sessionId: s.id }); } catch (e) { /* ignore */ }
            }
        }

        function syncAllPrompts() {
            const seen = new Set();
            try {
                for (const s of ctx.data.sessions.list() || []) {
                    if (!s || s.isGroup) continue;
                    if (seen.has(s.contactId)) continue;
                    seen.add(s.contactId);
                    const jar = loadJar(s.contactId);
                    if (jar.facts.length) syncPrompts(s.contactId, jar);
                }
            } catch (e) { /* ignore */ }
        }

        // ── 弹层 UI ──
        function categoryLabel(key) { return CAT_LABEL[key] || "其他"; }

        function allCharacters() {
            try { return ctx.data.characters.list() || []; } catch (e) { return []; }
        }

        function charIdByName(name) {
            const target = String(name || "").trim();
            if (!target) return "";
            const list = allCharacters();
            const exact = list.find(c => c && c.name === target);
            if (exact) return exact.id;
            const loose = list.find(c => c && c.name && (target.indexOf(c.name) >= 0 || c.name.indexOf(target) >= 0) && Math.abs(c.name.length - target.length) <= 2);
            return loose ? loose.id : "";
        }

        function openJar(charId) {
            const character = (() => { try { return ctx.data.characters.get(charId); } catch (e) { return null; } })();
            if (!character) return;
            if (openModalApi) { try { openModalApi.close(); } catch (e) { /* ignore */ } }
            pullFromLongTerm(charId).then((ok) => {
                if (ok && modalEl && modalEl.__mjRender) modalEl.__mjRender();
            }).catch(() => {});
            const api = ctx.ui.openModal((el, mApi) => {
                openModalApi = mApi;
                modalEl = el;
                el.innerHTML = "";
                el.style.background = "linear-gradient(158deg, rgba(255,255,255,.42), rgba(255,255,255,.26) 46%, rgba(255,255,255,.19))";
                el.style.color = "var(--lg-ink, rgba(9,14,20,.92))";
                el.style.border = ".5px solid rgba(255,255,255,.62)";
                el.style.borderRadius = "26px";
                el.style.boxShadow = "inset 0 1.5px 0 rgba(255,255,255,.96), inset 0 0 0 1px rgba(255,255,255,.40), inset 0 -1px 0 rgba(255,255,255,.28), 0 26px 60px -22px rgba(18,42,62,.5)";
                el.style.padding = "16px 16px 12px";
                el.style.width = "min(94vw, 430px)";
                el.style.maxHeight = "82vh";
                el.style.display = "flex";
                el.style.flexDirection = "column";
                el.style.overflow = "hidden";
                el.style.webkitOverflowScrolling = "touch";
                try {
                    el.style.setProperty("-webkit-backdrop-filter", "blur(26px) saturate(180%)");
                    el.style.setProperty("backdrop-filter", "blur(26px) saturate(180%)");
                } catch (e) { /* ignore */ }
                const host = el.parentElement;
                if (host && host.style) {
                    host.style.background = "rgba(10,16,24,.20)";
                }

                const wrap = doc.createElement("div");
                wrap.className = "mj-wrap";
                el.appendChild(wrap);

                let tab = "all";
                let keyword = "";

                const render = () => {
                    const jar = loadJar(charId);
                    const facts = jar.facts;
                    const counts = { all: facts.length };
                    CAT_KEYS.forEach(k => { counts[k] = facts.filter(f => f.cat === k).length; });

                    const filtered = facts
                        .filter(f => tab === "all" || f.cat === tab)
                        .filter(f => !keyword || f.text.indexOf(keyword) >= 0)
                        .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));

                    wrap.innerHTML = "";

                    const head = doc.createElement("div");
                    head.className = "mj-head";
                    head.innerHTML = `<div class="mj-title">柜中罐子<span class="mj-count">${facts.length} 条 · ${character.name}</span></div>`;
                    const switchBtn = doc.createElement("button");
                    switchBtn.className = "mj-switch";
                    switchBtn.textContent = "⇄ 换角色";
                    switchBtn.onclick = () => {
                        const list = allCharacters();
                        if (list.length < 2) { ctx.ui.toast("只有一个角色"); return; }
                        const idx = list.findIndex(c => c.id === charId);
                        const next = list[(idx + 1) % list.length];
                        if (!next) return;
                        try { mApi.close(); } catch (e) { /* ignore */ }
                        openJar(next.id);
                    };
                    head.appendChild(switchBtn);
                    const closeBtn = doc.createElement("button");
                    closeBtn.className = "mj-close";
                    closeBtn.textContent = "×";
                    closeBtn.onclick = () => { try { mApi.close(); } catch (e) { /* ignore */ } };
                    head.appendChild(closeBtn);
                    wrap.appendChild(head);

                    const tools = doc.createElement("div");
                    tools.className = "mj-tools";
                    const buildBtn = doc.createElement("button");
                    buildBtn.className = "mj-btn mj-btn-primary";
                    buildBtn.textContent = "✨ AI 整理事实";
                    buildBtn.onclick = async () => {
                        buildBtn.disabled = true;
                        buildBtn.textContent = "整理中…";
                        const res = await buildJar(charId, { toast: true });
                        if (!res) { buildBtn.disabled = false; buildBtn.textContent = "✨ AI 整理事实"; }
                        else render();
                    };
                    tools.appendChild(buildBtn);
                    const addBtn = doc.createElement("button");
                    addBtn.className = "mj-btn";
                    addBtn.textContent = "＋ 手动加一条";
                    addBtn.onclick = () => {
                        const value = typeof prompt === "function" ? prompt("要记住的事实：") : "";
                        const text = (value || "").trim();
                        if (!text) return;
                        const jar = loadJar(charId);
                        jar.facts.unshift({ id: `f_${Date.now()}`, text: clip(text, 120), cat: "between", certain: true, date: "", pinned: true, createdAt: new Date().toISOString(), updatedAt: Date.now() });
                        saveJar(charId, jar);
                        render();
                        refreshRow();
                    };
                    tools.appendChild(addBtn);
                    wrap.appendChild(tools);

                    const tabs = doc.createElement("div");
                    tabs.className = "mj-tabs";
                    [{ key: "all", label: "全部" }, ...CATS].forEach(item => {
                        const btn = doc.createElement("button");
                        btn.className = "mj-tab";
                        btn.textContent = `${item.label} ${counts[item.key] || 0}`;
                        if (tab === item.key) btn.setAttribute("data-on", "1");
                        btn.onclick = () => { tab = item.key; render(); };
                        tabs.appendChild(btn);
                    });
                    wrap.appendChild(tabs);

                    const search = doc.createElement("input");
                    search.className = "mj-search";
                    search.placeholder = "搜索事实关键字…";
                    search.value = keyword;
                    search.oninput = () => { keyword = search.value.trim(); renderList(); };
                    wrap.appendChild(search);

                    const list = doc.createElement("div");
                    list.className = "mj-list";
                    wrap.appendChild(list);

                    const renderList = () => {
                        list.innerHTML = "";
                        const now = facts
                            .filter(f => tab === "all" || f.cat === tab)
                            .filter(f => !keyword || f.text.indexOf(keyword) >= 0)
                            .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
                        if (!now.length) {
                            const empty = doc.createElement("div");
                            empty.className = "mj-empty";
                            empty.textContent = facts.length ? "这个分类下还没有事实" : "罐子还是空的，点上面「AI 整理事实」让它读一遍最近聊天";
                            list.appendChild(empty);
                            return;
                        }
                        now.forEach(fact => {
                            const card = doc.createElement("div");
                            card.className = "mj-card";
                            if (fact.pinned) card.setAttribute("data-pinned", "1");
                            const top = doc.createElement("div");
                            top.className = "mj-card-top";
                            top.innerHTML = `<span class="mj-chip">${categoryLabel(fact.cat)}</span>`
                                + (fact.certain === false ? '<span class="mj-doubt">（部分存疑）</span>' : "")
                                + (fact.date ? `<span class="mj-doubt" style="color:inherit;opacity:.45">${fact.date}</span>` : "");
                            const acts = doc.createElement("div");
                            acts.className = "mj-acts";
                            const mk = (label, title, fn) => {
                                const b = doc.createElement("button");
                                b.className = "mj-act";
                                b.textContent = label;
                                b.title = title;
                                b.onclick = fn;
                                return b;
                            };
                            acts.appendChild(mk(fact.pinned ? "📌" : "📍", "置顶", () => {
                                const jar = loadJar(charId);
                                const t = jar.facts.find(x => x.id === fact.id);
                                if (t) { t.pinned = !t.pinned; t.updatedAt = Date.now(); saveJar(charId, jar); }
                                renderList();
                            }));
                            acts.appendChild(mk("✏️", "编辑", () => {
                                const value = typeof prompt === "function" ? prompt("修改这条事实：", fact.text) : null;
                                if (value === null || !String(value).trim()) return;
                                const jar = loadJar(charId);
                                const t = jar.facts.find(x => x.id === fact.id);
                                if (t) { t.text = clip(value, 120); t.updatedAt = Date.now(); saveJar(charId, jar); }
                                renderList();
                            }));
                            acts.appendChild(mk("🗑", "删除", () => {
                                const jar = loadJar(charId);
                                jar.facts = jar.facts.filter(x => x.id !== fact.id);
                                saveJar(charId, jar);
                                render();
                            }));
                            top.appendChild(acts);
                            card.appendChild(top);
                            const body = doc.createElement("div");
                            body.className = "mj-body";
                            body.textContent = fact.text;
                            card.appendChild(body);
                            list.appendChild(card);
                        });
                    };
                    renderList();

                    const foot = doc.createElement("div");
                    foot.className = "mj-foot";
                    const jarNow = loadJar(charId);
                    const memState = flag("writeLongTerm", true)
                        ? (jarNow.facts.length ? `已写入长期记忆 ${jarNow.facts.length} 条（记忆库可查）` : "会写入长期记忆库")
                        : "未写入长期记忆库（只在本页可见）";
                    foot.textContent = (jarNow.builtAt
                        ? `上次整理：${new Date(jarNow.builtAt).toLocaleString("zh-CN", { hour12: false })}`
                        : "还没整理过，整理会读最近聊天，只花一次请求")
                        + ` · ${memState}`
                        + (flag("injectEnabled", false) ? " · 另挂了提示词片段" : "");
                    wrap.appendChild(foot);
                };

                modalEl.__mjRender = render;
                render();

                return () => {
                    modalEl = null;
                    openModalApi = null;
                };
            });
            return api;
        }

        // ── 聊天信息页入口 ──
        function currentCharId() {
            const wrap = doc.querySelector(".chat-room-wrapper");
            if (!wrap) return "";
            const matched = /(?:^|\s)session-([^\s]+)/.exec(wrap.className || "");
            const id = matched ? matched[1] : "";
            if (!id) return "";
            try {
                const session = (ctx.data.sessions.list() || []).find(s => s.id === id);
                if (!session || session.isGroup) return "";
                return session.contactId || "";
            } catch (e) { return ""; }
        }

        function refreshRow() {
            const charId = currentCharId();
            if (!charId) return;
            const countEl = injectedRow && injectedRow.querySelector(".mj-row-count");
            if (countEl) {
                const jar = loadJar(charId);
                countEl.textContent = jar.facts.length ? `${jar.facts.length} 条` : "空";
            }
            if (injectedRow) injectedRow.__mjCharId = charId;
        }

        function ensureRow() {
            if (stopped || !doc || !flag("showEntry", true)) return;
            const charId = currentCharId();
            if (!charId) {
                if (injectedRow && injectedRow.parentElement) injectedRow.remove();
                injectedRow = null;
                return;
            }
            const labels = doc.querySelectorAll(".menu-label");
            let anchor = null;
            for (let i = 0; i < labels.length; i++) {
                if ((labels[i].textContent || "").trim() === "查找聊天记录") { anchor = labels[i].closest(".menu-item"); break; }
            }
            if (!anchor || !anchor.parentElement) return;
            if (injectedRow && injectedRow.parentElement && injectedRow.__mjCharId === charId) {
                refreshRow();
                return;
            }
            if (injectedRow && injectedRow.parentElement) injectedRow.remove();
            const row = doc.createElement("button");
            row.className = "menu-item";
            row.setAttribute("data-mj-row", "1");
            row.__mjCharId = charId;
            row.innerHTML = '<span class="chat-info-icon" style="--icon-color:#C9A227">'
                + '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
                + '<path d="M7 4h10l2 4v11a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8z"/><path d="M7 4l-2 4M17 4l2 4"/><path d="M9 12h6M9 15h4"/>'
                + '</svg></span>'
                + '<div class="menu-label-group"><span class="menu-label">记忆罐子</span>'
                + '<span class="menu-desc">把聊天整理成长期事实，常驻参与对话</span></div>'
                + '<div class="menu-right"><span class="menu-desc mr-1 mj-row-count">…</span></div>';
            row.onclick = () => openJar(charId);
            anchor.parentElement.insertBefore(row, anchor.nextSibling);
            injectedRow = row;
            refreshRow();
        }

        // ── 资源库 · 记忆库：每个角色一个罐子入口 ──
        let entryCard = null;

        function ensureLibraryEntry() {
            if (stopped || !flag("showEntry", true)) return;

            // 1）记忆库角色 chip：名字后面挂罐子角标
            const chips = doc.querySelectorAll(".mem-picker-chips .ui-chip");
            chips.forEach(btn => {
                if (!btn.__mjName) {
                    const raw = (btn.textContent || "").trim();
                    btn.__mjName = raw.replace(/\s*罐\s*\d*\s*$/, "").trim();
                }
                const id = charIdByName(btn.__mjName);
                if (!id) return;
                let badge = btn.querySelector(".mj-chip-badge");
                if (!badge) {
                    badge = doc.createElement("span");
                    badge.className = "mj-chip-badge";
                    badge.setAttribute("data-mj-badge", "1");
                    badge.addEventListener("click", (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        openJar(badge.__mjId || id);
                    });
                    btn.appendChild(badge);
                }
                badge.__mjId = id;
                const n = loadJar(id).facts.length;
                badge.textContent = n ? `罐 ${n}` : "罐";
                badge.title = n ? `${btn.__mjName}的记忆罐子（${n} 条）` : "还没整理过，点开看看";
            });

            // 2）某个角色的记忆详情页：顶部一条「柜中罐子」入口
            const scroll = doc.querySelector(".memory-detail-scroll");
            if (!scroll) {
                if (entryCard && entryCard.parentElement) entryCard.remove();
                entryCard = null;
                return;
            }
            const titleEl = doc.querySelector(".page-title");
            const charName = titleEl ? String(titleEl.textContent || "").trim() : "";
            const charId = charIdByName(charName);
            if (!charId) return;

            if (!entryCard || !entryCard.isConnected) {
                const card = doc.createElement("button");
                card.className = "mj-entry-card";
                card.setAttribute("data-mj-entry", "1");
                card.innerHTML = '<span class="mj-entry-ic">🫙</span>'
                    + '<span class="mj-entry-text"><b>柜中罐子</b><i class="mj-entry-sub">…</i></span>'
                    + '<span class="mj-entry-go">›</span>';
                card.onclick = () => openJar(card.__mjId);
                card.__mjId = charId;
                scroll.insertBefore(card, scroll.firstChild);
                entryCard = card;
            }
            entryCard.__mjId = charId;
            const sub = entryCard.querySelector(".mj-entry-sub");
            const jar = loadJar(charId);
            if (sub) {
                sub.textContent = jar.facts.length
                    ? `${jar.facts.length} 条事实 · 点击整理 / 编辑`
                    : "还没整理过，点一下让 AI 读最近的聊天";
            }
        }

        // ── 自动整理：新消息累积到阈值就整理一次（串行、带冷却） ──
        function noteMessage(msg) {
            if (stopped || !flag("autoBuild", true)) return;
            if (!msg || !msg.sessionId) return;
            if (msg.role !== "user" && msg.role !== "assistant") return;
            if (msg.mediaType) return;
            let charId = "";
            try {
                const session = (ctx.data.sessions.list() || []).find(s => s.id === msg.sessionId);
                if (!session || session.isGroup) return;
                charId = session.contactId;
            } catch (e) { return; }
            if (!charId) return;

            const jar = loadJar(charId);
            jar.pending = (jar.pending || 0) + 1;
            ctx.system.storage.set(jarKey(charId), jar);

            const threshold = Math.max(5, num("autoThreshold", 30));
            const cooldown = Math.max(0, num("autoCooldownMin", 15)) * 60 * 1000;
            if (jar.pending < threshold) return;
            if (jar.builtAt && Date.now() - jar.builtAt < cooldown) return;
            if (building) return;
            ctx.ui.toast("记忆罐子整理中…", { durationMs: 2000 });
            buildJar(charId, { toast: true }).catch(() => {});
        }

        const offPersist = ctx.hooks.on("message.persisted", (payload) => {
            try { noteMessage(payload && payload.message); } catch (e) { /* ignore */ }
        });
        const offReady = ctx.hooks.on("app.ready", () => {
            syncAllPrompts();
            schedule();
        });
        const offOpened = ctx.hooks.on("session.opened", () => {
            syncAllPrompts();
            schedule();
        });
        const offChanged = ctx.hooks.on("plugins.changed", () => schedule());

        function schedule() {
            if (stopped || moTimer) return;
            moTimer = ctx.system.timers.setTimeout(() => {
                moTimer = null;
                try { ensureRow(); } catch (e) { /* ignore */ }
                try { ensureLibraryEntry(); } catch (e) { /* ignore */ }
            }, 180);
        }

        if (typeof MutationObserver !== "undefined") {
            mo = new MutationObserver(() => schedule());
            mo.observe(doc.body, { childList: true, subtree: true });
        }
        schedule();
        syncAllPrompts();

        return () => {
            stopped = true;
            try { offPersist(); } catch (e) { /* ignore */ }
            try { offReady(); } catch (e) { /* ignore */ }
            try { offOpened(); } catch (e) { /* ignore */ }
            try { offChanged(); } catch (e) { /* ignore */ }
            if (mo) { try { mo.disconnect(); } catch (e) { /* ignore */ } mo = null; }
            if (injectedRow && injectedRow.parentElement) injectedRow.remove();
            injectedRow = null;
            if (entryCard && entryCard.parentElement) entryCard.remove();
            entryCard = null;
            doc.querySelectorAll("[data-mj-badge]").forEach(el => el.remove());
            if (openModalApi) { try { openModalApi.close(); } catch (e) { /* ignore */ } }
            try { css(); } catch (e) { /* ignore */ }
        };
    },
};
