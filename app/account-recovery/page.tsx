"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, GraduationCap, KeyRound, UserRoundSearch, UsersRound } from "lucide-react";
import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Purpose = "PASSWORD_RESET" | "USERNAME_RECOVERY" | "ACCOUNT_RECOVERY";
type Stage = "choose" | "email" | "checking" | "verified" | "sent" | "done" | "error";
const options: Array<{ purpose: Purpose; title: string; detail: string; icon: typeof KeyRound }> = [
  { purpose: "PASSWORD_RESET", title: "Forgot Password", detail: "Verify your email, view your username, and set a new password.", icon: KeyRound },
  { purpose: "USERNAME_RECOVERY", title: "Forgot Username", detail: "Verify your email to view your username.", icon: UserRoundSearch },
  { purpose: "ACCOUNT_RECOVERY", title: "Recover Account", detail: "Use this if you forgot both your username and password.", icon: UsersRound },
];

export default function AccountRecoveryPage() {
  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const [stage, setStage] = useState<Stage>("choose");
  const [username, setUsername] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [token, setToken] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [resendAvailableInSeconds, setResendAvailableInSeconds] = useState(0);
  const [requesting, setRequesting] = useState(false);
  const [checkingCooldown, setCheckingCooldown] = useState(true);
  const deadline = useRef(0);
  const inFlight = useRef(false);

  async function call(body: Record<string, unknown>) {
    const response = await fetch("/api/auth/account-recovery", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json() as { error?: string; message?: string; username?: string; resendAvailableInSeconds?: number; remainingMs?: number };
    if (!response.ok) throw new Error(result.error ?? "Unable to continue account recovery.");
    return result;
  }

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const linkPurpose = query.get("purpose") as Purpose | null;
    const linkToken = query.get("token") ?? "";
    if (!options.some((option) => option.purpose === linkPurpose) || !linkToken) return;
    window.history.replaceState({}, "", "/account-recovery");
    void Promise.resolve().then(() => {
      setPurpose(linkPurpose);
      setToken(linkToken);
      setStage("checking");
      return call({ action: "verify", purpose: linkPurpose, token: linkToken });
    })
      .then((result) => { setUsername(String(result.username)); setStage("verified"); })
      .catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : "This recovery link is invalid or expired."); setStage("error"); });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setResendAvailableInSeconds(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000))), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved = window.sessionStorage.getItem("bp-recovery-email");
        if (saved) setRecoveryEmail(saved);
      } catch { /* Storage can be unavailable; the server cookie still applies. */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      if (!recoveryEmail) { setCheckingCooldown(false); return; }
      try { window.sessionStorage.setItem("bp-recovery-email", recoveryEmail); } catch { /* Optional re-entry convenience. */ }
      void call({ action: "cooldown", purpose: "PASSWORD_RESET", email: recoveryEmail }).then(result => {
        if (!current) return;
        deadline.current = performance.now() + Number(result.remainingMs ?? 0);
        setResendAvailableInSeconds(Math.max(0, Math.ceil(Number(result.remainingMs ?? 0) / 1000)));
        setCheckingCooldown(false);
      }).catch(() => { if (current) setCheckingCooldown(false); });
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [recoveryEmail]);

  async function sendRecoveryRequest(email: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setRequesting(true);
    setError("");
    try {
      // Reconcile with the server before every entry/resend, including after a
      // reload. Switching purposes never changes this email's deadline.
      let result = await call({ action: "cooldown", purpose, email });
      if (!result.remainingMs) result = await call({ action: "request", purpose, email });
      deadline.current = performance.now() + Number(result.remainingMs ?? 0);
      setMessage(String(result.message));
      setResendAvailableInSeconds(Math.max(0, Math.ceil(Number(result.remainingMs ?? 0) / 1000)));
      setStage("sent");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to send recovery email.");
      if (stage !== "sent") setStage("email");
    } finally {
      inFlight.current = false;
      setRequesting(false);
    }
  }

  async function requestEmail(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    setRecoveryEmail(email);
    await sendRecoveryRequest(email);
  }

  async function resetPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirmation") ?? "")) { setError("The passwords do not match."); return; }
    setStage("checking");
    try { await call({ action: "reset", purpose, token, password }); setStage("done"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to reset your password."); setStage("verified"); }
  }

  const selected = options.find((option) => option.purpose === purpose);
  const choose = (next: Purpose) => { setPurpose(next); setStage("email"); setError(""); };
  const backToChoices = () => { setPurpose(null); setStage("choose"); setError(""); setMessage(""); };

  return <main className="grid min-h-screen place-items-center bg-[#f4f8fb] px-5 py-10">
    <section className="w-full max-w-lg rounded-[2rem] bg-white p-7 shadow-[0_24px_80px_rgba(15,47,73,.12)] sm:p-10" aria-live="polite">
      <div className="mb-8 flex items-center justify-center gap-3 text-[#0e3a5a]"><div className="grid size-12 place-items-center rounded-2xl bg-[#0e3a5a] text-white"><GraduationCap /></div><span className="text-xl font-semibold">BrightPath</span></div>
      {stage === "choose" && <><h1 className="text-center text-3xl font-semibold tracking-tight">Account Recovery</h1><p className="mx-auto mt-3 max-w-sm text-center text-sm leading-6 text-slate-600">Choose what you need help with. Every option verifies your registered email first.</p><div className="mt-7 space-y-3">{options.map(({ purpose: value, title, detail, icon: Icon }) => <button key={value} type="button" onClick={() => choose(value)} className="group flex w-full items-start gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-sky-300 hover:bg-sky-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-[#0e3a5a] group-hover:bg-white"><Icon className="size-5" /></span><span><strong className="block text-sm text-slate-900">{title}</strong><span className="mt-1 block text-sm leading-5 text-slate-600">{detail}</span></span></button>)}</div><Link href="/" className="mt-6 flex items-center justify-center gap-2 text-sm font-medium text-sky-700 hover:underline"><ArrowLeft className="size-4" /> Back to Login</Link></>}
      {stage === "email" && selected && <><button type="button" onClick={backToChoices} disabled={requesting} className="flex items-center gap-1 text-sm font-medium text-sky-700 hover:underline"><ArrowLeft className="size-4" /> Recovery options</button><h1 className="mt-5 text-center text-3xl font-semibold tracking-tight">{selected.title}</h1>{purpose === "ACCOUNT_RECOVERY" && <p className="mt-3 text-center text-sm text-slate-600">Use this if you forgot both your username and password.</p>}<form onSubmit={requestEmail} className="mt-7 space-y-5"><label className="block text-sm font-medium text-slate-700">Registered Email<Input name="email" value={recoveryEmail} onChange={(event) => { setRecoveryEmail(event.target.value); setCheckingCooldown(true); deadline.current = 0; setResendAvailableInSeconds(0); }} type="email" autoComplete="email" className="mt-2 h-12 rounded-xl" required /></label>{resendAvailableInSeconds > 0 && <p role="timer">{`Resend available in ${resendAvailableInSeconds}s`}</p>}{error && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}<Button type="submit" className="h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]" disabled={requesting || checkingCooldown || resendAvailableInSeconds > 0}>{requesting ? "Sending…" : "Send verification email"}</Button></form></>}
      {stage === "checking" && <div className="py-10 text-center"><div className="mx-auto size-8 animate-pulse rounded-full bg-sky-200" /><h1 className="mt-5 text-xl font-semibold">Verifying securely…</h1></div>}
      {stage === "sent" && <div className="text-center"><CheckCircle2 className="mx-auto size-12 text-emerald-600" /><h1 className="mt-4 text-2xl font-semibold">Recovery request received</h1><p className="mt-3 text-sm leading-6 text-slate-600">{message}</p><p className="mt-4 text-sm font-medium text-slate-700" role="timer">{resendAvailableInSeconds > 0 ? `Resend available in ${resendAvailableInSeconds}s` : "You can resend the verification email now."}</p>{error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}<Button type="button" variant="outline" className="mt-4 h-11 w-full rounded-xl" disabled={requesting || resendAvailableInSeconds > 0} onClick={() => void sendRecoveryRequest(recoveryEmail)}>{requesting ? "Sending…" : "Resend email"}</Button><button type="button" onClick={backToChoices} disabled={requesting} className="mt-6 text-sm font-medium text-sky-700 hover:underline">Choose another recovery option</button><Link href="/" className="mt-4 block text-sm font-medium text-sky-700 hover:underline">Back to Login</Link></div>}
      {stage === "verified" && purpose && <><h1 className="text-center text-3xl font-semibold tracking-tight">{selected?.title}</h1><div className="mt-7 rounded-2xl bg-slate-50 p-4"><p className="text-xs font-semibold tracking-wide text-slate-500">Your Username</p><output className="mt-1 block text-lg font-semibold text-slate-900" aria-label="Your Username">{username}</output><p className="mt-1 text-xs text-slate-500">Your verified username cannot be edited.</p></div>{purpose === "USERNAME_RECOVERY" ? <Link href="/" className="mt-6 flex h-12 items-center justify-center rounded-xl bg-[#0e3a5a] text-sm font-medium text-white hover:bg-[#0a304b]">Back to Login</Link> : <form onSubmit={resetPassword} className="mt-6 space-y-5"><label className="block text-sm font-medium text-slate-700">New Password<PasswordInput name="password" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-12 rounded-xl" required /></label><label className="block text-sm font-medium text-slate-700">Confirm Password<PasswordInput name="confirmation" autoComplete="new-password" minLength={6} wrapperClassName="mt-2" className="h-12 rounded-xl" required /></label>{error && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}<Button type="submit" className="h-12 w-full rounded-xl bg-[#0e3a5a] hover:bg-[#0a304b]">{purpose === "ACCOUNT_RECOVERY" ? "Recover Account" : "Reset Password"}</Button></form>}</>}
      {stage === "done" && <div className="text-center"><CheckCircle2 className="mx-auto size-12 text-emerald-600" /><h1 className="mt-4 text-2xl font-semibold">{purpose === "ACCOUNT_RECOVERY" ? "Account recovered" : "Password reset complete"}</h1><p className="mt-2 text-sm text-slate-600">Sign in with your username and new password.</p><Link href="/" className="mt-6 flex h-12 items-center justify-center rounded-xl bg-[#0e3a5a] text-sm font-medium text-white hover:bg-[#0a304b]">Back to Login</Link></div>}
      {stage === "error" && <div className="text-center"><h1 className="text-2xl font-semibold">Recovery link unavailable</h1><p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p><button type="button" onClick={backToChoices} disabled={requesting} className="mt-6 text-sm font-medium text-sky-700 hover:underline">Request a new verification email</button><Link href="/" className="mt-4 block text-sm font-medium text-sky-700 hover:underline">Back to Login</Link></div>}
    </section>
  </main>;
}
