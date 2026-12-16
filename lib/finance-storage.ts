// lib/finance-storage.ts
// Copilot 状态持久化 + 默认值 + 事件派发

import { kvGet, kvSet } from "./kv-db";
import type { CopilotSettings, FinanceCompany, FinanceState, FinanceStock } from "./finance-types";

const STATE_KEY = "ai_phone_copilot_state_v1";
export const COPILOT_UPDATED_EVENT = "copilot-state-updated";

export const COPILOT_DEFAULT_KEYWORDS = [
    "公司", "企业", "集团", "生意", "项目", "融资", "估值", "上市", "股价", "股票",
    "股权", "股份", "分红", "营收", "财报", "业绩", "投资", "并购", "创业", "老板",
    "董事", "产业", "业务", "客户", "医院", "院区", "门店",
];

export const DEFAULT_COPILOT_SETTINGS: CopilotSettings = {
    worldBookMode: "follow",
    worldBookIds: [],
    perCharacter: {},
    injectMode: "keyword",
    l3ToMemory: true,
    autoSettle: true,
    keywordList: COPILOT_DEFAULT_KEYWORDS,
};

export function copilotUid(prefix = "id"): string {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function currentMonthKey(d = new Date()): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function todayKey(d = new Date()): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const DEFAULT_STOCKS: FinanceStock[] = [
    { ticker: "STX", name: "星海科技", industry: "科技", price: 36.82, prevClose: 35.95, history: [] },
    { ticker: "YLD", name: "云澜地产", industry: "地产", price: 11.24, prevClose: 11.37, history: [] },
    { ticker: "CYY", name: "长夜餐饮", industry: "餐饮", price: 8.96, prevClose: 8.9, history: [] },
    { ticker: "HMC", name: "海茂医药", industry: "医药", price: 24.15, prevClose: 23.88, history: [] },
];

export function createDefaultFinanceState(): FinanceState {
    return {
        version: 1,
        salary: { amount: 12000, dayOfMonth: 15, enabled: true, lastPaidMonth: "" },
        stocks: DEFAULT_STOCKS.map(s => ({ ...s, history: seedHistory(s.price) })),
        holdings: [],
        companies: [],
        scanned: {},
        settings: { ...DEFAULT_COPILOT_SETTINGS },
        lastTickAt: new Date().toISOString(),
    };
}

function seedHistory(price: number): number[] {
    const out: number[] = [];
    let p = price * 0.94;
    for (let i = 0; i < 24; i++) {
        p = p * (1 + (Math.random() - 0.47) * 0.02);
        out.push(Number(p.toFixed(2)));
    }
    out[out.length - 1] = price;
    return out;
}

function normalize(raw: unknown): FinanceState {
    const base = createDefaultFinanceState();
    if (!raw || typeof raw !== "object") return base;
    const src = raw as Partial<FinanceState>;
    return {
        version: 1,
        salary: { ...base.salary, ...(src.salary || {}) },
        stocks: Array.isArray(src.stocks) && src.stocks.length ? src.stocks : base.stocks,
        holdings: Array.isArray(src.holdings) ? src.holdings : [],
        companies: Array.isArray(src.companies) ? src.companies : [],
        scanned: src.scanned && typeof src.scanned === "object" ? src.scanned : {},
        settings: {
            ...DEFAULT_COPILOT_SETTINGS,
            ...(src.settings || {}),
            keywordList: src.settings?.keywordList?.length ? src.settings.keywordList : COPILOT_DEFAULT_KEYWORDS,
            perCharacter: src.settings?.perCharacter || {},
        },
        lastTickAt: src.lastTickAt || new Date().toISOString(),
    };
}

export function loadFinanceState(): FinanceState {
    try {
        const raw = kvGet(STATE_KEY);
        return normalize(raw ? JSON.parse(raw) : null);
    } catch {
        return createDefaultFinanceState();
    }
}

export function saveFinanceState(state: FinanceState): FinanceState {
    try {
        kvSet(STATE_KEY, JSON.stringify(state));
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent(COPILOT_UPDATED_EVENT));
        }
    } catch (err) {
        console.warn("[Copilot] save failed", err);
    }
    return state;
}

export function updateFinanceState(mutator: (draft: FinanceState) => void): FinanceState {
    const next = loadFinanceState();
    mutator(next);
    return saveFinanceState(next);
}

export function getCompany(state: FinanceState, id: string): FinanceCompany | undefined {
    return state.companies.find(c => c.id === id);
}

export function getCompanyByCharacter(state: FinanceState, characterId: string): FinanceCompany | undefined {
    return state.companies.find(c => c.characterId === characterId);
}

export function valuationTotal(state: FinanceState): number {
    return state.companies.reduce((sum, c) => sum + c.valuation * c.shareOfUser, 0);
}

export function holdingsValue(state: FinanceState): number {
    return state.holdings.reduce((sum, h) => {
        const stock = state.stocks.find(s => s.ticker === h.ticker);
        return sum + (stock ? stock.price * h.shares : 0);
    }, 0);
}
