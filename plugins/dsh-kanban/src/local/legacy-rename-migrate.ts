/**
 * 改名迁移层：把旧包名 @zhidal/dsh-taskboard 落盘的数据迁移到新包名
 * @zhidal/dsh-kanban 的文件名。
 *
 * 迁移语义（与系列卡片约定一致）：
 * - 旧名存在且新名不存在 → 改名；
 * - 新名已存在 → 两者都不动（防覆盖：绝不吞掉旧数据，也绝不覆盖新数据）；
 * - 旧名不存在 → 无动作；
 * - 幂等：重复启动不报错、不重复动作；
 * - 失败（文件被占用、权限不足等）只告警，不阻断宿主启动。
 *
 * 分两层：
 * 1. DSH_HOME 层的引导文件（storage 位置配置 + 外部同步配置）。必须先于
 *    storage 目录解析执行——旧引导文件里记着用户自定义的数据目录，先改名
 *    才能让新代码读到同一份配置，否则会静默回落到默认目录（用户以为台账丢了）。
 * 2. 数据目录内的台账 / 模板 / 附件目录。在 storage 目录解析之后、任何首读
 *    之前执行。
 *
 * 附件目录整体改名即安全：附件按内容哈希命名（`<sha256>.<ext>`），目录名
 * 与实体无耦合；台账 JSON 内嵌的 Markdown 附件链接需要同步改写前缀，
 * 否则旧附件 404——该前缀由系统生成，凡文本中出现即一律改写（含用户手写
 * 的同前缀旧链，改活反而是好事），不含该前缀的文本一律不碰。
 *
 * 全模块的失败语义统一：只告警、不阻断宿主启动（写盘用 temp+rename 原子
 * 覆盖，避免中途崩溃留下半个台账）。
 */
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { ROUTE_PREFIX } from '../shared/api.ts';

/** 改名前的台账文件名。 */
export const LEGACY_LEDGER_FILE = 'dsh-taskboard.json';

/** 改名前的任务模板文件名。 */
export const LEGACY_TEMPLATES_FILE = 'dsh-taskboard-templates.json';

/** 改名前的附件目录名。 */
export const LEGACY_ASSETS_DIR = 'dsh-taskboard-assets';

/** 改名前的 storage 位置引导文件名（位于 DSH_HOME）。 */
export const LEGACY_STORAGE_CONFIG_FILE = 'dsh-taskboard-storage.json';

/** 改名前的外部同步配置文件名（位于 DSH_HOME）。 */
export const LEGACY_EXTERNAL_CONFIG_FILE = 'dsh-taskboard-external.json';

/** 改名前的附件路由前缀（台账 / 模板 JSON 内嵌）。 */
export const LEGACY_ASSET_URL_PREFIX = '/dsh-taskboard/assets/';

/** 改名后的附件路由前缀。 */
export const CURRENT_ASSET_URL_PREFIX = `${ROUTE_PREFIX}/assets/`;

/** 一次改名动作的结果。 */
export type LegacyRenameAction = 'renamed' | 'skipped' | 'absent' | 'failed';

/** 一次改名动作的明细。 */
export interface LegacyRenameOutcome {
  /** renamed=已改名；skipped=新名已存在（两者都保留）；absent=旧名不存在；failed=改名失败。 */
  action: LegacyRenameAction;
  /** 旧名绝对路径。 */
  legacyPath: string;
  /** 新名绝对路径。 */
  currentPath: string;
}

/** 单个改名的参数。 */
export interface LegacyRenameOptions {
  /** 落盘目录。 */
  directory: string;
  /** 旧文件名。 */
  legacy: string;
  /** 新文件名。 */
  current: string;
}

/**
 * 改名单个落盘文件/目录。
 *
 * 只有「旧存在且新不存在」才动手；新已存在时两者都保留并告警——这是防覆盖
 * 的核心：迁移层永远不吞数据，也不覆盖用户已有数据。
 */
export function renameLegacyEntry(
  options: LegacyRenameOptions,
): LegacyRenameOutcome {
  const legacyPath = join(options.directory, options.legacy);
  const currentPath = join(options.directory, options.current);
  if (!existsSync(legacyPath)) {
    return { action: 'absent', legacyPath, currentPath };
  }
  if (existsSync(currentPath)) {
    console.warn(
      `[dsh-kanban] 旧数据未迁移（新名已存在，两边都保留）: ${legacyPath} → ${currentPath}`,
    );
    return { action: 'skipped', legacyPath, currentPath };
  }
  try {
    renameSync(legacyPath, currentPath);
  } catch (error) {
    console.warn(
      `[dsh-kanban] 旧数据改名失败（已跳过，不阻断启动）: ${legacyPath} → ${currentPath}`,
      error,
    );
    return { action: 'failed', legacyPath, currentPath };
  }
  console.warn(`[dsh-kanban] 旧数据已改名: ${legacyPath} → ${currentPath}`);
  return { action: 'renamed', legacyPath, currentPath };
}

/**
 * 原子写盘：先写同目录临时文件，再 rename 覆盖目标。
 *
 * 迁移层改的是用户台账，中途崩溃留下半个文件比不改更糟——所以走 temp+rename，
 * 与 store 惯用的写盘口径一致。
 */
function writeFileAtomic(file: string, content: string): void {
  const temp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    try {
      if (existsSync(temp)) rmSync(temp, { force: true });
    } catch {
      // 临时文件清理失败不掩盖原始错误
    }
    throw error;
  }
}

/**
 * 改写 JSON 文件内嵌的旧附件链接前缀。
 *
 * 口径（如实说明，不夸大）：凡文本中出现 `/dsh-taskboard/assets/` 的，一律改写
 * 为新前缀——包括用户在卡片正文/评论里手写的同前缀文本（那是失效旧链，改活
 * 反而是好事）；不含该前缀的文本一律不碰。
 *
 * 失败（文件被占用、权限不足、磁盘满）只告警并返回 false，绝不阻断宿主启动：
 * 迁移层的存在意义是「尽力而为地搬家」，不是「卡住插件」。
 */
export function rewriteLegacyAssetUrls(file: string): boolean {
  if (!existsSync(file)) return false;
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    console.warn(
      `[dsh-kanban] 旧附件链接前缀改写失败（已跳过，不阻断启动）: ${file}`,
      error,
    );
    return false;
  }
  if (!raw.includes(LEGACY_ASSET_URL_PREFIX)) return false;
  try {
    writeFileAtomic(
      file,
      raw.split(LEGACY_ASSET_URL_PREFIX).join(CURRENT_ASSET_URL_PREFIX),
    );
  } catch (error) {
    console.warn(
      `[dsh-kanban] 旧附件链接前缀改写失败（已跳过，不阻断启动）: ${file}`,
      error,
    );
    return false;
  }
  console.warn(`[dsh-kanban] 已改写旧附件链接前缀: ${file}`);
  return true;
}

/** DSH_HOME 层引导文件的迁移参数。 */
export interface LegacyHomeFilesOptions {
  /** DSH_HOME 目录。 */
  homeDirectory: string;
  /** 新 storage 位置引导文件名。 */
  storageConfigName: string;
  /** 新外部同步配置文件名。 */
  externalConfigName: string;
}

/**
 * 迁移 DSH_HOME 层的引导文件。
 *
 * 必须在 storage 目录解析之前调用：旧 storage 引导文件里记着用户自定义的
 * 数据目录，先改名，新代码才能读到同一份配置。
 */
export function migrateLegacyHomeFiles(
  options: LegacyHomeFilesOptions,
): LegacyRenameOutcome[] {
  return [
    renameLegacyEntry({
      directory: options.homeDirectory,
      legacy: LEGACY_STORAGE_CONFIG_FILE,
      current: options.storageConfigName,
    }),
    renameLegacyEntry({
      directory: options.homeDirectory,
      legacy: LEGACY_EXTERNAL_CONFIG_FILE,
      current: options.externalConfigName,
    }),
  ];
}

/** 数据目录内文件的迁移参数。 */
export interface LegacyDataFilesOptions {
  /** 已解析的数据目录。 */
  dataDirectory: string;
  /** 新台账文件名。 */
  ledgerName: string;
  /** 新模板文件名。 */
  templatesName: string;
  /** 新附件目录名。 */
  assetsName: string;
}

/**
 * 迁移数据目录内的台账 / 模板 / 附件目录，并改写内嵌的旧附件链接前缀。
 *
 * 必须在 storage 目录解析之后、任何首读之前调用：台账里的附件链接前缀要赶在
 * store 读盘之前改掉，否则旧链接会随台账回写再次落盘。
 *
 * 附件链接前缀的改写只在「本目录存在旧数据」时执行——全新安装没有旧数据，
 * 不该为了一个永远不匹配的字符串去同步读一遍整个台账。
 */
export function migrateLegacyDataFiles(
  options: LegacyDataFilesOptions,
): LegacyRenameOutcome[] {
  const outcomes = [
    renameLegacyEntry({
      directory: options.dataDirectory,
      legacy: LEGACY_LEDGER_FILE,
      current: options.ledgerName,
    }),
    renameLegacyEntry({
      directory: options.dataDirectory,
      legacy: LEGACY_TEMPLATES_FILE,
      current: options.templatesName,
    }),
    renameLegacyEntry({
      directory: options.dataDirectory,
      legacy: LEGACY_ASSETS_DIR,
      current: options.assetsName,
    }),
  ];
  const legacyPresent = outcomes.some((outcome) => outcome.action !== 'absent');
  if (legacyPresent) {
    rewriteLegacyAssetUrls(join(options.dataDirectory, options.ledgerName));
    rewriteLegacyAssetUrls(join(options.dataDirectory, options.templatesName));
  }
  return outcomes;
}
