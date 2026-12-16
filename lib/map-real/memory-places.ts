import { loadNativeTimeline } from "@/lib/short-term-assembler";
import type { NativeTimelineEntry } from "@/lib/short-term-assembler";

import { PLACE_RULES, locate } from "./place-rules";

/**
 * 短期记忆里的「地点」。
 *
 * 和仓库里日程读短期记忆用的是同一份数据：loadNativeTimeline(characterId)
 * —— 聊天、朋友圈、日记、小剧场、查手机等都汇成一条时间线，最新的在最前面。
 * 做法就是顺着这条时间线从新往旧翻，谁最后提到过一个能落图的地名，
 * 他现在就在那儿。优先级只低于手动钉点，高于日程表。
 */

export type MemoryPlace = {
  charId: string;
  place: string;
  lat: number;
  lng: number;
  at: string;
  snippet: string;
};

/** 每个角色翻时间线最多看多少条 */
const MAX_ENTRIES = 200;
const SNIPPET_PAD = 12;

/** 时间线里出现过的、日历上真用过的地点名 —— 比规则表更贴合本机数据 */
type KnownPlace = { name: string; lat: number; lng: number; acc: string };

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_PAD);
  const end = Math.min(text.length, index + length + SNIPPET_PAD);
  const head = start > 0 ? "…" : "";
  const tail = end < text.length ? "…" : "";
  return `${head}${text.slice(start, end).replace(/\s+/g, " ").trim()}${tail}`;
}

function buildKnownPlaces(names: string[]): KnownPlace[] {
  const out: KnownPlace[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const clean = (name || "").trim();
    if (clean.length < 2 || seen.has(clean)) continue;
    seen.add(clean);
    try {
      const q = locate(clean);
      if (!q) continue;
      out.push({ name: clean, lat: q.lat, lng: q.lng, acc: q.acc });
    } catch {
      // 单条算不出来就跳过
    }
  }
  // 长的先匹配，避免「中环」抢掉「中环 IFC」
  out.sort((a, b) => b.name.length - a.name.length);
  return out;
}

function matchIn(
  text: string,
  known: KnownPlace[],
): { place: string; lat: number; lng: number; snippet: string } | null {
  const lower = text.toLowerCase();

  // 1) 本机日历里真用过的地点名，按出现位置取最后一个
  let best: { place: string; lat: number; lng: number; snippet: string; at: number } | null = null;
  for (const item of known) {
    let from = 0;
    let idx = -1;
    // 找到最后一次出现的位置
    for (;;) {
      const hit = lower.indexOf(item.name.toLowerCase(), from);
      if (hit < 0) break;
      idx = hit;
      from = hit + item.name.length;
    }
    if (idx < 0) continue;
    if (!best || idx >= best.at) {
      best = {
        place: item.name,
        lat: item.lat,
        lng: item.lng,
        snippet: snippetAround(text, idx, item.name.length),
        at: idx,
      };
    }
  }
  if (best) return { place: best.place, lat: best.lat, lng: best.lng, snippet: best.snippet };

  // 2) 规则表兜底（机场、酒店、商圈这类通名）
  for (const rule of PLACE_RULES) {
    if (rule.acc === "route" || rule.acc === "unknown") continue;
    const found = lower.match(rule.re);
    if (!found || found.index === undefined) continue;
    return {
      place: rule.canon,
      lat: rule.lat,
      lng: rule.lng,
      snippet: snippetAround(text, found.index, found[0].length),
    };
  }
  return null;
}

function newestFirst(entries: NativeTimelineEntry[]): NativeTimelineEntry[] {
  return entries
    .filter(entry => entry && entry.content && entry.timestamp)
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
}

/**
 * @param charIds 要算的角色
 * @param knownPlaceNames 本机日历/常驻里出现过的地方名，作为匹配词库
 */
export function extractMemoryPlaces(
  charIds: string[],
  knownPlaceNames: string[] = [],
): Record<string, MemoryPlace> {
  const result: Record<string, MemoryPlace> = {};
  if (typeof window === "undefined" || !charIds.length) return result;
  const known = buildKnownPlaces(knownPlaceNames);

  for (const charId of charIds) {
    let entries: NativeTimelineEntry[] = [];
    try {
      entries = newestFirst(loadNativeTimeline(charId));
    } catch {
      continue;
    }
    if (entries.length > MAX_ENTRIES) entries = entries.slice(0, MAX_ENTRIES);
    for (const entry of entries) {
      const hit = matchIn(entry.content, known);
      if (!hit) continue;
      result[charId] = { charId, at: entry.timestamp, place: hit.place, lat: hit.lat, lng: hit.lng, snippet: hit.snippet };
      break;
    }
  }
  return result;
}
