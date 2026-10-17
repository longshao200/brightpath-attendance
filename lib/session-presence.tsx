"use client";

import { createContext, useContext, type ReactNode } from "react";

// A routing hint only. A present cookie is never proof of authentication.
// Default to the authoritative bootstrap if no server provider is available.
export const SessionPresence = createContext(true);
export function SessionPresenceProvider({ present, children }: { present: boolean; children: ReactNode }) {
  return <SessionPresence.Provider value={present}>{children}</SessionPresence.Provider>;
}
export function useSessionPresence() {
  return useContext(SessionPresence);
}
