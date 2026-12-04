/**
 * dsh-vitepress 配置持久化：**每工作区一个独立配置单元** + 共享继承层。
 *
 * 布局（`~/.dsh/plugins/dsh-vitepress/`，`$DSH_HOME` 优先）：
 *
 * ```
 * defaults.json                 共享继承层（可缺省）
 * workspaces/<hash>.json        每工作区一个单元，<hash> = sha256(workspaceId)
 * ```
 *
 * 为什么每工作区独立文件（2026-12-01 裁定五，对齐 mnemon 的 Memory Space
 * 模型）：插件装到多个工作区都生效，各工作区的文档站互不相干；独立文件让
 * 「一个文件写坏」只影响该工作区，聚合视图扫目录即可，跨工作区数据互不可见。
 *
 * 合并优先级：**工作区单元 > defaults.json > 代码缺省**。合并只发生在读取
 * 时——写回只持久化调用方实际给出的字段，缺省继承因此不会被「冻结」。
 *
 * workspaceId → 文件名：workspaceId 可能含非法文件名字符或超长，落盘前统一
 * 取 `sha256(id)` 的十六进制（定长、仅 `[0-9a-f]`、必然合法且不超长）。原始
 * id 存在单元内的 `workspaceId` 字段里，聚合时读该字段反解，不需要可逆编码。
 *
 * 消费方契约（字段命名保持稳定）：
 *   - `enabled`              卡 3（配置面监听总闸，默认 false）
 *   - `autoUpdate.enabled`   扩 1（会话结束后自动更新，默认 false）
 *   - `knowledge.*`          扩 3（知识桥接，默认全关）
 *   - `probed` / `askedCreate` 卡 4（首检状态驱动引导，避免重复检测/询问）
 *   - `defaultTheme` / `i18n` 卡 4（设置页与 init）
 *   - `projects[]` / `customContext` 卡 3/4（服务与写作约束注入）
 * 这四个开关族**互不覆盖、不得共用同一字段**。
 *
 * @module dsh-vitepress/store
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';

import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';

import type { KnowledgeEntry, KnowledgeIndex } from './knowledge/types.ts';

/** 插件配置目录名（`<DSH_HOME>/plugins/dsh-vitepress`）。 */
export const PLUGIN_DIR_NAME = 'dsh-vitepress';

/** 落盘文档结构版本（结构不兼容变更时递增）。 */
export const CONFIG_SCHEMA_VERSION = 1;

/** 共享继承层文件名。 */
export const DEFAULTS_FILE_NAME = 'defaults.json';

/** 每工作区单元目录名。 */
export const WORKSPACES_DIR_NAME = 'workspaces';

/** 单元文件权限：仅属主可读写（单元里可能含用户笔记）。 */
export const UNIT_FILE_MODE = 0o600;

/** 主题缺省值（卡 4 设置页与 init 消费）。 */
export const DEFAULT_THEME = 'default';

/** 知识桥接注入预算缺省值（token）。 */
export const DEFAULT_TOKEN_BUDGET = 1200;

/** 文档站服务模式。 */
export type ProjectMode = 'dev' | 'preview';

/**
 * 项目自定义上下文（用户 2026-12-01 增补①）。
 *
 * `notes` 是自由文本写作约束；`files` 是项目内相对路径引用数组，只登记引用、
 * **不校验文件是否存在**（读取失败由消费方返回明确错误）。
 */
export interface CustomContext {
  notes?: string;
  files?: string[];
}

/** 一个已登记的文档站项目。 */
export interface VitePressProject {
  /** 项目根绝对路径。 */
  root: string;
  /** 文档目录，**相对 root**。 */
  docsRoot: string;
  /** 服务模式。 */
  mode: ProjectMode;
  /** 固定端口（缺省由上游自选）。 */
  port?: number;
  /** 自定义上下文。 */
  customContext?: CustomContext;
}

/** 该工作区的首次检测状态（卡 4 消费，避免每会话重复检测）。 */
export interface ProbedState {
  /** ISO-8601 检测时刻。 */
  at: string;
  /** 当时是否判定为 VitePress 项目。 */
  hasVitepress: boolean;
  /** 命中的信号摘要（排障用）。 */
  signals?: string[];
}

/**
 * 知识桥接开关（扩 3 消费，用户 2026-12-01 裁定「同样需要开关设置」）。
 *
 * 默认**全关**：不建索引、不启 md watcher、不注入上下文、不导出文件。
 * 与卡 3 的顶层 `enabled`、扩 1 的 `autoUpdate.enabled` 是三个独立开关族，
 * 互不覆盖、不得共用同一字段。
 */
export interface KnowledgeConfig {
  /** 知识桥接总闸。 */
  enabled: boolean;
  /** `llms.txt` / `llms-full.txt` 导出子开关（父级关闭时不生效）。 */
  exportEnabled: boolean;
  /** 索引注入预算（token）。 */
  tokenBudget: number;
}

/**
 * 每工作区可继承的设置面（工作区单元与 defaults.json 共用同一形状）。
 *
 * 这是「工作区单元 > defaults > 代码缺省」三层合并的作用对象；`probed` /
 * `askedCreate` / `projects` 属工作区自身状态，不参与继承。
 *
 * 各字段均可缺省——缺省即「继承下一层」，因此落盘文档类型是它的
 * `Partial`（见 {@link WorkspaceSettingsDocument}）。
 */
export interface AutoUpdatePending {
  /** 记录时刻（ISO-8601）。 */
  at: string;
  /** 触发本轮更新的变更文件清单（相对工作区根）。 */
  files: string[];
}

/**
 * 会话结束后自动更新（扩 1）。
 *
 * `enabled` 是**自动钩子**的总闸，默认关；手动命令不受它限制（用户显式意愿）。
 * `confirmed` 记录「首次自动触发前的确认」是否已经问过并得到答复——
 * 未确认前不得静默执行，确认后不再重复打扰。
 * `pending` 是降级落点：`session/disposed` 时刻原会话的 agent 已经死亡，
 * 无法挂子代理，于是把「该更新什么」记在单元里，由面板与手动命令接手。
 */
export interface AutoUpdateConfig {
  enabled: boolean;
  confirmed?: boolean;
  pending?: AutoUpdatePending | null;
}

export interface WorkspaceSettings {
  /** 配置面监听总闸（卡 3 消费）。 */
  enabled: boolean;
  /** 会话结束后自动更新（扩 1 消费）。 */
  autoUpdate: AutoUpdateConfig;
  /** 知识桥接（扩 3 消费）。 */
  knowledge: KnowledgeConfig;
  /** 默认主题（卡 4 消费）。 */
  defaultTheme: string;
  /** 国际化（卡 4 消费）。 */
  i18n: { enabled: boolean };
  /** 工作区级自定义上下文。 */
  customContext: CustomContext;
}

/**
 * 可缺省的设置面（落盘文档与 defaults.json 的形状）。
 *
 * 逐字段可缺省，且嵌套对象的子字段也可缺省——「只写改过的字段」正是缺省继承
 * 不被一次写操作冻结的前提。
 */
export interface WorkspaceSettingsDocument {
  enabled?: boolean;
  autoUpdate?: {
    enabled?: boolean;
    confirmed?: boolean;
    pending?: AutoUpdatePending | null;
  };
  knowledge?: Partial<KnowledgeConfig>;
  defaultTheme?: string;
  i18n?: { enabled?: boolean };
  customContext?: CustomContext;
}

/** 一个工作区的完整配置单元（设置面 + 自身状态）。 */
export interface WorkspaceUnit extends WorkspaceSettings {
  schemaVersion: number;
  /** 原始工作区 id（文件名是它的哈希，这里存原值供反解）。 */
  workspaceId: string;
  /** 工作区目录（仅展示，便于排障）。 */
  workspacePath: string;
  /** ISO-8601 最后写入时刻。 */
  updatedAt: string;
  /** 首检状态；从未检测过为 null。 */
  probed: ProbedState | null;
  /** 是否已就「创建文档站」问过用户。 */
  askedCreate: boolean;
  /** 已登记的文档站项目。 */
  projects: VitePressProject[];
  /**
   * 知识索引快照（扩 3）；尚未编译过为 null。
   *
   * 声明为可选：手构造的单元（如测试夹具）可以不带该字段；凡经
   * {@link resolveUnit} 产出的单元恒为 `KnowledgeIndex | null`。
   */
  knowledgeIndex?: KnowledgeIndex | null;
}

/**
 * 落盘的单元文档：字段全部可缺省（缺省即继承 defaults / 代码缺省）。
 *
 * 写回时只写调用方实际给出的字段，因此缺省继承不会因为一次写操作被固化。
 */
export type WorkspaceUnitDocument = WorkspaceSettingsDocument & {
  workspaceId: string;
  schemaVersion?: number;
  workspacePath?: string;
  updatedAt?: string;
  probed?: ProbedState | null;
  askedCreate?: boolean;
  projects?: VitePressProject[];
  /** 知识索引快照（扩 3）；缺省表示尚未编译过。 */
  knowledgeIndex?: KnowledgeIndex;
};

/** 聚合视图里的一个工作区分组。 */
export interface WorkspaceProjectsGroup {
  workspaceId: string;
  workspacePath: string;
  /** 该工作区已不在注册表里（残留单元，不自动删除）。 */
  orphan: boolean;
  projects: VitePressProject[];
}

/** 代码缺省（每次返回新对象，避免调用方改坏共享状态）。 */
export function codeDefaults(): WorkspaceSettings {
  return {
    enabled: false,
    autoUpdate: { enabled: false, confirmed: undefined, pending: null },
    knowledge: {
      enabled: false,
      exportEnabled: false,
      tokenBudget: DEFAULT_TOKEN_BUDGET,
    },
    defaultTheme: DEFAULT_THEME,
    i18n: { enabled: false },
    customContext: {},
  };
}

/** 解析 DSH 宿主根目录（`$DSH_HOME` 优先，否则 `~/.dsh`）。 */
export function resolveDshHomeDir(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return resolveDshHome(undefined, env);
}

/** 解析插件配置目录绝对路径。 */
export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveDshHomeDir(env), 'plugins', PLUGIN_DIR_NAME);
}

/** 解析共享继承层文件绝对路径。 */
export function resolveDefaultsPath(configDir: string): string {
  return join(configDir, DEFAULTS_FILE_NAME);
}

/** 解析每工作区单元目录绝对路径。 */
export function resolveUnitsDir(configDir: string): string {
  return join(configDir, WORKSPACES_DIR_NAME);
}

/**
 * 把 workspaceId 编码成安全的单元文件名。
 *
 * 取 sha256 十六进制（定长 64 字符、仅 `[0-9a-f]`）：任何 id——含 `/`、`:`、
 * 空格、超长 UTF-8——都得到合法且不超长的文件名；不同 id 碰撞概率可忽略。
 *
 * @param workspaceId 原始工作区 id。
 * @returns 单元文件名（含 `.json` 后缀）。
 */
export function workspaceUnitFileName(workspaceId: string): string {
  return `${createHash('sha256').update(workspaceId, 'utf8').digest('hex')}.json`;
}

/** 解析某工作区单元文件的绝对路径。 */
export function resolveUnitPath(
  configDir: string,
  workspaceId: string,
): string {
  return join(resolveUnitsDir(configDir), workspaceUnitFileName(workspaceId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * 归一化项目根：去空白、去尾部分隔符，但**保留根形态**。
 *
 * `C:\` / `C:/` / `/` 这类本身就是根的输入必须原样保留——无条件剥尾分隔符会
 * 把 `C:\` 削成 `C:`，而 `C:` 在 Windows 语义下是「C 盘当前目录」而非根目录，
 * 属于归一化把合法输入改坏。
 *
 * @param value 原始路径。
 */
export function normalizeRoot(value: string): string {
  const trimmed = value.trim();
  // 盘符根（C:\ / C:/）与纯分隔符根（/ 或 \）直接保留。
  if (/^[A-Za-z]:[\\/]$/.test(trimmed)) return trimmed;
  if (/^[\\/]+$/.test(trimmed)) return trimmed;
  const stripped = trimmed.replace(/[\\/]+$/, '');
  return stripped.length === 0 ? trimmed : stripped;
}

/**
 * 判定路径是否为绝对路径（Windows 与 POSIX 语义都接受）。
 *
 * 工具描述对外承诺 `root must be an absolute path`；相对路径的语义取决于进程
 * cwd，与「工作区归属由会话 header 决定」的模型冲突。
 *
 * @param value 已归一的路径。
 */
export function isAbsoluteRoot(value: string): boolean {
  return win32.isAbsolute(value) || posix.isAbsolute(value);
}

/**
 * 判定文档目录是否越出项目根（`..` 逃逸）。
 *
 * `docsRoot` 语义是「相对 root」，卡 3 会用 `join(root, docsRoot)` 拼真实路径
 * ——允许 `..` 等于把文档站服务指向 root 之外的任意目录。只做字面判定，不做
 * 符号链接解析（那是运行时的事）。
 *
 * @param docsRoot 已归一的文档目录。
 */
export function isEscapingDocsRoot(docsRoot: string): boolean {
  // V2 评审（MUST-FIX 6）：仅拦顶层 `..` 会被中段逃逸绕过（`a/../../b`、
  // `sub/..`）。docsRoot 最终以 `join(root, docsRoot, ...)` 参与 IO，反斜杠
  // 在 Windows 上同样是分隔符——先归一成 `/`，再按段检查。
  const normalized = docsRoot.replaceAll('\\', '/');
  if (posix.isAbsolute(normalized) || win32.isAbsolute(docsRoot)) {
    return true;
  }
  // 任何一段是 `..` 都可能折叠出项目根（`sub/..` 回到根本身同样不该被当作
  // 合法 docsRoot——docsRoot 必须指向项目根下的子目录）。
  return normalized.split('/').includes('..');
}

/** 解析自定义上下文；结构不合法时丢弃（宁缺勿错）。 */
function parseCustomContext(raw: unknown): CustomContext | undefined {
  if (!isRecord(raw)) return undefined;
  const notes = asString(raw.notes);
  const files = Array.isArray(raw.files)
    ? raw.files.filter((item): item is string => typeof item === 'string')
    : undefined;
  if (notes === undefined && files === undefined) return undefined;
  return {
    ...(notes === undefined ? {} : { notes }),
    ...(files === undefined ? {} : { files }),
  };
}

/**
 * 解析单个项目；必需字段缺失或非法时返回 null（调用方丢弃该条）。
 *
 * 读取侧也做绝对路径与 `..` 逃逸判定：工具层已经拦了新写入，但配置文件可能
 * 被手工编辑过——坏值不该悄悄进入运行期（卡 3 会拿它拼真实路径去 spawn）。
 */
function parseProject(raw: unknown): VitePressProject | null {
  if (!isRecord(raw)) return null;
  const root = asString(raw.root)?.trim();
  const docsRoot = asString(raw.docsRoot)?.trim();
  const mode = raw.mode;
  if (root === undefined || root.length === 0) return null;
  if (!isAbsoluteRoot(root)) return null;
  if (docsRoot === undefined || docsRoot.length === 0) return null;
  if (isEscapingDocsRoot(docsRoot)) return null;
  if (mode !== 'dev' && mode !== 'preview') return null;
  const port = typeof raw.port === 'number' ? raw.port : undefined;
  const customContext = parseCustomContext(raw.customContext);
  return {
    root,
    docsRoot,
    mode,
    ...(port === undefined ? {} : { port }),
    ...(customContext === undefined ? {} : { customContext }),
  };
}

/** 解析项目数组：丢弃非法条目（不因一条坏数据丢掉整个列表）。 */
function parseProjects(raw: unknown): VitePressProject[] {
  if (!Array.isArray(raw)) return [];
  const projects: VitePressProject[] = [];
  for (const item of raw) {
    const project = parseProject(item);
    if (project !== null) projects.push(project);
  }
  return projects;
}

/** 解析首检状态；结构不合法时返回 null。 */
function parseProbed(raw: unknown): ProbedState | null {
  if (!isRecord(raw)) return null;
  const at = asString(raw.at);
  const hasVitepress = asBoolean(raw.hasVitepress);
  if (at === undefined || hasVitepress === undefined) return null;
  const signals = Array.isArray(raw.signals)
    ? raw.signals.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    at,
    hasVitepress,
    ...(signals === undefined ? {} : { signals }),
  };
}

/** 解析知识桥接配置（只取已知字段，非法值丢弃以便继承）。 */
function parseKnowledge(raw: unknown): Partial<KnowledgeConfig> {
  if (!isRecord(raw)) return {};
  const enabled = asBoolean(raw.enabled);
  const exportEnabled = asBoolean(raw.exportEnabled);
  const tokenBudget =
    typeof raw.tokenBudget === 'number' && Number.isFinite(raw.tokenBudget)
      ? raw.tokenBudget
      : undefined;
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(exportEnabled === undefined ? {} : { exportEnabled }),
    ...(tokenBudget === undefined ? {} : { tokenBudget }),
  };
}

/** 解析待办记录；`null` 表示显式清空，缺省表示继承。 */
function parseAutoUpdatePending(
  raw: unknown,
): AutoUpdatePending | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const at = asString(raw.at);
  if (at === undefined) return undefined;
  const files = Array.isArray(raw.files)
    ? raw.files.filter((item): item is string => typeof item === 'string')
    : [];
  return { at, files };
}

/** 解析自动更新配置（只取已知字段，非法值丢弃以便继承）。 */
function parseAutoUpdate(
  raw: unknown,
): WorkspaceSettingsDocument['autoUpdate'] {
  if (!isRecord(raw)) return undefined;
  const enabled = asBoolean(raw.enabled);
  const confirmed = asBoolean(raw.confirmed);
  const pending = parseAutoUpdatePending(raw.pending);
  const parsed: NonNullable<WorkspaceSettingsDocument['autoUpdate']> = {
    ...(enabled === undefined ? {} : { enabled }),
    ...(confirmed === undefined ? {} : { confirmed }),
    ...(pending === undefined ? {} : { pending }),
  };
  return Object.keys(parsed).length === 0 ? undefined : parsed;
}

/** 解析设置面（只取已知字段；缺省字段保持缺省以便继承）。 */
export function parseSettings(raw: unknown): WorkspaceSettingsDocument {
  if (!isRecord(raw)) return {};
  const enabled = asBoolean(raw.enabled);
  const defaultTheme = asString(raw.defaultTheme);
  const autoUpdate = parseAutoUpdate(raw.autoUpdate);
  const i18n = isRecord(raw.i18n)
    ? { enabled: asBoolean(raw.i18n.enabled) }
    : undefined;
  const customContext = parseCustomContext(raw.customContext);
  // 只解析一次：`parseKnowledge` 的返回值同时用于判空与落值。
  const knowledge = parseKnowledge(raw.knowledge);
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(defaultTheme === undefined ? {} : { defaultTheme }),
    ...(autoUpdate === undefined ? {} : { autoUpdate }),
    ...(i18n === undefined
      ? {}
      : i18n.enabled === undefined
        ? {}
        : { i18n: { enabled: i18n.enabled } }),
    ...(Object.keys(knowledge).length === 0 ? {} : { knowledge }),
    ...(customContext === undefined ? {} : { customContext }),
  };
}

/** 归一化字符串数组：非数组视为缺省，非字符串项直接丢弃（宽容降级）。 */
function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') items.push(item);
  }
  return items;
}

/**
 * 解析落盘的知识索引快照；结构不合法时降级为 undefined（不抛错）。
 *
 * 索引是纯导航缓存：坏掉的索引不应让整个单元不可读。校验口径：`entries`
 * 必须是数组，且每条具备 `path: string` 与 `title: string`，任一条不满足即
 * 整体降级；其余字段按宽容口径补缺省，保证消费方拿到的条目形状完整。
 */
function parseKnowledgeIndex(value: unknown): KnowledgeIndex | undefined {
  if (!isRecord(value)) return undefined;
  if (!Array.isArray(value.entries)) return undefined;
  const entries: KnowledgeEntry[] = [];
  for (const rawEntry of value.entries) {
    if (!isRecord(rawEntry)) return undefined;
    const path = asString(rawEntry.path);
    const title = asString(rawEntry.title);
    if (path === undefined || title === undefined) return undefined;
    entries.push({
      path,
      title,
      description: asString(rawEntry.description) ?? '',
      headings: asStringArray(rawEntry.headings) ?? [],
      keywords: asStringArray(rawEntry.keywords) ?? [],
      updatedAt: asString(rawEntry.updatedAt) ?? '',
    });
  }
  return { entries, scannedAt: asString(value.scannedAt) ?? '' };
}

/**
 * 把落盘文档解析成单元文档；结构不合法时返回 null。
 *
 * @param raw 已 `JSON.parse` 的原始值。
 * @param fallbackId 文档缺 `workspaceId` 时使用的兜底 id（文件名反解不出来）。
 */
export function parseUnitDocument(
  raw: unknown,
  fallbackId: string,
): WorkspaceUnitDocument | null {
  if (!isRecord(raw)) return null;
  const workspaceId = asString(raw.workspaceId) ?? fallbackId;
  const schemaVersion =
    typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 0;
  if (schemaVersion > CONFIG_SCHEMA_VERSION) return null;
  const settings = parseSettings(raw);
  const workspacePath = asString(raw.workspacePath);
  const updatedAt = asString(raw.updatedAt);
  const askedCreate = asBoolean(raw.askedCreate);
  const probed = parseProbed(raw.probed);
  const knowledgeIndex = parseKnowledgeIndex(raw.knowledgeIndex);
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    workspaceId,
    ...(workspacePath === undefined ? {} : { workspacePath }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(askedCreate === undefined ? {} : { askedCreate }),
    probed,
    projects: parseProjects(raw.projects),
    ...(knowledgeIndex === undefined ? {} : { knowledgeIndex }),
    ...settings,
  };
}

/**
 * 三层合并出该工作区的生效设置。
 *
 * @param unit 工作区单元（可为空文档）。
 * @param defaults 共享继承层。
 * @returns 生效设置（新对象，不与入参共享引用）。
 */
export function resolveSettings(
  unit: WorkspaceSettingsDocument,
  defaults: WorkspaceSettingsDocument,
): WorkspaceSettings {
  const base = codeDefaults();
  return {
    enabled: unit.enabled ?? defaults.enabled ?? base.enabled,
    autoUpdate: {
      enabled:
        unit.autoUpdate?.enabled ??
        defaults.autoUpdate?.enabled ??
        base.autoUpdate.enabled,
      confirmed:
        unit.autoUpdate?.confirmed ??
        defaults.autoUpdate?.confirmed ??
        base.autoUpdate.confirmed,
      pending:
        unit.autoUpdate?.pending === undefined
          ? (defaults.autoUpdate?.pending ?? base.autoUpdate.pending)
          : unit.autoUpdate.pending,
    },
    knowledge: {
      enabled:
        unit.knowledge?.enabled ??
        defaults.knowledge?.enabled ??
        base.knowledge.enabled,
      exportEnabled:
        unit.knowledge?.exportEnabled ??
        defaults.knowledge?.exportEnabled ??
        base.knowledge.exportEnabled,
      tokenBudget:
        unit.knowledge?.tokenBudget ??
        defaults.knowledge?.tokenBudget ??
        base.knowledge.tokenBudget,
    },
    defaultTheme:
      unit.defaultTheme ?? defaults.defaultTheme ?? base.defaultTheme,
    i18n: {
      enabled:
        unit.i18n?.enabled ?? defaults.i18n?.enabled ?? base.i18n.enabled,
    },
    customContext: {
      ...base.customContext,
      ...(defaults.customContext ?? {}),
      ...(unit.customContext ?? {}),
    },
  };
}

/**
 * 把单元文档补全成完整单元（设置面经三层合并，状态字段取文档自身）。
 *
 * @param document 落盘文档（可为空）。
 * @param defaults 共享继承层。
 * @param workspaceId 工作区 id（文档缺省时补上）。
 * @param now 写入时刻（测试可注入）。
 */
export function resolveUnit(
  document: WorkspaceUnitDocument,
  defaults: WorkspaceSettingsDocument,
  workspaceId: string,
  now: Date = new Date(),
): WorkspaceUnit {
  const settings = resolveSettings(document, defaults);
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    workspaceId:
      document.workspaceId.length > 0 ? document.workspaceId : workspaceId,
    workspacePath: document.workspacePath ?? '',
    updatedAt: document.updatedAt ?? now.toISOString(),
    probed: document.probed ?? null,
    askedCreate: document.askedCreate ?? false,
    projects: document.projects ?? [],
    knowledgeIndex: document.knowledgeIndex ?? null,
    ...settings,
  };
}

/** 读取 JSON 文件；不存在返回 null，其余错误抛出。 */
async function readJsonFile(path: string): Promise<unknown | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
  return JSON.parse(text) as unknown;
}

/**
 * 原子写入 JSON 文件（`writeFileAtomic`：随机后缀兄弟 + rename）。
 *
 * 先写临时兄弟文件再 rename，读者只会看到旧的完整内容或新的完整内容；
 * Windows 上的 EACCES/EBUSY/EPERM 由该实现内部有界重试。
 */
async function writeJsonFile(path: string, value: unknown): Promise<void> {
  // 不在这里预 mkdir：`writeFileAtomic` 的 `dirMode` 只对**新建**目录生效，
  // 先以默认 mode 建好目录会让 dirMode 失效（单元目录本该 0o700）。
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, {
    mode: UNIT_FILE_MODE,
    dirMode: 0o700,
  });
}

/**
 * 读取共享继承层；缺失或损坏都降级为空对象（继承层坏掉不该让插件瘫痪）。
 *
 * @param configDir 插件配置目录。
 * @param warn 告警回调（默认 `console.warn`）。
 */
export async function loadDefaults(
  configDir: string,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<WorkspaceSettingsDocument> {
  const path = resolveDefaultsPath(configDir);
  try {
    const raw = await readJsonFile(path);
    if (raw === null) return {};
    return parseSettings(raw);
  } catch (error) {
    warn(
      `[${PLUGIN_DIR_NAME}] defaults.json 读取失败，按空继承层处理：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return {};
  }
}

/**
 * 读取一个工作区的落盘单元文档。
 *
 * @param configDir 插件配置目录。
 * @param workspaceId 工作区 id。
 * @param warn 告警回调。
 * @returns 文档；文件不存在或损坏时返回 `{ workspaceId }` 空文档。
 */
export async function readUnitDocument(
  configDir: string,
  workspaceId: string,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<WorkspaceUnitDocument> {
  const path = resolveUnitPath(configDir, workspaceId);
  let raw: unknown | null;
  try {
    raw = await readJsonFile(path);
  } catch (error) {
    warn(
      `[${PLUGIN_DIR_NAME}] 工作区单元读取失败（${workspaceId}），按空配置处理：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { workspaceId };
  }
  if (raw === null) return { workspaceId };
  const document = parseUnitDocument(raw, workspaceId);
  if (document === null) {
    warn(
      `[${PLUGIN_DIR_NAME}] 工作区单元结构不合法（${workspaceId}），按空配置处理`,
    );
    return { workspaceId };
  }
  return document;
}

/**
 * 原子写入一个工作区单元文档（自动补 `schemaVersion` / `updatedAt`）。
 *
 * @param configDir 插件配置目录。
 * @param document 待写文档。
 * @param now 写入时刻（测试可注入）。
 * @returns 写入的绝对路径。
 */
export async function writeUnitDocument(
  configDir: string,
  document: WorkspaceUnitDocument,
  now: Date = new Date(),
): Promise<string> {
  const path = resolveUnitPath(configDir, document.workspaceId);
  const payload: WorkspaceUnitDocument = {
    ...document,
    schemaVersion: CONFIG_SCHEMA_VERSION,
    updatedAt: now.toISOString(),
  };
  await writeJsonFile(path, payload);
  return path;
}

/**
 * 读取某工作区的**生效**配置（三层合并后的完整单元）。
 *
 * @param configDir 插件配置目录。
 * @param workspaceId 工作区 id。
 * @param warn 告警回调。
 */
export async function loadWorkspaceUnit(
  configDir: string,
  workspaceId: string,
  warn?: (message: string) => void,
): Promise<WorkspaceUnit> {
  const defaults = await loadDefaults(configDir, warn);
  const document = await readUnitDocument(configDir, workspaceId, warn);
  return resolveUnit(document, defaults, workspaceId);
}

/**
 * 读取-修改-写回一个工作区单元（单实例串行假设，不做跨进程文件锁）。
 *
 * 只把 `mutate` 实际改到的字段写回，未触碰的设置面保持「未写」状态以继续
 * 继承 defaults——这是缺省继承不被一次写操作固化的关键。
 *
 * `mutate` 返回 `false` 表示「无需写回」（如 remove 未命中）：此时**不落盘**，
 * 否则对一个从未配置过的工作区调 remove 会凭空造出空单元文件，聚合视图随即
 * 多出一个 0 项目分组。
 *
 * @param configDir 插件配置目录。
 * @param workspaceId 工作区 id。
 * @param mutate 在落盘文档上就地修改；返回 `false` 跳过写回。
 * @param now 写入时刻。
 * @returns 修改后的生效单元。
 */
export async function updateWorkspaceUnit(
  configDir: string,
  workspaceId: string,
  mutate: (document: WorkspaceUnitDocument) => void | boolean,
  now: Date = new Date(),
  warn?: (message: string) => void,
): Promise<WorkspaceUnit> {
  const defaults = await loadDefaults(configDir, warn);
  const document = await readUnitDocument(configDir, workspaceId, warn);
  const next: WorkspaceUnitDocument = { ...document, workspaceId };
  const shouldWrite = mutate(next) !== false;
  if (shouldWrite) await writeUnitDocument(configDir, next, now);
  return resolveUnit(next, defaults, workspaceId, now);
}

/**
 * 扫描单元目录，列出全部工作区文档（聚合视图的数据源）。
 *
 * 单文件损坏只跳过该文件并告警，不影响其他工作区。
 *
 * @param configDir 插件配置目录。
 * @param warn 告警回调。
 */
export async function listUnitDocuments(
  configDir: string,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<WorkspaceUnitDocument[]> {
  const dir = resolveUnitsDir(configDir);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
  const documents: WorkspaceUnitDocument[] = [];
  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith('.json')) continue;
    const path = join(dir, entry);
    let raw: unknown | null;
    try {
      raw = await readJsonFile(path);
    } catch (error) {
      warn(
        `[${PLUGIN_DIR_NAME}] 工作区单元读取失败（${entry}），已跳过：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      continue;
    }
    if (raw === null) continue;
    // 文件名是哈希，反解只能靠文档内的 workspaceId；缺失时用文件名兜底。
    const document = parseUnitDocument(raw, entry.replace(/\.json$/i, ''));
    if (document === null) {
      warn(`[${PLUGIN_DIR_NAME}] 工作区单元结构不合法（${entry}），已跳过`);
      continue;
    }
    documents.push(document);
  }
  return documents;
}

/**
 * 跨工作区聚合项目列表。
 *
 * @param configDir 插件配置目录。
 * @param knownWorkspaceIds 当前仍存在的工作区 id 集合；给出时，不在集合内的
 *   单元标记为 `orphan`（残留文件不自动删除，只标注）。
 * @param warn 告警回调。
 */
export async function listProjectsByWorkspace(
  configDir: string,
  knownWorkspaceIds?: ReadonlySet<string>,
  warn?: (message: string) => void,
): Promise<WorkspaceProjectsGroup[]> {
  const documents = await listUnitDocuments(configDir, warn);
  return documents.map((document) => ({
    workspaceId: document.workspaceId,
    workspacePath: document.workspacePath ?? '',
    orphan:
      knownWorkspaceIds === undefined
        ? false
        : !knownWorkspaceIds.has(document.workspaceId),
    projects: document.projects ?? [],
  }));
}

/**
 * 同 root 的项目在列表里的下标（root 比较按原样字符串，不做 realpath——
 * 归一化会引入符号链接解析与大小写差异，反而让「同 root」判定不可预期）。
 */
export function findProjectIndex(
  projects: readonly VitePressProject[],
  root: string,
): number {
  return projects.findIndex((project) => project.root === root);
}
