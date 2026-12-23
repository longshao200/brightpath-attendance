"use client";

import { useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { googleMeetUrl } from "@/lib/google-meet.mjs";

/** The saved Google Meet code of one Weekly Slot, with Copy buttons. Nothing is read from Google. */
export function GoogleMeetCopy({ meetCode }: { meetCode: string }) {
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  const url = googleMeetUrl(meetCode);
  async function copy(text: string, success: string) {
    setFeedback(null);
    try { await navigator.clipboard.writeText(text); setFeedback({ message: success, failed: false }); }
    catch { setFeedback({ message: "Unable to copy.", failed: true }); }
  }
  return <span className="inline-flex flex-wrap items-center gap-2">
    <span>Meeting ID <span className="select-all font-medium">{meetCode}</span></span>
    <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" aria-label={`Copy Meeting ID ${meetCode}`} onClick={() => void copy(meetCode, "Meeting ID copied.")}><Copy /> Copy</Button>
    {url && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => void copy(url, "Google Meet URL copied.")}><Link2 /> Copy Meet URL</Button>}
    {feedback && <span role={feedback.failed ? "alert" : "status"} className={feedback.failed ? "text-rose-700" : "text-sky-800"}>{feedback.message}</span>}
  </span>;
}
