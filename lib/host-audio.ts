// 宿主代播的全局音频会话。
//
// 原先 voice.play 的 <audio> 元素挂在 CustomAppRunner 的 useRef 上，组件一卸载
// （关闭 APP、切路由）就被 cleanup：pause + removeAttribute("src") + load()，
// 声音当场断掉。这里把它提到模块级单例：APP 关了，播放器还在，由桌面层的
// HostAudioDock 接管暂停/停止，直到音频自然结束或用户手动关掉为止。
//
// 仍然遵守原来的两条约束：
// 1) 播放必须由宿主页面的 <audio> 元素做（沙盒 iframe 里的 audio 会把 iOS 锁屏
//    媒体卡片绑到 about:srcdoc，Web Audio 又会被静音拨键掐掉）。
// 2) iOS 的自动播放解锁按元素记账，所以元素要长期复用，不能每次播放新建。

export type HostAudioChannelName = "voice" | "ambience";

export type HostAudioChannel = {
  key: string;
  appId: string;
  appName: string;
  channel: HostAudioChannelName;
  title: string;
  iconUrl?: string;
  el: HTMLAudioElement;
  settle: (() => void) | null;
  objectUrl: string | null;
};

export type HostAudioSession = {
  key: string;
  appId: string;
  appName: string;
  channel: HostAudioChannelName;
  title: string;
  iconUrl?: string;
  playing: boolean;
  loop: boolean;
  currentTime: number;
  duration: number;
};

export type HostAudioSnapshot = {
  sessions: HostAudioSession[];
};

const HOST_AUDIO_UNLOCK_WAV = "data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YRAAAACAgICAgICAgICAgICAgICA";

// 排查用：localStorage 里把 ai-phone-debug-audio 设为 "1"，控制台会打播放器的全流程。
export function debugLog(...args: unknown[]): void {
  try {
    if (typeof window !== "undefined" && window.localStorage.getItem("ai-phone-debug-audio") === "1") {
      console.info("[host-audio]", ...args);
    }
  } catch { /* ignore */ }
}

const channels = new Map<string, HostAudioChannel>();
const listeners = new Set<() => void>();

// 控制台自查用：window.__hostAudio.dump() 看当前每一条声道的真实状态。
if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__hostAudio = {
    dump: () => Array.from(channels.values()).map(c => ({
      key: c.key,
      title: c.title,
      hasSrc: Boolean(c.el.src),
      srcPrefix: c.el.src.slice(0, 24),
      paused: c.el.paused,
      ended: c.el.ended,
      muted: c.el.muted,
      volume: c.el.volume,
      currentTime: c.el.currentTime,
      duration: c.el.duration,
      readyState: c.el.readyState,
      error: c.el.error ? `${c.el.error.code}:${c.el.error.message}` : null,
    })),
    unlocked: () => Array.from(channels.values()).map(c => Boolean(c.el.dataset.unlocked)),
  };
}

let snapshot: HostAudioSnapshot = { sessions: [] };
const EMPTY_SNAPSHOT: HostAudioSnapshot = { sessions: [] };

export function normalizeHostAudioChannelName(value: unknown): HostAudioChannelName {
  return String(value ?? "voice") === "ambience" ? "ambience" : "voice";
}

function channelKey(appId: string, channel: HostAudioChannelName): string {
  return `${appId}::${channel}`;
}

function readSession(entry: HostAudioChannel): HostAudioSession {
  const el = entry.el;
  const duration = Number.isFinite(el.duration) ? el.duration : 0;
  const currentTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
  return {
    key: entry.key,
    appId: entry.appId,
    appName: entry.appName,
    channel: entry.channel,
    title: entry.title,
    iconUrl: entry.iconUrl,
    playing: !el.paused && !el.ended && Boolean(el.src),
    loop: el.loop === true,
    currentTime,
    duration,
  };
}

function rebuildSnapshot(): void {
  const sessions: HostAudioSession[] = [];
  for (const entry of channels.values()) {
    // 只展示"真的在播或被用户暂停"的会话；已经结束/被清空的不上台面。
    if (!entry.el.src) continue;
    // 静音解锁用的占位 wav 不是媒体：它一闪而过会让浮条反复冒出来，直接不上台面。
    if (entry.el.src === HOST_AUDIO_UNLOCK_WAV) continue;
    // 已经自然播完的声道也不该继续挂着浮条
    if (entry.el.ended) continue;
    sessions.push(readSession(entry));
  }
  snapshot = sessions.length === 0 ? EMPTY_SNAPSHOT : { sessions };
  for (const listener of listeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function subscribeHostAudio(listener: () => void): () => void {  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getHostAudioSnapshot(): HostAudioSnapshot {
  return snapshot;
}

export function hasHostAudioPlaying(): boolean {
  for (const entry of channels.values()) {
    if (entry.el.src && !entry.el.paused && !entry.el.ended) return true;
  }
  return false;
}

function wireChannel(entry: HostAudioChannel): void {
  const el = entry.el;
  const bump = () => { rebuildSnapshot(); };
  el.addEventListener("play", bump);
  el.addEventListener("pause", bump);
  el.addEventListener("timeupdate", bump);
  el.addEventListener("loadedmetadata", bump);
  el.addEventListener("emptied", bump);
}

/** 取（或建）某个 APP 某条声道的播放器。元素长期复用，方便 iOS 记着解锁状态。 */
export function getHostAudioChannel(appId: string, appName: string, channel: HostAudioChannelName, title = "", iconUrl?: string): HostAudioChannel {
  const key = channelKey(appId, channel);
  let entry = channels.get(key);
  if (!entry) {
    const el = new Audio();
    el.setAttribute("playsinline", "");
    // 让锁屏/通知中心的媒体卡片认得出来源（iOS Safari 支持 mediaSession）。
    el.preload = "auto";
    entry = { key, appId, appName, channel, title: "", iconUrl, el, settle: null, objectUrl: null };
    wireChannel(entry);
    channels.set(key, entry);
    debugLog("create channel", key, "appName:", appName);
  } else {
    entry.appName = appName;
  }
  if (title) entry.title = title;
  if (iconUrl) entry.iconUrl = iconUrl;
  return entry;
}

/** 清空一条声道但保留元素（下一次播放继续复用，iOS 解锁状态不丢）。 */
export function resetHostAudioChannel(entry: HostAudioChannel): void {
  const el = entry.el;
  entry.settle = null;
  el.onended = null;
  el.onerror = null;
  el.loop = false;
  try { el.pause(); el.removeAttribute("src"); el.load(); } catch { /* ignore */ }
  if (entry.objectUrl) {
    try { URL.revokeObjectURL(entry.objectUrl); } catch { /* ignore */ }
    entry.objectUrl = null;
  }
  rebuildSnapshot();
}

/** 真正销毁一条声道（停止播放、撤下锁屏卡片、回收 objectURL）。 */
export function cleanupHostAudioChannel(entry: HostAudioChannel): void {
  resetHostAudioChannel(entry);
  if (channels.get(entry.key) === entry) channels.delete(entry.key);
  debugLog("cleanup channel", entry.key);
  rebuildSnapshot();
}

export function stopHostAudio(appId: string, channel?: HostAudioChannelName): void {
  for (const entry of Array.from(channels.values())) {
    if (entry.appId !== appId) continue;
    if (channel && entry.channel !== channel) continue;
    const settle = entry.settle;
    cleanupHostAudioChannel(entry);
    settle?.();
  }
}

export function stopAllHostAudio(): void {
  for (const entry of Array.from(channels.values())) {
    const settle = entry.settle;
    cleanupHostAudioChannel(entry);
    settle?.();
  }
}

/**
 * APP 界面卸载时调用：voice 声道（音乐/语音）继续播，交给桌面浮条收口；
 * ambience 声道（循环环境音）仍按旧行为随 APP 关闭停掉，避免关掉 APP 后
 * 背景音一直挂在后台。
 */
export function detachHostAudioChannels(appId: string): void {
  debugLog("detach", appId, "channels:", Array.from(channels.values()).map(c => `${c.key}|src=${c.el.src ? "yes" : "no"}|paused=${c.el.paused}`));
  for (const entry of Array.from(channels.values())) {
    if (entry.appId !== appId) continue;
    if (entry.channel !== "ambience") continue;
    const settle = entry.settle;
    cleanupHostAudioChannel(entry);
    settle?.();
  }
}

export function pauseHostAudio(appId: string, channel?: HostAudioChannelName): void {
  for (const entry of channels.values()) {
    if (entry.appId !== appId) continue;
    if (channel && entry.channel !== channel) continue;
    try { entry.el.pause(); } catch { /* ignore */ }
  }
  rebuildSnapshot();
}

export function resumeHostAudio(appId: string, channel?: HostAudioChannelName): void {
  for (const entry of channels.values()) {
    if (entry.appId !== appId) continue;
    if (channel && entry.channel !== channel) continue;
    if (!entry.el.src) continue;
    void entry.el.play().catch(() => { /* ignore */ });
  }
}

export function toggleHostAudio(key: string): void {
  const entry = channels.get(key);
  if (!entry || !entry.el.src) return;
  if (entry.el.paused) void entry.el.play().catch(() => { /* ignore */ });
  else entry.el.pause();
}

export function stopHostAudioByKey(key: string): void {
  const entry = channels.get(key);
  if (!entry) return;
  const settle = entry.settle;
  cleanupHostAudioChannel(entry);
  settle?.();
}

// iOS 的播放解锁按元素记账：在用户手势窗口里让元素静音播一次，之后程序化
// play() 才不会被自动播放策略拦截。元素长期复用后这个标记也一直有效。
//
// 注意：这个函数会被 window 上的 pointerdown/touchend 反复调用（宿主任何一次
// 点击都会走到）。所以必须在第一行就挡住"元素里已经有真东西在放"的情况——
// 否则一次点击会把 src 换成静音 wav，正在播的歌当场断掉、声道也空了。
export function unlockHostAudioEl(el: HTMLAudioElement): void {
  if (el.dataset.unlocked === "1") return;
  if (el.src) {
    // 已经有音频装载着（正播、暂停中、或刚设好 src 还没起播）：一律不碰。
    el.dataset.unlocked = "1";
    return;
  }
  el.dataset.unlocked = "1";
  try {
    el.muted = true;
    el.src = HOST_AUDIO_UNLOCK_WAV;
    const p = el.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        // 期间 APP 可能已经换上真音源了：只收拾自己那次静音播放。
        if (el.src === HOST_AUDIO_UNLOCK_WAV) {
          try { el.pause(); el.removeAttribute("src"); el.load(); } catch { /* ignore */ }
        }
        el.muted = false;
      }).catch(() => { el.muted = false; });
    } else {
      el.muted = false;
    }
  } catch { /* 解锁失败不阻断，播放时 APP 侧还有回落 */ }
}

/**
 * 把某条声道静音并卸下音源，但保留播放元素（下次播放继续复用，
 * iOS 的解锁记账和音量设置都不丢）。
 */
export function clearHostAudio(appId: string, channel?: HostAudioChannelName): void {
  for (const entry of Array.from(channels.values())) {
    if (entry.appId !== appId) continue;
    if (channel && entry.channel !== channel) continue;
    const settle = entry.settle;
    resetHostAudioChannel(entry);
    settle?.();
  }
  rebuildSnapshot();
}
