import { deliverZoomNotification, usableNotificationEmail } from "@/lib/zoom-notification-delivery";
import type { ApplicationDatabase } from "@/lib/database";
import { emailConfigurationIssue, stagingEmailConfiguration } from "@/lib/email-notifications";
import { zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";

/** Presentation only. Inline styles and tables remain usable without media queries. */
export function zoomBookingEmailHtml(details: string[][], reviewUrl: string) {
  const escape = (value: string) => value.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
  const fields: Record<string, string> = Object.fromEntries(details);
  const value = (label: string) => escape(fields[label] ?? "");
  const date = new Date(`${fields.Date}T00:00:00+08:00`);
  const dateLabel = Number.isNaN(date.getTime()) ? value("Date") : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" }).format(date);
  const bookingType = ({ EXTRA: "Extra", REPLACEMENT: "Replacement" } as Record<string, string>)[fields["Booking Type"]] ?? fields["Booking Type"] ?? "";
  const labelStyle = "margin:0 0 5px;color:#607492;font-size:11px;line-height:16px;letter-spacing:0.6px;text-transform:uppercase;";
  const valueStyle = "margin:0;color:#172f50;font-size:15px;line-height:23px;font-weight:600;word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;";
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
  <title>New Zoom Booking Request · BrightPath</title>
  <style>
    table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
    @media screen and (max-width:480px) {
      .email-outer { padding:12px 8px !important; }
      .email-content { padding:24px 20px !important; }
      .booking-column { display:block !important; width:100% !important; padding:0 0 16px !important; }
      .email-heading { font-size:23px !important; line-height:31px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;width:100%;background-color:#f3f6fc;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;font-size:1px;line-height:1px;color:#f3f6fc;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">A new Zoom booking is pending your approval. Sign in to BrightPath to review the request.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f6fc" style="width:100%;border-collapse:collapse;">
    <tr><td class="email-outer" align="center" style="padding:28px 16px;">
      <!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:640px;table-layout:fixed;font-family:Arial,Helvetica,sans-serif;border:1px solid #dfe7f2;border-radius:14px;border-spacing:0;">
        <tr><td bgcolor="#193f75" style="padding:24px 28px;background-color:#193f75;border-radius:13px 13px 0 0;">
          <p style="margin:0;color:#ffffff;font-size:23px;line-height:29px;font-weight:700;letter-spacing:-0.3px;">BrightPath</p>
          <p style="margin:4px 0 0;color:#dce8fa;font-size:12px;line-height:18px;">Tuition Centre</p>
        </td></tr>
        <tr><td class="email-content" style="padding:28px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#fff0e5" style="padding:5px 10px;background-color:#fff0e5;border-radius:20px;color:#9a3412;font-size:12px;line-height:18px;font-weight:700;">Pending Approval</td></tr></table>
          <h1 class="email-heading" style="margin:18px 0 10px;color:#172f50;font-size:26px;line-height:34px;font-weight:700;">New Zoom Booking Request</h1>
          <p style="margin:0 0 22px;color:#607492;font-size:14px;line-height:22px;">A teacher has submitted a new booking request. Your approval is required.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f8fc" style="width:100%;table-layout:fixed;background-color:#f5f8fc;border-radius:10px;">
            <tr><td colspan="2" style="padding:20px 20px 18px;">
              <p style="${labelStyle}">Class</p>
              <p style="${valueStyle}font-size:17px;line-height:25px;">${value("Class")}</p>
            </td></tr>
            <tr><td colspan="2" style="padding:0 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="height:1px;border-top:1px solid #dfe7f2;font-size:1px;line-height:1px;">&nbsp;</td></tr></table></td></tr>
            <tr><td colspan="2" style="padding:18px 20px 2px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;">
                <tr>
                  <td class="booking-column" width="50%" valign="top" style="width:50%;padding:0 16px 16px 0;"><p style="${labelStyle}">Teacher</p><p style="${valueStyle}">${value("Teacher")}</p></td>
                  <td class="booking-column" width="50%" valign="top" style="width:50%;padding:0 0 16px;"><p style="${labelStyle}">Booking Type</p><p style="${valueStyle}">${escape(bookingType)}</p></td>
                </tr>
                <tr>
                  <td class="booking-column" width="50%" valign="top" style="width:50%;padding:0 16px 16px 0;"><p style="${labelStyle}">Date</p><p style="${valueStyle}">${dateLabel}</p></td>
                  <td class="booking-column" width="50%" valign="top" style="width:50%;padding:0 0 16px;"><p style="${labelStyle}">Time (Malaysia)</p><p style="${valueStyle}">${escape((fields.Time ?? "").replace(/ \(Malaysia time\)$/, ""))}</p></td>
                </tr>
              </table>
            </td></tr>
            <tr><td colspan="2" style="padding:0 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="height:1px;border-top:1px solid #dfe7f2;font-size:1px;line-height:1px;">&nbsp;</td></tr></table></td></tr>
            <tr><td colspan="2" style="padding:16px 20px 20px;"><p style="${labelStyle}">Zoom Account</p><p style="${valueStyle}">${value("Zoom Account")}</p></td></tr>
          </table>
          <p style="margin:16px 0;color:#607492;font-size:12px;">${fields["Requested by"] ? `Requested by: ${value("Requested by")}<br>` : ""}Submitted (Malaysia time): ${value("Submitted (Malaysia time)")}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:22px;"><tr><td align="center" bgcolor="#2563a6" style="background-color:#2563a6;border-radius:8px;mso-padding-alt:16px 24px;">
            <a href="${escape(reviewUrl)}" style="display:block;padding:16px 24px;border:1px solid #2563a6;border-radius:8px;color:#ffffff;font-size:16px;line-height:22px;font-weight:700;text-align:center;text-decoration:none;">Review Booking&nbsp; &#8594;</a>
          </td></tr></table>
          <p style="margin:16px 0 0;color:#607492;font-size:12px;line-height:19px;text-align:center;">Sign in to BrightPath as Main Admin to Approve or Reject.<br>This email is notification only.</p>
        </td></tr>
        <tr><td align="center" style="padding:20px 24px;border-top:1px solid #dfe7f2;">
          <p style="margin:0;color:#607492;font-size:12px;line-height:19px;">BrightPath Tuition Centre</p>
          <p style="margin:4px 0 0;color:#607492;font-size:11px;line-height:18px;">Automated notification · Please do not reply</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
}

// Called only by the winning new Teacher PENDING insert, never by retries or
// approval/lifecycle actions. The booking primary key is the durable dedupe gate.
export async function notifyPendingZoomBooking(db: ApplicationDatabase, runtime: Record<string, unknown>, bookingId: string) {
  try {
    const issue = emailConfigurationIssue(runtime);
    if (issue) { console.error("brightpath_zoom_booking_email",{requestId:bookingId,outcome:"NOT_CONFIGURED",reason:issue}); return; }
    const configuration = stagingEmailConfiguration(runtime);
    const row = await db.prepare(`SELECT c.name AS class_name,CASE WHEN z.team_assignment=1 THEN 'Teaching Team' ELSE t.english_name END AS teacher_name,(SELECT rt.english_name FROM audit_logs src JOIN accounts ra ON ra.id=src.account_id JOIN teachers rt ON rt.id=ra.teacher_id WHERE src.entity_id=z.id AND src.entity_type='ZOOM_BOOKING' AND src.action='ZOOM_BOOKING_SOURCE' AND ra.role='TEACHER' ORDER BY src.id LIMIT 1) AS requester_name,z.lesson_type,z.lesson_date,z.start_time,z.end_time,z.provider_account_key,z.created_at
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id LEFT JOIN teachers t ON t.id=z.teacher_id
      WHERE z.id=? AND z.status='PENDING' AND EXISTS (SELECT 1 FROM audit_logs source JOIN accounts requester ON requester.id=source.account_id WHERE source.entity_id=z.id AND source.entity_type='ZOOM_BOOKING' AND source.action='ZOOM_BOOKING_SOURCE' AND requester.role='TEACHER')`).bind(bookingId).first<Record<string, unknown>>();
    if (!row) return;
    const recipients = await db.prepare("SELECT id,recovery_email FROM accounts WHERE role='MAIN_ADMIN' AND status='ACTIVE' ORDER BY id").all<Record<string,unknown>>();
    const date = row.lesson_date instanceof Date ? row.lesson_date.toISOString().slice(0,10) : String(row.lesson_date).slice(0,10);
    const url = new URL("/",configuration.baseUrl);
    url.searchParams.set("zoomBooking",bookingId);
    url.searchParams.set("zoomDate",date);
    const details = [
      ["Class",String(row.class_name)], ["Teacher",String(row.teacher_name)],
      ...(row.requester_name && row.requester_name !== row.teacher_name ? [["Requested by",String(row.requester_name)]] : []),
      ["Booking Type",String(row.lesson_type)], ["Date",date],
      ["Time",`${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)} (Malaysia time)`],
      ["Zoom Account",zoomProviderAccountLabel(row.provider_account_key)],
    ];
    const instruction = "Sign in to BrightPath as Main Admin to review this request and Approve or Reject. This email is notification only.";
    const submittedValue = row.created_at instanceof Date ? row.created_at : String(row.created_at).replace(' ','T');
    const submittedDate = submittedValue instanceof Date ? submittedValue : new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(submittedValue) ? submittedValue : submittedValue+'Z');
    const submitted = new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kuala_Lumpur'}).format(submittedDate);
    details.push(['Submitted (Malaysia time)',submitted]);
    await Promise.all(recipients.results.map(async (admin) => {
      const recipient = usableNotificationEmail(admin.recovery_email);
      if (!recipient) return;
      await deliverZoomNotification(db,runtime,'pending',bookingId,String(admin.id),recipient,{
      subject:"BrightPath — New Zoom Booking request",
      text:`A new Zoom Booking request is pending approval.\n\n${details.map(([label,value])=>`${label}: ${value}`).join('\n')}\n\n${instruction}\n\nReview request: ${url.href}`,
      html:zoomBookingEmailHtml(details,url.href),
      });
    }));
  } catch {
    // Do not leak recipients/provider responses or reject the saved booking.
    // No automatic re-send: a timeout may already have delivered the email.
    console.error("brightpath_zoom_booking_email",{outcome:"failed_or_unconfirmed"});
  }
}
