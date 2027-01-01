"use client";

import { useRef, useState } from "react";
import { GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/password-input";
import type { User } from "@/components/home/types";
import { ApiError } from "@/components/home/view-helpers";
import { api } from "@/components/home/app-client";

export function Login({ onLogin, initialError = "" }: { onLogin: (user: User) => void; initialError?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const submitting = useRef(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const fd = new FormData(event.currentTarget);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: fd.get("username"),
          password: fd.get("password"),
        }),
      });
      let confirmed;
      try { confirmed = await api("/api/auth/me"); }
      catch (error) {
        if (error instanceof ApiError && error.status === 401) throw new Error("Sign-in succeeded, but the session could not be confirmed. Allow cookies for this site and retry.");
        throw new Error("Unable to confirm the sign-in session. Please retry.");
      }
      if (!confirmed.user) throw new Error("Sign-in session could not be confirmed. Please retry.");
      onLogin(confirmed.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      submitting.current = false;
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
        <h1 className="text-center text-3xl font-semibold tracking-tight">Sign in to BrightPath</h1>
        <><form onSubmit={submit} className="mt-8 space-y-5">
              <label className="block text-sm font-medium text-slate-700">
                Username
                <Input name="username" type="text" autoComplete="username" className="mt-2 h-12 rounded-xl" placeholder="Enter your username" required />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Password
                <PasswordInput name="password" autoComplete="current-password" wrapperClassName="mt-2" className="h-12 rounded-xl" placeholder="Enter your password" required />
              </label>
              {error && (
                <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {error}
                </p>
              )}
              <Button type="submit" className="h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]" disabled={busy}>
                {busy ? "Signing in…" : "Sign In"}
              </Button>
        </form>
        <a href="/account-recovery" className="mt-5 block w-full text-center text-sm font-medium text-sky-700 hover:underline">Forgot Password / Username?</a>
        </>
      </section>
    </main>
  );
}