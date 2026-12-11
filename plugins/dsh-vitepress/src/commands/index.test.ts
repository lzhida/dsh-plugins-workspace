/**
 * 命令面测试（卡 4 + 扩 1）。
 *
 * 覆盖：注册面（三条命令 / 软取失败 / 半注册回滚）、主题命令（显式参数 /
 * 弹卡确认 / 拒绝中止 / 无交互面中止 / 无项目报错）、多语言命令（确认后主
 * 语言留根 + 次语言目录 + 写 locales / 拒绝中止 / 已有 locales 不覆盖）。
 * 手动更新命令的用例在 `update-command.test.ts`。
 */
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
  mkdir,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Context } from '@deepseek-ai/cordis';

import { updateWorkspaceUnit } from '../store.ts';
import {
  COMMAND_I18N,
  COMMAND_NAMES,
  COMMAND_THEME,
  COMMAND_UPDATE_DOCS,
  registerCommands,
} from './index.ts';

/** 命令处理器（宿主契约：接收 invocation，返回 CommandResult）。 */
type Handler = (invocation: unknown) => Promise<{
  kind: string;
  text: string;
}>;

/** 造一个带 services 的 stub Context。 */
function stubCtx(services: {
  register?: (definition: unknown) => () => void;
  ask?: (request: unknown) => Promise<unknown>;
  workspaces?: unknown;
}): Context {
  const registry = {
    resolveByPath: async (path: string) => ({ id: 'ws-1', path }),
    list: () => [{ id: 'ws-1', path: 'C:\\ws' }],
  };
  return {
    get: (key: string): unknown => {
      if (key === 'commands') {
        return services.register === undefined
          ? undefined
          : { register: services.register };
      }
      if (key === 'userQuestions') {
        return services.ask === undefined ? undefined : { ask: services.ask };
      }
      if (key === 'workspaceRegistry') {
        return services.workspaces === undefined
          ? registry
          : services.workspaces;
      }
      return undefined;
    },
  } as unknown as Context;
}

/** 造一个命令调用上下文。 */
function invocation(rawInput = ''): unknown {
  return {
    rawInput,
    agent: { session: { header: { cwd: 'C:\\ws' } } },
  };
}

let workdir: string;
let configDir: string;
let root: string;

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-cmd-'));
  configDir = join(workdir, 'config');
  root = join(workdir, 'site');
  await mkdir(join(root, 'docs'), { recursive: true });
  await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
    document.projects = [{ root, docsRoot: 'docs', mode: 'dev' }];
  });
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

/** 注册命令并取回两个处理器。 */
function registerHandlers(services: Parameters<typeof stubCtx>[0]): {
  handlers: Handler[];
  warn: ReturnType<typeof vi.fn>;
} {
  const handlers: Handler[] = [];
  const warn = vi.fn();
  registerCommands(
    stubCtx({
      ...services,
      register: (definition: unknown) => {
        handlers.push((definition as { handler: Handler }).handler);
        return () => {};
      },
    }),
    warn,
    { configDir: () => configDir },
  );
  return { handlers, warn };
}

describe('dsh-vitepress', () => {
  describe('registerCommands', () => {
    it('注册三条命令：主题风格、多语言切换与手动更新', () => {
      const registered: Array<{ name: string }> = [];
      const warn = vi.fn();
      const disposers = registerCommands(
        stubCtx({
          register: (definition: unknown) => {
            registered.push(definition as { name: string });
            return () => {};
          },
        }),
        warn,
      );
      expect(disposers).toHaveLength(3);
      expect(registered.map((item) => item.name)).toEqual([...COMMAND_NAMES]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('命令名不带前导斜杠（宿主契约：小写、无斜杠）', () => {
      for (const name of COMMAND_NAMES) {
        expect(name.startsWith('/')).toBe(false);
        expect(name).toBe(name.toLowerCase());
      }
      expect(COMMAND_NAMES).toEqual([
        COMMAND_THEME,
        COMMAND_I18N,
        COMMAND_UPDATE_DOCS,
      ]);
    });

    it('commands 服务不可用时告警并返回空数组', () => {
      const warn = vi.fn();
      const disposers = registerCommands(stubCtx({}), warn);
      expect(disposers).toEqual([]);
      expect(String(warn.mock.calls[0]?.[0])).toContain('commands');
    });

    it('半注册失败时回滚已注册的命令', () => {
      const warn = vi.fn();
      const disposed: number[] = [];
      let call = 0;
      const disposers = registerCommands(
        stubCtx({
          register: () => {
            call += 1;
            const index = call;
            if (index === 2) throw new Error('duplicate command');
            return () => {
              disposed.push(index);
            };
          },
        }),
        warn,
      );
      expect(disposers).toEqual([]);
      expect(disposed).toEqual([1]);
      expect(String(warn.mock.calls[0]?.[0])).toContain('duplicate command');
    });
  });

  describe('主题命令', () => {
    it('命令行显式给了主题名时写主题入口文件并同步工作区单元', async () => {
      const { handlers } = registerHandlers({});
      const result = await handlers[0]?.(invocation('@vuepress/theme-default'));
      expect(result?.kind).toBe('success');
      // V2 评审 MUST-FIX 2：主题走 .vitepress/theme/index.ts，不是 config 的
      // 非法 `theme:` 键。
      const entry = await readFile(
        join(root, 'docs', '.vitepress', 'theme', 'index.ts'),
        'utf8',
      );
      expect(entry).toContain("import Theme from '@vuepress/theme-default'");
      expect(entry).toContain('export default Theme');
      const unit = await updateWorkspaceUnit(configDir, 'ws-1', () => {});
      expect(unit.defaultTheme).toBe('@vuepress/theme-default');
    });

    it('没给主题名时弹卡询问，选内置主题后写默认主题入口', async () => {
      const asked: Array<{ questions: Array<{ question: string }> }> = [];
      const { handlers } = registerHandlers({
        ask: async (request: unknown) => {
          asked.push(request as { questions: Array<{ question: string }> });
          return {
            answers: [
              {
                id: 'vitepress-theme',
                selected: ['default（VitePress 内置默认主题）'],
              },
            ],
          };
        },
      });
      const result = await handlers[0]?.(invocation());
      expect(result?.kind).toBe('success');
      expect(asked).toHaveLength(1);
      const entry = await readFile(
        join(root, 'docs', '.vitepress', 'theme', 'index.ts'),
        'utf8',
      );
      expect(entry).toContain('vitepress/dist/client/theme-default');
    });

    it('用户拒绝时中止，不写任何文件', async () => {
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-theme', selected: [] }],
        }),
      });
      const result = await handlers[0]?.(invocation());
      expect(result?.kind).toBe('success');
      expect(result?.text).toContain('已取消');
      await expect(
        readFile(join(root, 'docs', '.vitepress', 'theme', 'index.ts'), 'utf8'),
      ).rejects.toThrow();
    });

    it('宿主没有交互面时报错中止，不写任何文件', async () => {
      const { handlers } = registerHandlers({});
      const result = await handlers[0]?.(invocation());
      expect(result?.kind).toBe('error');
      expect(result?.text).toContain('无法询问确认');
      await expect(
        readFile(join(root, 'docs', '.vitepress', 'theme', 'index.ts'), 'utf8'),
      ).rejects.toThrow();
    });

    it('工作区没有登记项目时报错', async () => {
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.projects = [];
      });
      const { handlers } = registerHandlers({});
      const result = await handlers[0]?.(invocation('default'));
      expect(result?.kind).toBe('error');
      expect(result?.text).toContain('没有登记的 VitePress 项目');
    });

    it('主题入口已存在时不覆盖用户的定制（并说明原因）', async () => {
      const entryDir = join(root, 'docs', '.vitepress', 'theme');
      await mkdir(entryDir, { recursive: true });
      await writeFile(
        join(entryDir, 'index.ts'),
        "import Theme from 'my-custom';\nexport default { extends: Theme };\n",
        'utf8',
      );
      const { handlers } = registerHandlers({});
      const result = await handlers[0]?.(invocation('new-theme'));
      expect(result?.kind).toBe('error');
      expect(result?.text).toContain('已存在');
      const entry = await readFile(join(entryDir, 'index.ts'), 'utf8');
      expect(entry).toContain('my-custom');
    });
  });

  describe('多语言命令', () => {
    it('确认后主语言留根、次语言建目录并写 locales', async () => {
      // V2 评审 MUST-FIX 3：主语言文件必须留在 srcDir 根（locales.root =
      // 默认语言），只有次语言进子目录——否则 `/` 路由 404。
      await writeFile(join(root, 'docs', 'index.md'), '# 首页', 'utf8');
      await writeFile(join(root, 'docs', 'guide.md'), '# 指南', 'utf8');
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-i18n', selected: ['确认切换'] }],
        }),
      });
      const result = await handlers[1]?.(invocation('zh,en'));
      expect(result?.kind).toBe('success');
      expect(result?.text).toContain('en');
      // 主语言文件原地不动。
      await expect(
        readFile(join(root, 'docs', 'index.md'), 'utf8'),
      ).resolves.toContain('首页');
      await expect(
        readFile(join(root, 'docs', 'guide.md'), 'utf8'),
      ).resolves.toContain('指南');
      // 次语言目录建好并带占位首页。
      const enIndex = await readFile(
        join(root, 'docs', 'en', 'index.md'),
        'utf8',
      );
      expect(enIndex).toContain('English');
      // 不再产生主语言子目录（`/` 路由语义靠根目录文件）。
      await expect(stat(join(root, 'docs', 'zh'))).rejects.toThrow();
      const config = await readFile(
        join(root, 'docs', '.vitepress', 'config.mts'),
        'utf8',
      );
      expect(config).toContain('locales: {');
      // patchLocales 用 JSON.stringify 写键，root 键带引号（合法 JS）。
      expect(config).toContain("'root'");
      expect(config).toContain("'zh'");
      expect(config).toContain("'en'");
      const unit = await updateWorkspaceUnit(configDir, 'ws-1', () => {});
      expect(unit.i18n.enabled).toBe(true);
    });

    it('确认后带次语言后缀的文档搬进次语言目录', async () => {
      await writeFile(join(root, 'docs', 'index.md'), '# 首页', 'utf8');
      await writeFile(join(root, 'docs', 'intro.en.md'), '# Intro', 'utf8');
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-i18n', selected: ['确认切换'] }],
        }),
      });
      const result = await handlers[1]?.(invocation('zh,en'));
      expect(result?.kind).toBe('success');
      await expect(
        readFile(join(root, 'docs', 'en', 'intro.en.md'), 'utf8'),
      ).resolves.toContain('Intro');
      await expect(
        readFile(join(root, 'docs', 'index.md'), 'utf8'),
      ).resolves.toContain('首页');
    });

    it('用户拒绝时中止，文档留在原地', async () => {
      await writeFile(join(root, 'docs', 'index.md'), '# 首页', 'utf8');
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-i18n', selected: ['取消'] }],
        }),
      });
      const result = await handlers[1]?.(invocation('zh,en'));
      expect(result?.kind).toBe('success');
      expect(result?.text).toContain('已取消');
      await expect(
        readFile(join(root, 'docs', 'index.md'), 'utf8'),
      ).resolves.toContain('首页');
    });

    it('没有交互面时中止，不搬文档', async () => {
      await writeFile(join(root, 'docs', 'index.md'), '# 首页', 'utf8');
      const { handlers } = registerHandlers({});
      const result = await handlers[1]?.(invocation('zh,en'));
      expect(result?.kind).toBe('error');
      expect(result?.text).toContain('无法询问确认');
      await expect(
        readFile(join(root, 'docs', 'index.md'), 'utf8'),
      ).resolves.toContain('首页');
    });

    it('语言参数非法时中止，不搬文档', async () => {
      await writeFile(join(root, 'docs', 'index.md'), '# 首页', 'utf8');
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-i18n', selected: ['确认切换'] }],
        }),
      });
      const result = await handlers[1]?.(invocation('中文'));
      expect(result?.kind).toBe('error');
      expect(result?.text).toContain('语言参数无效');
      await expect(
        readFile(join(root, 'docs', 'index.md'), 'utf8'),
      ).resolves.toContain('首页');
    });

    it('配置里已有 locales 时不覆盖手写结构', async () => {
      const configPath = join(root, 'docs', '.vitepress', 'config.mts');
      await mkdir(join(root, 'docs', '.vitepress'), { recursive: true });
      await writeFile(
        configPath,
        "export default defineConfig({\n  locales: { root: { label: '中文', lang: 'zh-CN' } },\n});\n",
        'utf8',
      );
      const { handlers } = registerHandlers({
        ask: async () => ({
          answers: [{ id: 'vitepress-i18n', selected: ['确认切换'] }],
        }),
      });
      const result = await handlers[1]?.(invocation('zh,en'));
      expect(result?.kind).toBe('success');
      expect(result?.text).toContain('locales 未改动');
      const config = await readFile(configPath, 'utf8');
      expect(config).toContain("label: '中文'");
      expect(config).not.toContain("'en'");
    });
  });
});
