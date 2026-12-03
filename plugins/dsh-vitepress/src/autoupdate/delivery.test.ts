/**
 * 更新执行体测试（扩 1）。
 *
 * 覆盖降级链与重试策略：
 *  - 有活体父 agent + 有子代理服务 → 起子代理；
 *  - 无父 agent（会话已死的自动钩子）→ pending，并给出可读原因；
 *  - 有父 agent 但宿主没有子代理服务 → pending；
 *  - **子代理启动抛错原样上抛**（重试由 `deliverWithRetry` 统一负责，
 *    在 delivery 里吞掉异常会让「重试一次」变成死代码）；
 *  - 子代理服务是**取值函数**：每次调用重新求值，早捕获的 undefined 不会滞留；
 *  - abort 信号原样透传给子代理；
 *  - `deliverWithRetry`：首次失败重试一次、两次失败转待办并告警。
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createUpdateDelivery,
  deliverWithRetry,
  DELIVERY_MAX_ATTEMPTS,
  type SubagentFace,
} from './delivery.ts';

/** 造一个能记下调用参数的子代理面。 */
function recordingSubagents(
  starts: Array<{ parent: unknown; prompt: unknown; signal?: AbortSignal }>,
  id = 'run-42',
): SubagentFace {
  return {
    start: async (request) => {
      starts.push(request);
      return { id };
    },
  };
}

describe('dsh-vitepress', () => {
  describe('createUpdateDelivery', () => {
    it('有活体父 agent 时起子代理并把提示词原样投进去', async () => {
      const starts: Array<{ parent: unknown; prompt: unknown }> = [];
      const deliver = createUpdateDelivery({
        subagents: () => recordingSubagents(starts),
      });

      const outcome = await deliver({
        cwd: '/repo',
        prompt: '请更新文档',
        parent: { session: { id: 's1' } },
      });

      expect(outcome).toEqual({ kind: 'subagent', id: 'run-42' });
      expect(starts).toHaveLength(1);
      expect(starts[0]?.parent).toEqual({ session: { id: 's1' } });
      expect(starts[0]?.prompt).toEqual([{ type: 'text', text: '请更新文档' }]);
    });

    it('没有活体父 agent 时降级为待办标记（不调子代理）', async () => {
      const start = vi.fn();
      const deliver = createUpdateDelivery({ subagents: () => ({ start }) });

      const outcome = await deliver({ cwd: '/repo', prompt: 'x' });

      expect(start).not.toHaveBeenCalled();
      expect(outcome.kind).toBe('pending');
      if (outcome.kind === 'pending') {
        expect(outcome.reason).toContain('没有活体 agent');
      }
    });

    it('宿主没有子代理服务时降级为待办标记', async () => {
      const deliver = createUpdateDelivery({ subagents: () => undefined });

      const outcome = await deliver({
        cwd: '/repo',
        prompt: 'x',
        parent: { session: { id: 's1' } },
      });

      expect(outcome.kind).toBe('pending');
      if (outcome.kind === 'pending') {
        expect(outcome.reason).toContain('子代理服务');
      }
    });

    it('子代理服务晚于首次调用就绪时，后续调用能真正起子代理', async () => {
      const starts: Array<{ parent: unknown; prompt: unknown }> = [];
      // 用一个可变槽模拟 async provider：init 完成前 ctx.get 返回 undefined。
      const provider: { face: SubagentFace | undefined } = { face: undefined };
      const deliver = createUpdateDelivery({ subagents: () => provider.face });

      const early = await deliver({ cwd: '/repo', prompt: 'x', parent: {} });
      expect(early.kind).toBe('pending');

      // async provider 完成后 ctx.get 才看得到它——取值函数必须看到新值。
      provider.face = recordingSubagents(starts, 'run-late');
      const late = await deliver({ cwd: '/repo', prompt: 'x', parent: {} });

      expect(late).toEqual({ kind: 'subagent', id: 'run-late' });
      expect(starts).toHaveLength(1);
    });

    it('子代理启动抛错时原样上抛（交给重试层处理，不在此吞掉）', async () => {
      const deliver = createUpdateDelivery({
        subagents: () => ({
          start: async () => {
            throw new Error('CALLER_NOT_LIVE');
          },
        }),
      });

      await expect(
        deliver({ cwd: '/repo', prompt: 'x', parent: {} }),
      ).rejects.toThrow('CALLER_NOT_LIVE');
    });

    it('取消信号原样透传给子代理', async () => {
      const controller = new AbortController();
      const starts: Array<{
        parent: unknown;
        prompt: unknown;
        signal?: AbortSignal;
      }> = [];
      const deliver = createUpdateDelivery({
        subagents: () => recordingSubagents(starts, 'run-1'),
      });

      await deliver({
        cwd: '/repo',
        prompt: 'x',
        parent: {},
        signal: controller.signal,
      });

      expect(starts[0]?.signal).toBe(controller.signal);
    });
  });

  describe('deliverWithRetry', () => {
    it('首次失败后重试一次并成功', async () => {
      const warn = vi.fn();
      let attempt = 0;
      const deliver = async (): Promise<{ kind: 'subagent'; id: string }> => {
        attempt += 1;
        if (attempt === 1) throw new Error('transient');
        return { kind: 'subagent', id: 'run-ok' };
      };

      const outcome = await deliverWithRetry(
        deliver,
        { cwd: '/r', prompt: 'p' },
        warn,
      );

      expect(outcome).toEqual({ kind: 'subagent', id: 'run-ok' });
      expect(attempt).toBe(2);
      expect(String(warn.mock.calls[0]?.[0])).toContain('准备重试一次');
    });

    it('两次都失败时告警放弃并降级为待办', async () => {
      const warn = vi.fn();
      let attempt = 0;
      const deliver = async (): Promise<never> => {
        attempt += 1;
        throw new Error('CALLER_NOT_LIVE');
      };

      const outcome = await deliverWithRetry(
        deliver,
        { cwd: '/r', prompt: 'p' },
        warn,
      );

      expect(attempt).toBe(DELIVERY_MAX_ATTEMPTS);
      expect(outcome.kind).toBe('pending');
      if (outcome.kind === 'pending') {
        expect(outcome.reason).toContain('执行失败');
        expect(outcome.reason).toContain('CALLER_NOT_LIVE');
      }
      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(messages.some((text) => text.includes('重试一次后仍失败'))).toBe(
        true,
      );
    });

    it('一次成功时不重试也不告警', async () => {
      const warn = vi.fn();
      let attempt = 0;
      const deliver = async (): Promise<{ kind: 'subagent'; id: string }> => {
        attempt += 1;
        return { kind: 'subagent', id: 'run-once' };
      };

      await deliverWithRetry(deliver, { cwd: '/r', prompt: 'p' }, warn);

      expect(attempt).toBe(1);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
