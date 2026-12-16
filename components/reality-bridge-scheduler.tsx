"use client";

import { useEffect } from "react";

import { bgSetTimeout } from "@/lib/bg-timer";
import { hydrateKvDb } from "@/lib/kv-db";
import { processBridgeItem, runDeferredRule } from "@/lib/reality-bridge/engine";
import {
  hasNativeBridge,
  ackNativeSignals,
  pullNativeSignals,
  syncNativeRules,
} from "@/lib/reality-bridge/native";
import {
  bridgeConnection,
  loadBridgeDelayedRuns,
  loadBridgeRules,
  loadBridgeSettings,
  pullBridgeInbox,
  saveBridgeDelayedRuns,
} from "@/lib/reality-bridge/storage";

export const REALITY_BRIDGE_FEED_UPDATED_EVENT = "reality-bridge-feed-updated";

let pollRunning = false;

/** 到点的延迟规则：补跑（页面关着的时候错过的，回来一次性补上）。 */
async function runDueDelayed(): Promise<number> {
  const runs = loadBridgeDelayedRuns();
  if (runs.length === 0) return 0;
  const now = Date.now();
  const due = runs.filter(run => run.dueAt <= now);
  if (due.length === 0) return 0;
  saveBridgeDelayedRuns(runs.filter(run => run.dueAt > now));
  for (const run of due) {
    try {
      await runDeferredRule(run);
    } catch (err) {
      console.warn("[现实桥] 延迟规则执行失败", run.ruleName, err);
    }
  }
  return due.length;
}

/** 从安卓壳取真机信号（亮屏/息屏/插拔电/通知/定时到点）。 */
async function pullNativeOnce(): Promise<number> {
  if (!hasNativeBridge()) return 0;
  const signals = pullNativeSignals();
  if (signals.length === 0) return 0;
  const done: string[] = [];
  for (const signal of signals) {
    try {
      await processBridgeItem(signal);
      done.push(signal.id);
    } catch (err) {
      // 处理失败也回执：留在队列里会无限重试，反而刷屏
      console.warn("[现实桥] 原生信号处理失败", signal.type, err);
      done.push(signal.id);
    }
  }
  ackNativeSignals(done);
  return signals.length;
}

async function pollOnce(force = false): Promise<number> {
  if (pollRunning) return 0;
  pollRunning = true;
  try {
    await hydrateKvDb();
    const settings = loadBridgeSettings();
    /* force = 用户手动点刷新，是明确意图，不受自动接收开关限制 */
    if (!settings.enabled && !force) return 0;
    let handled = 0;
    // 1) 个人云收件箱（iPhone 快捷指令 / 其它设备）
    const { config, ready } = bridgeConnection();
    if (ready) {
      const items = await pullBridgeInbox(config);
      for (const item of items) {
        await processBridgeItem(item);
      }
      handled += items.length;
    }
    // 2) 安卓壳原生信号（不需要联网，壳里攒着，取完回执）
    handled += await pullNativeOnce();
    // 3) 到点的延迟规则
    handled += await runDueDelayed();
    if (handled > 0 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(REALITY_BRIDGE_FEED_UPDATED_EVENT));
    }
    return handled;
  } catch (err) {
    console.warn("[现实桥] 轮询失败", err);
    return 0;
  } finally {
    pollRunning = false;
  }
}

/** 手动触发一次拉取（现实桥 APP 的「立即同步」按钮用），无视自动接收开关。 */
export async function pollRealityBridgeNow(): Promise<number> {
  return pollOnce(true);
}

/** 把带定时的规则推给原生排闹钟（保存规则、开关规则、进应用各推一次）。 */
export function syncRealityBridgeToNative(): void {
  if (!hasNativeBridge()) return;
  try {
    syncNativeRules(loadBridgeRules());
  } catch (err) {
    console.warn("[现实桥] 同步定时规则失败", err);
  }
}

/** 隐形调度器：挂在 main-app 里，小手机打开期间按间隔轮询收件箱 + 原生信号 + 延迟队列。 */
export function RealityBridgeScheduler() {
  useEffect(() => {
    let cancelTimer: (() => void) | null = null;
    let disposed = false;

    const schedule = () => {
      if (disposed) return;
      const seconds = loadBridgeSettings().pollSeconds;
      // Worker 定时器：iOS 后台会冻结主线程 setTimeout（即使音频保活让进程活着），
      // 与追问/日记/朋友圈等后台服务同款走 bg-timer，保活期间后台照常轮询
      cancelTimer = bgSetTimeout(async () => {
        await pollOnce();
        schedule();
      }, Math.max(10, seconds) * 1000);
    };

    const cancelStartDelay = bgSetTimeout(() => {
      syncRealityBridgeToNative();
      void pollOnce();
      schedule();
    }, 2000);

    // iOS PWA 从后台恢复时 focus 不一定触发，visibilitychange/pageshow 兜底：
    // 一回到小手机就立刻收取积压事件
    const onResume = () => { void pollOnce(); };
    const onVisible = () => { if (document.visibilityState === "visible") void pollOnce(); };
    // 规则保存后立刻把定时规则重排给原生（不然新加的「每天 8 点」要等下次启动）
    const onRulesUpdated = () => { syncRealityBridgeToNative(); };
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onResume);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("reality-bridge-rules-updated", onRulesUpdated);

    return () => {
      disposed = true;
      cancelStartDelay();
      if (cancelTimer) cancelTimer();
      window.removeEventListener("focus", onResume);
      window.removeEventListener("pageshow", onResume);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("reality-bridge-rules-updated", onRulesUpdated);
    };
  }, []);

  return null;
}
