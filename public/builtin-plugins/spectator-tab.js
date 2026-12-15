// 聊天 · 围观分类（spectator-tab）v1.6.0（内置版）
// v1.6.0：站点源码已原生提供 Watching 分类（All / Private / Groups / Watching，进页面即终态，不再闪现）。
//         检测到宿主已有 Watching 分类时插件自动退场，不重复插按钮；老版本升级后自动静默。
// v1.5.0：分类名固定为 Watching、不再带数量；旧配置里的「围观」自动迁移成 Watching。
// 在 Chats 的 All / Private / Groups 后面加一个「围观」，只留下你是围观身份的群。
// 纯 DOM 层：不动仓库、不改 React state，识别靠会话数据 + 行元素的 React props。
// v1.1.0：分类栏放不下第四个时自动瘦身（窄屏 / 主题把四个 tab 居中时会挤出可视区）。
// v1.2.0：加自检——加载成功弹一次 toast，管理页里多一块「自检」面板。
// v1.3.0：修「栏宽 0」——App 里同时存在多个列表 DOM（非当前页的 page-shell 是 display:none
//         的残留节点），之前只认第一个，按钮插进了看不见的那个。现在对每个分类栏各插一个，
//         只有可见的那个会被看到；自检面板也会写明当前栏是否可见。
// v1.4.0：四颗胶囊居中（装不下时才退回左对齐并可滚）；Groups 分类里把围观群移掉，
//         这样「群聊」只剩真正的群，围观群只出现在「围观」里。

const CSS = `
/* 围观模式下，非围观的行直接收起来（含 AI 助手行、单聊行、普通群） */
body.mjw-on .minimal-list-item[data-mjw-spec="0"]{display:none!important;}
.mjw-tab{flex:0 0 auto;}
/* 分类栏塞不下第四个按钮时（窄屏 / 主题把 tab 居中），收紧内边距再排一次 */
.chat-list-tabs.mjw-fit{justify-content:flex-start!important;gap:6px!important;}
.chat-list-tabs.mjw-fit .chat-list-tab{padding-left:12px!important;padding-right:12px!important;min-width:0!important;flex:0 0 auto!important;}
.chat-list-tabs.mjw-fit .mjw-tab{padding-left:10px!important;padding-right:10px!important;}
/* 装得下就居中，这才是正形 */
.chat-list-tabs.mjw-center{justify-content:center!important;}
/* Groups 分类里把围观群移掉，围观群只在「围观」里出现 */
body.mjw-groups .minimal-list-item[data-mjw-spec="1"]{display:none!important;}
.mjw-empty{display:none;padding:30px 12px;text-align:center;font-size:13px;line-height:1.75;color:var(--c-icon,#9aa0a6);}
`;

export default {
    manifest: {
        id: "spectator-tab",
        name: "围观分类",
        apiVersion: 1,
        version: "1.6.0",
        author: "小笼包",
        description: "聊天列表多一个 Watching 分类：只列出你是围观身份的群，跟 All / Private / Groups 一样点。",
        permissions: ["ui", "chat.read"],
        settings: [
            {
                key: "label",
                label: "分类名",
                type: "text",
                default: "Watching",
                description: "显示在分类栏上的文字",
            },
            {
                key: "notify",
                label: "加载提示",
                type: "boolean",
                default: true,
                description: "第一次找到分类栏时弹一条轻提示，用来确认插件确实在跑",
            },
        ],
    },

    setup(ctx) {
        const doc = document;
        const disposables = [];

        const st = {
            mode: false,
            activeTabs: null,
            lastActiveTabs: null,
            retries: 0,
            lastRetry: 0,
            lastScroll: 0,
            programmatic: false,
            startedAt: Date.now(),
            saidReady: false,
            saidNoTabs: false,
            diag: null,
        };

        /** tabsEl -> 按钮；tabsEl -> 空态节点 */
        const btnMap = new Map();
        const emptyMap = new Map();

        function setting(key, fallback) {
            try {
                const v = ctx.system.settings.get(key);
                if (v === undefined || v === null || v === "") return fallback;
                return v;
            } catch (e) {
                return fallback;
            }
        }

        // 分类名：默认 Watching；老版本存过的「围观」一并迁成 Watching
        const label = () => {
            const raw = String(setting("label", "Watching") || "Watching").trim();
            return !raw || raw === "围观" ? "Watching" : raw;
        };

        // ── 会话侧：谁是围观群 ────────────────────────────────
        function spectatorSessions() {
            try {
                const all = ctx.data.sessions.list() || [];
                return all.filter(s => s && s.isGroup && s.isSpectator);
            } catch (e) {
                return [];
            }
        }

        function spectatorNames() {
            const set = new Set();
            spectatorSessions().forEach(s => {
                const n = String(s.groupName || "").trim();
                if (n) set.add(n);
            });
            return set;
        }

        // ── DOM 侧：从行元素反查它对应的会话 ──────────────────
        function fiberSession(el) {
            let key = null;
            try {
                const keys = Object.keys(el);
                for (let i = 0; i < keys.length; i++) {
                    if (keys[i].indexOf("__reactFiber$") === 0) { key = keys[i]; break; }
                    if (keys[i].indexOf("__reactInternalInstance$") === 0) { key = keys[i]; break; }
                }
            } catch (e) { /* ignore */ }
            if (!key) return null;
            let f = el[key];
            let hop = 0;
            while (f && hop < 16) {
                const p = f.memoizedProps;
                if (p && p.session && p.session.id) return p.session;
                f = f.return;
                hop++;
            }
            return null;
        }

        function rowTitle(el) {
            const t = el.querySelector(".ts-16");
            return t ? String(t.textContent || "").trim() : "";
        }

        /** 给列表每一行打标：data-mjw-spec = 1 / 0，返回围观行数 */
        function markRows(names) {
            const items = doc.querySelectorAll(".minimal-list-item");
            let visible = 0;
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                let isSpec = null;
                const s = fiberSession(it);
                if (s) {
                    isSpec = !!(s.isGroup && s.isSpectator);
                } else {
                    const t = rowTitle(it);
                    isSpec = t ? names.has(t) : false;
                }
                const want = isSpec ? "1" : "0";
                if (it.getAttribute("data-mjw-spec") !== want) it.setAttribute("data-mjw-spec", want);
                if (isSpec) visible++;
            }
            return visible;
        }

        // ── 分类栏（可能同时存在多个，非当前页的是 display:none 的残留）──
        function allTabs() {
            return Array.prototype.slice.call(doc.querySelectorAll(".chat-list-tabs"));
        }

        function isVisible(el) {
            try {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            } catch (e) {
                return false;
            }
        }

        function hostTabs(tabs) {
            return Array.prototype.filter.call(
                tabs.querySelectorAll(".chat-list-tab"),
                b => !b.hasAttribute("data-mjw-tab"),
            );
        }

        function groupsTab(tabs) {
            const list = hostTabs(tabs);
            for (let i = 0; i < list.length; i++) {
                const t = String(list[i].textContent || "").trim().toLowerCase();
                if (t === "groups" || t === "群聊" || t.indexOf("group") === 0) return list[i];
            }
            return null;
        }

        function ensureButton(tabs, specCount) {
            let btn = btnMap.get(tabs);
            if (!btn || !btn.isConnected) {
                if (btn && btn.parentElement) btn.remove();
                btn = doc.createElement("button");
                btn.type = "button";
                btn.className = "chat-list-tab mjw-tab";
                btn.setAttribute("data-mjw-tab", "1");
                btn.addEventListener("click", e => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (st.mode && st.activeTabs === tabs) {
                        st.retries = 0;
                        tick();
                        return;
                    }
                    enter(tabs);
                });
                btnMap.set(tabs, btn);
            }
            if (btn.parentElement !== tabs) {
                tabs.appendChild(btn);
            } else if (tabs.lastElementChild !== btn) {
                tabs.appendChild(btn);
            }
            const n = typeof specCount === "number" ? specCount : spectatorSessions().length;
            const want = label();
            if (btn.textContent !== want) btn.textContent = want;
            return btn;
        }

        /** 四个 tab 装不下时先瘦身，还装不下就把自己的按钮滚进可视区 */
        function fitTabs(tabs, btn) {
            try {
                if (tabs.clientWidth <= 0) return;
                let overflow = tabs.scrollWidth - tabs.clientWidth;
                if (overflow > 2 && !tabs.classList.contains("mjw-fit")) {
                    tabs.classList.add("mjw-fit");   // 先收紧，下一帧再量
                    return;
                }
                overflow = tabs.scrollWidth - tabs.clientWidth;
                if (overflow <= 2) {
                    if (!tabs.classList.contains("mjw-center")) tabs.classList.add("mjw-center");
                } else {
                    if (tabs.classList.contains("mjw-center")) tabs.classList.remove("mjw-center");
                    if (btn && btn.scrollIntoView && Date.now() - st.lastScroll > 2500) {
                        st.lastScroll = Date.now();
                        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
                    }
                }
            } catch (e) { /* ignore */ }
        }

        /** 宿主当前停在哪个分类：返回 "all" / "private" / "group" / "" */
        function activeHostTab(tabs) {
            const list = hostTabs(tabs);
            for (let i = 0; i < list.length; i++) {
                if (!list[i].classList.contains("active")) continue;
                const t = String(list[i].textContent || "").trim().toLowerCase();
                if (t === "all" || t === "全部") return "all";
                if (t === "private" || t === "单聊") return "private";
                if (t === "groups" || t === "群聊" || t.indexOf("group") === 0) return "group";
                return t;
            }
            return "";
        }

        function ensureEmpty(tabs) {
            const box = tabs.nextElementSibling;
            if (!box) return null;
            let empty = emptyMap.get(tabs);
            if (!empty || !empty.isConnected || empty.parentElement !== box) {
                if (empty && empty.parentElement) empty.remove();
                const d = doc.createElement("div");
                d.className = "mjw-empty";
                d.setAttribute("data-mjw-empty", "1");
                d.textContent = "还没有围观中的群";
                box.appendChild(d);
                empty = d;
                emptyMap.set(tabs, empty);
            }
            return empty;
        }

        /** 把 active 视觉挪到我们的按钮上（React 只管它自己的三个） */
        function markActive(tabs, btn) {
            const list = tabs.querySelectorAll(".chat-list-tab");
            for (let i = 0; i < list.length; i++) {
                const b = list[i];
                if (b === btn) {
                    if (!b.classList.contains("active")) b.classList.add("active");
                } else if (b.classList.contains("active")) {
                    b.classList.remove("active");
                }
            }
        }

        // ── 进入 / 退出 ──────────────────────────────────────
        function clickHost(g) {
            if (!g) return;
            st.programmatic = true;
            try { g.click(); } finally { st.programmatic = false; }
        }

        function enter(tabs) {
            if (!tabs) return;
            st.mode = true;
            st.activeTabs = tabs;
            st.lastActiveTabs = tabs;
            st.retries = 0;
            st.lastRetry = 0;
            doc.body.classList.add("mjw-on");
            // 围观群都算群聊：先让宿主切到 Groups，再由我们收窄
            clickHost(groupsTab(tabs));
            tick();
        }

        function exit() {
            st.mode = false;
            st.activeTabs = null;
            doc.body.classList.remove("mjw-on");
            const items = doc.querySelectorAll(".minimal-list-item[data-mjw-spec]");
            for (let i = 0; i < items.length; i++) items[i].removeAttribute("data-mjw-spec");
            emptyMap.forEach(empty => { if (empty) empty.style.display = "none"; });
            btnMap.forEach(btn => { if (btn && btn.classList.contains("active")) btn.classList.remove("active"); });
            // 退出时宿主其实停在 Groups（进入围观时点过它），把 active 还给它，
            // 免得出现"没有分类被选中"的空档；随后 React 自己会按真实 state 重画
            if (st.lastActiveTabs && st.lastActiveTabs.isConnected) {
                const g = groupsTab(st.lastActiveTabs);
                if (g && !g.classList.contains("active")) g.classList.add("active");
            }
        }

        // 用户主动点了别的分类 → 退出围观
        function onDocClick(e) {
            if (st.programmatic) return;
            const t = e.target;
            if (!t || !t.closest) return;
            const b = t.closest(".chat-list-tab");
            if (!b || b.hasAttribute("data-mjw-tab")) return;
            if (st.mode) exit();
        }

        // ── 守护循环 ─────────────────────────────────────────
        function hasNativeWatching(tabsList) {
            return tabsList.some(function (tabs) {
                return hostTabs(tabs).some(function (b) {
                    return String(b.textContent || "").trim().toLowerCase() === "watching";
                });
            });
        }

        function tick() {
            const tabsList = allTabs();

            // 宿主已原生支持 Watching 分类 → 插件退场，避免出现两个同名分类
            if (tabsList.length && hasNativeWatching(tabsList)) {
                if (st.mode) exit();
                Array.prototype.forEach.call(doc.querySelectorAll("[data-mjw-tab]"), function (n) { n.remove(); });
                st.diag = { tabs: true, btn: false, spec: spectatorSessions().length, mode: false, native: true };
                return;
            }

            if (!tabsList.length) {
                if (st.mode) exit();
                st.diag = { tabs: false, btn: false, spec: spectatorSessions().length, mode: false };
                if (!st.saidNoTabs && Date.now() - st.startedAt > 5000) {
                    st.saidNoTabs = true;
                    if (setting("notify", true) !== false) {
                        try { ctx.ui.toast("围观分类：还没找到消息列表的分类栏"); } catch (e) { /* ignore */ }
                    }
                }
                return;
            }

            const specs = spectatorSessions();
            const names = spectatorNames();
            let diag = null;

            for (let i = 0; i < tabsList.length; i++) {
                const tabs = tabsList[i];
                const btn = ensureButton(tabs, specs.length);
                fitTabs(tabs, btn);
                if (st.mode) markActive(tabs, btn);

                const snap = {
                    tabs: true,
                    vis: isVisible(tabs),
                    btn: !!(btn && btn.isConnected),
                    width: tabs.clientWidth,
                    need: tabs.scrollWidth,
                    fit: tabs.classList.contains("mjw-fit"),
                    center: tabs.classList.contains("mjw-center"),
                    spec: specs.length,
                    specNames: specs.map(s => String(s.groupName || "")).join(" / "),
                    rows: doc.querySelectorAll(".minimal-list-item").length,
                    mode: st.mode,
                    count: tabsList.length,
                };
                if (!diag) diag = snap;
                else if (snap.vis && !diag.vis) diag = snap;
            }
            st.diag = diag;

            if (!st.saidReady && diag && diag.btn) {
                st.saidReady = true;
                if (setting("notify", true) !== false) {
                    try { ctx.ui.toast("围观分类已加载 · 分类栏最后多了「" + label() + "」"); } catch (e) { /* ignore */ }
                }
            }

            if (st.mode) {
                doc.body.classList.add("mjw-on");
                doc.body.classList.remove("mjw-groups");
                const visible = markRows(names);
                const total = specs.length;

                // 列表里一个围观群都没渲染出来，但确实存在 → 宿主可能没停在 Groups，补点一次
                if (visible === 0 && total > 0 && st.retries < 3 && Date.now() - st.lastRetry > 1200) {
                    st.retries++;
                    st.lastRetry = Date.now();
                    if (st.activeTabs && st.activeTabs.isConnected) clickHost(groupsTab(st.activeTabs));
                }

                tabsList.forEach(tabs => {
                    const empty = ensureEmpty(tabs);
                    if (!empty) return;
                    const text = total === 0 ? "还没有围观中的群" : "围观群暂时没在列表里，点一下 Groups 再看";
                    if (empty.textContent !== text) empty.textContent = text;
                    empty.style.display = visible === 0 ? "block" : "none";
                });
            } else {
                doc.body.classList.remove("mjw-on");
                emptyMap.forEach(empty => { if (empty) empty.style.display = "none"; });
                // Groups 分类里把围观群移掉（All / Private 不动）
                const vt = (tabsList.filter(isVisible)[0]) || tabsList[0];
                const onGroups = vt && activeHostTab(vt) === "group";
                if (onGroups) {
                    doc.body.classList.add("mjw-groups");
                    markRows(names);
                } else {
                    doc.body.classList.remove("mjw-groups");
                }
                st.diagTab = vt ? activeHostTab(vt) : "";
            }
        }

        // ── 自检面板（插件管理页里能看到，用来定位"到底哪一步没成"）────
        function diagLines() {
            const d = st.diag;
            if (!d) return ["插件已启动，正在等消息列表出现…"];
            if (!d.tabs) return ["插件已启动，但当前没有找到分类栏（请回到 Chats 页）", "已认出围观群：" + d.spec + " 个"];
            const out = [];
            out.push("分类栏：找到 " + (d.count || 1) + " 个｜按钮：" + (d.btn ? "已插入" : "插入失败"));
            if (!d.vis) {
                out.push("当前这个分类栏不可见（宽 0）——它是非当前页的残留节点，回 Chats 页看可见的那个");
            } else {
                out.push("栏宽 " + Math.round(d.width) + "px / 需要 " + Math.round(d.need) + "px" + (d.need > d.width + 2 ? "（溢出" + (d.fit ? "，已瘦身" : "") + "）" : "（放得下）"));
            }
            out.push("围观群：" + d.spec + " 个" + (d.specNames ? "（" + d.specNames + "）" : ""));
            out.push("列表行数：" + d.rows + "｜当前分类状态：" + (d.mode ? "围观" : "未进入") + "｜居中：" + (d.center ? "是" : "否"));
            out.push("Groups 去围观群：" + (doc.body.classList.contains("mjw-groups") ? "已生效" : "未生效"));
            return out;
        }

        const slotDispose = ctx.ui.slot("settings.section", (el) => {
            el.innerHTML = "";
            const box = doc.createElement("div");
            box.style.cssText = "font-size:12px;line-height:1.75;opacity:.8;white-space:pre-wrap;word-break:break-word;";
            el.appendChild(box);
            const paint = () => { box.textContent = diagLines().join("\n"); };
            paint();
            const id = setInterval(paint, 900);
            const t0 = setTimeout(paint, 200);
            return () => { clearInterval(id); clearTimeout(t0); };
        });
        if (typeof slotDispose === "function") disposables.push(slotDispose);

        // ── 挂载 ────────────────────────────────────────────
        const cssDispose = ctx.ui.injectCSS(CSS);
        if (typeof cssDispose === "function") disposables.push(cssDispose);

        doc.addEventListener("click", onDocClick, true);
        disposables.push(() => doc.removeEventListener("click", onDocClick, true));

        let stopLoop = null;
        try {
            const t = ctx.system && ctx.system.timers && typeof ctx.system.timers.setInterval === "function"
                ? ctx.system.timers.setInterval(tick, 260)
                : null;
            if (t) {
                stopLoop = () => {
                    if (typeof t === "function") { t(); return; }
                    if (t && typeof t === "object") { try { clearInterval(t); } catch (e) { /* ignore */ } }
                };
            }
        } catch (e) { /* ignore */ }
        if (!stopLoop) {
            const id = setInterval(tick, 260);
            stopLoop = () => clearInterval(id);
        }
        disposables.push(() => { try { stopLoop(); } catch (e) { /* ignore */ } });

        try { tick(); } catch (e) { ctx.system.log("[围观分类] 首帧渲染失败", e); }

        return () => {
            try { st.mode = false; doc.body.classList.remove("mjw-on"); } catch (e) { /* ignore */ }
            const items = doc.querySelectorAll(".minimal-list-item[data-mjw-spec]");
            for (let i = 0; i < items.length; i++) items[i].removeAttribute("data-mjw-spec");
            btnMap.forEach(btn => { if (btn && btn.parentElement) btn.remove(); });
            btnMap.clear();
            emptyMap.forEach(empty => { if (empty && empty.parentElement) empty.remove(); });
            emptyMap.clear();
            for (let i = disposables.length - 1; i >= 0; i--) {
                try { disposables[i](); } catch (e) { /* ignore */ }
            }
        };
    },
};
//（注：内容由AI生成）
