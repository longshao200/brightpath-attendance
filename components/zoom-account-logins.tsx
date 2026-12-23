"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type TeacherAccount = { key: string; label: string; loginEmail: string };
type AdminAccount = { key: string; label: string; loginEmail: string | null; hasPassword: boolean; updatedAt: string | null; teacherIds: string[] };
type TeacherOption = { id: string; name: string; chineseName: string | null; status: string };

const HIDE_AFTER_MS = 30_000;
const card = "flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Something went wrong. Please try again.");
  return body as T;
}

/** Shows and copies one password; it hides again after 30 seconds. */
function PasswordReveal({ accountKey }: { accountKey: string }) {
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
  async function copy() {
    if (!password) return;
    try { await navigator.clipboard.writeText(password); setMessage("Password copied."); }
    catch { setMessage("Copy is not available in this browser."); }
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 break-all rounded-lg bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900">{password ?? "••••••••••"}</code>
        {password ? (
          <>
            <Button size="sm" variant="outline" onClick={() => void copy()}>Copy</Button>
            <Button size="sm" variant="outline" onClick={hide}>Hide</Button>
          </>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void show()}>{busy ? "Loading…" : "Show password"}</Button>
        )}
      </div>
      {message && <p role="status" aria-live="polite" className="text-xs text-slate-600">{message}</p>}
    </div>
  );
}

function CopyText({ value }: { value: string }) {
  const [message, setMessage] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-all text-sm font-medium text-slate-900">{value}</span>
      <Button size="sm" variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(value); setMessage("Copied."); } catch { setMessage("Copy is not available in this browser."); } }}>Copy</Button>
      {message && <span role="status" aria-live="polite" className="text-xs text-slate-600">{message}</span>}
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
      <header>
        <h2 id="zoom-logins-heading" className="text-lg font-semibold text-slate-900">My Zoom Accounts</h2>
        <p className="mt-1 text-sm text-slate-500">Login details the Main Admin shared with you.</p>
      </header>
      <div className="mt-3 flex-1">
        {error ? <p className="text-sm text-red-700">{error}</p>
          : accounts === null ? <p className="text-sm text-slate-500">Loading…</p>
          : accounts.length === 0 ? <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">No Zoom account has been shared with you yet. Ask the Main Admin if you need one.</p>
          : (
            <ul className="divide-y divide-slate-100">
              {accounts.map(account => (
                <li key={account.key} className="space-y-2 py-3">
                  <h3 className="text-sm font-semibold text-slate-900">{account.label}</h3>
                  <CopyText value={account.loginEmail} />
                  <PasswordReveal accountKey={account.key} />
                </li>
              ))}
            </ul>
          )}
      </div>
      {accounts && accounts.length > 0 && <p className="mt-2 text-xs text-slate-500">Passwords hide again after 30 seconds. Each view is recorded.</p>}
    </section>
  );
}

function AdminAccountEditor({ account, teachers, onSaved, note }: { account: AdminAccount; teachers: TeacherOption[]; onSaved: (body: { accounts: AdminAccount[]; teachers: TeacherOption[] }, note: string) => void; note: string }) {
  const [email, setEmail] = useState(account.loginEmail ?? "");
  const [password, setPassword] = useState("");
  const [ticked, setTicked] = useState<string[]>(account.teacherIds);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(note);
  const sameTicks = ticked.length === account.teacherIds.length && ticked.every(id => account.teacherIds.includes(id));
  const dirty = email.trim() !== (account.loginEmail ?? "") || password !== "" || !sameTicks;
  async function save() {
    setBusy(true); setMessage("");
    try {
      const body = await request<{ accounts: AdminAccount[]; teachers: TeacherOption[] }>("/api/zoom-account-logins", { method: "PUT", body: JSON.stringify({ accountKey: account.key, loginEmail: email, password, teacherIds: ticked }) });
      onSaved(body, "Saved.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to save."); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm(`Remove the saved login for ${account.label}? Teachers will no longer see it.`)) return;
    setBusy(true); setMessage("");
    try {
      const body = await request<{ accounts: AdminAccount[]; teachers: TeacherOption[] }>(`/api/zoom-account-logins?account=${encodeURIComponent(account.key)}`, { method: "DELETE" });
      onSaved(body, "Removed.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to remove."); }
    finally { setBusy(false); }
  }
  const id = account.key.toLowerCase();
  return (
    <li className="space-y-3 rounded-xl border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-900">{account.label}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm" htmlFor={`${id}-email`}>
          <span className="font-medium text-slate-600">Gmail</span>
          <Input id={`${id}-email`} type="email" autoComplete="off" value={email} onChange={event => { setEmail(event.target.value); setMessage(""); }} placeholder="name@gmail.com" />
        </label>
        <label className="space-y-1 text-sm" htmlFor={`${id}-password`}>
          <span className="font-medium text-slate-600">{account.hasPassword ? "New password" : "Password"}</span>
          <Input id={`${id}-password`} type="password" autoComplete="new-password" value={password} onChange={event => { setPassword(event.target.value); setMessage(""); }} placeholder={account.hasPassword ? "Leave blank to keep the current password" : "Zoom password"} />
        </label>
      </div>
      {account.hasPassword && <div className="text-sm"><span className="mr-2 font-medium text-slate-600">Current password</span><PasswordReveal key={account.updatedAt ?? ""} accountKey={account.key} /></div>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-600">Teachers who can view</legend>
        {teachers.length === 0 ? <p className="text-sm text-slate-500">No active Teachers.</p> : (
          <div className="flex flex-wrap gap-2">
            {teachers.map(teacher => (
              <label key={teacher.id} className="flex items-center gap-2 rounded-full border border-slate-200 px-3 py-1.5 text-sm">
                <Checkbox checked={ticked.includes(teacher.id)} onCheckedChange={value => { setMessage(""); setTicked(current => value === true ? [...new Set([...current, teacher.id])] : current.filter(item => item !== teacher.id)); }} />
                <span>{teacher.name}{teacher.chineseName ? ` ${teacher.chineseName}` : ""}{teacher.status === "PENDING" ? " (pending)" : ""}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
        <Button disabled={busy || !dirty} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
        {account.hasPassword && <Button variant="outline" disabled={busy} onClick={() => void remove()}>Remove login</Button>}
        <span role="status" aria-live="polite" className="text-sm text-slate-600">{message || (dirty ? "Unsaved changes" : "")}</span>
      </div>
    </li>
  );
}

/** Main Admin Settings card: fill in each Zoom account and tick who can see it. */
export function AdminZoomLogins() {
  const [data, setData] = useState<{ accounts: AdminAccount[]; teachers: TeacherOption[] } | null>(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  useEffect(() => {
    let stopped = false;
    request<{ accounts: AdminAccount[]; teachers: TeacherOption[] }>("/api/zoom-account-logins")
      .then(body => { if (!stopped) setData({ accounts: body.accounts, teachers: body.teachers }); })
      .catch(reason => { if (!stopped) setError(reason instanceof Error ? reason.message : "Unable to load Zoom accounts."); });
    return () => { stopped = true; };
  }, []);
  return (
    <section aria-labelledby="zoom-logins-admin-heading" className={`${card} lg:col-span-2`}>
      <header>
        <h2 id="zoom-logins-admin-heading" className="text-lg font-semibold text-slate-900">Zoom Account Logins</h2>
        <p className="mt-1 text-sm text-slate-500">Passwords are stored encrypted. A Teacher sees an account only if you tick them here.</p>
      </header>
      <div className="mt-4">
        {error ? <p className="text-sm text-red-700">{error}</p>
          : data === null ? <p className="text-sm text-slate-500">Loading…</p>
          : <ul className="space-y-4">{data.accounts.map(account => <AdminAccountEditor key={`${account.key}:${account.updatedAt ?? ""}:${account.teacherIds.join(",")}`} account={account} teachers={data.teachers} note={notes[account.key] ?? ""} onSaved={(body, note) => { setNotes({ [account.key]: note }); setData({ accounts: body.accounts, teachers: body.teachers }); }} />)}</ul>}
      </div>
    </section>
  );
}
