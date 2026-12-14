"use client";

// 宿主层的常驻播放浮窗：APP 关掉之后声音还在响，这里给一个能拖、能暂停、能关掉的黑胶小球。
// 它渲染在 .phone-shell 里（桌面层），所以切 APP、进聊天都不会被卸载。
// 视觉参照自带的音乐 App（components/music/music-float.tsx）：收起是小唱片，点开变成胶囊。

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import {
  getHostAudioSnapshot,
  stopHostAudioByKey,
  subscribeHostAudio,
  toggleHostAudio,
} from "@/lib/host-audio";

type HostAudioDockProps = {
  onOpenApp?: (appId: string) => void;
  /** 正在前台的 APP：它自己的界面里已有播放控制，这里就不再叠一条浮条。 */
  hiddenAppId?: string | null;
};

type DockPosition = { x: number; y: number };

const DOCK_MARGIN = 10;
const DRAG_THRESHOLD_PX = 5;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function HostAudioDock({ onOpenApp, hiddenAppId }: HostAudioDockProps) {
  const snapshot = useSyncExternalStore(subscribeHostAudio, getHostAudioSnapshot, getHostAudioSnapshot);

  // 自查用（默认关闭）：localStorage 里 ai-phone-debug-audio=1 时，把声道状态写到 <html data-host-audio>。
  useEffect(() => {
    if (typeof document === "undefined") return;
    try {
      if (window.localStorage.getItem("ai-phone-debug-audio") !== "1") return;
    } catch { return; }
    const write = () => {
      const payload = JSON.stringify(snapshot.sessions.map(item => ({
        key: item.key,
        playing: item.playing,
        title: item.title,
        t: Math.round(item.currentTime),
        d: Math.round(item.duration),
      })));
      if (document.documentElement.dataset.hostAudio !== payload) {
        document.documentElement.dataset.hostAudio = payload;
      }
    };
    write();
    const timer = window.setInterval(write, 1000);
    return () => window.clearInterval(timer);
  }, [snapshot]);

  const visible = (hiddenAppId
    ? snapshot.sessions.filter(item => item.appId !== hiddenAppId)
    : snapshot.sessions
  )
    // 提示音一类的极短音频不进浮条，否则聊天每弹一条消息都会闪一下
    .filter(item => (item.duration > 1.5) || (item.duration === 0 && item.playing));
  const session = visible.find(item => item.playing) ?? visible[0] ?? null;

  // 稳定一下再显隐：短暂的声音/界面重渲染不该让浮条抽搐
  const [settled, setSettled] = useState(false);
  const sessionKey = session?.key ?? "";
  useEffect(() => {
    if (sessionKey) {
      const timer = window.setTimeout(() => setSettled(true), 700);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => setSettled(false), 900);
    return () => window.clearTimeout(timer);
  }, [sessionKey]);

  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const [position, setPosition] = useState<DockPosition | null>(null);
  const [expanded, setExpanded] = useState(false);

  const clampToShell = useCallback((next: DockPosition): DockPosition => {
    const dock = dockRef.current;
    const shell = dock?.offsetParent as HTMLElement | null;
    if (!dock || !shell) return next;
    const maxX = Math.max(DOCK_MARGIN, shell.clientWidth - dock.offsetWidth - DOCK_MARGIN);
    const maxY = Math.max(DOCK_MARGIN, shell.clientHeight - dock.offsetHeight - DOCK_MARGIN);
    return {
      x: Math.min(Math.max(DOCK_MARGIN, next.x), maxX),
      y: Math.min(Math.max(DOCK_MARGIN, next.y), maxY),
    };
  }, []);

  // 窗口/手机壳尺寸变化、以及展开收起改变自身尺寸时，把浮窗收回可视区
  useEffect(() => {
    if (!position) return;
    const handle = () => setPosition(prev => (prev ? clampToShell(prev) : prev));
    handle();
    window.addEventListener("resize", handle);
    return () => window.removeEventListener("resize", handle);
  }, [position, clampToShell, expanded]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const dock = dockRef.current;
    const shell = dock?.offsetParent as HTMLElement | null;
    if (!dock || !shell) return;
    const rect = dock.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left - shellRect.left,
      originY: rect.top - shellRect.top,
      moved: false,
    };
  }, []);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      try { dockRef.current?.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    }
    setPosition(clampToShell({ x: drag.originX + dx, y: drag.originY + dy }));
  }, [clampToShell]);

  const endDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try { dockRef.current?.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    // 没拖动 = 一次点击：收起/展开；点开唱片本身不切歌，只切形态。
    if (!drag.moved) setExpanded(prev => !prev);
  }, []);

  if (!session || !settled) return null;

  const progress = session.duration > 0
    ? Math.min(1, Math.max(0, session.currentTime / session.duration))
    : 0;
  const subtitle = session.title
    ? session.title
    : `${formatTime(session.currentTime)}${session.duration > 0 ? ` / ${formatTime(session.duration)}` : ""}`;

  return (
    <div
      ref={dockRef}
      className="host-audio-dock"
      data-ui="host-audio-dock"
      data-expanded={expanded ? "1" : "0"}
      data-playing={session.playing ? "1" : "0"}
      style={position ? { left: `${position.x}px`, top: `${position.y}px`, right: "auto", bottom: "auto" } : undefined}
      role="group"
      aria-label={`${session.appName} 后台播放`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className="host-audio-dock-inner">
        <div className="host-audio-dock-vinyl" aria-hidden>
          <i className="host-audio-dock-groove host-audio-dock-groove-1" />
          <i className="host-audio-dock-groove host-audio-dock-groove-2" />
          <span className="host-audio-dock-center">
            {session.iconUrl ? (
              <img src={session.iconUrl} alt="" draggable={false} />
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
              </svg>
            )}
          </span>
          <span className="host-audio-dock-state">
            {session.playing ? (
              <span className="host-audio-dock-bars is-playing"><i /><i /><i /></span>
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
            )}
          </span>
        </div>

        <button
          type="button"
          className="host-audio-dock-meta"
          title={onOpenApp ? `回到「${session.appName}」` : session.appName}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onOpenApp?.(session.appId)}
        >
          <span className="host-audio-dock-title">{session.appName}</span>
          <span className="host-audio-dock-sub">{subtitle}</span>
        </button>

        <div className="host-audio-dock-controls">
          <button
            type="button"
            className="host-audio-dock-btn"
            aria-label={session.playing ? "暂停" : "继续播放"}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => toggleHostAudio(session.key)}
          >
            {session.playing ? (
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M6 4h4v16H6zm8 0h4v16h-4z" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M8 5v14l11-7z" /></svg>
            )}
          </button>
          <button
            type="button"
            className="host-audio-dock-btn host-audio-dock-btn-close"
            aria-label="停止并关闭"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => { setExpanded(false); stopHostAudioByKey(session.key); }}
          >
            <svg viewBox="0 0 14 14" aria-hidden>
              <path d="M3.2 3.2l7.6 7.6M10.8 3.2l-7.6 7.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <span className="host-audio-dock-progress" aria-hidden>
        <i style={{ width: `${Math.round(progress * 100)}%` }} />
      </span>
    </div>
  );
}
