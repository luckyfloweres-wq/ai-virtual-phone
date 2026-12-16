import type { GenerationParameterKey, PresetConfig, PresetLayerMode, Prompt, PromptOrderEntry } from "./settings-types";

/**
 * 预设分层：系统层（内置预设，含系统段与各 App 段）常驻，自定义预设作为「叠加层」或「整套替换」。
 *
 * 这一层只做纯数据合成，不读写存储、不依赖 window：
 * 合成结果只用于生成时喂给组装器，永远不回写，避免覆盖用户真正的预设。
 */

/** 系统层里不允许被自定义预设覆写或删除的底座条目。 */
export const PROTECTED_PRESET_IDENTIFIERS = new Set([
    "main",
    "chat_immersion_instruction",
    "shortTermMemory",
    "chatHistory",
    "worldInfoBefore",
    "worldInfoAfter",
    "charDescription",
    "charPersonality",
    "personaDescription",
    "characterRelations",
    "memoryCore",
    "memoryLongTerm",
]);

/** 聊天记录分界标记：追加的新条目一律插在它前面，避免跑到历史记录之后。 */
const DIVIDER_IDENTIFIERS = new Set(["shortTermMemory", "chatHistory"]);

export function resolvePresetLayerMode(preset: PresetConfig | null | undefined): PresetLayerMode {
    if (!preset || preset.builtIn) return "replace";
    return preset.layerMode === "overlay" ? "overlay" : "replace";
}

/** 内置预设默认锁住；自定义预设永远可编辑。 */
export function isPresetLocked(preset: PresetConfig | null | undefined): boolean {
    if (!preset || !preset.builtIn) return false;
    return preset.locked !== false;
}

function overlayPromptValue(overlay: PresetConfig): Partial<PresetConfig> {
    const allowed = new Set<GenerationParameterKey>(overlay.enabled_generation_parameters ?? []);
    const result: Partial<PresetConfig> = {};
    const assignNumber = (key: GenerationParameterKey, field: keyof PresetConfig) => {
        if (!allowed.has(key)) return;
        const value = overlay[field];
        if (typeof value === "number" && Number.isFinite(value)) {
            (result as Record<string, number>)[field as string] = value;
        }
    };
    assignNumber("temperature", "temperature");
    assignNumber("top_p", "top_p");
    assignNumber("top_k", "top_k");
    assignNumber("min_p", "min_p");
    assignNumber("top_a", "top_a");
    assignNumber("repetition_penalty", "repetition_penalty");
    assignNumber("frequency_penalty", "frequency_penalty");
    assignNumber("presence_penalty", "presence_penalty");
    assignNumber("max_tokens", "openai_max_tokens");
    return result;
}

export type PresetMergeReport = {
    overridden: string[];
    appended: string[];
    ignored: string[];
};

/**
 * 系统层 + 自定义叠加层。
 *
 * 规则（保守，宁可少改不可乱改）：
 * 1. 底座条目（main / 沉浸指令 / 各类 marker / 角色卡 / 记忆）只允许系统层给出，自定义里同名一律忽略；
 * 2. 其余同名条目由自定义覆写内容与启用状态，位置仍留在系统层原来的位置上；
 * 3. 自定义独有的条目追加到 shortTermMemory / chatHistory 分界之前；
 * 4. 采样参数只有写在自定义的「发送参数」白名单里才生效，否则沿用系统层。
 */
export function mergePresetLayers(base: PresetConfig, overlay: PresetConfig): PresetConfig {
    const basePrompts = base.prompts ?? [];
    const baseOrder: PromptOrderEntry[] = base.prompt_order?.length
        ? base.prompt_order.map(entry => ({ ...entry }))
        : basePrompts.map(prompt => ({ identifier: prompt.identifier, enabled: prompt.enabled !== false }));
    const baseById = new Map(basePrompts.map(prompt => [prompt.identifier, prompt] as const));

    const replacements = new Map<string, Prompt>();
    const appended: Prompt[] = [];
    const appendedEnabled = new Map<string, boolean>();

    for (const overlayPrompt of overlay.prompts ?? []) {
        const identifier = overlayPrompt.identifier;
        if (!identifier) continue;
        // 保护只在「系统层真的有这一条」时生效：底座没占用的 id（如酒馆预设的 main/nsfw）允许作为新条目追加
        if (overlayPrompt.marker) continue;
        if (PROTECTED_PRESET_IDENTIFIERS.has(identifier) && baseById.has(identifier)) continue;
        const origin = baseById.get(identifier);
        if (origin) {
            replacements.set(identifier, {
                ...origin,
                identifier,
                name: overlayPrompt.name || origin.name,
                role: overlayPrompt.role || origin.role,
                content: overlayPrompt.content,
                enabled: overlayPrompt.enabled !== false,
                tags: overlayPrompt.tags && overlayPrompt.tags.length > 0 ? overlayPrompt.tags : origin.tags,
            });
            continue;
        }
        appended.push({ ...overlayPrompt, marker: false });
        appendedEnabled.set(identifier, overlayPrompt.enabled !== false);
    }

    const prompts = basePrompts.map(prompt => replacements.get(prompt.identifier) ?? prompt);
    const orderedBase = baseOrder.map(entry => {
        const replacement = replacements.get(entry.identifier);
        return replacement ? { ...entry, enabled: replacement.enabled } : entry;
    });
    const appendedOrder: PromptOrderEntry[] = appended.map(prompt => ({
        identifier: prompt.identifier,
        enabled: appendedEnabled.get(prompt.identifier) !== false,
    }));
    const dividerIndex = orderedBase.findIndex(entry => DIVIDER_IDENTIFIERS.has(entry.identifier));
    const promptOrder = dividerIndex >= 0
        ? [...orderedBase.slice(0, dividerIndex), ...appendedOrder, ...orderedBase.slice(dividerIndex)]
        : [...orderedBase, ...appendedOrder];

    const stripTexts = [...new Set([...(base.strip_texts ?? []), ...(overlay.strip_texts ?? [])])];

    return {
        ...base,
        ...overlayPromptValue(overlay),
        strip_texts: stripTexts.length > 0 ? stripTexts : undefined,
        prompts: [...prompts, ...appended],
        prompt_order: promptOrder,
        // 身份信息保留系统层：合成结果只用于生成，绝不能写回存储
        id: base.id,
        name: base.name,
        description: base.description,
        builtIn: base.builtIn,
        builtInVersion: base.builtInVersion,
        locked: base.locked,
        editedAt: base.editedAt,
        layerMode: base.layerMode,
    };
}

/** 给 UI 用的合并预演：只统计会被覆写 / 追加 / 忽略的条目。 */
export function describePresetMerge(base: PresetConfig | null | undefined, overlay: PresetConfig | null | undefined): PresetMergeReport {
    const report: PresetMergeReport = { overridden: [], appended: [], ignored: [] };
    if (!base || !overlay) return report;
    const baseIds = new Set((base.prompts ?? []).map(prompt => prompt.identifier));
    for (const prompt of overlay.prompts ?? []) {
        if (!prompt.identifier) continue;
        if (prompt.marker) report.ignored.push(prompt.identifier);
        else if (PROTECTED_PRESET_IDENTIFIERS.has(prompt.identifier) && baseIds.has(prompt.identifier)) report.ignored.push(prompt.identifier);
        else if (baseIds.has(prompt.identifier)) report.overridden.push(prompt.identifier);
        else report.appended.push(prompt.identifier);
    }
    return report;
}

/**
 * 内置预设版本升级时的合并。
 *
 * 用户没改过 → 走原有的「整套换新 + 保留 App 段」；
 * 用户改过 → 保留用户这一份的正文与顺序，只把新版本里多出来的条目补进来。
 * 这样升级永远不会把用户手改的段落冲掉。
 */
export function mergeBuiltinUpgrade(fresh: PresetConfig, previous: PresetConfig): PresetConfig {
    if (!previous.editedAt) return fresh;
    const previousIds = new Set((previous.prompts ?? []).map(prompt => prompt.identifier));
    const added = (fresh.prompts ?? []).filter(prompt => !previousIds.has(prompt.identifier));
    const order: PromptOrderEntry[] = previous.prompt_order?.length
        ? previous.prompt_order.map(entry => ({ ...entry }))
        : (previous.prompts ?? []).map(prompt => ({ identifier: prompt.identifier, enabled: prompt.enabled !== false }));
    if (added.length === 0) {
        return {
            ...previous,
            builtInVersion: fresh.builtInVersion,
            pendingBuiltinAdditions: undefined,
        };
    }
    const addedOrder = added.map(prompt => ({ identifier: prompt.identifier, enabled: prompt.enabled !== false }));
    const dividerIndex = order.findIndex(entry => DIVIDER_IDENTIFIERS.has(entry.identifier));
    const promptOrder = dividerIndex >= 0
        ? [...order.slice(0, dividerIndex), ...addedOrder, ...order.slice(dividerIndex)]
        : [...order, ...addedOrder];
    return {
        ...previous,
        builtInVersion: fresh.builtInVersion,
        prompts: [...(previous.prompts ?? []), ...added],
        prompt_order: promptOrder,
        pendingBuiltinAdditions: added.map(prompt => prompt.identifier),
    };
}

/** 聊天信息面板里那行「当前生效」的文案。 */
export function describeActivePreset(
    builtin: PresetConfig | null | undefined,
    chosen: PresetConfig | null | undefined,
): string {
    const systemVersion = builtin?.builtInVersion ?? 0;
    const systemLabel = systemVersion > 0 ? `系统 v${systemVersion}` : "系统预设";
    if (!chosen || chosen.builtIn) return systemLabel;
    if (resolvePresetLayerMode(chosen) === "replace") return `整套替换 · ${chosen.name || "自定义预设"}`;
    return `${systemLabel} + 你的「${chosen.name || "自定义预设"}」`;
}

// ─── 语境 tag 适配 ───────────────────────────────────────────
// 组装器只收「条目 tags ⊆ 当前语境 tags」的条目（llm-prompt-assembler:755）。
// 群聊的语境是 ["group_chat","text"]，单聊是 ["chat","text"]，
// 所以给群聊选一份标着 chat 的预设时，绝大多数条目根本不会进提示词——
// 面板要能提前算出「本会话可用几条」，并允许把对话类条目的 tag 一次性改到当前语境。

/** 只改「对话类」条目的 tag，动态/朋友圈/共振/查手机这些专用条目不动。 */
const DIALOGUE_SCOPE_TAGS = new Set(["chat", "group_chat"]);
/** 带这些 tag 的条目是「模式专用」的（线下/视频/朋友圈/查手机），语境补齐不能碰，否则会改坏它们在原模式里的生效。 */
const MODE_SPECIFIC_TAGS = new Set(["offline", "video", "moments", "post", "checkphone", "assets"]);

export function promptMatchesTags(prompt: Pick<Prompt, "tags">, activeTags: string[]): boolean {
    const tags = prompt.tags && prompt.tags.length > 0 ? prompt.tags : [];
    if (tags.length === 0) return true; // 不打 tag = 全场景常驻
    return tags.every(tag => activeTags.includes(tag));
}

export function isDialogueScopedPrompt(prompt: Pick<Prompt, "tags">): boolean {
    const tags = prompt.tags ?? [];
    if (tags.some(tag => MODE_SPECIFIC_TAGS.has(tag))) return false;
    return tags.some(tag => DIALOGUE_SCOPE_TAGS.has(tag));
}

export type PresetTagReport = {
    total: number;
    /** 在本语境下会进提示词的条数 */
    active: number;
    /** 因 tag 不匹配被跳过、且属于对话类（可以一键补齐）的条数 */
    retaggable: number;
};

export function summarizePresetTags(
    preset: PresetConfig | null | undefined,
    activeTags: string[],
): PresetTagReport {
    const prompts = preset?.prompts ?? [];
    let active = 0;
    let retaggable = 0;
    for (const prompt of prompts) {
        if (promptMatchesTags(prompt, activeTags)) {
            active += 1;
            continue;
        }
        if (isDialogueScopedPrompt(prompt)) retaggable += 1;
    }
    return { total: prompts.length, active, retaggable };
}

/** 把对话类条目的 tag 统一改成当前语境（其余条目原样保留）。返回新的 prompts，不改入参。 */
export function retagDialoguePrompts(
    preset: PresetConfig,
    activeTags: string[],
): { prompts: Prompt[]; changed: number } {
    let changed = 0;
    // 语境里的对话标识（群聊是 group_chat，单聊是 chat），补 tag 时只保留落在当前语境内的其它 tag
    const dialogueTag = activeTags.includes("group_chat") ? "group_chat" : "chat";
    const prompts = (preset.prompts ?? []).map(prompt => {
        if (!isDialogueScopedPrompt(prompt)) return prompt;
        if (promptMatchesTags(prompt, activeTags)) return prompt;
        changed += 1;
        const kept = (prompt.tags ?? []).filter(tag => !DIALOGUE_SCOPE_TAGS.has(tag) && activeTags.includes(tag));
        return { ...prompt, tags: [dialogueTag, ...kept.filter(tag => tag !== dialogueTag)] };
    });
    return { prompts, changed };
}
