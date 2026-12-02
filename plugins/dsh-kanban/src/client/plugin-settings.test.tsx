// @vitest-environment jsdom
/**
 * Tests for the plugin detail-page settings contribution.
 *
 * The board keeps its settings on the host side, so the contribution renders
 * the shared sections and saves through the controller — the host form
 * channel is deliberately not used.
 *
 * @module dsh-kanban/client/plugin-settings.test
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { PluginSettingsView } from './plugin-settings.tsx'
import { setBoardController } from './board-controller.ts'
import type { BoardController, ControllerState } from './controller.ts'
import { translate } from './i18n/runtime.ts'
import { UNAUTHORIZED_PREFIX } from './http-key.ts'
import type { UpdateSettingsBody } from '../shared/api.ts'
import { DEFAULT_BRANCH_NAME_PREFIX, MAX_COMPLETED_DISPLAY_LIMIT, emptyLedger, type BoardSettings } from '../shared/protocol.ts'

interface FakeOptions {
  /** Settings the fake ledger carries (the form's baseline). */
  settings?: BoardSettings
  /** A transport error parked in the controller state. */
  error?: string
  /** The key gate rejected us (rotated key / stale page). */
  authExpired?: boolean
  /** `updateSettings` resolves false → the write is rejected. */
  updateRejected?: boolean
}

interface FakeHandle {
  controller: BoardController
  /** Bodies handed to `updateSettings`, in call order. */
  sent: UpdateSettingsBody[]
}

/**
 * A controller double whose snapshot carries every `ControllerState` field the
 * type demands — a missing field is a compile error here, so the fake cannot
 * drift away from the real shape without the suite noticing.
 */
function fakeController(options: FakeOptions = {}): FakeHandle {
  const listeners = new Set<() => void>()
  const sent: UpdateSettingsBody[] = []
  let settings: BoardSettings = { ...(options.settings ?? {}) }
  const build = (): ControllerState => ({
    ledger: { ...emptyLedger(), settings },
    workspaces: [],
    filters: { urgencies: [] },
    search: '',
    sortBy: 'default',
    doneCollapsed: false,
    backlogCollapsed: false,
    todoCollapsed: false,
    collapsedWorkspaceGroups: [],
    composerOpen: false,
    secondaryOpen: false,
    diagOpen: false,
    queueOpen: false,
    templates: [],
    tplManagerOpen: false,
    importOpen: false,
    error: options.error,
    authExpired: options.authExpired,
  })
  // useSyncExternalStore requires a cached snapshot: the real controller
  // returns the same object until the next state write, so the fake must too.
  let snapshot = build()
  const controller = {
    getSnapshot: () => snapshot,
    subscribe: (notify: () => void) => {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    loadStorage: vi.fn(),
    fetchModelCatalog: async () => [],
    fetchPresetCatalog: async () => ({ presets: [], defaultId: undefined }),
    dismissStorageNotice: vi.fn(),
    checkStorage: async () => true,
    migrateStorage: async () => true,
    updateSettings: async (body: UpdateSettingsBody) => {
      sent.push(body)
      if (options.updateRejected === true) return false
      settings = { ...settings, ...body } as BoardSettings
      snapshot = build()
      for (const notify of listeners) notify()
      return true
    },
  } as unknown as BoardController
  return { controller, sent }
}

/** The footer save button (the last button of the settings footer). */
function saveButton(container: HTMLElement): HTMLButtonElement {
  const footer = container.querySelector('.dsh-atb-modal-foot')
  const buttons = footer === null ? [] : [...footer.querySelectorAll('button')]
  return buttons[buttons.length - 1] as HTMLButtonElement
}

/** The completed-display limit input (the only number input bounded by it). */
function completedLimitInput(container: HTMLElement): HTMLInputElement {
  return container.querySelector(`input[type="number"][max="${MAX_COMPLETED_DISPLAY_LIMIT}"]`) as HTMLInputElement
}

afterEach(() => {
  // RTL's auto-cleanup only registers when a global afterEach exists, and this
  // repo runs vitest without globals — unmount explicitly.
  cleanup()
  vi.restoreAllMocks()
  setBoardController(undefined)
})

describe('dsh-kanban', () => {
  it('摘要视图只给一行说明且不拉取存储状态', () => {
    const { controller } = fakeController()
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="summary" />)

    expect(container.querySelector('.dsh-atb-plugin-settings-summary')).not.toBeNull()
    expect(container.querySelector('.dsh-atb-plugin-settings')).toBeNull()
    // Only the page form shows the storage section, so the summary must not
    // issue a storage request of its own.
    expect(controller.loadStorage).not.toHaveBeenCalled()
  })

  it('页面视图渲染看板设置分区并拉取存储状态', () => {
    const { controller } = fakeController()
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    expect(container.querySelector('.dsh-atb-plugin-settings')).not.toBeNull()
    // The settings sections render as diagnostic sections (dependency gates,
    // language, workspace, branch naming, sync, model, permission, schedule,
    // completed limit, storage).
    expect(container.querySelectorAll('.dsh-atb-diag-sec').length).toBeGreaterThanOrEqual(8)
    expect(controller.loadStorage).toHaveBeenCalledTimes(1)
  })

  it('看板尚未就绪时给出提示而不是空白', () => {
    setBoardController(undefined)
    const { container } = render(<PluginSettingsView view="page" />)

    expect(container.querySelector('.dsh-atb-plugin-settings')).toBeNull()
    expect(container.querySelector('.dsh-atb-isolation-note')).not.toBeNull()
  })

  it('保存成功后脏标记复位', async () => {
    const { controller } = fakeController({ settings: { completedDisplayLimit: 50 } })
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    const limit = completedLimitInput(container)
    expect(limit).not.toBeNull()
    expect(saveButton(container).disabled).toBe(true)

    fireEvent.change(limit, { target: { value: '51' } })
    await waitFor(() => { expect(saveButton(container).disabled).toBe(false) })

    fireEvent.click(saveButton(container))
    // The controller re-broadcasts the saved settings, so the draft matches the
    // new baseline again and the form reports clean.
    await waitFor(() => { expect(saveButton(container).disabled).toBe(true) })
  })

  it('保存失败时在详情页给出可见反馈', async () => {
    // The detail page opens independently of the side panel, so a rejected
    // write must not vanish into the controller's state: the form shows its
    // own failure banner next to the save control.
    const { controller } = fakeController({ settings: { completedDisplayLimit: 50 }, updateRejected: true })
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    expect(container.querySelector('.dsh-atb-error')).toBeNull()
    fireEvent.change(completedLimitInput(container), { target: { value: '51' } })
    await waitFor(() => { expect(saveButton(container).disabled).toBe(false) })

    fireEvent.click(saveButton(container))
    await waitFor(() => { expect(container.querySelector('.dsh-atb-error')).not.toBeNull() })
    expect(container.querySelector('.dsh-atb-error')?.textContent).toContain(translate('set.save.failed'))
  })

  it('详情页在凭据失效时给出横幅与刷新引导', () => {
    // A rotated key parks the controller in `authExpired`; the detail page
    // must show the shared banner with the reload hint instead of an empty
    // form or a raw error string.
    const { controller } = fakeController({ settings: { completedDisplayLimit: 50 }, authExpired: true })
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    const banner = container.querySelector('.dsh-atb-error')
    expect(banner).toBeTruthy()
    expect(banner?.getAttribute('role')).toBe('alert')
    expect(banner?.textContent).toContain(translate('auth.expired'))
    // The banner offers the reload action so the user can pick up the new key.
    // jsdom cannot intercept `location.reload`, so only the affordance is
    // asserted here — the navigation itself needs a real browser.
    const reload = banner?.querySelector('button')
    expect(reload).toBeTruthy()
    expect(reload?.textContent).toBe(translate('auth.reload'))
  })

  it('凭据失效的错误文案同样归到刷新引导而不是裸错误', () => {
    // The controller parks an unauthorized failure as a plain error string
    // (no `authExpired` flag) when the request itself was rejected; the
    // detail page must recognize the prefix and show the reload banner
    // instead of dumping the raw transport message at the user.
    const { controller } = fakeController({
      settings: { completedDisplayLimit: 50 },
      error: `${UNAUTHORIZED_PREFIX}missing meta — reload the page from the DSH host`,
    })
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    const banner = container.querySelector('.dsh-atb-error')
    expect(banner?.textContent).toContain(translate('auth.expired'))
    expect(banner?.textContent).not.toContain(UNAUTHORIZED_PREFIX)
    expect(banner?.querySelector('button')?.textContent).toBe(translate('auth.reload'))
  })

  it('分支前缀按宿主归一化规则比较，保存后不残留脏标记', async () => {
    // The host sanitizes the prefix before persisting ("my task" → "my-task"
    // and "" → the default); the draft must be compared the same way or the
    // detail page stays dirty after a successful save.
    const { controller, sent } = fakeController({ settings: { branchNamePrefix: 'task' } })
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    expect(saveButton(container).disabled).toBe(true)

    // A prefix the host would sanitize: dirty (differs from the stored value)
    // but compared against the normalized form, and saved in normalized form.
    // The prefix input only exists for the `prefix-*` presets (default is
    // `title-id`), so switch the preset first. The first `select` in the form
    // is the language preference; the branch preset is the one whose option
    // values are the BranchNameMode values.
    const modeSelect = [...container.querySelectorAll<HTMLSelectElement>('.dsh-atb-diag-sec select.dsh-atb-input')]
      .find(select => [...select.options].some(option => option.value === 'prefix-id'))
    expect(modeSelect).toBeDefined()
    fireEvent.change(modeSelect as HTMLSelectElement, { target: { value: 'prefix-id' } })
    const prefix = container.querySelector('.dsh-atb-diag-sec input.dsh-atb-input[maxlength="20"]') as HTMLInputElement
    expect(prefix).not.toBeNull()
    fireEvent.change(prefix, { target: { value: 'my task' } })
    // Switching the preset alone already makes the form dirty; the prefix edit
    // keeps it dirty. Wait for the enabled save button, then save both.
    await waitFor(() => { expect(saveButton(container).disabled).toBe(false) })

    fireEvent.click(saveButton(container))
    await waitFor(() => { expect(saveButton(container).disabled).toBe(true) })
    expect(sent[0]?.branchNamePrefix).toBe('my-task')
    expect(sent[0]?.branchNameMode).toBe('prefix-id')

    // Clearing the prefix maps to the default prefix — also clean after save.
    fireEvent.change(prefix, { target: { value: '' } })
    await waitFor(() => { expect(saveButton(container).disabled).toBe(false) })
    fireEvent.click(saveButton(container))
    await waitFor(() => { expect(saveButton(container).disabled).toBe(true) })
    expect(sent[1]?.branchNamePrefix).toBe(DEFAULT_BRANCH_NAME_PREFIX)
  })
})
