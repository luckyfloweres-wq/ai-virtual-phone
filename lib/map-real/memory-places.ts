import { loadChatContacts, loadChatMessages, loadChatSessions } from "@/lib/chat-storage";
import type { ChatMessage } from "@/lib/chat-storage";

import { PLACE_RULES } from "./place-rules";

/**
 * 短期记忆里的「地点」：把每个角色最近几十条聊天翻一遍，
 * 谁最后提到过一个能在地图上定位的地名，就认为他现在在那儿。
 * 优先级只低于手动钉点，高于日程表 —— 日程是安排，短期记忆才是实际怎么过的。
 */

export type MemoryPlace = {
  charId: string;
  place: string;
  lat: number;
  lng: number;
  at: string;
  snippet: string;
};

/** 每个角色看最近多少条消息 */
const MAX_MESSAGES = 80;
/** 摘要里保留多少字上下文 */
const SNIPPET_PAD = 10;

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_PAD);
  const end = Math.min(text.length, index + length + SNIPPET_PAD);
  const head = start > 0 ? "…" : "";
  const tail = end < text.length ? "…" : "";
  return `${head}${text.slice(start, end).replace(/\s+/g, " ").trim()}${tail}`;
}

/** 一段文本里最后出现的那个可定位地名 */
function findPlace(text: string): { place: string; lat: number; lng: number; snippet: string } | null {
  const lower = text.toLowerCase();
  let best: { place: string; lat: number; lng: number; snippet: string; at: number } | null = null;
  for (const rule of PLACE_RULES) {
    if (rule.acc === "route" || rule.acc === "unknown") continue;
    const found = lower.match(rule.re);
    if (!found || found.index === undefined) continue;
    const at = found.index;
    if (!best || at >= best.at) {
      best = {
        place: rule.canon,
        lat: rule.lat,
        lng: rule.lng,
        snippet: snippetAround(text, at, found[0].length),
        at,
      };
    }
  }
  return best ? { place: best.place, lat: best.lat, lng: best.lng, snippet: best.snippet } : null;
}

function visibleMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages
    .filter(msg => msg.role === "user" || msg.role === "assistant")
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export function extractMemoryPlaces(charIds: string[]): Record<string, MemoryPlace> {
  const result: Record<string, MemoryPlace> = {};
  if (typeof window === "undefined" || !charIds.length) return result;

  let contacts: { id: string; characterId: string }[] = [];
  let sessions: { id: string; contactId: string; updatedAt: string }[] = [];
  try {
    contacts = loadChatContacts();
    sessions = loadChatSessions();
  } catch {
    return result;
  }

  const sessionByChar = new Map<string, { id: string; updatedAt: string }>();
  for (const contact of contacts) {
    const mine = sessions
      .filter(session => session.contactId === contact.id)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
    if (!mine) continue;
    const prev = sessionByChar.get(contact.characterId);
    if (!prev || prev.updatedAt < mine.updatedAt) {
      sessionByChar.set(contact.characterId, { id: mine.id, updatedAt: mine.updatedAt });
    }
  }

  for (const charId of charIds) {
    const session = sessionByChar.get(charId);
    if (!session) continue;
    let messages: ChatMessage[] = [];
    try {
      messages = visibleMessages(loadChatMessages(session.id, MAX_MESSAGES));
    } catch {
      continue;
    }
    for (const msg of messages) {
      const text = (msg.content || "").trim();
      if (!text) continue;
      const hit = findPlace(text);
      if (!hit) continue;
      result[charId] = { charId, at: msg.createdAt, ...hit };
      break;
    }
  }
  return result;
}
