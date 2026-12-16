// lib/finance-bootstrap.ts
// 从世界书 / 记忆 / 人设里识别角色的产业，一次性建档

import { loadCharacters } from "./character-storage";
import { loadApiConfigs, loadBindingConfig, loadPresets, loadWorldBooks, resolveBinding } from "./settings-storage";
import type { ApiConfig, ContentAppId, PresetConfig, WorldBookConfig } from "./settings-types";
import { sendLLMRequest } from "./chat-engine";
import { loadMemoryEntriesByType } from "./memory-storage";
import { copilotUid, loadFinanceState, updateFinanceState } from "./finance-storage";
import type { FinanceCompany, FinanceEvidence, FinanceSource } from "./finance-types";

const INDUSTRY_HINTS = [
    "公司", "集团", "企业", "董事", "股权", "股份", "创始人", "创始", "经营", "产业",
    "医院", "院区", "诊所", "药企", "并购", "投资", "估值", "上市", "营收", "门店", "工厂",
];

export type WorldBookOption = { id: string; name: string; entryCount: number };

export function listWorldBookOptions(): WorldBookOption[] {
    try {
        return loadWorldBooks().map(w => ({ id: w.id, name: w.name, entryCount: w.entries?.length || 0 }));
    } catch {
        return [];
    }
}

/** 该角色实际会读的世界书（三级优先级：逐角色 > 全局指定 > 跟随角色绑定） */
export function resolveWorldBooksFor(characterId: string): WorldBookConfig[] {
    let ids: string[] = [];
    try {
        const state = loadFinanceState();
        const perCharacter = state.settings.perCharacter?.[characterId];
        if (perCharacter && perCharacter.length) {
            ids = perCharacter;
        } else if (state.settings.worldBookMode === "custom") {
            ids = state.settings.worldBookIds || [];
        } else {
            const slot = resolveBinding(loadBindingConfig(), characterId, "chat");
            ids = slot.worldBookIds || [];
        }
    } catch {
        ids = [];
    }
    const all = loadWorldBooks();
    return ids.map(id => all.find(w => w.id === id)).filter(Boolean) as WorldBookConfig[];
}

export type WorldBookScanPreview = {
    books: { id: string; name: string }[];
    hitEntries: number;
    chars: number;
};

/** 预览：勾选这些世界书后，该角色能命中多少条、多少字 */
export function previewWorldBookScan(characterId: string): WorldBookScanPreview {
    const character = loadCharacters().find(c => c.id === characterId);
    const books = resolveWorldBooksFor(characterId);
    let hit = 0;
    let chars = 0;
    for (const book of books) {
        for (const entry of book.entries || []) {
            if (entry.disable) continue;
            const content = entry.content || "";
            const relevant = (character && content.includes(character.name)) || INDUSTRY_HINTS.some(k => content.includes(k) || (entry.key || "").includes(k));
            if (!relevant) continue;
            hit += 1;
            chars += content.length;
        }
    }
    return { books: books.map(b => ({ id: b.id, name: b.name })), hitEntries: hit, chars: Math.min(chars, 4000) };
}

function collectEvidence(characterId: string, limit = 4000): { text: string; evidence: FinanceEvidence[] } {
    const character = loadCharacters().find(c => c.id === characterId);
    const books = resolveWorldBooksFor(characterId);
    const parts: string[] = [];
    const evidence: FinanceEvidence[] = [];
    let size = 0;
    for (const book of books) {
        for (const entry of book.entries || []) {
            if (entry.disable) continue;
            const content = (entry.content || "").trim();
            if (!content) continue;
            const relevant = (character && content.includes(character.name)) || INDUSTRY_HINTS.some(k => content.includes(k) || (entry.key || "").includes(k));
            if (!relevant) continue;
            const chunk = content.slice(0, 900);
            if (size + chunk.length > limit) break;
            parts.push(chunk);
            size += chunk.length;
            evidence.push({ quote: chunk.slice(0, 120), from: book.name || "世界书" });
        }
    }
    if (character?.persona) {
        const persona = character.persona.slice(0, 800);
        parts.push(persona);
        evidence.push({ quote: persona.slice(0, 120), from: "角色人设" });
    }
    return { text: parts.join("\n\n"), evidence };
}

function resolveApi(characterId: string): { config: ApiConfig; preset: PresetConfig | null } | null {
    try {
        const slot = resolveBinding(loadBindingConfig(), characterId, "copilot");
        const configs = loadApiConfigs();
        const config = (slot.apiConfigId ? configs.find(c => c.id === slot.apiConfigId) : null) || configs[0] || null;
        if (!config) return null;
        const presets = loadPresets();
        const preset = (slot.presetId ? presets.find(p => p.id === slot.presetId) : null) || presets.find(p => p.builtIn) || null;
        return { config, preset };
    } catch {
        return null;
    }
}

function extractJson(text: string): any | null {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(text.slice(start, end + 1));
    } catch {
        return null;
    }
}

export type BootstrapResult = {
    ok: boolean;
    hasBusiness: boolean;
    company?: FinanceCompany;
    message: string;
};

/** 识别单个角色是否有产业，有就建档 */
export async function bootstrapCharacter(characterId: string, force = false): Promise<BootstrapResult> {
    const character = loadCharacters().find(c => c.id === characterId);
    if (!character) return { ok: false, hasBusiness: false, message: "角色不存在" };

    const state = loadFinanceState();
    if (!force && state.companies.some(c => c.characterId === characterId)) {
        return { ok: true, hasBusiness: true, company: state.companies.find(c => c.characterId === characterId), message: "已有产业档案" };
    }
    if (!force && state.scanned[characterId] && !state.scanned[characterId].hasBusiness) {
        return { ok: true, hasBusiness: false, message: "此前已判定没有产业，可手动建档" };
    }

    const { text, evidence } = collectEvidence(characterId);
    let memoryText = "";
    try {
        const memories = await loadMemoryEntriesByType(characterId, "long_term");
        memoryText = memories.slice(-10).map(m => `- ${m.content}`).join("\n").slice(-1500);
    } catch { /* ignore */ }

    const resolved = resolveApi(characterId);
    let parsed: any = null;
    if (resolved && (text || memoryText)) {
        const system = [
            "你从角色设定里提取「产业信息」。只输出 JSON。",
            "如果设定里明确写了这个角色拥有或掌管某家公司/机构/生意，hasBusiness=true；只是打工、没有股权和经营权，hasBusiness=false。",
            "字段：{\"hasBusiness\":true,\"name\":\"公司名\",\"industry\":\"行业\",\"role\":\"创始人在公司里的身份\",\"listed\":false,\"ticker\":\"\",\"valuationCny\":数字,\"founderShare\":0-1,\"dividendRate\":0-1,\"evidence\":[\"原文片段\"]}",
            "没有依据的字段留空或给保守估计；valuationCny 用人民币整数，量级要符合行业与规模。",
        ].join("\n");
        const user = [
            `角色：${character.name}`,
            character.persona ? `人设：${character.persona.slice(0, 1200)}` : "",
            text ? `世界书/设定片段：\n${text}` : "世界书/设定片段：无",
            memoryText ? `长期记忆：\n${memoryText}` : "长期记忆：无",
        ].filter(Boolean).join("\n\n");
        try {
            const raw = await sendLLMRequest(
                resolved.config,
                resolved.preset,
                [{ role: "system", content: system }, { role: "user", content: user }],
                [],
                { characterName: character.name },
                { appId: "copilot" as ContentAppId },
            );
            parsed = typeof raw === "string" ? extractJson(raw) : null;
        } catch (err) {
            console.warn("[Copilot] bootstrap LLM failed", err);
        }
    }

    if (!parsed || parsed.hasBusiness !== true || !parsed.name) {
        updateFinanceState(d => {
            d.scanned[characterId] = { at: new Date().toISOString(), hasBusiness: false };
        });
        return {
            ok: true,
            hasBusiness: false,
            message: parsed ? "设定里没有产业线索" : "无法调用模型，可手动建档",
        };
    }

    const valuationRaw = Number(parsed.valuationCny);
    const valuation = Number.isFinite(valuationRaw) && valuationRaw > 100000 && valuationRaw < 100000000000
        ? Math.round(valuationRaw)
        : Math.round((8000000 + Math.random() * 22000000) / 10000) * 10000;

    const company = createCompanyRecord({
        characterId,
        characterName: character.name,
        name: String(parsed.name).slice(0, 24),
        industry: String(parsed.industry || "综合").slice(0, 12),
        roleInCompany: String(parsed.role || "创始人").slice(0, 12),
        listed: parsed.listed === true,
        ticker: typeof parsed.ticker === "string" ? parsed.ticker.toUpperCase().slice(0, 6) : "",
        valuation,
        founderShare: clamp01(Number(parsed.founderShare), 0.62),
        dividendRate: clamp01(Number(parsed.dividendRate), 0.05),
        source: "worldbook",
        evidence: [
            ...(Array.isArray(parsed.evidence) ? parsed.evidence.slice(0, 3).map((q: unknown) => ({ quote: String(q).slice(0, 120), from: "世界书 / 记忆" })) : []),
            ...evidence.slice(0, 2),
        ],
    });

    updateFinanceState(d => {
        d.companies = d.companies.filter(c => c.characterId !== characterId);
        d.companies.push(company);
        d.scanned[characterId] = { at: new Date().toISOString(), hasBusiness: true };
    });

    if (company.listed) {
        const st = loadFinanceState();
        if (!st.stocks.some(s => s.ticker === company.ticker)) {
            updateFinanceState(d => {
                d.stocks.push({
                    ticker: company.ticker || copilotUid("T").slice(-4).toUpperCase(),
                    name: company.name,
                    industry: company.industry,
                    price: Number(Math.max(1, company.valuation / 10000000).toFixed(2)),
                    prevClose: Number(Math.max(1, company.valuation / 10000000).toFixed(2)),
                    history: [],
                    companyId: company.id,
                });
            });
        }
    }

    return { ok: true, hasBusiness: true, company, message: `已建档：${company.name}` };
}

function clamp01(value: number, fallback: number): number {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(0.9, Math.max(0.01, value));
}

export type CreateCompanyInput = {
    characterId: string;
    characterName: string;
    name: string;
    industry: string;
    roleInCompany?: string;
    listed?: boolean;
    ticker?: string;
    valuation?: number;
    founderShare?: number;
    dividendRate?: number;
    source?: FinanceSource;
    evidence?: FinanceEvidence[];
};

export function createCompanyRecord(input: CreateCompanyInput): FinanceCompany {
    const now = new Date().toISOString();
    const valuation = input.valuation && input.valuation > 0 ? Math.round(input.valuation) : 12000000;
    return {
        id: copilotUid("co"),
        characterId: input.characterId,
        characterName: input.characterName,
        name: input.name,
        industry: input.industry,
        roleInCompany: input.roleInCompany || "创始人",
        listed: !!input.listed,
        ticker: input.ticker || "",
        valuation,
        shareOfUser: 0,
        founderShare: input.founderShare ?? 0.62,
        dividendRate: input.dividendRate ?? 0.052,
        monthlyRevenueDelta: 0.02,
        valuationHistory: [valuation],
        news: [],
        lastSettledMonth: "",
        source: input.source || "manual",
        evidence: input.evidence || [],
        createdAt: now,
        updatedAt: now,
    };
}

/** 手动给一个没有产业线索的角色建一家 */
export function manualCreateCompany(input: Omit<CreateCompanyInput, "characterId" | "characterName"> & { characterId: string }): FinanceCompany {
    const character = loadCharacters().find(c => c.id === input.characterId);
    const company = createCompanyRecord({
        ...input,
        characterId: input.characterId,
        characterName: character?.name || "角色",
        source: "manual",
        evidence: [{ quote: "由你在 Copilot 里手动创建", from: "手动" }],
    });
    updateFinanceState(d => {
        d.companies = d.companies.filter(c => c.characterId !== input.characterId);
        d.companies.push(company);
        d.scanned[input.characterId] = { at: new Date().toISOString(), hasBusiness: true };
    });
    return company;
}

/** 给已有产业追加用户自定新闻（手动补一条） */
export function appendCompanyNews(companyId: string, title: string, detail: string): void {
    updateFinanceState(d => {
        const target = d.companies.find(c => c.id === companyId);
        if (!target) return;
        target.news = [{
            id: copilotUid("news"),
            date: new Date().toISOString().slice(0, 10),
            title: title.slice(0, 24),
            detail: detail.slice(0, 80),
            level: "L3" as const,
            sourceLabel: "手动",
        }, ...target.news].slice(0, 12);
    });
}
