/**
 * 改名迁移层（@zhidal/dsh-taskboard → @zhidal/dsh-kanban）的契约测试。
 *
 * 覆盖迁移语义的五条硬约束：旧存在且新不存在才改名、新已存在则两边都保留
 * （防覆盖）、旧不存在则无动作、重复执行幂等、附件链接前缀随台账一并改写
 * （旧附件不 404），以及 DSH_HOME 引导文件与数据目录文件两层迁移的分工。
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dshHomePath } from '../host/sdk.ts';
import {
  CURRENT_ASSET_URL_PREFIX,
  LEGACY_ASSETS_DIR,
  LEGACY_ASSET_URL_PREFIX,
  LEGACY_EXTERNAL_CONFIG_FILE,
  LEGACY_LEDGER_FILE,
  LEGACY_STORAGE_CONFIG_FILE,
  LEGACY_TEMPLATES_FILE,
  migrateLegacyDataFiles,
  migrateLegacyHomeFiles,
  renameLegacyEntry,
  rewriteLegacyAssetUrls,
} from './legacy-rename-migrate.ts';

/** 新包名下的落盘文件名。 */
const LEDGER = 'dsh-kanban.json';
const TEMPLATES = 'dsh-kanban-templates.json';
const ASSETS = 'dsh-kanban-assets';
const STORAGE_CONFIG = 'dsh-kanban-storage.json';
const EXTERNAL_CONFIG = 'dsh-kanban-external.json';

/** 每个用例一个独立临时目录。 */
let workspace = '';

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'dsh-kanban-rename-'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dsh-kanban 改名迁移层', () => {
  it('旧文件存在且新名不存在：改名并保留内容', () => {
    writeFileSync(join(workspace, LEGACY_LEDGER_FILE), '{"tasks":[]}', 'utf8');

    const outcome = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: LEDGER,
    });

    expect(outcome.action).toBe('renamed');
    expect(existsSync(join(workspace, LEGACY_LEDGER_FILE))).toBe(false);
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toBe('{"tasks":[]}');
  });

  it('新名已存在：两个文件都保留，旧文件不被覆盖也不被删除', () => {
    writeFileSync(
      join(workspace, LEGACY_LEDGER_FILE),
      '{"legacy":true}',
      'utf8',
    );
    writeFileSync(join(workspace, LEDGER), '{"current":true}', 'utf8');

    const outcome = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: LEDGER,
    });

    expect(outcome.action).toBe('skipped');
    expect(existsSync(join(workspace, LEGACY_LEDGER_FILE))).toBe(true);
    expect(existsSync(join(workspace, LEDGER))).toBe(true);
    expect(readFileSync(join(workspace, LEGACY_LEDGER_FILE), 'utf8')).toBe(
      '{"legacy":true}',
    );
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toBe(
      '{"current":true}',
    );
  });

  it('旧名不存在：无动作，且不凭空创建新文件', () => {
    const outcome = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: LEDGER,
    });

    expect(outcome.action).toBe('absent');
    expect(existsSync(join(workspace, LEDGER))).toBe(false);
  });

  it('附件目录整体改名：目录内容随之迁移', () => {
    mkdirSync(join(workspace, LEGACY_ASSETS_DIR));
    writeFileSync(join(workspace, LEGACY_ASSETS_DIR, 'abc.png'), 'png', 'utf8');

    const outcome = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_ASSETS_DIR,
      current: ASSETS,
    });

    expect(outcome.action).toBe('renamed');
    expect(existsSync(join(workspace, ASSETS, 'abc.png'))).toBe(true);
  });

  it('重复执行幂等：第二次迁移不丢数据也不报错', () => {
    writeFileSync(join(workspace, LEGACY_LEDGER_FILE), '{"tasks":[]}', 'utf8');

    const first = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: LEDGER,
    });
    const second = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: LEDGER,
    });

    expect(first.action).toBe('renamed');
    expect(second.action).toBe('absent');
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toBe('{"tasks":[]}');
  });

  it('附件链接前缀随台账改写：旧附件不 404，用户自写路径不动', () => {
    const ledger = JSON.stringify({
      tasks: [
        {
          description: `![图](${LEGACY_ASSET_URL_PREFIX}abc.png) 见 /dsh-taskboard/state 面板`,
        },
      ],
    });
    writeFileSync(join(workspace, LEDGER), ledger, 'utf8');

    expect(rewriteLegacyAssetUrls(join(workspace, LEDGER))).toBe(true);

    const rewritten = readFileSync(join(workspace, LEDGER), 'utf8');
    expect(rewritten).toContain(`${CURRENT_ASSET_URL_PREFIX}abc.png`);
    expect(rewritten).not.toContain(LEGACY_ASSET_URL_PREFIX);
    // 用户自己写的面板路径属于用户数据，不在改写范围内。
    expect(rewritten).toContain('/dsh-taskboard/state');
  });

  it('台账内没有旧前缀时不做无谓写盘', () => {
    const ledger = JSON.stringify({ tasks: [] });
    writeFileSync(join(workspace, LEDGER), ledger, 'utf8');

    expect(rewriteLegacyAssetUrls(join(workspace, LEDGER))).toBe(false);
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toBe(ledger);
  });

  it('DSH_HOME 引导文件层：storage 位置配置与外部同步配置一并改名', () => {
    writeFileSync(
      join(workspace, LEGACY_STORAGE_CONFIG_FILE),
      '{"schemaVersion":1,"dataDirectory":"/custom/dir"}',
      'utf8',
    );
    writeFileSync(
      join(workspace, LEGACY_EXTERNAL_CONFIG_FILE),
      '{"connections":[]}',
      'utf8',
    );

    const outcomes = migrateLegacyHomeFiles({
      homeDirectory: workspace,
      storageConfigName: STORAGE_CONFIG,
      externalConfigName: EXTERNAL_CONFIG,
    });

    expect(outcomes.map((outcome) => outcome.action)).toEqual([
      'renamed',
      'renamed',
    ]);
    // storage 引导文件里记着用户自定义的数据目录，改名不能丢这个指向。
    expect(readFileSync(join(workspace, STORAGE_CONFIG), 'utf8')).toContain(
      '/custom/dir',
    );
    expect(existsSync(join(workspace, EXTERNAL_CONFIG))).toBe(true);
  });

  it('数据目录层：台账、模板、附件目录三者一起改名并改写链接前缀', () => {
    writeFileSync(
      join(workspace, LEGACY_LEDGER_FILE),
      JSON.stringify({
        tasks: [{ description: `![图](${LEGACY_ASSET_URL_PREFIX}abc.png)` }],
      }),
      'utf8',
    );
    writeFileSync(join(workspace, LEGACY_TEMPLATES_FILE), '[]', 'utf8');
    mkdirSync(join(workspace, LEGACY_ASSETS_DIR));

    const outcomes = migrateLegacyDataFiles({
      dataDirectory: workspace,
      ledgerName: LEDGER,
      templatesName: TEMPLATES,
      assetsName: ASSETS,
    });

    expect(outcomes.map((outcome) => outcome.action)).toEqual([
      'renamed',
      'renamed',
      'renamed',
    ]);
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toContain(
      `${CURRENT_ASSET_URL_PREFIX}abc.png`,
    );
    expect(existsSync(join(workspace, TEMPLATES))).toBe(true);
    expect(existsSync(join(workspace, ASSETS))).toBe(true);
  });

  it('全新安装（无旧数据）：不创建任何文件，也不读台账', () => {
    const outcomes = migrateLegacyDataFiles({
      dataDirectory: workspace,
      ledgerName: LEDGER,
      templatesName: TEMPLATES,
      assetsName: ASSETS,
    });

    expect(outcomes.map((outcome) => outcome.action)).toEqual([
      'absent',
      'absent',
      'absent',
    ]);
    expect(existsSync(join(workspace, LEDGER))).toBe(false);
    expect(existsSync(join(workspace, TEMPLATES))).toBe(false);
    expect(existsSync(join(workspace, ASSETS))).toBe(false);
  });

  it('改名失败（目标目录不存在）：只告警不抛错，旧文件留在原地', () => {
    writeFileSync(join(workspace, LEGACY_LEDGER_FILE), '{"tasks":[]}', 'utf8');

    const outcome = renameLegacyEntry({
      directory: workspace,
      legacy: LEGACY_LEDGER_FILE,
      current: join('missing', 'dir', LEDGER),
    });

    expect(outcome.action).toBe('failed');
    expect(existsSync(join(workspace, LEGACY_LEDGER_FILE))).toBe(true);
  });

  it('附件前缀改写遇读盘失败：只告警不抛错，不阻断启动', () => {
    // 目标是目录 → readFileSync 抛 EISDIR，正是「读不出来」这一类失败。
    const asDirectory = join(workspace, 'ledger-as-dir');
    mkdirSync(asDirectory);

    expect(rewriteLegacyAssetUrls(asDirectory)).toBe(false);
  });

  it('附件前缀改写遇写盘失败（按平台注入只读约束）：只告警不抛错，原内容不变且不留临时文件', () => {
    const ledgerPath = join(workspace, LEDGER);
    const original = JSON.stringify({
      tasks: [{ description: `![图](${LEGACY_ASSET_URL_PREFIX}abc.png)` }],
    });
    writeFileSync(ledgerPath, original, 'utf8');
    // 写盘失败的注入手段因平台而异：
    // - Windows：目标文件只读（0o444）→ writeFileAtomic 的 renameSync 覆盖失败（EPERM）；
    // - POSIX：rename 只检查父目录写权限，文件自身的只读位拦不住覆盖 → 锁父目录，
    //   让 writeFileAtomic 写临时文件一步失败（EACCES）。
    const isWindows = process.platform === 'win32';
    const guard = isWindows ? ledgerPath : workspace;
    chmodSync(guard, isWindows ? 0o444 : 0o555);
    try {
      expect(rewriteLegacyAssetUrls(ledgerPath)).toBe(false);
      expect(readFileSync(ledgerPath, 'utf8')).toBe(original);
      expect(
        readdirSync(workspace).filter((name) => name.endsWith('.tmp')),
      ).toEqual([]);
    } finally {
      chmodSync(guard, isWindows ? 0o666 : 0o755);
    }
  });

  it('新旧台账并存（skipped）时：仍改写新台账里的旧附件前缀', () => {
    writeFileSync(
      join(workspace, LEGACY_LEDGER_FILE),
      '{"legacy":true}',
      'utf8',
    );
    writeFileSync(
      join(workspace, LEDGER),
      JSON.stringify({
        tasks: [{ description: `![图](${LEGACY_ASSET_URL_PREFIX}abc.png)` }],
      }),
      'utf8',
    );

    const outcomes = migrateLegacyDataFiles({
      dataDirectory: workspace,
      ledgerName: LEDGER,
      templatesName: TEMPLATES,
      assetsName: ASSETS,
    });

    expect(outcomes[0].action).toBe('skipped');
    expect(readFileSync(join(workspace, LEDGER), 'utf8')).toContain(
      `${CURRENT_ASSET_URL_PREFIX}abc.png`,
    );
  });

  it('迁移后外部同步配置能被 dshHomePath 读回', () => {
    const previous = process.env.DSH_HOME;
    process.env.DSH_HOME = workspace;
    try {
      writeFileSync(
        join(workspace, LEGACY_EXTERNAL_CONFIG_FILE),
        '{"connections":[]}',
        'utf8',
      );

      migrateLegacyHomeFiles({
        homeDirectory: dshHomePath(),
        storageConfigName: STORAGE_CONFIG,
        externalConfigName: EXTERNAL_CONFIG,
      });

      expect(dshHomePath(EXTERNAL_CONFIG)).toBe(
        join(workspace, EXTERNAL_CONFIG),
      );
      expect(existsSync(dshHomePath(EXTERNAL_CONFIG))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
    }
  });

  it('接入顺序契约：引导文件迁移 < 存储协调器构造 < 数据目录迁移 < 台账构造 < 首读', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../index.ts', import.meta.url)),
      'utf8',
    );
    const at = (needle: string): number => {
      const index = source.indexOf(needle);
      expect(index, `src/index.ts 缺少 ${needle}`).toBeGreaterThan(-1);
      return index;
    };

    const homeMigration = at('migrateLegacyHomeFiles({');
    const coordinator = at('new StorageCoordinator({');
    const dataMigration = at('migrateLegacyDataFiles({');
    const store = at('new TaskStore({');
    const firstRead = at('storage.ready().then(() => store.load())');

    // 顺序错了会出现「台账空了」或「附件 404」的假象：引导文件必须最先迁
    // （否则读不到用户自定义数据目录），数据目录迁移必须在首读之前。
    expect(homeMigration).toBeLessThan(coordinator);
    expect(coordinator).toBeLessThan(dataMigration);
    expect(dataMigration).toBeLessThan(store);
    expect(store).toBeLessThan(firstRead);
  });
});
