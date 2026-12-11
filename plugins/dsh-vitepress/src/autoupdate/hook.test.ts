/**
 * 会话结束自动更新钩子测试（扩 1）。
 *
 * 覆盖卡面清单里能自动化的部分：
 *  - 过滤三连（开关关 / 无登记项目 / 工作树无变更）→ 零动作；
 *  - 确认策略（首次问一次、允许后持久化、拒绝则跳过、unavailable 不算同意
 *    且不写 confirmed）；
 *  - 投递降级为 pending 待办标记；
 *  - 失败重试 1 次后 warn（卡面「更新失败重试 1 次后放弃」）；
 *  - 单会话不重入、同工作区 60s 最小间隔；
 *  - 不跨工作区兜底（裁定五）：会话的 cwd 落在别的工作区时只动那一个。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadWorkspaceUnit, updateWorkspaceUnit } from '../store.ts';
import type { GitRunner } from './changes.ts';
import type { DeliveryOutcome, DeliveryRequest } from './delivery.ts';
import {
  AUTO_UPDATE_ALLOW_OPTION,
  AUTO_UPDATE_CONFIRM_ID,
  AUTO_UPDATE_DENY_OPTION,
  createAutoUpdateHook,
  type AskResult,
  type DisposedSessionFace,
} from './hook.ts';

/** 恒定「有变更」的 git 假体。 */
function gitWithChanges(files: string[] = ['docs/guide/a.md']): GitRunner {
  return {
    run: async () => ({
      stdout: files.map((file) => ` M ${file}`).join('\n'),
      stderr: '',
      code: 0,
    }),
  };
}

/** 恒定「无变更」的 git 假体。 */
function gitWithoutChanges(): GitRunner {
  return { run: async () => ({ stdout: '', stderr: '', code: 0 }) };
}

/** 工作区注册表假体：cwd → 工作区。 */
function registryOf(entries: Array<{ id: string; path: string }>): {
  resolveByPath(
    path: string,
  ): Promise<{ id: string; path: string } | undefined>;
  list(): Array<{ id: string; path: string }>;
} {
  return {
    resolveByPath: async (path: string) =>
      entries.find((entry) => entry.path === path),
    list: () => entries,
  };
}

let workdir: string;
let configDir: string;
let workspacePath: string;

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-autoupdate-'));
  configDir = join(workdir, 'config');
  workspacePath = join(workdir, 'ws');
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

/** 造一个开了自动更新、有登记项目的工作区单元。 */
async function seedWorkspace(
  overrides: {
    enabled?: boolean;
    confirmed?: boolean;
    projects?: Array<{ root: string; docsRoot: string; mode: 'dev' }>;
  } = {},
): Promise<void> {
  await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
    document.autoUpdate = {
      ...(document.autoUpdate ?? {}),
      enabled: overrides.enabled ?? true,
      ...(overrides.confirmed === undefined
        ? {}
        : { confirmed: overrides.confirmed }),
    };
    document.projects = overrides.projects ?? [
      { root: workspacePath, docsRoot: 'docs', mode: 'dev' },
    ];
  });
}

/** 构造钩子（默认全依赖就位）。 */
function build(options: {
  git?: GitRunner;
  deliver?: (request: DeliveryRequest) => Promise<DeliveryOutcome>;
  ask?: (request: {
    id: string;
    question: string;
    options?: Array<{ label: string }>;
  }) => Promise<AskResult>;
  workspaces?: ReturnType<typeof registryOf> | undefined;
  minIntervalMs?: number;
  now?: () => Date;
}): {
  hook: ReturnType<typeof createAutoUpdateHook>;
  warn: ReturnType<typeof vi.fn>;
} {
  const warn = vi.fn();
  const hook = createAutoUpdateHook({
    configDir,
    workspaces: () =>
      options.workspaces ?? registryOf([{ id: 'ws-1', path: workspacePath }]),
    git: options.git ?? gitWithChanges(),
    deliver:
      options.deliver ??
      (async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'run-1',
      })),
    ...(options.ask === undefined ? {} : { ask: options.ask }),
    ...(options.minIntervalMs === undefined
      ? {}
      : { minIntervalMs: options.minIntervalMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    warn,
  });
  return { hook, warn };
}

/** 造一次会话结束事件。 */
function disposed(id = 'session-1', cwd = workspacePath): DisposedSessionFace {
  return { id, header: { cwd } };
}

describe('dsh-vitepress', () => {
  describe('createAutoUpdateHook 过滤三连', () => {
    it('autoUpdate.enabled 关闭时零动作（连 git 都不跑）', async () => {
      await seedWorkspace({ enabled: false, confirmed: true });
      const run = vi.fn();
      const { hook } = build({ git: { run } });

      await hook.handleSessionDisposed(disposed());

      expect(run).not.toHaveBeenCalled();
      expect(hook.handledCount()).toBe(1);
    });

    it('工作区没有登记项目时零动作', async () => {
      await seedWorkspace({ confirmed: true, projects: [] });
      const run = vi.fn();
      const { hook } = build({ git: { run } });

      await hook.handleSessionDisposed(disposed());

      expect(run).not.toHaveBeenCalled();
    });

    it('工作树没有实质变更时零动作（不投递、不写待办）', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn();
      const { hook } = build({
        git: gitWithoutChanges(),
        deliver,
      });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).not.toHaveBeenCalled();
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending ?? null).toBeNull();
    });

    it('会话 cwd 不属于任何工作区时零动作', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn();
      const { hook } = build({ deliver, workspaces: registryOf([]) });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).not.toHaveBeenCalled();
    });

    it('宿主没有工作区注册表时告警且不动作', async () => {
      await seedWorkspace({ confirmed: true });
      const warn = vi.fn();
      const hook = createAutoUpdateHook({
        configDir,
        git: gitWithChanges(),
        deliver: async (): Promise<DeliveryOutcome> => ({
          kind: 'subagent',
          id: 'x',
        }),
        warn,
      });

      await hook.handleSessionDisposed(disposed());

      expect(String(warn.mock.calls[0]?.[0])).toContain('workspaceRegistry');
    });
  });

  describe('createAutoUpdateHook 确认策略', () => {
    it('首次自动触发先问一次用户，允许后持久化 confirmed 并投递', async () => {
      await seedWorkspace({ confirmed: undefined });
      const asked: Array<{ id: string; options?: Array<{ label: string }> }> =
        [];
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'run-7',
      }));
      const { hook } = build({
        deliver,
        ask: async (request) => {
          asked.push(request);
          return { kind: 'answered', selected: [AUTO_UPDATE_ALLOW_OPTION] };
        },
      });

      await hook.handleSessionDisposed(disposed());

      expect(asked).toHaveLength(1);
      expect(asked[0]?.id).toBe(AUTO_UPDATE_CONFIRM_ID);
      expect(asked[0]?.options?.map((item) => item.label)).toEqual([
        AUTO_UPDATE_ALLOW_OPTION,
        AUTO_UPDATE_DENY_OPTION,
      ]);
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.confirmed).toBe(true);
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('用户拒绝时不投递，并把 confirmed 记为 false', async () => {
      await seedWorkspace({ confirmed: undefined });
      const deliver = vi.fn();
      const { hook } = build({
        deliver,
        ask: async () => ({
          kind: 'answered',
          selected: [AUTO_UPDATE_DENY_OPTION],
        }),
      });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).not.toHaveBeenCalled();
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.confirmed).toBe(false);
    });

    it('已确认过的工作区不再追问，直接投递', async () => {
      await seedWorkspace({ confirmed: true });
      const ask = vi.fn();
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'r',
      }));
      const { hook } = build({ deliver, ask });

      await hook.handleSessionDisposed(disposed());

      expect(ask).not.toHaveBeenCalled();
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('确认服务不可用时告警、本轮不执行、且不写 confirmed', async () => {
      await seedWorkspace({ confirmed: undefined });
      const deliver = vi.fn();
      const { hook, warn } = build({
        deliver,
        ask: async () => ({ kind: 'unavailable', reason: 'NO_PROVIDER' }),
      });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain('NO_PROVIDER');
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.confirmed).toBeUndefined();
    });

    it('宿主完全没有问答面时告警且不投递', async () => {
      await seedWorkspace({ confirmed: undefined });
      const deliver = vi.fn();
      const { hook, warn } = build({ deliver });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain('没有提供问答服务');
    });
  });

  describe('createAutoUpdateHook 投递与降级', () => {
    it('降级为 pending 时把待办写进工作区单元（面板可见）', async () => {
      await seedWorkspace({ confirmed: true });
      const { hook } = build({
        deliver: async (): Promise<DeliveryOutcome> => ({
          kind: 'pending',
          reason: '会话已结束，没有活体 agent 可以挂子代理',
        }),
      });

      await hook.handleSessionDisposed(disposed());

      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending?.files).toEqual(['docs/guide/a.md']);
      expect(typeof unit.autoUpdate.pending?.at).toBe('string');
    });

    it('投递抛错时重试一次，仍失败则告警放弃', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => {
        throw new Error('subagent unavailable');
      });
      const { hook, warn } = build({ deliver });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).toHaveBeenCalledTimes(2);
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes('重试一次后仍失败'),
        ),
      ).toBe(true);
    });

    it('第一次抛错、第二次成功时不写待办也不告警失败', async () => {
      await seedWorkspace({ confirmed: true });
      let attempt = 0;
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => {
        attempt += 1;
        if (attempt === 1) throw new Error('transient');
        return { kind: 'subagent', id: 'run-2' };
      });
      const { hook, warn } = build({ deliver });

      await hook.handleSessionDisposed(disposed());

      expect(deliver).toHaveBeenCalledTimes(2);
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending ?? null).toBeNull();
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes('重试一次后仍失败'),
        ),
      ).toBe(false);
    });
  });

  describe('createAutoUpdateHook 重入与隔离', () => {
    it('同一会话不重入：重复事件只处理一次', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'r',
      }));
      const { hook } = build({ deliver });

      await hook.handleSessionDisposed(disposed('session-1'));
      await hook.handleSessionDisposed(disposed('session-1'));

      expect(deliver).toHaveBeenCalledTimes(1);
      expect(hook.handledCount()).toBe(1);
    });

    it('同一工作区 60s 内只自动触发一次', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'r',
      }));
      let clock = 1_000_000;
      const { hook } = build({
        deliver,
        minIntervalMs: 60_000,
        now: () => new Date(clock),
      });

      await hook.handleSessionDisposed(disposed('session-1'));
      clock += 30_000;
      await hook.handleSessionDisposed(disposed('session-2'));
      expect(deliver).toHaveBeenCalledTimes(1);

      clock += 31_000;
      await hook.handleSessionDisposed(disposed('session-3'));
      expect(deliver).toHaveBeenCalledTimes(2);
    });

    it('无变更的会话不消耗节流窗口（先结束的子代理会话不吞掉主会话的更新）', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn(async (): Promise<DeliveryOutcome> => ({
        kind: 'subagent',
        id: 'r',
      }));
      let hasChanges = false;
      const git: GitRunner = {
        run: async () => ({
          stdout: hasChanges ? ' M docs/guide/a.md' : '',
          stderr: '',
          code: 0,
        }),
      };
      let clock = 1_000_000;
      const { hook } = build({
        deliver,
        git,
        minIntervalMs: 60_000,
        now: () => new Date(clock),
      });

      // 子代理会话（origin === 'subagent'）结束时工作树还是干净的：不该记账。
      await hook.handleSessionDisposed(disposed('sub-1'));
      expect(deliver).not.toHaveBeenCalled();

      // 30s 后主会话带着全部改动结束——窗口必须还在，否则整轮被静默吞掉。
      clock += 30_000;
      hasChanges = true;
      await hook.handleSessionDisposed(disposed('main-1'));
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('不跨工作区兜底：只更新会话 cwd 所属的那个工作区', async () => {
      const otherPath = join(workdir, 'other');
      await seedWorkspace({ confirmed: true });
      await updateWorkspaceUnit(configDir, 'ws-2', (document) => {
        document.autoUpdate = { enabled: true, confirmed: true };
        document.projects = [
          { root: otherPath, docsRoot: 'docs', mode: 'dev' },
        ];
      });
      const touched: string[] = [];
      const { hook } = build({
        workspaces: registryOf([
          { id: 'ws-1', path: workspacePath },
          { id: 'ws-2', path: otherPath },
        ]),
        deliver: async (request): Promise<DeliveryOutcome> => {
          touched.push(request.cwd);
          return { kind: 'subagent', id: 'r' };
        },
      });

      await hook.handleSessionDisposed(disposed('session-1', otherPath));

      expect(touched).toEqual([otherPath]);
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.autoUpdate.pending ?? null).toBeNull();
    });

    it('缺 cwd 的会话直接跳过（不猜工作区）', async () => {
      await seedWorkspace({ confirmed: true });
      const deliver = vi.fn();
      const { hook } = build({ deliver });

      await hook.handleSessionDisposed({ id: 'session-1', header: {} });

      expect(deliver).not.toHaveBeenCalled();
    });
  });
});
