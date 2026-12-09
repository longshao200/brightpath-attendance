import type { ApplicationDatabase } from "@/lib/database";
import { deliverEmail, emailConfigurationIssue, EmailDeliveryRejectedError, stagingEmailConfiguration } from "@/lib/email-notifications";

export const usableNotificationEmail = (value: unknown) => {
  const email = String(value ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
};

/** Both Zoom events use this ledger. Never reclaim ambiguous sends, even after
 * Resend's idempotency window expires. Explicit rejections have bounded retries. */
/** `variant` names a follow-up notice of the same event (its own delivery key) without a new event_type value,
 * because the ledger table only admits 'pending' and 'approved'. */
export async function deliverZoomNotification(db: ApplicationDatabase, runtime: Record<string, unknown>, event: string, requestId: string, accountId: string, recipient: string, message: {subject:string;text:string;html:string}, variant = '') {
  const key = `zoom/${event}/${requestId}/${accountId}${variant ? `/${variant}` : ''}`;
  try {
    const issue = emailConfigurationIssue(runtime);
    // Report a non-secret reason instead of failing silently; nothing is claimed,
    // so an Admin retry after configuration is repaired can still send once.
    if (issue) { console.error('brightpath_zoom_notification',{event,requestId,accountId,outcome:'NOT_CONFIGURED',reason:issue}); return; }
    const configuration = stagingEmailConfiguration(runtime);
    const now = new Date().toISOString();
    const cutoff = new Date(Date.now() - 23 * 60 * 60_000).toISOString();
    // A crashed worker is diagnostic UNCONFIRMED, never an indefinitely active
    // claim or a reason to resend an email whose provider outcome is unknown.
    await db.prepare("UPDATE zoom_notification_deliveries SET status='UNCONFIRMED',updated_at=? WHERE delivery_key=? AND status='SENDING' AND updated_at<?").bind(now,key,new Date(Date.now()-5*60_000).toISOString()).run();
    const claim = await db.prepare(`INSERT INTO zoom_notification_deliveries(delivery_key,event_type,request_id,account_id,recipient,message_payload,status,attempts,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'SENDING',1,?,?) ON CONFLICT(delivery_key) DO UPDATE SET status='SENDING',attempts=zoom_notification_deliveries.attempts+1,updated_at=excluded.updated_at
      WHERE zoom_notification_deliveries.status='FAILED' AND zoom_notification_deliveries.recipient=excluded.recipient AND zoom_notification_deliveries.attempts<3 AND zoom_notification_deliveries.created_at>?`).bind(key,event,requestId,accountId,recipient,JSON.stringify(message),now,now,cutoff).run();
    if (claim.meta.changes !== 1) return;
    const saved=await db.prepare('SELECT message_payload FROM zoom_notification_deliveries WHERE delivery_key=?').bind(key).first<{message_payload:string}>();
    if(!saved)return;
    const payload=JSON.parse(saved.message_payload) as typeof message;
    let status = 'UNCONFIRMED', providerId: string | null = null;
    try {
      const result = await deliverEmail(configuration,{to:recipient,...payload},{idempotencyKey:key,signal:AbortSignal.timeout(15_000)});
      if (result?.id) { status='SENT'; providerId=result.id; }
    } catch (error) {
      // A timeout, 5xx or missing provider receipt may already have delivered.
      if(error instanceof EmailDeliveryRejectedError && error.status>=400 && error.status<500 && error.status!==408 && error.status!==409) status='FAILED';
    }
    await db.prepare("UPDATE zoom_notification_deliveries SET status=?,provider_id=?,updated_at=? WHERE delivery_key=? AND status='SENDING'").bind(status,providerId,new Date().toISOString(),key).run();
    console.info('brightpath_zoom_notification',{event,requestId,accountId,outcome:status});
  } catch {
    // Notification failures must not reject a successfully saved booking.
    console.error('brightpath_zoom_notification',{event,requestId,accountId,outcome:'UNCONFIRMED'});
  }
}
