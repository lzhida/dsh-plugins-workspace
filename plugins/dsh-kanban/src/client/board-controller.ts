/**
 * Shared handle to the live board controller.
 *
 * The board panel and the plugin detail page are two different surfaces in
 * the same browser half; both must talk to ONE controller so the settings
 * form sees the same ledger state (and the same SSE stream) as the board.
 *
 * @module dsh-kanban/client/board-controller
 */
import type { BoardController } from './controller.ts'

let current: BoardController | undefined

/**
 * Publish the controller created by the client entry.
 * @param controller - the live board controller, or `undefined` once the
 * client half tears down (a disposed controller must not be handed out).
 */
export function setBoardController(controller: BoardController | undefined): void {
  current = controller
}

/**
 * Read the live board controller.
 * @returns the controller, or `undefined` before the client half booted.
 */
export function getBoardController(): BoardController | undefined {
  return current
}
