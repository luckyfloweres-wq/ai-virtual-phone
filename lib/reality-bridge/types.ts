/** 现实桥：iPhone 快捷指令 ↔ 小手机 的双向数据管道。 */

export type BridgeItem = {
  id: string;
  /** 用户在快捷指令里自定的类型名，规则按它匹配 */
  type: string;
  /** 原始数据（文本或任意 JSON 序列化后的字符串） */
  payload: string;
  createdAt: string;
  /** 原生定时规则触发时带上的规则 id：只跑这一条，不再按 type 匹配 */
  ruleId?: string;
};

export type BridgeProcessMode = "raw" | "template" | "ai";

export type BridgeRuleActions = {
  /** 写进与某角色的聊天：role 决定聊天室里怎么显示；
   *  historyRole 可选，决定在角色记忆（prompt 历史）里算谁说的，缺省跟随 role */
  chat?: {
    characterId: string;
    role: "user" | "assistant" | "system";
    historyRole?: "user" | "assistant" | "system";
    requestReply: boolean;
  };
  /** 写入角色记忆 */
  memory?: { characterId: string; type: "long_term" | "core" };
  /** 写入角色时间线 */
  timeline?: { characterId: string };
  /** 浏览器系统通知 */
  notify?: boolean;
  /** 写入用户日历（今天，标题=加工结果）。
   *  新版：以触发时刻为锚点，direction=past 记录刚过去的 durationMinutes 分钟，future 记录接下来的；
   *  旧版规则仍带 startTime/endTime 固定时段，引擎兼容执行。 */
  calendar?: { startTime?: string; endTime?: string; direction?: "past" | "future"; durationMinutes?: number };
  /** 以卡片形式发进聊天 */
  card?: { characterId: string };
  /** 执行一个已配置的快捷动作：创建命令并推送运行通知，点通知即执行；
   *  App 被杀时由个人云的联动执行器代发（仅推送模式的快捷动作） */
  shortcut?: { actionId: string };
  /** 回传 iPhone 发件箱 */
  outbox?: { type: string };
  /** 广播 bridge.data 事件给已订阅的自定义 APP */
  broadcast?: boolean;
  /** 让这台真机真的做一件事：手电、音量、亮度、勿扰、开应用、震动、通知、媒体键。
   *  与「快捷动作」的区别是这条不经云端、也不要 iPhone 参与，只在安卓壳里执行；
   *  args 里的字符串支持 {payload}/{type} 占位。不在壳里时如实记成「需要安卓壳」。 */
  deviceAction?: { action: string; args?: Record<string, unknown> };
  /** 调一个已注册的工具（内置能力 / 工具箱 / MCP / 自定义 APP 工具），
   *  args 里字符串支持 {payload}/{type} 占位；characterId 决定「写入记忆」这类工具以谁的身份执行 */
  tool?: { name: string; args?: Record<string, unknown>; characterId?: string };
};

export type BridgeRule = {
  id: string;
  name: string;
  /** 匹配的数据类型；"*" 匹配全部 */
  matchType: string;
  /** 只有信号正文里出现这些词才触发（| 或 , 分隔，命中任一即可；空 = 不限） */
  payloadFilter?: string;
  enabled: boolean;
  process: {
    mode: BridgeProcessMode;
    /** template 模式：{payload} / {type} 占位 */
    template?: string;
    /** ai 模式：加工提示词，{payload} / {type} 占位 */
    prompt?: string;
  };
  /** 离线回复库：一行一条，断网/模型不可用时随机挑一条顶上 */
  offlineReplies?: string[];
  actions: BridgeRuleActions;
  /** 触发间隔（分钟）：间隔内再次收到同信号只存档不执行；0/缺省 = 每次都触发 */
  cooldownMinutes?: number;
  /** 延迟执行（分钟）：信号先存档，过这么多分钟再真正执行；0/缺省 = 立刻执行 */
  delayMinutes?: number;
  /** 定时触发：不需要任何外来信号，到点自己执行（安卓壳里由系统闹钟负责，页面关掉也能响） */
  schedule?: {
    kind: "daily" | "weekly" | "interval";
    /** daily/weekly 用：HH:MM */
    time?: string;
    /** weekly 用：0=周日 … 6=周六 */
    weekday?: number;
    /** interval 用：每隔多少分钟 */
    minutes?: number;
  };
  createdAt: string;
};

export type BridgeFeedEntry = {
  id: string;
  type: string;
  payload: string;
  /** 加工后的文本（未加工时等于 payload） */
  processed?: string;
  /** 命中的规则名列表 */
  rules: string[];
  /** 执行的动作摘要 */
  actions: string[];
  error?: string;
  receivedAt: string;
};

export type BridgeOutboxEntry = {
  id: string;
  type: string;
  payload: string;
  createdAt: string;
  /** 来源：rule=规则回传 / tool=角色工具 / manual=手动测试 / app=自定义APP */
  source: "rule" | "tool" | "manual" | "app";
};

export const BRIDGE_INBOX_PREFIX = "bridge-inbox/";
export const BRIDGE_OUTBOX_QUEUE_PATH = "bridge-outbox/queue.json";
/** 状态快照目录：快捷指令覆盖写 bridge-state/<key>.json，角色工具按需读取 */
export const BRIDGE_STATE_PREFIX = "bridge-state/";
export const REALITY_BRIDGE_DATA_EVENT = "reality-bridge-data";
export const REALITY_BRIDGE_APP_EVENT_NAME = "bridge.data";
