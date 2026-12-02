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
import { fireEvent, render, waitFor } from '@testing-library/react'
import { PluginSettingsView } from './plugin-settings.tsx'
import { setBoardController } from './board-controller.ts'
import type { BoardController } from './controller.ts'
import { DEFAULT_BRANCH_NAME_PREFIX, MAX_COMPLETED_DISPLAY_LIMIT } from '../shared/protocol.ts'

function fakeController(): BoardController {
  // useSyncExternalStore requires a cached snapshot: the real controller
  // returns the same object until the next state write, so the fake must too.
  const snapshot = {
    ledger: { tasks: [], settings: undefined },
    workspaces: [],
    storage: undefined,
    storageNotice: undefined,
    error: undefined,
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    loadStorage: vi.fn(),
    fetchModelCatalog: async () => [],
    fetchPresetCatalog: async () => ({ presets: [], defaultId: undefined }),
    dismissStorageNotice: vi.fn(),
    checkStorage: async () => true,
    migrateStorage: async () => true,
    updateSettings: async () => true,
  } as unknown as BoardController
}

afterEach(() => {
  setBoardController(undefined)
})

describe('dsh-kanban', () => {
  it('摘要视图只给一行说明且不拉取存储状态', () => {
    const controller = fakeController()
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="summary" />)

    expect(container.querySelector('.dsh-atb-plugin-settings-summary')).not.toBeNull()
    expect(container.querySelector('.dsh-atb-plugin-settings')).toBeNull()
    // Only the page form shows the storage section, so the summary must not
    // issue a storage request of its own.
    expect(controller.loadStorage).not.toHaveBeenCalled()
  })

  it('页面视图渲染看板设置分区并拉取存储状态', () => {
    const controller = fakeController()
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
    const subscribers = new Set<() => void>()
    let settings: Record<string, unknown> = { completedDisplayLimit: 50 }
    let snapshot = {
      ledger: { tasks: [] as unknown[], settings },
      workspaces: [] as unknown[],
      storage: undefined,
      storageNotice: undefined,
      error: undefined,
    }
    const controller = {
      getSnapshot: () => snapshot,
      subscribe: (notify: () => void) => {
        subscribers.add(notify)
        return () => subscribers.delete(notify)
      },
      loadStorage: vi.fn(),
      fetchModelCatalog: async () => [],
      fetchPresetCatalog: async () => ({ presets: [], defaultId: undefined }),
      dismissStorageNotice: vi.fn(),
      checkStorage: async () => true,
      migrateStorage: async () => true,
      updateSettings: async (body: Record<string, unknown>) => {
        settings = { ...settings, ...body }
        snapshot = { ...snapshot, ledger: { tasks: [], settings } }
        for (const notify of subscribers) notify()
        return true
      },
    } as unknown as BoardController
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    // The completed-display limit is the only number input bounded by the
    // completed-limit maximum (the sync panel below the sections has its own).
    const limit = container.querySelector(`input[type="number"][max="${MAX_COMPLETED_DISPLAY_LIMIT}"]`) as HTMLInputElement
    expect(limit).not.toBeNull()
    const saveButton = (): HTMLButtonElement => {
      const footer = container.querySelector('.dsh-atb-modal-foot')
      const buttons = footer === null ? [] : [...footer.querySelectorAll('button')]
      return buttons[buttons.length - 1] as HTMLButtonElement
    }
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(limit, { target: { value: '51' } })
    await waitFor(() => { expect(saveButton().disabled).toBe(false) })

    fireEvent.click(saveButton())
    // The controller re-broadcasts the saved settings, so the draft matches the
    // new baseline again and the form reports clean.
    await waitFor(() => { expect(saveButton().disabled).toBe(true) })
  })

  it('保存失败时在详情页给出可见反馈', async () => {
    // The detail page opens independently of the side panel, so a rejected
    // write must not vanish into the controller's state: the form shows its
    // own failure banner next to the save control.
    const subscribers = new Set<() => void>()
    const snapshot = {
      ledger: { tasks: [] as unknown[], settings: { completedDisplayLimit: 50 } },
      workspaces: [] as unknown[],
      storage: undefined,
      storageNotice: undefined,
      error: undefined,
    }
    const controller = {
      getSnapshot: () => snapshot,
      subscribe: (notify: () => void) => {
        subscribers.add(notify)
        return () => subscribers.delete(notify)
      },
      loadStorage: vi.fn(),
      fetchModelCatalog: async () => [],
      fetchPresetCatalog: async () => ({ presets: [], defaultId: undefined }),
      dismissStorageNotice: vi.fn(),
      checkStorage: async () => true,
      migrateStorage: async () => true,
      updateSettings: async () => false,
    } as unknown as BoardController
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    expect(container.querySelector('.dsh-atb-error')).toBeNull()
    const limit = container.querySelector(`input[type="number"][max="${MAX_COMPLETED_DISPLAY_LIMIT}"]`) as HTMLInputElement
    fireEvent.change(limit, { target: { value: '51' } })
    const footer = container.querySelector('.dsh-atb-modal-foot')
    const buttons = footer === null ? [] : [...footer.querySelectorAll('button')]
    const saveButton = buttons[buttons.length - 1] as HTMLButtonElement
    await waitFor(() => { expect(saveButton.disabled).toBe(false) })

    fireEvent.click(saveButton)
    await waitFor(() => { expect(container.querySelector('.dsh-atb-error')).not.toBeNull() })
  })

  it('分支前缀按宿主归一化规则比较，保存后不残留脏标记', async () => {
    // The host sanitizes the prefix before persisting ("my task" → "my-task"
    // and "" → the default); the draft must be compared the same way or the
    // detail page stays dirty after a successful save.
    const subscribers = new Set<() => void>()
    let settings: Record<string, unknown> = { branchNamePrefix: 'task' }
    let snapshot = {
      ledger: { tasks: [] as unknown[], settings },
      workspaces: [] as unknown[],
      storage: undefined,
      storageNotice: undefined,
      error: undefined,
    }
    const sent: Array<Record<string, unknown>> = []
    const controller = {
      getSnapshot: () => snapshot,
      subscribe: (notify: () => void) => {
        subscribers.add(notify)
        return () => subscribers.delete(notify)
      },
      loadStorage: vi.fn(),
      fetchModelCatalog: async () => [],
      fetchPresetCatalog: async () => ({ presets: [], defaultId: undefined }),
      dismissStorageNotice: vi.fn(),
      checkStorage: async () => true,
      migrateStorage: async () => true,
      updateSettings: async (body: Record<string, unknown>) => {
        sent.push(body)
        settings = { ...settings, ...body }
        snapshot = { ...snapshot, ledger: { tasks: [], settings } }
        for (const notify of subscribers) notify()
        return true
      },
    } as unknown as BoardController
    setBoardController(controller)
    const { container } = render(<PluginSettingsView view="page" />)

    const saveButton = (): HTMLButtonElement => {
      const footer = container.querySelector('.dsh-atb-modal-foot')
      const buttons = footer === null ? [] : [...footer.querySelectorAll('button')]
      return buttons[buttons.length - 1] as HTMLButtonElement
    }
    expect(saveButton().disabled).toBe(true)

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
    await waitFor(() => { expect(saveButton().disabled).toBe(false) })

    fireEvent.click(saveButton())
    await waitFor(() => { expect(saveButton().disabled).toBe(true) })
    expect(sent[0]?.branchNamePrefix).toBe('my-task')
    expect(sent[0]?.branchNameMode).toBe('prefix-id')
    expect(settings.branchNamePrefix).toBe('my-task')

    // Clearing the prefix maps to the default prefix — also clean after save.
    fireEvent.change(prefix, { target: { value: '' } })
    await waitFor(() => { expect(saveButton().disabled).toBe(false) })
    fireEvent.click(saveButton())
    await waitFor(() => { expect(saveButton().disabled).toBe(true) })
    expect(sent[1]?.branchNamePrefix).toBe(DEFAULT_BRANCH_NAME_PREFIX)
  })
})
