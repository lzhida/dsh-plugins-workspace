/**
 * 扩 3 知识服务与 md watcher 的行为测试。
 *
 * 全部用真实临时目录（`mkdtemp` + `afterEach` 清理），与 store.test.ts 同一
 * 套路；watcher 用 vitest 假时钟驱动真实 fs 的轮询，避免真实等待。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  loadWorkspaceUnit,
  readUnitDocument,
  updateWorkspaceUnit,
  writeUnitDocument,
} from '../store.ts';
import {
  createKnowledgeService,
  type KnowledgeServiceDeps,
} from './service.ts';
import type { KnowledgeFs, KnowledgeIndex } from './types.ts';
import { createMarkdownWatcher } from './watcher.ts';

const WORKSPACE_ID = 'ws-knowledge';

let root = '';
let configDir = '';
let projectRoot = '';
let docsRoot = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-vitepress-knowledge-'));
  configDir = join(root, 'config');
  projectRoot = join(root, 'project');
  docsRoot = join(projectRoot, 'docs');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 建服务实例：configDir 指向临时目录，warn 收集进数组便于断言。 */
function makeService(warnings: string[]) {
  const deps: KnowledgeServiceDeps = {
    configDir: () => configDir,
    warn: (message) => warnings.push(message),
  };
  return createKnowledgeService(deps);
}

/** 在临时 docsRoot 里放两页文档（frontmatter + 正文）。 */
async function seedDocs(): Promise<void> {
  await mkdir(join(docsRoot, 'guide'), { recursive: true });
  await writeFile(
    join(docsRoot, 'guide', 'index.md'),
    [
      '---',
      'title: 快速上手',
      'description: 十分钟跑起来。',
      '---',
      '',
      '# 快速上手',
      '',
      '安装并初始化。',
      '',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(docsRoot, 'api.md'),
    ['# API', '', '接口参考。', ''].join('\n'),
    'utf8',
  );
}

/** 写一个指向临时项目的工作区单元；开关可覆盖。 */
async function seedUnit(
  knowledge: {
    enabled?: boolean;
    exportEnabled?: boolean;
    tokenBudget?: number;
  } = {},
): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeUnitDocument(configDir, {
    workspaceId: WORKSPACE_ID,
    projects: [{ root: projectRoot, docsRoot: 'docs', mode: 'dev' }],
    knowledge: {
      enabled: knowledge.enabled ?? true,
      exportEnabled: knowledge.exportEnabled ?? true,
      tokenBudget: knowledge.tokenBudget ?? 1200,
    },
  });
}

describe('dsh-vitepress 知识服务', () => {
  it('总闸关闭时读、刷、注、导全部零行为且不落盘', async () => {
    const warnings: string[] = [];
    const service = makeService(warnings);
    await seedUnit({ enabled: false });
    await seedDocs();
    await expect(service.getIndex(WORKSPACE_ID)).resolves.toBeNull();
    await expect(service.refresh(WORKSPACE_ID)).resolves.toBeNull();
    await expect(service.renderInjection(WORKSPACE_ID)).resolves.toBe('');
    await expect(service.exportLlms(WORKSPACE_ID)).resolves.toEqual({
      written: [],
      skipped: [],
    });
    const document = await readUnitDocument(configDir, WORKSPACE_ID);
    expect(document.knowledgeIndex).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it('导出子开关在父级关闭时不生效，父开子关也不导出', async () => {
    const service = makeService([]);
    await seedDocs();
    await seedUnit({ enabled: false, exportEnabled: true });
    expect((await service.exportLlms(WORKSPACE_ID)).written).toEqual([]);
    await seedUnit({ enabled: true, exportEnabled: false });
    const result = await service.exportLlms(WORKSPACE_ID);
    expect(result.written).toEqual([]);
    expect(result.skipped).toEqual([]);
    await expect(
      readFile(join(docsRoot, 'llms.txt'), 'utf8'),
    ).rejects.toThrow();
  });

  it('refresh 编译多页索引并落盘到工作区单元', async () => {
    const service = makeService([]);
    await seedUnit();
    await seedDocs();
    await mkdir(join(docsRoot, '.vitepress'), { recursive: true });
    await writeFile(
      join(docsRoot, '.vitepress', 'config.md'),
      '# 不进索引\n',
      'utf8',
    );
    const index = await service.refresh(WORKSPACE_ID);
    expect(index?.entries.map((entry) => entry.path)).toEqual([
      'docs/api.md',
      'docs/guide/index.md',
    ]);
    expect(index?.entries[1]?.title).toBe('快速上手');
    expect(index?.scannedAt.length).toBeGreaterThan(0);
    const document = await readUnitDocument(configDir, WORKSPACE_ID);
    expect(document.knowledgeIndex?.entries.map((entry) => entry.path)).toEqual(
      ['docs/api.md', 'docs/guide/index.md'],
    );
    const again = await service.getIndex(WORKSPACE_ID);
    expect(again?.entries.map((entry) => entry.path)).toEqual([
      'docs/api.md',
      'docs/guide/index.md',
    ]);
  });

  it('多项目编译合并时同名条目后者覆盖', async () => {
    const service = makeService([]);
    const projectA = join(root, 'project-a');
    const projectB = join(root, 'project-b');
    await mkdir(configDir, { recursive: true });
    await mkdir(join(projectA, 'docs', 'guide'), { recursive: true });
    await mkdir(join(projectB, 'docs', 'guide'), { recursive: true });
    await writeFile(
      join(projectA, 'docs', 'guide', 'index.md'),
      '---\ntitle: 甲版首页\n---\n\n# 甲版首页\n',
      'utf8',
    );
    await writeFile(
      join(projectB, 'docs', 'guide', 'index.md'),
      '---\ntitle: 乙版首页\n---\n\n# 乙版首页\n',
      'utf8',
    );
    await writeFile(join(projectB, 'docs', 'extra.md'), '# 附录\n', 'utf8');
    await writeUnitDocument(configDir, {
      workspaceId: WORKSPACE_ID,
      projects: [
        { root: projectA, docsRoot: 'docs', mode: 'dev' },
        { root: projectB, docsRoot: 'docs', mode: 'dev' },
      ],
      knowledge: { enabled: true, exportEnabled: true, tokenBudget: 1200 },
    });
    const index = await service.refresh(WORKSPACE_ID);
    expect(index?.entries.map((entry) => entry.path)).toEqual([
      'docs/extra.md',
      'docs/guide/index.md',
    ]);
    const home = index?.entries.find(
      (entry) => entry.path === 'docs/guide/index.md',
    );
    expect(home?.title).toBe('乙版首页');
  });

  it('单元内索引损坏时降级为空索引且不抛错', async () => {
    const warnings: string[] = [];
    const service = makeService(warnings);
    await writeUnitDocument(configDir, {
      workspaceId: WORKSPACE_ID,
      projects: [{ root: projectRoot, docsRoot: 'docs', mode: 'dev' }],
      knowledge: { enabled: true, exportEnabled: true, tokenBudget: 1200 },
      knowledgeIndex: {
        entries: [{ path: 1, title: null }],
        scannedAt: 'x',
      } as unknown as KnowledgeIndex,
    });
    const unit = await loadWorkspaceUnit(configDir, WORKSPACE_ID);
    expect(unit.knowledgeIndex).toBeNull();
    const index = await service.getIndex(WORKSPACE_ID);
    expect(index).toEqual({ entries: [], scannedAt: expect.any(String) });
    await expect(service.renderInjection(WORKSPACE_ID)).resolves.toBe('');
    expect(warnings).toEqual([]);
  });

  it('exportLlms 写出双文件且已有文件不覆盖', async () => {
    const service = makeService([]);
    await seedUnit();
    await seedDocs();
    await writeFile(join(docsRoot, 'llms.txt'), 'KEEP\n', 'utf8');
    const result = await service.exportLlms(WORKSPACE_ID);
    expect(result.skipped).toEqual([join(docsRoot, 'llms.txt')]);
    expect(result.written).toEqual([join(docsRoot, 'llms-full.txt')]);
    await expect(readFile(join(docsRoot, 'llms.txt'), 'utf8')).resolves.toBe(
      'KEEP\n',
    );
    const full = await readFile(join(docsRoot, 'llms-full.txt'), 'utf8');
    expect(full).toContain('快速上手');
    expect(full).toContain('接口参考。');
    const second = await service.exportLlms(WORKSPACE_ID);
    expect(second.written).toEqual([]);
    expect(second.skipped).toEqual([
      join(docsRoot, 'llms.txt'),
      join(docsRoot, 'llms-full.txt'),
    ]);
  });

  it('renderInjection 按单元预算注入且空索引返回空串', async () => {
    const service = makeService([]);
    await seedUnit();
    await seedDocs();
    await expect(service.renderInjection(WORKSPACE_ID)).resolves.toBe('');
    await service.refresh(WORKSPACE_ID);
    const generous = await service.renderInjection(WORKSPACE_ID);
    expect(generous).toContain('快速上手');
    expect(generous).toContain('API');
    await updateWorkspaceUnit(configDir, WORKSPACE_ID, (document) => {
      document.knowledge = {
        enabled: true,
        exportEnabled: true,
        tokenBudget: 10,
      };
    });
    const tight = await service.renderInjection(WORKSPACE_ID);
    expect(tight).not.toContain('快速上手');
    expect(tight).not.toContain('API');
  });

  it('文档目录为空时导出不写任何文件', async () => {
    const service = makeService([]);
    await seedUnit();
    const result = await service.exportLlms(WORKSPACE_ID);
    expect(result.written).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});

describe('dsh-vitepress md watcher', () => {
  /**
   * 假时钟只推进虚拟时间；轮询里的真实 fs I/O 需要事件轮转才能完成，
   * 所以每轮 `advanceTimersByTimeAsync` 都是一次真实 await，循环推进直到
   * 条件满足或预算耗尽。
   *
   * 预算按「事件轮转次数」计：每轮只给一次轮转机会，而一次轮转要等真实
   * fs 回调落地。全仓并行跑测试时 fs 回调可能被压后，60 轮不够用（曾偶发
   * `changes[0]` 为 undefined），因此放宽到 200 轮——虚拟时间仍只有 10s，
   * 但给了真实 I/O 足够的事件轮转次数。
   */
  async function advanceUntil(
    check: () => boolean,
    budget = 200,
  ): Promise<void> {
    for (let i = 0; i < budget && !check(); i += 1) {
      await vi.advanceTimersByTimeAsync(50);
    }
  }

  it('只认 markdown 且跳过隐藏与被排除目录', async () => {
    vi.useFakeTimers();
    try {
      await mkdir(docsRoot, { recursive: true });
      let ready = false;
      const changes: string[][] = [];
      const watcher = createMarkdownWatcher({
        docsRoot,
        onChange: (paths) => changes.push(paths),
        onReady: () => {
          ready = true;
        },
        debounceMs: 50,
        pollIntervalMs: 100,
      });
      watcher.start();
      await advanceUntil(() => ready);
      await writeFile(join(docsRoot, 'new.md'), '# 新页\n', 'utf8');
      await writeFile(join(docsRoot, 'second.md'), '# 第二页\n', 'utf8');
      await writeFile(join(docsRoot, 'notes.txt'), '非 markdown\n', 'utf8');
      await mkdir(join(docsRoot, 'node_modules'), { recursive: true });
      await writeFile(
        join(docsRoot, 'node_modules', 'x.md'),
        '# 依赖\n',
        'utf8',
      );
      await mkdir(join(docsRoot, '.vitepress'), { recursive: true });
      await writeFile(
        join(docsRoot, '.vitepress', 'config.md'),
        '# 配置\n',
        'utf8',
      );
      await advanceUntil(() => changes.length > 0);
      // 基线已在 onReady 处建立：两个 md 同轮检出合并为一批（去抖）；Windows
      // 元数据偶发抖动可能补报，断言首批合并结果与路径全集即可。
      expect(changes[0]).toEqual(['new.md', 'second.md']);
      for (const path of changes.flat()) {
        expect(['new.md', 'second.md']).toContain(path);
      }
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('去抖合并批次并上报修改与删除', async () => {
    vi.useFakeTimers();
    try {
      // 这一例刻意用内存 fs：假时钟会把轮询瞬间推完，而 Windows 的 unlink 是
      // 挂起删除，紧随其后的目录枚举仍可能列出 old.md，导致「删除未上报」的
      // 偶发失败。内存 fs 让「删除」在下一轮轮询就确定可见。
      const root = resolve(docsRoot);
      const at = (relative: string): string =>
        join(root, ...relative.split('/'));
      const files = new Map<string, string>([
        [at('guide/index.md'), '# 首页\n'],
        [at('old.md'), '# 旧页\n'],
      ]);
      const mtimes = new Map<string, number>();
      let clock = 1;
      for (const path of files.keys()) mtimes.set(path, clock);
      const fs: KnowledgeFs = {
        async readDir(dir) {
          const prefix =
            dir.endsWith('\\') || dir.endsWith('/') ? dir : `${dir}`;
          const names = new Map<string, boolean>();
          for (const path of files.keys()) {
            if (
              !path.startsWith(`${prefix}\\`) &&
              !path.startsWith(`${prefix}/`)
            ) {
              continue;
            }
            const rest = path.slice(prefix.length + 1);
            const slash = rest.search(/[\\/]/);
            const name = slash < 0 ? rest : rest.slice(0, slash);
            names.set(name, names.get(name) === true || slash >= 0);
          }
          return [...names].map(([name, isDirectory]) => ({
            name,
            isDirectory,
          }));
        },
        async readFile(path) {
          const content = files.get(path);
          if (content === undefined) throw new Error(`not found: ${path}`);
          return content;
        },
        async stat(path) {
          const mtimeMs = mtimes.get(path);
          return mtimeMs === undefined ? null : { mtimeMs };
        },
      };

      let ready = false;
      const changes: string[][] = [];
      const watcher = createMarkdownWatcher({
        docsRoot,
        fs,
        onChange: (paths) => changes.push(paths),
        onReady: () => {
          ready = true;
        },
        debounceMs: 50,
        pollIntervalMs: 100,
      });
      watcher.start();
      await advanceUntil(() => ready);
      expect(changes).toEqual([]);

      // 改一页、删一页：下一轮轮询应把两者都报上来，且合并在同一批。
      clock += 1;
      files.set(at('guide/index.md'), '# 首页 v2\n');
      mtimes.set(at('guide/index.md'), clock);
      files.delete(at('old.md'));

      await advanceUntil(() => changes.length > 0);
      expect(changes[0]).toEqual(['guide/index.md', 'old.md']);
      for (const batch of changes) {
        expect([...batch].sort()).toEqual(batch);
      }
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop 之后不再回调', async () => {
    vi.useFakeTimers();
    try {
      await mkdir(docsRoot, { recursive: true });
      const changes: string[][] = [];
      const watcher = createMarkdownWatcher({
        docsRoot,
        onChange: (paths) => changes.push(paths),
        debounceMs: 50,
        pollIntervalMs: 100,
      });
      watcher.start();
      await vi.advanceTimersByTimeAsync(100);
      watcher.stop();
      await writeFile(join(docsRoot, 'late.md'), '# 迟到\n', 'utf8');
      await advanceUntil(() => false, 20);
      expect(changes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
