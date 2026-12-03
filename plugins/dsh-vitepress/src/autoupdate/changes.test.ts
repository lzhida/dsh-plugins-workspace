/**
 * 变更清单采集测试（扩 1）。
 *
 * 覆盖：porcelain 解析（含重命名 / 未跟踪 / 路径带空格）、git 退出码非 0、
 * 执行器抛错（ENOENT 等）都归一成「没有变更 + error」，绝不向上抛——
 * 自动更新是会话收尾的旁路动作，不能因为探测失败污染收尾。
 *
 * `createNodeGitRunner` 只用假 spawn 覆盖两件事：参数形状（不走 shell）与
 * 子进程事件面（既 resolve 也 reject，绝不漏挂 'error'）。真起 git 的
 * 端到端验证留给卡 5 的 e2e。
 */
import { describe, expect, it, vi } from 'vitest';

import {
  collectSessionChanges,
  createNodeGitRunner,
  GIT_STATUS_ARGS,
  parsePorcelainStatus,
} from './changes.ts';

describe('dsh-vitepress', () => {
  describe('parsePorcelainStatus', () => {
    it('解析已修改 / 新增 / 未跟踪 / 重命名条目', () => {
      const stdout = [
        ' M docs/guide/a.md',
        'A  docs/guide/b.md',
        '?? docs/guide/c.md',
        'R  docs/old.md -> docs/new.md',
      ].join('\n');

      expect(parsePorcelainStatus(stdout)).toEqual([
        'docs/guide/a.md',
        'docs/guide/b.md',
        'docs/guide/c.md',
        'docs/new.md',
      ]);
    });

    it('路径带空格时保留完整路径', () => {
      expect(parsePorcelainStatus(' M docs/my guide/a b.md')).toEqual([
        'docs/my guide/a b.md',
      ]);
    });

    it('空输出与纯空白输出都返回空数组', () => {
      expect(parsePorcelainStatus('')).toEqual([]);
      expect(parsePorcelainStatus('\n\n  \n')).toEqual([]);
    });
  });

  describe('collectSessionChanges', () => {
    it('有变更时 hasChanges 为 true 并带出文件清单', async () => {
      const result = await collectSessionChanges('/repo', {
        run: async () => ({ stdout: ' M a.md\n M b.md', stderr: '', code: 0 }),
      });
      expect(result.hasChanges).toBe(true);
      expect(result.files).toEqual(['a.md', 'b.md']);
      expect(result.error).toBeUndefined();
    });

    it('git 退出码非 0 时归一成无变更 + error（不抛）', async () => {
      const result = await collectSessionChanges('/repo', {
        run: async () => ({
          stdout: '',
          stderr: 'fatal: not a git repository',
          code: 128,
        }),
      });
      expect(result.hasChanges).toBe(false);
      expect(result.files).toEqual([]);
      expect(String(result.error)).toContain('not a git repository');
    });

    it('执行器抛错（例如 git 不在 PATH）时归一成无变更 + error', async () => {
      const result = await collectSessionChanges('/repo', {
        run: async () => {
          throw new Error('spawn git ENOENT');
        },
      });
      expect(result.hasChanges).toBe(false);
      expect(String(result.error)).toContain('ENOENT');
    });

    it('git 参数固定只取工作树状态（不含分支与远程信息）', async () => {
      const seen: string[][] = [];
      await collectSessionChanges('/repo', {
        run: async (args) => {
          seen.push(args);
          return { stdout: '', stderr: '', code: 0 };
        },
      });
      expect(seen).toEqual([[...GIT_STATUS_ARGS]]);
      expect(GIT_STATUS_ARGS).toContain('--porcelain=v1');
    });
  });

  describe('createNodeGitRunner', () => {
    it('不走 shell 且 cwd 透传给子进程', async () => {
      const calls: Array<{
        command: string;
        args: string[];
        options: unknown;
      }> = [];
      const fakeSpawn = vi.fn(
        (command: string, args: string[], options: unknown) => {
          calls.push({ command, args, options });
          const child = {
            stdout: { setEncoding: () => {}, on: () => {} },
            stderr: { setEncoding: () => {}, on: () => {} },
            on: (event: string, listener: (...params: unknown[]) => void) => {
              if (event === 'close') listener(0);
              return child;
            },
          };
          return child;
        },
      );

      const runner = createNodeGitRunner({ spawn: fakeSpawn as never });
      const result = await runner.run(['status'], '/repo');

      expect(result.code).toBe(0);
      expect(calls[0]?.command).toBe('git');
      const options = calls[0]?.options as { cwd: string; shell: boolean };
      expect(options.cwd).toBe('/repo');
      expect(options.shell).toBe(false);
    });

    it('子进程 ENOENT 时以 reject 交给调用方（不漏挂 error 监听）', async () => {
      const fakeSpawn = vi.fn(() => {
        const child = {
          stdout: { setEncoding: () => {}, on: () => {} },
          stderr: { setEncoding: () => {}, on: () => {} },
          on: (event: string, listener: (...params: unknown[]) => void) => {
            if (event === 'error') listener(new Error('spawn git ENOENT'));
            return child;
          },
        };
        return child;
      });

      const runner = createNodeGitRunner({ spawn: fakeSpawn as never });
      await expect(runner.run(['status'], '/repo')).rejects.toThrow('ENOENT');
    });
  });
});
