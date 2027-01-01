"use client";

import { useEffect, useRef } from "react";

/** The screen named by a URL hash such as "#classes", or null when it is unknown or not allowed. */
export function viewFromHash<View extends string>(hash: string, allowed: readonly View[]): View | null {
  const id = hash.replace(/^#/, "");
  return allowed.find((view) => view === id) ?? null;
}

/** Address for a screen. Saved Reports addresses stay as they are; other screens keep the query string. */
export function viewAddress(view: string, location: { pathname: string; search: string }) {
  const reports = location.pathname.startsWith("/reports");
  if (reports && view === "reports") return null;
  // "?view=" only opens a screen once; keeping it would override the hash on refresh.
  const query = new URLSearchParams(reports ? "" : location.search);
  const search = query.has("view") ? (query.delete("view"), query.size ? `?${query}` : "") : reports ? "" : location.search;
  const base = `${reports ? "/" : location.pathname}${search}`;
  return view === "dashboard" ? base : `${base}#${view}`;
}

const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
export const openDialogCount = () => document.querySelectorAll(OPEN_DIALOG).length;
/** Closes the top dialog exactly like Escape. */
export const closeTopDialog = () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); };

/**
 * Keeps browser Back, Forward and refresh on the right screen. `allowed` is the same list the
 * sidebar shows for this account; the server still checks every permission. `intercept` lets a page
 * opened over a screen answer Back and Forward first; it returns true when it has.
 */
export function useViewHistory<View extends string>({ view, home, allowed, ready, onRestore, intercept }: { view: View; home: View; allowed: readonly View[]; ready: boolean; onRestore: (view: View) => void; intercept?: () => boolean }) {
  const latest = useRef({ view, home, allowed, onRestore, intercept });
  useEffect(() => { latest.current = { view, home, allowed, onRestore, intercept }; });
  const shown = useRef<View | null>(null);

  useEffect(() => {
    if (!ready) { shown.current = null; return; }
    if (shown.current === null) {
      shown.current = view;
      // First authorised render: a refreshed or shared address reopens its screen,
      // unless a link (QR, Calendar, Zoom review) already chose one.
      const saved = view === home ? viewFromHash(window.location.hash, latest.current.allowed) : null;
      if (saved && saved !== view) latest.current.onRestore(saved);
      return;
    }
    if (shown.current === view) return;
    shown.current = view;
    const next = viewAddress(view, window.location);
    if (next && next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.pushState({}, "", next);
  }, [ready, view, home]);

  useEffect(() => {
    if (!ready) return;
    const restore = () => {
      const current = latest.current;
      if (current.intercept?.()) return;
      // Back closes an open dialog first, exactly like Escape, and stays on the same screen.
      if (openDialogCount()) {
        const here = viewAddress(current.view, window.location);
        if (here) window.history.pushState({}, "", here);
        closeTopDialog();
        return;
      }
      if (window.location.pathname.startsWith("/reports")) return; // Reports restores its own address.
      const target = viewFromHash(window.location.hash, current.allowed) ?? current.home;
      if (target !== current.view) current.onRestore(target);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [ready]);
}
