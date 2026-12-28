/**
 * «معاملاتي»: the six phases of a transaction's cycle, each a group of the engine's stages (server/domain/transactionStage).
 * Shared by the server filter and the page, so a phase means the same thing on both sides. The side tracks (held,
 * cancelled, no award, not awarded) are not phases: they are reached through the «held» and «closed» tabs.
 */
export const TX_PHASES = {
  sourcing: ["draft", "approval", "competition", "evaluation"],
  contracting: ["contract"],
  preparation: ["preparation"],
  execution: ["execution"],
  delivery: ["delivery"],
  settlement: ["settlement", "closed", "aftercare"],
} as const;
export type TxPhase = keyof typeof TX_PHASES;
export const TX_PHASE_KEYS = Object.keys(TX_PHASES) as TxPhase[];

/** The phase of one stage, or null for a side track. */
export function phaseOf(stage: string): TxPhase | null {
  for (const k of TX_PHASE_KEYS) if ((TX_PHASES[k] as readonly string[]).includes(stage)) return k;
  return null;
}
