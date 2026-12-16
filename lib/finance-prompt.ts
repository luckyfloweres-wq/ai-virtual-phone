// lib/finance-prompt.ts
// 只负责把产业/股价状态拼成提示词片段。刻意不引用 chat-engine，避免循环依赖。

import { loadFinanceState } from "./finance-storage";

function wan(value: number): string {
    if (value >= 100000000) return `¥${(value / 100000000).toFixed(2)} 亿`;
    if (value >= 10000) return `¥${(value / 10000).toFixed(0)} 万`;
    return `¥${Math.round(value).toLocaleString("zh-CN")}`;
}

function pctText(value: number): string {
    const sign = value >= 0 ? "+" : "";
    return `${sign}${(value * 100).toFixed(1)}%`;
}

export function buildFinancePromptBlock(characterId: string, recentText: string): string {
    try {
        const state = loadFinanceState();
        const mode = state.settings.injectMode;
        if (mode === "off") return "";
        const company = state.companies.find(c => c.characterId === characterId);
        if (!company) return "";
        if (mode === "keyword") {
            const text = recentText || "";
            if (!state.settings.keywordList.some(k => k && text.includes(k))) return "";
        }

        const lines: string[] = [
            `【你的产业】${company.name}（${company.industry}）· 估值 ${wan(company.valuation)} · 本月营收 ${pctText(company.monthlyRevenueDelta)} · 你${company.roleInCompany}，持股 ${(company.founderShare * 100).toFixed(0)}%`,
        ];
        const recent = company.news.slice(0, 2).map(n => `${n.date.slice(5)} ${n.title}`);
        if (recent.length) lines.push(`【近况】${recent.join("；")}`);

        if (company.listed && company.ticker) {
            const stock = state.stocks.find(s => s.ticker === company.ticker);
            if (stock) {
                const change = stock.prevClose > 0 ? (stock.price - stock.prevClose) / stock.prevClose : 0;
                if (Math.abs(change) >= 0.02) {
                    lines.push(`【股价】${company.ticker} 今日 ${stock.price.toFixed(2)}（${pctText(change)}），你持股市值随之波动。`);
                }
            }
        }
        return lines.join("\n");
    } catch {
        return "";
    }
}
