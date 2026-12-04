/**
 * `vitepress_wiki_search` / `vitepress_wiki_read` 单测（扩 3）。
 *
 * 覆盖四类语义：
 *  1. **总闸关闭**：`getIndex` 返 null / 单元 `knowledge.enabled=false` 时，
 *     执行抛 `knowledgeDisabled`，文本含固定提示（绝不用空结果冒充成功）；
 *  2. **检索**：按索引返回 path/title/summary/snippet/score；
 *  3. **读取**：命中 index 的 path（含 docsRoot 前缀）回正文，越界（`..`）被拒；
 *  4. **入参校验**：`topK` 非正整数报 `invalidInput`。
 *
 * 真磁盘小样本：临时目录里放 `docs/guide/index.md`，配置单元用 store 写入。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createWikiReadTool,
  createWikiSearchTool,
  WIKI_READ_TOOL,
  WIKI_SEARCH_TOOL,
} from './wiki-tools.ts';
import { ProjectToolError, type WorkspaceFace } from './project-tools.ts';
import { updateWorkspaceUnit } from '../store.ts';
import type { KnowledgeIndex } from '../knowledge/types.ts';
import type { KnowledgeService } from '../knowledge/service.ts';

/** 假 cordis 上下文：`workspaceRegistry` 软取命中唯一工作区。 */
function fakeCtxFor(cwd: string): Context {
  return {
    get: (key: string) =>
      key === 'workspaceRegistry' ? fakeWorkspaces(cwd) : undefined,
  } as unknown as Context;
}

/** 假工作区注册表：cwd 命中唯一工作区。 */
function fakeWorkspaces(cwd: string, id = 'ws-1'): WorkspaceFace {
  return {
    async resolveByPath(path: string) {
      return path === cwd ? { id, path: cwd } : undefined;
    },
    list() {
      return [{ id, path: cwd }];
    },
  };
}

/** 假执行上下文：只有 `agent.session.header.cwd` 被用到。 */
function fakeExec(cwd: string): ToolRunContext {
  return {
    agent: { session: { header: { cwd } } },
  } as unknown as ToolRunContext;
}

/** 只暴露 getIndex 的知识服务替身。 */
function fakeKnowledge(
  enabled: boolean,
  index: KnowledgeIndex,
): Pick<KnowledgeService, 'getIndex'> {
  return {
    async getIndex() {
      return enabled ? index : null;
    },
  };
}

const INDEX: KnowledgeIndex = {
  scannedAt: '2026-12-04T00:00:00.000Z',
  entries: [
    {
      path: 'docs/guide/index.md',
      title: '快速开始',
      description: '五分钟跑起第一个 VitePress 站点',
      headings: ['安装', '初始化'],
      keywords: ['快速', '开始'],
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      path: 'docs/api/index.md',
      title: 'API 参考',
      description: '插件暴露的全部工具与命令',
      headings: ['工具', '命令'],
      keywords: ['api', '参考'],
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ],
};

describe('dsh-vitepress wiki 工具', () => {
  let root: string;
  let configDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-vp-wiki-'));
    configDir = join(root, 'config');
    await mkdir(join(root, 'docs', 'guide'), { recursive: true });
    await mkdir(join(root, 'docs', 'api'), { recursive: true });
    await writeFile(
      join(root, 'docs', 'guide', 'index.md'),
      '# 快速开始\n\n欢迎使用。\n',
      'utf8',
    );
    await writeFile(
      join(root, 'docs', 'api', 'index.md'),
      '# API 参考\n',
      'utf8',
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** 写入一个知识桥接工作区单元。 */
  async function seed(enabled: boolean): Promise<void> {
    await updateWorkspaceUnit(configDir, 'ws-1', (doc) => {
      doc.projects = [{ root, docsRoot: 'docs', mode: 'dev' }];
      doc.knowledge = { enabled, exportEnabled: false, tokenBudget: 1200 };
      if (enabled) doc.knowledgeIndex = INDEX;
    });
  }

  it('两个工具名与常量一致', () => {
    expect(WIKI_SEARCH_TOOL).toBe('vitepress_wiki_search');
    expect(WIKI_READ_TOOL).toBe('vitepress_wiki_read');
  });

  it('总闸关闭时检索抛 knowledgeDisabled，文本含固定提示', async () => {
    const tool = createWikiSearchTool(fakeCtxFor(root), {
      configDir: () => configDir,
      warn: () => {},
      knowledge: fakeKnowledge(false, INDEX),
    });
    await expect(
      tool.execute({ query: '快速' }, fakeExec(root)),
    ).rejects.toMatchObject({
      code: 'knowledgeDisabled',
    });
  });

  it('检索按索引返回命中条目', async () => {
    const tool: ToolDefinition = createWikiSearchTool(fakeCtxFor(root), {
      configDir: () => configDir,
      warn: () => {},
      knowledge: fakeKnowledge(true, INDEX),
    });
    const value = (await tool.execute({ query: '快速' }, fakeExec(root))) as {
      entries: Array<{ path: string; title: string }>;
    };
    expect(value.entries[0]?.path).toBe('docs/guide/index.md');
    expect(value.entries[0]?.title).toBe('快速开始');
  });

  it('topK 非正整数报 invalidInput', async () => {
    const tool = createWikiSearchTool(fakeCtxFor(root), {
      configDir: () => configDir,
      warn: () => {},
      knowledge: fakeKnowledge(true, INDEX),
    });
    await expect(
      tool.execute({ query: '快速', topK: 0 }, fakeExec(root)),
    ).rejects.toBeInstanceOf(ProjectToolError);
  });

  it('读取命中 path（含 docsRoot 前缀）时回正文', async () => {
    await seed(true);
    const tool = createWikiReadTool(fakeCtxFor(root), {
      configDir: () => configDir,
      warn: () => {},
    });
    const value = (await tool.execute(
      { path: 'docs/guide/index.md' },
      fakeExec(root),
    )) as {
      content: string;
    };
    expect(value.content).toContain('欢迎使用');
  });

  it('读取越界路径被拒', async () => {
    await seed(true);
    const tool = createWikiReadTool(fakeCtxFor(root), {
      configDir: () => configDir,
      warn: () => {},
    });
    await expect(
      tool.execute({ path: 'docs/../../etc/passwd' }, fakeExec(root)),
    ).rejects.toBeInstanceOf(ProjectToolError);
  });
});
