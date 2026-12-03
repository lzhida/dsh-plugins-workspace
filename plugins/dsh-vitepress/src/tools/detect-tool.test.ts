import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';

import type { DetectFs } from '../detect.ts';
import { loadWorkspaceUnit } from '../store.ts';
import { DETECT_TOOL, createDetectTool, toProbedState } from './detect-tool.ts';

const temps: string[] = [];

/** 建一个临时目录（配置目录 / 项目根都用它）。 */
async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** 假工作区注册表：resolveByPath 一律返回同一工作区。 */
function fakeWorkspaces(id = 'ws-1', path = 'E:\\proj') {
  return {
    resolveByPath: async (): Promise<{ id: string; path: string }> => ({
      id,
      path,
    }),
    list: () => [{ id, path }],
  };
}

/** 造一个只读内存的 DetectFs（路径 → 文件内容 / 目录条目）。 */
function fakeDetectFs(input: {
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
}): DetectFs {
  const files = input.files ?? {};
  const dirs = input.dirs ?? {};
  return {
    readFile: async (path: string): Promise<string | null> =>
      files[path] ?? null,
    readDir: async (path: string): Promise<string[] | null> =>
      dirs[path] ?? null,
  };
}

/** 最小 ToolRunContext（只带 session.header.cwd）。 */
function runCtx(cwd = 'E:\\proj'): ToolRunContext {
  return {
    agent: { session: { header: { cwd } } },
  } as unknown as ToolRunContext;
}

/** 最小 cordis Context（工具不需要 tools 服务，只需 get）。 */
function stubCtx(): Context {
  return { get: () => undefined } as unknown as Context;
}

/** 调一次工具并取返回体（defineTool 的 execute 已被 schema 校验过）。 */
async function run(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  exec = runCtx(),
): Promise<Record<string, unknown>> {
  const execute = tool.execute as (
    args: Record<string, unknown>,
    exec: ToolRunContext,
  ) => Promise<Record<string, unknown>>;
  return execute(args, exec);
}

describe('dsh-vitepress', () => {
  describe('createDetectTool', () => {
    it('工具名为 vitepress_detect 且输出 schema 被归一为 {}', () => {
      const tool = createDetectTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces(),
      });
      expect(tool.name).toBe(DETECT_TOOL);
      expect(tool.name).toBe('vitepress_detect');
      // 宿主把 { type: 'json' } 归一成 {}。
      expect(tool.output?.schema).toEqual({});
    });

    it('检测到 .vitepress 时返回 hasVitepress 并落盘首检状态', async () => {
      const configDir = await makeTemp('dsh-vp-detect-');
      const tool = createDetectTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces(),
        fs: fakeDetectFs({
          files: {
            'E:/proj/package.json': JSON.stringify({
              devDependencies: { vitepress: '^1.0.0' },
            }),
          },
          dirs: { 'E:/proj/docs/.vitepress': ['config.mts'] },
        }),
      });

      const result = await run(tool, {});
      const detected = result.detected as { hasVitepress: boolean };
      expect(detected.hasVitepress).toBe(true);
      expect(result.alreadyProbed).toBe(false);

      // 首检状态必须落盘，否则下次还会重复检测。
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.probed?.hasVitepress).toBe(true);
      expect(unit.probed?.at).toBeTypeOf('string');
    });

    it('同一工作区二次检测命中首检状态，不重复探测', async () => {
      const configDir = await makeTemp('dsh-vp-detect-');
      let reads = 0;
      const countingFs: DetectFs = {
        readFile: async () => {
          reads += 1;
          return null;
        },
        readDir: async () => {
          reads += 1;
          return null;
        },
      };
      const tool = createDetectTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces(),
        fs: countingFs,
      });

      await run(tool, {});
      const firstReads = reads;
      const second = await run(tool, {});
      expect(second.alreadyProbed).toBe(true);
      // 第二次没有再读文件系统。
      expect(reads).toBe(firstReads);
    });

    it('force 时跳过首检状态重新检测', async () => {
      const configDir = await makeTemp('dsh-vp-detect-');
      const tool = createDetectTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces(),
        fs: fakeDetectFs({}),
      });

      await run(tool, {});
      const forced = await run(tool, { force: true });
      expect(forced.alreadyProbed).toBe(false);
    });

    it('markAsked 只在明确询问过用户后置位 askedCreate', async () => {
      const configDir = await makeTemp('dsh-vp-detect-');
      const tool = createDetectTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces(),
        fs: fakeDetectFs({}),
      });

      await run(tool, {});
      // 检测本身不该置位——否则「没问过却再也不会问」。
      expect((await loadWorkspaceUnit(configDir, 'ws-1')).askedCreate).toBe(
        false,
      );

      await run(tool, { markAsked: true });
      expect((await loadWorkspaceUnit(configDir, 'ws-1')).askedCreate).toBe(
        true,
      );
    });

    it('工作区不可解析时报 workspaceUnresolved', async () => {
      const tool = createDetectTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces(),
      });
      await expect(
        run(tool, {}, {
          agent: { session: { header: {} } },
        } as unknown as ToolRunContext),
      ).rejects.toThrow(/workspaceUnresolved/);
    });

    it('宿主没有 workspaceRegistry 时报 workspaceUnavailable', async () => {
      const tool = createDetectTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
      });
      await expect(run(tool, {})).rejects.toThrow(/workspaceUnavailable/);
    });

    it('hints 传非法类型时拒绝', async () => {
      const tool = createDetectTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces(),
      });
      // schema 先行校验，非法类型到不了 execute。
      await expect(
        (tool.execute as (a: unknown, e: unknown) => Promise<unknown>)(
          { hints: 'not-an-object' },
          runCtx(),
        ),
      ).rejects.toThrow();
    });

    it('toProbedState 只保留信号摘要（避免配置单元膨胀）', () => {
      const state = toProbedState(
        {
          hasVitepress: true,
          confidence: 'high',
          projectRoot: '.',
          docsRoot: 'docs',
          configPath: 'docs/.vitepress/config.mts',
          projectKind: 'other',
          signals: [
            {
              kind: 'dependency',
              detail: 'devDependencies 含 vitepress',
              path: null,
            },
            {
              kind: 'structure',
              detail: '存在 docs/.vitepress',
              path: 'docs/.vitepress',
            },
          ],
          hintsUsed: [],
          probed: [],
        },
        new Date('2026-12-03T00:00:00.000Z'),
      );
      expect(state.at).toBe('2026-12-03T00:00:00.000Z');
      expect(state.signals).toEqual([
        'devDependencies 含 vitepress',
        '存在 docs/.vitepress',
      ]);
    });
  });
});
