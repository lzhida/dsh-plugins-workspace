/** data-relocate: 只搬本插件自有文件的归位搬迁层。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PLUGIN_HOME_SEGMENTS,
  relocateRootDataFiles,
  relocateRootHomeFiles,
} from './data-relocate.ts';

describe('dsh-kanban data-relocate', () => {
  let home: string;
  const pluginSegments = PLUGIN_HOME_SEGMENTS;
  const pluginHome = (): string => join(home, pluginSegments);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dsh-kanban-relocate-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('根部无自有文件时静默跳过，不搬任何文件', () => {
    relocateRootHomeFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      storageConfigName: 'dsh-kanban-storage.json',
      externalConfigName: 'dsh-kanban-external.json',
    });
    relocateRootDataFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      dataDirectory: pluginHome(),
      ledgerName: 'dsh-kanban.json',
      templatesName: 'dsh-kanban-templates.json',
      assetsName: 'dsh-kanban-assets',
    });
    expect(existsSync(join(pluginHome(), 'dsh-kanban-storage.json'))).toBe(
      false,
    );
    expect(existsSync(join(pluginHome(), 'dsh-kanban.json'))).toBe(false);
  });

  it('搬根部引导文件进插件目录，源文件消失', () => {
    writeFileSync(
      join(home, 'dsh-kanban-storage.json'),
      JSON.stringify({ schemaVersion: 1, dataDirectory: join(home, 'custom') }),
    );
    writeFileSync(join(home, 'dsh-kanban-external.json'), '{}');
    relocateRootHomeFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      storageConfigName: 'dsh-kanban-storage.json',
      externalConfigName: 'dsh-kanban-external.json',
    });
    expect(existsSync(join(home, 'dsh-kanban-storage.json'))).toBe(false);
    expect(
      JSON.parse(
        readFileSync(join(pluginHome(), 'dsh-kanban-storage.json'), 'utf8'),
      ).dataDirectory,
    ).toBe(join(home, 'custom'));
    expect(existsSync(join(pluginHome(), 'dsh-kanban-external.json'))).toBe(
      true,
    );
  });

  it('引导文件只记录旧默认目录（home 根）时，搬完即删', () => {
    writeFileSync(
      join(home, 'dsh-kanban-storage.json'),
      JSON.stringify({ schemaVersion: 1, dataDirectory: home }),
    );
    relocateRootHomeFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      storageConfigName: 'dsh-kanban-storage.json',
      externalConfigName: 'dsh-kanban-external.json',
    });
    expect(existsSync(join(home, 'dsh-kanban-storage.json'))).toBe(false);
    expect(existsSync(join(pluginHome(), 'dsh-kanban-storage.json'))).toBe(
      false,
    );
  });

  it('引导文件指向 home 根但专属目录已有同名引导时保留两边，不即删不覆盖', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mkdirSync(pluginHome(), { recursive: true });
    writeFileSync(
      join(home, 'dsh-kanban-storage.json'),
      JSON.stringify({ schemaVersion: 1, dataDirectory: home }),
    );
    writeFileSync(
      join(pluginHome(), 'dsh-kanban-storage.json'),
      JSON.stringify({
        schemaVersion: 1,
        dataDirectory: join(home, 'elsewhere'),
      }),
    );
    relocateRootHomeFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      storageConfigName: 'dsh-kanban-storage.json',
      externalConfigName: 'dsh-kanban-external.json',
    });
    expect(
      JSON.parse(readFileSync(join(home, 'dsh-kanban-storage.json'), 'utf8'))
        .dataDirectory,
    ).toBe(home);
    expect(
      JSON.parse(
        readFileSync(join(pluginHome(), 'dsh-kanban-storage.json'), 'utf8'),
      ).dataDirectory,
    ).toBe(join(home, 'elsewhere'));
    expect(console.warn).toHaveBeenCalled();
  });

  it('目标同名已存在时保留两边，源文件不动并告警', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mkdirSync(pluginHome(), { recursive: true });
    writeFileSync(join(home, 'dsh-kanban-external.json'), 'root');
    writeFileSync(join(pluginHome(), 'dsh-kanban-external.json'), 'target');
    relocateRootHomeFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      storageConfigName: 'dsh-kanban-storage.json',
      externalConfigName: 'dsh-kanban-external.json',
    });
    expect(readFileSync(join(home, 'dsh-kanban-external.json'), 'utf8')).toBe(
      'root',
    );
    expect(
      readFileSync(join(pluginHome(), 'dsh-kanban-external.json'), 'utf8'),
    ).toBe('target');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('数据目录解析为插件目录时，台账/模板/附件目录一并搬入', () => {
    mkdirSync(pluginHome(), { recursive: true });
    writeFileSync(join(home, 'dsh-kanban.json'), '{"tasks":[]}');
    writeFileSync(join(home, 'dsh-kanban-templates.json'), '[]');
    mkdirSync(join(home, 'dsh-kanban-assets'));
    writeFileSync(join(home, 'dsh-kanban-assets', 'hash-a.png'), 'a');
    relocateRootDataFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      dataDirectory: pluginHome(),
      ledgerName: 'dsh-kanban.json',
      templatesName: 'dsh-kanban-templates.json',
      assetsName: 'dsh-kanban-assets',
    });
    expect(existsSync(join(home, 'dsh-kanban.json'))).toBe(false);
    expect(readFileSync(join(pluginHome(), 'dsh-kanban.json'), 'utf8')).toBe(
      '{"tasks":[]}',
    );
    expect(
      readFileSync(join(pluginHome(), 'dsh-kanban-templates.json'), 'utf8'),
    ).toBe('[]');
    expect(
      readFileSync(
        join(pluginHome(), 'dsh-kanban-assets', 'hash-a.png'),
        'utf8',
      ),
    ).toBe('a');
  });

  it('数据目录是用户自定义目录时不搬任何文件', () => {
    const custom = join(home, 'custom-data');
    mkdirSync(custom, { recursive: true });
    writeFileSync(join(home, 'dsh-kanban.json'), 'root-ledger');
    relocateRootDataFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      dataDirectory: custom,
      ledgerName: 'dsh-kanban.json',
      templatesName: 'dsh-kanban-templates.json',
      assetsName: 'dsh-kanban-assets',
    });
    expect(readFileSync(join(home, 'dsh-kanban.json'), 'utf8')).toBe(
      'root-ledger',
    );
    expect(existsSync(join(custom, 'dsh-kanban.json'))).toBe(false);
  });

  it('插件目录内已存在同名台账时保留两边，不覆盖并告警', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mkdirSync(pluginHome(), { recursive: true });
    writeFileSync(join(home, 'dsh-kanban.json'), 'root');
    writeFileSync(join(pluginHome(), 'dsh-kanban.json'), 'target');
    relocateRootDataFiles({
      homeDirectory: home,
      pluginDirectoryName: pluginSegments,
      dataDirectory: pluginHome(),
      ledgerName: 'dsh-kanban.json',
      templatesName: 'dsh-kanban-templates.json',
      assetsName: 'dsh-kanban-assets',
    });
    expect(readFileSync(join(home, 'dsh-kanban.json'), 'utf8')).toBe('root');
    expect(readFileSync(join(pluginHome(), 'dsh-kanban.json'), 'utf8')).toBe(
      'target',
    );
    expect(warnSpy).toHaveBeenCalled();
  });
});
