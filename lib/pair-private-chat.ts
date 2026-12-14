// 两人会话 = 私聊（pair private chat）
//
// 产品口径：围观三个人以上才叫围观群；围观两个人，其实是这两个角色的一对一私聊，
// 只是用户在偷看。所以「成员数正好 2」的群会话，在界面文案、提示词、查手机里
// 都按私聊处理 —— 不出现「群」「群主」「管理员」「第几个成员」这些词。
//
// 单一开关：sessionMemberCount(session) === 2。三人以上一律不碰。

import type { ChatSession } from "./chat-storage";

/** 会话总人数：围观会话不含用户本人，普通群会话要把用户算进去。 */
export function sessionMemberCount(session: Pick<ChatSession, "isGroup" | "isSpectator" | "participantIds">): number {
  const ids = Array.isArray(session.participantIds) ? session.participantIds.length : 0;
  return Math.max(ids + (session.isSpectator ? 0 : 1), 0);
}

/** 这个群会话是不是「两人私聊」。非群会话永远返回 false（那是普通单聊）。 */
export function isPairPrivateSession(
  session: Pick<ChatSession, "isGroup" | "isSpectator" | "participantIds"> | null | undefined,
): boolean {
  if (!session || !session.isGroup) return false;
  return sessionMemberCount(session) === 2;
}

/** 私聊标题：改过名用自定义名，没改名就用「A × B」。 */
export function buildPairPrivateTitle(names: string[], customName?: string): string {
  const clean = names.map((n) => String(n || "").trim()).filter(Boolean);
  const custom = String(customName || "").trim();
  const auto = clean.length === 2 ? `${clean[0]} × ${clean[1]}` : clean.join(" × ");
  // 默认群名（如「和XX的群聊」）带「群」字，一律不认，直接用「A × B」
  const isDefaultGroupName = !custom || custom.includes("群") || custom === clean.join("、");
  if (!isDefaultGroupName) return custom;
  return auto || "私聊";
}

/**
 * 给模型看的私聊语境。两人围观会话原本按「群聊」组织提示词，模型会自行脑补群主、
 * 第三方成员、@所有人；这里把口径一次性扳正。
 */
export function buildPairPrivatePromptFragment(names: string[]): string {
  const clean = names.map((n) => String(n || "").trim()).filter(Boolean);
  const pair = clean.length === 2 ? `${clean[0]} 和 ${clean[1]}` : (clean.join(" 和 ") || "这两位角色");
  return [
    "<pair_private_chat>",
    `这是 ${pair} 之间的微信一对一私聊窗口，不是群聊，也没有任何「群」的存在：没有群名、没有群主、没有管理员、没有第三个成员。`,
    "## 铁律",
    "- 上文里所有「群」「群聊」「群成员」「群里」一律按「你们俩的私聊」理解，不要再使用这些词。",
    "- 只有这两位角色可以发言，绝不能出现第三个人，也不要@任何人。",
    "- 不要疑惑「为什么只有我们俩」「怎么还建了个群」——在你们的认知里，这就是一个普通的单聊窗口，对方只有一个人。",
    "- 输出格式不变：每条发言仍以 [角色名]: 开头，同一个角色的多条消息用空行分隔。",
    "## 语气",
    "- 一对一私聊比群里更私密、更直接，可以更放松、更尖锐、更暧昧，也可以翻旧账、说只有两个人能听的话。",
    "- 对话必须由这两位角色互相接话推进，不要互相客套凑数，也不要轮流汇报。",
    "</pair_private_chat>",
  ].join("\n");
}
