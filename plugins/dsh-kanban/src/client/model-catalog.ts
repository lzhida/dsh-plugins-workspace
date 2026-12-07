/**
 * Model catalog discovery for the composer (browser half).
 *
 * The catalog has moved across host releases, so discovery is a fallback
 * chain over every face that may still carry it, newest first:
 *   1. `remote.models.catalog()` — DSH 0.2.3 alpha's `models` Remote
 *      namespace (owner: `@deepseek-ai/dsh-api-settings-controller`,
 *      authorization name `models/catalog`, payload type `ModelCatalog`).
 *   2. `ctx.get('modelDirectories')?.catalog?.load()` — the runtime's
 *      ui-model-selection service.
 *   3. `remote.session.modelCatalog()` — the pre-alpha host face.
 *   4. `remote.llm.models({})` — the pre-alpha `llm` namespace.
 *   5. `connection.api.llm.models({})` — the legacy connection face.
 *   6. `/dsh-kanban/model-catalog` — this plugin's own host endpoint.
 *
 * Every tier is optional: a host exposing none of them yields an empty
 * catalog, and a tier that throws, answers with a failure envelope, or
 * carries no groups hands over to the next one. The chain therefore reads
 * identically on the stable host and on the alpha host — only the first tier
 * that actually answers changes which source the rows come from.
 *
 * @module dsh-kanban/client/model-catalog
 */

/** One composer row: a model of one provider, with its reasoning efforts. */
export interface ModelCatalogRow {
  provider: string
  model: string
  name?: string
  description?: string
  reasoning?: {
    efforts: Array<{ id: string; name: string; description?: string }>
    defaultEffort?: string
  }
}

/**
 * One provider group as the host describes it.
 *
 * Structural mirror of the host's catalog vocabulary: the alpha
 * `ModelProviderGroup` (`@deepseek-ai/dsh-api-settings-controller/types`) and
 * the pre-alpha group shape agree on `id` + `models[]`, and every member the
 * composer consumes is optional there, so one mirror covers both.
 */
export interface ModelCatalogGroupLike {
  id: string
  name?: string
  models: Array<{
    id: string
    name?: string
    description?: string
    reasoning?: {
      efforts: Array<{ id: string; name: string; description?: string }>
      defaultEffort?: string
    }
  }>
}

/** The catalog payload the host hands back (only the groups are consumed). */
export interface ModelCatalogLike {
  groups?: ModelCatalogGroupLike[]
}

/** The host face this plugin resolves remote namespaces through. */
interface RemoteFace {
  models?: {
    catalog?: () => Promise<unknown>
  }
  session?: {
    modelCatalog?: () => Promise<unknown>
  }
  llm?: {
    models?: (payload: Record<string, never>) => Promise<unknown>
  }
}

/** The runtime's ui-model-selection face. */
interface ModelDirectoriesFace {
  catalog?: {
    load?: () => Promise<unknown>
  }
}

/** The legacy connection face. */
interface ConnectionFace {
  api?: {
    llm?: {
      models?: (payload: Record<string, never>) => Promise<unknown>
    }
  }
}

/** The client context slice the discovery chain needs. */
export interface ModelCatalogContextFace {
  get?(name: string): unknown
}

/** The plugin's own host endpoint payload (only `models` is consumed). */
export interface HostCatalogFace {
  models?: ModelCatalogRow[]
}

/**
 * Flatten provider groups into composer rows.
 * @param groups - the provider groups the host reported.
 * @returns one row per model, provider-scoped.
 */
export function rowsFromGroups(groups: readonly ModelCatalogGroupLike[] | undefined): ModelCatalogRow[] {
  const out: ModelCatalogRow[] = []
  for (const group of groups ?? []) {
    for (const model of group.models ?? []) {
      out.push({
        provider: group.id,
        model: model.id,
        ...(model.name !== undefined ? { name: model.name } : {}),
        ...(model.description !== undefined ? { description: model.description } : {}),
        ...(model.reasoning !== undefined
          ? {
              reasoning: {
                efforts: model.reasoning.efforts.map(effort => ({
                  id: effort.id,
                  name: effort.name,
                  ...(effort.description !== undefined ? { description: effort.description } : {}),
                })),
                ...(model.reasoning.defaultEffort !== undefined
                  ? { defaultEffort: model.reasoning.defaultEffort }
                  : {}),
              },
            }
          : {}),
      })
    }
  }
  return out
}

/**
 * Unwrap a Remote answer: the host answers `{ ok: true, value }` and some
 * pre-alpha faces wrap that envelope once more in `{ result }`.
 * @param res - the raw answer of a remote call.
 * @returns the payload, or undefined when the call failed or answered another
 *   shape.
 */
function unwrapRemoteValue(res: unknown): ModelCatalogLike | undefined {
  if (typeof res !== 'object' || res === null) return undefined
  const direct = res as { ok?: boolean; value?: unknown }
  if (direct.ok === true && isCatalog(direct.value)) return direct.value
  const nested = (res as { result?: { ok?: boolean; value?: unknown } }).result
  if (nested?.ok === true && isCatalog(nested.value)) return nested.value
  return undefined
}

/**
 * Whether a payload carries a catalog (the alpha catalog always has
 * `groups`; some hosts omit it when empty).
 * @param value - the unwrapped payload candidate.
 * @returns true when the payload is a catalog object.
 */
function isCatalog(value: unknown): value is ModelCatalogLike {
  if (typeof value !== 'object' || value === null) return false
  const groups = (value as { groups?: unknown }).groups
  return groups === undefined || Array.isArray(groups)
}

/**
 * Run one tier of the chain, turning a throw into "no answer".
 * @param run - the tier body.
 * @returns the tier's answer, or undefined when it failed.
 */
async function attempt<T>(run: () => Promise<T | undefined>): Promise<T | undefined> {
  try {
    return await run()
  } catch {
    return undefined
  }
}

/**
 * Read the remote namespaces off the client context.
 * @param ctx - the client context.
 * @returns the remote face, when the runtime provides one.
 */
function remoteFace(ctx: ModelCatalogContextFace): RemoteFace | undefined {
  return (ctx.get?.('remote') ?? (ctx as Record<string, unknown>).remote) as RemoteFace | undefined
}

/**
 * Build the model catalog loader the controller installs.
 *
 * The chain order is the contract: the alpha `models` namespace is consulted
 * first, then the ui-model-selection service, then the two pre-alpha remote
 * faces, then the legacy connection face, and finally this plugin's own host
 * endpoint. A tier only wins when it answers with at least one row.
 * @param ctx - the client context.
 * @param hostCatalog - the plugin's own host endpoint caller.
 * @returns the loader the controller calls for composer rows.
 */
export function createModelCatalogLoader(
  ctx: ModelCatalogContextFace,
  hostCatalog: () => Promise<HostCatalogFace>,
): () => Promise<ModelCatalogRow[]> {
  return async () => {
    const remote = remoteFace(ctx)

    // 1. DSH 0.2.3 alpha: models Remote namespace (models/catalog).
    const fromModels = await attempt(async () => {
      if (remote?.models?.catalog === undefined) return undefined
      const catalog = unwrapRemoteValue(await remote.models.catalog())
      if (catalog === undefined) return undefined
      return rowsFromGroups(catalog.groups)
    })
    if (fromModels !== undefined && fromModels.length > 0) return fromModels

    // 2. DSH ui-model-selection service.
    const fromDirectories = await attempt(async () => {
      const dirs = (ctx.get?.('modelDirectories')
        ?? (ctx as Record<string, unknown>).modelDirectories) as ModelDirectoriesFace | undefined
      if (dirs?.catalog?.load === undefined) return undefined
      const res = await dirs.catalog.load() as { groups?: ModelCatalogGroupLike[] } | undefined
      if (res?.groups === undefined || res.groups.length === 0) return undefined
      return rowsFromGroups(res.groups)
    })
    if (fromDirectories !== undefined && fromDirectories.length > 0) return fromDirectories

    // 3. Pre-alpha remote face: session.modelCatalog().
    const fromSession = await attempt(async () => {
      if (remote?.session?.modelCatalog === undefined) return undefined
      const res = await remote.session.modelCatalog() as {
        ok?: boolean
        value?: { groups?: ModelCatalogGroupLike[] }
      } | undefined
      if (res?.ok !== true || res.value?.groups === undefined || res.value.groups.length === 0) {
        return undefined
      }
      return rowsFromGroups(res.value.groups)
    })
    if (fromSession !== undefined && fromSession.length > 0) return fromSession

    // 4. Pre-alpha remote face: llm.models().
    const fromLlm = await attempt(async () => {
      if (remote?.llm?.models === undefined) return undefined
      const res = await remote.llm.models({}) as {
        result?: { ok?: boolean; value?: { groups?: ModelCatalogGroupLike[] } }
      } | undefined
      const groups = res?.result?.ok === true ? res.result.value?.groups : undefined
      if (groups === undefined || groups.length === 0) return undefined
      return rowsFromGroups(groups)
    })
    if (fromLlm !== undefined && fromLlm.length > 0) return fromLlm

    // 5. Legacy connection face.
    const fromConnection = await attempt(async () => {
      const connection = (ctx.get?.('connection')
        ?? (ctx as Record<string, unknown>).connection) as ConnectionFace | undefined
      if (connection?.api?.llm?.models === undefined) return undefined
      const res = await connection.api.llm.models({}) as {
        result?: { ok?: boolean; value?: { groups?: ModelCatalogGroupLike[] } }
      } | undefined
      const groups = res?.result?.ok === true ? res.result.value?.groups : undefined
      if (groups === undefined || groups.length === 0) return undefined
      return rowsFromGroups(groups)
    })
    if (fromConnection !== undefined && fromConnection.length > 0) return fromConnection

    // 6. This plugin's own host endpoint: /dsh-kanban/model-catalog.
    const fromHost = await attempt(async () => {
      const res = await hostCatalog()
      if (res.models === undefined || res.models.length === 0) return undefined
      return res.models
    })
    if (fromHost !== undefined && fromHost.length > 0) return fromHost

    return []
  }
}
