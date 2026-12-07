/**
 * Browser half entry for dsh-kanban: wires the route client and the
 * board controller, exposes the model catalog (via the host's models Remote
 * namespace when available, with the legacy faces as fallback), and registers
 * the official board panel.
 *
 * Failure policy: panel registration problems are logged, never thrown — the web
 * shell fails the whole boot when a plugin apply throws.
 *
 * Export shape: `name` / `inject` / `apply`, no default.
 *
 * @module dsh-kanban/client
 */
import { createClient } from './api.ts'
import { setBoardController } from './board-controller.ts'
import { BoardController } from './controller.ts'
import { disposeI18n, initI18n } from './i18n/runtime.ts'
import { createModelCatalogLoader } from './model-catalog.ts'
import { injectStyles } from './styles.ts'
import { mountBoardPanel } from './official-panel.tsx'
import { createSessionJumper, type SessionsServiceFace, type UiWorkspaceFace, type WorkspacesServiceFace } from './session-jump.ts'

/** Client plugin name. */
export const name = 'dsh-kanban/client'

/** Required client services (fiber inject waiting). */
export const inject = ['slots']

/** Narrow connection face for the model catalog + preset roster. */
interface ConnectionFace {
  api: {
    llm: {
      models(payload: Record<string, never>): Promise<{
        result: {
          ok: true
          value: {
            groups: Array<{
              id: string
              name: string
              models: Array<{
                id: string
                name?: string
                reasoning?: {
                  efforts: Array<{ id: string; name: string; description?: string }>
                  defaultEffort?: string
                }
              }>
            }>
          }
        } | { ok: false }
      }>
    }
    agentPresets?: {
      list(payload: Record<string, never>): Promise<{ result: { ok: true; value: { presets: Array<{ id: string; name?: string; isDefault: boolean }> } } | { ok: false } }>
    }
  }
}

/** Effect-hook face the runner provides on the client context. */
interface ClientContextFace {
  get?(name: string): unknown
  effect?(fn: () => unknown, label?: string): void
}

/**
 * Client entry: installs styles, starts the controller, registers the panel.
 * @param ctx - the cordis client context.
 */
export function apply(ctx: ClientContextFace): void {
  try {
    injectStyles()
    // Locale source (设置 → 通用设置 → 语言): soft-attached — absent on
    // compositions without the DSH locale plugin, where the fallback
    // (<html lang> / navigator) takes over. Never a hard inject. The getter
    // rides along (issue #16): our client bundle can activate
    // BEFORE the locale service provides — the runtime
    // re-polls it for ~2s and watches <html lang> until it does.
    initI18n(ctx.get?.('locale'), () => ctx.get?.('locale'))
    const client = createClient()
    const controller = new BoardController(client)
    // The plugin detail page renders the board settings with this same
    // controller (one ledger state, one SSE stream).
    setBoardController(controller)

    // Model catalog for the composer (0.5.5): multi-tier discovery, newest
    // host face first — DSH 0.2.3 alpha's `remote.models.catalog()` — then
    // the pre-alpha remote faces, then this plugin's own host endpoint. The
    // chain lives in ./model-catalog.ts so every tier stays unit-testable.
    controller.installModelCatalog(createModelCatalogLoader(ctx, () => client.modelCatalog()))

    // Preset roster for the composer (0.3.3 / 0.5.5)
    type PresetRow = { id: string; name?: string }
    controller.installPresetRoster(async (): Promise<{ presets: PresetRow[]; defaultId?: string }> => {
      // 1. DSH Remote RPC: ctx.get('remote')?.agentPresets?.list()
      try {
        const remote = (ctx.get?.('remote') ?? (ctx as Record<string, unknown>).remote) as {
          agentPresets?: { list: () => Promise<{ ok: boolean; value?: { presets: Array<{ id: string; name?: string; isDefault?: boolean }> } } | { result: { ok: true; value: { presets: Array<{ id: string; name?: string; isDefault?: boolean }> } } }> }
        } | undefined
        if (remote?.agentPresets?.list !== undefined) {
          const res = await remote.agentPresets.list()
          const rawPresets = (res as { ok?: boolean; value?: { presets?: Array<{ id: string; name?: string; isDefault?: boolean }> } }).ok === true
            ? (res as { value: { presets: Array<{ id: string; name?: string; isDefault?: boolean }> } }).value.presets
            : (res as { result?: { ok?: boolean; value?: { presets?: Array<{ id: string; name?: string; isDefault?: boolean }> } } }).result?.ok === true
              ? (res as { result: { value: { presets: Array<{ id: string; name?: string; isDefault?: boolean }> } } }).result.value.presets
              : undefined
          if (rawPresets !== undefined && rawPresets.length > 0) {
            const presets = rawPresets.map(p => ({ id: p.id, name: p.name }))
            const def = rawPresets.find(p => p.isDefault)
            return { presets, ...(def !== undefined ? { defaultId: def.id } : {}) }
          }
        }
      } catch { /* try next */ }

      // 2. Legacy connection.api
      try {
        const connection = (ctx.get?.('connection') ?? (ctx as Record<string, unknown>).connection) as {
          api?: {
            agentPresets?: {
              list: (payload: Record<string, never>) => Promise<{ result: { ok: true; value: { presets: Array<{ id: string; name?: string; isDefault: boolean }> } } | { ok: false } }>
            }
          }
        } | undefined
        if (connection?.api?.agentPresets?.list !== undefined) {
          const res = await connection.api.agentPresets.list({})
          if (res.result.ok && res.result.value?.presets !== undefined && res.result.value.presets.length > 0) {
            const presets = res.result.value.presets.map(p => ({ id: p.id, name: p.name }))
            const def = res.result.value.presets.find(p => p.isDefault)
            return { presets, ...(def !== undefined ? { defaultId: def.id } : {}) }
          }
        }
      } catch { /* try next */ }

      // 3. Taskboard host endpoint: /dsh-kanban/model-catalog
      try {
        const res = await client.modelCatalog()
        if (res.presets !== undefined && res.presets.length > 0) {
          return { presets: res.presets, ...(res.defaultPresetId !== undefined ? { defaultId: res.defaultPresetId } : {}) }
        }
      } catch { /* none */ }

      return { presets: [] }
    })

    // Session navigation for execution rows: resolved LAZILY on every jump —
    // apply may run before the runtime provides the services, and a captured
    // undefined would permanently disable the jump. The navigation owner is
    // uiWorkspace (DSH 0.1.6+; sessions.open was removed there), passed as a
    // third accessor so the jumper can fall back on runtimes that still ship
    // the legacy selector. On a platform with neither, the jump degrades to an
    // 'unavailable' notice instead of failing.
    controller.installSessionJumper(createSessionJumper({
      getSessions: () => ctx.get?.('sessions') as SessionsServiceFace | undefined,
      getWorkspaces: () => ctx.get?.('workspaces') as WorkspacesServiceFace | undefined,
      getUiWorkspace: () => ctx.get?.('uiWorkspace') as UiWorkspaceFace | undefined,
    }))
    controller.installSessionTitles(() => {
      const sessions = ctx.get?.('sessions') as SessionsServiceFace | undefined
      return (sessions?.list.getSnapshot().byId ?? {}) as Record<string, { displayTitle?: string; title?: string }>
    })

    controller.start()
    const disposers: Array<() => void> = []
    try {
      // The host owns panel registration and visibility.
      disposers.push(mountBoardPanel(ctx, controller))
    } catch (error) {
      // DOM failures degrade the board, never the GUI.
      console.error('[dsh-kanban] mount failed:', error)
    }
    // cordis effect semantics: the callback runs immediately and its RETURN
    // VALUE is the disposer (family-plugin precedent: () => () => {...}).
    // A single-layer arrow here executes the teardown immediately.
    // The stylesheet itself is NOT removed here: the HMR driver owns removal
    // of tagged styles on this plugin's rebuild (and a self-removal could
    // race a same-lifetime re-apply); its rules are dsh-atb-* scoped, so a
    // leftover tag after a full disable is inert.
    ctx.effect?.(() => () => {
      for (const d of disposers.splice(0)) d()
      controller.dispose()
      // A disposed controller must not stay reachable from the detail page.
      setBoardController(undefined)
      disposeI18n()
    }, 'dsh-kanban: client mount')
  } catch (error) {
    console.error('[dsh-kanban] client half failed to start:', error)
  }
}
