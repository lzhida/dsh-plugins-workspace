/**
 * dsh-vitepress 文档知识化桥接工具：`vitepress_wiki_search` /
 * `vitepress_wiki_read`（扩 3 共 2 个工具，注册后总数 9）。
 *
 * **恒注册**：两个工厂总是返回 `ToolDefinition`，无论工作区的
 * `knowledge.enabled` 总闸是否开启。总闸只在 **execute 执行期**判定——
 * 关闭时抛 `knowledgeDisabled`（文本必含「该工作区未启用知识桥接，请在
 * 面板设置区开启」），绝不用空数组 / 空正文冒充成功，避免模型误以为
 * 「搜过了没有」而漏掉真实存在的文档。
 *
 * **工作区归属**：入参显式 `workspaceId` 优先（必须在注册表内，否则
 * `notInWorkspace`），否则走 `resolveCallerWorkspace` 按会话 cwd 反查；
 * 解析不到一律明确报错，绝不跨工作区读写。
 *
 * 检索/读取的**语义**都在只读的 `knowledge/*` 纯函数里（`searchKnowledge`
 * 打分排序、`resolveDocsPath` 防越界）；本文件只做参数归一、工作区/总闸
 * 判定与输出渲染。索引缓存与编译由注入的 `KnowledgeService` 提供
 * （`getIndex` 在总闸关闭时返回 `null`）。
 *
 * @module dsh-vitepress/tools/wiki-tools
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';

import {
  loadWorkspaceUnit,
  resolveConfigDir,
  type WorkspaceUnit,
} from '../store.ts';
import { resolveDocsPath } from '../knowledge/reader.ts';
import { searchKnowledge } from '../knowledge/search.ts';
import {
  createKnowledgeService,
  type KnowledgeService,
} from '../knowledge/service.ts';
import {
  ProjectToolError,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';
import { json } from './json.ts';

/** 工具名常量（契约测试与文档引用同一份）。 */
export const WIKI_SEARCH_TOOL = 'vitepress_wiki_search';
export const WIKI_READ_TOOL = 'vitepress_wiki_read';

/** 松散 JSON 输出 schema（与 build/project 工具同款）。 */
const JSON_OUT = { type: 'json' } as const;

/** `topK` 缺省值（与 `searchKnowledge` 的默认一致）。 */
const DEFAULT_TOP_K = 5;

/**
 * 把 `docsRoot`（相对项目根）归一成 POSIX 前缀；`.` 与空串归一成 ''。
 * 与 `knowledge/service.ts` 的 `normalizeDocsPrefix` 同义——索引里的 path 是
 * 「项目根路径空间」（`docs/guide/index.md`），读文件要先剥掉这段前缀。
 */
function normalizeDocsPrefix(docsRoot: string): string {
  const posix = docsRoot.replaceAll('\\', '/');
  const trimmed = posix.replace(/^\.\//, '').replace(/\/+$/, '');
  return trimmed === '.' ? '' : trimmed;
}

/**
 * 两个 wiki 工具的依赖（测试可注入替身，生产由 apply 装配）。
 */
export interface WikiToolDeps {
  /** 解析插件配置目录（缺省按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口（缺省 console.warn）。 */
  warn?: (message: string) => void;
  /** 知识服务（缺省按 configDir/warn 新建）；本文件只用到 `getIndex`。 */
  knowledge?: Pick<KnowledgeService, 'getIndex'>;
  /** 读取工作区生效单元（缺省从 store 读取）；read 需要 projects 的 docsRoot。 */
  loadUnit?: (workspaceId: string) => Promise<WorkspaceUnit>;
}

/** 每次调用软取工作区注册表（宿主未提供时不整体停摆，可自愈）。 */
function readWorkspaces(ctx: Context): WorkspaceFace | undefined {
  return (ctx as { get?: (key: string) => unknown }).get?.(
    'workspaceRegistry',
  ) as WorkspaceFace | undefined;
}

/** 总闸关闭的统一错误：文本必须含固定原文，另附 workspaceId 便于定位。 */
function knowledgeDisabled(workspaceId: string): ProjectToolError {
  return new ProjectToolError(
    'knowledgeDisabled',
    `该工作区未启用知识桥接，请在面板设置区开启（workspaceId=${workspaceId}）。`,
  );
}

/** 归一化 workspaceId 入参：空串视为未提供。 */
function normalizeWorkspaceArg(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * 解析目标工作区 id：显式 `workspaceId` 优先且必须在注册表内，
 * 否则按会话 cwd 反查；两条路径都失败即抛明确错误。
 */
async function resolveWorkspaceId(
  workspaces: WorkspaceFace | undefined,
  exec: ToolRunContext,
  requested: string | undefined,
): Promise<string> {
  if (requested !== undefined) {
    if (workspaces === undefined) {
      throw new ProjectToolError(
        'workspaceUnavailable',
        '宿主未提供工作区注册表（workspaceRegistry），无法校验 workspaceId。',
      );
    }
    const hit = workspaces
      .list()
      .find((workspace) => workspace.id === requested);
    if (hit === undefined) {
      throw new ProjectToolError(
        'notInWorkspace',
        `工作区 ${requested} 不存在或不属于当前环境。`,
      );
    }
    return hit.id;
  }
  const resolved = await resolveCallerWorkspace(workspaces, exec);
  return resolved.id;
}

/** 解析并校验 `topK`：缺省 5，必须是正整数，否则 invalidInput。 */
function parseTopK(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_TOP_K;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ProjectToolError(
      'invalidInput',
      `topK 必须是正整数（收到 ${JSON.stringify(value)}）。`,
    );
  }
  return value;
}

/**
 * 创建 `vitepress_wiki_search` 工具（恒注册）。
 *
 * @param ctx 插件上下文（用于软取 workspaceRegistry）。
 * @param deps 可注入依赖（缺省操作真实 store 与知识服务）。
 */
export function createWikiSearchTool(
  ctx: Context,
  deps: WikiToolDeps = {},
): ToolDefinition {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const knowledge: Pick<KnowledgeService, 'getIndex'> =
    deps.knowledge ??
    createKnowledgeService({ configDir: deps.configDir, warn });

  return defineTool({
    name: WIKI_SEARCH_TOOL,
    description:
      'Search the CURRENT workspace knowledge index for documentation entries. ' +
      'Returns ranked entries (path/title/summary/snippet/score); an empty entries ' +
      'array means no match. Use it to locate a page, then call vitepress_wiki_read ' +
      'to fetch that page. The workspace is resolved from the calling session ' +
      'automatically — do not pass workspaceId unless you intentionally target one.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description:
          'Search keywords (title/headings/keywords/description are scored).',
      },
      topK: {
        type: 'integer',
        description:
          'Max hits to return (default 5, must be a positive integer).',
      },
      workspaceId: {
        type: 'string',
        description:
          'Optional explicit workspace id (must exist); omit to use the calling session workspace.',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value) => {
        const entries =
          (value as { entries?: WikiSearchEntry[] }).entries ?? [];
        if (entries.length === 0) {
          return [
            {
              type: 'text',
              text: '未找到匹配的知识条目（索引为空或关键词无命中）。',
            },
          ];
        }
        const lines = entries
          .map(
            (entry, index) =>
              `${index + 1}. ${entry.title}（${entry.path}）score=${entry.score}\n   ${entry.summary}\n   ${entry.snippet}`,
          )
          .join('\n');
        return [
          { type: 'text', text: `共 ${entries.length} 条命中：\n${lines}` },
        ];
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = (args ?? {}) as {
        query?: unknown;
        topK?: unknown;
        workspaceId?: unknown;
      };
      if (typeof input.query !== 'string' || input.query.trim().length === 0) {
        throw new ProjectToolError('invalidInput', 'query 必须是非空字符串。');
      }
      const topK = parseTopK(input.topK);
      const workspaceId = await resolveWorkspaceId(
        readWorkspaces(ctx),
        exec,
        normalizeWorkspaceArg(input.workspaceId),
      );
      // getIndex 在总闸关闭时返回 null —— 必须显形报错，不能用 entries:[] 冒充。
      const index = await knowledge.getIndex(workspaceId);
      if (index === null) throw knowledgeDisabled(workspaceId);
      const hits = searchKnowledge(index, input.query, topK);
      const entries: WikiSearchEntry[] = hits.map((hit) => ({
        path: hit.entry.path,
        title: hit.entry.title,
        summary: hit.entry.description,
        snippet: hit.snippet,
        score: hit.score,
      }));
      return json({ entries });
    },
  });
}

/**
 * 创建 `vitepress_wiki_read` 工具（恒注册）。
 *
 * @param ctx 插件上下文（用于软取 workspaceRegistry）。
 * @param deps 可注入依赖（缺省操作真实 store 与文件系统）。
 */
export function createWikiReadTool(
  ctx: Context,
  deps: WikiToolDeps = {},
): ToolDefinition {
  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const loadUnit =
    deps.loadUnit ??
    ((workspaceId: string) =>
      loadWorkspaceUnit(configDir(), workspaceId, warn));

  return defineTool({
    name: WIKI_READ_TOOL,
    description:
      'Read ONE documentation file of the CURRENT workspace by its index-relative path. ' +
      'Paths are relative to the docs root (as returned by vitepress_wiki_search); ' +
      'absolute paths, ".." segments and symlink escapes are rejected. Returns ' +
      '{ path, content }. The workspace is resolved from the calling session automatically.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description:
          'Page path as returned by vitepress_wiki_search (project-relative, may include the docsRoot prefix, e.g. "docs/guide/getting-started.md").',
      },
      workspaceId: {
        type: 'string',
        description:
          'Optional explicit workspace id (must exist); omit to use the calling session workspace.',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value) => {
        const v = value as { path?: string; content?: string };
        return [
          {
            type: 'text',
            text: `# ${v.path ?? '?'}\n\n${v.content ?? ''}`,
          },
        ];
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = (args ?? {}) as { path?: unknown; workspaceId?: unknown };
      if (typeof input.path !== 'string' || input.path.trim().length === 0) {
        throw new ProjectToolError('invalidInput', 'path 必须是非空字符串。');
      }
      const relPath = input.path.trim();
      const workspaceId = await resolveWorkspaceId(
        readWorkspaces(ctx),
        exec,
        normalizeWorkspaceArg(input.workspaceId),
      );
      const unit = await loadUnit(workspaceId);
      if (!unit.knowledge.enabled) throw knowledgeDisabled(workspaceId);
      // 索引 path 是「项目根路径空间」（`docs/guide/index.md`）。逐个项目按它的
      // docsRoot 前缀把 path 还原成 docsRoot 内相对路径，再交给 resolveDocsPath
      // 做越界/软链逃逸复核。
      const wanted = relPath.replaceAll('\\', '/');
      const projects = unit.projects.map((project) => ({
        docsAbs: join(project.root, project.docsRoot),
        prefix: normalizeDocsPrefix(project.docsRoot),
      }));
      if (projects.length === 0) {
        throw new ProjectToolError(
          'notFound',
          `工作区 ${workspaceId} 尚未登记任何文档项目，无法读取 ${relPath}。`,
        );
      }
      let structuralFailure: string | undefined;
      for (const project of projects) {
        let relative: string;
        if (project.prefix === '') relative = wanted;
        else if (wanted.startsWith(`${project.prefix}/`))
          relative = wanted.slice(project.prefix.length + 1);
        else continue;
        const resolved = resolveDocsPath(project.docsAbs, relative);
        if (!resolved.ok) {
          // 越界（绝对路径 / `..` / 符号链接逃逸）：记下原因，若全部项目都不合法则显形报错。
          structuralFailure ??= resolved.reason;
          continue;
        }
        try {
          const content = await readFile(resolved.path, 'utf8');
          return json({ path: relPath, content });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          // 该 docsRoot 下没有这个文件（可能属于别的项目）：继续找，不当作逃逸。
          if (code === 'ENOENT' || code === 'EISDIR') continue;
          throw new ProjectToolError(
            'readFailed',
            `读取 ${relPath} 失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (structuralFailure !== undefined) {
        throw new ProjectToolError('invalidInput', structuralFailure);
      }
      throw new ProjectToolError(
        'notFound',
        `在 ${workspaceId} 的文档目录中找不到 ${relPath}。`,
      );
    },
  });
}

/** 检索结果条目的输出形状（与工具返回契约一致）。 */
export interface WikiSearchEntry {
  path: string;
  title: string;
  summary: string;
  snippet: string;
  score: number;
}
