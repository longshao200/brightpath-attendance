"use client";

import { useState } from "react";
import { Copy, KeyRound, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { firstAvailableMeeting } from "@/lib/zoom-slot-lines.mjs";

async function readMeeting(classId: string, classSlotId?: string, options: { includePasscode?: true } = {}) {
  const response = await fetch("/api/zoom-schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "meeting_link", type: "CLASS", classId, classSlotId, ...options }) });
  const result = await response.json().catch(() => ({})) as { meetingUrl?: unknown; passcode?: unknown; error?: unknown };
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "No verified Zoom meeting is available.");
  return result;
}

async function verifiedJoinUrl(classId: string, classSlotIds: string[]) {
  const result = await firstAvailableMeeting(classSlotIds, (slotId) => readMeeting(classId, slotId));
  if (!result) throw new Error("No verified Zoom link is available for this meeting.");
  return result.meetingUrl;
}

// The passcode is read live from Zoom on request and kept only in this view.
async function verifiedPasscode(classId: string, classSlotIds: string[]) {
  const result = await firstAvailableMeeting(classSlotIds, (slotId) => readMeeting(classId, slotId, { includePasscode: true }));
  if (!result) throw new Error("No verified Zoom meeting is available.");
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

export function ZoomMeetingCopy({ classId, classSlotIds = [], meetingId, canCopyUrl }: { classId: string; classSlotIds?: string[]; meetingId: string; canCopyUrl: boolean }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  // null: not asked yet; "": Zoom has no passcode on this meeting.
  const [passcode, setPasscode] = useState<string | null>(null);
  async function showPasscode() {
    setBusy(true); setFeedback(null);
    try { setPasscode(await verifiedPasscode(classId, classSlotIds)); }
    catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to read the passcode.", failed: true }); }
    finally { setBusy(false); }
  }
  async function copy(text: Promise<string>, success: string) {
    setBusy(true); setFeedback(null);
    try { await copyPendingText(text); setFeedback({ message: success, failed: false }); }
    catch (error) { setFeedback({ message: error instanceof Error ? error.message : "Unable to copy.", failed: true }); }
    finally { setBusy(false); }
  }
  // Once the passcode is shown, the ID reads and copies as "86478719129(590717)".
  const meetingText = passcode ? `${meetingId}(${passcode})` : meetingId;
  return <span className="inline-flex flex-wrap items-center gap-2">
    <span>Meeting ID <span className="select-all font-medium tabular-nums">{meetingText}</span></span>
    <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} aria-label={`Copy Meeting ID ${meetingText}`} onClick={() => void copy(Promise.resolve(meetingText), passcode ? "Meeting ID and passcode copied." : "Meeting ID copied.")}><Copy /> Copy</Button>
    {canCopyUrl && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void copy(verifiedJoinUrl(classId, classSlotIds), "Zoom URL copied.")}><Link2 /> {busy ? "Copying…" : "Copy Zoom URL"}</Button>}
    {canCopyUrl && passcode === null && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void showPasscode()}><KeyRound /> Show Passcode</Button>}
    {canCopyUrl && passcode === "" && <span>No passcode</span>}
    {feedback && <span role={feedback.failed ? "alert" : "status"} className={feedback.failed ? "text-rose-700" : "text-sky-800"}>{feedback.message}</span>}
  </span>;
}
