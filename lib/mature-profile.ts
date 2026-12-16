/**
 * 角色的「敏感内容」档案（matureProfile）
 * 0 = 不看   1 = 偷偷看   2 = 明着看
 *
 * 判档方式：纯规则打分（不调模型、不花 token），首次进入时算一次并落 KV，
 * 之后以 KV 为准；用户在设置里手改会覆盖规则结果。
 */

export type MatureProfileLevel = 0 | 1 | 2;

export type MatureProfileRecord = {
  level: MatureProfileLevel;
  source: "rule" | "manual";
  /** 是否已解锁 X 的私密收藏（靠他在聊天里说出口） */
  vaultUnlocked: boolean;
  /** 收藏夹 4 位 PIN（不是真密码，只是剧情道具） */
  vaultPin: string;
  updatedAt: string;
};

const STORAGE_PREFIX = "ai_phone_mature_profile_";

type CharacterLike = Record<string, unknown> & { id?: string; name?: string };

function collectText(character: CharacterLike): string {
  const parts: string[] = [];
  const walk = (value: unknown, depth: number) => {
    if (depth > 3 || value == null) return;
    if (typeof value === "string") {
      parts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.slice(0, 40).forEach((item) => walk(item, depth + 1));
      return;
    }
    if (typeof value === "object") {
      Object.values(value as Record<string, unknown>)
        .slice(0, 60)
        .forEach((item) => walk(item, depth + 1));
    }
  };
  walk(character, 0);
  return parts.join(" ").slice(0, 8000);
}

const OPEN_SIGNALS = [
  "玩咖",
  "海王",
  "风流",
  "花心",
  "荤",
  "浪",
  "坦荡",
  "不避讳",
  "开放",
  "情场",
  "富二代",
  "骄纵",
  "张扬",
];

const HIDDEN_SIGNALS = [
  "禁欲",
  "闷骚",
  "克制",
  "克制自持",
  "表面正经",
  "装正经",
  "清冷",
  "洁癖",
  "正经",
  "儒雅",
  "自持",
  "端方",
  "自律",
  "矜持",
];

const CLOSED_SIGNALS = [
  "清心寡欲",
  "不近女色",
  "不近男色",
  "无性",
  "老派",
  "古板",
  "出家",
  "僧人",
  "修士",
  "孩子气",
  "未成年",
  "高中",
];

function scoreText(text: string, signals: string[]): number {
  let score = 0;
  for (const signal of signals) {
    if (text.includes(signal)) score += 1;
  }
  return score;
}

export function deriveMatureProfileLevel(character: CharacterLike): MatureProfileLevel {
  const text = collectText(character);
  const open = scoreText(text, OPEN_SIGNALS);
  const hidden = scoreText(text, HIDDEN_SIGNALS);
  const closed = scoreText(text, CLOSED_SIGNALS);
  const age = Number(text.match(/年龄[：:_\s]*(\d{1,2})/)?.[1] ?? 0);

  if (closed >= 2) return 0;
  if (age > 0 && age < 20) return 0;
  if (open >= 1) return 2;
  if (hidden >= 1) return 1;
  return 1;
}

function buildVaultPin(characterId: string): string {
  let hash = 0;
  for (let i = 0; i < characterId.length; i += 1) {
    hash = (hash * 131 + characterId.charCodeAt(i)) % 10000;
  }
  return String(hash || 7).padStart(4, "0");
}

function storageKey(characterId: string): string {
  return `${STORAGE_PREFIX}${characterId}`;
}

function readRecord(characterId: string): MatureProfileRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(characterId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MatureProfileRecord>;
    if (typeof parsed.level !== "number") return null;
    return {
      level: (Math.max(0, Math.min(2, parsed.level)) as MatureProfileLevel) ?? 1,
      source: parsed.source === "manual" ? "manual" : "rule",
      vaultUnlocked: Boolean(parsed.vaultUnlocked),
      vaultPin: typeof parsed.vaultPin === "string" && parsed.vaultPin.length === 4 ? parsed.vaultPin : buildVaultPin(characterId),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeRecord(characterId: string, record: MatureProfileRecord) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(characterId), JSON.stringify(record));
  } catch {
    // localStorage 满了也不影响主流程
  }
}

/** 读取档位；没有记录时用规则算一次并落库 */
export function loadMatureProfile(character: CharacterLike): MatureProfileRecord {
  const characterId = String(character.id ?? "unknown");
  const existing = readRecord(characterId);
  if (existing) return existing;
  const record: MatureProfileRecord = {
    level: deriveMatureProfileLevel(character),
    source: "rule",
    vaultUnlocked: false,
    vaultPin: buildVaultPin(characterId),
    updatedAt: new Date().toISOString(),
  };
  writeRecord(characterId, record);
  return record;
}

export function setMatureProfileLevel(character: CharacterLike, level: MatureProfileLevel): MatureProfileRecord {
  const characterId = String(character.id ?? "unknown");
  const current = loadMatureProfile(character);
  const next: MatureProfileRecord = { ...current, level, source: "manual", updatedAt: new Date().toISOString() };
  writeRecord(characterId, next);
  return next;
}

export function unlockMatureVault(character: CharacterLike): MatureProfileRecord {
  const characterId = String(character.id ?? "unknown");
  const current = loadMatureProfile(character);
  const next: MatureProfileRecord = { ...current, vaultUnlocked: true, updatedAt: new Date().toISOString() };
  writeRecord(characterId, next);
  return next;
}

export function getMatureProfileLabel(level: MatureProfileLevel): string {
  if (level === 0) return "已关闭";
  if (level === 1) return "已开启（私密）";
  return "已开启";
}

/** 给 prompt 用的一句描述，别在界面显示 */
export function describeMatureProfileForPrompt(record: MatureProfileRecord, characterName: string): string {
  if (record.level === 0) {
    return `${characterName} 对成人向内容毫无兴趣，手机里不存在这一类内容，被问到会明确表示不感兴趣甚至不悦。`;
  }
  if (record.level === 1) {
    return `${characterName} 表面上从不提及，但手机里藏着这一类内容：主页干净，只在私密收藏、部分点赞和深夜搜索里出现。被发现时会尴尬、否认、迅速切走。`;
  }
  return `${characterName} 对此坦然不避讳：主页点赞里就有擦边内容，也会转发和评论。被撞见不会否认，甚至反过来调侃。`;
}

export function isMatureContentAllowed(level: MatureProfileLevel): boolean {
  return level > 0;
}

/** 硬红线：任何档位都不生成 */
export const MATURE_HARD_BLOCK_TERMS = [
  "未成年",
  "未成年",
  "小学生",
  "初中生",
  "儿童",
  "幼",
  "亲生",
  "父女",
  "母女",
  "母子",
  "父子",
  "兽交",
];

export function containsHardBlockTerm(text: string): boolean {
  return MATURE_HARD_BLOCK_TERMS.some((term) => term && text.includes(term));
}
