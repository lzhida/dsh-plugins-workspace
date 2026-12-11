/**
 * 手动文档更新命令测试（扩 1）。
 *
 * 与自动钩子共用同一条管线，但语义差别必须在用例里钉死：
 *  - **不受** `autoUpdate.enabled` 限制（手动是用户显式意愿）；
 *  - 拿得到活体 `invocation.agent`，因此正常路径是直接起子代理；
 *  - 启动成功后清掉旧的 pending 待办；
 *  - 没有登记项目时只提示走 project_add / init，不做任何写入；
 *  - 投递持续失败时重试一次后记为待办（命令面仍有可见反馈）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadWorkspaceUnit, updateWorkspaceUnit } from '../store.ts';
import type { GitRunner } from '../autoupdate/changes.ts';
import type {
  DeliveryOutcome,
  DeliveryRequest,
} from '../autoupdate/delivery.ts';
import { runUpdateDocsCommand, UPDATE_DOCS_COMMAND } from './update-command.ts';

/** 恒定「有变更」的 git 假体。 */
function gitWithChanges(): GitRunner {
  return {
    run: async () => ({ stdout: ' M docs/a.md', stderr: '', code: 0 }),
  };
}

/** 造命令上下文（工作区注册表恒定命中 'C:\\ws'）。 */
function stubCtx(): Context {
  return {
    get: (key: string): unknown => {
      if (key !== 'workspaceRegistry') return undefined;
      return {
        resolveByPath: async (path: string) => ({ id: 'ws-1', path }),
        list: () => [{ id: 'ws-1', path: 'C:\\ws' }],
      };
    },
  } as unknown as Context;
}

/** 造命令调用上下文（带活体 agent）。 */
function invocation(signal?: AbortSignal): {
  rawInput: string;
  agent: { session: { header: { cwd: string } } };
  signal?: AbortSignal;
} {
  return {
    rawInput: '',
    agent: { session: { header: { cwd: 'C:\\ws' } } },
    ...(signal === undefined ? {} : { signal }),
  };
}

let workdir: string;
let configDir: string;
let root: string;

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-update-cmd-'));
  configDir = join(workdir, 'config');
  root = join(workdir, 'site');
  await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
    document.projects = [{ root, docsRoot: 'docs', mode: 'dev' }];
  });
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

describe('dsh-vitepress', () => {
  describe('runUpdateDocsCommand', () => {
    it('命令名与描述符合宿主契约（小写、无斜杠）', () => {
      expect(UPDATE_DOCS_COMMAND).toBe('vitepress-update-docs');
      expect(UPDATE_DOCS_COMMAND).toBe(UPDATE_DOCS_COMMAND.toLowerCase());
      expect(UPDATE_DOCS_COMMAND.startsWith('/')).toBe(false);
    });

    it('不受 autoUpdate.enabled 限制：关着也能手动触发', async () => {
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.autoUpdate = { enabled: false };
      });
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'run-1',
      }));

      const result = await runUpdateDocsCommand(
        stubCtx(),
        invocation() as never,
        {
          configDir: () => configDir,
          git: gitWithChanges(),
          deliver,
        },
      );

      expect(result.kind).toBe('success');
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('把活体 agent 交给执行体（手动路径能直接起子代理）', async () => {
      const requests: DeliveryRequest[] = [];
      const deliver = async (
        request: DeliveryRequest,
      ): Promise<DeliveryOutcome> => {
        requests.push(request);
        return { kind: 'subagent', id: 'run-9' };
      };

      const result = await runUpdateDocsCommand(
        stubCtx(),
        invocation() as never,
        { configDir: () => configDir, git: gitWithChanges(), deliver },
      );

      expect(requests).toHaveLength(1);
      expect(requests[0]?.parent).toBeDefined();
      expect(requests[0]?.prompt).toContain('用户手动触发');
      expect(result.kind).toBe('success');
      expect(result.text).toContain('run-9');
    });

    it('投递成功后清掉旧的 pending 待办', async () => {
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.autoUpdate = {
          enabled: true,
          confirmed: true,
          pending: { at: '2026-01-01T00:00:00.000Z', files: ['docs/old.md'] },
        };
      });

      await runUpdateDocsCommand(stubCtx(), invocation() as never, {
        configDir: () => configDir,
        git: gitWithChanges(),
        deliver: async (): Promise<DeliveryOutcome> => ({
          kind: 'subagent',
          id: 'run-1',
        }),
      });

      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending ?? null).toBeNull();
    });

    it('降级为待办时把 pending 写进工作区单元并如实说明', async () => {
      const result = await runUpdateDocsCommand(
        stubCtx(),
        invocation() as never,
        {
          configDir: () => configDir,
          git: gitWithChanges(),
          deliver: async (): Promise<DeliveryOutcome> => ({
            kind: 'pending',
            reason: '宿主没有可用的子代理服务',
          }),
        },
      );

      expect(result.kind).toBe('success');
      expect(result.text).toContain('待办');
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending?.files).toEqual(['docs/a.md']);
    });

    it('没有登记项目时提示走 project_add / init，且不投递', async () => {
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.projects = [];
      });
      const deliver = vi.fn();

      const result = await runUpdateDocsCommand(
        stubCtx(),
        invocation() as never,
        { configDir: () => configDir, git: gitWithChanges(), deliver },
      );

      expect(deliver).not.toHaveBeenCalled();
      expect(result.kind).toBe('error');
      expect(result.text).toContain('vitepress_project_add');
      expect(result.text).toContain('vitepress_init');
    });

    it('投递持续失败时重试一次后记为待办（命令面仍有可见反馈）', async () => {
      const deliver = vi.fn(async () => {
        throw new Error('boom');
      });
      const result = await runUpdateDocsCommand(
        stubCtx(),
        invocation() as never,
        { configDir: () => configDir, git: gitWithChanges(), deliver },
      );

      // 共用 deliverWithRetry：首次 + 重试一次，共两次。
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(result.kind).toBe('success');
      expect(result.text).toContain('待办');
      expect(result.text).toContain('boom');
    });

    it('工作区注册表不可用时返回 error（不瞎猜归属）', async () => {
      const result = await runUpdateDocsCommand(
        { get: () => undefined } as unknown as Context,
        invocation() as never,
        {
          configDir: () => configDir,
          git: gitWithChanges(),
          deliver: vi.fn(),
        },
      );

      expect(result.kind).toBe('error');
      expect(result.text).toContain('workspaceRegistry');
    });
  });
});
