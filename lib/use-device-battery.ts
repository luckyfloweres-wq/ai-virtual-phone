"use client";

/**
 * 设备电量：先问浏览器，再问安卓壳，都拿不到就退回假值。
 *
 * 顺序：
 *  1. navigator.getBattery()（Chrome / 安卓 WebView 支持，事件驱动，最省电）
 *  2. window.RealityBridge.action("battery")（壳里读 ACTION_BATTERY_CHANGED，30 秒问一次）
 *  3. 都没有 → 保持一个固定的展示值，`real=false`，调用方可据此决定要不要动手
 */

import { useEffect, useState } from "react";

export type DeviceBattery = {
  /** 0–1 */
  level: number;
  charging: boolean;
  /** 是否来自真实设备（假值时为 false） */
  real: boolean;
};

type BatteryLike = {
  level: number;
  charging: boolean;
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
};

type NaughtyNav = Navigator & { getBattery?: () => Promise<BatteryLike> };

type BridgeApi = { action?: (name: string, argsJson: string) => string };

const FALLBACK: DeviceBattery = { level: 0.68, charging: false, real: false };

function bridge(): BridgeApi | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { RealityBridge?: BridgeApi }).RealityBridge;
  return api && typeof api.action === "function" ? api : null;
}

export function useDeviceBattery(): DeviceBattery {
  const [state, setState] = useState<DeviceBattery>(FALLBACK);

  useEffect(() => {
    let alive = true;
    let detach: (() => void) | undefined;

    const bind = (battery: BatteryLike) => {
      const push = () => {
        if (!alive) return;
        const level = Number(battery.level);
        setState({
          level: Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : FALLBACK.level,
          charging: Boolean(battery.charging),
          real: true,
        });
      };
      push();
      battery.addEventListener?.("levelchange", push);
      battery.addEventListener?.("chargingchange", push);
      detach = () => {
        battery.removeEventListener?.("levelchange", push);
        battery.removeEventListener?.("chargingchange", push);
      };
    };

    const viaBridge = () => {
      const call = bridge()?.action;
      if (!call) return false;
      const tick = () => {
        try {
          const raw = call("battery", "{}");
          const parsed = raw ? (JSON.parse(raw) as { ok?: boolean; level?: number; charging?: boolean }) : null;
          if (!parsed || parsed.ok === false) return;
          const rawLevel = Number(parsed.level);
          if (!Number.isFinite(rawLevel)) return;
          const level = rawLevel > 1 ? rawLevel / 100 : rawLevel;
          if (!alive) return;
          setState({ level: Math.min(1, Math.max(0, level)), charging: Boolean(parsed.charging), real: true });
        } catch {
          /* 壳没这个动作就当没有 */
        }
      };
      tick();
      const timer = window.setInterval(tick, 30000);
      detach = () => window.clearInterval(timer);
      return true;
    };

    const nav = navigator as NaughtyNav;
    if (typeof nav.getBattery === "function") {
      nav
        .getBattery()
        .then(battery => {
          if (alive) bind(battery);
        })
        .catch(() => {
          if (alive && !viaBridge()) setState(FALLBACK);
        });
    } else if (!viaBridge()) {
      setState(FALLBACK);
    }

    return () => {
      alive = false;
      detach?.();
    };
  }, []);

  return state;
}
