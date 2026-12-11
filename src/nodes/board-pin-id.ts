/**
 * A saved board's pin id (PO-1634): `board:<board id>`, the node_pins row a
 * board pin is stored under. Pure and import-free, so the server
 * (doc-pins.ts) and the UI (ui/src/lib/app-pins.ts) read this one definition.
 */
export const BOARD_PIN_PREFIX = "board:";

export const boardPinId = (boardId: string): string => `${BOARD_PIN_PREFIX}${boardId}`;

export function boardIdOfPin(nodeId: string): string | null {
  return nodeId.startsWith(BOARD_PIN_PREFIX) && nodeId.length > BOARD_PIN_PREFIX.length
    ? nodeId.slice(BOARD_PIN_PREFIX.length)
    : null;
}
