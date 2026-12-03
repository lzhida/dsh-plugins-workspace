/**
 * VitePress 侧栏面板主体。
 *
 * 面板承担三件事：选工作区、看/起停文档站、改工作区设置与知识桥接配置。
 * 所有写操作都直接打宿主面板路由（`/dsh-vitepress/*`），不经过任何中间层——
 * 面板是宿主自己的 UI，再包一层 RPC 只会多一份状态同步负担。
 *
 * 文案一律走 `t()`（宿主注入的翻译函数）：组件里出现任何中英文字面量，
 * 宿主切语言时面板就会变成半中半英。
 *
 * @module dsh-vitepress/client/components/VitePressPanel
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { panelApi } from '../api.ts';
import { DEFAULT_THEME, POLL_INTERVAL_MS } from '../constants.ts';
import {
  describePanelError,
  parsePortInput,
  pickWorkspaceId,
  readStoredWorkspaceId,
  syncPortDraft,
  writeStoredWorkspaceId,
} from '../logic.ts';
import type {
  PanelProject,
  PanelSettingsPatch,
  PanelState,
  PanelWorkspace,
  TFn,
} from '../types.ts';

/** 宿主通过插槽注入的 props。 */
export interface VitePressPanelProps {
  t: TFn;
  /** 关闭面板（宿主 layout 服务不可用时为 undefined，此时不渲染关闭按钮）。 */
  onClose?: () => void;
}

/** 面板内的操作忙碌标记（key：工作区根目录，或 'settings'）。 */
type BusyMap = Record<string, boolean>;

/**
 * 面板主体组件。
 *
 * @param props 宿主注入的 props（含翻译函数）。
 * @returns 面板 DOM。
 */
export function VitePressPanel({
  t,
  onClose,
}: VitePressPanelProps): ReactElement {
  // 翻译函数用 ref 兜住：宿主每次 locale 变更都会换掉 t 的身份，
  // 直接进 useCallback 依赖会让所有取数回调被重建、轮询被反复重启。
  const tRef = useRef<TFn>(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const [workspaces, setWorkspaces] = useState<PanelWorkspace[]>([]);
  const [workspacesAvailable, setWorkspacesAvailable] = useState(true);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [state, setState] = useState<PanelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyMap>({});

  const [themeDraft, setThemeDraft] = useState<string>(DEFAULT_THEME);
  const [budgetDraft, setBudgetDraft] = useState<string>('');
  const [portDrafts, setPortDrafts] = useState<Record<string, string>>({});

  // 草稿脏标记放 ref：它是「用户正在编辑」的编辑态，不该触发额外渲染。
  const dirtyRef = useRef<{ theme: boolean; budget: boolean; ports: BusyMap }>({
    theme: false,
    budget: false,
    ports: {},
  });
  const workspaceIdRef = useRef<string | null>(null);

  /** 把服务端状态灌进未脏的草稿。 */
  const applyDrafts = useCallback((next: PanelState): void => {
    if (!dirtyRef.current.theme) setThemeDraft(next.defaultTheme);
    if (!dirtyRef.current.budget)
      setBudgetDraft(String(next.knowledge.tokenBudget));
    setPortDrafts((previous) => {
      let merged = previous;
      for (const project of next.projects) {
        merged = syncPortDraft(merged, dirtyRef.current.ports, project);
      }
      return merged;
    });
  }, []);

  /** 拉工作区列表并选出当前工作区。 */
  const refreshWorkspaces = useCallback(async (): Promise<void> => {
    try {
      const response = await panelApi.loadWorkspaces();
      setWorkspaces(response.workspaces);
      setWorkspacesAvailable(response.available);
      const preferred = workspaceIdRef.current ?? readStoredWorkspaceId();
      const next = pickWorkspaceId(preferred, response.workspaces);
      workspaceIdRef.current = next;
      setWorkspaceId(next);
      writeStoredWorkspaceId(next);
      setErrorText(null);
    } catch (error) {
      setErrorText(describePanelError(error, tRef.current));
    } finally {
      setLoading(false);
    }
  }, []);

  /** 拉某个工作区的面板状态。 */
  const refreshState = useCallback(
    async (target: string): Promise<void> => {
      try {
        const next = await panelApi.loadState(target);
        setState(next);
        applyDrafts(next);
        setErrorText(null);
      } catch (error) {
        setErrorText(describePanelError(error, tRef.current));
      }
    },
    [applyDrafts],
  );

  // 首屏：拉工作区列表。
  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);

  // 切换工作区：拉状态 + 轮询（面板常驻侧栏，进程起停必须能自己跟上）。
  useEffect(() => {
    if (workspaceId === null) {
      setState(null);
      return;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      if (cancelled) return;
      try {
        const next = await panelApi.loadState(workspaceId);
        if (cancelled) return;
        setState(next);
        applyDrafts(next);
        setErrorText(null);
      } catch (error) {
        if (!cancelled) setErrorText(describePanelError(error, tRef.current));
      }
    };
    void load();
    const timer = setInterval(() => {
      void load();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [workspaceId, applyDrafts]);

  /** 统一的操作包装：打忙碌标记、吞异常、把错误显示出来。 */
  const runAction = async (
    key: string,
    action: () => Promise<void>,
  ): Promise<void> => {
    setBusy((previous) => ({ ...previous, [key]: true }));
    try {
      await action();
      setErrorText(null);
    } catch (error) {
      setErrorText(describePanelError(error, tRef.current));
    } finally {
      setBusy((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
    }
  };

  /** 保存设置补丁（宿主返回更新后的完整状态）。 */
  const saveSettings = (patch: PanelSettingsPatch): void => {
    const target = workspaceIdRef.current;
    if (target === null) return;
    void runAction('settings', async () => {
      const next = await panelApi.saveSettings(target, patch);
      setState(next);
      applyDrafts(next);
    });
  };

  /** 启动一个文档站。 */
  const startProject = (project: PanelProject): void => {
    const target = workspaceIdRef.current;
    if (target === null) return;
    const parsed = parsePortInput(portDrafts[project.root] ?? '');
    if (!parsed.ok) {
      setErrorText(t('projects.invalidPort'));
      return;
    }
    void runAction(project.root, async () => {
      await panelApi.startServe(
        target,
        project.root,
        project.mode,
        parsed.port,
      );
      dirtyRef.current.ports[project.root] = false;
      await refreshState(target);
    });
  };

  /** 停止一个文档站。 */
  const stopProject = (project: PanelProject): void => {
    const target = workspaceIdRef.current;
    if (target === null) return;
    void runAction(project.root, async () => {
      await panelApi.stopServe(target, project.root);
      await refreshState(target);
    });
  };

  /** 切换工作区。 */
  const changeWorkspace = (id: string): void => {
    workspaceIdRef.current = id;
    setWorkspaceId(id);
    writeStoredWorkspaceId(id);
    dirtyRef.current = { theme: false, budget: false, ports: {} };
    setThemeDraft(DEFAULT_THEME);
    setBudgetDraft('');
    setPortDrafts({});
  };

  /** 编辑端口草稿（标记为脏，避免被服务端回填覆盖）。 */
  const changePort = (root: string, value: string): void => {
    dirtyRef.current.ports[root] = true;
    setPortDrafts((previous) => ({ ...previous, [root]: value }));
  };

  /** 提交主题名。 */
  const commitTheme = (): void => {
    const value = themeDraft.trim();
    if (value === '') {
      setErrorText(t('settings.invalidTheme'));
      return;
    }
    dirtyRef.current.theme = false;
    if (state !== null && state.defaultTheme === value) return;
    saveSettings({ defaultTheme: value });
  };

  /** 提交注入预算。 */
  const commitBudget = (): void => {
    const trimmed = budgetDraft.trim();
    const value = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(value) || value <= 0) {
      setErrorText(t('settings.invalidBudget'));
      return;
    }
    dirtyRef.current.budget = false;
    if (state !== null && state.knowledge.tokenBudget === value) return;
    saveSettings({ knowledge: { tokenBudget: value } });
  };

  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === workspaceId),
    [workspaces, workspaceId],
  );

  const knowledgeStatus = useMemo(() => {
    if (state === null) return t('common.none');
    const knowledge = state.knowledge;
    // 验收 [23]：关闭时也要展示条目数（带「已关闭」标注），而不是只写状态。
    const count =
      knowledge.indexedCount === null
        ? t('knowledge.statusNoIndex')
        : `${knowledge.indexedCount}`;
    if (!knowledge.enabled) return `${t('knowledge.statusOff')} · ${count}`;
    return `${t('knowledge.statusIndexed')} ${count}`;
  }, [state, t]);

  const settingsBusy = busy['settings'] === true;
  const controlsDisabled = state === null || settingsBusy;
  // 前后端版本偏斜时载荷可能没有 autoUpdate 字段：缺字段按「未开启、无待办」处理，
  // 否则整块面板会因 TypeError 白屏。
  const autoUpdate = state?.autoUpdate ?? null;
  const pending = autoUpdate?.pending ?? null;

  return (
    <div className="vp-panel">
      <header className="vp-panel__header">
        <div className="vp-panel__titles">
          <h2 className="vp-panel__title">{t('panel.title')}</h2>
          <p className="vp-panel__subtitle">{t('panel.subtitle')}</p>
        </div>
        <div className="vp-panel__actions">
          <button
            type="button"
            className="vp-button"
            disabled={loading}
            onClick={() => {
              void refreshWorkspaces();
            }}
          >
            {t('panel.refresh')}
          </button>
          {onClose !== undefined && (
            <button
              type="button"
              className="vp-button vp-button--danger"
              onClick={() => {
                onClose();
              }}
            >
              {t('panel.close')}
            </button>
          )}
        </div>
      </header>

      {errorText !== null && <div className="vp-error">{errorText}</div>}

      <section className="vp-section">
        <h3 className="vp-section__title">{t('workspace.title')}</h3>
        <div className="vp-card">
          {!workspacesAvailable ? (
            <div className="vp-notice">{t('workspace.unavailable')}</div>
          ) : workspaces.length === 0 ? (
            <div className="vp-empty">{t('workspace.none')}</div>
          ) : (
            <>
              <div className="vp-field">
                <label className="vp-field__label" htmlFor="vp-workspace">
                  {t('workspace.select')}
                </label>
                <select
                  id="vp-workspace"
                  className="vp-select"
                  value={workspaceId ?? ''}
                  onChange={(event) => {
                    changeWorkspace(event.target.value);
                  }}
                >
                  {workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.title}
                    </option>
                  ))}
                </select>
              </div>
              {selectedWorkspace !== undefined && (
                <div className="vp-path">{selectedWorkspace.path}</div>
              )}
            </>
          )}
        </div>
      </section>

      <section className="vp-section">
        <h3 className="vp-section__title">{t('projects.title')}</h3>
        {state === null ? (
          <div className="vp-empty">
            {loading ? t('common.loading') : t('common.none')}
          </div>
        ) : state.projects.length === 0 ? (
          <div className="vp-empty">{t('projects.empty')}</div>
        ) : (
          <div className="vp-projects">
            {state.projects.map((project) => {
              const projectBusy = busy[project.root] === true;
              const draft = portDrafts[project.root] ?? '';
              const portInvalid = !parsePortInput(draft).ok;
              return (
                <div className="vp-project" key={project.root}>
                  <div className="vp-row">
                    <span className="vp-project__root">{project.root}</span>
                    <span
                      className={
                        project.running
                          ? 'vp-badge vp-badge--running'
                          : 'vp-badge'
                      }
                    >
                      {project.running
                        ? t('projects.running')
                        : t('projects.stopped')}
                    </span>
                  </div>
                  <div className="vp-row">
                    <span className="vp-label">{t('projects.docsRoot')}</span>
                    <span className="vp-value">{project.docsRoot}</span>
                  </div>
                  <div className="vp-row">
                    <span className="vp-label">{t('projects.mode')}</span>
                    <span className="vp-value">
                      {project.mode === 'dev'
                        ? t('mode.dev')
                        : t('mode.preview')}
                    </span>
                  </div>
                  {project.running && project.runningPort !== undefined && (
                    <div className="vp-row">
                      <span className="vp-label">
                        {t('projects.runningPort')}
                      </span>
                      <span className="vp-value">{project.runningPort}</span>
                    </div>
                  )}
                  <div className="vp-inline">
                    <input
                      className="vp-input vp-input--port"
                      value={draft}
                      placeholder={t('projects.portAuto')}
                      inputMode="numeric"
                      disabled={projectBusy}
                      onChange={(event) => {
                        changePort(project.root, event.target.value);
                      }}
                    />
                    {project.running ? (
                      <button
                        type="button"
                        className="vp-button vp-button--danger"
                        disabled={projectBusy}
                        onClick={() => {
                          stopProject(project);
                        }}
                      >
                        {projectBusy ? t('projects.busy') : t('projects.stop')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="vp-button vp-button--primary"
                        disabled={projectBusy || portInvalid}
                        onClick={() => {
                          startProject(project);
                        }}
                      >
                        {projectBusy ? t('projects.busy') : t('projects.start')}
                      </button>
                    )}
                    {project.url !== undefined && project.url !== '' && (
                      <a
                        className="vp-button"
                        href={project.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t('projects.open')}
                      </a>
                    )}
                  </div>
                  {portInvalid && (
                    <div className="vp-error">{t('projects.invalidPort')}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="vp-section">
        <h3 className="vp-section__title">{t('settings.title')}</h3>
        <div className="vp-card">
          <label className="vp-toggle">
            <input
              type="checkbox"
              className="vp-switch"
              checked={state?.enabled ?? false}
              disabled={controlsDisabled}
              onChange={() => {
                if (state !== null) saveSettings({ enabled: !state.enabled });
              }}
            />
            <span className="vp-toggle__body">
              <span className="vp-label">{t('settings.enabled')}</span>
              <span className="vp-hint">{t('settings.enabledHint')}</span>
            </span>
          </label>
          <div className="vp-field">
            <label className="vp-field__label" htmlFor="vp-theme">
              {t('settings.defaultTheme')}
            </label>
            <input
              id="vp-theme"
              className="vp-input"
              value={themeDraft}
              placeholder={DEFAULT_THEME}
              disabled={controlsDisabled}
              onChange={(event) => {
                dirtyRef.current.theme = true;
                setThemeDraft(event.target.value);
              }}
              onBlur={commitTheme}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitTheme();
              }}
            />
          </div>
          <label className="vp-toggle">
            <input
              type="checkbox"
              className="vp-switch"
              checked={state?.i18n.enabled ?? false}
              disabled={controlsDisabled}
              onChange={() => {
                if (state !== null)
                  saveSettings({ i18n: { enabled: !state.i18n.enabled } });
              }}
            />
            <span className="vp-toggle__body">
              <span className="vp-label">{t('settings.i18n')}</span>
              <span className="vp-hint">{t('settings.i18nHint')}</span>
            </span>
          </label>
        </div>
      </section>

      <section className="vp-section">
        <h3 className="vp-section__title">{t('knowledge.title')}</h3>
        <div className="vp-card">
          <label className="vp-toggle">
            <input
              type="checkbox"
              className="vp-switch"
              checked={state?.knowledge.enabled ?? false}
              disabled={controlsDisabled}
              onChange={() => {
                if (state !== null) {
                  saveSettings({
                    knowledge: { enabled: !state.knowledge.enabled },
                  });
                }
              }}
            />
            <span className="vp-toggle__body">
              <span className="vp-label">{t('knowledge.enabled')}</span>
              <span className="vp-hint">{knowledgeStatus}</span>
            </span>
          </label>
          <label className="vp-toggle">
            <input
              type="checkbox"
              className="vp-switch vp-switch--muted"
              checked={state?.knowledge.exportEnabled ?? false}
              disabled={controlsDisabled}
              onChange={() => {
                if (state !== null) {
                  saveSettings({
                    knowledge: {
                      exportEnabled: !state.knowledge.exportEnabled,
                    },
                  });
                }
              }}
            />
            <span className="vp-toggle__body">
              <span className="vp-label">{t('knowledge.exportEnabled')}</span>
              <span className="vp-hint">{t('knowledge.exportHint')}</span>
            </span>
          </label>
          <div className="vp-field">
            <label className="vp-field__label" htmlFor="vp-budget">
              {t('knowledge.tokenBudget')}
            </label>
            <input
              id="vp-budget"
              className="vp-input vp-input--port"
              value={budgetDraft}
              inputMode="numeric"
              disabled={controlsDisabled}
              onChange={(event) => {
                dirtyRef.current.budget = true;
                setBudgetDraft(event.target.value);
              }}
              onBlur={commitBudget}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitBudget();
              }}
            />
            <span className="vp-hint">{t('knowledge.tokenBudgetHint')}</span>
          </div>
        </div>
      </section>

      <section className="vp-section">
        <h3 className="vp-section__title">{t('autoUpdate.title')}</h3>
        <div className="vp-card">
          <label className="vp-toggle">
            <input
              type="checkbox"
              className="vp-switch"
              checked={autoUpdate?.enabled === true}
              disabled={controlsDisabled}
              onChange={() => {
                if (state !== null) {
                  saveSettings({
                    autoUpdate: { enabled: autoUpdate?.enabled !== true },
                  });
                }
              }}
            />
            <span className="vp-toggle__body">
              <span className="vp-label">{t('autoUpdate.enabled')}</span>
              <span className="vp-hint">{t('autoUpdate.hint')}</span>
            </span>
          </label>
          {pending !== null ? (
            <div className="vp-field">
              <span className="vp-field__label">{t('autoUpdate.pending')}</span>
              <span className="vp-hint">
                {pending.files.length === 0
                  ? pending.at
                  : `${pending.at} · ${pending.files.join(', ')}`}
              </span>
              <span className="vp-hint">{t('autoUpdate.pendingHint')}</span>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
