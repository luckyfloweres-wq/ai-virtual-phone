"use client";

/**
 * 现实桥·安卓原生半边（网页侧包装）。
 *
 * 壳里注入了 `window.RealityBridge`；浏览器里没有这个对象，所有函数都会安全地返回
 * 「不可用」，调用方据此决定是显示「需要安卓壳」还是真去执行。这里刻意不抛异常：
 * 现实桥是增强能力，任何一环不可用都不该连累聊天主流程。
 */

import type { BridgeItem, BridgeRule } from "./types";

type NativeSignalRaw = {
  id?: string;
  type?: string;
  payload?: string;
  at?: number;
  ruleId?: string;
};

type NativeBridgeApi = {
  getVersion?: () => string;
  status?: () => string;
  pull?: () => string;
  ack?: (idsJson: string) => void;
  syncRules?: (rulesJson: string) => string;
  reschedule?: () => void;
  action?: (name: string, argsJson: string) => string;
  requestPermission?: (kind: string) => void;
  pushTestSignal?: (type: string, payload: string) => void;
};

export type NativeBridgeStatus = {
  ok: boolean;
  version: string;
  /** 还攒着没被网页取走的信号条数 */
  pending: number;
  /** 能否改亮度（需要「修改系统设置」） */
  writeSettings: boolean;
  /** 能否切勿扰（需要「勿扰访问」） */
  dnd: boolean;
  notifications: boolean;
  /** 通知使用权（读别的 App 通知）是否已开 */
  notificationListener: boolean;
  maxVolume: number;
  volume: number;
};

export type NativePermissionKind =
  | "writeSettings"
  | "dnd"
  | "notifications"
  | "notificationListener"
  | "battery";

function api(): NativeBridgeApi | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { RealityBridge?: NativeBridgeApi }).RealityBridge;
  return bridge && typeof bridge.pull === "function" ? bridge : null;
}

/** 是否跑在带现实桥的安卓壳里（浏览器 / 旧版 APK 都返回 false）。 */
export function hasNativeBridge(): boolean {
  return api() !== null;
}

export function nativeBridgeVersion(): string {
  try {
    return api()?.getVersion?.() ?? "";
  } catch {
    return "";
  }
}

export function readNativeStatus(): NativeBridgeStatus | null {
  const bridge = api();
  if (!bridge?.status) return null;
  try {
    const parsed = JSON.parse(bridge.status()) as Partial<NativeBridgeStatus>;
    return {
      ok: parsed.ok !== false,
      version: parsed.version ?? "",
      pending: Number(parsed.pending) || 0,
      writeSettings: Boolean(parsed.writeSettings),
      dnd: Boolean(parsed.dnd),
      notifications: Boolean(parsed.notifications),
      notificationListener: Boolean(parsed.notificationListener),
      maxVolume: Number(parsed.maxVolume) || 0,
      volume: Number(parsed.volume) || 0,
    };
  } catch {
    return null;
  }
}

/** 取原生攒下的信号，转成桥里统一的 BridgeItem（取完必须 ack，否则会重复投递）。 */
export function pullNativeSignals(): BridgeItem[] {
  const bridge = api();
  if (!bridge?.pull) return [];
  try {
    const raw = bridge.pull();
    const list = raw ? JSON.parse(raw) as NativeSignalRaw[] : [];
    if (!Array.isArray(list)) return [];
    return list.flatMap(signal => {
      const payload = String(signal.payload ?? "").trim();
      const type = String(signal.type ?? "").trim() || "真机信号";
      if (!payload) return [];
      return [{
        id: String(signal.id ?? `native_${Date.now().toString(36)}`),
        type,
        payload,
        createdAt: new Date(Number(signal.at) || Date.now()).toISOString(),
        ruleId: signal.ruleId ? String(signal.ruleId) : undefined,
      }];
    });
  } catch {
    return [];
  }
}

export function ackNativeSignals(ids: string[]): void {
  const bridge = api();
  if (!bridge?.ack || ids.length === 0) return;
  try {
    bridge.ack(JSON.stringify(ids));
  } catch {
    /* 忽略：下轮会再取一次，最多重复执行一次 */
  }
}

/** 把带定时（schedule）的规则推给原生排闹钟；返回原生认了多少条。 */
export function syncNativeRules(rules: BridgeRule[]): { ok: boolean; count: number } {
  const bridge = api();
  if (!bridge?.syncRules) return { ok: false, count: 0 };
  try {
    const scheduled = rules.filter(rule => rule.enabled && rule.schedule);
    const payload = scheduled.map(rule => ({
      id: rule.id,
      name: rule.name,
      schedule: rule.schedule,
    }));
    const raw = bridge.syncRules(JSON.stringify(payload));
    const parsed = raw ? JSON.parse(raw) as { ok?: boolean; count?: number } : {};
    return { ok: parsed.ok !== false, count: Number(parsed.count) || 0 };
  } catch {
    return { ok: false, count: 0 };
  }
}

/** 让真机做一个动作。返回 ok=false + detail 说明被拒的原因（没权限/没这个动作）。 */
export function runNativeAction(
  action: string,
  args?: Record<string, unknown>,
): { ok: boolean; detail: string } {
  const bridge = api();
  if (!bridge?.action) return { ok: false, detail: "需要安卓壳（浏览器里做不了设备动作）" };
  try {
    const raw = bridge.action(action, JSON.stringify(args ?? {}));
    const parsed = raw ? JSON.parse(raw) as { ok?: boolean; detail?: string } : {};
    return { ok: parsed.ok === true, detail: parsed.detail ?? (parsed.ok ? "已执行" : "未知原因") };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : "执行失败" };
  }
}

export function requestNativePermission(kind: NativePermissionKind): boolean {
  const bridge = api();
  if (!bridge?.requestPermission) return false;
  try {
    bridge.requestPermission(kind);
    return true;
  } catch {
    return false;
  }
}

/** 手动塞一条测试信号，验证「真机 → 小手机」这条路是通的。 */
export function pushNativeTestSignal(type = "测试", payload = "来自安卓壳的测试信号"): boolean {
  const bridge = api();
  if (!bridge?.pushTestSignal) return false;
  try {
    bridge.pushTestSignal(type, payload);
    return true;
  } catch {
    return false;
  }
}
