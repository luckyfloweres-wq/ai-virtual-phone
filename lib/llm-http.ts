// lib/llm-http.ts
// LLM 请求的统一 fetch 出口。所有走 buildProviderRequest 的调用点统一经它发请求：
//  - 普通 provider：浏览器直连（现状不变）；
//  - serverProxy 标记（OpenCode 网关）：改发本站 /api/llm-proxy，由服务端转发，
//    绕过 opencode.ai 未开放浏览器 CORS 的问题。
//
// 2026-12 加固：
//  1) 并发闸门：在飞的请求最多 MAX_CONCURRENT 条，其余排队。中转（尤其 gemini 反代）
//     常常只允许很少的并发，同时开几个会话一起发就会 429。
//  2) 退避重试：429 / 5xx 时按 Retry-After（没有就 1.5s→3s）等一下原样重发，
//     最多重发 MAX_RETRY 次。重发前先放掉上一条响应，避免占着连接。
//  3) 用户中止时不重试，直接抛 AbortError，行为和以前一致。

import type { LlmRequestPayload } from "./llm-provider-adapter";

export type FetchLlmPayloadOptions = {
    signal?: AbortSignal;
};

const MAX_CONCURRENT = 2;
const MAX_RETRY = 2;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

let activeCount = 0;
const waitQueue: Array<() => void> = [];

function abortError(): DOMException {
    return new DOMException("Aborted", "AbortError");
}

function acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (activeCount < MAX_CONCURRENT) {
        activeCount += 1;
        return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
        const grant = () => {
            cleanup();
            activeCount += 1;
            resolve();
        };
        const onAbort = () => {
            cleanup();
            reject(abortError());
        };
        const cleanup = () => {
            const at = waitQueue.indexOf(grant);
            if (at >= 0) waitQueue.splice(at, 1);
            signal?.removeEventListener("abort", onAbort);
        };
        waitQueue.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function releaseSlot(): void {
    activeCount = Math.max(0, activeCount - 1);
    const next = waitQueue.shift();
    if (next) next();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) { reject(abortError()); return; }
        const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
        const onAbort = () => { cleanup(); reject(abortError()); };
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function retryDelayMs(res: Response, attempt: number): number {
    const header = res.headers.get("retry-after");
    const seconds = header === null ? NaN : Number(header);
    const wait = Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000
        : 1500 * Math.pow(2, attempt);
    return Math.min(15000, wait) + Math.floor(Math.random() * 400);
}

export async function fetchLlmPayload(
    payload: LlmRequestPayload,
    options: FetchLlmPayloadOptions = {},
): Promise<Response> {
    const bodyText = JSON.stringify(payload.body);
    const url = payload.serverProxy ? "/api/llm-proxy" : payload.url;
    const headers = payload.serverProxy ? { "Content-Type": "application/json" } : payload.headers;
    const body = payload.serverProxy
        ? JSON.stringify({ url: payload.url, headers: payload.headers, body: bodyText })
        : bodyText;

    for (let attempt = 0; attempt <= MAX_RETRY; attempt += 1) {
        await acquireSlot(options.signal);
        let res: Response;
        try {
            res = await fetch(url, { method: "POST", headers, body, signal: options.signal });
        } finally {
            releaseSlot();
        }
        if (!RETRYABLE_STATUS.has(res.status) || attempt === MAX_RETRY) return res;

        // 先把这条错误响应丢掉，再等一会儿重发
        try { await res.body?.cancel(); } catch { /* 忽略 */ }
        const wait = retryDelayMs(res, attempt);
        console.warn(`[llm-http] 中转返回 ${res.status}，${Math.round(wait / 100) / 10}s 后重试（第 ${attempt + 1}/${MAX_RETRY} 次）`);
        await sleep(wait, options.signal);
    }

    // 理论上到不了这里（最后一次一定会 return），保留一行兜底
    return fetch(url, { method: "POST", headers, body, signal: options.signal });
}
