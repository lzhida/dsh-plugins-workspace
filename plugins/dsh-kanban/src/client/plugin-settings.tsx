/**
 * Plugin detail-page settings contribution.
 *
 * The host renders this inside the plugin manager's detail page (the
 * `plugins.row.config` keyed slot). The board keeps its own settings store on
 * the host side, so the form renders the sections the board used to render in
 * its settings modal and saves through the controller — the host form channel
 * is not used (same approach as the reference plugin).
 *
 * The host looks the row up by `<bundle npm name>#<row id>`, so the slot is
 * registered once per installation shape (see `PLUGIN_ROW_CONFIG_KEYS`).
 *
 * @module dsh-kanban/client/plugin-settings
 */
import { useEffect } from 'react'
import { getBoardController } from './board-controller.ts'
import { ExternalSyncPanel } from './board/ExternalSyncPanel.tsx'
import { SettingsSections } from './board/SettingsSections.tsx'
import type { BoardController } from './controller.ts'
import { useT } from './i18n/runtime.ts'

/** The props the host hands to a configuration contribution. */
export interface PluginSettingsViewProps {
  /** `summary` renders the one-liner, `page` renders the form. */
  readonly view?: 'summary' | 'page'
}

/**
 * Load the storage status once the page form mounts: the storage section
 * needs the current directory before it can offer its actions.
 * @param controller - the live board controller.
 */
function useStorageStatus(controller: BoardController): void {
  useEffect(() => {
    controller.loadStorage()
  }, [controller])
}

/**
 * The page form: sections + the external-sync panel, bound to one controller.
 * @param controller - the live board controller.
 */
function PluginSettingsPage({ controller }: { controller: BoardController }) {
  useStorageStatus(controller)
  const t = useT()
  return (
    <div className="dsh-atb-plugin-settings">
      <h4>{t('plugin.settings.title')}</h4>
      <p className="dsh-atb-isolation-note">{t('plugin.settings.hint')}</p>
      <SettingsSections controller={controller} />
      <ExternalSyncPanel />
    </div>
  )
}

/**
 * The board settings contribution for the plugin detail page.
 * @param props - the host-provided view selector.
 */
export function PluginSettingsView({ view }: PluginSettingsViewProps) {
  const t = useT()
  const controller = getBoardController()

  if (view === 'summary') {
    return <span className="dsh-atb-plugin-settings-summary">{t('plugin.settings.summary')}</span>
  }

  if (controller === undefined) {
    return <p className="dsh-atb-isolation-note">{t('plugin.settings.unavailable')}</p>
  }

  return <PluginSettingsPage controller={controller} />
}
