/**
 * Register the task board as a DSH sidebar panel through the official slots.
 * The host owns panel visibility, navigation, and the sidebar row.
 *
 * Host contract (0.2.2-rc.5 and 0.2.3-alpha.4 alike): the slot registry is
 * reachable as `ctx.slots` (the renderer's `SlotRegistry`) and provides both
 * `register` (declare one entry) and `inject` (run a callback once the slot
 * is declared). See `docs/compatibility.md` §5 for the evidence.
 *
 * @module dsh-kanban/client/official-panel
 */
import * as React from 'react'
import type { BoardController } from './controller.ts'
import { TaskBoard } from './board/TaskBoard.tsx'
import { translate } from './i18n/runtime.ts'
import { installWindowInset } from './window-inset.ts'
import { makeSessionBoardView, SESSION_BOARD_VIEW_ID, SESSION_BOARD_VIEW_ORDER } from './session-board.tsx'
import { PluginSettingsView } from './plugin-settings.tsx'

/** Panel id shared by the sidebar row and the main-slot occupant. */
export const OFFICIAL_PANEL_ID = 'dsh-kanban'

/**
 * The keyed slot ids the host composes for a bundle row: `<bundle npm name>#<row id>`.
 * The board row id is the same in both installation shapes, but the bundle
 * name differs:
 * - bundle install — the bundle package ships the row
 * - standalone install — the board package ships its own row
 * The host renders the row detail page only when a row-config entry with the
 * matching key exists, so both keys are registered.
 */
export const PLUGIN_ROW_CONFIG_KEYS = [
  '@zhidal/dsh-kanban-bundle#dsh-kanban',
  '@zhidal/dsh-kanban#dsh-kanban',
] as const

/**
 * Narrow face of the ctx.slots service used here.
 *
 * `register` declares one entry into a slot; `inject` runs a callback once
 * the slot itself is declared — the host rejects an entry whose slot is not
 * declared yet (`slot "<name>" is not declared`).
 */
interface SlotsServiceFace {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: (props: never) => React.ReactNode): () => void
}

/** Narrow layout face (ctx.layout) for closing back to the Conversation. */
interface LayoutServiceFace {
  selectPanel(panelId: null): void
}

/**
 * Effect-hook face the runner provides on the client context.
 *
 * `slots` is the DSH 0.2.3-alpha.4 shape (the renderer publishes the slot
 * registry as a context property); `get` is the cordis service lookup that
 * every supported host also answers.
 */
export interface MountContextFace {
  get?(name: string): unknown
  slots?: unknown
}

/** Row order among the global panel rows (插件 sits at 0; ours follows). */
const PANEL_ROW_ORDER = 10

// ---------------------------------------------------------- slot registry

/** Type guard for the host slot registry (both `register` and `inject`). */
function isSlotsService(value: unknown): value is SlotsServiceFace {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { inject?: unknown; register?: unknown }
  return typeof candidate.inject === 'function' && typeof candidate.register === 'function'
}

/**
 * Locate the host slot registry.
 *
 * DSH 0.2.3-alpha.4 publishes the registry as `ctx.slots` — the access path
 * the host's own plugin manager uses — while every supported host also
 * answers the cordis service lookup `ctx.get('slots')`. Prefer the property,
 * fall back to the lookup. Both reads are guarded: a host that never
 * declares the service must surface as "service missing", not as a crash
 * inside the plugin.
 */
function resolveSlotsService(ctx: MountContextFace): SlotsServiceFace | undefined {
  const candidates: unknown[] = []
  try {
    candidates.push(ctx.slots)
  } catch {
    // A context whose service is still pending throws on property access.
  }
  try {
    candidates.push(ctx.get?.('slots'))
  } catch {
    // Same for a throwing service lookup.
  }
  for (const candidate of candidates) {
    if (isSlotsService(candidate)) return candidate
  }
  return undefined
}

/**
 * Declare one slot entry, waiting for the host's own declaration first.
 *
 * The host only accepts an entry whose slot is already declared and throws
 * `slot "<name>" is not declared (a parent entry's children table must
 * declare it)` otherwise. Two of our four slots are declared by other
 * components: `plugins.row.config` is a child of the plugin manager's own
 * `main` entry, and the shell slots come from the layout/sidebar packages —
 * none of which is guaranteed to be applied before this plugin loads.
 *
 * `inject` is the host's waiting primitive: the callback runs once the slot
 * is declared. The host's own plugin manager registers its panels exactly
 * this way on both runtimes —
 *
 *     yield ctx.slots.inject('main', () => ctx.slots.register({ ... }, Page))
 *
 * so the wrapper stays; registering directly would race the declarations.
 */
function registerSlot(
  slots: SlotsServiceFace,
  key: string,
  options: Record<string, unknown>,
  component: (props: never) => React.ReactNode,
): () => void {
  return slots.inject(key, () => slots.register(options, component))
}
// ------------------------------------------------------------------ page

/** Build the board page; the host renderer owns its React root. */
function makeBoardPage(controller: BoardController): (props: Record<string, unknown>) => React.ReactNode {
  return function BoardPage(): React.ReactNode {
    const ref = React.useRef<HTMLDivElement>(null)
    React.useLayoutEffect(() => {
      if (ref.current !== null) return installWindowInset(ref.current)
    }, [])
    return React.createElement(
      'div',
      { 'data-dsh-atb-panel-root': '', ref, className: 'dsh-atb-panel-root' },
      React.createElement(TaskBoard, { controller }),
    )
  }
}

// ------------------------------------------------------------------ icon

/**
 * The sidebar row glyph: the kanban icon plus live status counts from the
 * controller snapshot. Wide sidebar renders the tri-color digit strip
 * beside the icon; the collapsed rail renders a compact
 * todo-count corner badge. The full breakdown rides the tooltip.
 */
function makePanelIcon(controller: BoardController): (props: { size?: number } & Record<string, unknown>) => React.ReactNode {
  return function OfficialPanelIcon(props: { size?: number } & Record<string, unknown>): React.ReactNode {
    const size = typeof props.size === 'number' ? props.size : 16
    const subscribe = React.useCallback((listener: () => void) => controller.subscribe(listener), [controller])
    const getSnapshot = React.useCallback(() => controller.getSnapshot(), [controller])
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    const counts = React.useMemo(() => {
      let todo = 0
      let doing = 0
      let review = 0
      for (const task of state.ledger.tasks) {
        if (task.trashedAt !== undefined) continue
        if (task.status === 'todo') todo++
        else if (task.status === 'in_progress') doing++
        else if (task.status === 'in_review') review++
      }
      return { todo, doing, review }
    }, [state.ledger])
    // Wide/rail mode: the shell row button is 36×36 centered when collapsed —
    // measure it (ResizeObserver; falls back to wide when unavailable).
    const [wide, setWide] = React.useState(true)
    const glyphRef = React.useRef<HTMLSpanElement>(null)
    React.useLayoutEffect(() => {
      const row = glyphRef.current?.closest('button')
      if (row == null || typeof ResizeObserver === 'undefined') return
      const update = () => { setWide(row.clientWidth > 44) }
      update()
      const observer = new ResizeObserver(update)
      observer.observe(row)
      return () => observer.disconnect()
    }, [])
    const title = translate('shared.stats.title', { todo: counts.todo, doing: counts.doing, review: counts.review })
    return React.createElement(
      'span',
      { className: 'dsh-atb-pglyph', ref: glyphRef },
      // Icon + corner badge live in their own positioning layer: the badge
      // anchors to the ICON, while the stats strip (below, absolute) anchors
      // to the shell ROW through the stylesheet's :has() rule — the glyph
      // itself stays static so it never becomes the strip's containing block.
      React.createElement(
        'span',
        { className: 'dsh-atb-picon' },
        React.createElement(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.3,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
          },
          React.createElement('rect', { x: 2, y: 2, width: 12, height: 12, rx: 2 }),
          React.createElement('path', { d: 'M6 2v12M10 2v12' }),
        ),
        !wide && counts.todo > 0
          ? React.createElement('span', { className: 'dsh-atb-pbadge', title, 'aria-hidden': true }, counts.todo)
          : null,
      ),
      // Place the counts at the row's right edge, separated by |.
      wide && (counts.todo > 0 || counts.doing > 0 || counts.review > 0)
        ? React.createElement(
          'span',
          { className: 'dsh-atb-pstats', title, 'aria-hidden': true },
          React.createElement('span', { 'data-stat': 'todo' }, counts.todo),
          React.createElement('span', { className: 'dsh-atb-psep' }, '|'),
          React.createElement('span', { 'data-stat': 'in_progress' }, counts.doing),
          React.createElement('span', { className: 'dsh-atb-psep' }, '|'),
          React.createElement('span', { 'data-stat': 'in_review' }, counts.review),
        )
        : null,
    )
  }
}

// ------------------------------------------------------------------ mount

/**
 * Register the board's four slot entries: the sidebar panel row, the panel
 * page, the conversation view tab and the plugin detail page.
 */
export function mountBoardPanel(ctx: MountContextFace, controller: BoardController): () => void {
  const slots = resolveSlotsService(ctx)
  if (slots === undefined) throw new Error('dsh-kanban requires the DSH panel service (DSH 0.1.7+)')
  const disposers: Array<() => void> = []
  const dispose = () => { for (const cleanup of disposers.splice(0).reverse()) cleanup() }
  try {
    const layout = ctx.get?.('layout') as LayoutServiceFace | undefined
    controller.installCloseRequester(() => { layout?.selectPanel(null) })
    disposers.push(() => { controller.installCloseRequester(undefined) })
    const page = makeBoardPage(controller) as unknown as (props: never) => React.ReactNode
    disposers.push(registerSlot(
      slots, 'main', { name: 'main', key: OFFICIAL_PANEL_ID }, page,
    ))
    const icon = makePanelIcon(controller) as unknown as (props: never) => React.ReactNode
    disposers.push(registerSlot(
      slots, 'sidebar.panellist', { name: 'sidebar.panellist', id: OFFICIAL_PANEL_ID, order: PANEL_ROW_ORDER, label: () => translate('shared.entry.label') }, icon,
    ))
    // The same board as a conversation view tab, scoped to the session's
    // workspace. The host injects the session id into the view props.
    const sessionView = makeSessionBoardView(controller) as unknown as (props: never) => React.ReactNode
    disposers.push(registerSlot(
      slots, 'conversation.view', {
        name: 'conversation.view',
        id: SESSION_BOARD_VIEW_ID,
        order: SESSION_BOARD_VIEW_ORDER,
        label: () => translate('session.board.title'),
        inject: (sessionId: string) => ({ sessionId }),
      },
      sessionView,
    ))
    // The board settings live on the plugin detail page (the board modal is
    // gone): the host renders this keyed slot inside the row's detail page.
    // One registration per installation shape — the host looks the row up by
    // `<bundle npm name>#<row id>`, and the bundle name differs between the
    // bundle install and the standalone install. No `children` declaration:
    // a child namespace name must be unique per slot, and one entry per
    // installation shape would collide on the same child name.
    const settingsView = PluginSettingsView as unknown as (props: never) => React.ReactNode
    for (const key of PLUGIN_ROW_CONFIG_KEYS) {
      disposers.push(registerSlot(
        slots, 'plugins.row.config', { name: 'plugins.row.config', key }, settingsView,
      ))
    }
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
