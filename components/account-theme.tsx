"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ThemeProvider } from "next-themes";
import { Button } from "@/components/ui/button";
import type { AccountTheme } from "@/lib/account-theme";

type Appearance = { theme: AccountTheme; ready: boolean; saving: boolean; error: string; identify: (id: string | null) => void; retry: () => void; save: (theme: AccountTheme) => Promise<void> };
// The saved value stays "dark"; Dark Mode now shows light gray surfaces (html.soft).
const THEME_CLASS = { light: "light", dark: "soft" };
const AppearanceContext = createContext<Appearance | null>(null);

export function AccountThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setValue] = useState<AccountTheme>("light");
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const account = useRef<string | null>(null);
  const generation = useRef(0);
  const apply = useCallback((value: AccountTheme) => { setValue(value); }, []);
  const identify = useCallback((id: string | null) => {
    account.current = id;
    const version = ++generation.current;
    apply("light"); setReady(false); setError(""); setSaving(false);
    if (!id) return;
    void fetch("/api/account/theme", { cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("Unable to load appearance settings. Please try again.");
      const result = await response.json();
      if (generation.current === version) { apply(result.theme === "dark" ? "dark" : "light"); setReady(true); }
    }).catch(reason => { if (generation.current === version) setError(reason.message); });
  }, [apply]);
  const save = useCallback(async (value: AccountTheme) => {
    if (!account.current || !ready || saving) return;
    const version = generation.current;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/account/theme", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to save appearance settings.");
      if (generation.current === version) apply(value);
    } catch (reason) { if (generation.current === version) setError(reason instanceof Error ? reason.message : "Unable to save appearance settings."); }
    finally { if (generation.current === version) setSaving(false); }
  }, [apply, ready, saving]);
  return <ThemeProvider attribute="class" defaultTheme="light" forcedTheme={theme} value={THEME_CLASS} enableSystem={false} enableColorScheme={false}><AppearanceContext.Provider value={{ theme, ready, saving, error, identify, retry: () => identify(account.current), save }}>{children}</AppearanceContext.Provider></ThemeProvider>;
}


export function AccountThemeSession({ accountId }: { accountId: string }) {
  const appearance = useContext(AppearanceContext);
  const identify = appearance?.identify;
  useEffect(() => { identify?.(accountId); return () => identify?.(null); }, [accountId, identify]);
  return null;
}

export function AppearanceSettings() {
  const appearance = useContext(AppearanceContext);
  if (!appearance) return null;
  return <section aria-labelledby="appearance-heading" className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-sm">
    <h2 id="appearance-heading" className="text-lg font-semibold">Appearance</h2>
    <p className="mt-2 text-sm text-muted-foreground">Choose your account appearance. This preference follows you across browsers and devices.</p>
    <div role="group" aria-label="Color mode" className="mt-5 flex gap-3">
      {(["light", "dark"] as const).map(value => <Button key={value} variant={appearance.theme === value ? "default" : "outline"} aria-pressed={appearance.theme === value} disabled={!appearance.ready || appearance.saving} onClick={() => void appearance.save(value)}>{value === "light" ? "Light Mode" : "Dark Mode"}</Button>)}
    </div>
    <p aria-live="polite" className="mt-3 text-sm text-muted-foreground">{appearance.saving ? "Saving appearance…" : appearance.ready ? "Saved to your account." : "Loading appearance…"}</p>
    {appearance.error && <div role="alert" className="mt-3 text-sm text-destructive">{appearance.error}<Button variant="link" onClick={appearance.retry}>Retry</Button></div>}
  </section>;
}
