/**
 * 设置页自定义 hooks：宿主模型目录加载（兜底模型下拉的数据源）。
 *
 * 照抄 llm-fallback hooks.ts 的 useModelCatalog（同仓先例）：挂载后从
 * 宿主拉取已配置 provider 的模型目录（按 provider 分组）；失败进入
 * error 态并保留上一次的结果，可 retry 重拉。
 *
 * 目录源两级（0.3.0-rc.2 起宿主把模型目录迁到 `models` Remote 命名空间）：
 *   ① `remote.models.catalog()`——当前宿主面；
 *   ② `remote.session.modelCatalog()`——0.2.x legacy 面（保留兼容）。
 * 两级都取不到才落 error 态。
 *
 * @module dsh-decision/client/hooks
 */

import * as React from 'react';
import type {
  CatalogGroup,
  ModelCatalogResponse,
  RemoteFace,
} from './types.ts';

/** 模型目录加载状态机（groups 在 loading/error 态保留上一次结果）。 */
export type CatalogState =
  | { status: 'idle'; groups: CatalogGroup[] }
  | { status: 'loading'; groups: CatalogGroup[] }
  | { status: 'ready'; groups: CatalogGroup[] }
  | { status: 'error'; groups: CatalogGroup[] };

/**
 * 模型目录加载：挂载后拉取宿主模型目录；失败可 retry。
 * remote 缺失（如组合未含 remote 服务）时保持 idle，不报错。
 */
export function useModelCatalog(remote: RemoteFace | undefined): {
  cat: CatalogState;
  reload: () => void;
} {
  const [cat, setCat] = React.useState<CatalogState>({
    status: 'idle',
    groups: [],
  });

  const load = React.useCallback((): void => {
    setCat((prev) => ({ status: 'loading', groups: prev.groups }));
    fetchModelCatalog(remote)
      .then((response) => {
        if (response && response.ok) {
          setCat({ status: 'ready', groups: response.value?.groups ?? [] });
        } else {
          setCat((prev) => ({ status: 'error', groups: prev.groups }));
        }
      })
      .catch(() => {
        setCat((prev) => ({ status: 'error', groups: prev.groups }));
      });
  }, [remote]);

  React.useEffect(() => {
    if (cat.status === 'idle') load();
    return undefined;
  }, [cat.status, load]);

  return { cat, reload: load };
}

/**
 * 两级目录源：① `remote.models.catalog()`（0.3.0-rc.2 当前面）→
 * ② `remote.session.modelCatalog()`（0.2.x legacy 回退级）。
 *
 * ① 抛错或返回非 ok 时继续尝试 ②；两级都不可用时返回 undefined
 * （调用方据此落 error 态）。
 */
export async function fetchModelCatalog(
  remote: RemoteFace | undefined,
): Promise<ModelCatalogResponse | undefined> {
  const models = remote?.models;
  if (models && typeof models.catalog === 'function') {
    try {
      const response = await models.catalog();
      if (response && response.ok) return response;
    } catch {
      // 落到 legacy 级。
    }
  }
  const session = remote?.session;
  if (session && typeof session.modelCatalog === 'function') {
    return session.modelCatalog();
  }
  return undefined;
}
