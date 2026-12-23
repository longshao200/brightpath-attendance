"use client";

import { useState } from "react";
import { Copy, KeyRound, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";

async function verifiedJoinUrl(classId: string, classSlotId?: string) {
  const response = await fetch("/api/zoom-schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "meeting_link", type: "CLASS", classId, classSlotId }) });
  const result = await response.json().catch(() => ({})) as { meetingUrl?: unknown; error?: unknown };
  if (!response.ok || typeof result.meetingUrl !== "string") throw new Error(typeof result.error === "string" ? result.error : "No verified Zoom link is available for this meeting.");
  return result.meetingUrl;
}

// The passcode is read live from Zoom on request and kept only in this view.
async function verifiedPasscode(classId: string, classSlotId?: string) {
  const response = await fetch("/api/zoom-schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "meeting_link", type: "CLASS", classId, classSlotId, includePasscode: true }) });
  const result = await response.json().catch(() => ({})) as { meetingUrl?: unknown; passcode?: unknown; error?: unknown };
  if (!response.ok || typeof result.meetingUrl !== "string") throw new Error(typeof result.error === "string" ? result.error : "No verified Zoom meeting is available.");
  return typeof result.passcode === "string" && result.passcode ? result.passcode : "";
}

// The link is only known after the provider check. Safari rejects a clipboard write
// started after an await, so hand it a pending ClipboardItem inside the click.
async function copyPendingText(pending: Promise<string>) {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": pending.then((text) => new Blob([text], { type: "text/plain" })) })]);
      return;
    } catch { /* writeText below also surfaces the lookup error. */ }
  }
  await navigator.clipboard.writeText(await pending);
}

export function ZoomMeetingCopy({ classId, classSlotId, meetingId, canCopyUrl }: { classId: string; classSlotId?: string; meetingId: string; canCopyUrl: boolean }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  // null: not asked yet; "": Zoom has no passcode on this meeting.
  const [passcode, setPasscode] = useState<string | null>(null);
  async function showPasscode() {
    setBusy(true); setFeedback(null);
    try { setPasscode(await verifiedPasscode(classId, classSlotId)); }
    catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to read the passcode.", failed: true }); }
    finally { setBusy(false); }
  }
  async function copy(text: Promise<string>, success: string) {
    setBusy(true); setFeedback(null);
    try { await copyPendingText(text); setFeedback({ message: success, failed: false }); }
    catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to copy.", failed: true }); }
    finally { setBusy(false); }
  }
  return <span className="inline-flex flex-wrap items-center gap-2">
    <span>Meeting ID <span className="select-all font-medium tabular-nums">{meetingId}</span></span>
    <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} aria-label={`Copy Meeting ID ${meetingId}`} onClick={() => void copy(Promise.resolve(meetingId), "Meeting ID copied.")}><Copy /> Copy</Button>
    {canCopyUrl && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void copy(verifiedJoinUrl(classId, classSlotId), "Zoom URL copied.")}><Link2 /> {busy ? "Copying…" : "Copy Zoom URL"}</Button>}
    {canCopyUrl && passcode === null && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void showPasscode()}><KeyRound /> Show Passcode</Button>}
    {canCopyUrl && passcode !== null && (passcode
      ? <span className="inline-flex items-center gap-2">Passcode <span className="select-all font-medium">{passcode}</span><Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} aria-label="Copy Passcode" onClick={() => void copy(Promise.resolve(passcode), "Passcode copied.")}><Copy /> Copy</Button></span>
      : <span>No passcode</span>)}
    {feedback && <span role={feedback.failed ? "alert" : "status"} className={feedback.failed ? "text-rose-700" : "text-sky-800"}>{feedback.message}</span>}
  </span>;
}
