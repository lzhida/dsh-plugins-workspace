/**
 * dsh-vitepress 项目管理工具：`vitepress_project_add` /
 * `vitepress_project_remove` / `vitepress_project_list`（卡 2 共 3 个工具）。
 *
 * **工作区归属（工具自动判定，不需要入参）**：
 *   1. `exec.agent.session.header.cwd` 取会话创建时的绝对工作目录——
 *      header 在会话创建时固定，不随 worktree 隔离或后续 cd 漂移
 *      （先例 plugins/dsh-kanban/src/host/tools.ts:240）；
 *   2. `ctx.workspaceRegistry.resolveByPath(cwd)` 按规范化路径反查工作区
 *      （dsh-workspace `WorkspaceRegistry.resolveByPath`）。
 *   任一步失败都返回明确错误，**绝不静默写进全局桶**——写错工作区比报错
 *   更糟（配置单元按工作区隔离，写错等于数据落进别的工作区）。
 *
 * 配置单元布局与三层合并见 `src/store.ts` 头注释。本文件只做参数归一、
 * 工作区解析与输出渲染，读写语义全部在 store 层。
 *
 * @module dsh-vitepress/tools/project-tools
 */
import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';

import {
  findProjectIndex,
  isAbsoluteRoot,
  isEscapingDocsRoot,
  listProjectsByWorkspace,
  loadWorkspaceUnit,
  normalizeRoot,
  resolveConfigDir,
  updateWorkspaceUnit,
  type CustomContext,
  type ProjectMode,
  type VitePressProject,
  type WorkspaceProjectsGroup,
} from '../store.ts';

/** 工具名常量（契约测试与文档引用同一份）。 */
export const PROJECT_ADD_TOOL = 'vitepress_project_add';
export const PROJECT_REMOVE_TOOL = 'vitepress_project_remove';
export const PROJECT_LIST_TOOL = 'vitepress_project_list';

/** 本卡注册的工具名（顺序即注册顺序）。 */
export const PROJECT_TOOL_NAMES = [
  PROJECT_ADD_TOOL,
  PROJECT_REMOVE_TOOL,
  PROJECT_LIST_TOOL,
] as const;

/** 松散 JSON 输出 schema（与 elkjvl 的 JSON_OUT 同款）。 */
const JSON_OUT = { type: 'json' } as const;

/**
 * 工作区注册表的最小结构面（只取本插件需要的两个方法）。
 *
 * 用结构面而非直接 import 宿主类型：插件不该为了两个方法把 dsh-workspace 的
 * 类型面拉进公开 API。但类型层仍做一次兼容校验（文件末尾的 `satisfies`），
 * 结构面与宿主签名漂移会在 typecheck 阶段暴露，而不是运行期静默失配。
 */
export interface WorkspaceFace {
  resolveByPath(
    path: string,
  ): Promise<{ id: string; path: string } | undefined>;
  list(): Array<{ id: string; path: string }>;
}

/** 会话头的最小结构面。 */
interface SessionFace {
  header: { cwd?: string };
}

/** 执行上下文的最小结构面（ToolRunContext 的子集）。 */
interface AgentFace {
  session: SessionFace;
}

/** 工具依赖（测试可注入假实现，生产由 apply 装配）。 */
export interface ProjectToolDeps {
  /** 解析插件配置目录（默认按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口（默认 console.warn）。 */
  warn?: (message: string) => void;
  /** 当前时刻（测试可注入）。 */
  now?: () => Date;
}

/**
 * 可无损序列化的 JSON 值（与宿主 `JsonValue` 结构等价）。
 *
 * 本地声明而非 import 宿主类型：json 根 schema 的 `execute` 返回类型由
 * 这个结构决定，插件不该为一个纯类型别名把 dsh-util-values 拉进依赖。
 */
type JsonLike =
  string | number | boolean | null | JsonLike[] | { [key: string]: JsonLike };

/** 深度 JSON 化：json 根 schema 的返回值必须是可无损序列化的普通对象。 */
function json<T>(value: T): JsonLike {
  return JSON.parse(JSON.stringify(value)) as JsonLike;
}

/**
 * 工具错误：带稳定 code。
 *
 * 宿主 `dsh-tools` 的 `errorInfo()` 只认 `HarnessError` 实例，其余抛错只保留
 * message——所以码必须**进 message**才到得了模型（对齐本仓 `BoardError` 先例
 * `plugins/dsh-kanban/src/local/board-errors.ts:28-35` 的
 * `Error: <code>: <detail>` 形态）。`code` 字段同时保留，供进程内调用方直接读。
 */
export class ProjectToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`Error: ${code}: ${message}`);
    this.name = 'ProjectToolError';
    this.code = code;
  }
}

/** 取执行上下文里的会话 cwd（缺失时返回 undefined）。 */
function sessionCwd(exec: ToolRunContext): string | undefined {
  const agent = (exec as { agent?: AgentFace }).agent;
  const cwd = agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined;
}

/**
 * 解析调用会话所属工作区；解析不出来时抛出明确错误。
 *
 * @param workspaces 工作区注册表面（宿主缺失时为 undefined）。
 * @param exec 工具执行上下文。
 */
export async function resolveCallerWorkspace(
  workspaces: WorkspaceFace | undefined,
  exec: ToolRunContext,
): Promise<{ id: string; path: string }> {
  if (workspaces === undefined) {
    throw new ProjectToolError(
      'workspaceUnavailable',
      '宿主未提供工作区注册表（workspaceRegistry），无法判定当前会话属于哪个工作区；本插件的配置按工作区隔离，不能在无工作区归属时读写。',
    );
  }
  const cwd = sessionCwd(exec);
  if (cwd === undefined) {
    throw new ProjectToolError(
      'workspaceUnresolved',
      '当前会话没有记录工作目录（session.header.cwd），无法判定所属工作区。请在工作区内发起会话后重试。',
    );
  }
  const workspace = await workspaces.resolveByPath(cwd);
  if (workspace === undefined) {
    throw new ProjectToolError(
      'workspaceUnresolved',
      `会话工作目录 ${cwd} 不属于任何已注册工作区，无法判定配置归属。请在 DSH 工作区内发起会话后重试。`,
    );
  }
  return { id: workspace.id, path: workspace.path };
}

/**
 * 归一化文档目录：统一正斜杠、去首尾分隔符；空串视为 `.`。
 *
 * 绝对性 / `..` 逃逸判定在 store 层（`isAbsoluteRoot` / `isEscapingDocsRoot`），
 * 读取侧与本文件共用同一份，避免「工具拦了、手工编辑绕过」。
 */
export function normalizeDocsRoot(value: string): string {
  const trimmed = value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return trimmed.length === 0 ? '.' : trimmed;
}

/** 解析 mode 入参（非法值报错而非静默取默认）。 */
function parseMode(value: unknown): ProjectMode {
  if (value === undefined || value === null) return 'dev';
  if (value === 'dev' || value === 'preview') return value;
  throw new ProjectToolError(
    'invalidInput',
    `mode 只能是 "dev" 或 "preview"（收到 ${JSON.stringify(value)}）。`,
  );
}

/** 解析端口入参（1..65535 的整数）。 */
function parsePort(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 65535
  ) {
    throw new ProjectToolError(
      'invalidInput',
      `port 必须是 1..65535 的整数（收到 ${JSON.stringify(value)}）。`,
    );
  }
  return value;
}

/**
 * 解析自定义上下文入参。
 *
 * `files` 只登记引用、**不校验文件是否存在**（读取失败由消费方报错）；
 * 非字符串元素被丢弃，`notes` 去空白后为空则视为未给出。
 */
function parseCustomContextInput(value: unknown): CustomContext | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectToolError(
      'invalidInput',
      'customContext 必须是对象，形如 { notes?: string, files?: string[] }。',
    );
  }
  const record = value as Record<string, unknown>;
  const notesRaw = record.notes;
  if (notesRaw !== undefined && typeof notesRaw !== 'string') {
    throw new ProjectToolError(
      'invalidInput',
      'customContext.notes 必须是字符串。',
    );
  }
  const filesRaw = record.files;
  if (filesRaw !== undefined && !Array.isArray(filesRaw)) {
    throw new ProjectToolError(
      'invalidInput',
      'customContext.files 必须是字符串数组。',
    );
  }
  const notes = typeof notesRaw === 'string' ? notesRaw.trim() : '';
  const files = Array.isArray(filesRaw)
    ? filesRaw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];
  if (notes.length === 0 && files.length === 0) return undefined;
  return {
    ...(notes.length === 0 ? {} : { notes }),
    ...(files.length === 0 ? {} : { files }),
  };
}

/** 渲染项目列表为多行文本。 */
function renderProjects(projects: readonly VitePressProject[]): string {
  if (projects.length === 0) return '（无已登记项目）';
  return projects
    .map((project) => {
      const port = project.port === undefined ? '' : ` :${project.port}`;
      const notes =
        project.customContext?.notes === undefined
          ? ''
          : `｜上下文 ${project.customContext.notes.length} 字`;
      const files =
        project.customContext?.files === undefined
          ? ''
          : `｜引用 ${project.customContext.files.length} 个文件`;
      return `- ${project.root}（docsRoot=${project.docsRoot}, mode=${project.mode}${port}）${notes}${files}`;
    })
    .join('\n');
}

/**
 * 构造三个项目管理工具定义。
 *
 * @param ctx cordis 上下文（用于软取 workspaceRegistry）。
 * @param deps 可注入依赖（测试用）。
 * @returns 三个工具定义（顺序与 {@link PROJECT_TOOL_NAMES} 一致）。
 */
export function createProjectTools(
  ctx: Context,
  deps: ProjectToolDeps = {},
): ToolDefinition[] {
  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const now = deps.now ?? (() => new Date());
  // 工作区注册表**调用时**软取：不进 inject，也不在 apply 期捕获。
  //
  // 不进 inject：硬注入会让插件在无 workspaceRegistry 的宿主形态下整个停摆，
  // 连检测纯函数都不可用。
  // 不在 apply 期捕获：workspaceRegistry 的提供方初始化是 async，`ctx.get` 只
  // 返回提供方 fiber 已 ACTIVE 的服务；若本插件先于注册表就绪装载，闭包里会
  // 永久留住 undefined，注册表随后就绪也不自愈。每次调用重读才跟得上注册表
  // 就绪与 HMR 重载。
  const readWorkspaces = (): WorkspaceFace | undefined =>
    (ctx as { get?: (key: string) => unknown }).get?.('workspaceRegistry') as
      WorkspaceFace | undefined;

  const add = defineTool({
    name: PROJECT_ADD_TOOL,
    description:
      'Register (or update) one VitePress docs project in the CURRENT workspace. ' +
      'root must be an absolute path; docsRoot is relative to root. ' +
      'Re-adding the same root updates it in place (replaced=true) and keeps the ' +
      'previous customContext when the new call omits it. ' +
      'The workspace is resolved from the calling session automatically — do not pass it.',
    parameters: {
      root: {
        type: 'string',
        required: true,
        description: 'Absolute path of the docs project root.',
      },
      docsRoot: {
        type: 'string',
        required: true,
        description:
          'Docs directory relative to root (use "." when root is the docs dir).',
      },
      mode: {
        type: 'string',
        enum: ['dev', 'preview'],
        description: 'Serve mode (default "dev").',
      },
      port: {
        type: 'integer',
        description: 'Fixed port 1..65535; omit to let the upstream pick one.',
      },
      customContext: {
        type: 'object',
        additionalProperties: false,
        description:
          'Optional writing context: { notes?: string (free text), files?: string[] (project-relative refs, existence NOT checked) }.',
        properties: {
          notes: {
            type: 'string',
            description: 'Free-text writing constraints.',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Project-relative file references.',
          },
        },
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value) => {
        const v = value as {
          workspaceId?: string;
          replaced?: boolean;
          project?: VitePressProject;
          projects?: VitePressProject[];
        };
        const head = v.replaced === true ? '已更新项目' : '已登记项目';
        const project = v.project;
        const detail =
          project === undefined
            ? ''
            : `\n- ${project.root}（docsRoot=${project.docsRoot}, mode=${project.mode}${
                project.port === undefined ? '' : ` :${project.port}`
              }）`;
        return [
          {
            type: 'text',
            text: `${head}（工作区 ${v.workspaceId ?? '?'}）${detail}\n当前共 ${v.projects?.length ?? 0} 个项目：\n${renderProjects(v.projects ?? [])}`,
          },
        ];
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = (args ?? {}) as {
        root?: unknown;
        docsRoot?: unknown;
        mode?: unknown;
        port?: unknown;
        customContext?: unknown;
      };
      const rawRoot = typeof input.root === 'string' ? input.root.trim() : '';
      if (rawRoot.length === 0) {
        throw new ProjectToolError('invalidInput', 'root 必须是非空绝对路径。');
      }
      if (typeof input.docsRoot !== 'string') {
        throw new ProjectToolError('invalidInput', 'docsRoot 必须是字符串。');
      }
      const root = normalizeRoot(rawRoot);
      // 工具描述对外承诺「root must be an absolute path」：相对路径的语义取决于
      // 进程 cwd，与「工作区归属由会话 header 决定」的模型冲突，必须拒。
      if (!isAbsoluteRoot(root)) {
        throw new ProjectToolError(
          'invalidInput',
          `root 必须是绝对路径（收到 ${JSON.stringify(root)}）；相对路径的语义取决于进程工作目录，与按会话工作区归属的模型冲突。`,
        );
      }
      const docsRoot = normalizeDocsRoot(input.docsRoot);
      if (isEscapingDocsRoot(docsRoot)) {
        throw new ProjectToolError(
          'invalidInput',
          `docsRoot 不能越出项目根（收到 ${JSON.stringify(docsRoot)}）；它必须是相对 root 的目录。`,
        );
      }
      const mode = parseMode(input.mode);
      const port = parsePort(input.port);
      const customContext = parseCustomContextInput(input.customContext);
      const workspace = await resolveCallerWorkspace(readWorkspaces(), exec);

      let replaced = false;
      const unit = await updateWorkspaceUnit(
        configDir(),
        workspace.id,
        (document) => {
          const projects = [...(document.projects ?? [])];
          const index = findProjectIndex(projects, root);
          if (index >= 0) {
            replaced = true;
            const previous = projects[index];
            // customContext 缺省时保留原值：静默清空用户登记的写作约束
            // 是比「不更新」更糟的意外行为。
            const mergedContext = customContext ?? previous?.customContext;
            projects[index] = {
              root,
              docsRoot,
              mode,
              ...(port === undefined ? {} : { port }),
              ...(mergedContext === undefined
                ? {}
                : { customContext: mergedContext }),
            };
          } else {
            projects.push({
              root,
              docsRoot,
              mode,
              ...(port === undefined ? {} : { port }),
              ...(customContext === undefined ? {} : { customContext }),
            });
          }
          document.projects = projects;
          document.workspacePath = workspace.path;
        },
        now(),
        warn,
      );

      const project = unit.projects.find((item) => item.root === root);
      return json({
        workspaceId: unit.workspaceId,
        replaced,
        project: project ?? null,
        projects: unit.projects,
      });
    },
  });

  const remove = defineTool({
    name: PROJECT_REMOVE_TOOL,
    description:
      'Remove one registered VitePress docs project (matched by root) from the CURRENT workspace. ' +
      'Returns removed=false with reason "notFound" when the root is not registered. ' +
      'The workspace is resolved from the calling session automatically — do not pass it.',
    parameters: {
      root: {
        type: 'string',
        required: true,
        description: 'Absolute path of the docs project root to remove.',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value) => {
        const v = value as {
          workspaceId?: string;
          removed?: boolean;
          root?: string;
          projects?: VitePressProject[];
        };
        const head =
          v.removed === true
            ? `已移除 ${v.root ?? ''}`
            : `${v.root ?? ''} 未登记（notFound）`;
        return [
          {
            type: 'text',
            text: `${head}（工作区 ${v.workspaceId ?? '?'}）\n剩余 ${v.projects?.length ?? 0} 个项目：\n${renderProjects(v.projects ?? [])}`,
          },
        ];
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = (args ?? {}) as { root?: unknown };
      const rawRoot = typeof input.root === 'string' ? input.root.trim() : '';
      if (rawRoot.length === 0) {
        throw new ProjectToolError('invalidInput', 'root 必须是非空绝对路径。');
      }
      const root = normalizeRoot(rawRoot);
      const workspace = await resolveCallerWorkspace(readWorkspaces(), exec);

      let removed = false;
      const unit = await updateWorkspaceUnit(
        configDir(),
        workspace.id,
        (document) => {
          const projects = [...(document.projects ?? [])];
          const index = findProjectIndex(projects, root);
          if (index < 0) {
            // 未命中 → 返回 false 跳过写回：否则对一个从未配置过的工作区调
            // remove 会凭空造出空单元文件，聚合视图随即多出一个 0 项目分组。
            return false;
          }
          removed = true;
          projects.splice(index, 1);
          document.projects = projects;
          document.workspacePath = workspace.path;
          return true;
        },
        now(),
        warn,
      );

      return json({
        workspaceId: unit.workspaceId,
        removed,
        root,
        ...(removed ? {} : { reason: 'notFound' }),
        projects: unit.projects,
      });
    },
  });

  const list = defineTool({
    name: PROJECT_LIST_TOOL,
    description:
      'List VitePress docs projects. By default returns the CURRENT workspace only. ' +
      'Set allWorkspaces=true to get a cross-workspace aggregate grouped by workspace ' +
      '(units whose workspace no longer exists are marked orphan).',
    parameters: {
      allWorkspaces: {
        type: 'boolean',
        description:
          'true = aggregate every workspace unit under the plugin config dir (default false = current workspace only).',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value) => {
        const v = value as {
          workspaceId?: string | null;
          projects?: VitePressProject[];
          groups?: WorkspaceProjectsGroup[];
        };
        if (Array.isArray(v.groups)) {
          const lines = v.groups.map((group) => {
            const mark = group.orphan ? '（孤儿单元）' : '';
            return `## ${group.workspaceId}${mark} — ${group.projects.length} 个项目\n${renderProjects(group.projects)}`;
          });
          return [
            {
              type: 'text',
              text:
                lines.length === 0
                  ? '跨工作区聚合：没有任何配置单元。'
                  : `跨工作区聚合（${v.groups.length} 个工作区）：\n${lines.join('\n\n')}`,
            },
          ];
        }
        return [
          {
            type: 'text',
            text: `工作区 ${v.workspaceId ?? '?'} 的项目（${v.projects?.length ?? 0} 个）：\n${renderProjects(v.projects ?? [])}`,
          },
        ];
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = (args ?? {}) as { allWorkspaces?: unknown };
      const configDirPath = configDir();

      if (input.allWorkspaces === true) {
        // 聚合视图需要「哪些工作区还存在」来标注孤儿单元；注册表不可用时
        // 退化为不标注（而非整体失败）——聚合列表本身仍有价值。
        const registry = readWorkspaces();
        let known: Set<string> | undefined;
        if (registry !== undefined) {
          try {
            known = new Set(registry.list().map((item) => item.id));
          } catch {
            known = undefined;
          }
        }
        const groups = await listProjectsByWorkspace(
          configDirPath,
          known,
          warn,
        );
        return json({ workspaceId: null, groups });
      }

      const workspace = await resolveCallerWorkspace(readWorkspaces(), exec);
      const unit = await loadWorkspaceUnit(configDirPath, workspace.id, warn);
      return json({
        workspaceId: unit.workspaceId,
        workspacePath: unit.workspacePath,
        projects: unit.projects,
      });
    },
  });

  return [add, remove, list];
}

/**
 * 类型层兼容校验：宿主的 `ctx.workspaceRegistry` 必须满足本插件的结构面。
 *
 * 只做类型断言、不产生运行时代码（`import type` 在编译期擦除）。这样
 * dsh-workspace 的方法签名变更会在 `pnpm typecheck` 阶段失败，而不是等运行期
 * 工具报「方法不存在」——devDependency 因此是**真的被用到**，不是摆设。
 */
type HostWorkspaceRegistry =
  import('@deepseek-ai/dsh-workspace').WorkspaceRegistry;
const _workspaceFaceCompatible = (
  registry: HostWorkspaceRegistry,
): WorkspaceFace => registry;
void _workspaceFaceCompatible;
