/**
 * 设置读写纯函数：快照归一、草稿覆盖、脏检查、保存 ops 构造。
 *
 * 从旧版手写 Card 内散落的推导逻辑抽出（行为逐行等价）：
 * - readSavedSettings 把 configForms 快照的原始 value 归一为带 schema 缺省
 *   值的已保存视图（enabled/cooldownEnabled 缺省 true、cooldownMs 缺省
 *   300000 = schema 默认，存储里未写过该键时显示默认而非 0，避免误导为
 *   "已禁用"）；
 * - resolveView 叠加草稿（未进入草稿的字段透传已保存值）得到当前 UI 值；
 * - isDirty 与 buildMutations 是保存闸与写入载荷的单一来源。
 *
 * @module dsh-llm-fallback/client/lib/settings
 */

import type { MutationOp } from '../types.ts';
import { routeKey, sameQueue, type Route } from './catalog.ts';

/** 冷却窗口的 schema 默认值（300000ms = 5 分钟）。 */
export const DEFAULT_COOLDOWN_MS = 300000;

/**
 * 熔断递增窗口的 schema 默认值（1800000ms = 30 分钟）：与宿主
 * `cooldownCapMs`（配额类时长总上限）分离——熔断是本地连续失败放大，
 * 独立封顶更贴合语义。
 */
export const DEFAULT_COOLDOWN_BREAKER_CAP_MS = 1800000;

/**
 * 稳定观察期的 schema 默认值（600000ms = 10 分钟）：冷却窗到期后进入
 * 观察期，期间再失败则窗口继续翻倍，安静度过即视为恢复。
 */
export const DEFAULT_COOLDOWN_STABILIZATION_MS = 600000;

// ── 时间窗切换/错峰优先（时段计划 v2：时间窗 = 预填冷却表）──────────

/** 单条时间窗：`HH:mm` 半开区间 [start, end)；起点>终点 = 跨夜；相等 = 全天。 */
export interface TimeWindowInput {
  start: string;
  end: string;
}

/** 单条时间窗规则：provider 匹配模式 + 动作 + 窗口列表（宿主 schema 同形）。 */
export interface TimeWindowRuleInput {
  /** provider 匹配模式：精确 id / 前缀通配 `deepseek-*` / `*`（全部）。 */
  match: string;
  /** `block` = 窗口内冷却命中的 provider；`prefer` = 冷却未命中的 provider。 */
  action: 'block' | 'prefer';
  windows: TimeWindowInput[];
}

// ── 模型路由组（groups，0.9.0）────────────────────────────────────────

/** 路由组成员：按序尝试的 provider/model + 可选推理力度覆盖。 */
export interface GroupMemberInput {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/** 路由组：以独立 provider（provider id / 模型 id 均为组名）暴露，成员有序。 */
export interface GroupInput {
  name: string;
  displayName: string;
  description: string;
  members: GroupMemberInput[];
}

/** 组名最大长度（宿主 schema 同一规则）。 */
const GROUP_NAME_MAX_LENGTH = 64;

/**
 * 组名合法性（宿主 isValidGroupName 同一规则）：非空、≤64 字符、无首尾
 * 空白、不含 `/` 与控制字符。组名同时作为 provider id 与模型 id。
 */
function isValidGroupName(name: string): boolean {
  if (name.length === 0 || name.length > GROUP_NAME_MAX_LENGTH) return false;
  if (name.trim() !== name) return false;
  if (name.includes('/')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  return true;
}

/**
 * 官方错峰预置模板（与宿主 src/schedule.ts 的 DEFAULT_TIME_WINDOW_RULES
 * 镜像；client 打包不引入宿主侧源码，此处为有意的受控复制，两端都有
 * 测试锚定同一值）：高峰避让 deepseek-*（08:30–00:30）、错峰半价优先
 * deepseek-*（00:30–08:30）。
 */
export const DEFAULT_TIME_WINDOW_RULES: ReadonlyArray<TimeWindowRuleInput> = [
  {
    match: 'deepseek-*',
    action: 'block',
    windows: [{ start: '08:30', end: '00:30' }],
  },
  {
    match: 'deepseek-*',
    action: 'prefer',
    windows: [{ start: '00:30', end: '08:30' }],
  },
];

/** `HH:mm` 窗口边界合法性（宿主 parseHHmm 同一规则）。 */
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 已保存配置的归一视图（含 schema 缺省值与 revision）。 */
export interface SavedSettings {
  enabled: boolean;
  queue: Route[];
  maxRetries: number;
  cooldownEnabled: boolean;
  cooldownMs: number;
  /** 连续失败熔断递增总开关（schema 默认 true）。 */
  cooldownBreakerEnabled: boolean;
  /** 熔断递增窗口的独立封顶（schema 默认 30 分钟）。 */
  cooldownBreakerCapMs: number;
  /** 稳定观察期时长（schema 默认 10 分钟；0 = 到期即恢复）。 */
  cooldownStabilizationMs: number;
  timeWindowEnabled: boolean;
  timeWindowRules: TimeWindowRuleInput[];
  groups: GroupInput[];
  revision: number;
}

/**
 * 草稿：用户未保存的编辑（null DraftState = 无未保存编辑；旧版 8 个
 * useState 平铺的收敛）。字段进入草稿即全量初始化（beginDraft 以已保存
 * 视图为基线克隆），故字段本身非空。
 */
export interface DraftState {
  enabled: boolean;
  queue: Route[];
  maxRetries: number;
  cooldownEnabled: boolean;
  cooldownMs: number;
  /** 连续失败熔断递增总开关（schema 默认 true）。 */
  cooldownBreakerEnabled: boolean;
  /** 熔断递增窗口的独立封顶（schema 默认 30 分钟）。 */
  cooldownBreakerCapMs: number;
  /** 稳定观察期时长（schema 默认 10 分钟；0 = 到期即恢复）。 */
  cooldownStabilizationMs: number;
  timeWindowEnabled: boolean;
  timeWindowRules: TimeWindowRuleInput[];
  groups: GroupInput[];
  /** 进入草稿时的快照 revision（保存闸：与当前 revision 不一致 = 冲突）。 */
  revision: number;
}

/**
 * 时间窗规则宽容归一：宿主 schema 校验非法规则会拒绝写入，但快照里可能
 * 存在旧版本/手写的近似形态——展示层尽力归一（match 非字符串回退空串、
 * action 非法回退 block、窗口非法回退 00:00），合法性判定交给
 * rulesValid（保存闸用它阻止无效载荷写出）。
 */
function normalizeRules(input: unknown): TimeWindowRuleInput[] {
  if (!Array.isArray(input)) return [];
  const rules: TimeWindowRuleInput[] = [];
  for (const raw of input as Array<Record<string, unknown>>) {
    if (typeof raw !== 'object' || raw === null) continue;
    const windowsRaw = Array.isArray(raw.windows) ? raw.windows : [];
    rules.push({
      match: typeof raw.match === 'string' ? raw.match : '',
      action: raw.action === 'prefer' ? 'prefer' : 'block',
      windows: windowsRaw.map((w) => {
        const win = (w ?? {}) as Record<string, unknown>;
        return {
          start: typeof win.start === 'string' ? win.start : '00:00',
          end: typeof win.end === 'string' ? win.end : '00:00',
        };
      }),
    });
  }
  return rules;
}

/** 深拷贝规则数组（草稿克隆 / 预置模板落草稿都用，切断引用共享）。 */
export function cloneRules(
  rules: ReadonlyArray<TimeWindowRuleInput>,
): TimeWindowRuleInput[] {
  return rules.map((rule) => ({
    match: rule.match,
    action: rule.action,
    windows: rule.windows.map((w) => ({ start: w.start, end: w.end })),
  }));
}

/** 深拷贝路由组（草稿克隆用，切断引用共享）。 */
export function cloneGroups(groups: ReadonlyArray<GroupInput>): GroupInput[] {
  return groups.map((group) => ({
    name: group.name,
    displayName: group.displayName,
    description: group.description,
    members: group.members.map((member) => ({ ...member })),
  }));
}

/**
 * 路由组宽容归一：快照里可能存有旧版/手写形态，展示层尽力归一并把
 * 合法性判定交给 groupsValid（保存闸用它阻止无效载荷写出）。
 */
function normalizeGroups(input: unknown): GroupInput[] {
  if (!Array.isArray(input)) return [];
  const groups: GroupInput[] = [];
  for (const raw of input as Array<Record<string, unknown>>) {
    if (typeof raw !== 'object' || raw === null) continue;
    const membersRaw = Array.isArray(raw.members) ? raw.members : [];
    const members: GroupMemberInput[] = [];
    for (const m of membersRaw as Array<Record<string, unknown>>) {
      if (typeof m !== 'object' || m === null) continue;
      members.push({
        provider: String(m.provider ?? ''),
        model: String(m.model ?? ''),
        ...(typeof m.reasoningEffort === 'string' &&
        m.reasoningEffort.length > 0
          ? { reasoningEffort: m.reasoningEffort }
          : {}),
      });
    }
    groups.push({
      name: String(raw.name ?? ''),
      displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
      description: typeof raw.description === 'string' ? raw.description : '',
      members,
    });
  }
  return groups;
}

/**
 * 保存闸：路由组是否可写出。
 *
 * 约束与宿主 resolveConfig 对齐：组名通过 isValidGroupName 且组内唯一；
 * 成员非空；成员 provider/model 非空；禁止自嵌套（provider 不能是任何
 * 已配置组的组名）。
 */
export function groupsValid(groups: ReadonlyArray<GroupInput>): boolean {
  const names = new Set<string>();
  for (const group of groups) {
    if (!isValidGroupName(group.name) || names.has(group.name)) {
      return false;
    }
    names.add(group.name);
  }
  for (const group of groups) {
    if (group.members.length === 0) return false;
    for (const member of group.members) {
      if (member.provider.trim().length === 0) return false;
      if (member.model.trim().length === 0) return false;
      if (names.has(member.provider)) return false;
    }
  }
  return true;
}

/** 保存闸：规则是否可写出（match 非空 + 至少一个合法 HH:mm 窗口）。 */
export function rulesValid(rules: ReadonlyArray<TimeWindowRuleInput>): boolean {
  return rules.every(
    (rule) =>
      rule.match.trim().length > 0 &&
      rule.windows.length > 0 &&
      rule.windows.every((w) => TIME_RE.test(w.start) && TIME_RE.test(w.end)),
  );
}

/** 从配置快照原始 value 构造已保存视图（clone 输出，不引用快照内部对象）。 */
export function readSavedSettings(
  value: Record<string, unknown> | null,
  revision: number,
): SavedSettings {
  const v = value ?? {};
  const rawCooldownMs = v.cooldownMs;
  let cooldownMs =
    rawCooldownMs === undefined || rawCooldownMs === null
      ? DEFAULT_COOLDOWN_MS
      : Number(rawCooldownMs);
  if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
    cooldownMs = DEFAULT_COOLDOWN_MS;
  }
  // 熔断三字段的归一口径与宿主 resolveConfig 一致：开关缺省 true；
  // 封顶非法（≤0/非有限）回落默认（不接受 0——递增档护栏必须有界）；
  // 观察期 0 合法（显式关闭迟滞 = 到期即恢复），负数/非有限回落默认。
  const rawBreakerCapMs = v.cooldownBreakerCapMs;
  let cooldownBreakerCapMs =
    rawBreakerCapMs === undefined || rawBreakerCapMs === null
      ? DEFAULT_COOLDOWN_BREAKER_CAP_MS
      : Number(rawBreakerCapMs);
  if (!Number.isFinite(cooldownBreakerCapMs) || cooldownBreakerCapMs <= 0) {
    cooldownBreakerCapMs = DEFAULT_COOLDOWN_BREAKER_CAP_MS;
  }
  const rawStabilizationMs = v.cooldownStabilizationMs;
  let cooldownStabilizationMs =
    rawStabilizationMs === undefined || rawStabilizationMs === null
      ? DEFAULT_COOLDOWN_STABILIZATION_MS
      : Number(rawStabilizationMs);
  if (
    !Number.isFinite(cooldownStabilizationMs) ||
    cooldownStabilizationMs < 0
  ) {
    cooldownStabilizationMs = DEFAULT_COOLDOWN_STABILIZATION_MS;
  }
  return {
    enabled: v.enabled !== false,
    queue: ((v.fallbackChains ?? []) as Array<Partial<Route>>).map((entry) => ({
      provider: String(entry.provider ?? ''),
      model: String(entry.model ?? ''),
      // 候选级参数覆盖:宽容归一——非法/空值直接不带键(= 未配置),
      // 不在这里报错,保存闸交宿主 schema。maxTokens 与配置侧口径对齐:
      // 正整数才收(1.5 等非整数属配置侧 error,UI 归为未配置而非静默
      // floor 改值)。
      ...(typeof entry.reasoningEffort === 'string' &&
      entry.reasoningEffort.length > 0
        ? { reasoningEffort: entry.reasoningEffort }
        : {}),
      ...(typeof entry.maxTokens === 'number' &&
      Number.isFinite(entry.maxTokens) &&
      Number.isInteger(entry.maxTokens) &&
      entry.maxTokens > 0
        ? { maxTokens: entry.maxTokens }
        : {}),
    })),
    maxRetries: Number(v.maxRetries ?? 0) || 0,
    cooldownEnabled: v.cooldownEnabled !== false,
    cooldownMs,
    cooldownBreakerEnabled: v.cooldownBreakerEnabled !== false,
    cooldownBreakerCapMs,
    cooldownStabilizationMs,
    timeWindowEnabled: v.timeWindowEnabled === true,
    timeWindowRules: normalizeRules(v.timeWindowRules),
    groups: normalizeGroups(v.groups),
    revision,
  };
}

/** 进入草稿：以已保存视图为基线克隆全量字段（旧版 beginDraft）。 */
export function beginDraft(saved: SavedSettings): DraftState {
  return {
    enabled: saved.enabled,
    // 展开克隆保留候选级覆盖字段(均为原始类型,浅拷贝安全)
    queue: saved.queue.map((r) => ({ ...r })),
    maxRetries: saved.maxRetries,
    cooldownEnabled: saved.cooldownEnabled,
    cooldownMs: saved.cooldownMs,
    cooldownBreakerEnabled: saved.cooldownBreakerEnabled,
    cooldownBreakerCapMs: saved.cooldownBreakerCapMs,
    cooldownStabilizationMs: saved.cooldownStabilizationMs,
    timeWindowEnabled: saved.timeWindowEnabled,
    timeWindowRules: cloneRules(saved.timeWindowRules),
    groups: cloneGroups(saved.groups),
    revision: saved.revision,
  };
}

/** 数组等价性（脏检查用；规则/路由组规模极小，JSON 序列化比较足够）。 */
function sameRules(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 草稿叠加：草稿非空字段即当前 UI 生效值（草稿全量初始化，直接采用）。 */
export function resolveView(
  saved: SavedSettings,
  draft: DraftState | null,
): SavedSettings {
  if (draft === null) return saved;
  return {
    enabled: draft.enabled,
    queue: draft.queue,
    maxRetries: draft.maxRetries,
    cooldownEnabled: draft.cooldownEnabled,
    cooldownMs: draft.cooldownMs,
    cooldownBreakerEnabled: draft.cooldownBreakerEnabled,
    cooldownBreakerCapMs: draft.cooldownBreakerCapMs,
    cooldownStabilizationMs: draft.cooldownStabilizationMs,
    timeWindowEnabled: draft.timeWindowEnabled,
    timeWindowRules: draft.timeWindowRules,
    groups: draft.groups,
    revision: draft.revision,
  };
}

/** 保存闸 1：视图与已保存值是否有差异（顺序敏感）。 */
export function isDirty(view: SavedSettings, saved: SavedSettings): boolean {
  return (
    view.enabled !== saved.enabled ||
    !sameQueue(view.queue, saved.queue) ||
    view.maxRetries !== saved.maxRetries ||
    view.cooldownEnabled !== saved.cooldownEnabled ||
    view.cooldownMs !== saved.cooldownMs ||
    view.cooldownBreakerEnabled !== saved.cooldownBreakerEnabled ||
    view.cooldownBreakerCapMs !== saved.cooldownBreakerCapMs ||
    view.cooldownStabilizationMs !== saved.cooldownStabilizationMs ||
    view.timeWindowEnabled !== saved.timeWindowEnabled ||
    !sameRules(view.timeWindowRules, saved.timeWindowRules) ||
    !sameRules(view.groups, saved.groups)
  );
}

/** 构造保存载荷：11 个 set op（含熔断三字段与路由组，同一载荷链路）。 */
export function buildMutations(view: SavedSettings): MutationOp[] {
  return [
    { op: 'set', path: ['enabled'], value: view.enabled },
    {
      op: 'set',
      path: ['fallbackChains'],
      // 覆盖字段仅在已配置时携带(缺省不带键 = 沿用会话原值,
      // 避免把空覆盖写进宿主配置)
      value: view.queue.map((r) => ({
        provider: r.provider,
        model: r.model,
        ...(r.reasoningEffort !== undefined && r.reasoningEffort.length > 0
          ? { reasoningEffort: r.reasoningEffort }
          : {}),
        ...(r.maxTokens !== undefined ? { maxTokens: r.maxTokens } : {}),
      })),
    },
    { op: 'set', path: ['maxRetries'], value: view.maxRetries },
    { op: 'set', path: ['cooldownEnabled'], value: view.cooldownEnabled },
    { op: 'set', path: ['cooldownMs'], value: view.cooldownMs },
    {
      op: 'set',
      path: ['cooldownBreakerEnabled'],
      value: view.cooldownBreakerEnabled,
    },
    {
      op: 'set',
      path: ['cooldownBreakerCapMs'],
      value: view.cooldownBreakerCapMs,
    },
    {
      op: 'set',
      path: ['cooldownStabilizationMs'],
      value: view.cooldownStabilizationMs,
    },
    { op: 'set', path: ['timeWindowEnabled'], value: view.timeWindowEnabled },
    {
      op: 'set',
      path: ['timeWindowRules'],
      value: cloneRules(view.timeWindowRules),
    },
    {
      op: 'set',
      path: ['groups'],
      value: view.groups.map((group) => ({
        name: group.name,
        ...(group.displayName.trim().length > 0
          ? { displayName: group.displayName.trim() }
          : {}),
        ...(group.description.trim().length > 0
          ? { description: group.description.trim() }
          : {}),
        members: group.members.map((member) => ({
          provider: member.provider,
          model: member.model,
          ...(member.reasoningEffort !== undefined &&
          member.reasoningEffort.length > 0
            ? { reasoningEffort: member.reasoningEffort }
            : {}),
        })),
      })),
    },
  ];
}

/** number 输入解析：非负整数，非法/负值归 0（旧版三处内联逻辑收敛）。 */
export function parseCountInput(text: string): number {
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/** 勾选集合构造（provider/model key → true）。 */
export function toSelectedMap(routes: Route[]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const r of routes) map[routeKey(r)] = true;
  return map;
}
