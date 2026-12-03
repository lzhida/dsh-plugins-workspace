/**
 * dsh-vitepress 项目管理工具单测（卡 2）。
 *
 * 覆盖：三工具注册名、工作区自动归属（含解析失败明确报错）、add 覆盖语义
 * 与 customContext 保留、remove 的 notFound、list 的当前工作区与跨工作区
 * 聚合、两个工作区互不可见、参数校验。
 *
 * 工具经 `defineTool` 定义，`execute` 可直接调用；工作区注册表与配置目录
 * 全部注入假实现，不碰真实 `~/.dsh`。
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';

import {
  createProjectTools,
  normalizeDocsRoot,
  ProjectToolError,
  PROJECT_ADD_TOOL,
  PROJECT_LIST_TOOL,
  PROJECT_REMOVE_TOOL,
  PROJECT_TOOL_NAMES,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';
import { isAbsoluteRoot, isEscapingDocsRoot, normalizeRoot } from '../store.ts';
import { loadWorkspaceUnit, resolveUnitPath } from '../store.ts';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-tools-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * 假工作区注册表：**严格相等**匹配。
 *
 * 真实 `WorkspaceRegistry.resolveByPath` 是 realpath 规范化后严格相等比较
 * （`dsh-workspace/lib/index.js`），用 `startsWith` 前缀匹配会让「cwd 是工作区
 * 子目录」这种真实宿主里会 `workspaceUnresolved` 的场景在测试里假通过。
 */
function fakeWorkspaces(
  entries: Array<{ id: string; path: string }>,
): WorkspaceFace {
  return {
    async resolveByPath(path: string) {
      return entries.find((entry) => entry.path === path);
    },
    list: () => entries,
  };
}

/** 最小 cordis 上下文：软取返回给定工作区注册表。 */
function fakeCtx(workspaces?: WorkspaceFace): Context {
  return {
    get: (key: string) =>
      key === 'workspaceRegistry' ? workspaces : undefined,
    effect: () => () => {},
    tools: { register: () => () => {} },
  } as unknown as Context;
}

/** 构造一个带会话 cwd 的执行上下文。 */
function fakeExec(cwd?: string): ToolRunContext {
  return {
    callId: 'call-1',
    name: 'test',
    arguments: {},
    signal: new AbortController().signal,
    ...(cwd === undefined ? {} : { agent: { session: { header: { cwd } } } }),
  } as unknown as ToolRunContext;
}

/** 按名字取工具。 */
function toolNamed(tools: ToolDefinition[], name: string): ToolDefinition {
  const tool = tools.find((item) => item.name === name);
  if (tool === undefined) throw new Error(`tool not found: ${name}`);
  return tool;
}

/** 调用工具并返回原始输出。 */
async function call(
  tools: ToolDefinition[],
  name: string,
  args: Record<string, unknown>,
  exec: ToolRunContext,
): Promise<Record<string, unknown>> {
  const tool = toolNamed(tools, name);
  const execute = tool.execute as unknown as (
    args: unknown,
    exec: ToolRunContext,
  ) => Promise<Record<string, unknown>>;
  return execute(args, exec);
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('dsh-vitepress project tools', () => {
  it('注册三个工具且名字与常量表一致', async () => {
    const configDir = await makeTempDir();
    const tools = createProjectTools(fakeCtx(fakeWorkspaces([])), {
      configDir: () => configDir,
      warn: () => {},
    });

    expect(tools.map((tool) => tool.name)).toEqual([...PROJECT_TOOL_NAMES]);
    expect(tools.map((tool) => tool.name)).toEqual([
      PROJECT_ADD_TOOL,
      PROJECT_REMOVE_TOOL,
      PROJECT_LIST_TOOL,
    ]);
  });

  it('add 登记项目并返回 replaced=false', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
      now: () => new Date('2026-12-03T00:00:00Z'),
    });

    const result = await call(
      tools,
      PROJECT_ADD_TOOL,
      { root: 'E:\\work\\site', docsRoot: 'docs', mode: 'dev' },
      fakeExec('E:\\work'),
    );

    expect(result.workspaceId).toBe('ws-1');
    expect(result.replaced).toBe(false);
    expect(result.projects).toEqual([
      { root: 'E:\\work\\site', docsRoot: 'docs', mode: 'dev' },
    ]);

    // 真的落盘到该工作区的单元文件。
    const unit = await loadWorkspaceUnit(configDir, 'ws-1', () => {});
    expect(unit.projects).toHaveLength(1);
  });

  it('同 root 重复 add 覆盖更新并返回 replaced=true', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });
    const exec = fakeExec('E:\\work');

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        mode: 'dev',
      },
      exec,
    );
    const second = await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'website',
        mode: 'preview',
        port: 5173,
      },
      exec,
    );

    expect(second.replaced).toBe(true);
    expect(second.projects).toEqual([
      {
        root: 'E:\\work\\site',
        docsRoot: 'website',
        mode: 'preview',
        port: 5173,
      },
    ]);
  });

  it('覆盖时 customContext 缺省保留原值（不静默清空）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });
    const exec = fakeExec('E:\\work');

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        customContext: { notes: '保持中文语气', files: ['STYLE.md'] },
      },
      exec,
    );
    const second = await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        mode: 'preview',
      },
      exec,
    );

    expect(second.project).toMatchObject({
      customContext: { notes: '保持中文语气', files: ['STYLE.md'] },
    });
  });

  it('customContext 显式给出时替换原值', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });
    const exec = fakeExec('E:\\work');

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        customContext: { notes: '旧笔记' },
      },
      exec,
    );
    const second = await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        customContext: { notes: '新笔记' },
      },
      exec,
    );

    expect(second.project).toMatchObject({
      customContext: { notes: '新笔记' },
    });
  });

  it('remove 移除已登记项目，重复移除返回 notFound', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });
    const exec = fakeExec('E:\\work');

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
      },
      exec,
    );

    const first = await call(
      tools,
      PROJECT_REMOVE_TOOL,
      {
        root: 'E:\\work\\site',
      },
      exec,
    );
    expect(first.removed).toBe(true);
    expect(first.projects).toEqual([]);

    const second = await call(
      tools,
      PROJECT_REMOVE_TOOL,
      {
        root: 'E:\\work\\site',
      },
      exec,
    );
    expect(second.removed).toBe(false);
    expect(second.reason).toBe('notFound');
  });

  it('list 默认只返回当前工作区项目', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([
      { id: 'ws-1', path: 'E:\\work' },
      { id: 'ws-2', path: 'E:\\other' },
    ]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
      },
      fakeExec('E:\\work'),
    );
    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\other\\site',
        docsRoot: 'docs',
      },
      fakeExec('E:\\other'),
    );

    const mine = await call(tools, PROJECT_LIST_TOOL, {}, fakeExec('E:\\work'));
    expect(mine.workspaceId).toBe('ws-1');
    expect(mine.projects).toEqual([
      { root: 'E:\\work\\site', docsRoot: 'docs', mode: 'dev' },
    ]);
    expect(mine.groups).toBeUndefined();
  });

  it('两个工作区的配置互不可见（隔离）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([
      { id: 'ws-1', path: 'E:\\work' },
      { id: 'ws-2', path: 'E:\\other' },
    ]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
      },
      fakeExec('E:\\work'),
    );

    // 另一个工作区看不到第一个工作区登记的项目。
    const other = await call(
      tools,
      PROJECT_LIST_TOOL,
      {},
      fakeExec('E:\\other'),
    );
    expect(other.workspaceId).toBe('ws-2');
    expect(other.projects).toEqual([]);
    // 落盘也是两个独立文件。
    expect(resolveUnitPath(configDir, 'ws-1')).not.toBe(
      resolveUnitPath(configDir, 'ws-2'),
    );
  });

  it('remove 未命中时不落盘（不凭空造出空单元）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    const result = await call(
      tools,
      PROJECT_REMOVE_TOOL,
      {
        root: 'E:\\work\\never-registered',
      },
      fakeExec('E:\\work'),
    );

    expect(result.removed).toBe(false);
    expect(result.reason).toBe('notFound');
    // 从未配置过的工作区不该因为一次未命中的 remove 而多出一个空单元文件。
    expect(existsSync(resolveUnitPath(configDir, 'ws-1'))).toBe(false);
  });

  it('list allWorkspaces 返回跨工作区聚合分组', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([
      { id: 'ws-1', path: 'E:\\work' },
      { id: 'ws-2', path: 'E:\\other' },
    ]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
      },
      fakeExec('E:\\work'),
    );
    await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\other\\site',
        docsRoot: 'docs',
      },
      fakeExec('E:\\other'),
    );

    const all = await call(
      tools,
      PROJECT_LIST_TOOL,
      {
        allWorkspaces: true,
      },
      fakeExec('E:\\work'),
    );

    expect(all.workspaceId).toBeNull();
    const groups = all.groups as Array<{
      workspaceId: string;
      orphan: boolean;
      projects: unknown[];
    }>;
    expect(groups.map((group) => group.workspaceId).sort()).toEqual([
      'ws-1',
      'ws-2',
    ]);
    expect(groups.every((group) => group.orphan === false)).toBe(true);
    expect(groups.every((group) => group.projects.length === 1)).toBe(true);
  });

  it('会话 cwd 不属于任何工作区时明确报错，不写全局桶', async () => {
    const configDir = await makeTempDir();
    const tools = createProjectTools(fakeCtx(fakeWorkspaces([])), {
      configDir: () => configDir,
      warn: () => {},
    });

    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        {
          root: 'E:\\work\\site',
          docsRoot: 'docs',
        },
        fakeExec('E:\\unregistered'),
      ),
    ).rejects.toThrow(ProjectToolError);
  });

  it('会话 cwd 是工作区子目录时报错（真实注册表按严格相等匹配）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    // 子目录不是工作区本身：真实 resolveByPath 不会把子目录认成该工作区。
    await expect(
      call(tools, PROJECT_LIST_TOOL, {}, fakeExec('E:\\work\\sub\\dir')),
    ).rejects.toThrow(ProjectToolError);
  });

  it('会话没有 cwd 时明确报错', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await expect(
      call(tools, PROJECT_LIST_TOOL, {}, fakeExec(undefined)),
    ).rejects.toThrow(/工作目录/);
  });

  it('宿主无工作区注册表时明确报错而非静默写入', async () => {
    const configDir = await makeTempDir();
    const tools = createProjectTools(fakeCtx(undefined), {
      configDir: () => configDir,
      warn: () => {},
    });

    await expect(
      call(tools, PROJECT_LIST_TOOL, {}, fakeExec('E:\\work')),
    ).rejects.toThrow(/workspaceRegistry/);
  });

  it('resolveCallerWorkspace 返回工作区 id 与规范化路径', async () => {
    const workspaces = fakeWorkspaces([{ id: 'ws-9', path: 'E:\\canon' }]);
    const resolved = await resolveCallerWorkspace(
      workspaces,
      fakeExec('E:\\canon'),
    );

    expect(resolved).toEqual({ id: 'ws-9', path: 'E:\\canon' });
  });

  it('非法 mode / port / root 被拒绝', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });
    const exec = fakeExec('E:\\work');

    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        { root: 'E:\\s', docsRoot: 'docs', mode: 'serve' },
        exec,
      ),
    ).rejects.toThrow(/mode/);
    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        { root: 'E:\\s', docsRoot: 'docs', port: 0 },
        exec,
      ),
    ).rejects.toThrow(/port/);
    await expect(
      call(tools, PROJECT_ADD_TOOL, { root: '   ', docsRoot: 'docs' }, exec),
    ).rejects.toThrow(/root/);
    await expect(
      call(tools, PROJECT_ADD_TOOL, { root: 'E:\\s' }, exec),
    ).rejects.toThrow(/docsRoot/);
  });

  it('customContext.files 含非字符串时被参数校验拒绝', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    // defineTool 在 execute 之前按 schema 校验入参：非字符串元素进不来，
    // 比「静默丢弃」更早地把用户的错误暴露出来。
    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        {
          root: 'E:\\work\\site',
          docsRoot: 'docs',
          customContext: { notes: '   ', files: ['a.md', 7] },
        },
        fakeExec('E:\\work'),
      ),
    ).rejects.toThrow(/customContext\.files/);
  });

  it('customContext 全空时视为未给出（不写空壳）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    const result = await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'E:\\work\\site',
        docsRoot: 'docs',
        customContext: { notes: '   ', files: [] },
      },
      fakeExec('E:\\work'),
    );

    expect(result.project).toEqual({
      root: 'E:\\work\\site',
      docsRoot: 'docs',
      mode: 'dev',
    });
  });

  it('docsRoot 归一：反斜杠转正斜杠、去首尾分隔符、空串视为点', () => {
    expect(normalizeDocsRoot('docs\\')).toBe('docs');
    expect(normalizeDocsRoot('\\docs\\sub\\')).toBe('docs/sub');
    expect(normalizeDocsRoot('')).toBe('.');
    expect(normalizeDocsRoot('   ')).toBe('.');
  });

  it('root 归一保留盘符根形态（不把 C:\\ 削成 C:）', () => {
    expect(normalizeRoot('E:\\work\\site\\')).toBe('E:\\work\\site');
    expect(normalizeRoot('  E:\\work  ')).toBe('E:\\work');
    expect(normalizeRoot('C:\\')).toBe('C:\\');
    expect(normalizeRoot('C:/')).toBe('C:/');
    expect(normalizeRoot('/')).toBe('/');
    // 盘符根不能被削成 `C:`——那是「C 盘当前目录」，不是根。
    expect(isAbsoluteRoot(normalizeRoot('C:\\'))).toBe(true);
  });

  it('绝对路径判定同时接受 Windows 与 POSIX 形态', () => {
    expect(isAbsoluteRoot('E:\\work')).toBe(true);
    expect(isAbsoluteRoot('/home/x')).toBe(true);
    expect(isAbsoluteRoot('\\\\server\\share')).toBe(true);
    expect(isAbsoluteRoot('site')).toBe(false);
    expect(isAbsoluteRoot('./site')).toBe(false);
    expect(isAbsoluteRoot('../site')).toBe(false);
    expect(isAbsoluteRoot('C:')).toBe(false);
  });

  it('docsRoot 越界判定拦住 .. 逃逸（含中段 ..，V2 评审 MUST-FIX 6）', () => {
    expect(isEscapingDocsRoot('..')).toBe(true);
    expect(isEscapingDocsRoot('../..')).toBe(true);
    expect(isEscapingDocsRoot('../outside')).toBe(true);
    // 中段 `..` 同样拦截：`docs/../x` 语义上「绕过项目根边界」且与
    // docsRoot 必须指向子目录的契约不符（old：视为合法，现收紧）。
    expect(isEscapingDocsRoot('docs/../x')).toBe(true);
    expect(isEscapingDocsRoot('sub/..')).toBe(true);
    expect(isEscapingDocsRoot('a/../../b')).toBe(true);
    expect(isEscapingDocsRoot('C:\\elsewhere')).toBe(true);
    expect(isEscapingDocsRoot('docs')).toBe(false);
    expect(isEscapingDocsRoot('.')).toBe(false);
    expect(isEscapingDocsRoot('docs/zh')).toBe(false);
  });

  it('add 拒绝相对 root（相对路径语义取决于进程 cwd）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        { root: 'site', docsRoot: 'docs' },
        fakeExec('E:\\work'),
      ),
    ).rejects.toThrow(/绝对路径/);
  });

  it('add 拒绝越界的 docsRoot', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    await expect(
      call(
        tools,
        PROJECT_ADD_TOOL,
        {
          root: 'E:\\work\\site',
          docsRoot: '../outside',
        },
        fakeExec('E:\\work'),
      ),
    ).rejects.toThrow(/越出项目根/);
  });

  it('add 接受盘符根项目（归一不破坏绝对性）', async () => {
    const configDir = await makeTempDir();
    const workspaces = fakeWorkspaces([{ id: 'ws-1', path: 'E:\\work' }]);
    const tools = createProjectTools(fakeCtx(workspaces), {
      configDir: () => configDir,
      warn: () => {},
    });

    const result = await call(
      tools,
      PROJECT_ADD_TOOL,
      {
        root: 'C:\\',
        docsRoot: '.',
      },
      fakeExec('E:\\work'),
    );

    expect(result.project).toMatchObject({ root: 'C:\\', docsRoot: '.' });
  });

  it('工具描述写明 root 绝对路径与工作区自动归属', () => {
    const configDir = 'E:\\tmp';
    const tools = createProjectTools(fakeCtx(fakeWorkspaces([])), {
      configDir: () => configDir,
    });
    const add = toolNamed(tools, PROJECT_ADD_TOOL);

    expect(add.description).toContain('absolute path');
    expect(add.description).toContain('resolved from the calling session');
    const list = toolNamed(tools, PROJECT_LIST_TOOL);
    expect(list.description).toContain('orphan');
  });

  it('三个工具都声明了宽松输出 schema 与渲染函数', () => {
    const tools = createProjectTools(fakeCtx(fakeWorkspaces([])), {
      configDir: () => 'E:\\tmp',
    });

    for (const tool of tools) {
      // `{ type: 'json' }` 经宿主归一为「接受任意值」的空 schema。
      expect(tool.output.schema).toEqual({});
      expect(typeof tool.output.render).toBe('function');
    }
  });
});
