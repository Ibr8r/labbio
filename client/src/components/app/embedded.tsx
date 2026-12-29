import { createContext, useContext } from "react";

/**
 * True inside the transaction page, where a contract, an invoice, a dispute or a conversation opens in place of its
 * own page: the page header drops its way back and becomes a section heading, and links that only lead back are hidden.
 */
export const EmbeddedContext = createContext(false);
export const useEmbedded = () => useContext(EmbeddedContext);
