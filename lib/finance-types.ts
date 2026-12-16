// lib/finance-types.ts
// Copilot（产业副驾）数据类型

export type FinanceSource = "worldbook" | "memory" | "manual" | "extended";

export type FinanceNewsLevel = "L1" | "L2" | "L3";

export type FinanceNews = {
    id: string;
    date: string;            // YYYY-MM-DD
    title: string;
    detail: string;
    level: FinanceNewsLevel;
    sourceLabel: string;     // 设定 / 记忆 8-22 / 月度结算 / 扩写
};

export type FinanceEvidence = {
    quote: string;
    from: string;            // 世界书名 / 记忆 / 人设
};

export type FinanceCompany = {
    id: string;
    characterId: string;
    characterName: string;
    name: string;
    industry: string;
    roleInCompany: string;   // 创始人 / 大股东 / 董事
    listed: boolean;
    ticker?: string;
    valuation: number;       // 人民币
    shareOfUser: number;     // 0-1，用户持股
    founderShare: number;    // 0-1，角色持股
    dividendRate: number;    // 年化，0-1
    monthlyRevenueDelta: number; // 本月营收变化，0.032 = +3.2%
    valuationHistory: number[];
    news: FinanceNews[];
    lastSettledMonth: string; // YYYY-MM
    source: FinanceSource;
    evidence: FinanceEvidence[];
    createdAt: string;
    updatedAt: string;
};

export type FinanceStock = {
    ticker: string;
    name: string;
    industry: string;
    price: number;
    prevClose: number;
    history: number[];
    companyId?: string;      // 若是角色产业上市
};

export type FinanceHolding = {
    ticker: string;
    shares: number;
    avgCost: number;
};

export type CopilotSettings = {
    worldBookMode: "follow" | "custom";
    worldBookIds: string[];
    perCharacter: Record<string, string[]>;
    injectMode: "keyword" | "always" | "off";
    l3ToMemory: boolean;
    autoSettle: boolean;
    keywordList: string[];
};

export type FinanceSalary = {
    amount: number;
    dayOfMonth: number;
    enabled: boolean;
    lastPaidMonth: string;   // YYYY-MM
};

export type FinanceState = {
    version: 1;
    salary: FinanceSalary;
    stocks: FinanceStock[];
    holdings: FinanceHolding[];
    companies: FinanceCompany[];
    scanned: Record<string, { at: string; hasBusiness: boolean }>;
    settings: CopilotSettings;
    lastTickAt: string;
};

export type FinanceNewsDraft = {
    title: string;
    detail: string;
    level?: FinanceNewsLevel;
    sourceLabel?: string;
};
