/**
 * 购物车代付 / 退还 / 主动层闸门
 *
 * 三个方向的账：
 * 1) 我替他结账        —— 在 checkphone 购物页完成（已上线）
 * 2) 他替我结账        —— 他翻我的购物车，挑几件付掉，订单落进「我的」订单列表
 * 3) 他拒收 / 退还     —— 我付过的单被退回，钱回到我的钱包
 *
 * 额度口径：他手机「资产」App 里的（流动 + 储蓄）× 5%，夹在 500–20000 之间。
 * 投资和信用额度不算可用钱。这些数字只进他的上下文，绝不上界面。
 */

import { loadPhoneSnapshot, savePhoneSnapshot } from "./checkphone-storage";
import type {
  CheckPhoneAssetsPayload,
  CheckPhoneShoppingCartItem,
  CheckPhoneShoppingPayload,
} from "./checkphone-config";
import { loadShoppingState, saveShoppingState } from "./shopping-storage";
import { buildShoppingShippingTimeline } from "./shopping-payment-request";
import type { ShoppingCartItem, ShoppingOrder } from "./shopping-types";
import { creditWalletBalance } from "./wallet-storage";

const LEDGER_PREFIX = "ai_phone_cart_ledger_";
const PROACTIVE_PREFIX = "ai_phone_cart_proactive_";

const DEFAULT_BUDGET = 3000;
const BUDGET_RATIO = 0.05;
const BUDGET_FLOOR = 500;
const BUDGET_CEIL = 20000;

export type CartLedger = {
  monthKey: string;
  spent: number;
  times: number;
  proactiveSeen: number;
  proactiveTurns: number;
  updatedAt: string;
};

export type CharacterBudget = {
  budget: number;
  spent: number;
  remaining: number;
  hasSnapshot: boolean;
};

function currentMonthKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function readJson<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存不下就算了，不影响主流程
  }
}

export function loadCartLedger(characterId: string): CartLedger {
  const key = `${LEDGER_PREFIX}${characterId}`;
  const monthKey = currentMonthKey();
  const cached = readJson<CartLedger>(key);
  if (!cached || cached.monthKey !== monthKey) {
    const fresh: CartLedger = {
      monthKey,
      spent: 0,
      times: 0,
      proactiveSeen: cached?.proactiveSeen ?? 0,
      proactiveTurns: cached?.proactiveTurns ?? 0,
      updatedAt: new Date().toISOString(),
    };
    writeJson(key, fresh);
    return fresh;
  }
  return cached;
}

function saveCartLedger(characterId: string, ledger: CartLedger) {
  writeJson(`${LEDGER_PREFIX}${characterId}`, { ...ledger, updatedAt: new Date().toISOString() });
}

/** 金额字符串 → 数字（只认人民币口径，"¥229" / "1,299" / "1.2万"） */
export function parsePriceLabel(label?: string): number {
  const text = String(label ?? "")
    .replace(/[,，\s]/g, "")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  const match = text.match(/(\d+(?:\.\d+)?)(亿|万|千|[kKwW])?/);
  if (!match) return 0;
  let value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  const unit = match[2] ?? "";
  if (unit === "亿") value *= 1e8;
  else if (unit === "万" || /[wW]/u.test(unit)) value *= 1e4;
  else if (unit === "千" || /[kK]/u.test(unit)) value *= 1e3;
  return Math.round(value * 100) / 100;
}

/** 他手上有多少钱可用：读他手机资产快照，算不出来的账户直接跳过 */
export async function computeCharacterBudget(characterId: string): Promise<CharacterBudget> {
  const snapshot = await loadPhoneSnapshot<CheckPhoneAssetsPayload>(characterId, "assets");
  const ledger = loadCartLedger(characterId);
  const payload = snapshot?.payload ?? null;

  let usable = 0;
  let counted = 0;
  if (payload?.accounts?.length) {
    for (const account of payload.accounts) {
      if (account.kind === "credit" || account.kind === "investment") continue;
      const value = parsePriceLabel(account.balance);
      if (value > 0) {
        usable += value;
        counted += 1;
      }
    }
  }

  const rawBudget = counted > 0 ? usable * BUDGET_RATIO : DEFAULT_BUDGET;
  const budget = Math.max(BUDGET_FLOOR, Math.min(BUDGET_CEIL, Math.round(rawBudget)));
  const spent = ledger.spent;
  return {
    budget,
    spent,
    remaining: Math.max(0, budget - spent),
    hasSnapshot: counted > 0,
  };
}

function pickItemCount(): number {
  const roll = Math.random();
  if (roll < 0.7) return 1;
  if (roll < 0.95) return 2;
  return 3;
}

/** 从他视角挑件：随 1–3 件，装不下就少挑；一件都装不下时兜底挑最便宜的那件 */
export function pickCharacterCartItems(items: ShoppingCartItem[], remaining: number): ShoppingCartItem[] {
  if (items.length === 0) return [];
  const wantCount = pickItemCount();
  const pool = [...items].sort(() => Math.random() - 0.5);
  const picked: ShoppingCartItem[] = [];
  let sum = 0;

  for (const item of pool) {
    if (picked.length >= wantCount) break;
    const price = parsePriceLabel(item.priceLabel);
    if (sum + price <= remaining) {
      picked.push(item);
      sum += price;
    }
  }

  if (picked.length === 0) {
    const cheapest = [...items].sort(
      (a, b) => parsePriceLabel(a.priceLabel) - parsePriceLabel(b.priceLabel),
    )[0];
    return cheapest ? [cheapest] : [];
  }
  return picked;
}

function toOrderItem(item: ShoppingCartItem | ShoppingCartItem[]): ShoppingOrder["items"][number] {
  const single = Array.isArray(item) ? item[0] : item;
  return {
    id: single.id,
    title: single.title,
    merchantLabel: single.merchantLabel,
    priceLabel: single.priceLabel,
    quantityLabel: single.quantityLabel ?? "1 件",
    subtitle: single.subtitle,
    detail: single.detail,
    previewIcon: single.previewIcon,
    tone: single.tone,
  };
}

function generateOrderId(): string {
  const rand = Math.random().toString(36).slice(2, 6);
  return `cp_order_${Date.now()}_${rand}`;
}

function formatMoney(value: number): string {
  const formatter = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `¥${formatter.format(value)}`;
}

export type CharacterCartCheckoutResult =
  | {
      ok: true;
      order: ShoppingOrder;
      pickedItems: ShoppingCartItem[];
      total: number;
      totalLabel: string;
      attempt: number;
      remainingLabel: string;
    }
  | { ok: false; reason: "empty_cart" | "no_budget" | "no_items_fit" };

/**
 * 他替我结账：从我的购物车里挑几件，落一张「他代付」的订单。
 * 订单进「我的」订单列表（我的购物 App 可见），并从我的购物车移除已付商品。
 */
export async function characterCheckoutUserCart(input: {
  characterId: string;
  characterName: string;
}): Promise<CharacterCartCheckoutResult> {
  const { characterId, characterName } = input;
  const state = loadShoppingState();
  const cartItems = state.cartItems ?? [];
  if (cartItems.length === 0) return { ok: false, reason: "empty_cart" };

  const budget = await computeCharacterBudget(characterId);
  if (budget.remaining <= 0) return { ok: false, reason: "no_budget" };

  const picked = pickCharacterCartItems(cartItems, budget.remaining);
  if (picked.length === 0) return { ok: false, reason: "no_items_fit" };

  const total = picked.reduce((sum, item) => sum + parsePriceLabel(item.priceLabel), 0);
  if (total > budget.remaining) return { ok: false, reason: "no_budget" };

  const now = new Date();
  const orderId = generateOrderId();
  const ledger = loadCartLedger(characterId);

  const order: ShoppingOrder = {
    id: orderId,
    statusLabel: "待发货",
    timeLabel: now.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
    totalLabel: formatMoney(total),
    merchantLabel: picked[0]?.merchantLabel ?? "商城",
    summary: picked.map((item) => item.title).join(" · "),
    note: `${characterName}替你付了`,
    items: picked.map((item) => toOrderItem(item)),
    shippingTimeline: buildShoppingShippingTimeline(orderId, now, state.settings),
    paidAt: now.toISOString(),
    paymentStatus: "paid_by_character",
    paymentCardLabel: `${characterName}代付`,
    payerCharacterId: characterId,
    payerCharacterName: characterName,
    characterPaidAt: now.toISOString(),
  };

  const pickedIds = new Set(picked.map((item) => item.id));
  const nextState = {
    ...state,
    cartItems: cartItems.filter((item) => !pickedIds.has(item.id)),
    orders: [order, ...(state.orders ?? [])],
    updatedAt: now.toISOString(),
  };
  saveShoppingState(nextState);

  const nextLedger: CartLedger = {
    ...ledger,
    spent: ledger.spent + total,
    times: ledger.times + 1,
  };
  saveCartLedger(characterId, nextLedger);

  return {
    ok: true,
    order,
    pickedItems: picked,
    total,
    totalLabel: formatMoney(total),
    attempt: nextLedger.times,
    remainingLabel: formatMoney(Math.max(0, budget.remaining - total)),
  };
}

/** 拒收 / 退还：把我付过的订单退回，钱回我的钱包余额 */
export function refundUserPaidOrder(order: ShoppingOrder): { ok: boolean; order: ShoppingOrder; amount: number } {
  const state = loadShoppingState();
  if (!state.orders?.length) return { ok: false, order, amount: 0 };

  const target = state.orders.find((item) => item.id === order.id);
  if (!target || target.paymentStatus === "refunded") {
    return { ok: false, order: target ?? order, amount: 0 };
  }

  const amount = parsePriceLabel(target.totalLabel);
  const now = new Date().toISOString();
  const nextOrder: ShoppingOrder = {
    ...target,
    statusLabel: "已退回",
    note: "对方退回了这笔钱",
    paymentStatus: "refunded",
  };

  saveShoppingState({
    ...state,
    orders: state.orders.map((item) => (item.id === target.id ? nextOrder : item)),
    updatedAt: now,
  });

  if (amount > 0) {
    try {
      creditWalletBalance(amount, "退款到账", `${target.summary || "订单"} 已退回`, "退款");
    } catch {
      // 钱包写失败不影响订单状态
    }
  }

  return { ok: true, order: nextOrder, amount };
}

/**
 * 主动层闸门：每 3 次主动消息，最多放行 1 次让他「看到」我的购物车。
 * 返回 true 表示这次可以让他看见。
 */
export function shouldOfferCartToProactive(characterId: string): boolean {
  const ledger = loadCartLedger(characterId);
  const turns = ledger.proactiveTurns + 1;
  const allow = turns % 3 === 1;
  saveCartLedger(characterId, {
    ...ledger,
    proactiveTurns: turns,
    proactiveSeen: allow ? ledger.proactiveSeen + 1 : ledger.proactiveSeen,
  });
  return allow;
}

/** 给我的购物车做一份「他眼里的清单」文本，喂给 prompt 用 */
export function describeUserCartForPrompt(limit = 4): string {
  const state = loadShoppingState();
  const items = (state.cartItems ?? []).slice(0, limit);
  if (items.length === 0) return "";
  const lines = items.map(
    (item, index) =>
      `${index + 1}. ${item.title}（${item.priceLabel}${item.quantityLabel ? `，${item.quantityLabel}` : ""}）`,
  );
  return `她购物车里现在有 ${state.cartItems.length} 件东西：\n${lines.join("\n")}`;
}

/** 他这笔钱花掉后，自己账上的说法（只进上下文） */
export async function describeCharacterBudgetForPrompt(characterId: string): Promise<string> {
  const budget = await computeCharacterBudget(characterId);
  return `他这个月可自由支配的额度约 ${formatMoney(budget.budget)}，已用 ${formatMoney(budget.spent)}，还剩 ${formatMoney(budget.remaining)}。`;
}

/** 我在他手机上替他付过的单，被他退回来 */
export async function refundUserPaidCharacterOrder(characterId: string): Promise<{ ok: boolean; amount: number; summary: string }> {
  const snapshot = await loadPhoneSnapshot<CheckPhoneShoppingPayload>(characterId, "shopping");
  const payload = snapshot?.payload ?? null;
  if (!snapshot || !payload?.orders?.length) return { ok: false, amount: 0, summary: "" };

  const target = [...payload.orders]
    .reverse()
    .find((order) => order.paymentStatus === "paid_by_user" || order.paymentStatus === "paid_by_character");
  if (!target) return { ok: false, amount: 0, summary: "" };

  const amount = parsePriceLabel(target.totalLabel);
  const nextOrders = payload.orders.map((order) =>
    order.id === target.id
      ? { ...order, statusLabel: "已退回", note: "这笔钱退回去了", paymentStatus: "refunded" as const }
      : order,
  );
  await savePhoneSnapshot({ ...snapshot, payload: { ...payload, orders: nextOrders }, updatedAt: new Date().toISOString() });

  if (amount > 0) {
    try {
      creditWalletBalance(amount, "退款到账", `${target.summary || "订单"} 已退回`, "退款");
    } catch {
      // 钱包写失败不影响订单状态
    }
  }
  return { ok: true, amount, summary: target.summary || "" };
}

export function isCartEmpty(): boolean {
  const state = loadShoppingState();
  return (state.cartItems ?? []).length === 0;
}

/** 塞进聊天提示词的动作说明（只在私聊里生效） */
export function buildCartActionPromptFragment(): string {
  return [
    "## 购物车相关动作（可选，很少用）",
    "- `[替我结账]`：趁她不注意，翻她的购物车，挑一两件替她付掉。",
    "  触发条件必须同时满足：你们关系足够近；你手头确实有余钱；你此刻心情不错，或者想补偿她、想压她一头。",
    "  多数时候你只是嘴上提一句（“你购物车那东西别买了”），不要每轮都动手。一个月动手一两次就到顶了。",
    "  用了这个标签就不要在正文里写金额、余额、第几次、占多少额度这类信息，系统卡片会自己出现。",
    "- `[退还代付]`：你把之前替她付的钱退回去。适用于她越界、你不高兴、或她硬塞给你。",
    "  同样不要解释流程，正文只说人话。",
  ].join("\n");
}

export type { ShoppingCartItem, ShoppingOrder };
