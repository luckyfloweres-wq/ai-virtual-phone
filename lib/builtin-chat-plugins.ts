// lib/builtin-chat-plugins.ts
// 内置聊天插件：随站点一起分发的插件（源码放在 public/builtin-plugins/*.js）。
//
// 目的：这些插件不再需要用户手动「导入 js」，换浏览器/换域名/换设备后也不会丢；
// 站点上的源码更新后，用户下次打开自动升级到新版本。
//
// 策略：
//   - 未安装 → 安装；
//   - 已安装但内置版本更高 → 覆盖升级（settings 与插件私有数据保留，见 persistChatPlugin）；
//   - 已是最新 → 什么都不做（不重复执行、不发事件，避免每次启动都触发重建）。
// 任何一步失败都静默跳过，绝不影响应用启动。

import { installChatPluginFromCode } from "./chat-plugin-loader";
import { loadChatPlugins } from "./chat-plugin-storage";

export type BuiltinChatPlugin = {
    /** 与插件源码里 manifest.id 一致 */
    id: string;
    /** 与插件源码里 manifest.version 一致；用于判断要不要升级 */
    version: string;
    /** public/builtin-plugins/ 下的文件名 */
    file: string;
};

export const BUILTIN_CHAT_PLUGINS: BuiltinChatPlugin[] = [
    { id: "spectator-tab", version: "1.6.0", file: "spectator-tab.js" },
    { id: "ios-unread-alert", version: "1.2.0", file: "ios-unread-alert.js" },
    { id: "checkphone-awareness", version: "2.1.2", file: "checkphone-awareness.js" },
    { id: "memory-jar", version: "1.5.0", file: "memory-jar.js" },
    { id: "offline-continuity", version: "1.1.0", file: "offline-continuity.js" },
];

function parseVersion(value: unknown): number[] {
    return String(value ?? "")
        .split(/[.\-+]/)
        .map(part => Number.parseInt(part, 10))
        .map(num => (Number.isFinite(num) ? num : 0));
}

/** 判断 a 是否比 b 新（1.10.0 > 1.9.9） */
function isNewerVersion(a: string, b: string): boolean {
    const left = parseVersion(a);
    const right = parseVersion(b);
    const len = Math.max(left.length, right.length);
    for (let i = 0; i < len; i += 1) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
}

function resolvePluginUrl(file: string): string {
    const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
    return `${base}/builtin-plugins/${file}`;
}

/**
 * 补齐站点内置插件。幂等，可重复调用；单次调用内按顺序执行，
 * 让「升级」在运行时启动前完成，避免旧版本先跑一轮。
 */
export async function ensureBuiltinChatPlugins(): Promise<void> {
    if (typeof window === "undefined") return;

    const installed = new Map(loadChatPlugins().map(plugin => [plugin.manifest.id, plugin]));

    for (const item of BUILTIN_CHAT_PLUGINS) {
        const current = installed.get(item.id);
        if (current && !isNewerVersion(item.version, current.manifest.version ?? "0")) continue;

        try {
            const response = await fetch(resolvePluginUrl(item.file), { cache: "no-cache" });
            if (!response.ok) continue;
            const code = await response.text();
            if (!code.trim()) continue;
            await installChatPluginFromCode(code, { expectedId: item.id });
        } catch {
            // 离线、资源 404 或插件本身报错：都不该拦住启动，下一次启动会再试
        }
    }
}
