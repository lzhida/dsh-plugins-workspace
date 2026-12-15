/**
 * dsh-vitepress 配置持久化单测（卡 2）。
 *
 * 覆盖：每工作区独立单元布局、三层合并优先级（工作区 > defaults > 代码
 * 缺省）、缺省全关（knowledge/autoUpdate/enabled 不得默认开启）、原子写与
 * 写后读回、损坏隔离（单单元坏不影响其他工作区）、workspaceId→文件名安全
 * 编码、跨工作区聚合与孤儿标注、probed/askedCreate 首检状态。
 *
 * 临时目录走系统临时目录（os.tmpdir），不污染仓库与家目录。
 */
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  codeDefaults,
  CONFIG_SCHEMA_VERSION,
  DEFAULT_THEME,
  DEFAULT_TOKEN_BUDGET,
  findProjectIndex,
  isEscapingDocsRoot,
  listProjectsByWorkspace,
  listUnitDocuments,
  loadDefaults,
  loadWorkspaceUnit,
  parseSettings,
  parseUnitDocument,
  readUnitDocument,
  resolveConfigDir,
  resolveDefaultsPath,
  resolveDshHomeDir,
  resolveSettings,
  resolveUnitPath,
  resolveUnitsDir,
  updateWorkspaceUnit,
  workspaceUnitFileName,
  writeUnitDocument,
  type VitePressProject,
  type WorkspaceUnitDocument,
} from './store.ts';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-store-'));
  tempDirs.push(dir);
  return dir;
}

/** 收集告警而不是打到测试输出里。 */
function collector(): { messages: string[]; warn: (m: string) => void } {
  const messages: string[] = [];
  return { messages, warn: (m: string) => messages.push(m) };
}

const SAMPLE_PROJECT: VitePressProject = {
  root: 'E:\\work\\site',
  docsRoot: 'docs',
  mode: 'dev',
};

afterEach(async () => {
  vi.restoreAllMocks();
  // 清理临时目录：这里显式逐个删除自己创建的目录（非递归通配），
  // 避免任何「按模式删除」的误伤风险。
  const { rm } = await import('node:fs/promises');
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('dsh-vitepress store', () => {
  it('DSH_HOME 优先于默认家目录且拼出插件配置目录', () => {
    const home = resolve('tmp', 'dsh-home-case');
    expect(resolveDshHomeDir({ DSH_HOME: home })).toBe(home);
    expect(resolveConfigDir({ DSH_HOME: home })).toBe(
      join(home, 'plugins', 'dsh-vitepress'),
    );
    // 宿主 0.3.0-rc.2 的 resolveDshHome 恒返回绝对路径：相对 DSH_HOME 按 cwd 解析。
    expect(resolveDshHomeDir({ DSH_HOME: 'relative-home' })).toBe(
      resolve('relative-home'),
    );
    // 空白 DSH_HOME 视为未设置，不解析成当前目录。
    expect(resolveDshHomeDir({ DSH_HOME: '   ' })).not.toBe('   ');
  });

  it('每工作区一个单元文件：路径落在 workspaces/<hash>.json', async () => {
    const configDir = await makeTempDir();
    const id = 'ws-1';
    const path = resolveUnitPath(configDir, id);

    expect(path.startsWith(resolveUnitsDir(configDir))).toBe(true);
    expect(path.endsWith(workspaceUnitFileName(id))).toBe(true);
    expect(resolveDefaultsPath(configDir).endsWith('defaults.json')).toBe(true);
  });

  it('workspaceId 文件名编码对非法字符与超长 id 都安全', () => {
    const nasty = [
      'a/b\\c:d*e?f"g<h>i|j',
      '../escape',
      'x'.repeat(5000),
      '工作区 一号',
    ];
    for (const id of nasty) {
      const fileName = workspaceUnitFileName(id);
      // 定长 64 位十六进制 + .json，必然合法且不超长。
      expect(fileName).toMatch(/^[0-9a-f]{64}\.json$/);
      expect(fileName).toBe(workspaceUnitFileName(id));
    }
    expect(workspaceUnitFileName('a')).not.toBe(workspaceUnitFileName('b'));
  });

  it('isEscapingDocsRoot 拦下中段 .. 与绝对路径（不只顶层 ..）', () => {
    // 合法输入照常放行。
    for (const ok of ['docs', 'website', 'docs/zh', 'a/b/c']) {
      expect(isEscapingDocsRoot(ok)).toBe(false);
    }
    // 顶层与中段 `..`、反斜杠形态、绝对路径全部拦截（V2 评审 MUST-FIX 6）。
    const escaping = [
      '..',
      '../escape',
      'a/../../b',
      'sub/..',
      '..\\escape',
      'docs\\..\\other',
      'C:\\elsewhere',
      '/etc/passwd',
    ];
    for (const bad of escaping) {
      expect(isEscapingDocsRoot(bad)).toBe(true);
    }
  });

  it('代码缺省：所有开关默认关闭、预算 1200、主题 default', () => {
    const defaults = codeDefaults();

    expect(defaults.enabled).toBe(false);
    expect(defaults.autoUpdate.enabled).toBe(false);
    expect(defaults.knowledge).toEqual({
      enabled: false,
      exportEnabled: false,
      tokenBudget: DEFAULT_TOKEN_BUDGET,
    });
    expect(defaults.i18n.enabled).toBe(false);
    expect(defaults.defaultTheme).toBe(DEFAULT_THEME);
    // 每次返回新对象：调用方改坏不影响下一次读取。
    defaults.knowledge.tokenBudget = 1;
    expect(codeDefaults().knowledge.tokenBudget).toBe(DEFAULT_TOKEN_BUDGET);
  });

  it('三层合并优先级：工作区单元 > defaults > 代码缺省', () => {
    const merged = resolveSettings(
      {
        enabled: true,
        knowledge: { enabled: true, exportEnabled: false, tokenBudget: 900 },
      },
      {
        enabled: false,
        knowledge: { enabled: false, exportEnabled: true, tokenBudget: 2000 },
        defaultTheme: 'vt',
      },
    );

    // 工作区单元给出的字段胜出。
    expect(merged.enabled).toBe(true);
    expect(merged.knowledge.enabled).toBe(true);
    expect(merged.knowledge.exportEnabled).toBe(false);
    expect(merged.knowledge.tokenBudget).toBe(900);
    // 单元未给的字段继承 defaults。
    expect(merged.defaultTheme).toBe('vt');
    // 两层都未给的字段落回代码缺省。
    expect(merged.i18n.enabled).toBe(false);
    expect(merged.autoUpdate.enabled).toBe(false);
  });

  it('空单元与空继承层合并出全关缺省（不得默认开启）', () => {
    const merged = resolveSettings({}, {});

    expect(merged.enabled).toBe(false);
    expect(merged.autoUpdate.enabled).toBe(false);
    expect(merged.knowledge.enabled).toBe(false);
    expect(merged.knowledge.exportEnabled).toBe(false);
    expect(merged.i18n.enabled).toBe(false);
  });

  it('autoUpdate 的确认结果与待办按层继承，pending:null 可显式清空', () => {
    const pending = { at: '2026-12-03T00:00:00.000Z', files: ['docs/a.md'] };
    const inherited = resolveSettings(
      {},
      { autoUpdate: { enabled: true, confirmed: true, pending } },
    );

    expect(inherited.autoUpdate).toEqual({
      enabled: true,
      confirmed: true,
      pending,
    });

    // 单元里写 pending: null = 显式清空（不是「没写」），继承层的待办必须被覆盖掉。
    const cleared = resolveSettings(
      { autoUpdate: { pending: null } },
      { autoUpdate: { enabled: true, confirmed: true, pending } },
    );

    expect(cleared.autoUpdate.enabled).toBe(true);
    expect(cleared.autoUpdate.confirmed).toBe(true);
    expect(cleared.autoUpdate.pending ?? null).toBeNull();
  });

  it('autoUpdate 的非法值被丢弃（不把字符串当真值）', () => {
    // 脏配置经 parseSettings 过滤后才进 resolveSettings——这正是读盘的路径。
    const parsed = parseSettings({
      autoUpdate: { enabled: 'on', confirmed: 'yes', pending: { at: 1 } },
    });
    const merged = resolveSettings(parsed, {});

    expect(merged.autoUpdate.enabled).toBe(false);
    expect(merged.autoUpdate.confirmed).toBeUndefined();
    expect(merged.autoUpdate.pending ?? null).toBeNull();
  });

  it('自定义上下文按层叠加：单元字段覆盖 defaults 同名字段', () => {
    const merged = resolveSettings(
      { customContext: { notes: '单元笔记' } },
      { customContext: { notes: '继承笔记', files: ['a.md'] } },
    );

    expect(merged.customContext.notes).toBe('单元笔记');
    expect(merged.customContext.files).toEqual(['a.md']);
  });

  it('单元写入是原子替换且写后可读回', async () => {
    const configDir = await makeTempDir();
    const id = 'ws-atomic';
    const document: WorkspaceUnitDocument = {
      workspaceId: id,
      workspacePath: 'E:\\work',
      projects: [SAMPLE_PROJECT],
    };

    const path = await writeUnitDocument(
      configDir,
      document,
      new Date('2026-12-03T00:00:00Z'),
    );

    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(raw.workspaceId).toBe(id);
    expect(raw.schemaVersion).toBe(CONFIG_SCHEMA_VERSION);
    expect(raw.updatedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(raw.projects).toEqual([SAMPLE_PROJECT]);
    // 临时兄弟文件不残留（writeFileAtomic 的随机后缀文件已被 rename 消费）。
    const entries = await readdir(resolveUnitsDir(configDir));
    expect(entries).toEqual([workspaceUnitFileName(id)]);
  });

  it('读取不存在的单元返回空文档而不抛错', async () => {
    const configDir = await makeTempDir();
    const document = await readUnitDocument(configDir, 'never-written');

    expect(document.workspaceId).toBe('never-written');
    expect(document.projects).toBeUndefined();
  });

  it('损坏 JSON 只影响本工作区，其他工作区仍可读', async () => {
    const configDir = await makeTempDir();
    const good = 'ws-good';
    const bad = 'ws-bad';
    await writeUnitDocument(configDir, {
      workspaceId: good,
      projects: [SAMPLE_PROJECT],
    });
    await mkdir(resolveUnitsDir(configDir), { recursive: true });
    await writeFile(resolveUnitPath(configDir, bad), '{ broken json', 'utf8');

    const { messages, warn } = collector();
    const goodUnit = await loadWorkspaceUnit(configDir, good, warn);
    const badUnit = await loadWorkspaceUnit(configDir, bad, warn);

    expect(goodUnit.projects).toEqual([SAMPLE_PROJECT]);
    expect(badUnit.projects).toEqual([]);
    expect(messages.some((m) => m.includes(bad))).toBe(true);
  });

  it('聚合视图按工作区分组，孤儿单元标注 orphan 但不删除文件', async () => {
    const configDir = await makeTempDir();
    await writeUnitDocument(configDir, {
      workspaceId: 'alive',
      workspacePath: 'E:\\a',
      projects: [SAMPLE_PROJECT],
    });
    await writeUnitDocument(configDir, {
      workspaceId: 'gone',
      workspacePath: 'E:\\g',
      projects: [{ ...SAMPLE_PROJECT, root: 'E:\\g\\site' }],
    });

    const groups = await listProjectsByWorkspace(
      configDir,
      new Set(['alive']),
      () => {},
    );
    const byId = new Map(groups.map((group) => [group.workspaceId, group]));

    expect(byId.get('alive')?.orphan).toBe(false);
    expect(byId.get('gone')?.orphan).toBe(true);
    expect(byId.get('gone')?.projects).toHaveLength(1);
    // 孤儿单元文件保留（不自动删除）。
    const documents = await listUnitDocuments(configDir, () => {});
    expect(documents.map((doc) => doc.workspaceId).sort()).toEqual([
      'alive',
      'gone',
    ]);
  });

  it('单元目录不存在时聚合返回空数组而不抛错', async () => {
    const configDir = await makeTempDir();
    expect(await listUnitDocuments(configDir, () => {})).toEqual([]);
    expect(
      await listProjectsByWorkspace(configDir, undefined, () => {}),
    ).toEqual([]);
  });

  it('defaults.json 缺失或损坏都降级为空继承层', async () => {
    const configDir = await makeTempDir();
    const { messages, warn } = collector();

    expect(await loadDefaults(configDir, warn)).toEqual({});

    await mkdir(configDir, { recursive: true });
    await writeFile(resolveDefaultsPath(configDir), '{ not json', 'utf8');
    expect(await loadDefaults(configDir, warn)).toEqual({});
    expect(messages.length).toBeGreaterThan(0);
  });

  it('defaults.json 生效：工作区单元未给的字段继承共享层', async () => {
    const configDir = await makeTempDir();
    await mkdir(configDir, { recursive: true });
    await writeFile(
      resolveDefaultsPath(configDir),
      JSON.stringify({
        knowledge: { enabled: true, tokenBudget: 3000 },
        defaultTheme: 'vt',
      }),
      'utf8',
    );

    const unit = await loadWorkspaceUnit(configDir, 'ws', () => {});

    expect(unit.knowledge.enabled).toBe(true);
    expect(unit.knowledge.tokenBudget).toBe(3000);
    // 子开关未被 defaults 给出 → 落回代码缺省（关闭）。
    expect(unit.knowledge.exportEnabled).toBe(false);
    expect(unit.defaultTheme).toBe('vt');
  });

  it('写回只固化被修改的字段：缺省继承不被一次写操作冻结', async () => {
    const configDir = await makeTempDir();
    const id = 'ws-inherit';

    // 先只写项目（不碰设置面）。
    await updateWorkspaceUnit(
      configDir,
      id,
      (document) => {
        document.projects = [SAMPLE_PROJECT];
      },
      new Date('2026-12-03T00:00:00Z'),
      () => {},
    );

    // 此时把 defaults 打开知识桥接：若上一次写入把 enabled:false 固化了，
    // 这里就读不到 true。
    await mkdir(configDir, { recursive: true });
    await writeFile(
      resolveDefaultsPath(configDir),
      JSON.stringify({ knowledge: { enabled: true } }),
      'utf8',
    );

    const unit = await loadWorkspaceUnit(configDir, id, () => {});
    expect(unit.knowledge.enabled).toBe(true);
    expect(unit.projects).toEqual([SAMPLE_PROJECT]);
  });

  it('probed 与 askedCreate 首检状态可读写', async () => {
    const configDir = await makeTempDir();
    const id = 'ws-probe';
    const at = '2026-12-03T01:02:03.000Z';

    const unit = await updateWorkspaceUnit(
      configDir,
      id,
      (document) => {
        document.probed = {
          at,
          hasVitepress: true,
          signals: ['dependency:devDependencies', 'structure:docs/.vitepress'],
        };
        document.askedCreate = true;
        document.workspacePath = 'E:\\proj';
      },
      new Date('2026-12-03T01:02:03Z'),
      () => {},
    );

    expect(unit.probed?.at).toBe(at);
    expect(unit.probed?.hasVitepress).toBe(true);
    expect(unit.probed?.signals).toHaveLength(2);
    expect(unit.askedCreate).toBe(true);

    const reloaded = await loadWorkspaceUnit(configDir, id, () => {});
    expect(reloaded.probed).toEqual(unit.probed);
    expect(reloaded.askedCreate).toBe(true);
  });

  it('新工作区的 probed 为 null、askedCreate 为 false', async () => {
    const configDir = await makeTempDir();
    const unit = await loadWorkspaceUnit(configDir, 'fresh', () => {});

    expect(unit.probed).toBeNull();
    expect(unit.askedCreate).toBe(false);
    expect(unit.projects).toEqual([]);
  });

  it('文档结构版本超前时按损坏处理（不猜测未来格式）', () => {
    expect(
      parseUnitDocument(
        { workspaceId: 'x', schemaVersion: CONFIG_SCHEMA_VERSION + 1 },
        'x',
      ),
    ).toBeNull();
  });

  it('项目条目逐条容错：非法条目被丢弃，合法条目保留', () => {
    const document = parseUnitDocument(
      {
        workspaceId: 'x',
        projects: [
          { root: 'E:\\ok', docsRoot: 'docs', mode: 'dev' },
          { root: '', docsRoot: 'docs', mode: 'dev' },
          { root: 'E:\\bad-mode', docsRoot: 'docs', mode: 'serve' },
          { root: 'E:\\ok2', docsRoot: '.', mode: 'preview', port: 5173 },
        ],
      },
      'x',
    );

    expect(document?.projects).toEqual([
      { root: 'E:\\ok', docsRoot: 'docs', mode: 'dev' },
      { root: 'E:\\ok2', docsRoot: '.', mode: 'preview', port: 5173 },
    ]);
  });

  it('parseSettings 只取已知字段并忽略非法值', () => {
    const settings = parseSettings({
      enabled: 'yes',
      defaultTheme: 42,
      knowledge: { enabled: true, tokenBudget: 'lots' },
      i18n: { enabled: true },
      customContext: { notes: 'x', files: ['a.md', 7] },
      unknownField: true,
    });

    expect(settings.enabled).toBeUndefined();
    expect(settings.defaultTheme).toBeUndefined();
    expect(settings.knowledge).toEqual({ enabled: true });
    expect(settings.i18n).toEqual({ enabled: true });
    expect(settings.customContext).toEqual({ notes: 'x', files: ['a.md'] });
    expect(Object.keys(settings)).not.toContain('unknownField');
  });

  it('同 root 定位：只按原样字符串匹配，不做路径归一', () => {
    const projects: VitePressProject[] = [
      { root: 'E:\\a', docsRoot: 'docs', mode: 'dev' },
      { root: 'E:\\b', docsRoot: 'docs', mode: 'dev' },
    ];

    expect(findProjectIndex(projects, 'E:\\b')).toBe(1);
    expect(findProjectIndex(projects, 'e:\\b')).toBe(-1);
    expect(findProjectIndex(projects, 'E:\\c')).toBe(-1);
  });
});
