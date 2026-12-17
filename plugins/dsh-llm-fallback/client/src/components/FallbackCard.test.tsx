// @vitest-environment jsdom
/**
 * FallbackCard 渲染冒烟：真实 React 渲染（jsdom + createRoot，照
 * dsh-open-in-zed 先例）——证明两个渲染位、加载态、路由组编辑链
 * （添加组→选成员→调序→覆盖→保存）、保存闸（7 op 载荷 / revision 冲突 /
 * 路由组非法 / 只读降级）与状态面板（组快照 / 冷却来源 / 粘性路由）。
 *
 * 0.7.0 起路由组是唯一机制：旧队列/时间窗 UI 已随服务端移除，
 * 保存载荷固定 7 op（6 个基础字段 + groups）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DICT } from '../dict.ts';
import { FallbackCard } from './FallbackCard.tsx';
import type { ConfigSnapshot, MutationOp, RemoteFace, TFn } from '../types.ts';

/**
 * 运行时状态面板的 fetch 垫片：默认 404 envelope → useRuntimeStatus
 * 置 error → StatusSection 不渲染，既有断言不受影响；需要面板数据的
 * 用例在用例内重新 stubGlobal('fetch', ...) 覆盖。
 */
vi.stubGlobal(
  'fetch',
  vi.fn(async () => ({
    ok: false,
    status: 404,
    json: async () => ({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'no route in test' },
    }),
  })),
);

/**
 * Poll until the probe passes (React 19 render is concurrent).
 *
 * 预算 300 轮 × 20ms ≈ 6s:全量并发跑时本文件的 worker 可能被其他文件的
 * 计算饿死数秒,原 100×10ms(≈1s)预算在争抢下会被耗尽(预存 flaky,
 * 单文件重跑必过);探针快速通过时多出的 20ms 间隔相对秒级测试时长可忽略。
 */
async function waitFor(probe: () => boolean): Promise<void> {
  for (let round = 0; round < 300; round++) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor: condition never became true');
}

/** configForms scope 假体：快照可推送、mutate 记录载荷。 */
function fakeScope(initial: Partial<ConfigSnapshot> = {}): {
  scope: {
    getSnapshot(): ConfigSnapshot;
    subscribe(fn: () => void): () => void;
    mutate(ops: MutationOp[], revision: number): Promise<void>;
  };
  push(patch: Partial<ConfigSnapshot>): void;
  mutations: Array<{ ops: MutationOp[]; revision: number }>;
} {
  let snapshot: ConfigSnapshot = {
    status: 'ready',
    value: {},
    writable: true,
    revision: 1,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const mutations: Array<{ ops: MutationOp[]; revision: number }> = [];
  return {
    scope: {
      getSnapshot: () => snapshot,
      subscribe(fn) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      mutate(ops, revision) {
        mutations.push({ ops, revision });
        return Promise.resolve();
      },
    },
    push(patch) {
      snapshot = { ...snapshot, ...patch };
      for (const fn of listeners) fn();
    },
    mutations,
  };
}

/** remote 假体：单 provider 单模型目录（0.3.0-rc.2 的 models 命名空间面）。 */
function fakeRemote(): RemoteFace {
  return {
    models: {
      catalog: async () => ({
        ok: true,
        value: {
          groups: [{ id: 'prov', models: [{ id: 'm1', name: 'Model One' }] }],
        },
      }),
    },
  };
}

/**
 * remote 假体（可定制）：groups 可注入多模型目录,ok=false 模拟目录
 * 加载失败（GroupsSection 挑选器隐藏的路径）。
 */
function fakeRemoteOf(
  groups: Array<{ id: string; models: Array<{ id: string; name?: string }> }>,
  ok = true,
): RemoteFace {
  return {
    models: {
      catalog: async () => ({ ok, value: { groups } }),
    },
  };
}

/** React 受控输入：经原生 setter + input 事件触发 onChange。 */
function setNativeValue(
  input: HTMLInputElement,
  value: string,
  event: 'input' | 'change' = 'input',
): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event(event, { bubbles: true }));
}

const t: TFn = (key) => DICT.zh[key] ?? key;

describe('FallbackCard 渲染', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    root?.unmount();
    root = null;
    host?.remove();
    host = null;
    vi.unstubAllGlobals();
  });

  /** 挂载一卡片（React 19 并发渲染，断言配合 waitFor 轮询）。 */
  function mount(node: React.ReactNode): HTMLDivElement {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    root.render(node);
    return host;
  }

  it('summary 视图只渲染一句话说明,不渲染表单', async () => {
    const { scope } = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={scope} remote={fakeRemote()} view="summary" />,
    );
    await waitFor(() => div.textContent !== '');
    expect(div.textContent).toBe(t('intro'));
    expect(div.textContent).not.toContain(t('save'));
  });

  it('非 ready 快照渲染载入文案', async () => {
    const { scope } = fakeScope({ status: 'loading' });
    const div = mount(
      <FallbackCard t={t} scope={scope} remote={fakeRemote()} />,
    );
    await waitFor(() => div.textContent === t('loading'));
    expect(div.textContent).toBe(t('loading'));
  });

  it('添加路由组→选成员→调序→力度/上限覆盖→保存 7 op,groups 携带覆盖字段', async () => {
    const fake = fakeScope();
    const remote = fakeRemoteOf([
      {
        id: 'prov',
        models: [
          { id: 'm1', name: 'Model One' },
          { id: 'm2', name: 'Model Two' },
        ],
      },
    ]);
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={remote} />,
    );
    // 成员挑选下拉按组渲染(空组态无下拉),先等添加按钮出现
    await waitFor(() =>
      Boolean(
        [...div.querySelectorAll('button')].find(
          (b) => b.textContent === t('groupsAdd'),
        ),
      ),
    );
    // 添加路由组 → 默认组名 group1 +「空成员」非法提示
    const addGroup = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('groupsAdd'),
    );
    expect(addGroup).toBeDefined();
    addGroup!.click();
    await waitFor(() =>
      Boolean(
        (
          div.querySelector(
            `input[aria-label="${t('groupName')} 1"]`,
          ) as HTMLInputElement | null
        )?.value === 'group1',
      ),
    );
    expect(div.textContent).toContain(t('groupsInvalid'));
    // 从目录挑选两个成员
    const select = (): HTMLSelectElement =>
      div.querySelector(
        `select[aria-label="${t('groupAddMember')} 1"]`,
      ) as HTMLSelectElement;
    const setSelect = (value: string): void => {
      const el = select();
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        'value',
      )!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setSelect('prov/m1');
    await waitFor(() => div.textContent!.includes('prov/m1'));
    setSelect('prov/m2');
    await waitFor(() => div.textContent!.includes('prov/m2'));
    // 非法提示消失(组已有成员且组名合法)
    expect(div.textContent).not.toContain(t('groupsInvalid'));
    // 行内编辑第一个成员的推理力度与输出上限
    setNativeValue(
      div.querySelector(
        `input[aria-label="${t('groupMemberEffort')} 1-1"]`,
      ) as HTMLInputElement,
      'high',
    );
    setNativeValue(
      div.querySelector(
        `input[aria-label="${t('groupMemberMaxTokens')} 1-1"]`,
      ) as HTMLInputElement,
      '4096',
    );
    await waitFor(() => div.textContent!.includes(t('dirty')));
    // 调序:把 m2 上移 → 顺序 m2, m1(m1 的覆盖字段随成员移动)
    const moveUps = [...div.querySelectorAll('button')].filter(
      (b) => b.getAttribute('aria-label') === t('moveUp'),
    );
    expect(moveUps.length).toBe(2);
    (moveUps[1] as HTMLButtonElement).click();
    await waitFor(() => {
      const labels = [...div.querySelectorAll('span')]
        .map((s) => s.textContent)
        .filter((text) => text === 'prov/m1' || text === 'prov/m2');
      return labels[0] === 'prov/m2' && labels[1] === 'prov/m1';
    });
    // 保存 → 7 op(6 基础字段 + groups),载荷携带调序与覆盖
    const saveButton = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('save'),
    )!;
    saveButton.click();
    await waitFor(() => fake.mutations.length > 0);
    const mutation = fake.mutations[0]!;
    expect(mutation.revision).toBe(1);
    expect(mutation.ops).toHaveLength(7);
    expect(mutation.ops.map((op) => op.path[0])).toEqual([
      'enabled',
      'cooldownEnabled',
      'cooldownMs',
      'cooldownBreakerEnabled',
      'cooldownBreakerCapMs',
      'cooldownStabilizationMs',
      'groups',
    ]);
    const groupsOp = mutation.ops.find((op) => op.path[0] === 'groups');
    expect(groupsOp?.value).toEqual([
      {
        name: 'group1',
        members: [
          { provider: 'prov', model: 'm2' },
          {
            provider: 'prov',
            model: 'm1',
            reasoningEffort: 'high',
            maxTokens: 4096,
          },
        ],
      },
    ]);
    // 保存成功后草稿丢弃,脏状态消失
    await waitFor(() => !div.textContent!.includes(t('dirty')));
  });

  it('熔断开关关闭时隐藏递增上限与观察期两个数值行,开启时恢复显示', async () => {
    const fake = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    // 默认开启熔断 → 两个数值行可见
    await waitFor(() => div.textContent!.includes(t('cooldownBreakerCapMs')));
    expect(div.textContent).toContain(t('cooldownStabilizationMs'));
    // 关闭熔断 → 两个数值行随之隐藏(避免用户误以为参数仍生效)
    const breakerSwitch = [
      ...div.querySelectorAll('button[role="switch"]'),
    ].find((b) => b.getAttribute('aria-label') === t('cooldownBreaker'));
    expect(breakerSwitch).toBeDefined();
    (breakerSwitch as HTMLButtonElement).click();
    await waitFor(() => !div.textContent!.includes(t('cooldownBreakerCapMs')));
    expect(div.textContent).not.toContain(t('cooldownStabilizationMs'));
    // 重新开启 → 两个数值行恢复
    const back = [...div.querySelectorAll('button[role="switch"]')].find(
      (b) => b.getAttribute('aria-label') === t('cooldownBreaker'),
    )!;
    (back as HTMLButtonElement).click();
    await waitFor(() => div.textContent!.includes(t('cooldownBreakerCapMs')));
    expect(div.textContent).toContain(t('cooldownStabilizationMs'));
  });

  it('已保存组回填:覆盖字段显示在输入框;清空上限 → 载荷无 maxTokens 键(力度保留)', async () => {
    const fake = fakeScope({
      value: {
        enabled: true,
        groups: [
          {
            name: 'g1',
            displayName: '组一',
            description: '主链',
            members: [
              {
                provider: 'prov',
                model: 'm1',
                reasoningEffort: 'high',
                maxTokens: 4096,
              },
            ],
          },
        ],
      },
    });
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    await waitFor(() => div.textContent!.includes('prov/m1'));
    const effortInput = div.querySelector(
      `input[aria-label="${t('groupMemberEffort')} 1-1"]`,
    ) as HTMLInputElement;
    const capInput = div.querySelector(
      `input[aria-label="${t('groupMemberMaxTokens')} 1-1"]`,
    ) as HTMLInputElement;
    expect(effortInput.value).toBe('high');
    expect(capInput.value).toBe('4096');
    // 清空上限输入 → 脏状态
    setNativeValue(capInput, '');
    await waitFor(() => div.textContent!.includes(t('dirty')));
    const saveButton = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('save'),
    )!;
    saveButton.click();
    await waitFor(() => fake.mutations.length > 0);
    const groupsOp = fake.mutations[0]!.ops.find(
      (op) => op.path[0] === 'groups',
    );
    // 清空后载荷不带 maxTokens 键,reasoningEffort 保留;displayName/description 保留
    expect(groupsOp?.value).toEqual([
      {
        name: 'g1',
        displayName: '组一',
        description: '主链',
        members: [{ provider: 'prov', model: 'm1', reasoningEffort: 'high' }],
      },
    ]);
  });

  it('无效上限输入归为未配置(非法值不落草稿,输入框回空)', async () => {
    const fake = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    await waitFor(() =>
      Boolean(
        [...div.querySelectorAll('button')].find(
          (b) => b.textContent === t('groupsAdd'),
        ),
      ),
    );
    const addGroup = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('groupsAdd'),
    )!;
    addGroup.click();
    const select = (): HTMLSelectElement =>
      div.querySelector(
        `select[aria-label="${t('groupAddMember')} 1"]`,
      ) as HTMLSelectElement;
    await waitFor(() => Boolean(select()));
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      'value',
    )!.set!;
    setter.call(select(), 'prov/m1');
    select().dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => div.textContent!.includes('prov/m1'));
    const capInput = (): HTMLInputElement =>
      div.querySelector(
        `input[aria-label="${t('groupMemberMaxTokens')} 1-1"]`,
      ) as HTMLInputElement;
    // -8 / 1.5 等非法值 → patch undefined → 输入框显示空
    setNativeValue(capInput(), '-8');
    await waitFor(() => capInput().value === '');
    setNativeValue(capInput(), '1.5');
    await waitFor(() => capInput().value === '');
    // 合法值正常回显
    setNativeValue(capInput(), '4096');
    await waitFor(() => capInput().value === '4096');
  });

  it('草稿期间快照 revision 变化 → 保存显示冲突文案', async () => {
    const fake = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    await waitFor(() =>
      Boolean(
        [...div.querySelectorAll('button')].find(
          (b) => b.textContent === t('groupsAdd'),
        ),
      ),
    );
    const addGroup = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('groupsAdd'),
    )!;
    addGroup.click();
    await waitFor(() => div.textContent!.includes(t('dirty')));
    // 别处修改:revision 2(fake.push 同步调 setSnap,React 重渲染是调度的
    // ——与真实宿主的推送节奏一致;这里等一拍让卡片重渲染到新快照再点保存。
    // 保存判定读 React state 的 snap.revision,重渲染未落地就点击会走保存
    // 而非冲突;50ms 给并发渲染调度留裕量,与 waitFor 同属并发缓冲)
    fake.push({ revision: 2 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const saveButton = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('save'),
    );
    saveButton!.click();
    await waitFor(() => div.textContent!.includes(t('conflict')));
    expect(fake.mutations).toHaveLength(0);
  });

  it('只读连接:保存按钮禁用并显示只读文案', async () => {
    const { scope } = fakeScope({ writable: false });
    const div = mount(
      <FallbackCard t={t} scope={scope} remote={fakeRemote()} />,
    );
    await waitFor(() => div.textContent!.includes(t('readonly')));
    const saveButton = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('save') || b.textContent === t('saving'),
    );
    expect(saveButton?.disabled).toBe(true);
  });

  it('路由组非法(组名含斜杠)→ 保存被阻止并提示', async () => {
    const fake = fakeScope({
      value: {
        enabled: true,
        groups: [
          {
            name: 'bad/name',
            displayName: '',
            description: '',
            members: [{ provider: 'prov', model: 'm1' }],
          },
        ],
      },
    });
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    await waitFor(() => div.textContent!.includes(t('groupsInvalid')));
    // 制造脏状态(与路由组无关的编辑)后可点保存——但保存闸仍拦截
    const enabledSwitch = [
      ...div.querySelectorAll('button[role="switch"]'),
    ][0] as HTMLButtonElement;
    enabledSwitch.click();
    await waitFor(() => div.textContent!.includes(t('dirty')));
    const saveButton = [...div.querySelectorAll('button')].find(
      (b) => b.textContent === t('save'),
    )!;
    saveButton.click();
    await waitFor(() => div.textContent!.includes(t('groupsInvalid')));
    // 错误态文案仍为路由组非法提示,无 mutate
    expect(fake.mutations).toHaveLength(0);
  });

  it('状态面板:status 路由 ready 时渲染组快照/冷却来源/粘性路由/最近切换', async () => {
    const statusValue = {
      day: '2026-12-17',
      totals: { attempts: 12, failures: 3, cooldownMarks: 1, switches: 2 },
      candidates: [],
      recent: [
        { at: 1, from: 'group1/m1', to: 'group1/m2', reason: 'RATE_LIMIT' },
      ],
      cooldowns: [{ route: 'prov/m1', untilMs: 9, source: 'quota-window' }],
      groups: [
        {
          name: 'group1',
          provider: 'group1',
          model: 'group1',
          displayName: '组一',
          description: '主链',
          members: [
            {
              provider: 'prov',
              model: 'm1',
              reasoningEffort: 'high',
              maxTokens: 4096,
              cooling: true,
            },
            { provider: 'prov', model: 'm2', cooling: false },
          ],
        },
      ],
      groupRoutes: [
        {
          sessionId: 's1',
          group: 'group1',
          member: 'prov/m2',
          at: 1,
          switches: 3,
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, value: statusValue }),
      })),
    );
    const fake = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    // 面板渲染:今日计数徽标 + 组快照(显示名/描述/成员/冷却标记/首选) +
    // 冷却行(来源映射) + 粘性路由(×N) + 最近切换事件。
    await waitFor(() => div.textContent!.includes(t('runtimeTitle')));
    expect(div.textContent).toContain(t('runtimeAttempts') + ' 12');
    expect(div.textContent).toContain(t('runtimeSwitches') + ' 2');
    expect(div.textContent).toContain(t('runtimeCooldowns') + ' 1');
    expect(div.textContent).toContain('组一');
    expect(div.textContent).toContain('主链');
    expect(div.textContent).toContain(t('runtimeCooling') + ' · prov/m1');
    expect(div.textContent).toContain(t('runtimeMemberPrimary'));
    expect(div.textContent).toContain(t('runtimeCooldownRoutes'));
    expect(div.textContent).toContain('prov/m1');
    expect(div.textContent).toContain(t('runtimeSrcQuota'));
    expect(div.textContent).toContain('s1');
    expect(div.textContent).toContain('group1 → prov/m2');
    expect(div.textContent).toContain('×3');
    expect(div.textContent).toContain('group1/m1 → group1/m2');
    expect(div.textContent).toContain('RATE_LIMIT');
  });

  it('状态面板:error 态(status 404)时不渲染', async () => {
    const fake = fakeScope();
    const div = mount(
      <FallbackCard t={t} scope={fake.scope} remote={fakeRemote()} />,
    );
    await waitFor(() => div.textContent!.includes(t('sectionBasics')));
    expect(div.textContent).not.toContain(t('runtimeTitle'));
  });
});
