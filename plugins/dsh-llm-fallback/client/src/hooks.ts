/**
 * 配置卡的自定义 hooks：locale 联动与模型目录加载。
 *
 * @module dsh-llm-fallback/client/hooks
 */

import * as React from 'react';
import type {
  CatalogGroup,
  LocaleFace,
  ModelCatalogResponse,
  RemoteFace,
} from './types.ts';

/**
 * 语言联动：订阅 locale 快照（LocaleFace 的 getSnapshot/subscribe 契约），
 * revision 变化（切换语言 / 字典注册）时 bump 本地计数强制重渲染，让本卡
 * 文案立即跟随 设置 → 通用 → 语言 的当前选择。
 *
 * locale 服务缺失（组合未含 dsh-client-locale）时跳过订阅——静态英文回退
 * 路径无需联动。返回的 tick 值仅用于触发重渲染，无语义。
 */
export function useLocaleTick(locale: LocaleFace | undefined): number {
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    if (
      !locale ||
      typeof locale.subscribe !== 'function' ||
      typeof locale.getSnapshot !== 'function'
    ) {
      return undefined;
    }
    let last = locale.getSnapshot().revision;
    return locale.subscribe(() => {
      const next = locale.getSnapshot().revision;
      if (next === last) return;
      last = next;
      setTick((n) => n + 1);
    });
  }, [locale]);
  return tick;
}

/**
 * 模型目录加载状态机。
 *
 * `ready` 态额外携带 `unverified`：目录查询**失败**的 provider id 集
 * （宿主 buildModelCatalog 把 listModels 抛错的 provider 隔离进 failures
 * 而非 groups）。这些 provider 的队列条目无法验证是否存在，失效判定
 * （stale 标记）必须跳过它们，避免 provider 瞬时故障把健康条目误标。
 */
export type CatalogState =
  | { status: 'idle'; groups: CatalogGroup[] }
  | { status: 'loading'; groups: CatalogGroup[] }
  | {
      status: 'ready';
      groups: CatalogGroup[];
      unverified: ReadonlySet<string>;
    }
  | { status: 'error'; groups: CatalogGroup[] };

/**
 * 模型目录加载：挂载后从宿主拉取已配置 provider 的模型目录（按 provider
 * 分组）；失败可 retry 重拉。
 *
 * 目录源两级（0.3.0-rc.2 起宿主把模型目录迁到 `models` Remote 命名空间）：
 *   ① `remote.models.catalog()`——当前宿主面；
 *   ② `remote.session.modelCatalog()`——0.2.x legacy 面（保留兼容）。
 * 两级都取不到才落 error 态。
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
          setCat({
            status: 'ready',
            groups: response.value?.groups ?? [],
            unverified: new Set(
              (response.value?.failures ?? []).map((f) => f.id),
            ),
          });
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

/**
 * 运行时状态快照(插件宿主 HTTP 路由 /dsh-llm-fallback/status 的返回体)。
 * 数据仅本机回环可读,统计含今日计数、最近切换、冷却中候选、路由组配置
 * 快照与会话粘性路由记录。
 */
export type RuntimeStatus = {
  day: string;
  totals: {
    attempts: number;
    failures: number;
    cooldownMarks: number;
    switches: number;
  };
  candidates: Array<{
    route: string;
    attempts: number;
    failures: number;
    cooldownMarks: number;
    switches: number;
  }>;
  recent: Array<{
    at: number;
    from: string;
    to: string;
    reason: string;
    sessionId?: string;
  }>;
  /** 当前冷却中的 route(provider/model),source 为冷却决策来源。 */
  cooldowns: Array<{
    route: string;
    untilMs: number;
    source?:
      'reported-reset' | 'quota-window' | 'retry-after' | 'breaker' | 'default';
  }>;
  /** 路由组配置快照(成员含 maxTokens 覆盖与实时冷却标记)。 */
  groups: Array<{
    name: string;
    provider: string;
    model: string;
    displayName: string;
    description?: string;
    members: Array<{
      provider: string;
      model: string;
      reasoningEffort?: string;
      maxTokens?: number;
      cooling: boolean;
    }>;
  }>;
  /** 会话 → 最近实际服务成员(粘性路由,seq=累计组内切换成功数)。 */
  groupRoutes: Array<{
    sessionId: string;
    group: string;
    member: string;
    at: number;
    switches: number;
  }>;
  sessions: Array<{ sessionId: string; route: string; switched: boolean }>;
  guardExpectedCount: number;
};

export type RuntimeStatusState =
  | { status: 'loading' }
  | { status: 'ready'; value: RuntimeStatus }
  | { status: 'error' };

/**
 * 运行时状态加载:挂载与定期轮询插件宿主的 /status 路由。失败静默置
 * error 态(面板直接不渲染,不影响配置卡其余功能);intervalMs<=0 时不轮询。
 */
export function useRuntimeStatus(
  path = '/dsh-llm-fallback/status',
  intervalMs = 30_000,
): { state: RuntimeStatusState; reload: () => void } {
  const [state, setState] = React.useState<RuntimeStatusState>({
    status: 'loading',
  });

  const load = React.useCallback((): void => {
    fetch(path)
      .then(async (res) => {
        const body = (await res.json()) as {
          ok: boolean;
          value?: RuntimeStatus;
        };
        if (res.ok && body.ok && body.value) {
          setState({ status: 'ready', value: body.value });
        } else {
          setState({ status: 'error' });
        }
      })
      .catch(() => {
        setState({ status: 'error' });
      });
  }, [path]);

  React.useEffect(() => {
    load();
    if (!(intervalMs > 0)) return undefined;
    const timer = setInterval(load, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [load, intervalMs]);

  return { state, reload: load };
}
