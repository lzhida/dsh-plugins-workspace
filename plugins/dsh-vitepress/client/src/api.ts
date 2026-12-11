/**
 * 宿主面板 HTTP 接口的客户端封装。
 *
 * 设计要点：
 * - **不 import 宿主包**——client 半区只允许依赖 React 与宿主注入的窄接口，
 *   宿主路由契约用本地类型镜像（见 types.ts），避免把 host 源码拖进浏览器包；
 * - 所有请求带超时（宿主面板可能被用户关掉），超时与「宿主不可达」要能区分，
 *   否则面板只能弹一句「出错了」，用户不知道该重启宿主还是换端口；
 * - **workspaceId 一律走查询串**：宿主对请求体做严格白名单校验，
 *   把 workspaceId 塞进 body 会被判成未知键直接 400。
 *
 * @module dsh-vitepress/client/api
 */

import {
  REQUEST_TIMEOUT_MS,
  SERVE_ENDPOINT,
  SERVE_TIMEOUT_MS,
  SETTINGS_ENDPOINT,
  STATE_ENDPOINT,
  WORKSPACES_ENDPOINT,
} from './constants.ts';
import type {
  PanelMode,
  PanelServeResult,
  PanelSettingsPatch,
  PanelState,
  PanelWorkspacesResponse,
} from './types.ts';

/** 宿主面板返回的错误（带 HTTP 状态码，便于面板区分「400 参数错」与「503 宿主没起服务」）。 */
export class PanelRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'PanelRequestError';
    this.status = status;
  }
}

/** 面板需要区分的几类失败。 */
export type PanelErrorKind = 'timeout' | 'unavailable' | 'rejected' | 'unknown';

/**
 * 把任意异常归类成面板可展示的语义类别。
 *
 * 判定顺序有讲究：先看是不是宿主自己回的错（`PanelRequestError`，带明确状态码），
 * 再看是不是超时，最后才用消息文本兜底——纯文本匹配容易把业务错误
 * （比如「端口被占用」）误判成「宿主不可达」。
 */
export function classifyPanelError(error: unknown): PanelErrorKind {
  if (error instanceof PanelRequestError) {
    if (error.status === 504) return 'timeout';
    if (error.status === 502 || error.status === 503) return 'unavailable';
    return 'rejected';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return 'timeout';
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError')
      return 'timeout';
    const message = error.message.toLowerCase();
    if (
      message.includes('timeout') ||
      message.includes('timed out') ||
      message.includes('abort')
    )
      return 'timeout';
    if (
      message.includes('failed to fetch') ||
      message.includes('networkerror') ||
      message.includes('load failed')
    ) {
      return 'unavailable';
    }
  }
  return 'unknown';
}

/** 读取响应体里的 `{ error }` 字段；宿主出错时固定用这个形状回话。 */
function readErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null) {
    const message = (payload as { error?: unknown }).error;
    if (typeof message === 'string' && message !== '') return message;
  }
  return fallback;
}

/**
 * 发一次 JSON 请求并解析响应。
 *
 * 非 2xx 一律抛 `PanelRequestError`；响应体不是合法 JSON 时退化成纯文本，
 * 因为宿主在极端情况（如反向代理拦截）下可能回 HTML 错误页。
 */
export async function fetchJson<T>(
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { ...init, signal: controller.signal });
    const text = await response.text();
    let payload: unknown = undefined;
    if (text !== '') {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = text;
      }
    }
    if (!response.ok) {
      const message = readErrorMessage(payload, `HTTP ${response.status}`);
      throw new PanelRequestError(message, response.status);
    }
    return payload as T;
  } catch (error) {
    if (error instanceof PanelRequestError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new PanelRequestError('request aborted', 504);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** 组装查询串；跳过空值，避免 `?workspaceId=` 被当成「选了空工作区」。 */
function withQuery(
  path: string,
  query: Record<string, string | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, value);
  }
  const suffix = params.toString();
  return suffix === '' ? path : `${path}?${suffix}`;
}

/** JSON 请求头（宿主统一回 application/json）。 */
const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json',
} as const;

/** 面板用到的全部宿主接口。 */
export interface PanelApi {
  loadWorkspaces(): Promise<PanelWorkspacesResponse>;
  loadState(workspaceId: string): Promise<PanelState>;
  saveSettings(
    workspaceId: string,
    patch: PanelSettingsPatch,
  ): Promise<PanelState>;
  startServe(
    workspaceId: string,
    root: string,
    mode: PanelMode,
    port?: number,
  ): Promise<PanelServeResult>;
  stopServe(workspaceId: string, root: string): Promise<PanelServeResult>;
  serveStatus(workspaceId: string, root: string): Promise<PanelServeResult>;
}

export const panelApi: PanelApi = {
  async loadWorkspaces() {
    return fetchJson<PanelWorkspacesResponse>(
      WORKSPACES_ENDPOINT,
      { method: 'GET', headers: { accept: 'application/json' } },
      REQUEST_TIMEOUT_MS,
    );
  },

  async loadState(workspaceId: string) {
    return fetchJson<PanelState>(
      withQuery(STATE_ENDPOINT, { workspaceId }),
      { method: 'GET', headers: { accept: 'application/json' } },
      REQUEST_TIMEOUT_MS,
    );
  },

  async saveSettings(workspaceId: string, patch: PanelSettingsPatch) {
    return fetchJson<PanelState>(
      withQuery(SETTINGS_ENDPOINT, { workspaceId }),
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(patch) },
      SERVE_TIMEOUT_MS,
    );
  },

  async startServe(
    workspaceId: string,
    root: string,
    mode: PanelMode,
    port?: number,
  ) {
    return fetchJson<PanelServeResult>(
      withQuery(SERVE_ENDPOINT, { workspaceId }),
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          action: 'start',
          root,
          mode,
          ...(port === undefined ? {} : { port }),
        }),
      },
      SERVE_TIMEOUT_MS,
    );
  },

  async stopServe(workspaceId: string, root: string) {
    return fetchJson<PanelServeResult>(
      withQuery(SERVE_ENDPOINT, { workspaceId }),
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ action: 'stop', root }),
      },
      SERVE_TIMEOUT_MS,
    );
  },

  async serveStatus(workspaceId: string, root: string) {
    return fetchJson<PanelServeResult>(
      withQuery(SERVE_ENDPOINT, { workspaceId }),
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ action: 'status', root }),
      },
      REQUEST_TIMEOUT_MS,
    );
  },
};
