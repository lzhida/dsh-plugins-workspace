/**
 * dsh-vitepress 的知识索引上下文注入（扩 3）。
 *
 * 通过宿主 `systemPrompt.context()` 注册一条动态 PromptContext，把当前
 * 工作区的知识索引（标题 + 路径 + 描述）注入系统提示，让模型知道「有哪些
 * 文档可以搜」。正文永远不进上下文，模型要正文时自行调 `vitepress_wiki_read`。
 *
 * ## 重要的实证限制（AssembleContext 拿不到工作区）
 *
 * 依据 `@deepseek-ai/dsh-system-prompt` 的类型定义
 * （`lib/types/index.d.ts:37-45`）：
 *
 * ```ts
 * export interface AssembleContext {
 *   scope?: ScopeKey;
 *   signal?: AbortSignal;
 * }
 * ```
 *
 * `AssembleContext` **没有** cwd / workspace / session 字段，`ScopeKey` 也不是
 * 工作区标识。也就是说 provider 在装配时无法得知「当前会话属于哪个工作区」。
 *
 * 因此这里采用**保守降级**：只有当恰好 **一个**工作区开启了
 * `knowledge.enabled` 总闸时才注入它的索引；0 个或 ≥2 个时一律返回空串
 * ——宁可少注入，也绝不把别的工作区的文档清单泄漏进当前会话。
 * 该限制在本文件为最终实现，等待宿主将来在 AssembleContext 暴露工作区
 * 后再放宽（届时只需替换 selectTarget 的判据）。
 *
 * ## 同步 provider + 异步数据源
 *
 * `PromptContext.text` 的 provider 是**同步**的（返回 string），而索引读取
 * 是异步的。故用「TTL 缓存 + 惰性预热」：provider 只读缓存；距上次预热超过
 * `ttlMs` 时在后台触发一次异步预热（去重、失败只告警不抛）。首帧缓存为
 * 空串，属于安全降级。
 *
 * @module dsh-vitepress/knowledge/context
 */
import type { Context } from '@deepseek-ai/cordis';

import {
  loadDefaults,
  listUnitDocuments,
  resolveConfigDir,
  resolveUnit,
  type WorkspaceUnit,
} from '../store.ts';
import { createKnowledgeService, type KnowledgeService } from './service.ts';

/** 上下文名（注册进宿主的唯一标识）。 */
export const KNOWLEDGE_CONTEXT_NAME = 'vitepress:knowledge-index';

/** 排序位（在指南 section 之后）。 */
export const KNOWLEDGE_CONTEXT_ORDER = 190;

/** 结构化参数类型：宿主实际传入的 AssembleContext 只用到 scope/signal，这里并不读取。 */
type AssembleContextLike = Record<string, unknown>;

/** `systemPrompt` 的最小结构面（只用到 context）。 */
interface SystemPromptFace {
  context(options: {
    name: string;
    order: number;
    text: string | ((context: AssembleContextLike) => string);
    interpolate?: boolean;
    required?: boolean;
  }): () => void;
}

/** `registerKnowledgeContext` 的可注入依赖。 */
export interface KnowledgeContextDeps {
  /** 解析插件配置目录（缺省按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口（缺省 console.warn）。 */
  warn?: (message: string) => void;
  /** 知识服务（只用到 `renderInjection`，缺省按 configDir/warn 新建）。 */
  knowledge?: Pick<KnowledgeService, 'renderInjection'>;
  /** 列出全部工作区生效单元（缺省从 store 异步读取；测试可注入）。 */
  listUnits?: () => Promise<WorkspaceUnit[]>;
  /** 直接给出注入文本（同步；测试可注入，注入后不使用缓存预热）。 */
  resolveInjection?: () => string;
  /** 缓存有效期毫秒（缺省 30000）。 */
  ttlMs?: number;
  /** 单调时钟（毫秒；测试可注入）。 */
  now?: () => number;
}

/**
 * 纯逻辑：只有恰好一个工作区开启知识桥接时才注入，0 个或 ≥2 个返回 null。
 *
 * 抽成纯函数便于单元测试直接覆盖「0 / 1 / 多个」三种降级分支。
 */
export function pickInjectionTarget(
  enabledWorkspaceIds: readonly string[],
): string | null {
  if (enabledWorkspaceIds.length !== 1) return null;
  return enabledWorkspaceIds[0] ?? null;
}

/**
 * 注册知识索引上下文。
 *
 * @param ctx 插件上下文。
 * @param deps 可注入依赖。
 * @returns 卸载函数；宿主未提供 `systemPrompt` 时返回 `null`（不抛错，不拖停插件）。
 */
export function registerKnowledgeContext(
  ctx: Context,
  deps: KnowledgeContextDeps = {},
): (() => void) | null {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const systemPrompt = (ctx as { systemPrompt?: unknown }).systemPrompt as
    SystemPromptFace | undefined;
  if (systemPrompt === undefined) {
    warn('[dsh-vitepress] 宿主未提供 systemPrompt，知识索引上下文未注册。');
    return null;
  }
  // 宿主版本可能只有 `section()`（引导面）而没有 `context()`（上下文面）：
  // 少一个方法就少一段能力，不该让整个插件装载失败——降级为「不注入」。
  if (typeof systemPrompt.context !== 'function') {
    warn(
      '[dsh-vitepress] 宿主 systemPrompt 未提供 context()，知识索引上下文未注册。',
    );
    return null;
  }

  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const now = deps.now ?? (() => Date.now());
  const ttlMs = deps.ttlMs ?? 30_000;
  const knowledge: Pick<KnowledgeService, 'renderInjection'> =
    deps.knowledge ??
    createKnowledgeService({ configDir: deps.configDir, warn });
  const listUnits =
    deps.listUnits ??
    (async (): Promise<WorkspaceUnit[]> => {
      const dir = configDir();
      const defaults = await loadDefaults(dir, warn);
      const documents = await listUnitDocuments(dir, warn);
      return documents.map((document) =>
        resolveUnit(document, defaults, document.workspaceId, new Date(now())),
      );
    });

  let cachedText = '';
  let warmedAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | undefined;

  const warm = (): void => {
    if (inFlight !== undefined) return;
    inFlight = (async () => {
      try {
        const units = await listUnits();
        const enabled = units
          .filter((unit) => unit.knowledge.enabled)
          .map((unit) => unit.workspaceId);
        const target = pickInjectionTarget(enabled);
        cachedText =
          target === null ? '' : await knowledge.renderInjection(target);
      } catch (error) {
        warn(
          `[dsh-vitepress] 知识索引上下文刷新失败：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      } finally {
        warmedAt = now();
        inFlight = undefined;
      }
    })();
  };

  const resolveInjection =
    deps.resolveInjection ??
    ((): string => {
      if (now() - warmedAt > ttlMs) void warm();
      return cachedText;
    });

  return systemPrompt.context({
    name: KNOWLEDGE_CONTEXT_NAME,
    order: KNOWLEDGE_CONTEXT_ORDER,
    text: () => resolveInjection(),
    interpolate: false,
    required: false,
  });
}
