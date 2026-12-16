"use client";

// components/chat/copilot-panel.tsx
// Copilot · 产业副驾（手机内金融系统：概览 / 股票 / 产业 / 流水）

import { useCallback, useEffect, useMemo, useState } from "react";
import { loadCharacters } from "@/lib/character-storage";
import {
    COPILOT_UPDATED_EVENT,
    DEFAULT_COPILOT_SETTINGS,
    holdingsValue,
    loadFinanceState,
    updateFinanceState,
    valuationTotal,
} from "@/lib/finance-storage";
import {
    buyStock,
    clearFinanceMemories,
    formatMoney,
    formatWan,
    generateCompanyNews,
    investInCompany,
    pct,
    runCopilotMaintenance,
    sellStock,
} from "@/lib/finance-engine";
import {
    bootstrapCharacter,
    listWorldBookOptions,
    manualCreateCompany,
    previewWorldBookScan,
} from "@/lib/finance-bootstrap";
import type { FinanceCompany, FinanceState, FinanceStock } from "@/lib/finance-types";
import { getWalletBalance, loadWalletState, WALLET_UPDATED_EVENT } from "@/lib/wallet-storage";
import type { WalletState } from "@/lib/wallet-types";

type Props = { onBack: () => void };
type Tab = "overview" | "stocks" | "industry" | "ledger";

const C = {
    bg: "#0a0d13",
    bg2: "#121722",
    card: "rgba(255,255,255,.052)",
    hair: "rgba(255,255,255,.075)",
    ink: "#e9eef7",
    ink2: "rgba(233,238,247,.62)",
    ink3: "rgba(233,238,247,.38)",
    gold: "#e8c37a",
    up: "#ff5b52",
    down: "#30d158",
};

function pathFrom(values: number[], w = 320, h = 68): string {
    if (!values || values.length < 2) return "";
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    return values
        .map((v, i) => `${i === 0 ? "M" : "L"}${((i / (values.length - 1)) * w).toFixed(1)} ${(h - ((v - min) / span) * h).toFixed(1)}`)
        .join(" ");
}

function Spark({ values, color, height = 30 }: { values: number[]; color: string; height?: number }) {
    const d = pathFrom(values, 90, height);
    return (
        <svg viewBox={`0 0 90 ${height}`} width="100%" height={height} preserveAspectRatio="none">
            <path d={d} fill="none" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
    );
}

function Card({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
    return (
        <div style={{ background: C.card, border: `1px solid ${C.hair}`, borderRadius: 22, padding: 16, ...style }}>
            {children}
        </div>
    );
}

function Chip({ text, tone = "gold" }: { text: string; tone?: "gold" | "grey" }) {
    const gold = tone === "gold";
    return (
        <span style={{
            fontSize: 10, padding: "3px 8px", borderRadius: 999,
            background: gold ? "rgba(232,195,122,.13)" : "rgba(255,255,255,.07)",
            border: `1px solid ${gold ? "rgba(232,195,122,.3)" : C.hair}`,
            color: gold ? "#e6cf9b" : C.ink2, whiteSpace: "nowrap",
        }}>{text}</span>
    );
}

export function CopilotPanel({ onBack }: Props) {
    const [state, setState] = useState<FinanceState>(() => loadFinanceState());
    const [wallet, setWallet] = useState<WalletState>(() => loadWalletState());
    const [tab, setTab] = useState<Tab>("overview");
    const [companyId, setCompanyId] = useState<string | null>(null);
    const [ticker, setTicker] = useState<string>(() => loadFinanceState().stocks[0]?.ticker || "STX");
    const [showSettings, setShowSettings] = useState(false);
    const [trade, setTrade] = useState<{ side: "buy" | "sell"; ticker: string } | null>(null);
    const [qty, setQty] = useState("100");
    const [investFor, setInvestFor] = useState<FinanceCompany | null>(null);
    const [investAmount, setInvestAmount] = useState("10000");
    const [creating, setCreating] = useState(false);
    const [toast, setToast] = useState("");
    const [busy, setBusy] = useState("");

    const reload = useCallback(() => {
        setState(loadFinanceState());
        setWallet(loadWalletState());
    }, []);

    useEffect(() => {
        runCopilotMaintenance();
        reload();
        const onUpdate = () => reload();
        window.addEventListener(COPILOT_UPDATED_EVENT, onUpdate);
        window.addEventListener(WALLET_UPDATED_EVENT, onUpdate);
        return () => {
            window.removeEventListener(COPILOT_UPDATED_EVENT, onUpdate);
            window.removeEventListener(WALLET_UPDATED_EVENT, onUpdate);
        };
    }, [reload]);

    const flash = useCallback((msg: string) => {
        setToast(msg);
        window.setTimeout(() => setToast(""), 2400);
    }, []);

    const balance = useMemo(() => getWalletBalance(wallet), [wallet]);
    const stockValue = useMemo(() => holdingsValue(state), [state]);
    const equityValue = useMemo(() => valuationTotal(state), [state]);
    const total = balance + stockValue + equityValue;

    const currentStock = state.stocks.find(s => s.ticker === ticker) || state.stocks[0];
    const currentCompany = state.companies.find(c => c.id === companyId) || null;

    const series = useMemo(() => {
        const base = state.stocks[0]?.history?.length ? state.stocks[0].history : [1, 1];
        const last = base[base.length - 1] || 1;
        const factor = total / Math.max(1, last);
        return base.map(v => v * factor * 0.985);
    }, [state.stocks, total]);

    const doTrade = () => {
        if (!trade) return;
        const shares = Math.floor(Number(qty));
        if (!Number.isFinite(shares) || shares <= 0) {
            flash("股数无效");
            return;
        }
        const res = trade.side === "buy" ? buyStock(trade.ticker, shares) : sellStock(trade.ticker, shares);
        if (!res.ok) {
            flash(res.error || "操作失败");
            return;
        }
        flash(trade.side === "buy" ? "买入成功，已从钱包余额扣款" : "卖出成功，已入账钱包余额");
        setTrade(null);
        reload();
    };

    const doInvest = () => {
        if (!investFor) return;
        const amount = Number(investAmount);
        const res = investInCompany(investFor.id, amount);
        if (!res.ok) {
            flash(res.error || "操作失败");
            return;
        }
        flash("增持成功");
        setInvestFor(null);
        reload();
    };

    const runBootstrap = async (characterId: string) => {
        setBusy("bootstrap");
        try {
            const res = await bootstrapCharacter(characterId, true);
            flash(res.message);
            reload();
        } finally {
            setBusy("");
        }
    };

    const runBootstrapAll = async () => {
        setBusy("bootstrap-all");
        try {
            const chars = loadCharacters();
            let created = 0;
            for (const character of chars) {
                const res = await bootstrapCharacter(character.id);
                if (res.company) created += 1;
            }
            flash(`识别完成，新建 ${created} 家产业`);
            reload();
        } finally {
            setBusy("");
        }
    };

    const regenerateNews = async (id: string) => {
        setBusy(`news-${id}`);
        try {
            const list = await generateCompanyNews(id);
            flash(list.length ? `已生成 ${list.length} 条近况` : "生成失败，已用本地模板");
            reload();
        } finally {
            setBusy("");
        }
    };

    /* ───────── 头部 ───────── */
    const header = (
        <div style={{
            position: "sticky", top: 0, zIndex: 5,
            display: "flex", alignItems: "center", gap: 12,
            padding: "14px 16px 12px",
            background: "linear-gradient(180deg, rgba(10,13,19,.96), rgba(10,13,19,.72))",
            backdropFilter: "blur(18px)",
            borderBottom: `1px solid ${C.hair}`,
        }}>
            <button
                type="button"
                onClick={onBack}
                aria-label="返回"
                style={{ width: 34, height: 34, borderRadius: 12, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.05)", color: C.ink, fontSize: 16 }}
            >‹</button>
            <div style={{ flex: 1, textAlign: "center", fontSize: 17, fontWeight: 650, letterSpacing: ".01em" }}>
                {currentCompany ? currentCompany.name : showSettings ? "设置" : "Copilot"}
            </div>
            <button
                type="button"
                onClick={() => {
                    if (currentCompany) { setCompanyId(null); return; }
                    setShowSettings(v => !v);
                }}
                aria-label="设置"
                style={{ width: 34, height: 34, borderRadius: 12, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.05)", color: C.ink, fontSize: 14 }}
            >{currentCompany ? "×" : "⚙"}</button>
        </div>
    );

    const seg = (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 4, margin: "12px 16px 0", padding: 4, borderRadius: 14, background: "rgba(255,255,255,.05)", border: `1px solid ${C.hair}` }}>
            {([["overview", "概览"], ["stocks", "股票"], ["industry", "产业"], ["ledger", "流水"]] as [Tab, string][]).map(([key, label]) => (
                <button
                    key={key}
                    type="button"
                    onClick={() => { setTab(key); setCompanyId(null); setShowSettings(false); }}
                    style={{
                        height: 32, borderRadius: 11, border: "none", fontSize: 12.5, fontWeight: 600,
                        background: tab === key ? "rgba(255,255,255,.13)" : "transparent",
                        color: tab === key ? C.ink : C.ink2,
                    }}
                >{label}</button>
            ))}
        </div>
    );

    /* ───────── 概览 ───────── */
    const overview = (
        <div>
            <div style={{ padding: "18px 4px 0" }}>
                <div style={{ fontSize: 12, color: C.ink2 }}>总资产（含钱包余额）</div>
                <div style={{ marginTop: 6, fontSize: 34, fontWeight: 650, letterSpacing: "-.03em", fontVariantNumeric: "tabular-nums" }}>{formatMoney(total)}</div>
                <div style={{ marginTop: 4, fontSize: 12, color: C.up }}>● 可用 {formatMoney(balance)} · 持仓 {formatMoney(stockValue)}</div>
            </div>

            <div style={{ height: 68, margin: "8px -4px 0" }}>
                <svg viewBox="0 0 320 68" width="100%" height="68" preserveAspectRatio="none">
                    <defs>
                        <linearGradient id="cp-area" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0" stopColor="#ff5b52" stopOpacity=".28" />
                            <stop offset="1" stopColor="#ff5b52" stopOpacity="0" />
                        </linearGradient>
                    </defs>
                    <path d={`${pathFrom(series, 320, 68)} L320 68 L0 68 Z`} fill="url(#cp-area)" />
                    <path d={pathFrom(series, 320, 68)} fill="none" stroke="#ff5b52" strokeWidth="2" strokeLinejoin="round" />
                </svg>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 9, marginTop: 12 }}>
                {[["可用余额", formatMoney(balance)], ["持仓市值", formatMoney(stockValue)], ["产业股权", formatMoney(equityValue)]].map(([k, v]) => (
                    <div key={k} style={{ padding: "11px 12px 12px", borderRadius: 18, background: "rgba(255,255,255,.05)", border: `1px solid ${C.hair}` }}>
                        <div style={{ fontSize: 10.5, color: C.ink3 }}>{k}</div>
                        <div style={{ marginTop: 5, fontSize: 13.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{v}</div>
                    </div>
                ))}
            </div>

            <SectionTitle title="最近流水" action="全部 ›" onAction={() => setTab("ledger")} />
            {wallet.transactions.slice(0, 4).map((tx, i) => (
                <TxRow key={tx.id || i} title={tx.title} subtitle={`${(tx.createdAt || "").slice(5, 10).replace("-", "-")} · ${tx.category || "余额"}`} amount={tx.amount} />
            ))}
            {wallet.transactions.length === 0 && <Empty text="还没有流水，去股票页买一手试试" />}
            <div style={{ height: 28 }} />
        </div>
    );

    /* ───────── 股票 ───────── */
    const stockList = state.stocks;
    const holding = state.holdings.find(h => h.ticker === currentStock?.ticker);
    const change = currentStock && currentStock.prevClose > 0 ? (currentStock.price - currentStock.prevClose) / currentStock.prevClose : 0;
    const stocksView = (
        <div style={{ paddingTop: 14 }}>
            {currentStock && (
                <Card>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                        <div>
                            <div style={{ fontSize: 15.5, fontWeight: 650 }}>{currentStock.name}</div>
                            <div style={{ marginTop: 3, fontSize: 11, color: C.ink3 }}>
                                {currentStock.ticker} · {currentStock.industry}{holding ? ` · 持仓 ${holding.shares} 股` : ""}
                            </div>
                        </div>
                        <div style={{ textAlign: "right" }}>
                            <div style={{ fontSize: 22, fontWeight: 650, color: change >= 0 ? C.up : C.down, fontVariantNumeric: "tabular-nums" }}>{currentStock.price.toFixed(2)}</div>
                            <div style={{ fontSize: 11.5, color: change >= 0 ? C.up : C.down }}>{pct(change)}</div>
                        </div>
                    </div>
                    <div style={{ height: 76, margin: "10px -4px 0" }}>
                        <svg viewBox="0 0 320 76" width="100%" height="76" preserveAspectRatio="none">
                            <defs>
                                <linearGradient id="cp-stock" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0" stopColor={change >= 0 ? "#ff5b52" : "#30d158"} stopOpacity=".26" />
                                    <stop offset="1" stopColor={change >= 0 ? "#ff5b52" : "#30d158"} stopOpacity="0" />
                                </linearGradient>
                            </defs>
                            <path d={`${pathFrom(currentStock.history, 320, 76)} L320 76 L0 76 Z`} fill="url(#cp-stock)" />
                            <path d={pathFrom(currentStock.history, 320, 76)} fill="none" stroke={change >= 0 ? "#ff5b52" : "#30d158"} strokeWidth="1.9" strokeLinejoin="round" />
                        </svg>
                    </div>
                    <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                        <button type="button" onClick={() => { setTrade({ side: "buy", ticker: currentStock.ticker }); setQty("100"); }}
                            style={{ flex: 1, height: 42, borderRadius: 13, border: "none", background: "linear-gradient(180deg,#ff6a5f,#e8443a)", color: "#fff", fontSize: 14, fontWeight: 650 }}>买入</button>
                        <button type="button" onClick={() => { setTrade({ side: "sell", ticker: currentStock.ticker }); setQty(String(holding?.shares || 100)); }}
                            style={{ flex: 1, height: 42, borderRadius: 13, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.07)", color: C.ink, fontSize: 14, fontWeight: 650 }}>卖出</button>
                    </div>
                    {holding && (
                        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, fontSize: 11.5, color: C.ink2 }}>
                            <span>成本 {holding.avgCost.toFixed(2)}</span>
                            浮盈 <b style={{ color: currentStock.price >= holding.avgCost ? C.up : C.down, fontWeight: 600 }}>
                                {formatMoney((currentStock.price - holding.avgCost) * holding.shares)}
                            </b>
                        </div>
                    )}
                </Card>
            )}

            <SectionTitle title="行情" action="红涨绿跌" />
            {stockList.map(s => {
                const ch = s.prevClose > 0 ? (s.price - s.prevClose) / s.prevClose : 0;
                const active = s.ticker === currentStock?.ticker;
                return (
                    <button
                        key={s.ticker}
                        type="button"
                        onClick={() => setTicker(s.ticker)}
                        style={{
                            width: "100%", display: "flex", alignItems: "center", gap: 10, textAlign: "left",
                            padding: "12px 14px", borderRadius: 16, marginBottom: 8,
                            background: active ? "rgba(80,130,255,.14)" : C.card,
                            border: `1px solid ${active ? "rgba(110,150,255,.35)" : "rgba(255,255,255,.055)"}`,
                            color: C.ink,
                        }}
                    >
                        <div style={{ width: 74 }}>
                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{s.name}</div>
                            <div style={{ fontSize: 10.5, color: C.ink3, marginTop: 2 }}>{s.ticker}</div>
                        </div>
                        <div style={{ flex: 1, height: 30 }}><Spark values={s.history} color={ch >= 0 ? C.up : C.down} /></div>
                        <div style={{ width: 62, textAlign: "right" }}>
                            <div style={{ fontSize: 13.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{s.price.toFixed(2)}</div>
                            <div style={{ fontSize: 10.5, color: ch >= 0 ? C.up : C.down }}>{pct(ch)}</div>
                        </div>
                    </button>
                );
            })}
            <div style={{ height: 24 }} />
        </div>
    );

    /* ───────── 产业 ───────── */
    const industryView = (
        <div style={{ paddingTop: 14 }}>
            <SectionTitle title="我持有的产业" action={`${state.companies.length} 家 · 每月分红`} />
            {state.companies.length === 0 && (
                <Card style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>还没有产业档案</div>
                    <div style={{ marginTop: 6, fontSize: 11.5, color: C.ink2, lineHeight: 1.6 }}>
                        先让 Copilot 读一遍世界书和记忆，只有设定里确实有生意的人才会建档。
                    </div>
                    <button type="button" onClick={runBootstrapAll}
                        style={{ marginTop: 12, height: 38, padding: "0 14px", borderRadius: 12, border: "none", background: `linear-gradient(180deg,${C.gold},#d9ae5c)`, color: "#1a1408", fontSize: 13, fontWeight: 650 }}>
                        {busy === "bootstrap-all" ? "识别中…" : "识别全部角色"}
                    </button>
                </Card>
            )}
            {state.companies.map(co => (
                <button
                    key={co.id}
                    type="button"
                    onClick={() => { setCompanyId(co.id); setTab("industry"); }}
                    style={{ width: "100%", textAlign: "left", padding: 16, borderRadius: 22, marginBottom: 11, color: C.ink, background: C.card, border: `1px solid ${C.hair}` }}
                >
                    <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                        <div style={{ width: 42, height: 42, borderRadius: 14, display: "grid", placeItems: "center", fontSize: 16, fontWeight: 650, background: "linear-gradient(160deg,rgba(232,195,122,.30),rgba(232,195,122,.08))", border: "1px solid rgba(232,195,122,.34)", color: "#f3dca6" }}>
                            {co.characterName.slice(0, 1)}
                        </div>
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 15, fontWeight: 650 }}>{co.name}</div>
                            <div style={{ marginTop: 3, fontSize: 11, color: C.ink3 }}>{co.characterName} · {co.industry}</div>
                        </div>
                        <Chip text={`持股 ${(co.shareOfUser * 100).toFixed(0)}%`} tone="grey" />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: 14 }}>
                        <div>
                            <div style={{ fontSize: 10.5, color: C.ink3 }}>公司估值</div>
                            <div style={{ marginTop: 4, fontSize: 18, fontWeight: 650, fontVariantNumeric: "tabular-nums" }}>{formatWan(co.valuation)}</div>
                        </div>
                        <div style={{ textAlign: "right" }}>
                            <div style={{ fontSize: 10.5, color: C.ink3 }}>本月分红</div>
                            <div style={{ marginTop: 4, fontSize: 13, fontWeight: 600, color: co.shareOfUser > 0 ? C.up : C.ink3 }}>
                                {co.shareOfUser > 0 ? formatMoney(co.valuation * co.shareOfUser * co.dividendRate / 12) : "—"}
                            </div>
                        </div>
                    </div>
                    <div style={{ height: 5, borderRadius: 99, background: "rgba(255,255,255,.08)", marginTop: 10, overflow: "hidden" }}>
                        <div style={{ width: `${Math.min(100, co.shareOfUser * 200)}%`, height: "100%", background: `linear-gradient(90deg,${C.gold},#d9ae5c)` }} />
                    </div>
                    {co.news[0] && (
                        <div style={{ marginTop: 10, paddingTop: 9, borderTop: `1px solid ${C.hair}`, fontSize: 11, color: C.ink2, lineHeight: 1.5 }}>
                            <span style={{ color: C.gold }}>●</span> <b style={{ color: "#dfe6f0", fontWeight: 600 }}>近况</b> {co.news[0].title}
                        </div>
                    )}
                </button>
            ))}

            <button type="button" onClick={() => setCreating(true)}
                style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, padding: "14px", borderRadius: 18, background: "rgba(255,255,255,.038)", border: `1px solid rgba(255,255,255,.055)`, color: C.ink, marginTop: 4 }}>
                <div style={{ width: 34, height: 34, borderRadius: 11, display: "grid", placeItems: "center", background: "rgba(255,255,255,.08)" }}>＋</div>
                <div style={{ flex: 1, textAlign: "left" }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>再入股一家</div>
                    <div style={{ marginTop: 3, fontSize: 11.5, color: C.ink3 }}>最多 49% · 按当前估值计价</div>
                </div>
                <span style={{ color: C.ink3 }}>›</span>
            </button>
            <div style={{ height: 24 }} />
        </div>
    );

    /* ───────── 公司详情 ───────── */
    const companyView = currentCompany && (
        <div style={{ paddingTop: 14 }}>
            <Card>
                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                    <div style={{ width: 42, height: 42, borderRadius: 14, display: "grid", placeItems: "center", fontSize: 16, fontWeight: 650, background: "linear-gradient(160deg,rgba(232,195,122,.30),rgba(232,195,122,.08))", border: "1px solid rgba(232,195,122,.34)", color: "#f3dca6" }}>
                        {currentCompany.characterName.slice(0, 1)}
                    </div>
                    <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 16, fontWeight: 650 }}>{currentCompany.name}</div>
                        <div style={{ marginTop: 3, fontSize: 11, color: C.ink3 }}>{currentCompany.characterName} · {currentCompany.industry} · {currentCompany.roleInCompany}</div>
                    </div>
                    <Chip text={currentCompany.listed ? "已上市" : "未上市"} />
                </div>
                <div style={{ marginTop: 15, fontSize: 11, color: C.ink3 }}>当前估值</div>
                <div style={{ marginTop: 5, fontSize: 26, fontWeight: 650, letterSpacing: "-.03em" }}>{formatWan(currentCompany.valuation)}</div>
                <div style={{ marginTop: 3, fontSize: 11.5, color: currentCompany.monthlyRevenueDelta >= 0 ? C.up : C.down }}>
                    本月营收 {pct(currentCompany.monthlyRevenueDelta)}
                </div>
                <div style={{ height: 58, marginTop: 10 }}>
                    <svg viewBox="0 0 320 58" width="100%" height="58" preserveAspectRatio="none">
                        <path d={pathFrom(currentCompany.valuationHistory.length > 1 ? currentCompany.valuationHistory : [1, 1.02], 320, 58)} fill="none" stroke={C.gold} strokeWidth="1.9" strokeLinejoin="round" />
                    </svg>
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.hair}` }}>
                    {[["我的持股", `${(currentCompany.shareOfUser * 100).toFixed(1)}%`], ["持股市值", formatWan(currentCompany.valuation * currentCompany.shareOfUser)], ["本月分红", formatMoney(currentCompany.valuation * currentCompany.shareOfUser * currentCompany.dividendRate / 12)]].map(([k, v], i) => (
                        <div key={k} style={{ flex: 1 }}>
                            <div style={{ fontSize: 10.5, color: C.ink3 }}>{k}</div>
                            <div style={{ marginTop: 4, fontSize: 13, fontWeight: 600, color: i === 2 ? C.up : C.ink, fontVariantNumeric: "tabular-nums" }}>{v}</div>
                        </div>
                    ))}
                </div>
            </Card>

            <SectionTitle title="公司近况" action="读自设定与聊天" />
            {currentCompany.news.length === 0 && <Empty text="还没有近况，点下方生成" />}
            {currentCompany.news.slice(0, 5).map(n => (
                <div key={n.id} style={{ display: "flex", gap: 10, padding: "10px 2px", borderTop: `1px solid rgba(255,255,255,.06)` }}>
                    <div style={{ width: 6, height: 6, borderRadius: 99, background: C.gold, marginTop: 7, flex: "none", boxShadow: "0 0 9px rgba(232,195,122,.8)" }} />
                    <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>{n.title}</div>
                        <div style={{ marginTop: 3, fontSize: 11, color: C.ink2, lineHeight: 1.55 }}>{n.detail}</div>
                        <div style={{ marginTop: 5 }}><Chip text={`${n.sourceLabel} · ${n.date.slice(5)}`} /></div>
                    </div>
                </div>
            ))}
            <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                <button type="button" onClick={() => regenerateNews(currentCompany.id)}
                    style={{ flex: 1, height: 40, borderRadius: 12, border: `1px solid rgba(232,195,122,.32)`, background: "rgba(232,195,122,.12)", color: "#e6cf9b", fontSize: 13, fontWeight: 600 }}>
                    {busy === `news-${currentCompany.id}` ? "生成中…" : "生成本月近况"}
                </button>
                <button type="button" onClick={() => { setInvestFor(currentCompany); setInvestAmount("10000"); }}
                    style={{ flex: 1, height: 40, borderRadius: 12, border: "none", background: `linear-gradient(180deg,${C.gold},#d9ae5c)`, color: "#1a1408", fontSize: 13, fontWeight: 650 }}>增持</button>
            </div>

            <SectionTitle title="股权结构" action={`${currentCompany.evidence.length} 条依据`} />
            {[["角色", currentCompany.founderShare], ["你", currentCompany.shareOfUser], ["其他", Math.max(0, 1 - currentCompany.founderShare - currentCompany.shareOfUser)]].map(([label, v], i) => (
                <div key={String(label)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", fontSize: 11.5, color: i === 1 ? C.ink : C.ink2 }}>
                    <span style={{ width: 46 }}>{label}</span>
                    <div style={{ flex: 1, height: 6, borderRadius: 99, background: "rgba(255,255,255,.07)", overflow: "hidden" }}>
                        <div style={{ width: `${Math.min(100, Number(v) * 100)}%`, height: "100%", background: i === 1 ? `linear-gradient(90deg,${C.gold},#d9ae5c)` : "rgba(255,255,255,.22)" }} />
                    </div>
                    <b style={{ width: 40, textAlign: "right", fontWeight: 600 }}>{(Number(v) * 100).toFixed(0)}%</b>
                </div>
            ))}
            {currentCompany.evidence.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 10.5, color: C.ink3, lineHeight: 1.6 }}>
                    依据：{currentCompany.evidence.slice(0, 2).map(e => `「${e.quote}」（${e.from}）`).join(" ")}
                </div>
            )}
            <div style={{ height: 24 }} />
        </div>
    );

    /* ───────── 流水 ───────── */
    const income = wallet.transactions.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
    const outcome = wallet.transactions.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0);
    const ledgerView = (
        <div style={{ paddingTop: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 9 }}>
                {[["总收入", formatMoney(income), C.up], ["总支出", formatMoney(outcome), C.down], ["笔数", String(wallet.transactions.length), C.ink]].map(([k, v, color]) => (
                    <div key={String(k)} style={{ padding: "11px 12px 12px", borderRadius: 18, background: "rgba(255,255,255,.05)", border: `1px solid ${C.hair}` }}>
                        <div style={{ fontSize: 10.5, color: C.ink3 }}>{k}</div>
                        <div style={{ marginTop: 5, fontSize: 12.5, fontWeight: 600, color: String(color), fontVariantNumeric: "tabular-nums" }}>{v}</div>
                    </div>
                ))}
            </div>
            <SectionTitle title="全部流水" action="来自系统钱包" />
            {wallet.transactions.map((tx, i) => (
                <TxRow key={tx.id || i} title={tx.title} subtitle={`${(tx.createdAt || "").slice(5, 16).replace("T", " ")} · ${tx.detail || tx.category}`} amount={tx.amount} />
            ))}
            {wallet.transactions.length === 0 && <Empty text="还没有流水" />}
            <div style={{ height: 24 }} />
        </div>
    );

    /* ───────── 设置 ───────── */
    const books = listWorldBookOptions();
    const characters = loadCharacters();
    const settings = state.settings;
    const preview = characters[0] ? previewWorldBookScan(characters[0].id) : null;

    const settingsView = (
        <div style={{ paddingTop: 14 }}>
            <Card style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 10 }}>每月工资</div>
                <div style={{ display: "flex", gap: 10 }}>
                    <label style={{ flex: 1, fontSize: 11, color: C.ink3 }}>
                        金额
                        <input
                            value={String(state.salary.amount)}
                            onChange={e => {
                                const amount = Number(e.target.value.replace(/[^\d]/g, "")) || 0;
                                updateFinanceState(d => { d.salary.amount = amount; });
                                reload();
                            }}
                            inputMode="numeric"
                            style={{ display: "block", width: "100%", marginTop: 6, height: 36, borderRadius: 10, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }}
                        />
                    </label>
                    <label style={{ flex: 1, fontSize: 11, color: C.ink3 }}>
                        发薪日
                        <input
                            value={String(state.salary.dayOfMonth)}
                            onChange={e => {
                                const day = Math.min(28, Math.max(1, Number(e.target.value.replace(/[^\d]/g, "")) || 1));
                                updateFinanceState(d => { d.salary.dayOfMonth = day; });
                                reload();
                            }}
                            inputMode="numeric"
                            style={{ display: "block", width: "100%", marginTop: 6, height: 36, borderRadius: 10, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }}
                        />
                    </label>
                </div>
                <div style={{ marginTop: 8, fontSize: 10.5, color: C.ink3 }}>到日子会自动打进系统钱包，本月已发：{state.salary.lastPaidMonth || "未发"}</div>
            </Card>

            <Card style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 650 }}>读哪几本世界书</div>
                <div style={{ marginTop: 10, display: "flex", gap: 16, fontSize: 12, color: C.ink2 }}>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="radio" checked={settings.worldBookMode === "follow"} onChange={() => { updateFinanceState(d => { d.settings.worldBookMode = "follow"; }); reload(); }} />
                        跟随角色绑定
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="radio" checked={settings.worldBookMode === "custom"} onChange={() => { updateFinanceState(d => { d.settings.worldBookMode = "custom"; }); reload(); }} />
                        我来指定
                    </label>
                </div>
                <div style={{ marginTop: 10 }}>
                    {books.map(b => {
                        const checked = settings.worldBookMode === "custom" && settings.worldBookIds.includes(b.id);
                        return (
                            <label key={b.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", fontSize: 12, color: checked ? C.ink : C.ink2, borderTop: `1px solid rgba(255,255,255,.05)` }}>
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={settings.worldBookMode !== "custom"}
                                    onChange={() => {
                                        updateFinanceState(d => {
                                            const list = new Set(d.settings.worldBookIds);
                                            if (list.has(b.id)) list.delete(b.id); else list.add(b.id);
                                            d.settings.worldBookIds = Array.from(list);
                                        });
                                        reload();
                                    }}
                                />
                                <span style={{ flex: 1 }}>{b.name}</span>
                                <span style={{ fontSize: 10.5, color: C.ink3 }}>{b.entryCount} 条</span>
                            </label>
                        );
                    })}
                    {books.length === 0 && <div style={{ fontSize: 11.5, color: C.ink3 }}>还没建过世界书</div>}
                </div>
                {preview && (
                    <div style={{ marginTop: 8, fontSize: 10.5, color: C.ink3 }}>
                        预览（以第一位角色计）：命中 {preview.hitEntries} 条 · 约 {preview.chars} 字
                    </div>
                )}
            </Card>

            <Card style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 650 }}>逐角色指定</div>
                <div style={{ marginTop: 8, maxHeight: 210, overflow: "auto" }}>
                    {characters.map(ch => {
                        const own = settings.perCharacter[ch.id] || [];
                        return (
                            <div key={ch.id} style={{ padding: "8px 0", borderTop: `1px solid rgba(255,255,255,.05)` }}>
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                                    <span>{ch.name}</span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            updateFinanceState(d => {
                                                if (d.settings.perCharacter[ch.id]) delete d.settings.perCharacter[ch.id];
                                                else d.settings.perCharacter[ch.id] = [];
                                            });
                                            reload();
                                        }}
                                        style={{ border: "none", background: "transparent", color: C.ink3, fontSize: 10.5 }}
                                    >{own.length || settings.perCharacter[ch.id] ? "清除" : "自定义"}</button>
                                </div>
                                {Array.isArray(settings.perCharacter[ch.id]) && (
                                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                                        {books.map(b => {
                                            const on = (settings.perCharacter[ch.id] || []).includes(b.id);
                                            return (
                                                <button
                                                    key={b.id}
                                                    type="button"
                                                    onClick={() => {
                                                        updateFinanceState(d => {
                                                            const cur = new Set(d.settings.perCharacter[ch.id] || []);
                                                            if (cur.has(b.id)) cur.delete(b.id); else cur.add(b.id);
                                                            d.settings.perCharacter[ch.id] = Array.from(cur);
                                                        });
                                                        reload();
                                                    }}
                                                    style={{
                                                        fontSize: 10.5, padding: "4px 9px", borderRadius: 999,
                                                        border: `1px solid ${on ? "rgba(232,195,122,.35)" : C.hair}`,
                                                        background: on ? "rgba(232,195,122,.14)" : "transparent",
                                                        color: on ? "#e6cf9b" : C.ink2,
                                                    }}
                                                >{b.name}</button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </Card>

            <Card style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 650 }}>注入与记忆</div>
                <div style={{ marginTop: 10, display: "flex", gap: 14, fontSize: 12, color: C.ink2 }}>
                    {([["keyword", "关键词触发"], ["always", "每轮都注入"], ["off", "不注入"]] as [string, string][]).map(([k, label]) => (
                        <label key={k} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input type="radio" checked={settings.injectMode === k} onChange={() => { updateFinanceState(d => { d.settings.injectMode = k as typeof d.settings.injectMode; }); reload(); }} />
                            {label}
                        </label>
                    ))}
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 12, color: C.ink2 }}>
                    <input type="checkbox" checked={settings.l3ToMemory} onChange={() => { updateFinanceState(d => { d.settings.l3ToMemory = !d.settings.l3ToMemory; }); reload(); }} />
                    让角色记住公司近况（写进长期记忆）
                </label>
                <div style={{ marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <button type="button" onClick={runBootstrapAll}
                        style={{ height: 36, padding: "0 14px", borderRadius: 11, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, fontSize: 12 }}>
                        {busy === "bootstrap-all" ? "识别中…" : "重新识别全部"}
                    </button>
                    <button
                        type="button"
                        onClick={async () => {
                            const n = await clearFinanceMemories();
                            flash(`已清除 ${n} 条虚构剧情`);
                        }}
                        style={{ height: 36, padding: "0 14px", borderRadius: 11, border: "1px solid rgba(255,90,90,.3)", background: "rgba(255,90,90,.1)", color: "#ff9b94", fontSize: 12 }}
                    >清除全部虚构剧情</button>
                </div>
            </Card>

            <Card>
                <div style={{ fontSize: 13, fontWeight: 650 }}>手动补一家</div>
                <div style={{ marginTop: 6, fontSize: 11, color: C.ink3 }}>设定里没写生意的角色，可以在这里强行给一家。</div>
                <button type="button" onClick={() => setCreating(true)}
                    style={{ marginTop: 10, height: 36, padding: "0 14px", borderRadius: 11, border: "none", background: "rgba(255,255,255,.1)", color: C.ink, fontSize: 12 }}>新建</button>
            </Card>
            <div style={{ height: 30 }} />
        </div>
    );

    const body = showSettings
        ? settingsView
        : currentCompany
            ? companyView
            : tab === "overview"
                ? overview
                : tab === "stocks"
                    ? stocksView
                    : tab === "industry"
                        ? industryView
                        : ledgerView;

    return (
        <div style={{ position: "absolute", inset: 0, zIndex: 120, background: C.bg, color: C.ink, display: "flex", flexDirection: "column", overflow: "hidden", paddingTop: "var(--safe-area-top, 48px)", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
            <div style={{ position: "absolute", inset: 0, pointerEvents: "none", background: "radial-gradient(90% 55% at 50% 0%, rgba(232,195,122,.10), transparent 62%), radial-gradient(70% 40% at 100% 10%, rgba(255,91,82,.10), transparent 60%)" }} />
            {header}
            {!showSettings && !currentCompany && seg}
            <div style={{ position: "relative", flex: 1, overflowY: "auto", padding: "0 16px", paddingBottom: 84 }}>
                {body}
            </div>

            {toast && (
                <div style={{ position: "absolute", left: "50%", bottom: 42, transform: "translateX(-50%)", padding: "9px 16px", borderRadius: 999, background: "rgba(20,24,33,.94)", border: `1px solid ${C.hair}`, fontSize: 12, color: C.ink, whiteSpace: "nowrap" }}>
                    {toast}
                </div>
            )}

            {trade && (
                <Modal title={`${trade.side === "buy" ? "买入" : "卖出"} · ${state.stocks.find(s => s.ticker === trade.ticker)?.name || ""}`} onClose={() => setTrade(null)}>
                    <div style={{ fontSize: 11.5, color: C.ink2 }}>
                        现价 {state.stocks.find(s => s.ticker === trade.ticker)?.price.toFixed(2)} · 余额 {formatMoney(balance)}
                    </div>
                    <input
                        value={qty}
                        onChange={e => setQty(e.target.value.replace(/[^\d]/g, ""))}
                        inputMode="numeric"
                        style={{ width: "100%", marginTop: 10, height: 44, borderRadius: 12, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 12px", fontSize: 16 }}
                    />
                    <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                        {["100", "500", "1000"].map(n => (
                            <button key={n} type="button" onClick={() => setQty(n)} style={{ flex: 1, height: 32, borderRadius: 9, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.05)", color: C.ink2, fontSize: 11.5 }}>{n} 股</button>
                        ))}
                    </div>
                    <div style={{ marginTop: 12, fontSize: 12, color: C.ink2 }}>
                        预计金额 {formatMoney((Number(qty) || 0) * (state.stocks.find(s => s.ticker === trade.ticker)?.price || 0))}
                    </div>
                    <button type="button" onClick={doTrade}
                        style={{ marginTop: 14, width: "100%", height: 44, borderRadius: 13, border: "none", background: trade.side === "buy" ? "linear-gradient(180deg,#ff6a5f,#e8443a)" : `linear-gradient(180deg,${C.gold},#d9ae5c)`, color: trade.side === "buy" ? "#fff" : "#1a1408", fontSize: 14, fontWeight: 650 }}>
                        确认{trade.side === "buy" ? "买入" : "卖出"}
                    </button>
                </Modal>
            )}

            {investFor && (
                <Modal title={`增持 · ${investFor.name}`} onClose={() => setInvestFor(null)}>
                    <div style={{ fontSize: 11.5, color: C.ink2 }}>
                        估值 {formatWan(investFor.valuation)} · 当前持股 {(investFor.shareOfUser * 100).toFixed(1)}%
                    </div>
                    <input
                        value={investAmount}
                        onChange={e => setInvestAmount(e.target.value.replace(/[^\d]/g, ""))}
                        inputMode="numeric"
                        style={{ width: "100%", marginTop: 10, height: 44, borderRadius: 12, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 12px", fontSize: 16 }}
                    />
                    <div style={{ marginTop: 8, fontSize: 11.5, color: C.ink3 }}>
                        预计新增持股 {((Number(investAmount) || 0) / Math.max(1, investFor.valuation) * 100).toFixed(2)}%
                    </div>
                    <button type="button" onClick={doInvest}
                        style={{ marginTop: 14, width: "100%", height: 44, borderRadius: 13, border: "none", background: `linear-gradient(180deg,${C.gold},#d9ae5c)`, color: "#1a1408", fontSize: 14, fontWeight: 650 }}>
                        确认增持（从钱包扣款）
                    </button>
                </Modal>
            )}

            {creating && (
                <CreateCompanyModal
                    onClose={() => setCreating(false)}
                    onCreated={(name) => { setCreating(false); flash(`已创建 ${name}`); reload(); }}
                />
            )}
        </div>
    );
}

/* ───────── 子组件 ───────── */

function SectionTitle({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
    return (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "18px 4px 10px" }}>
            <div style={{ fontSize: 14.5, fontWeight: 650 }}>{title}</div>
            {action && (
                <button type="button" onClick={onAction} style={{ border: "none", background: "transparent", color: C.ink3, fontSize: 11.5 }}>{action}</button>
            )}
        </div>
    );
}

function Empty({ text }: { text: string }) {
    return <div style={{ padding: "18px 4px", fontSize: 11.5, color: C.ink3 }}>{text}</div>;
}

const TX_ICONS: Record<string, { text: string; bg: string; color: string }> = {
    工资: { text: "薪", bg: "rgba(255,69,58,.16)", color: "#ff8a7e" },
    股票: { text: "股", bg: "rgba(48,209,88,.14)", color: "#5ddf7f" },
    分红: { text: "红", bg: "rgba(232,195,122,.16)", color: "#e6cf9b" },
    股权: { text: "权", bg: "rgba(255,255,255,.08)", color: "#cfd8e6" },
    余额: { text: "余", bg: "rgba(255,255,255,.08)", color: "#cfd8e6" },
};

function TxRow({ title, subtitle, amount }: { title: string; subtitle: string; amount: number }) {
    const positive = amount > 0;
    const icon = TX_ICONS[subtitle.includes("工资") ? "工资" : ""] || null;
    const cat = Object.keys(TX_ICONS).find(k => subtitle.includes(k));
    const shown = icon || (cat ? TX_ICONS[cat] : TX_ICONS["余额"]);
    return (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", borderRadius: 18, background: "rgba(255,255,255,.038)", border: "1px solid rgba(255,255,255,.055)", marginBottom: 8 }}>
            <div style={{ width: 34, height: 34, borderRadius: 11, display: "grid", placeItems: "center", fontSize: 14, fontWeight: 700, background: shown.bg, color: shown.color }}>
                {shown.text}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 550, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</div>
                <div style={{ marginTop: 3, fontSize: 11, color: C.ink3 }}>{subtitle}</div>
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, color: positive ? C.up : C.down, fontVariantNumeric: "tabular-nums" }}>
                {positive ? "+" : ""}{Math.round(amount).toLocaleString("zh-CN")}
            </div>
        </div>
    );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
    return (
        <div style={{ position: "absolute", inset: 0, zIndex: 20, display: "flex", alignItems: "flex-end", justifyContent: "center", background: "rgba(4,6,10,.6)", backdropFilter: "blur(6px)" }} onClick={onClose}>
            <div
                onClick={e => e.stopPropagation()}
                style={{ width: "100%", maxWidth: 560, background: "#121722", borderRadius: "22px 22px 0 0", border: `1px solid ${C.hair}`, padding: "18px 18px 26px" }}
            >
                <div style={{ fontSize: 14.5, fontWeight: 650, marginBottom: 10 }}>{title}</div>
                {children}
            </div>
        </div>
    );
}

function CreateCompanyModal({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string) => void }) {
    const characters = loadCharacters();
    const [characterId, setCharacterId] = useState(characters[0]?.id || "");
    const [name, setName] = useState("");
    const [industry, setIndustry] = useState("");
    const [valuation, setValuation] = useState("12000000");
    const [mode, setMode] = useState<"manual" | "ai">("ai");
    const [busy, setBusy] = useState("");

    const runAi = async () => {
        if (!characterId) return;
        setBusy("ai");
        try {
            const res = await bootstrapCharacter(characterId, true);
            onCreated(res.company?.name || res.message);
        } finally {
            setBusy("");
        }
    };

    return (
        <Modal title="再入股一家" onClose={onClose}>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                {([["ai", "让 Copilot 识别"], ["manual", "我手动填"]] as [typeof mode, string][]).map(([k, label]) => (
                    <button key={k} type="button" onClick={() => setMode(k)}
                        style={{ flex: 1, height: 34, borderRadius: 10, fontSize: 12, border: `1px solid ${mode === k ? "rgba(232,195,122,.4)" : C.hair}`, background: mode === k ? "rgba(232,195,122,.14)" : "rgba(255,255,255,.05)", color: mode === k ? "#e6cf9b" : C.ink2 }}>
                        {label}
                    </button>
                ))}
            </div>
            <label style={{ fontSize: 11, color: C.ink3 }}>角色
                <select value={characterId} onChange={e => setCharacterId(e.target.value)}
                    style={{ display: "block", width: "100%", marginTop: 6, height: 40, borderRadius: 11, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }}>
                    {characters.map(c => <option key={c.id} value={c.id} style={{ color: "#111" }}>{c.name}</option>)}
                </select>
            </label>

            {mode === "manual" && (
                <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
                    <input value={name} onChange={e => setName(e.target.value)} placeholder="公司名"
                        style={{ height: 40, borderRadius: 11, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }} />
                    <input value={industry} onChange={e => setIndustry(e.target.value)} placeholder="行业（医养 / 科技 / 餐饮…）"
                        style={{ height: 40, borderRadius: 11, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }} />
                    <input value={valuation} onChange={e => setValuation(e.target.value.replace(/[^\d]/g, ""))} placeholder="估值（人民币）" inputMode="numeric"
                        style={{ height: 40, borderRadius: 11, border: `1px solid ${C.hair}`, background: "rgba(255,255,255,.06)", color: C.ink, padding: "0 10px", fontSize: 13 }} />
                </div>
            )}

            <button
                type="button"
                onClick={() => {
                    if (mode === "ai") { void runAi(); return; }
                    if (!name.trim()) return;
                    const ch = characters.find(c => c.id === characterId);
                    manualCreateCompany({
                        characterId,
                        name: name.trim(),
                        industry: industry.trim() || "综合",
                        valuation: Number(valuation) || 12000000,
                        characterName: ch?.name,
                    } as Parameters<typeof manualCreateCompany>[0]);
                    onCreated(name.trim());
                }}
                style={{ marginTop: 14, width: "100%", height: 44, borderRadius: 13, border: "none", background: `linear-gradient(180deg,${C.gold},#d9ae5c)`, color: "#1a1408", fontSize: 14, fontWeight: 650 }}
            >
                {busy === "ai" ? "识别中…" : mode === "ai" ? "开始识别" : "创建"}
            </button>
        </Modal>
    );
}

export default CopilotPanel;
