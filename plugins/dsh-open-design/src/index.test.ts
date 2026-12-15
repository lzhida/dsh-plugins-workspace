/**
 * 插件行契约测试：loader 三符号、装载日志、工具注册面与工具名唯一性。
 */
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name } from './index.ts';
import {
  DIAGNOSTIC_TOOL_COUNT,
  REDETECT_TOOL_NAME,
  STATUS_TOOL_NAME,
} from './diag-tools.ts';

/**
 * 插件写配置用的目录：放系统临时目录。早前用 'C:\\does-not-matter' 这类
 * Windows 风格路径，在 POSIX 上会被当相对路径，真的在仓库根落一个
 * 同名字面目录（污染工作树）。
 */
const CONFIG_DIR = join(tmpdir(), 'dsh-open-design-contract-test');

interface StubCtx {
  ctx: Context;
  tools: ToolDefinition[];
  disposers: Array<() => void>;
}

/** 最小 cordis 上下文假体：effect 立即执行，清理函数收集。 */
function stubCtx(): StubCtx {
  const tools: ToolDefinition[] = [];
  const disposers: Array<() => void> = [];
  const ctx = {
    effect: (fn: () => (() => void) | void) => {
      const disposer = fn();
      if (typeof disposer === 'function') disposers.push(disposer);
    },
    tools: {
      register: (tool: ToolDefinition) => {
        tools.push(tool);
        return () => {};
      },
    },
  } as unknown as Context;
  return { ctx, tools, disposers };
}

async function tempConfigDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'dsh-open-design-'));
}

/** 等插件的异步启动流程跑完（日志留在 spy 窗口内，测试输出更干净）。 */
async function flushAsyncStartup(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** 轮询等待文件出现（全仓并发下 start() 异步链可能慢于固定 flush）。 */
async function waitForFile(path: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await access(path);
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`等待文件超时（${timeoutMs}ms）：${path}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** 假的 MCP 连接（避免测试真的拉起子进程）。 */
function fakeConnection() {
  return {
    listTools: async () => [],
    callTool: async () => ({ content: [] }),
    close: async () => {},
    reconfigure: async () => {},
    status: {
      state: 'connected' as const,
      failedAttempts: 0,
      maxAttempts: 10,
    },
  };
}

const DETECTED = {
  method: 'pipe' as const,
  stamp: {
    channel: 'stable',
    namespace: 'release-stable-win',
    source: 'packaged',
    mode: 'runtime',
    app: 'daemon',
  },
  endpoint: '\\\\.\\pipe\\open-design-sidecar-6eec4ea0e7395b977771b1af7124c1b9',
  installDir: 'E:\\Programs\\Open Design',
  dataDir: 'C:\\data',
  daemonCliPath: 'E:\\daemon-cli.mjs',
};

describe('dsh-open-design 插件行', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('导出 loader 依赖的三符号', () => {
    expect(name).toBe('dsh-open-design');
    expect(inject).toContain('tools');
    expect(typeof apply).toBe('function');
  });

  it('装载后打印带前缀的日志并注册两个诊断工具', async () => {
    const log = vi.spyOn(console, 'log');
    const { ctx, tools } = stubCtx();
    apply(
      ctx,
      {},
      {
        detect: async () => DETECTED,
        connect: async () => fakeConnection(),
        configDir: CONFIG_DIR,
      },
    );
    await flushAsyncStartup();

    const lines = log.mock.calls.map((call) => String(call[0]));
    expect(
      lines.some((line) => line.includes('[dsh-open-design] plugin loaded')),
    ).toBe(true);
    expect(
      lines.some((line) =>
        line.includes(
          `[dsh-open-design] registered ${DIAGNOSTIC_TOOL_COUNT} diagnostic tools`,
        ),
      ),
    ).toBe(true);
    expect(tools).toHaveLength(DIAGNOSTIC_TOOL_COUNT);
    expect(tools.map((tool) => tool.name)).toEqual([
      STATUS_TOOL_NAME,
      REDETECT_TOOL_NAME,
    ]);
  });

  it('所有日志行都带插件前缀', async () => {
    const log = vi.spyOn(console, 'log');
    const { ctx } = stubCtx();
    apply(
      ctx,
      {},
      {
        detect: async () => DETECTED,
        connect: async () => fakeConnection(),
        configDir: CONFIG_DIR,
      },
    );
    await flushAsyncStartup();

    for (const call of log.mock.calls) {
      expect(String(call[0]).startsWith('[dsh-open-design]')).toBe(true);
    }
  });

  it('卸载时 effect 的清理函数被调用且不抛错', async () => {
    const { ctx, disposers } = stubCtx();
    apply(
      ctx,
      {},
      {
        detect: async () => DETECTED,
        connect: async () => fakeConnection(),
        configDir: CONFIG_DIR,
      },
    );
    await flushAsyncStartup();

    expect(disposers.length).toBeGreaterThan(0);
    for (const dispose of disposers) expect(() => dispose()).not.toThrow();
  });

  it('工具名唯一（诊断工具不与上游命名空间冲突）', async () => {
    const { ctx, tools } = stubCtx();
    apply(
      ctx,
      {},
      {
        detect: async () => DETECTED,
        connect: async () => fakeConnection(),
        configDir: CONFIG_DIR,
      },
    );
    await flushAsyncStartup();

    const names = tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const toolName of names) {
      expect(toolName.startsWith('mcp__open-design__')).toBe(false);
    }
  });

  it('冒烟：装配后配置文件真的写进指定目录', async () => {
    const dir = await tempConfigDir();
    const { ctx } = stubCtx();
    apply(
      ctx,
      {},
      {
        detect: async () => DETECTED,
        connect: async () => fakeConnection(),
        configDir: dir,
      },
    );
    await flushAsyncStartup();
    // 全仓并发跑时 worker CPU 竞争会拖长 start() 的异步链（探测→persist→
    // connect→listTools），固定 20ms 的 flush 不够——轮询等文件落地，最多 5s。
    await waitForFile(join(dir, 'config.json'));

    const raw = JSON.parse(
      await readFile(join(dir, 'config.json'), 'utf8'),
    ) as {
      schemaVersion: number;
      connection: { command: string };
      detected: { method: string } | null;
    };
    expect(raw.schemaVersion).toBe(1);
    expect(raw.connection.command).toBe(
      'E:\\Programs\\Open Design\\Open Design.exe',
    );
    expect(raw.detected?.method).toBe('pipe');
  });
});
