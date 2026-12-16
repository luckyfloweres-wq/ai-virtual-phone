import { kvGet, kvSet } from "@/lib/kv-db";
import { loadCharacters } from "@/lib/character-storage";
import {
  ensureSettingsStorageHydrated,
  loadWorldBooks,
} from "@/lib/settings-storage";
import type { CalendarWeekPlan } from "@/lib/calendar-types";
import { locate, primaryPlace } from "./place-rules";
import type { RealChar, RealPoint, RealSchedule } from "./types";
import { cityOf } from "./geo";
import { extractMemoryPlaces } from "./memory-places";

const CALENDAR_KEY = "ai_phone_calendar_plans_v1";
/** 世界书常见的几个存储键（不同分支/插件命名不一，退化到空） */
const WORLD_BOOK_KEYS = ["ai_phone_worldbooks_v1", "ai_phone_world_books_v1", "ai_phone_lorebooks_v1"];

export function loadAllCalendarPlans(): CalendarWeekPlan[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = kvGet(CALENDAR_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { plans?: CalendarWeekPlan[] };
    return Array.isArray(parsed.plans) ? parsed.plans : [];
  } catch {
    return [];
  }
}

export function timeToMin(hhmm: string): number {
  const [h, m] = (hhmm || "0:0").split(":").map(v => parseInt(v, 10) || 0);
  return h * 60 + m;
}

export function minToTime(min: number): string {
  const total = Math.max(0, Math.min(24 * 60, Math.round(min)));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function mondayOf(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  const day = d.getDay(); // 0 = 周日
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function weekOf(dateIso: string): string[] {
  const monday = mondayOf(dateIso);
  const base = new Date(`${monday}T00:00:00`);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type MapDataset = {
  chars: RealChar[];
  /** date -> 该日全部日程（已取地点前半段） */
  schedules: RealSchedule[];
  /** 有日程的日期集合 */
  datesWithData: Set<string>;
};

/** 从真实日历里抽出角色 + 本周日程 */
export function buildDataset(): MapDataset {
  const characters = loadCharacters();
  const nameById = new Map(characters.map(c => [c.id, c]));
  const avatarById = new Map(characters.map(c => [c.id, c.avatar]));
  const plans = loadAllCalendarPlans();

  const schedules: RealSchedule[] = [];
  const seenChars = new Set<string>();
  const placeCount = new Map<string, Map<string, number>>();

  for (const plan of plans) {
    if (plan.ownerType !== "character") continue;
    for (const item of plan.items || []) {
      const place = primaryPlace(item.location);
      if (!place) continue;
      schedules.push({
        id: item.id,
        charId: plan.ownerId,
        date: item.date,
        startMin: timeToMin(item.startTime),
        endMin: timeToMin(item.endTime),
        place,
        title: item.title || "",
        emoji: item.emoji,
        colorKey: item.colorKey,
      });
      seenChars.add(plan.ownerId);
      const bucket = placeCount.get(plan.ownerId) ?? new Map<string, number>();
      bucket.set(place, (bucket.get(place) ?? 0) + 1);
      placeCount.set(plan.ownerId, bucket);
    }
  }

  const chars: RealChar[] = [...seenChars].map(id => {
    const c = nameById.get(id);
    const bucket = placeCount.get(id);
    let home: string | undefined;
    let best = 0;
    bucket?.forEach((count, place) => {
      if (count > best) {
        best = count;
        home = place;
      }
    });
    const name = c?.name ?? "未命名";
    return {
      id,
      name,
      initial: name.slice(0, 1),
      avatar: avatarById.get(id) ?? null,
      home,
    };
  });

  chars.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));

  return {
    chars,
    schedules,
    datesWithData: new Set(schedules.map(s => s.date)),
  };
}

/** 某一天、某一分钟时，所有角色所在的点（进行中的日程优先，其次常驻地） */
export function pointsAt(
  dataset: MapDataset,
  date: string,
  minute: number,
  opts?: { includeIdle?: boolean },
): RealPoint[] {
  const active = dataset.schedules.filter(s => s.date === date && s.startMin <= minute && minute < s.endMin);
  const byChar = new Map<string, RealSchedule>();
  for (const s of active) {
    // 同一角色多段重叠时取开始更晚的那条
    const prev = byChar.get(s.charId);
    if (!prev || s.startMin > prev.startMin) byChar.set(s.charId, s);
  }

  const points: RealPoint[] = [];
  for (const [charId, schedule] of byChar) {
    const hit = locate(schedule.place);
    if (!hit) continue;
    const char = dataset.chars.find(c => c.id === charId);
    points.push({
      id: `s-${schedule.id}`,
      charId,
      charName: char?.name ?? "未命名",
      initial: char?.initial ?? "?",
      avatar: char?.avatar ?? null,
      lat: hit.lat,
      lng: hit.lng,
      acc: hit.acc,
      place: hit.canon,
      title: schedule.title,
      emoji: schedule.emoji,
      city: hit.city,
      scheduleId: schedule.id,
    });
  }

  if (opts?.includeIdle) {
    for (const char of dataset.chars) {
      if (byChar.has(char.id) || !char.home) continue;
      const hit = locate(char.home);
      if (!hit) continue;
      points.push({
        id: `h-${char.id}`,
        charId: char.id,
        charName: char.name,
        initial: char.initial,
        avatar: char.avatar ?? null,
        lat: hit.lat,
        lng: hit.lng,
        acc: hit.acc,
        place: hit.canon,
        title: "空闲 · 常驻",
        city: hit.city,
      });
    }
  }

  return points;
}

export type ClusteredPoint = {
  key: string;
  lat: number;
  lng: number;
  acc: RealPoint["acc"];
  place: string;
  members: RealPoint[];
};

/** 同点位聚合：楼栋级/在途按地名，其余按地名 + 坐标（精确到 4 位） */
export function clusterPoints(points: RealPoint[]): ClusteredPoint[] {
  const map = new Map<string, ClusteredPoint>();
  for (const p of points) {
    const key =
      p.acc === "building" || p.acc === "route"
        ? p.place
        : `${p.place}@${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    const exist = map.get(key);
    if (exist) {
      exist.members.push(p);
    } else {
      map.set(key, { key, lat: p.lat, lng: p.lng, acc: p.acc, place: p.place, members: [p] });
    }
  }
  return [...map.values()];
}

/** 给「实地」静态页（iframe）用的最小数据集：角色 + 全量日程 + 世界书 */
export type BridgePayload = {
  chars: { id: string; name: string; initial: string; home: string }[];
  /** [charId, date, start, end, place, title] */
  events: [string, string, string, string, string, string][];
  books: string[];
  /** 书名 → 是否已在小手机里挂载（来自绑定配置的 worldBookIds） */
  mount: Record<string, boolean>;
  /** 手动钉点：[charId, lat, lng, addr] —— 存在宿主这边，否则一写日历回推就丢、人就跳走 */
  manual: [string, number, number, string][];
  /** 短期记忆地点：[charId, place, lat, lng, at, snippet] */
  memory: [string, string, number, number, string, string][];
};

const MANUAL_PINS_KEY = "ai_phone_map_manual_pins_v1";

type ManualPinStore = Record<string, { lat: number; lng: number; addr?: string }>;

export function loadManualPins(): ManualPinStore {
  if (typeof window === "undefined") return {};
  try {
    const raw = kvGet(MANUAL_PINS_KEY);
    const parsed = raw ? (JSON.parse(raw) as ManualPinStore) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveManualPin(charId: string, pin: { lat: number; lng: number; addr?: string } | null): void {
  if (typeof window === "undefined" || !charId) return;
  try {
    const store = loadManualPins();
    if (pin && typeof pin.lat === "number" && typeof pin.lng === "number") {
      store[charId] = { lat: pin.lat, lng: pin.lng, addr: pin.addr };
    } else {
      delete store[charId];
    }
    kvSet(MANUAL_PINS_KEY, JSON.stringify(store));
  } catch {
    // 存不进就算了，地图那边本轮仍是准的
  }
}

function buildCorePayload(): { chars: BridgePayload["chars"]; events: BridgePayload["events"] } {
  const characters = loadCharacters();
  const nameById = new Map(characters.map(c => [c.id, c.name]));
  const plans = loadAllCalendarPlans();

  const events: BridgePayload["events"] = [];
  const placeCount = new Map<string, Map<string, number>>();
  const seen = new Set<string>();

  for (const plan of plans) {
    if (plan.ownerType !== "character") continue;
    for (const item of plan.items || []) {
      const place = primaryPlace(item.location);
      if (!place) continue;
      const bucket = placeCount.get(plan.ownerId) ?? new Map<string, number>();
      bucket.set(place, (bucket.get(place) ?? 0) + 1);
      placeCount.set(plan.ownerId, bucket);
      seen.add(plan.ownerId);
      events.push([plan.ownerId, item.date, item.startTime, item.endTime, place, item.title || ""]);
    }
  }

  const chars = [...seen].map(id => {
    const name = nameById.get(id) ?? "未命名";
    let home = "";
    let best = 0;
    placeCount.get(id)?.forEach((count, place) => {
      if (count > best) {
        best = count;
        home = place;
      }
    });
    return { id, name, initial: name.slice(0, 1), home };
  });

  chars.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  events.sort((a, b) => (a[1] === b[1] ? a[2].localeCompare(b[2]) : a[1].localeCompare(b[1])));

  return { chars, events };
}

/** 同步版：世界书走老 localStorage 兜底（没有就空着） */
export function buildBridgePayload(): BridgePayload {
  const books = loadMountedBooks();
  return {
    ...buildCorePayload(),
    books,
    mount: Object.fromEntries(books.map(name => [name, true])),
    manual: [],
    memory: [],
  };
}

/**
 * 异步版（装进 App 走这条）：世界书在小手机的 IndexedDB（AiPhoneSettingsDB.worldBooks），
 * localStorage 里早就没有了，所以必须走 settings-storage 读。
 * 规则（用户定的）：地图这个 App 里世界书权限最高 —— 书库里有什么就全部视为已挂载，
 * 不看全局默认、不看角色绑定，也不回写任何设置。
 */
export async function buildBridgePayloadAsync(): Promise<BridgePayload> {
  const core = buildCorePayload();
  const { books, mount } = await loadWorldBookState();
  const pins = loadManualPins();
  const manual: BridgePayload["manual"] = Object.entries(pins)
    .filter(([, pin]) => pin && typeof pin.lat === "number" && typeof pin.lng === "number")
    .map(([charId, pin]) => [charId, pin.lat, pin.lng, pin.addr ?? ""] as [string, number, number, string]);
  const knownPlaces = Array.from(new Set([...core.events.map(e => e[4]), ...core.chars.map(c => c.home)]));
  const memoryMap = extractMemoryPlaces(core.chars.map(c => c.id), knownPlaces);
  const memory: BridgePayload["memory"] = Object.values(memoryMap).map(m => [
    m.charId,
    m.place,
    m.lat,
    m.lng,
    m.at,
    m.snippet,
  ]);
  return { ...core, books, mount, manual, memory };
}

export async function loadWorldBookState(): Promise<{ books: string[]; mount: Record<string, boolean> }> {
  if (typeof window === "undefined") return { books: [], mount: {} };
  try {
    await ensureSettingsStorageHydrated();
  } catch {
    // 读取失败就继续，最多是书单空着
  }
  let names: string[] = [];
  try {
    names = loadWorldBooks()
      .map(book => book.name)
      .filter(Boolean);
  } catch {
    names = [];
  }
  if (!names.length) names = loadMountedBooks();
  /*
   * 地图这个 App 里世界书自成一套：不看全局默认、不看角色绑定，
   * 只看「在地图里勾了哪几本」。没勾过就默认全勾（书库里有什么读什么）。
   */
  const saved = loadBookMountChoice();
  const mount: Record<string, boolean> = {};
  for (const name of names) mount[name] = saved ? saved[name] !== false : true;
  return { books: names, mount };
}

const BOOK_MOUNT_KEY = "ai_phone_map_book_mount_v1";

function loadBookMountChoice(): Record<string, boolean> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = kvGet(BOOK_MOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, boolean>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** 地图里勾/取消一本世界书，只影响地图 App 自己 */
export function saveBookMount(name: string, on: boolean): void {
  if (typeof window === "undefined" || !name) return;
  try {
    const store = loadBookMountChoice() ?? {};
    store[name] = !!on;
    kvSet(BOOK_MOUNT_KEY, JSON.stringify(store));
  } catch {
    // 存不下就算了，本轮页面自己已经切过去了
  }
}

export function loadMountedBooks(): string[] {
  if (typeof window === "undefined") return [];
  for (const key of WORLD_BOOK_KEYS) {
    try {
      const raw = kvGet(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { books?: unknown[] }).books)
          ? (parsed as { books: unknown[] }).books
          : [];
      const names = list
        .map(entry => (typeof entry === "string" ? entry : (entry as { name?: string; title?: string }).name ?? (entry as { title?: string }).title ?? ""))
        .filter((name): name is string => Boolean(name));
      if (names.length) return names;
    } catch {
      // 忽略脏数据，继续尝试下一个键
    }
  }
  return [];
}

export function cityForPoints(points: RealPoint[]): ReturnType<typeof cityOf> {
  const hk = points.filter(p => p.city === "hk").length;
  const sh = points.filter(p => p.city === "sh").length;
  if (hk >= sh) return "hk";
  return sh > 0 ? "sh" : "hk";
}
