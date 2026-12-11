/**
 * 面板 API 与纯逻辑的单测。
 *
 * 只测不依赖 DOM 的部分：路由拼装、请求体构造、失败降级与输入规则。
 * 这些是「改错了用户才会看见」的契约——端口放行、workspaceId 塞进 body、
 * 宿主错误被当成网络故障，都会直接变成用户面前的一个 400 或一句看不懂的报错。
 *
 * @module dsh-vitepress/client/api.test
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifyPanelError,
  fetchJson,
  PanelRequestError,
  panelApi,
} from './api.ts';
import { DICT_EN, DICT_ZH } from './dict.ts';
import {
  describePanelError,
  parsePortInput,
  pickWorkspaceId,
  syncPortDraft,
} from './logic.ts';
import type { PanelProject, PanelWorkspace } from './types.ts';

/** 造一个最小可用的 Response（只实现面板用到的面）。 */
function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

/** 替换全局 fetch，并记录调用参数。 */
function mockFetch(
  handler: (url: string, init: RequestInit) => Response,
): ReturnType<typeof vi.fn> {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init ?? {}),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

/** 取上一次请求的 URL 与解析后的请求体。 */
function readCall(
  spy: ReturnType<typeof vi.fn>,
  index = 0,
): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const call = spy.mock.calls[index] as [string, RequestInit];
  const body = JSON.parse(String(call[1].body ?? '{}')) as Record<
    string,
    unknown
  >;
  return { url: call[0], init: call[1], body };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('dsh-vitepress 客户端面板 API', () => {
  it('拼装工作区列表路由：前缀正确且不带查询串', async () => {
    const spy = mockFetch(() =>
      jsonResponse({ workspaces: [], available: true }),
    );
    await panelApi.loadWorkspaces();
    expect(readCall(spy).url).toBe('/dsh-vitepress/workspaces');
  });

  it('拼装状态路由：workspaceId 走查询串', async () => {
    const spy = mockFetch(() => jsonResponse({ workspaceId: 'ws-1' }));
    await panelApi.loadState('ws-1');
    expect(readCall(spy).url).toBe('/dsh-vitepress/state?workspaceId=ws-1');
  });

  it('拼装设置路由：workspaceId 不进请求体', async () => {
    const spy = mockFetch(() => jsonResponse({ workspaceId: 'ws-1' }));
    await panelApi.saveSettings('ws-1', { enabled: true });
    const call = readCall(spy);
    expect(call.url).toBe('/dsh-vitepress/settings?workspaceId=ws-1');
    expect(call.body).toEqual({ enabled: true });
    expect(Object.keys(call.body)).not.toContain('workspaceId');
  });

  it('构造设置请求体：知识桥接补丁按部分合并原样下发', async () => {
    const spy = mockFetch(() => jsonResponse({ workspaceId: 'ws-1' }));
    await panelApi.saveSettings('ws-1', { knowledge: { tokenBudget: 800 } });
    expect(readCall(spy).body).toEqual({ knowledge: { tokenBudget: 800 } });
  });

  it('构造启动请求体：带 action/root/mode/端口', async () => {
    const spy = mockFetch(() =>
      jsonResponse({ action: 'start', root: 'C:/site' }),
    );
    await panelApi.startServe('ws-1', 'C:/site', 'dev', 5173);
    const call = readCall(spy);
    expect(call.url).toBe('/dsh-vitepress/serve?workspaceId=ws-1');
    expect(call.body).toEqual({
      action: 'start',
      root: 'C:/site',
      mode: 'dev',
      port: 5173,
    });
  });

  it('构造启动请求体：未指定端口时不下发 port 字段', async () => {
    const spy = mockFetch(() =>
      jsonResponse({ action: 'start', root: 'C:/site' }),
    );
    await panelApi.startServe('ws-1', 'C:/site', 'preview');
    const body = readCall(spy).body;
    expect(body).toEqual({ action: 'start', root: 'C:/site', mode: 'preview' });
    expect(Object.keys(body)).not.toContain('port');
  });

  it('构造停止与状态请求体：只带 action 与 root', async () => {
    const spy = mockFetch(() =>
      jsonResponse({ action: 'stop', root: 'C:/site' }),
    );
    await panelApi.stopServe('ws-1', 'C:/site');
    await panelApi.serveStatus('ws-1', 'C:/site');
    expect(readCall(spy, 0).body).toEqual({ action: 'stop', root: 'C:/site' });
    expect(readCall(spy, 1).body).toEqual({
      action: 'status',
      root: 'C:/site',
    });
  });

  it('降级宿主错误：非 2xx 抛出带状态码与宿主文案的错误', async () => {
    mockFetch(() => jsonResponse({ error: 'workspace not found' }, 404));
    await expect(panelApi.loadState('ws-x')).rejects.toThrow(PanelRequestError);
    const error = await panelApi
      .loadState('ws-x')
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(PanelRequestError);
    expect((error as PanelRequestError).status).toBe(404);
    expect((error as PanelRequestError).message).toBe('workspace not found');
  });

  it('降级宿主错误：响应体不是 JSON 时退化成 HTTP 状态文案', async () => {
    mockFetch(() => jsonResponse('<html>502</html>', 502));
    const error = await panelApi
      .loadState('ws-1')
      .catch((thrown: unknown) => thrown);
    expect((error as PanelRequestError).message).toBe('HTTP 502');
  });

  it('降级宿主错误：请求被中断时按超时上报', async () => {
    mockFetch(() => {
      throw new DOMException('aborted', 'AbortError');
    });
    const error = await panelApi
      .loadState('ws-1')
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(PanelRequestError);
    expect((error as PanelRequestError).status).toBe(504);
  });

  it('分类失败：网关超时/宿主不可达/业务拒绝各归各类', () => {
    expect(classifyPanelError(new PanelRequestError('timeout', 504))).toBe(
      'timeout',
    );
    expect(classifyPanelError(new PanelRequestError('no manager', 503))).toBe(
      'unavailable',
    );
    expect(classifyPanelError(new PanelRequestError('bad request', 400))).toBe(
      'rejected',
    );
    expect(classifyPanelError(new TypeError('Failed to fetch'))).toBe(
      'unavailable',
    );
    expect(classifyPanelError(new Error('request timed out'))).toBe('timeout');
    expect(classifyPanelError('boom')).toBe('unknown');
  });

  it('拼接错误文案：按分类给前缀并附上原始信息', () => {
    const t = (key: string): string => key;
    expect(describePanelError(new PanelRequestError('timeout', 504), t)).toBe(
      'error.timeout (timeout)',
    );
    expect(
      describePanelError(new PanelRequestError('no manager', 503), t),
    ).toBe('error.unavailable (no manager)');
    expect(
      describePanelError(new PanelRequestError('bad request', 400), t),
    ).toBe('error.rejected: bad request');
  });

  it('直接调用 fetchJson 时也抛带状态码的错误', async () => {
    mockFetch(() => jsonResponse({ error: 'nope' }, 400));
    await expect(
      fetchJson('/dsh-vitepress/state', { method: 'GET' }, 1000),
    ).rejects.toThrow(PanelRequestError);
  });
});

describe('dsh-vitepress 面板纯逻辑', () => {
  it('解析端口输入：空串代表自动分配', () => {
    expect(parsePortInput('')).toEqual({ ok: true, port: undefined });
    expect(parsePortInput('   ')).toEqual({ ok: true, port: undefined });
  });

  it('解析端口输入：接受范围内的整数', () => {
    expect(parsePortInput('5173')).toEqual({ ok: true, port: 5173 });
    expect(parsePortInput(' 5173 ')).toEqual({ ok: true, port: 5173 });
    expect(parsePortInput('1')).toEqual({ ok: true, port: 1 });
    expect(parsePortInput('65535')).toEqual({ ok: true, port: 65535 });
  });

  it('解析端口输入：越界或非数字一律拒绝', () => {
    expect(parsePortInput('0').ok).toBe(false);
    expect(parsePortInput('65536').ok).toBe(false);
    expect(parsePortInput('-1').ok).toBe(false);
    expect(parsePortInput('12.5').ok).toBe(false);
    expect(parsePortInput('abc').ok).toBe(false);
  });

  it('选工作区：当前选择仍有效就保持，否则退到第一个', () => {
    const workspaces: PanelWorkspace[] = [
      { id: 'a', path: '/a', title: 'A' },
      { id: 'b', path: '/b', title: 'B' },
    ];
    expect(pickWorkspaceId('b', workspaces)).toBe('b');
    expect(pickWorkspaceId('z', workspaces)).toBe('a');
    expect(pickWorkspaceId(null, workspaces)).toBe('a');
    expect(pickWorkspaceId('a', [])).toBe(null);
  });

  it('同步端口草稿：用户正在编辑的草稿不被服务端回填覆盖', () => {
    const project: PanelProject = {
      root: 'C:/site',
      docsRoot: 'docs',
      mode: 'dev',
      port: 5173,
      running: false,
    };
    expect(
      syncPortDraft({ 'C:/site': '6000' }, { 'C:/site': true }, project),
    ).toEqual({
      'C:/site': '6000',
    });
    expect(syncPortDraft({}, {}, project)).toEqual({ 'C:/site': '5173' });
    expect(syncPortDraft({ 'C:/site': '5173' }, {}, project)).toEqual({
      'C:/site': '5173',
    });
  });

  it('同步端口草稿：未配置端口时回填为空串（自动分配）', () => {
    const project: PanelProject = {
      root: 'C:/site',
      docsRoot: 'docs',
      mode: 'dev',
      running: false,
    };
    expect(syncPortDraft({}, {}, project)).toEqual({ 'C:/site': '' });
  });

  it('校验字典：中英两套键集完全一致', () => {
    expect(Object.keys(DICT_ZH).sort()).toEqual(Object.keys(DICT_EN).sort());
  });
});
