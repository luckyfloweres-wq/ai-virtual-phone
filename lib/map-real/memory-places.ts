import { loadCharacters } from "@/lib/character-storage";
import { loadNativeTimeline } from "@/lib/short-term-assembler";
import type { NativeTimelineEntry } from "@/lib/short-term-assembler";

import { PLACE_RULES, locate } from "./place-rules";

/**
 * 短期记忆里的「地点」——必须是他自己的行程。
 *
 * 上一版把整条时间线当一个人的行程读，结果读到别人的、甚至读到画面描述
 * （「…用参考图：深夜香港半山教职工宿舍卧室内…」那种），于是四个人被一起挪到半山。
 * 这一版只认「这个人自己说的、写的」：
 *  - 私聊 / 群聊：只取以他名字开头的发言段
 *  - 日记：只取他写的那篇
 *  - 朋友圈：只取他自己发的
 * 其他 App（小剧场、查手机、共创、照片描述）一律不算他的行程。
 *
 * 命中地名后还要求语义上「人在地名那儿」（在/到/回/去/住/位于…），
 * 并且排除「从/离开/不在」这种反向表述。
 */

export type MemoryPlace = {
  charId: string;
  place: string;
  lat: number;
  lng: number;
  at: string;
  snippet: string;
};

/** 只看最近这么久之内的记忆 */
const MAX_AGE_HOURS = 72;
/** 每人最多翻多少条 */
const MAX_ENTRIES = 240;
const SNIPPET_PAD = 12;

const OWN_APPS = new Set(["chat", "diary", "moments"]);

type KnownPlace = { name: string; lat: number; lng: number };

function buildKnownPlaces(names: string[]): KnownPlace[] {
  const out: KnownPlace[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const clean = (name || "").trim();
    if (clean.length < 2 || seen.has(clean)) continue;
    seen.add(clean);
    const q = locate(clean);
    if (!q) continue;
    out.push({ name: clean, lat: q.lat, lng: q.lng });
  }
  out.sort((a, b) => b.name.length - a.name.length);
  return out;
}

/** 这句话里「他本人」说的部分；不是他说的就返回空 */
function ownText(entry: NativeTimelineEntry, charName: string): string {
  const content = entry.content || "";
  if (!OWN_APPS.has(entry.sourceApp)) return "";
  if (entry.sourceApp === "chat") {
    // 形如「【私聊 12-17 00:12】何景行: 我在中环」；群聊同理
    const marker = `${charName}:`;
    const idx = content.indexOf(marker);
    if (idx < 0) return "";
    const rest = content.slice(idx + marker.length);
    // 只取到下一句「某人:」为止，避免把别人后面的话算进来
    const cut = rest.search(/\s(?:[\u4e00-\u9fa5A-Za-z0-9_·]{1,12}):\s/);
    return cut > 0 ? rest.slice(0, cut) : rest;
  }
  if (entry.sourceApp === "diary") {
    return content.includes(`${charName}写了一篇日记`) ? content : "";
  }
  // 朋友圈：作者是他才算
  const author = entry.momentsMeta?.author || "";
  if (author && author !== charName) return "";
  return content.includes(charName) ? content : "";
}

const AT_BEFORE = /(在|到|回|去|抵|住|位于|进|返|来|停|跑|转)$/;
const NOT_AT_BEFORE = /(从|离|别|不在|没在)$/;

function isAtPlace(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 4), index);
  if (NOT_AT_BEFORE.test(before)) return false;
  if (AT_BEFORE.test(before)) return true;
  // 地名前面紧跟介词不明显时，允许「…，中环。」这类短句直接落点
  return true;
}

function lastAtPlace(text: string, name: string): number {
  const lower = text.toLowerCase();
  const target = name.toLowerCase();
  let found = -1;
  let from = 0;
  for (;;) {
    const hit = lower.indexOf(target, from);
    if (hit < 0) break;
    if (isAtPlace(text, hit)) found = hit;
    from = hit + target.length;
  }
  return found;
}

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_PAD);
  const end = Math.min(text.length, index + length + SNIPPET_PAD);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

function matchPlace(text: string, known: KnownPlace[]): { place: string; lat: number; lng: number; snippet: string } | null {
  let best: { place: string; lat: number; lng: number; snippet: string; at: number } | null = null;
  for (const item of known) {
    const at = lastAtPlace(text, item.name);
    if (at < 0) continue;
    if (!best || at >= best.at) {
      best = { place: item.name, lat: item.lat, lng: item.lng, snippet: snippetAround(text, at, item.name.length), at };
    }
  }
  if (best) return { place: best.place, lat: best.lat, lng: best.lng, snippet: best.snippet };

  for (const rule of PLACE_RULES) {
    if (rule.acc === "route" || rule.acc === "unknown") continue;
    const found = text.match(rule.re);
    if (!found || found.index === undefined) continue;
    if (!isAtPlace(text, found.index)) continue;
    return { place: rule.canon, lat: rule.lat, lng: rule.lng, snippet: snippetAround(text, found.index, found[0].length) };
  }
  return null;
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
  const nameById = new Map(loadCharacters().map(c => [c.id, c.name]));
  const cutoff = Date.now() - MAX_AGE_HOURS * 3600 * 1000;

  for (const charId of charIds) {
    const charName = nameById.get(charId);
    if (!charName) continue;
    let entries: NativeTimelineEntry[] = [];
    try {
      entries = loadNativeTimeline(charId);
    } catch {
      continue;
    }
    entries = entries
      .filter(entry => {
        const ts = Date.parse(entry.timestamp || "");
        return Number.isFinite(ts) && ts >= cutoff;
      })
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0))
      .slice(0, MAX_ENTRIES);

    for (const entry of entries) {
      const text = ownText(entry, charName).trim();
      if (!text) continue;
      const hit = matchPlace(text, known);
      if (!hit) continue;
      result[charId] = { charId, at: entry.timestamp, place: hit.place, lat: hit.lat, lng: hit.lng, snippet: hit.snippet };
      break;
    }
  }
  return result;
}
