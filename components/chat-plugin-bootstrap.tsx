"use client";

// components/chat-plugin-bootstrap.tsx
// 聊天插件运行时启动引导：应用挂载后加载全部启用插件。
// 放在根布局，保证插件的 hook 在用户进入聊天前就已注册。

import { useEffect } from "react";
import { ensureBuiltinChatPlugins } from "@/lib/builtin-chat-plugins";
import { getChatPluginRuntime } from "@/lib/chat-plugin-runtime";

export function ChatPluginBootstrap() {
    useEffect(() => {
        // 先补齐站点内置插件（首装/升级），再启动运行时：
        // 保证运行时加载到的已经是当前版本，不会先用旧版跑一轮。
        void ensureBuiltinChatPlugins()
            .catch(() => undefined)
            .finally(() => { void getChatPluginRuntime().ensureStarted(); });
    }, []);
    return null;
}
