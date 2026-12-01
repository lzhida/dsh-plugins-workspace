/**
 * One-time relocation of this plugin's own root-level data files into the
 * plugin-private directory under DSH_HOME (`~/.dsh/plugins/dsh-kanban/`).
 *
 * Scope discipline (deliberately narrower than the removed rename-migration
 * layer): ONLY files this plugin itself owns — the `dsh-kanban`-prefixed
 * names — ever move. Legacy upstream files (`dsh-taskboard*`) are never
 * read, renamed or rewritten, so the upstream plugin and this fork can live
 * side by side on the same DSH_HOME with zero shared state.
 *
 * Failure semantics follow the house style: every step is best-effort,
 * a target that already exists is kept alongside its source (no overwrite),
 * and any error only logs a warning — startup must never be blocked by
 * a relocation that could not run.
 *
 * @module dsh-kanban/local/data-relocate
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

/** Plugin-private directory under DSH_HOME (relative segments): `~/.dsh/plugins/dsh-kanban/`. */
export const PLUGIN_HOME_SEGMENTS = join('plugins', 'dsh-kanban');

/** Storage-boot config payload (schema v1, as written by StorageCoordinator). */
interface StorageBootConfig {
  schemaVersion?: unknown;
  dataDirectory?: unknown;
}

function normalized(path: string): string {
  const value = resolve(path.trim());
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

/** Best-effort move of one file or directory tree; false when it failed. */
function relocateEntry(source: string, target: string): boolean {
  try {
    renameSync(source, target);
    return true;
  } catch (error) {
    console.warn(
      `[dsh-kanban] could not relocate ${source} → ${target}:`,
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
}

/** Reads `dataDirectory` from a boot config; undefined when unusable. */
function readBootDirectory(file: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StorageBootConfig;
    if (
      typeof parsed.dataDirectory === 'string' &&
      isAbsolute(parsed.dataDirectory)
    )
      return parsed.dataDirectory;
  } catch {
    /* unreadable config: treat as unpinned */
  }
  return undefined;
}

export interface RelocateRootHomeFilesOptions {
  homeDirectory: string;
  pluginDirectoryName: string;
  storageConfigName: string;
  externalConfigName: string;
}

/**
 * Phase A (before StorageCoordinator is constructed): move the root-level
 * boot/config files into the plugin-private directory so the coordinator
 * reads them from the new location. A boot config that merely records the
 * OLD default location (the home root itself) carries no information under
 * the new default and is dropped after the move.
 */
export function relocateRootHomeFiles(
  options: RelocateRootHomeFilesOptions,
): void {
  const pluginHome = join(options.homeDirectory, options.pluginDirectoryName);
  try {
    mkdirSync(pluginHome, { recursive: true });
  } catch (error) {
    console.warn(
      `[dsh-kanban] could not create ${pluginHome}:`,
      error instanceof Error ? error.message : String(error),
    );
    return;
  }
  const configFiles: ReadonlyArray<{ name: string; pinsOldDefault?: boolean }> =
    [
      { name: options.storageConfigName, pinsOldDefault: true },
      { name: options.externalConfigName },
    ];
  for (const { name, pinsOldDefault } of configFiles) {
    const source = join(options.homeDirectory, name);
    const target = join(pluginHome, name);
    if (!existsSync(source)) continue;
    if (existsSync(target)) {
      console.warn(
        `[dsh-kanban] relocation skipped, target already exists: ${target}`,
      );
      continue;
    }
    if (pinsOldDefault === true) {
      const recorded = readBootDirectory(source);
      if (
        recorded !== undefined &&
        normalized(recorded) === normalized(options.homeDirectory)
      ) {
        // The config only pins the old default location; drop it after the
        // move so the new default takes over cleanly.
        if (relocateEntry(source, target)) {
          try {
            rmSync(target, { force: true });
          } catch {
            /* best effort */
          }
        }
        continue;
      }
    }
    relocateEntry(source, target);
  }
}

export interface RelocateRootDataFilesOptions {
  homeDirectory: string;
  pluginDirectoryName: string;
  dataDirectory: string;
  ledgerName: string;
  templatesName: string;
  assetsName: string;
}

/**
 * Phase B (after the storage directory is resolved, before the first read):
 * move the plugin's own data files from the OLD default location (the home
 * root) into the resolved directory. Skipped entirely when the resolved
 * directory is a user-configured custom location — the root files then stay
 * untouched rather than shadowing a live custom store.
 */
export function relocateRootDataFiles(
  options: RelocateRootDataFilesOptions,
): void {
  const pluginHome = join(options.homeDirectory, options.pluginDirectoryName);
  const resolved = resolve(options.dataDirectory);
  const rel = relative(resolve(pluginHome), resolved);
  const insidePluginHome =
    rel.length === 0 || (!rel.startsWith('..') && !isAbsolute(rel));
  if (!insidePluginHome) return;
  try {
    mkdirSync(resolved, { recursive: true });
  } catch (error) {
    console.warn(
      `[dsh-kanban] could not create ${resolved}:`,
      error instanceof Error ? error.message : String(error),
    );
    return;
  }
  for (const entryName of [
    options.ledgerName,
    options.templatesName,
    options.assetsName,
  ]) {
    const source = join(options.homeDirectory, entryName);
    const target = join(resolved, entryName);
    if (!existsSync(source)) continue;
    if (existsSync(target)) {
      console.warn(
        `[dsh-kanban] relocation skipped, target already exists: ${target}`,
      );
      continue;
    }
    relocateEntry(source, target);
  }
}
