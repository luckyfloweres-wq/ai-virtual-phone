import type { MapCityKey } from "./geo";

/** 顶排快捷地点：用户自己定，存本机，最多 12 个 */
export type QuickPlace = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  zoom: number;
};

const STORAGE_KEY = "map_quick_places_v1";
export const MAX_QUICK_PLACES = 12;

export const CITY_LABEL: Record<MapCityKey, string> = { hk: "香港", sh: "上海", wx: "无锡" };

export const CITY_CENTER: Record<MapCityKey, [number, number]> = {
  hk: [22.2819, 114.154],
  sh: [31.2304, 121.4737],
  wx: [31.5697, 120.301],
};

export const DEFAULT_PLACES: QuickPlace[] = [
  { id: "hk", label: "香港", lat: 22.2819, lng: 114.154, zoom: 15.4 },
  { id: "sh", label: "上海", lat: 31.2304, lng: 121.4737, zoom: 12.6 },
  { id: "wx", label: "无锡", lat: 31.5697, lng: 120.301, zoom: 12.8 },
];

function sanitize(input: unknown): QuickPlace[] {
  if (!Array.isArray(input)) return [];
  const out: QuickPlace[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<QuickPlace>;
    if (typeof item.label !== "string" || !item.label.trim()) continue;
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lng)) continue;
    out.push({
      id: typeof item.id === "string" && item.id ? item.id : newPlaceId(),
      label: item.label.slice(0, 10),
      lat: Number(item.lat),
      lng: Number(item.lng),
      zoom: Number.isFinite(item.zoom) ? Number(item.zoom) : 14,
    });
    if (out.length >= MAX_QUICK_PLACES) break;
  }
  return out;
}

export function loadQuickPlaces(): QuickPlace[] {
  if (typeof window === "undefined") return DEFAULT_PLACES.map(p => ({ ...p }));
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const list = sanitize(JSON.parse(raw));
      if (list.length) return list;
    }
  } catch {
    // 脏数据回落到默认
  }
  return DEFAULT_PLACES.map(p => ({ ...p }));
}

export function saveQuickPlaces(list: QuickPlace[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_QUICK_PLACES)));
  } catch {
    // 配额满时静默
  }
}

export function newPlaceId(): string {
  return `p${Date.now().toString(36)}${Math.floor(Math.random() * 900 + 100)}`;
}
