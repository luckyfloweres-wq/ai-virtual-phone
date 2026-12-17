"use client";

import { useCallback, useEffect, useRef } from "react";

import { upsertCalendarScheduleItem } from "@/lib/calendar-storage";
import { getWeekStartIso } from "@/lib/calendar-utils";
import { buildBridgePayloadAsync, saveBookMount, saveManualPin } from "@/lib/map-real/storage";

/**
 * 「实地」= 验收过的 v13 地图页（public/realmap/index.html）装进 iframe。
 * 这样做的好处：UI 与预览逐像素一致，CSS/交互不再二次转写。
 * 数据仍然走小手机自己的日历/角色/世界书，由宿主 postMessage 注入。
 *
 * 两种用法：
 *  - 应用内浏览（默认）：整屏地图，点返回关掉
 *  - 选点模式 mode="pick"：底部出现「选这里」，选中后 onPick 回传坐标
 */

export type PickedPlace = { name: string; addr: string; lat: number; lng: number };

export type MapFocus = { lat: number; lng: number; name?: string; addr?: string };

type BridgeIn =
  | { type: "realmap-ready" }
  | { type: "realmap-refresh" }
  | { type: "realmap-close" }
  | { type: "realmap-chat"; charId: string; name: string }
  | { type: "realmap-pick"; place: PickedPlace }
  | { type: "realmap-pin"; pin: { charId: string; lat: number | null; lng?: number; addr?: string } }
  | { type: "realmap-mount"; name: string; on: boolean }
  | {
      type: "realmap-add-event";
      event: {
        charId: string;
        day: string;
        from: string;
        to: string;
        place: string;
        title: string;
        companions?: string[];
        pin?: { lat: number; lng: number; addr?: string };
      };
    };

export default function RealMapApp({
  onClose,
  mode,
  onPick,
  focus,
}: {
  onClose: () => void;
  mode?: "pick";
  onPick?: (place: PickedPlace) => void;
  focus?: MapFocus | null;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const focusRef = useRef<MapFocus | null>(focus ?? null);
  /** 「选这里」或「关闭」只认第一次：iframe 卸载时某些 WebView 会再派一次 close */
  const doneRef = useRef(false);

  const sendFocus = useCallback(() => {
    const win = frameRef.current?.contentWindow;
    const f = focusRef.current;
    if (!win || !f) return;
    win.postMessage({ type: "realmap-focus", lat: f.lat, lng: f.lng, name: f.name, addr: f.addr }, "*");
    focusRef.current = null;
  }, []);

  /**
   * 把宿主数据推给地图页。soft=true 表示用户在地图里点了「更新」：
   * 重新读一次日历/角色/钉点/世界书/短期记忆，但页面那边不抢镜头、不做首屏那套。
   */
  const pushData = useCallback(async (soft = false) => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    try {
      const payload = await buildBridgePayloadAsync();
      win.postMessage({ type: "realmap-data", payload, soft }, "*");
      // 页面拿到数据后还要等一拍才落图，定位指令跟着后面发
      if (focusRef.current) window.setTimeout(sendFocus, 900);
    } catch {
      // 跨域/未就绪时忽略，等下一次 ready
    }
  }, [sendFocus]);

  useEffect(() => {
    focusRef.current = focus ?? null;
    if (focus) window.setTimeout(sendFocus, 300);
  }, [focus, sendFocus]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (frameRef.current && ev.source !== frameRef.current.contentWindow) return;
      const data = ev.data as BridgeIn | undefined;
      if (!data || typeof data !== "object" || !("type" in data)) return;

      if (data.type === "realmap-ready") {
        pushData();
        return;
      }
      if (data.type === "realmap-refresh") {
        // 地图里的「更新」：重新读一次日历与短期记忆，软推回去（不重置页面状态）
        pushData(true);
        return;
      }
      if (data.type === "realmap-close") {
        if (doneRef.current) return;
        doneRef.current = true;
        onClose();
        return;
      }
      if (data.type === "realmap-pick") {
        if (doneRef.current) return;
        doneRef.current = true;
        const p = data.place;
        if (p && typeof p.lat === "number" && typeof p.lng === "number") {
          onPick?.({ name: p.name || "位置", addr: p.addr || "", lat: p.lat, lng: p.lng });
        }
        onClose();
        return;
      }
      if (data.type === "realmap-mount") {
        // 地图 App 自己的世界书挂载表，只影响地图
        saveBookMount(data.name, data.on);
        return;
      }
      if (data.type === "realmap-pin") {
        const p = data.pin;
        if (!p || !p.charId) return;
        // 钉子存宿主（lat 为 null 表示撤销）。不回推 payload：页面自己已经重排好了，
        // 回推反而会把刚点的位置冲掉。
        saveManualPin(
          p.charId,
          p.lat == null || p.lng == null ? null : { lat: p.lat, lng: p.lng, addr: p.addr },
        );
        return;
      }
      if (data.type === "realmap-add-event") {
        const e = data.event;
        try {
          const weekStartIso = getWeekStartIso(new Date(`${e.day}T12:00:00`));
          const people = [e.charId, ...(e.companions ?? [])].filter(Boolean);
          for (const charId of people) {
            upsertCalendarScheduleItem("character", charId, weekStartIso, {
              date: e.day,
              startTime: e.from,
              endTime: e.to,
              location: e.place,
              title: e.title,
              source: "manual",
            });
          }
          // 同行人一起落到这个地点（可在地图上撤销钉点）
          if (e.pin && typeof e.pin.lat === "number" && typeof e.pin.lng === "number") {
            for (const charId of people) {
              saveManualPin(charId, { lat: e.pin.lat, lng: e.pin.lng, addr: e.pin.addr || e.place });
            }
          }
          // 日历变了，把新数据回推一次，钉子按真日历重算
          pushData();
        } catch {
          // 写入失败就不打扰用户，页面那边已经先视觉更新了
        }
        return;
      }
      // realmap-chat：聊天入口在宿主侧，先不打断用户
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onClose, onPick, pushData]);

  const src = mode === "pick" ? "/realmap?mode=pick" : "/realmap";

  return (
    <div className="rm-embed">
      <iframe ref={frameRef} className="rm-embed-frame" src={src} title="实地" />
      <style>{`
        .rm-embed{position:absolute;inset:0;overflow:hidden;background:#06070a}
        .rm-embed-frame{display:block;width:100%;height:100%;border:0;background:#06070a}
      `}</style>
    </div>
  );
}
