/**
 * «معاملاتي» — the board (Kanban) view (Phase 4, §18.5): columns are the six phases of the cycle and the two side
 * tracks; a card is one part (an award with its contract and project) under the heading of its mother. A transaction
 * with no part yet is one card itself, and a buyer's lines still in competition after a partial award are one card in
 * «sourcing». The board only shows: no card moves a state; a card's action is the same «next» the table shows.
 * Shared by the server (which counts and builds the cards) and the page (which words the columns).
 */
import { TX_PHASE_KEYS, phaseOf, type TxPhase } from "./txPhases";

export const BOARD_COLUMNS = [...TX_PHASE_KEYS, "held", "ended"] as const;
export type BoardColumn = TxPhase | "held" | "ended";

/** The column of one stage: its phase, «held» for a disputed part, «ended» for cancelled, no award, not awarded. */
export function boardColumnOf(stage: string): BoardColumn {
  return phaseOf(stage) ?? (stage === "held" ? "held" : "ended");
}

/** What the board needs to know of one transaction to count its cards (a few fields of the list summary). */
export type BoardFacts = { stage: string; summary: Partial<Record<string, number>>; remaining: string | null };

/**
 * The cards one transaction puts on the board, per column. Cancelled parts are shown only where finished
 * transactions are looked at (the «closed» and «all» tabs): elsewhere they would crowd the live work.
 */
export function cardsPerColumn(f: BoardFacts, showCancelled: boolean): Partial<Record<BoardColumn, number>> {
  const out: Partial<Record<BoardColumn, number>> = {};
  const add = (col: BoardColumn, n: number) => { if (n > 0) out[col] = (out[col] ?? 0) + n; };
  const parts = Object.entries(f.summary).filter(([, n]) => (n ?? 0) > 0);
  if (!parts.length) { add(boardColumnOf(f.stage), 1); return out; }
  for (const [stage, n] of parts) if (stage !== "cancelled" || showCancelled) add(boardColumnOf(stage), n ?? 0);
  if (f.remaining) add(boardColumnOf(f.remaining), 1);
  return out;
}
