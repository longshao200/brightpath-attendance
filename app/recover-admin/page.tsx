"use client";

import { useState } from "react";
import { CheckCircle2, GraduationCap, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/password-input";

export default function RecoverAdminPage() {
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const confirmation = String(form.get("confirmation") ?? "");
    if (password !== confirmation) {
      setError("The passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const token = new URLSearchParams(window.location.search).get("token") ?? "";
      const response = await fetch("/api/auth/recover-admin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to reset password.");
      window.history.replaceState({}, "", "/recover-admin");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reset password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#eef6fa] p-5">
      <div className="w-full max-w-md rounded-[1.75rem] bg-white p-8 shadow-[0_24px_70px_rgba(15,57,88,.13)]">
        <div className="grid size-12 place-items-center rounded-2xl bg-[#0e3a5a] text-white"><GraduationCap /></div>
        {done ? (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto size-12 text-emerald-600" />
            <h1 className="mt-4 text-2xl font-semibold">Password reset complete</h1>
            <p className="mt-2 text-sm leading-6 text-slate-500">Your one-time recovery link is now invalid. Sign in as HO SHAOLONG using your new password.</p>
            <Button className="mt-6" onClick={() => { window.location.href = "/"; }}>Back to Sign In</Button>
          </div>
        ) : (
          <>
            <div className="mt-6 flex items-center gap-2 text-sky-700"><KeyRound className="size-5" /><span className="text-sm font-semibold">MAIN ADMIN RECOVERY</span></div>
            <h1 className="mt-3 text-2xl font-semibold">Reset your password</h1>
            <p className="mt-2 text-sm leading-6 text-slate-500">Account: <strong>HO SHAOLONG</strong>. Choose a new password; the old password is not required.</p>
            <form onSubmit={submit} className="mt-7 space-y-4">
              <label className="block text-sm font-medium">New Password<PasswordInput name="password" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-11" required /></label>
              <label className="block text-sm font-medium">Confirm New Password<PasswordInput name="confirmation" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-11" required /></label>
              {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
              <Button type="submit" className="h-11 w-full bg-[#0e3a5a]" disabled={busy}>{busy ? "Resetting…" : "Reset Password"}</Button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
