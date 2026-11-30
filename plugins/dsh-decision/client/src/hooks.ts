/**
 * 设置页自定义 hooks：宿主模型目录加载（兜底模型下拉的数据源）。
 *
 * 照抄 llm-fallback hooks.ts 的 useModelCatalog（同仓先例）：挂载后从
 * remote.session.modelCatalog() 拉取宿主已配置 provider 的模型目录（按
 * provider 分组）；失败进入 error 态并保留上一次的结果，可 retry 重拉。
 *
 * @module dsh-decision/client/hooks
 */

import * as React from 'react';
import type { CatalogGroup, RemoteSessionFace } from './types.ts';

/** 模型目录加载状态机（groups 在 loading/error 态保留上一次结果）。 */
export type CatalogState =
  | { status: 'idle'; groups: CatalogGroup[] }
  | { status: 'loading'; groups: CatalogGroup[] }
  | { status: 'ready'; groups: CatalogGroup[] }
  | { status: 'error'; groups: CatalogGroup[] };

/**
 * 模型目录加载：挂载后拉取宿主模型目录；失败可 retry。
 * session 缺失（如组合未含 remote.session 服务）时保持 idle，不报错。
 */
export function useModelCatalog(session: RemoteSessionFace | undefined): {
  cat: CatalogState;
  reload: () => void;
} {
  const [cat, setCat] = React.useState<CatalogState>({
    status: 'idle',
    groups: [],
  });

  const load = React.useCallback((): void => {
    if (!session || typeof session.modelCatalog !== 'function') {
      setCat((prev) => ({ status: 'error', groups: prev.groups }));
      return;
    }
    setCat((prev) => ({ status: 'loading', groups: prev.groups }));
    Promise.resolve()
      .then(() => session.modelCatalog())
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
  }, [session]);

  React.useEffect(() => {
    if (cat.status === 'idle') load();
    return undefined;
  }, [cat.status, load]);

  return { cat, reload: load };
}
