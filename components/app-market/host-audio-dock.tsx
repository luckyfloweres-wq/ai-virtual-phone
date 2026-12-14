"use client";

// 宿主层的常驻播放条：APP 关掉之后，声音还在响，这里给一个能拖、能暂停、能关掉的小胶囊。
// 它渲染在 .phone-shell 里（桌面层），所以切 APP、进聊天都不会被卸载。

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
const DRAG_THRESHOLD_PX = 4;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function HostAudioDock({ onOpenApp, hiddenAppId }: HostAudioDockProps) {
  const snapshot = useSyncExternalStore(subscribeHostAudio, getHostAudioSnapshot, getHostAudioSnapshot);

  // 自查用：把声道状态写到 <html data-host-audio>，方便在页面上直接看播放器到底有没有活。
  useEffect(() => {
    if (typeof document === "undefined") return;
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

  const visible = hiddenAppId
    ? snapshot.sessions.filter(item => item.appId !== hiddenAppId)
    : snapshot.sessions;
  const session = visible.find(item => item.playing) ?? visible[0] ?? null;

  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const [position, setPosition] = useState<DockPosition | null>(null);

  const clampToShell = useCallback((next: DockPosition): DockPosition => {
    const shell = dockRef.current?.parentElement;
    const dock = dockRef.current;
    if (!shell || !dock) return next;
    const maxX = Math.max(DOCK_MARGIN, shell.clientWidth - dock.offsetWidth - DOCK_MARGIN);
    const maxY = Math.max(DOCK_MARGIN, shell.clientHeight - dock.offsetHeight - DOCK_MARGIN);
    return {
      x: Math.min(Math.max(DOCK_MARGIN, next.x), maxX),
      y: Math.min(Math.max(DOCK_MARGIN, next.y), maxY),
    };
  }, []);

  // 窗口/手机壳尺寸变化时把胶囊收回可视区
  useEffect(() => {
    if (!position) return;
    const handle = () => setPosition(prev => (prev ? clampToShell(prev) : prev));
    window.addEventListener("resize", handle);
    return () => window.removeEventListener("resize", handle);
  }, [position, clampToShell]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const dock = dockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    const shellRect = dock.parentElement?.getBoundingClientRect();
    if (!shellRect) return;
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
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    if (!dockRef.current?.hasPointerCapture(event.pointerId)) {
      try { dockRef.current?.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    }
    setPosition(clampToShell({ x: drag.originX + dx, y: drag.originY + dy }));
  }, [clampToShell]);

  const endDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try { dockRef.current?.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  }, []);

  if (!session) return null;

  const progress = session.duration > 0
    ? Math.min(1, Math.max(0, session.currentTime / session.duration))
    : 0;
  const subtitle = session.title
    ? session.title
    : (session.loop ? "循环播放中" : `正在播放 · ${formatTime(session.currentTime)}`);

  return (
    <div
      ref={dockRef}
      className="host-audio-dock"
      data-ui="host-audio-dock"
      data-dragging={dragRef.current?.moved ? "1" : "0"}
      style={position ? { left: `${position.x}px`, top: `${position.y}px`, right: "auto", bottom: "auto" } : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="group"
      aria-label="后台播放"
    >
      <button
        type="button"
        className="host-audio-dock-art"
        aria-label={session.playing ? "暂停" : "继续播放"}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => toggleHostAudio(session.key)}
      >
        <span className={session.playing ? "host-audio-dock-bars is-playing" : "host-audio-dock-bars"} aria-hidden>
          <i /><i /><i />
        </span>
      </button>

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

      <button
        type="button"
        className="host-audio-dock-close"
        aria-label="停止并关闭"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => stopHostAudioByKey(session.key)}
      >
        <svg viewBox="0 0 14 14" aria-hidden>
          <path d="M3.2 3.2l7.6 7.6M10.8 3.2l-7.6 7.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>

      <span className="host-audio-dock-progress" aria-hidden>
        <i style={{ width: `${Math.round(progress * 100)}%` }} />
      </span>
    </div>
  );
}
