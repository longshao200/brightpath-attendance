"use client";

import { useState } from "react";
import { CheckCircle2, GraduationCap } from "lucide-react";
import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";

export default function ResetPasswordPage() {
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
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to reset password.");
      window.history.replaceState({}, "", "/reset-password");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reset password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#f4f8fb] px-5 py-10">
      <section className="w-full max-w-md rounded-[2rem] bg-white p-7 shadow-[0_24px_80px_rgba(15,47,73,.12)] sm:p-10">
        <div className="mb-8 flex items-center justify-center gap-3 text-[#0e3a5a]">
          <div className="grid size-12 place-items-center rounded-2xl bg-[#0e3a5a] text-white"><GraduationCap /></div>
          <span className="text-xl font-semibold">BrightPath</span>
        </div>
        {done ? (
          <div className="text-center">
            <CheckCircle2 className="mx-auto size-12 text-emerald-600" />
            <h1 className="mt-4 text-2xl font-semibold">Password reset complete</h1>
            <Button className="mt-6 h-11 bg-[#0e3a5a]" onClick={() => { window.location.href = "/"; }}>Back to Sign In</Button>
          </div>
        ) : (
          <>
            <h1 className="text-center text-3xl font-semibold tracking-tight">Reset Password</h1>
            <form onSubmit={submit} className="mt-8 space-y-5">
              <label className="block text-sm font-medium text-slate-700">New Password<PasswordInput name="password" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-12 rounded-xl" required /></label>
              <label className="block text-sm font-medium text-slate-700">Confirm Password<PasswordInput name="confirmation" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-12 rounded-xl" required /></label>
              {error && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
              <Button type="submit" className="h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]" disabled={busy}>{busy ? "Resetting…" : "Reset Password"}</Button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
