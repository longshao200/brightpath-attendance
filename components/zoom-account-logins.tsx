"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Search, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type TeacherAccount = { key: string; label: string; loginEmail: string };
type AdminAccount = { key: string; label: string; loginEmail: string | null; hasPassword: boolean; updatedAt: string | null; teacherIds: string[] };
type TeacherOption = { id: string; name: string; chineseName: string | null; status: string };
type AdminData = { accounts: AdminAccount[]; teachers: TeacherOption[] };

const HIDE_AFTER_MS = 30_000;
const card = "flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm";
const shortLabel = (label: string) => label.replace("Zoom Account ", "Zoom ");

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Something went wrong. Please try again.");
  return body as T;
}

async function copyText(value: string) {
  try { await navigator.clipboard.writeText(value); return "Copied."; }
  catch { return "Copy is not available in this browser."; }
}

function AccountIcon() {
  return <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Video className="size-4" /></span>;
}

function CardHeader({ id, title, description, action }: { id: string; title: string; description: string; action?: React.ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={id} className="text-lg font-semibold text-slate-900">{title}</h2>
        <p className="mt-1 text-sm text-slate-500">{description}</p>
      </div>
      {action}
    </header>
  );
}

/** Shows and copies one password; it hides again after 30 seconds. */
function PasswordField({ accountKey }: { accountKey: string }) {
  const [password, setPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; setPassword(null); }, []);
  useEffect(() => hide, [hide]);
  async function show() {
    setBusy(true); setMessage("");
    try {
      const body = await request<{ password: string }>("/api/zoom-account-logins/reveal", { method: "POST", body: JSON.stringify({ accountKey }) });
      setPassword(body.password);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => { timer.current = null; setPassword(null); }, HIDE_AFTER_MS);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to show this password."); }
    finally { setBusy(false); }
  }
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-slate-900">{password ?? "••••••••••"}</span>
        <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={password ? "Hide password" : "Show password"} title={password ? "Hide password" : "Show password"} onClick={() => password ? hide() : void show()}>
          {password ? <EyeOff /> : <Eye />}
        </Button>
        <Button size="icon-sm" variant="ghost" disabled={!password} aria-label="Copy password" title="Copy password" onClick={async () => { if (password) setMessage(await copyText(password)); }}>
          <Copy />
        </Button>
      </div>
      {message && <p role="status" aria-live="polite" className="text-xs text-slate-500">{message}</p>}
    </div>
  );
}

function EmailField({ value }: { value: string }) {
  const [message, setMessage] = useState("");
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-sm text-slate-900" title={value}>{value}</span>
        <Button size="icon-sm" variant="ghost" aria-label="Copy Gmail" title="Copy Gmail" onClick={async () => setMessage(await copyText(value))}><Copy /></Button>
      </div>
      {message && <p role="status" aria-live="polite" className="text-xs text-slate-500">{message}</p>}
    </div>
  );
}

/** Teacher Settings card: only the Zoom accounts the Main Admin ticked for this Teacher. */
export function TeacherZoomLogins() {
  const [accounts, setAccounts] = useState<TeacherAccount[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stopped = false;
    request<{ accounts: TeacherAccount[] }>("/api/zoom-account-logins")
      .then(body => { if (!stopped) setAccounts(body.accounts); })
      .catch(reason => { if (!stopped) setError(reason instanceof Error ? reason.message : "Unable to load Zoom accounts."); });
    return () => { stopped = true; };
  }, []);
  return (
    <section aria-labelledby="zoom-logins-heading" className={card}>
      <CardHeader id="zoom-logins-heading" title="My Zoom Accounts" description="Login details the Main Admin shared with you." />
      <div className="mt-4 flex-1">
        {error ? <p className="text-sm text-red-700">{error}</p>
          : accounts === null ? <p className="text-sm text-slate-500">Loading…</p>
          : accounts.length === 0 ? <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">No Zoom account has been shared with you yet. Ask the Main Admin if you need one.</p>
          : (
            <ul className="space-y-3">
              {accounts.map(account => (
                <li key={account.key} className="flex gap-3 rounded-xl border border-slate-200 p-3">
                  <AccountIcon />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-slate-900">{account.label}</h3>
                    <dl className="mt-1 grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-2">
                      <dt className="text-xs text-slate-500">Gmail</dt><dd><EmailField value={account.loginEmail} /></dd>
                      <dt className="text-xs text-slate-500">Password</dt><dd><PasswordField accountKey={account.key} /></dd>
                    </dl>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>
      {accounts && accounts.length > 0 && <p className="mt-3 text-xs text-slate-500">Passwords hide again after 30 seconds. Each view is recorded.</p>}
    </section>
  );
}

/** Dialog: Gmail and password for one Zoom account. */
function EditLoginDialog({ account, onClose, onSaved }: { account: AdminAccount; onClose: () => void; onSaved: (data: AdminData, note: string) => void }) {
  const [email, setEmail] = useState(account.loginEmail ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const dirty = email.trim() !== (account.loginEmail ?? "") || password !== "";
  async function save() {
    setBusy(true); setMessage("");
    try {
      const body = await request<AdminData>("/api/zoom-account-logins", { method: "PUT", body: JSON.stringify({ accountKey: account.key, loginEmail: email, password, teacherIds: account.teacherIds }) });
      onSaved(body, `${account.label} saved.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to save."); setBusy(false); }
  }
  async function remove() {
    if (!window.confirm(`Remove the saved login for ${account.label}? Teachers will no longer see it.`)) return;
    setBusy(true); setMessage("");
    try {
      const body = await request<AdminData>(`/api/zoom-account-logins?account=${encodeURIComponent(account.key)}`, { method: "DELETE" });
      onSaved(body, `${account.label} login removed.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to remove."); setBusy(false); }
  }
  const id = account.key.toLowerCase();
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{account.label}</DialogTitle>
          <DialogDescription>The Gmail and password used to sign in to this Zoom account.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (dirty && !busy) void save(); }}>
          <label className="block space-y-1.5 text-sm" htmlFor={`${id}-email`}>
            <span className="font-medium text-slate-700">Gmail</span>
            <Input id={`${id}-email`} type="email" autoComplete="off" value={email} onChange={event => { setEmail(event.target.value); setMessage(""); }} placeholder="name@gmail.com" />
          </label>
          <label className="block space-y-1.5 text-sm" htmlFor={`${id}-password`}>
            <span className="font-medium text-slate-700">{account.hasPassword ? "New password" : "Password"}</span>
            <Input id={`${id}-password`} type="password" autoComplete="new-password" value={password} onChange={event => { setPassword(event.target.value); setMessage(""); }} placeholder={account.hasPassword ? "Leave blank to keep the current one" : "Zoom password"} />
          </label>
          {account.hasPassword && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <p className="text-xs text-slate-500">Current password</p>
              <PasswordField accountKey={account.key} />
            </div>
          )}
          {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
          <DialogFooter className="gap-2 sm:justify-between">
            {account.hasPassword ? <Button type="button" variant="ghost" className="text-red-700" disabled={busy} onClick={() => void remove()}>Remove login</Button> : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Dialog: one table, a row per Teacher and a column per Zoom account. */
function TeacherAccessDialog({ data, onClose, onSaved }: { data: AdminData; onClose: () => void; onSaved: (data: AdminData, note: string) => void }) {
  const [ticks, setTicks] = useState<Record<string, string[]>>(() => Object.fromEntries(data.accounts.map(account => [account.key, account.teacherIds])));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const changed = data.accounts.filter(account => {
    const next = ticks[account.key];
    return next.length !== account.teacherIds.length || next.some(id => !account.teacherIds.includes(id));
  });
  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return text ? data.teachers.filter(teacher => `${teacher.name} ${teacher.chineseName ?? ""}`.toLowerCase().includes(text)) : data.teachers;
  }, [data.teachers, query]);
  function toggle(accountKey: string, teacherId: string, on: boolean) {
    setMessage("");
    setTicks(current => ({ ...current, [accountKey]: on ? [...new Set([...current[accountKey], teacherId])] : current[accountKey].filter(id => id !== teacherId) }));
  }
  async function save() {
    setBusy(true); setMessage("");
    let latest: AdminData | null = null;
    try {
      for (const account of changed) {
        latest = await request<AdminData>("/api/zoom-account-logins", { method: "PUT", body: JSON.stringify({ accountKey: account.key, loginEmail: account.loginEmail, password: "", teacherIds: ticks[account.key] }) });
      }
      if (latest) onSaved(latest, "Teacher access saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save.");
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Teacher access</DialogTitle>
          <DialogDescription>Tick the Zoom accounts each Teacher can see in their Settings.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input aria-label="Search Teachers" className="pl-9" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search Teachers" />
        </div>
        <div className="max-h-[55vh] overflow-auto rounded-xl border border-slate-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-white">
              <tr className="border-b border-slate-200">
                <th scope="col" className="px-3 py-2.5 text-left font-medium text-slate-500">Teacher</th>
                {data.accounts.map(account => (
                  <th key={account.key} scope="col" className="w-20 px-2 py-2.5 text-center font-medium text-slate-700">
                    {shortLabel(account.label)}
                    {!account.hasPassword && <span className="block text-[11px] font-normal text-slate-400">Not set up</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map(teacher => (
                <tr key={teacher.id} className="border-b border-slate-200 last:border-0">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <span className="text-slate-900">{teacher.name}</span>
                    {teacher.chineseName && <span className="ml-2 text-slate-500">{teacher.chineseName}</span>}
                    {teacher.status === "PENDING" && <span className="ml-2 text-xs text-slate-400">pending</span>}
                  </th>
                  {data.accounts.map(account => (
                    <td key={account.key} className="px-2 py-2 text-center">
                      <Checkbox
                        aria-label={`${teacher.name} can view ${account.label}`}
                        disabled={!account.hasPassword || busy}
                        checked={ticks[account.key].includes(teacher.id)}
                        onCheckedChange={value => toggle(account.key, teacher.id, value === true)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={data.accounts.length + 1} className="px-3 py-6 text-center text-slate-500">No Teacher matches “{query}”.</td></tr>}
            </tbody>
          </table>
        </div>
        {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-sm text-slate-500">{changed.length ? `Changes in ${changed.map(account => shortLabel(account.label)).join(", ")}` : "No changes"}</span>
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button disabled={busy || !changed.length} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Main Admin Settings card: one row per Zoom account; editing happens in dialogs. */
export function AdminZoomLogins() {
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  useEffect(() => {
    let stopped = false;
    request<AdminData>("/api/zoom-account-logins")
      .then(body => { if (!stopped) setData({ accounts: body.accounts, teachers: body.teachers }); })
      .catch(reason => { if (!stopped) setError(reason instanceof Error ? reason.message : "Unable to load Zoom accounts."); });
    return () => { stopped = true; };
  }, []);
  const saved = (body: AdminData, message: string) => { setData({ accounts: body.accounts, teachers: body.teachers }); setNote(message); setEditing(null); setAccessOpen(false); };
  const editingAccount = data?.accounts.find(account => account.key === editing) ?? null;
  const anySetUp = Boolean(data?.accounts.some(account => account.hasPassword));
  return (
    <section aria-labelledby="zoom-logins-admin-heading" className={card}>
      <CardHeader
        id="zoom-logins-admin-heading"
        title="Zoom Account Logins"
        description="Passwords are stored encrypted. Teachers only see accounts you give them."
        action={data && <Button size="sm" variant="outline" disabled={!anySetUp} title={anySetUp ? undefined : "Set up a Zoom account first"} onClick={() => { setNote(""); setAccessOpen(true); }}><Users /> Teacher access</Button>}
      />
      <div className="mt-4 flex-1">
        {error ? <p className="text-sm text-red-700">{error}</p>
          : data === null ? <p className="text-sm text-slate-500">Loading…</p>
          : (
            <ul className="rounded-xl border border-slate-200">
              {data.accounts.map(account => (
                <li key={account.key} className="flex items-center gap-3 border-t border-slate-200 px-3 py-2.5 first:border-t-0">
                  <AccountIcon />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900">{account.label}</p>
                    <p className="truncate text-xs text-slate-500" title={account.loginEmail ?? undefined}>{account.loginEmail ?? "Not set up"}</p>
                  </div>
                  {account.hasPassword && <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{account.teacherIds.length} {account.teacherIds.length === 1 ? "teacher" : "teachers"}</span>}
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => { setNote(""); setEditing(account.key); }}>{account.hasPassword ? "Edit" : "Set up"}</Button>
                </li>
              ))}
            </ul>
          )}
      </div>
      <p role="status" aria-live="polite" className="mt-3 min-h-5 text-sm text-slate-600">{note}</p>
      {editingAccount && <EditLoginDialog key={editingAccount.key} account={editingAccount} onClose={() => setEditing(null)} onSaved={saved} />}
      {accessOpen && data && <TeacherAccessDialog data={data} onClose={() => setAccessOpen(false)} onSaved={saved} />}
    </section>
  );
}
