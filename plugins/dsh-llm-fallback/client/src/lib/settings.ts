/**
 * 设置读写纯函数：快照归一、草稿覆盖、脏检查、保存 ops 构造。
 *
 * 0.7.0 起路由组是唯一机制：读写面只剩 enabled + 冷却/熔断四字段 +
 * groups（旧回退链 queue/maxRetries 与时间窗字段已随服务端移除，快照里
 * 的残留键被宽松忽略、不再写出）。
 * - readSavedSettings 把 configForms 快照的原始 value 归一为带 schema 缺省
 *   值的已保存视图（enabled/cooldownEnabled/cooldownBreakerEnabled 缺省
 *   true、时长字段缺省 = schema 默认，存储里未写过该键时显示默认而非 0，
 *   避免误导为「已禁用」）；
 * - resolveView 叠加草稿（未进入草稿的字段透传已保存值）得到当前 UI 值；
 * - isDirty 与 buildMutations 是保存闸与写入载荷的单一来源。
 *
 * @module dsh-llm-fallback/client/lib/settings
 */

import type { MutationOp } from '../types.ts';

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

// ── 模型路由组（groups，0.7.0 起为唯一机制）───────────────

/** 路由组成员：按序尝试的 provider/model + 可选推理力度覆盖。 */
export interface GroupMemberInput {
  provider: string;
  model: string;
  reasoningEffort?: string;
  /** 输出上限覆盖（正整数 token；缺省透传会话原值）。 */
  maxTokens?: number;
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

/** 已保存配置的归一视图（含 schema 缺省值与 revision）。 */
export interface SavedSettings {
  enabled: boolean;
  cooldownEnabled: boolean;
  cooldownMs: number;
  /** 连续失败熔断递增总开关（schema 默认 true）。 */
  cooldownBreakerEnabled: boolean;
  /** 熔断递增窗口的独立封顶（schema 默认 30 分钟）。 */
  cooldownBreakerCapMs: number;
  /** 稳定观察期时长（schema 默认 10 分钟；0 = 到期即恢复）。 */
  cooldownStabilizationMs: number;
  groups: GroupInput[];
  revision: number;
}

/**
 * 草稿：用户未保存的编辑（null DraftState = 无未保存编辑）。字段进入草稿
 * 即全量初始化（beginDraft 以已保存视图为基线克隆），故字段本身非空。
 */
export interface DraftState {
  enabled: boolean;
  cooldownEnabled: boolean;
  cooldownMs: number;
  /** 连续失败熔断递增总开关（schema 默认 true）。 */
  cooldownBreakerEnabled: boolean;
  /** 熔断递增窗口的独立封顶（schema 默认 30 分钟）。 */
  cooldownBreakerCapMs: number;
  /** 稳定观察期时长（schema 默认 10 分钟；0 = 到期即恢复）。 */
  cooldownStabilizationMs: number;
  groups: GroupInput[];
  /** 进入草稿时的快照 revision（保存闸：与当前 revision 不一致 = 冲突）。 */
  revision: number;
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
        ...(typeof m.maxTokens === 'number' &&
        Number.isInteger(m.maxTokens) &&
        m.maxTokens > 0
          ? { maxTokens: m.maxTokens }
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
    cooldownEnabled: v.cooldownEnabled !== false,
    cooldownMs,
    cooldownBreakerEnabled: v.cooldownBreakerEnabled !== false,
    cooldownBreakerCapMs,
    cooldownStabilizationMs,
    groups: normalizeGroups(v.groups),
    revision,
  };
}

/** 进入草稿：以已保存视图为基线克隆全量字段。 */
export function beginDraft(saved: SavedSettings): DraftState {
  return {
    enabled: saved.enabled,
    cooldownEnabled: saved.cooldownEnabled,
    cooldownMs: saved.cooldownMs,
    cooldownBreakerEnabled: saved.cooldownBreakerEnabled,
    cooldownBreakerCapMs: saved.cooldownBreakerCapMs,
    cooldownStabilizationMs: saved.cooldownStabilizationMs,
    groups: cloneGroups(saved.groups),
    revision: saved.revision,
  };
}

/** 草稿叠加：草稿非空字段即当前 UI 生效值（草稿全量初始化，直接采用）。 */
export function resolveView(
  saved: SavedSettings,
  draft: DraftState | null,
): SavedSettings {
  if (draft === null) return saved;
  return {
    enabled: draft.enabled,
    cooldownEnabled: draft.cooldownEnabled,
    cooldownMs: draft.cooldownMs,
    cooldownBreakerEnabled: draft.cooldownBreakerEnabled,
    cooldownBreakerCapMs: draft.cooldownBreakerCapMs,
    cooldownStabilizationMs: draft.cooldownStabilizationMs,
    groups: draft.groups,
    revision: draft.revision,
  };
}

/** 保存闸 1：视图与已保存值是否有差异（顺序敏感）。 */
export function isDirty(view: SavedSettings, saved: SavedSettings): boolean {
  return (
    view.enabled !== saved.enabled ||
    view.cooldownEnabled !== saved.cooldownEnabled ||
    view.cooldownMs !== saved.cooldownMs ||
    view.cooldownBreakerEnabled !== saved.cooldownBreakerEnabled ||
    view.cooldownBreakerCapMs !== saved.cooldownBreakerCapMs ||
    view.cooldownStabilizationMs !== saved.cooldownStabilizationMs ||
    // 路由组规模极小，JSON 序列化比较足够（含成员顺序与力度覆盖）。
    JSON.stringify(view.groups) !== JSON.stringify(saved.groups)
  );
}

/** 构造保存载荷：7 个 set op（冷却四字段 + groups 同一载荷链路）。 */
export function buildMutations(view: SavedSettings): MutationOp[] {
  return [
    { op: 'set', path: ['enabled'], value: view.enabled },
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
          ...(member.maxTokens !== undefined
            ? { maxTokens: member.maxTokens }
            : {}),
        })),
      })),
    },
  ];
}

/** number 输入解析：非负整数，非法/负值归 0（NumberRow 内联逻辑收敛）。 */
export function parseCountInput(text: string): number {
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}
