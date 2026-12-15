"use client";

import { useEffect, useMemo, useState } from "react";
import { useCheckPhoneRefresh } from "@/lib/checkphone-refresh-tracker";
import { ChevronLeft, Heart, RefreshCw, Search, ShoppingBag, Store, Trash2, Truck, ShoppingCart, Home, User, Star, Plus, type LucideIcon } from "lucide-react";
import { CheckPhoneBilingualText, normalizeCheckPhoneText } from "@/components/checkphone/checkphone-bilingual-text";
import { CheckPhoneDebugErrorCard } from "@/components/checkphone/checkphone-debug-error-card";
import { ConfirmDialog } from "@/components/ui";
import type { Character } from "@/lib/character-types";
import type {
  CheckPhoneShoppingCartItem,
  CheckPhoneShoppingOrder,
  CheckPhoneShoppingOrderItem,
  CheckPhoneShoppingPayload,
  CheckPhoneShoppingProduct,
  CheckPhoneShoppingTone,
  CheckPhoneSnapshot,
} from "@/lib/checkphone-config";
import { generateCheckPhoneShopping } from "@/lib/checkphone-engine";
import { clearPhoneSnapshot, loadPhoneSnapshot, savePhoneSnapshot } from "@/lib/checkphone-storage";
import { splitBilingualText } from "@/lib/bilingual-text";
import { createOrGetSession, pushChatMessage } from "@/lib/chat-storage";
import { buildShoppingShippingTimeline } from "@/lib/shopping-payment-request";
import { loadWalletState, payWithWalletBalance, payWithWalletCard } from "@/lib/wallet-storage";
import { saveMemoryEntry } from "@/lib/memory-storage";

type CheckPhoneShoppingPageProps = {
  character: Character;
  onBack: () => void;
};

type ShoppingTabId = "home" | "saved" | "cart" | "orders" | "account";

type ShoppingProductDetail = {
  title: string;
  merchantLabel: string;
  priceLabel: string;
  tagLabel: string;
  detailLabel: string;
  subtitle: string;
  detail: string;
  previewIcon: string;
  tone: CheckPhoneShoppingTone;
  quantityLabel?: string;
};

type ShoppingTranslationPreview = {
  original: string;
  translated: string;
};

function escapeShoppingHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildShoppingReceiptCard(input: {
  orderId: string;
  paidAtLabel: string;
  merchantLabel: string;
  items: Array<{ title: string; quantityLabel: string; priceLabel: string }>;
  orderAmount: string;
  discount: string;
  totalPayment: string;
  characterName: string;
}): { html: string; height: number } {
  const ink = "rgba(14,18,24,";
  const shown = input.items.slice(0, 5);
  const restCount = input.items.length - shown.length;
  const rows = shown
    .map(
      (item) =>
        '<div class="it"><span class="nm">' +
        escapeShoppingHtml(item.title) +
        '</span><span class="qt">' +
        escapeShoppingHtml(item.quantityLabel) +
        '</span><span class="pr">' +
        escapeShoppingHtml(item.priceLabel) +
        "</span></div>",
    )
    .join("");
  const more =
    restCount > 0
      ? `<div class="it more"><span class="nm">等 ${input.items.length} 件商品</span></div>`
      : "";
  const height = Math.min(340, 138 + shown.length * 21 + (restCount > 0 ? 18 : 0));
  const html =
    "<style>" +
    "*{box-sizing:border-box}html,body{margin:0;padding:0;background:transparent;overflow:hidden}" +
    '.rc{height:100%;display:flex;flex-direction:column;padding:12px 14px 11px;font-family:-apple-system,"SF Pro Text","PingFang SC",system-ui,sans-serif;color:#0e1218}' +
    ".hd{display:flex;align-items:center;gap:7px}" +
    ".ico{width:18px;height:18px;border-radius:6px;background:linear-gradient(160deg,#ff8a3d,#e2571a);display:flex;align-items:center;justify-content:center;flex:0 0 auto}" +
    ".ico svg{width:11px;height:11px;fill:#fff;opacity:.95}" +
    `.brand{font-size:10.5px;letter-spacing:.3px;color:${ink}.5)}.brand b{color:${ink}.82);font-weight:600}` +
    ".st{margin-left:auto;font-size:9.5px;padding:2px 7px;border-radius:20px;background:rgba(255,120,40,.14);color:#c2410c;font-weight:600;letter-spacing:.2px}" +
    `.mt{margin-top:8px;font-size:10.5px;color:${ink}.45);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
    ".list{margin-top:7px;display:flex;flex-direction:column;gap:1px}" +
    ".it{display:flex;align-items:baseline;gap:6px;font-size:11.5px;line-height:1.55}" +
    `.nm{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${ink}.78)}` +
    `.qt{flex:0 0 auto;font-size:10px;color:${ink}.38)}` +
    `.pr{flex:0 0 auto;font-variant-numeric:tabular-nums;color:${ink}.7)}` +
    `.more .nm{color:${ink}.4);font-size:10.5px}` +
    `.dv{margin:8px 0 7px;border-top:1px dashed ${ink}.16)}` +
    `.sm{display:flex;justify-content:space-between;font-size:10.5px;color:${ink}.45);line-height:1.6}` +
    ".tt{display:flex;justify-content:space-between;align-items:baseline;margin-top:4px;font-size:13px;font-weight:600;letter-spacing:-.1px}" +
    ".tt b{font-variant-numeric:tabular-nums}" +
    `.ft{margin-top:auto;padding-top:8px;border-top:.5px solid ${ink}.1);display:flex;justify-content:space-between;gap:8px;font-size:9.5px;color:${ink}.38)}` +
    ".ft span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    "</style>" +
    '<div class="rc"><div class="hd"><span class="ico"><svg viewBox="0 0 24 24"><path d="M7 4h10a1 1 0 0 1 1 1v15l-2-1.2-2 1.2-2-1.2-2 1.2-2-1.2L7 20V5a1 1 0 0 1 1-1zm2 4v1.6h6V8H9zm0 3.4v1.6h6v-1.6H9z"/></svg></span>' +
    '<span class="brand"><b>Shopping</b> · 代付小票</span><span class="st">已付款</span></div>' +
    `<div class="mt">${escapeShoppingHtml(input.merchantLabel)} · ${escapeShoppingHtml(input.paidAtLabel)}</div>` +
    `<div class="list">${rows}${more}</div>` +
    '<div class="dv"></div>' +
    `<div class="sm"><span>商品合计</span><span>${escapeShoppingHtml(input.orderAmount)}</span></div>` +
    `<div class="sm"><span>优惠</span><span>${input.discount ? "-" + escapeShoppingHtml(input.discount) : "—"}</span></div>` +
    `<div class="tt"><span>实付</span><b>${escapeShoppingHtml(input.totalPayment)}</b></div>` +
    `<div class="ft"><span>${escapeShoppingHtml(input.orderId)}</span><span>由我付 · ${escapeShoppingHtml(input.characterName)}收</span></div>` +
    "</div>";
  return { html, height };
}

const SHOPPING_TABS: Array<{ id: ShoppingTabId; label: string; icon: LucideIcon }> = [
  { id: "home", label: "Home", icon: Home },
  { id: "orders", label: "Orders", icon: Truck },
  { id: "cart", label: "Cart", icon: ShoppingCart },
  { id: "account", label: "Favorites", icon: Heart },
];

function ShoppingPreview({
  icon,
  tone,
  large = false,
}: {
  icon: string;
  tone: CheckPhoneShoppingTone;
  large?: boolean;
}) {
  return (
    <div className={`cp-shopping-thumb cp-shopping-thumb--${tone} ${large ? "cp-shopping-thumb--large" : ""}`}>
      <span className={`cp-shopping-preview-icon ${large ? "cp-shopping-preview-icon--large" : ""}`}>{icon}</span>
    </div>
  );
}

function toProductDetail(
  item: CheckPhoneShoppingProduct | CheckPhoneShoppingCartItem | CheckPhoneShoppingOrderItem,
  defaults?: { tagLabel?: string; quantityLabel?: string; detailLabel?: string },
): ShoppingProductDetail {
  return {
    title: item.title,
    merchantLabel: item.merchantLabel,
    priceLabel: item.priceLabel,
    tagLabel: "tagLabel" in item ? item.tagLabel : defaults?.tagLabel ?? "商品",
    detailLabel: defaults?.detailLabel ?? "Description",
    subtitle: item.subtitle,
    detail: item.detail,
    previewIcon: item.previewIcon,
    tone: item.tone,
    quantityLabel: "quantityLabel" in item ? item.quantityLabel : defaults?.quantityLabel,
  };
}

function parseShoppingAmount(label: string): number {
  const match = label.replace(/[¥￥元,\s]/g, "").match(/-?\d+(?:\.\d+)?/);
  const amount = match ? Number(match[0]) : 0;
  return Number.isFinite(amount) ? amount : 0;
}

function parseShoppingQuantity(label?: string): number {
  const match = label?.match(/\d+/);
  const quantity = match ? Number(match[0]) : 1;
  return Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity) : 1;
}

function formatShoppingAmount(amount: number): string {
  const safeAmount = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `¥${Number.isInteger(safeAmount) ? safeAmount : safeAmount.toFixed(2).replace(/\.00$/, "")}`;
}

function getStableShoppingHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function calculateShoppingDiscount(items: CheckPhoneShoppingCartItem[], orderAmount: number): number {
  if (items.length === 0 || orderAmount <= 0) return 0;
  const seed = items.map((item) => `${item.id}:${item.priceLabel}:${item.quantityLabel}`).join("|");
  const rate = 0.05 + (getStableShoppingHash(seed) % 16) / 100;
  return Math.floor(orderAmount * rate * 100) / 100;
}

function getShoppingRating(product: ShoppingProductDetail): string {
  const seed = `${product.title}:${product.merchantLabel}:${product.priceLabel}`;
  return (4.5 + (getStableShoppingHash(seed) % 6) / 10).toFixed(1);
}

export function CheckPhoneShoppingPage({ character, onBack }: CheckPhoneShoppingPageProps) {
  const [snapshot, setSnapshot] = useState<CheckPhoneSnapshot<CheckPhoneShoppingPayload> | null>(null);
  const [selectedTab, setSelectedTab] = useState<ShoppingTabId>("home");
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<ShoppingProductDetail | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useCheckPhoneRefresh(character.id, "shopping", setSnapshot);
  const [error, setError] = useState<string | null>(null);
  const [debugRawOutput, setDebugRawOutput] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [translationPreview, setTranslationPreview] = useState<ShoppingTranslationPreview | null>(null);
  const [deselectedCartIds, setDeselectedCartIds] = useState<string[]>([]);
  const [paying, setPaying] = useState(false);
  const [checkoutMessage, setCheckoutMessage] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    setDebugRawOutput(null);
    setSnapshot(null);
    setSelectedTab("home");
    setSelectedOrderId(null);
    setSelectedProduct(null);
    setTranslationPreview(null);
    (async () => {
      const cached = await loadPhoneSnapshot<CheckPhoneShoppingPayload>(character.id, "shopping");
      if (cancelled) return;
      setSnapshot(cached);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [character.id]);

  async function handleRefresh() {
    if (loading) return;
    setLoading(true);
    setError(null);
    setDebugRawOutput(null);
    const {
      payload,
      summary,
      error: nextError,
      rawOutput,
    } = await generateCheckPhoneShopping(
      character.id,
      snapshot?.payload ?? null,
      snapshot?.updatedAt,
    );
    if (payload) {
      const keptOrders = (snapshot?.payload?.orders ?? []).filter(
        (order) => order.paymentStatus === "paid_by_user",
      );
      if (keptOrders.length > 0) {
        const knownIds = new Set(payload.orders.map((order) => order.id));
        payload.orders = [
          ...keptOrders.filter((order) => !knownIds.has(order.id)),
          ...payload.orders,
        ].slice(0, 24);
      }
      const now = new Date().toISOString();
      const nextSnapshot: CheckPhoneSnapshot<CheckPhoneShoppingPayload> = {
        id: `${character.id}:shopping`,
        characterId: character.id,
        appId: "shopping",
        generatedAt: snapshot?.generatedAt ?? now,
        updatedAt: now,
        summary,
        payload,
      };
      await savePhoneSnapshot(nextSnapshot);
      setSnapshot(nextSnapshot);
      setSelectedOrderId(null);
      setSelectedProduct(null);
      setTranslationPreview(null);
    }
    setError(nextError ?? null);
    setDebugRawOutput(rawOutput ?? null);
    setLoading(false);
    setLoaded(true);
  }

  function toggleCartSelection(itemId: string) {
    setCheckoutError(null);
    setCheckoutMessage(null);
    setDeselectedCartIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
  }

  async function handleCheckout() {
    if (paying || !snapshot) return;
    const current = snapshot.payload;
    const items = current.cartItems.filter((item) => !deselectedCartIds.includes(item.id));
    if (items.length === 0) return;
    const orderAmount = items.reduce(
      (sum, item) => sum + parseShoppingAmount(item.priceLabel) * parseShoppingQuantity(item.quantityLabel),
      0,
    );
    const discount = calculateShoppingDiscount(items, orderAmount);
    const totalPayment = Math.max(0, orderAmount - discount);
    if (totalPayment <= 0) return;
    setPaying(true);
    setCheckoutError(null);
    setCheckoutMessage(null);
    const now = new Date();
    const orderId = `cp_order_${now.getTime()}_${Math.random().toString(36).slice(2, 6)}`;
    const merchantLabel =
      items.length === 1 ? items[0].merchantLabel : `${items[0].merchantLabel} 等 ${items.length} 件`;
    const paymentTitle = `替${character.name}结账`;
    const paymentDetail = items.map((item) => `${item.title} ${item.quantityLabel}`).join("、").slice(0, 380);
    const wallet = loadWalletState();
    let payment = payWithWalletBalance({
      amount: totalPayment,
      title: paymentTitle,
      detail: paymentDetail,
      category: "购物",
      relatedOrderId: orderId,
    });
    if (!payment.ok) {
      const fallbackCardId = wallet.defaultCardId || wallet.cards[0]?.id || "";
      if (fallbackCardId) {
        payment = payWithWalletCard({
          cardId: fallbackCardId,
          amount: totalPayment,
          title: paymentTitle,
          detail: paymentDetail,
          category: "购物",
          relatedOrderId: orderId,
        });
      }
    }
    if (!payment.ok) {
      setCheckoutError(payment.error || "付款失败，先去钱包里补点余额。");
      setPaying(false);
      return;
    }
    const pad = (value: number) => String(value).padStart(2, "0");
    const order: CheckPhoneShoppingOrder = {
      id: orderId,
      statusLabel: "待发货",
      timeLabel: `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
      totalLabel: formatShoppingAmount(totalPayment),
      merchantLabel,
      summary: items.map((item) => `${item.title} ${item.quantityLabel}`).join(" / "),
      note: "由我代付",
      items: items.map((item) => ({
        id: item.id,
        title: item.title,
        merchantLabel: item.merchantLabel,
        priceLabel: item.priceLabel,
        quantityLabel: item.quantityLabel,
        subtitle: item.subtitle,
        detail: item.detail,
        previewIcon: item.previewIcon,
        tone: item.tone,
      })),
      shippingTimeline: buildShoppingShippingTimeline(orderId, now, {
        refreshPrompt: "",
        searchPrompt: "",
        deliveryMinMinutes: 90,
        deliveryMaxMinutes: 240,
      }),
      paymentStatus: "paid_by_user",
      paymentCardLabel: payment.transaction?.accountType === "card" ? "我的银行卡" : "我的钱包",
      paymentTransactionId: payment.transaction?.id,
      paidAt: now.toISOString(),
    };
    const nextPayload: CheckPhoneShoppingPayload = {
      ...current,
      cartItems: current.cartItems.filter((item) => !items.some((picked) => picked.id === item.id)),
      orders: [order, ...current.orders].slice(0, 24),
    };
    const stamp = new Date().toISOString();
    const nextSnapshot: CheckPhoneSnapshot<CheckPhoneShoppingPayload> = {
      id: `${character.id}:shopping`,
      characterId: character.id,
      appId: "shopping",
      generatedAt: snapshot.generatedAt ?? stamp,
      updatedAt: stamp,
      summary: snapshot.summary,
      payload: nextPayload,
    };
    await savePhoneSnapshot(nextSnapshot);
    setSnapshot(nextSnapshot);
    setDeselectedCartIds([]);
    setSelectedProduct(null);
    setSelectedTab("orders");
    setSelectedOrderId(orderId);
    setCheckoutMessage(`已结账 ${formatShoppingAmount(totalPayment)}，订单已写进 TA 手机的 Orders。`);
    const itemsHistory = items
      .map((item) => `${item.title} ${item.quantityLabel} ${item.priceLabel}`)
      .join("、");
    const historyText = `[我替${character.name}结清了购物车：${itemsHistory}；实付 ${formatShoppingAmount(totalPayment)}${discount > 0 ? `，已优惠 ${formatShoppingAmount(discount)}` : ""}；订单 ${orderId}]`;
    const receipt = buildShoppingReceiptCard({
      orderId,
      paidAtLabel: order.timeLabel,
      merchantLabel,
      items,
      orderAmount: formatShoppingAmount(orderAmount),
      discount: discount > 0 ? formatShoppingAmount(discount) : "",
      totalPayment: formatShoppingAmount(totalPayment),
      characterName: character.name,
    });
    try {
      const session = createOrGetSession(character.id);
      pushChatMessage({
        sessionId: session.id,
        role: "user",
        content: historyText,
        status: "sent",
        origin: "custom_app",
        mediaType: "app_card",
        mediaData: {
          appName: "Shopping",
          appCardTitle: "购物车已结清",
          appCardBody: itemsHistory,
          appCardSummary: `替${character.name}结账 ${formatShoppingAmount(totalPayment)}`,
          appCardLayout: {
            appLabel: "Shopping · 代付小票",
            title: "购物车已结清",
            subtitle: merchantLabel,
            body: itemsHistory,
            height: receipt.height,
            glass: true,
            openDisabled: true,
            html: receipt.html,
          },
          appHistoryText: historyText,
          appHistoryRole: "user",
        },
      });
    } catch {
      /* 聊天侧失败不影响结账结果 */
    }
    try {
      await saveMemoryEntry({
        id: `mem_cart_${orderId}`,
        characterId: character.id,
        sourceApp: "shopping",
        type: "long_term",
        content: `我替${character.name}结清了他的购物车：${items
          .map((item) => `${item.title} ${item.quantityLabel}`)
          .join("、")}，共 ${formatShoppingAmount(totalPayment)}（订单 ${orderId}）。`,
        importance: 0.55,
        createdAt: stamp,
        updatedAt: stamp,
        metadata: { orderId, total: totalPayment, app: "checkphone-shopping" },
      });
    } catch {
      /* 记忆写入失败不阻塞 */
    }
    setPaying(false);
  }

  async function handleClear() {
    if (loading) return;
    await clearPhoneSnapshot(character.id, "shopping");
    setSnapshot(null);
    setSelectedTab("home");
    setSelectedOrderId(null);
    setSelectedProduct(null);
    setTranslationPreview(null);
    setError(null);
    setDebugRawOutput(null);
    setLoaded(true);
    setConfirmClearOpen(false);
  }

  const payload = snapshot?.payload ?? null;
  const activeOrder = useMemo(
    () => payload?.orders.find((order) => order.id === selectedOrderId) ?? null,
    [payload, selectedOrderId],
  );
  const cartSelection = useMemo(() => {
    const items = payload?.cartItems ?? [];
    return items.filter((item) => !deselectedCartIds.includes(item.id));
  }, [payload?.cartItems, deselectedCartIds]);
  const cartTotals = useMemo(() => {
    const cartItems = cartSelection;
    const orderAmount = cartItems.reduce(
      (sum, item) => sum + parseShoppingAmount(item.priceLabel) * parseShoppingQuantity(item.quantityLabel),
      0,
    );
    const discount = calculateShoppingDiscount(cartItems, orderAmount);
    return {
      orderAmount,
      discount,
      totalPayment: Math.max(0, orderAmount - discount),
    };
  }, [cartSelection]);

  const subtitle = selectedProduct
    ? selectedProduct.tagLabel
    : activeOrder
      ? activeOrder.statusLabel
      : payload?.headerSubtitle || "最近的订单与心动";

  const backAction = selectedProduct
    ? () => {
        setTranslationPreview(null);
        setSelectedProduct(null);
      }
    : activeOrder
      ? () => {
          setTranslationPreview(null);
          setSelectedOrderId(null);
        }
      : onBack;

  function renderShoppingCardText(text: string) {
    const normalized = normalizeCheckPhoneText(text);
    const bilingual = splitBilingualText(normalized);

    if (!bilingual) {
      return <span className="cp-shopping-card-title-original">{normalized}</span>;
    }

    const openTranslation = () => setTranslationPreview(bilingual);

    return (
      <span className="cp-shopping-card-title-line">
        <span className="cp-shopping-card-title-original">{bilingual.original}</span>
        <span
          className="cp-shopping-card-title-translate"
          role="button"
          tabIndex={0}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openTranslation();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            openTranslation();
          }}
        >
          中文
        </span>
      </span>
    );
  }

  return (
    <div className="cp-shopping-module" style={{ background: "#f8f9fa", fontFamily: "sans-serif" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "var(--cp-appbar-safe-top) 24px 16px" }}>
        {!selectedProduct && !activeOrder && selectedTab === "home" ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <button type="button" onClick={backAction} style={{ width: "40px", height: "40px", borderRadius: "50%", border: "1px solid #eaeaea", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", color: "#333" }}>
                <ChevronLeft size={22} strokeWidth={2.5} />
              </button>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#888" }}>Welcome Back 👋</span>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <button type="button" onClick={handleRefresh} style={{ position: "relative", width: "40px", height: "40px", borderRadius: "50%", border: "1px solid #eaeaea", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", color: "#333" }}>
                <RefreshCw size={18} strokeWidth={2.5} className={loading ? "cp-spin" : ""} />
              </button>
              <button type="button" onClick={() => setConfirmClearOpen(true)} style={{ width: "40px", height: "40px", borderRadius: "50%", border: "1px solid #eaeaea", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", color: "#333" }}>
                <Trash2 size={17} strokeWidth={2.25} />
              </button>
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={backAction} style={{ width: "34px", height: "34px", borderRadius: "50%", border: "1px solid #eaeaea", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", color: "#333" }}>
              <ChevronLeft size={18} strokeWidth={2.5} />
            </button>
            <div style={{ flex: 1, minWidth: 0, marginLeft: "12px", display: "flex", alignItems: "center", background: "#fff", borderRadius: "20px", padding: "0 14px", height: "34px", color: "#999", fontSize: "calc(13px*var(--app-text-scale,1))", gap: "10px", boxShadow: "0 3px 12px rgba(0,0,0,0.018)" }}>
              <Search size={17} />
              <span style={{ flex: 1 }}>{payload?.searchHint || "Search..."}</span>
            </div>
          </>
        )}
      </header>

      {loading && (
        <div className="cp-refresh-indicator cp-refresh-indicator--floating" aria-live="polite">
          <span className="cp-refresh-indicator-text">正在刷新购物</span>
          <span className="cp-refresh-indicator-dots" aria-hidden="true">
            <i></i><i></i><i></i>
          </span>
        </div>
      )}

      <div className="cp-shopping-body">
        {!loaded && <div className="cp-shopping-status">Syncing storefront...</div>}

        {loaded && !payload && !loading && (
          <div className="cp-shopping-status cp-empty-copy">
            <p>暂无购物内容</p>
            <span className="cp-shopping-hint">点刷新同步最近浏览收藏购物车和订单</span>
          </div>
        )}

        {error ? <CheckPhoneDebugErrorCard error={error} debugRawOutput={debugRawOutput} /> : null}

        {payload && !selectedProduct && !activeOrder && (
          <>
            {selectedTab === "home" && (
              <div style={{ padding: "0 24px", marginTop: "-4px", marginBottom: "16px" }}>
                <div style={{ display: "flex", alignItems: "center", background: "#fff", borderRadius: "20px", padding: "0 14px", height: "34px", color: "#999", fontSize: "calc(13px*var(--app-text-scale,1))", gap: "10px", boxShadow: "0 3px 12px rgba(0,0,0,0.018)" }}>
                  <Search size={17} />
                  <span style={{ flex: 1 }}>{payload.searchHint || "Search..."}</span>
                </div>
              </div>
            )}

            <div className="cp-shopping-scroll" style={{ padding: "0 24px 120px", display: "flex", flexDirection: "column", gap: "32px", marginTop: selectedTab === "home" ? 0 : "8px" }}>
              {selectedTab === "home" && (
                <>
                  <section>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
                      <h2 style={{ fontSize: "calc(19px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "0 0 0 4px" }}>Recommended For You</h2>
                      <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#f46200", fontWeight: 500 }}>See All</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "16px" }}>
                      {payload.recommendations.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setTranslationPreview(null);
                            setSelectedProduct(toProductDetail(item));
                          }}
                          style={{ minWidth: 0, maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderRadius: "16px", padding: "12px", display: "flex", flexDirection: "column", textAlign: "left", border: "none", boxShadow: "0 4px 20px rgba(0,0,0,0.03)", position: "relative" }}
                        >
                          <div style={{ width: "100%", height: "120px", background: "#f5f5f5", borderRadius: "12px", marginBottom: "12px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(34px*var(--app-text-scale,1))" }}>
                            {item.previewIcon}
                          </div>
                          <strong style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222", fontWeight: 600, marginBottom: "4px", display: "block", width: "100%", minWidth: 0 }}>{renderShoppingCardText(item.title)}</strong>
                          <div style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#888", marginBottom: "8px" }}>{item.merchantLabel}</div>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "auto" }}>
                            <span style={{ fontSize: "calc(14px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold" }}>{item.priceLabel}</span>
                            <div style={{ background: "#f46200", color: "#fff", width: "24px", height: "24px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center" }}>
                              <Plus size={16} />
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                </>
              )}
              {selectedTab === "cart" && (
                <section style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  <h2 style={{ fontSize: "calc(19px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "0 0 8px 4px" }}>Cart</h2>
                  {checkoutMessage ? (
                    <div style={{ background: "#fff4ec", borderRadius: "14px", padding: "12px 14px", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#c2410c" }}>{checkoutMessage}</div>
                  ) : null}
                  {payload.cartItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setTranslationPreview(null);
                        setSelectedProduct(toProductDetail(item, { detailLabel: "Inner Thoughts" }));
                      }}
                      style={{ width: "100%", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderRadius: "16px", padding: "16px", display: "flex", alignItems: "center", border: "none", boxShadow: "0 4px 20px rgba(0,0,0,0.03)", gap: "16px", textAlign: "left" }}
                    >
                      <span
                        role="checkbox"
                        aria-checked={!deselectedCartIds.includes(item.id)}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleCartSelection(item.id);
                        }}
                        style={{
                          width: "20px",
                          height: "20px",
                          borderRadius: "50%",
                          border: deselectedCartIds.includes(item.id) ? "2px solid #e2e2e2" : "none",
                          background: deselectedCartIds.includes(item.id) ? "#fff" : "#ff6b00",
                          color: "#fff",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 12,
                          lineHeight: 1,
                          flexShrink: 0,
                        }}
                      >
                        {deselectedCartIds.includes(item.id) ? "" : "✓"}
                      </span>
                      <div style={{ width: "80px", height: "80px", background: "#f5f5f5", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(36px*var(--app-text-scale,1))", flexShrink: 0 }}>
                        {item.previewIcon}
                      </div>
                      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", minWidth: 0, gap: "8px" }}>
                          <strong style={{ flex: "1 1 0", fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222", fontWeight: 600, display: "block", minWidth: 0 }}>{renderShoppingCardText(item.title)}</strong>
                          <Trash2 size={16} color="#ff6b00" style={{ opacity: 0.8 }} />
                        </div>
                        <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#888", marginTop: "4px" }}>{item.merchantLabel}</span>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "12px" }}>
                          <span style={{ fontSize: "calc(14px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold" }}>{item.priceLabel}</span>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#f9f9f9", borderRadius: "14px", padding: "4px 8px" }}>
                            <span style={{ color: "#666", fontSize: "calc(12px*var(--app-text-scale,1))" }}>-</span>
                            <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", fontWeight: 500 }}>{item.quantityLabel?.replace(/[^0-9]/g, "") || "1"}</span>
                            <span style={{ color: "#333", fontSize: "calc(12px*var(--app-text-scale,1))" }}>+</span>
                          </div>
                        </div>
                      </div>
                    </button>
                  ))}
                  {payload.cartItems.length > 0 && (
                     <div style={{ marginTop: "16px", background: "#fff", borderRadius: "16px", padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.03)" }}>
                       <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#666", marginBottom: "12px" }}>
                         <span>Order Amount</span>
                         <span style={{ color: "#222", fontWeight: 500 }}>{formatShoppingAmount(cartTotals.orderAmount)}</span>
                       </div>
                       <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#666", marginBottom: "16px" }}>
                         <span>Discount</span>
                         <span style={{ color: "#222", fontWeight: 500 }}>{cartTotals.discount > 0 ? `-${formatShoppingAmount(cartTotals.discount)}` : formatShoppingAmount(0)}</span>
                       </div>
                       <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(14px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold", borderTop: "1px dashed #eee", paddingTop: "16px", marginBottom: "24px" }}>
                         <span>Total Payment</span>
                         <span>{formatShoppingAmount(cartTotals.totalPayment)}</span>
                       </div>
                       <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(11px*var(--app-text-scale,1))", color: "#999", marginBottom: "10px" }}>
                         <span>已选 {cartSelection.length} / {payload.cartItems.length} 件</span>
                         <span>由我付款，订单写进 TA 的手机</span>
                       </div>
                       <button
                         type="button"
                         disabled={paying || cartSelection.length === 0}
                         onClick={() => {
                           void handleCheckout();
                         }}
                         style={{ width: "100%", background: cartSelection.length === 0 ? "#f3d2b8" : "#ff6b00", color: "#fff", borderRadius: "24px", padding: "14px 0", fontSize: "calc(14px*var(--app-text-scale,1))", fontWeight: "bold", border: "none" }}
                       >
                         {paying ? "结账中..." : cartSelection.length === 0 ? "先选几件" : `替他结账 ${formatShoppingAmount(cartTotals.totalPayment)}`}
                       </button>
                       {checkoutError ? (
                         <div style={{ marginTop: "10px", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#d93f3f" }}>{checkoutError}</div>
                       ) : null}
                     </div>
                  )}
                </section>
              )}

              {selectedTab === "orders" && (
                <section style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  <h2 style={{ fontSize: "calc(19px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "0 0 8px 4px" }}>Orders</h2>
                  {payload.orders.map((order) => (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => {
                        setTranslationPreview(null);
                        setSelectedOrderId(order.id);
                      }}
                      style={{ width: "100%", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderRadius: "16px", padding: "16px 20px", display: "flex", flexDirection: "column", border: "none", boxShadow: "0 4px 20px rgba(0,0,0,0.03)", textAlign: "left", gap: "8px", lineHeight: 1.25 }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                        <strong style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222" }}>{order.merchantLabel}</strong>
                        <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#ff6b00", fontWeight: 500 }}>{order.statusLabel}</span>
                      </div>
                      <div style={{ display: "flex", gap: "10px", width: "100%", alignItems: "stretch" }}>
                        <div style={{ width: "56px", height: "56px", background: "#f5f5f5", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(24px*var(--app-text-scale,1))", flexShrink: 0 }}>
                          {order.items[0]?.previewIcon || "📦"}
                        </div>
                        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "space-between", minHeight: "56px" }}>
                          <div style={{ display: "flex", flexDirection: "column", transform: "translateY(10px)" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                              <span style={{ flex: 1, minWidth: 0, fontSize: "calc(13px*var(--app-text-scale,1))", color: "#333" }}>{renderShoppingCardText(order.summary)}</span>
                              <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#999", whiteSpace: "nowrap" }}>{order.items.length} items</span>
                            </div>
                            <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#888", marginTop: "4px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{order.timeLabel}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "baseline", lineHeight: 1 }}>
                            <strong style={{ fontSize: "calc(14px*var(--app-text-scale,1))", color: "#222", lineHeight: 1 }}>{order.totalLabel}</strong>
                          </div>
                        </div>
                      </div>
                    </button>
                  ))}
                </section>
              )}

              {selectedTab === "account" && (
                <section style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  <h2 style={{ fontSize: "calc(19px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "0 0 8px 4px" }}>Favorites</h2>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "16px" }}>
                    {payload.savedItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setTranslationPreview(null);
                          setSelectedProduct(toProductDetail(item, { detailLabel: "Inner Thoughts" }));
                        }}
                        style={{ minWidth: 0, maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderRadius: "16px", padding: "12px", display: "flex", flexDirection: "column", textAlign: "left", border: "none", boxShadow: "0 4px 20px rgba(0,0,0,0.03)", position: "relative" }}
                      >
                        <div style={{ position: "absolute", top: "12px", right: "12px", zIndex: 2, background: "#ff6b00", borderRadius: "50%", padding: "4px", color: "#fff", boxShadow: "0 2px 8px rgba(0,0,0,0.05)" }}>
                          <Heart size={16} fill="white" />
                        </div>
                        <div style={{ width: "100%", height: "120px", background: "#f5f5f5", borderRadius: "12px", marginBottom: "12px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(34px*var(--app-text-scale,1))" }}>
                          {item.previewIcon}
                        </div>
                        <strong style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222", fontWeight: 600, marginBottom: "4px", display: "block", width: "100%", minWidth: 0 }}>{renderShoppingCardText(item.title)}</strong>
                        <div style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#888", marginBottom: "8px" }}>{item.merchantLabel}</div>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "auto" }}>
                          <span style={{ fontSize: "calc(14px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold" }}>{item.priceLabel}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <nav style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "#fff", display: "flex", justifyContent: "space-around", padding: "12px 0 calc(12px + env(safe-area-inset-bottom, 0px))", borderTop: "1px solid #eaeaea", zIndex: 10 }}>
              {SHOPPING_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = selectedTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setTranslationPreview(null);
                      setSelectedTab(tab.id);
                    }}
                    style={{ background: "transparent", border: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: "6px", color: active ? "#ff6b00" : "#999" }}
                  >
                    {active ? (
                      <div style={{ background: "#ff6b00", color: "#fff", padding: "8px", borderRadius: "12px" }}>
                        <Icon size={20} strokeWidth={2.5} />
                      </div>
                    ) : (
                      <div style={{ padding: "8px" }}>
                        <Icon size={22} strokeWidth={2} />
                      </div>
                    )}
                    <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", fontWeight: active ? 600 : 500 }}>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </>
        )}

        {payload && selectedProduct && (
          <div className="cp-scroll-guard" style={{ position: "absolute", inset: 0, zIndex: 20, background: "#fff", display: "flex", flexDirection: "column", overflowY: "auto" }}>
            <header style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "var(--cp-appbar-safe-top) 24px 12px", background: "#fff" }}>
              <button type="button" onClick={() => {
                setTranslationPreview(null);
                setSelectedProduct(null);
              }} style={{ background: "#fff", width: "34px", height: "34px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "#333", border: "1px solid #eee", boxShadow: "0 2px 10px rgba(0,0,0,0.05)" }}>
                <ChevronLeft size={20} />
              </button>
              <strong style={{ position: "absolute", left: "50%", bottom: "20px", transform: "translateX(-50%)", fontSize: "calc(16px*var(--app-text-scale,1))", color: "#222", fontWeight: 600 }}>Product Details</strong>
              <button type="button" style={{ background: "#fff", width: "34px", height: "34px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "#333", border: "1px solid #eee", boxShadow: "0 2px 10px rgba(0,0,0,0.05)" }}>
                <Heart size={17} />
              </button>
            </header>
            <div style={{ position: "relative", width: "100%", height: "220px", background: "#f8f9fa", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(72px*var(--app-text-scale,1))" }}>
               {selectedProduct.previewIcon}
            </div>

            <div style={{ padding: "22px 24px", flex: 1, display: "flex", flexDirection: "column" }}>
               <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
                  <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#ff6b00", fontWeight: 600 }}>{selectedProduct.tagLabel}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#222", fontWeight: 500 }}>
                    <Star size={12} fill="#ffb800" color="#ffb800" />
                    <span>{getShoppingRating(selectedProduct)}</span>
                  </div>
               </div>

               <h1 style={{ fontSize: "calc(20px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "0 0 8px 0", lineHeight: 1.22 }}><CheckPhoneBilingualText text={selectedProduct.title} tone="shopping" /></h1>
               <div style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#666", marginBottom: "16px" }}>{selectedProduct.merchantLabel}</div>

               <div style={{ borderTop: "1px solid #f0f0f0", paddingTop: "16px", marginBottom: "20px" }}>
                  <h3 style={{ fontSize: "calc(14px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", marginBottom: "8px" }}>{selectedProduct.detailLabel}</h3>
                  <p style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#666", lineHeight: 1.5, margin: 0 }}>
                    <CheckPhoneBilingualText text={selectedProduct.detail || selectedProduct.subtitle} tone="shopping" />
                  </p>
               </div>

               <div style={{ marginTop: "4px", display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: "14px" }}>
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#999" }}>Price</span>
                    <strong style={{ fontSize: "calc(18px*var(--app-text-scale,1))", color: "#222" }}>{selectedProduct.priceLabel}</strong>
                  </div>
                  <button style={{ background: "#222", color: "#fff", border: "none", borderRadius: "24px", padding: "12px 28px", fontSize: "calc(13px*var(--app-text-scale,1))", fontWeight: "bold", display: "flex", alignItems: "center", gap: "8px" }}>
                    <ShoppingCart size={16} />
                    Add to Cart
                  </button>
               </div>
            </div>
          </div>
        )}

        {payload && activeOrder && (
          <div style={{ position: "absolute", inset: 0, zIndex: 20, background: "#f8f9fa", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <header style={{ flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "var(--cp-appbar-safe-top) 24px 16px", background: "#fff", borderBottom: "1px solid #f0f0f0", zIndex: 1 }}>
               <button type="button" onClick={() => {
                 setTranslationPreview(null);
                 setSelectedOrderId(null);
               }} style={{ width: "40px", height: "40px", borderRadius: "50%", border: "1px solid #eaeaea", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", color: "#333" }}>
                  <ChevronLeft size={20} strokeWidth={2.5} />
               </button>
               <strong style={{ fontSize: "calc(16px*var(--app-text-scale,1))", color: "#222" }}>Order Details</strong>
               <div style={{ width: "40px" }} />
            </header>

            <div className="cp-scroll-guard" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "24px", display: "flex", flexDirection: "column", gap: "16px" }}>
               <div style={{ background: "#fff", borderRadius: "20px", padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.02)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "16px" }}>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#999" }}>Order Status</span>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#ff6b00", fontWeight: 600 }}>{activeOrder.statusLabel}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#999" }}>Merchant</span>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#222", fontWeight: 500 }}>{activeOrder.merchantLabel}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#999" }}>Order Date</span>
                    <span style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#222", fontWeight: 500 }}>{activeOrder.timeLabel}</span>
                  </div>
               </div>

               <h3 style={{ fontSize: "calc(14px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", margin: "8px 0 0 0" }}>Items</h3>
               <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {activeOrder.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTranslationPreview(null);
                      setSelectedProduct(toProductDetail(item, { tagLabel: activeOrder.statusLabel }));
                    }}
                    style={{ background: "#fff", borderRadius: "16px", padding: "12px", display: "flex", alignItems: "flex-start", border: "none", boxShadow: "0 2px 10px rgba(0,0,0,0.02)", gap: "12px", textAlign: "left" }}
                  >
                    <div style={{ width: "60px", height: "60px", background: "#f5f5f5", borderRadius: "10px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "calc(28px*var(--app-text-scale,1))", flexShrink: 0 }}>
                      {item.previewIcon}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222", fontWeight: 600, display: "block", lineHeight: 1.32, overflow: "visible", whiteSpace: "normal" }}><CheckPhoneBilingualText text={item.title} tone="shopping" /></strong>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px" }}>
                        <span style={{ fontSize: "calc(13px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold" }}>{item.priceLabel}</span>
                        <span style={{ fontSize: "calc(11px*var(--app-text-scale,1))", color: "#999" }}>x {item.quantityLabel?.replace(/[^0-9]/g, "") || "1"}</span>
                      </div>
                    </div>
                  </button>
                ))}
               </div>

               {activeOrder.note ? (
                 <div style={{ background: "#fff", borderRadius: "20px", padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.02)" }}>
                    <h4 style={{ fontSize: "calc(13px*var(--app-text-scale,1))", fontWeight: "bold", color: "#222", marginBottom: "8px" }}>Inner Thoughts</h4>
                    <p style={{ fontSize: "calc(12px*var(--app-text-scale,1))", color: "#666", margin: 0 }}><CheckPhoneBilingualText text={activeOrder.note} tone="shopping" /></p>
                 </div>
               ) : null}

               <div style={{ background: "#fff", borderRadius: "20px", padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.02)", marginTop: "auto" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(12px*var(--app-text-scale,1))", color: "#666", marginBottom: "12px" }}>
                    <span>Total Items</span>
                    <span style={{ color: "#222", fontWeight: 500 }}>{activeOrder.items.length}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "calc(16px*var(--app-text-scale,1))", color: "#222", fontWeight: "bold", borderTop: "1px dashed #eee", paddingTop: "16px" }}>
                    <span>Amount Paid</span>
                    <span style={{ color: "#ff6b00" }}>{activeOrder.totalLabel}</span>
                  </div>
               </div>
            </div>
          </div>
        )}
      </div>
      {translationPreview && (
        <div
          className="cp-shopping-translation-overlay"
          role="presentation"
          onClick={() => setTranslationPreview(null)}
        >
          <div
            className="cp-shopping-translation-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="中文翻译"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cp-shopping-translation-head">
              <span>中文翻译</span>
              <button type="button" onClick={() => setTranslationPreview(null)}>
                Close
              </button>
            </div>
            <p className="cp-shopping-translation-original">{translationPreview.original}</p>
            <div className="cp-shopping-translation-divider" />
            <p className="cp-shopping-translation-text">{translationPreview.translated}</p>
          </div>
        </div>
      )}
      {confirmClearOpen && (
        <ConfirmDialog
          title="清空购物内容？"
          message="确认后会清空当前购物缓存。之后重新刷新时，不会再带入旧购物内容。"
          variant="danger"
          confirmLabel="确认清空"
          cancelLabel="取消"
          onConfirm={handleClear}
          onCancel={() => setConfirmClearOpen(false)}
        />
      )}
    </div>
  );
}
