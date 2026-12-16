/**
 * 酒馆（SillyTavern）预设 → float 预设的预处理。
 *
 * 两边的字段名本来就几乎一致（injection_position / injection_depth / openai_max_context …），
 * 真正的差别只有三处：
 *   1. prompt_order：酒馆是 [{ character_id, order: [{identifier, enabled}] }] 套一层，float 是扁平表；
 *   2. prompts 条目：酒馆常缺 enabled / 缺 role / role 是数字，float 要求齐全；
 *   3. 外壳：酒馆多一堆 API 字段与 extensions，float 只需要预设本体。
 *
 * 转换只产出「float 形状的普通对象」，直接交给 parsePresetFromJson 落库；
 * 正则、depth_prompt、tavern_helper 这类扩展不导入，只在报告里列出条数。
 */

const TAVERN_MARKER_FIELDS = ["chat_completion_source", "openai_model", "claude_model", "prompt_order", "prompts", "extensions"];

const PASSTHROUGH_NUMBER_FIELDS = [
    "temperature", "top_p", "top_k", "min_p", "top_a",
    "frequency_penalty", "presence_penalty", "repetition_penalty",
    "openai_max_tokens", "openai_max_context", "names_behavior",
];

const PASSTHROUGH_STRING_FIELDS = [
    "wi_format", "scenario_format", "personality_format", "impersonation_prompt",
    "new_chat_prompt", "new_group_chat_prompt", "send_if_empty",
];

const PASSTHROUGH_BOOLEAN_FIELDS = ["wrap_in_quotes", "max_context_unlocked"];

/** float 组装器真正认识、或酒馆与 float 同名的宏。其余宏一律进「未识别」清单。 */
const KNOWN_MACROS = new Set([
    "char", "user",
    "affinity", "state", "match", "tools", "groupTools", "stickerExample", "customStickers",
    "musicCloud", "musicLocal", "musicOnlineHint",
]);

export type TavernConversionReport = {
    promptCount: number;
    enabledCount: number;
    appendedByDefault: number;
    droppedExtensions: string[];
    unknownMacros: string[];
    renamedIdentifiers: string[];
};

export type TavernConversionResult = {
    preset: Record<string, unknown>;
    report: TavernConversionReport;
};

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** 是不是酒馆预设：有 prompt_order 的嵌套结构，或有 prompts[].identifier 而没有 float 的 builtIn 标记。 */
export function isTavernPreset(raw: unknown): boolean {
    const obj = asRecord(raw);
    if (!obj) return false;
    if ("builtIn" in obj || "builtInVersion" in obj) return false;
    const order = obj.prompt_order;
    if (Array.isArray(order) && order.some(entry => !!asRecord(entry)?.order)) return true;
    const prompts = obj.prompts;
    if (Array.isArray(prompts) && prompts.some(entry => {
        const item = asRecord(entry);
        return !!item && typeof item.identifier === "string";
    })) {
        // float 导出的预设也长这样：靠酒馆专有字段（extensions / 采样之外的一堆 API 键）区分
        const hasTavernField = TAVERN_MARKER_FIELDS.some(field => field in obj) && "extensions" in obj;
        return hasTavernField || Array.isArray(order) && order.length > 0 && !!asRecord(order[0])?.character_id;
    }
    return false;
}

function normalizeRole(value: unknown): "system" | "user" | "assistant" {
    if (value === "user" || value === 1) return "user";
    if (value === "assistant" || value === 2) return "assistant";
    return "system";
}

function toNumber(value: unknown, fallback: number): number {
    const num = typeof value === "string" ? Number(value) : value;
    return typeof num === "number" && Number.isFinite(num) ? num : fallback;
}

/** 把酒馆的 prompt_order 拍平成 float 的 [{identifier, enabled}]。 */
function flattenPromptOrder(rawOrder: unknown): Array<{ identifier: string; enabled: boolean }> {
    if (!Array.isArray(rawOrder)) return [];
    const result: Array<{ identifier: string; enabled: boolean }> = [];
    const seen = new Set<string>();
    const pushEntry = (entry: unknown) => {
        const item = asRecord(entry);
        if (!item || typeof item.identifier !== "string" || !item.identifier) return;
        if (seen.has(item.identifier)) return;
        seen.add(item.identifier);
        result.push({ identifier: item.identifier, enabled: item.enabled !== false });
    };
    for (const entry of rawOrder) {
        const item = asRecord(entry);
        if (!item) continue;
        if (Array.isArray(item.order)) item.order.forEach(pushEntry);
        else pushEntry(item);
    }
    return result;
}

function collectMacros(text: string, into: Set<string>) {
    const matches = text.matchAll(/\{\{\s*([a-zA-Z_][\w]*)\s*\}\}/g);
    for (const match of matches) {
        const name = match[1];
        if (!KNOWN_MACROS.has(name)) into.add(name);
    }
}

export function convertTavernPreset(text: string, fallbackName = "酒馆预设"): TavernConversionResult | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const obj = asRecord(raw);
    if (!obj || !isTavernPreset(obj)) return null;

    const rawPrompts = Array.isArray(obj.prompts) ? obj.prompts : [];
    const unknownMacros = new Set<string>();
    const prompts: Array<Record<string, unknown>> = [];
    const seenIds = new Set<string>();
    let enabledCount = 0;

    rawPrompts.forEach((entry, index) => {
        const item = asRecord(entry);
        if (!item) return;
        const identifier = typeof item.identifier === "string" && item.identifier
            ? item.identifier
            : `tavern_prompt_${index + 1}`;
        if (seenIds.has(identifier)) return;
        seenIds.add(identifier);
        const content = typeof item.content === "string" ? item.content : "";
        const marker = item.marker === true;
        const enabled = item.enabled !== false;
        if (enabled && !marker) enabledCount += 1;
        if (content) collectMacros(content, unknownMacros);
        prompts.push({
            identifier,
            name: typeof item.name === "string" && item.name ? item.name : identifier,
            role: normalizeRole(item.role),
            content,
            injection_depth: Math.max(0, Math.round(toNumber(item.injection_depth, 0))),
            injection_position: toNumber(item.injection_position, 0) === 1 ? 1 : 0,
            injection_order: Math.round(toNumber(item.injection_order, 100)),
            enabled,
            system_prompt: item.system_prompt === true,
            marker,
            forbid_overrides: item.forbid_overrides === true,
        });
    });

    // 顺序：先按酒馆给的顺序，再把没出现在顺序表里的条目按原数组顺序接上
    const orderedIds = flattenPromptOrder(obj.prompt_order).filter(entry => seenIds.has(entry.identifier));
    const orderedSet = new Set(orderedIds.map(entry => entry.identifier));
    const promptOrder = [
        ...orderedIds,
        ...prompts
            .filter(prompt => !orderedSet.has(prompt.identifier as string))
            .map(prompt => ({ identifier: prompt.identifier as string, enabled: prompt.enabled !== false })),
    ];

    const preset: Record<string, unknown> = {
        name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : fallbackName,
        description: "由酒馆预设转换导入",
        layerMode: "replace",
        prompts,
        prompt_order: promptOrder,
    };
    for (const field of PASSTHROUGH_NUMBER_FIELDS) {
        if (typeof obj[field] === "number") preset[field] = obj[field];
    }
    for (const field of PASSTHROUGH_STRING_FIELDS) {
        if (typeof obj[field] === "string") preset[field] = obj[field];
    }
    for (const field of PASSTHROUGH_BOOLEAN_FIELDS) {
        if (typeof obj[field] === "boolean") preset[field] = obj[field];
    }

    const extensions = asRecord(obj.extensions);
    const droppedExtensions = extensions
        ? Object.keys(extensions).filter(key => {
            const value = extensions[key];
            if (Array.isArray(value)) return value.length > 0;
            const record = asRecord(value);
            return !!record && Object.keys(record).length > 0;
        })
        : [];

    return {
        preset,
        report: {
            promptCount: prompts.filter(prompt => prompt.marker !== true).length,
            enabledCount,
            appendedByDefault: promptOrder.length,
            droppedExtensions,
            unknownMacros: [...unknownMacros],
            renamedIdentifiers: [],
        },
    };
}

/** 给界面用的一句话摘要。 */
export function describeTavernConversion(report: TavernConversionReport): string {
    const parts = [`条目 ${report.promptCount}（启用 ${report.enabledCount}）`];
    if (report.droppedExtensions.length > 0) parts.push(`未导入扩展 ${report.droppedExtensions.length} 组`);
    if (report.unknownMacros.length > 0) parts.push(`不认识的宏 ${report.unknownMacros.length} 个`);
    return parts.join(" · ");
}
