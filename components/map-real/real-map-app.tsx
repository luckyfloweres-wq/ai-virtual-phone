"use client";

import { useCallback, useEffect, useRef } from "react";

import { upsertCalendarScheduleItem } from "@/lib/calendar-storage";
import { getWeekStartIso } from "@/lib/calendar-utils";
import { buildBridgePayloadAsync } from "@/lib/map-real/storage";

/**
 * 「实地」= 验收过的 v13 地图页（public/realmap/index.html）装进 iframe。
 * 这样做的好处：UI 与预览逐像素一致，CSS/交互不再二次转写。
 * 数据仍然走小手机自己的日历/角色/世界书，由宿主 postMessage 注入。
 */

type BridgeIn =
  | { type: "realmap-ready" }
  | { type: "realmap-close" }
  | { type: "realmap-chat"; charId: string; name: string }
  | {
      type: "realmap-add-event";
      event: { charId: string; day: string; from: string; to: string; place: string; title: string };
    };

export default function RealMapApp({ onClose }: { onClose: () => void }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  const pushData = useCallback(async () => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    try {
      const payload = await buildBridgePayloadAsync();
      win.postMessage({ type: "realmap-data", payload }, "*");
    } catch {
      // 跨域/未就绪时忽略，等下一次 ready
    }
  }, []);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (frameRef.current && ev.source !== frameRef.current.contentWindow) return;
      const data = ev.data as BridgeIn | undefined;
      if (!data || typeof data !== "object" || !("type" in data)) return;

      if (data.type === "realmap-ready") {
        pushData();
        return;
      }
      if (data.type === "realmap-close") {
        onClose();
        return;
      }
      if (data.type === "realmap-add-event") {
        const e = data.event;
        try {
          upsertCalendarScheduleItem("character", e.charId, getWeekStartIso(new Date(`${e.day}T12:00:00`)), {
            date: e.day,
            startTime: e.from,
            endTime: e.to,
            location: e.place,
            title: e.title,
            source: "manual",
          });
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
  }, [onClose, pushData]);

  return (
    <div className="rm-embed">
      <iframe ref={frameRef} className="rm-embed-frame" src="/realmap" title="实地" />
      <style>{`
        .rm-embed{position:absolute;inset:0;overflow:hidden;background:#06070a}
        .rm-embed-frame{display:block;width:100%;height:100%;border:0;background:#06070a}
      `}</style>
    </div>
  );
}
