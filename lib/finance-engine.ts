// lib/finance-engine.ts
// Copilot 引擎：行情推进、月度结算、工资入账、买卖、产业分红、新闻生成、提示词注入

import { loadCharacters } from "./character-storage";
import { loadApiConfigs, loadBindingConfig, loadPresets, resolveBinding } from "./settings-storage";
import type { ApiConfig, PresetConfig } from "./settings-types";
import { sendLLMRequest } from "./chat-engine";
import { creditWalletBalance, payWithWalletBalance } from "./wallet-storage";
import { prepareShortTermContext } from "./short-term-assembler";
import { deleteMemoryEntry, loadMemoryEntriesByType, saveMemoryEntry } from "./memory-storage";
import type { MemoryEntry } from "./memory-types";
import {
    COPILOT_UPDATED_EVENT,
    copilotUid,
    currentMonthKey,
    loadFinanceState,
    saveFinanceState,
    todayKey,
    updateFinanceState,
} from "./finance-storage";
import type { FinanceCompany, FinanceNews, FinanceNewsDraft, FinanceState } from "./finance-types";

const DAY_MS = 86400000;

export function formatMoney(value: number): string {
    const n = Math.round(value);
    return `¥${n.toLocaleString("zh-CN")}`;
}

export function formatWan(value: number): string {
    if (value >= 100000000) return `¥${(value / 100000000).toFixed(2)} 亿`;
    if (value >= 10000) return `¥${(value / 10000).toFixed(0)} 万`;
    return `¥${Math.round(value).toLocaleString("zh-CN")}`;
}

export function pct(value: number): string {
    const sign = value >= 0 ? "+" : "";
    return `${sign}${(value * 100).toFixed(1)}%`;
}

/* ───────────── 行情 ───────────── */

export function tickMarket(force = false): FinanceState {
    const state = loadFinanceState();
    const last = new Date(state.lastTickAt).getTime() || 0;
    if (!force && Date.now() - last < 20000) return state;
    state.stocks = state.stocks.map(stock => {
        const drift = (Math.random() - 0.48) * 0.022;
        const nextPrice = Math.max(0.5, Number((stock.price * (1 + drift)).toFixed(2)));
        const history = [...stock.history, nextPrice].slice(-40);
        return { ...stock, prevClose: stock.price, price: nextPrice, history };
    });
    state.lastTickAt = new Date().toISOString();
    return saveFinanceState(state);
}

/* ───────────── 工资 ───────────── */

export function paySalaryIfNeeded(): boolean {
    const state = loadFinanceState();
    const s = state.salary;
    if (!s.enabled || s.amount <= 0) return false;
    const now = new Date();
    const month = currentMonthKey(now);
    if (s.lastPaidMonth === month) return false;
    if (now.getDate() < Math.min(28, Math.max(1, s.dayOfMonth))) return false;
    const res = creditWalletBalance(s.amount, `${now.getMonth() + 1} 月工资入账`, `发薪日 ${s.dayOfMonth} 日`, "工资");
    if (!res.ok) return false;
    updateFinanceState(d => {
        d.salary.lastPaidMonth = month;
    });
    return true;
}

/* ───────────── 月度结算 ───────────── */

function localNewsDraft(company: FinanceCompany, drift: number): FinanceNewsDraft {
    const good = drift >= 0;
    const pool = good
        ? [
            { title: "本月经营向好", detail: `营收环比 ${pct(company.monthlyRevenueDelta)}，门店与床位利用率稳中有升。` },
            { title: "签下一批新客户", detail: "销售端反馈良好，回款周期缩短。" },
            { title: "入选行业名单", detail: "被当地行业协会列为重点观察企业。" },
        ]
        : [
            { title: "本月增速放缓", detail: `营收环比 ${pct(company.monthlyRevenueDelta)}，成本端压力上升。` },
            { title: "人员成本上调", detail: "人力与采购成本上涨，压缩了当期利润。" },
            { title: "项目推进延后", detail: "一个在建项目因审批延后，回款顺延。" },
        ];
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { ...pick, level: "L3", sourceLabel: "月度结算" };
}

export function settleIfNeeded(): FinanceCompany[] {
    const state = loadFinanceState();
    if (!state.settings.autoSettle) return [];
    const month = currentMonthKey();
    const pending = state.companies.filter(c => c.lastSettledMonth !== month);
    if (pending.length === 0) return [];

    for (const company of pending) {
        const drift = 0.01 + (Math.random() - 0.45) * 0.07;
        const nextValuation = Math.max(500000, Math.round(company.valuation * (1 + drift)));
        const dividend = Math.round((nextValuation * company.shareOfUser * company.dividendRate) / 12);
        if (dividend > 0) {
            creditWalletBalance(dividend, `${company.name} · 月度分红`, `持股 ${(company.shareOfUser * 100).toFixed(1)}% · 年化 ${(company.dividendRate * 100).toFixed(1)}%`, "分红");
        }
        updateFinanceState(d => {
            const target = d.companies.find(c => c.id === company.id);
            if (!target) return;
            target.valuation = nextValuation;
            target.monthlyRevenueDelta = Number(drift.toFixed(4));
            target.valuationHistory = [...target.valuationHistory, nextValuation].slice(-24);
            target.lastSettledMonth = month;
            target.updatedAt = new Date().toISOString();
            const draft = localNewsDraft({ ...company, monthlyRevenueDelta: drift }, drift);
            const news: FinanceNews = {
                id: copilotUid("news"),
                date: todayKey(),
                title: draft.title,
                detail: draft.detail,
                level: draft.level || "L3",
                sourceLabel: draft.sourceLabel || "月度结算",
            };
            target.news = [news, ...target.news].slice(0, 12);
        });
    }
    return pending;
}

/* ───────────── 交易 ───────────── */

export function buyStock(ticker: string, shares: number): { ok: boolean; error?: string } {
    const state = loadFinanceState();
    const stock = state.stocks.find(s => s.ticker === ticker);
    if (!stock) return { ok: false, error: "找不到这只股票" };
    if (!Number.isFinite(shares) || shares <= 0) return { ok: false, error: "股数无效" };
    const amount = Number((stock.price * shares).toFixed(2));
    const res = payWithWalletBalance({ amount, title: `买入 · ${stock.name}`, detail: `${shares} 股 @${stock.price.toFixed(2)}`, category: "股票" });
    if (!res.ok) return { ok: false, error: res.error || "余额不足" };
    updateFinanceState(d => {
        const holding = d.holdings.find(h => h.ticker === ticker);
        if (holding) {
            const totalCost = holding.avgCost * holding.shares + amount;
            holding.shares += shares;
            holding.avgCost = Number((totalCost / holding.shares).toFixed(3));
        } else {
            d.holdings.push({ ticker, shares, avgCost: stock.price });
        }
    });
    return { ok: true };
}

export function sellStock(ticker: string, shares: number): { ok: boolean; error?: string } {
    const state = loadFinanceState();
    const stock = state.stocks.find(s => s.ticker === ticker);
    const holding = state.holdings.find(h => h.ticker === ticker);
    if (!stock || !holding) return { ok: false, error: "你没有这只股票" };
    if (!Number.isFinite(shares) || shares <= 0 || shares > holding.shares) return { ok: false, error: "股数无效" };
    const amount = Number((stock.price * shares).toFixed(2));
    creditWalletBalance(amount, `卖出 · ${stock.name}`, `${shares} 股 @${stock.price.toFixed(2)}`, "股票");
    updateFinanceState(d => {
        const target = d.holdings.find(h => h.ticker === ticker);
        if (!target) return;
        target.shares -= shares;
        if (target.shares <= 0) d.holdings = d.holdings.filter(h => h.ticker !== ticker);
    });
    return { ok: true };
}

export function investInCompany(companyId: string, amount: number): { ok: boolean; error?: string } {
    const state = loadFinanceState();
    const company = state.companies.find(c => c.id === companyId);
    if (!company) return { ok: false, error: "找不到这家公司" };
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "金额无效" };
    const addShare = amount / company.valuation;
    if (company.shareOfUser + addShare > 0.49) return { ok: false, error: "个人持股上限 49%" };
    const res = payWithWalletBalance({ amount, title: `入股 · ${company.name}`, detail: `按估值 ${formatWan(company.valuation)} 计价`, category: "股权" });
    if (!res.ok) return { ok: false, error: res.error || "余额不足" };
    updateFinanceState(d => {
        const target = d.companies.find(c => c.id === companyId);
        if (!target) return;
        target.shareOfUser = Number((target.shareOfUser + addShare).toFixed(4));
        target.updatedAt = new Date().toISOString();
    });
    return { ok: true };
}

/* ───────────── 模型 ───────────── */

function resolveCopilotApi(characterId: string, state: FinanceState): { config: ApiConfig; preset: PresetConfig | null } | null {
    try {
        const bindings = loadBindingConfig();
        const slot = resolveBinding(bindings, characterId, "copilot");
        const configs = loadApiConfigs();
        const config = (slot.apiConfigId ? configs.find(c => c.id === slot.apiConfigId) : null) || configs[0] || null;
        if (!config) return null;
        const presets = loadPresets();
        const preset = (slot.presetId ? presets.find(p => p.id === slot.presetId) : null) || presets.find(p => p.builtIn) || null;
        void state;
        return { config, preset };
    } catch {
        return null;
    }
}

function extractJson(text: string): any | null {
    if (!text) return null;
    const cleaned = text.replace(/```json/gi, "```").split("```").map(s => s.trim()).find(s => s.startsWith("{") || s.startsWith("["));
    const candidate = cleaned || text;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(candidate.slice(start, end + 1));
    } catch {
        return null;
    }
}

async function callCopilotLLM(characterId: string, system: string, user: string): Promise<string | null> {
    const state = loadFinanceState();
    const resolved = resolveCopilotApi(characterId, state);
    if (!resolved) return null;
    try {
        const raw = await sendLLMRequest(
            resolved.config,
            resolved.preset,
            [
                { role: "system", content: system },
                { role: "user", content: user },
            ],
            [],
            { characterName: "Copilot" },
            { appId: "copilot" },
        );
        return typeof raw === "string" ? raw : null;
    } catch (err) {
        console.warn("[Copilot] LLM failed", err);
        return null;
    }
}

/* ───────────── 记忆 ───────────── */

export async function writeNewsToMemory(company: FinanceCompany, item: FinanceNewsDraft): Promise<void> {
    const state = loadFinanceState();
    if (!state.settings.l3ToMemory) return;
    try {
        const entries = await loadMemoryEntriesByType(company.characterId, "long_term");
        const mine = entries
            .filter(e => (e.metadata as any)?.financeStory === true && (e.metadata as any)?.companyId === company.id)
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const now = new Date().toISOString();
        const entry: MemoryEntry = {
            id: copilotUid("mem"),
            characterId: company.characterId,
            sourceApp: "copilot",
            type: "long_term",
            content: `${todayKey()} · ${company.name}：${item.title}。${item.detail}`,
            importance: 0.45,
            createdAt: now,
            updatedAt: now,
            metadata: { financeStory: true, companyId: company.id, companyName: company.name, level: item.level || "L3" },
        };
        await saveMemoryEntry(entry);
        for (const old of mine.slice(0, 1)) {
            await deleteMemoryEntry(old.id);
        }
    } catch (err) {
        console.warn("[Copilot] write memory failed", err);
    }
}

export async function clearFinanceMemories(characterId?: string): Promise<number> {
    try {
        const characters = characterId ? loadCharacters().filter(c => c.id === characterId) : loadCharacters();
        let removed = 0;
        for (const character of characters) {
            const entries = await loadMemoryEntriesByType(character.id, "long_term");
            const targets = entries.filter(e => (e.metadata as any)?.financeStory === true);
            for (const t of targets) {
                await deleteMemoryEntry(t.id);
                removed += 1;
            }
        }
        return removed;
    } catch {
        return 0;
    }
}

/* ───────────── 近况生成 ───────────── */

export async function generateCompanyNews(companyId: string): Promise<FinanceNews[]> {
    const state = loadFinanceState();
    const company = state.companies.find(c => c.id === companyId);
    if (!company) return [];

    const character = loadCharacters().find(c => c.id === company.characterId);
    let memoryText = "";
    let chatText = "";
    try {
        const entries = await loadMemoryEntriesByType(company.characterId, "long_term");
        memoryText = entries.slice(-8).map(e => `- ${e.content}`).join("\n").slice(-1600);
    } catch { /* ignore */ }
    try {
        const ctx = prepareShortTermContext(company.characterId, "chat", {});
        chatText = ctx.recentBlocks.map(b => b.content).filter(Boolean).join("\n").slice(-1800);
    } catch { /* ignore */ }

    const system = [
        "你是公司经营叙事生成器。根据给定的公司资料、角色长期记忆与最近聊天片段，生成 2 条「公司近况」。",
        "规则：",
        "1) 如果聊天或记忆里已经有明确事实（比如要扩院区、刚裁员），优先写成 L2，来源标注「记忆」或具体日期。",
        "2) 没有依据时允许扩写（L3），但必须与该公司的行业、规模和当前估值自洽，不要出现跳跃式的巨额融资。",
        "3) 每条标题不超过 14 字，正文不超过 45 字，语气像财经快讯，不加感叹号。",
        "4) 只输出 JSON：{\"news\":[{\"title\":\"\",\"detail\":\"\",\"level\":\"L2\"|\"L3\",\"sourceLabel\":\"\"}]}",
    ].join("\n");

    const user = [
        `公司：${company.name}｜行业：${company.industry}｜角色在公司的身份：${company.roleInCompany}｜角色名：${character?.name || company.characterName}`,
        `当前估值：${formatWan(company.valuation)}｜本月营收变化：${pct(company.monthlyRevenueDelta)}｜是否上市：${company.listed ? "是" : "否"}`,
        company.evidence.length ? `设定依据：\n${company.evidence.map(e => `- （${e.from}）${e.quote}`).join("\n").slice(-800)}` : "设定依据：无",
        memoryText ? `长期记忆：\n${memoryText}` : "长期记忆：无",
        chatText ? `最近聊天片段：\n${chatText}` : "最近聊天片段：无",
    ].join("\n\n");

    const raw = await callCopilotLLM(company.characterId, system, user);
    const parsed = raw ? extractJson(raw) : null;
    const drafts: FinanceNewsDraft[] = Array.isArray(parsed?.news) ? parsed.news.slice(0, 3) : [];
    if (drafts.length === 0) {
        const fallback = localNewsDraft(company, company.monthlyRevenueDelta);
        drafts.push(fallback);
    }

    const created: FinanceNews[] = drafts.map(d => ({
        id: copilotUid("news"),
        date: todayKey(),
        title: String(d.title || "经营动态").slice(0, 24),
        detail: String(d.detail || "").slice(0, 80),
        level: d.level === "L1" || d.level === "L2" ? d.level : "L3",
        sourceLabel: String(d.sourceLabel || (d.level === "L2" ? "记忆" : "扩写")).slice(0, 16),
    }));

    updateFinanceState(d => {
        const target = d.companies.find(c => c.id === companyId);
        if (!target) return;
        target.news = [...created, ...target.news].slice(0, 12);
        target.updatedAt = new Date().toISOString();
    });

    if (state.settings.l3ToMemory) {
        for (const item of created.filter(n => n.level === "L3").slice(0, 1)) {
            await writeNewsToMemory(company, item);
        }
    }
    return created;
}

/* ───────────── 启动时的一次性维护 ───────────── */

export function runCopilotMaintenance(): { salaried: boolean; settled: number } {
    tickMarket();
    const salaried = paySalaryIfNeeded();
    const settled = settleIfNeeded().length;
    if (salaried || settled) {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COPILOT_UPDATED_EVENT));
    }
    return { salaried, settled };
}

export function ensureListedStock(company: FinanceCompany): void {
    if (!company.listed || !company.ticker) return;
    const state = loadFinanceState();
    if (state.stocks.some(s => s.ticker === company.ticker)) return;
    updateFinanceState(d => {
        d.stocks.push({
            ticker: company.ticker as string,
            name: company.name,
            industry: company.industry,
            price: Number(Math.max(1, company.valuation / 10000000).toFixed(2)),
            prevClose: Number(Math.max(1, company.valuation / 10000000).toFixed(2)),
            history: [],
            companyId: company.id,
        });
    });
}

export function daysSince(iso: string): number {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return 0;
    return Math.floor((Date.now() - t) / DAY_MS);
}
