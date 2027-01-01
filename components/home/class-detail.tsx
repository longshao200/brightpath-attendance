"use client";

import { classDetailAttendanceState, useClassDetailAttendanceClock } from "@/lib/class-detail-attendance";
import type { StudentBulkExecutor } from "@/components/student-bulk-list";
import { LessonCalendarIndicator, LessonTeacherBadge } from "@/components/lesson-card-meta";
import { zoomSyncNotice } from "@/lib/class-save-feedback.mjs";
import { displayTeam } from "@/lib/class-teacher-order";
import { useEffect, useRef, useState } from "react";
import { Archive, BookOpen, CalendarDays, CalendarX, Download, ClipboardCheck, Eye, History, Pencil, Plus, QrCode, RotateCcw, Trash2, UserMinus, UserRoundPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClassStudentsDialog } from "@/components/class-students-dialog";
import { ZoomMeetingCopy } from "@/components/zoom-meeting-copy";
import { GoogleMeetCopy } from "@/components/google-meet-copy";
import { linkedPlatformLabel } from "@/lib/zoom-platform-label.mjs";
import { zoomSlotLines } from "@/lib/zoom-slot-lines.mjs";
import { buildClassStudentsPreview, EMPTY_CLASS_STUDENTS_MESSAGE } from "@/lib/class-students-view.mjs";
import { zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";
import { classDetailLessonAccess, isRetiredScheduleOccurrence } from "@/lib/class-detail-lessons.mjs";
import { teacherLabelColorFromHex, buildTeacherDisplay, classToneStyle, type TeacherLabelColor } from "@/lib/teacher-label-colors";
import { TeacherColorLabel } from "@/components/teacher-color-label";
import { type Data, WEEKDAYS } from "@/components/home/types";
import { activeRosterForClass, getMalaysiaDefaults } from "@/components/home/view-helpers";
import { api, StatusPill, CalendarStatusBadge, EmptyState } from "@/components/home/app-client";
import { ConfirmationDialog } from "@/components/home/form-controls";
import { CancelLessonDialog, ReplacedLessonDialog } from "@/components/home/lesson-dialogs";

export function ClassDetail({ classRow, refreshState, retryRefresh, openQrDownload, teacherDisplay, teacherColor, data, post, refresh, close, schedule, scheduleReplacement, edit, remove, permanentDelete, manage, viewHistory, viewAllHistory, openLive, editAttendance, viewStudent, editStudent, onBulk }: { classRow: Record<string, unknown>; refreshState?: "loading" | "failed"; retryRefresh?: () => void; openQrDownload?: () => void; teacherDisplay: ReturnType<typeof buildTeacherDisplay>; teacherColor: TeacherLabelColor; data: Data; post: (payload: Record<string, unknown>, refresh?: boolean) => Promise<Record<string, unknown>>; refresh: () => Promise<boolean>; close: () => void; schedule: () => void; scheduleReplacement: (lesson: Record<string, unknown>, reason: string) => void; edit: () => void; remove: () => void; permanentDelete: () => void; manage: () => void; viewHistory: (session: Record<string, unknown>) => void; viewAllHistory: () => void; openLive: (session: Record<string, unknown>) => void; editAttendance: (session: Record<string, unknown>) => void; viewStudent: (student: Record<string, unknown>) => void; editStudent: (student: Record<string, unknown>) => void; onBulk?: StudentBulkExecutor }) {
  const detailTeam = displayTeam(data.classTeachers, classRow.id)
    .filter((row, index, rows) => row.teacher_id && row.teacher_status !== "DISABLED" && rows.findIndex(other => other.teacher_id === row.teacher_id) === index);
  const detailTeacher = detailTeam[0];
  const detailColor = detailTeacher ? teacherLabelColorFromHex(data.teachers.find(row => row.id === detailTeacher.teacher_id)?.label_color) : teacherColor;
  const removed = classRow.status === "REMOVED" || classRow.status === "ARCHIVED";
  const [zoomMeetingId, setZoomMeetingId] = useState(String(classRow.zoom_meeting_id ?? ""));
  const initialZoomState = !classRow.zoom_meeting_id ? "FAILED" : classRow.zoom_reconciliation_state === "PROVIDER_MISSING" ? "MISSING" : classRow.zoom_reconciliation_state === "SCHEDULE_MISMATCH" ? "FAILED" : "HEALTHY";
  const [zoomProviderState, setZoomProviderState] = useState(initialZoomState);
  const zoomRetryInFlight = useRef(false);
  const [zoomRetryFeedback, setZoomRetryFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  const [retryZoomHostId, setRetryZoomHostId] = useState("");
  const [retryZoomHosts, setRetryZoomHosts] = useState<Record<string, unknown>[]>([]);
  const zoomSyncFailed = zoomProviderState !== "HEALTHY";
  // Matches the server rule for reading a join link: Main Admin, or a Teacher with Zoom scheduling enabled.
  const canCopyZoomUrl = !removed && (data.user.role === "MAIN_ADMIN" || Boolean(data.user.zoomSchedulingEnabled));
  const slotProviderInfo = data.weeklySlots
    .filter((slot) => String(slot.class_id) === String(classRow.id) && slot.platform_type === "ZOOM" && slot.status === "ACTIVE")
    .map((slot) => ({ slot, mapping: data.slotProviderMappings.find((mapping) => String(mapping.slot_id) === String(slot.id) && mapping.provider === "ZOOM") }));
  const meetSlots = data.weeklySlots.filter((slot) => String(slot.class_id) === String(classRow.id) && slot.platform_type === "GOOGLE_MEET" && slot.status === "ACTIVE");
  const failedSlotProviderSync = slotProviderInfo.some(({ mapping }) => mapping?.status !== "ACTIVE" || (mapping.zoom_topic_snapshot !== undefined && mapping.zoom_topic_snapshot !== `${String(classRow.name)} · ${String(classRow.subject)}`));
  useEffect(() => {
    // Host options are only rendered by the legacy Zoom host selector below.
    if (classRow.platform_type !== "ZOOM" || slotProviderInfo.length > 0 || !zoomSyncFailed || removed || data.user.role !== "MAIN_ADMIN") return;
    void api("/api/zoom-hosts").then((result) => setRetryZoomHosts((result.hosts as Record<string, unknown>[]) ?? [])).catch(() => setRetryZoomHosts([]));
  }, [classRow.platform_type, slotProviderInfo.length, zoomSyncFailed, removed, data.user.role]);
  const students = activeRosterForClass(data, classRow.id);
  const studentPreview = buildClassStudentsPreview(students);
  const history = data.history.filter((row) => row.class_id === classRow.id);
  const rowsByOccurrence = new Map<string, Record<string, unknown>>();
  data.upcoming.filter((row) => row.class_id === classRow.id).forEach((row) => {
    const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
    rowsByOccurrence.set(String(row.occurrence_key), { ...row, attendance_state: ["CANCELLED", "REPLACED"].includes(occurrenceStatus) ? occurrenceStatus : "UPCOMING" });
  });
  data.attendanceLessons.filter((row) => row.class_id === classRow.id).forEach((row) => rowsByOccurrence.set(String(row.occurrence_key), row));
  const attendanceNow = useClassDetailAttendanceClock(data.attendanceLessons);
  for (const [key, row] of rowsByOccurrence) rowsByOccurrence.set(key, { ...row, attendance_state: classDetailAttendanceState(row, attendanceNow), lesson_action_state: row.attendance_state });
  const priority: Record<string, number> = { OPEN: 0, NOT_RECORDED: 1, AVAILABLE: 2, UPCOMING: 3, CANCELLED: 4, REPLACED: 5, CLOSED: 6 };
  const today = getMalaysiaDefaults().date;
  const lessons = [...rowsByOccurrence.values()]
    .sort((a, b) => {
      const stateA = String(a.attendance_state);
      const stateB = String(b.attendance_state);
      const rank = (priority[stateA] ?? 9) - (priority[stateB] ?? 9);
      if (rank) return rank;
      const direction = stateA === "UPCOMING" ? 1 : -1;
      return direction * `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`);
    })
    .filter((row) => (String(row.attendance_state) !== "CLOSED" || String(row.lesson_date) > today) && !isRetiredScheduleOccurrence(row, today));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [cancelLessonTarget, setCancelLessonTarget] = useState<Record<string, unknown> | null>(null);
  function lessonAccess(row: Record<string, unknown>) {
    const slot = data.weeklySlots.find((candidate) => String(candidate.id) === String(row.class_slot_id));
    return classDetailLessonAccess(row, data.user, classRow, slot, data.classTeachers);
  }
  const [showCancelledLessons,setShowCancelledLessons]=useState(false);
  const visibleLessons = lessons.filter((row) => lessonAccess(row).inMyLessons && (showCancelledLessons || !row.zoom_soft_cancelled));
  const [replacedLessonTarget, setReplacedLessonTarget] = useState<{ original: Record<string, unknown>; replacement: Record<string, unknown> } | null>(null);
  const [removeStudentTarget, setRemoveStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [studentsOpen, setStudentsOpen] = useState(false);
  const lessonLabel = (date: unknown) => new Date(`${String(date)}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const studentProfile = (studentId: unknown) => data.students.find((student) => student.id === studentId);
  async function setLessonCalendar(row: Record<string,unknown>, enabled:boolean) {
    setBusy("calendar-sync");setError("");
    try {await post({action:"set_lesson_calendar_sync",classId:classRow.id,occurrenceId:row.occurrence_id,enabled});}
    catch(error){setError(error instanceof Error?error.message:"Calendar preference could not be saved.");}
    finally{setBusy("");}
  }
  const [calendarRetryOccurrence, setCalendarRetryOccurrence] = useState<string | null>(null);
  async function retryCalendarSync(occurrenceId?: unknown) {
    if (busy === "calendar-sync") return;
    setCalendarRetryOccurrence(occurrenceId ? String(occurrenceId) : null);
    setBusy("calendar-sync"); setError("");
    try { await post({ action: "retry_calendar_sync", classId: classRow.id, ...(occurrenceId ? { occurrenceId } : {}) }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to retry Google Calendar sync."); }
    finally { setBusy(""); setCalendarRetryOccurrence(null); }
  }
  async function retryZoomSetup() {
    if (zoomRetryInFlight.current || busy) return;
    zoomRetryInFlight.current = true;
    setBusy("zoom-setup"); setError("");
    setZoomRetryFeedback({ message: "Checking the original Zoom meeting and syncing setup…", failed: false });
    let feedback = { message: "Zoom setup verified.", failed: false };
    try {
      const result = await post({ action: "retry_zoom_class_setup", classId: classRow.id, zoomHostId: retryZoomHostId }, false);
      if (!["MATCHED", "CREATED", "UPDATED"].includes(String(result.zoomSync))) throw new Error("Zoom setup was not confirmed. Please review the Class schedule.");
      setZoomMeetingId(String(result.zoomMeetingId ?? zoomMeetingId)); setZoomProviderState("HEALTHY");
      // A committed account switch and its non-blocking schedule warning are reported, not hidden behind "verified".
      if (Array.isArray(result.zoomMigrations) && result.zoomMigrations.length) feedback = { message: zoomSyncNotice(result), failed: false };
    } catch (err) {
      setZoomProviderState("FAILED");
      feedback = { message: err instanceof Error ? err.message : "Zoom setup could not be verified. The original meeting association has been retained.", failed: true };
    } finally {
      // Both a failed provider response and success can follow a committed PATCH.
      // Re-read V2 mappings without replaying the mutation or reloading the page.
      try {
        if (!(await refresh())) throw new Error("refresh_failed");
      } catch {
        feedback = { message: `${feedback.message} Class details could not be refreshed; please retry the read.`, failed: true };
      }
      setZoomRetryFeedback(feedback);
      setBusy(""); zoomRetryInFlight.current = false;
    }
  }
  async function checkZoomMeeting() {
    setBusy("zoom-check"); setError("");
    try {
      const result = await post({ action: "reconcile_zoom_class_provider", classId: classRow.id }, false);
      setZoomProviderState(result.zoomProviderStatus === "MISSING" ? "MISSING" : "HEALTHY");
    } catch (err) { setZoomProviderState("FAILED"); setError(err instanceof Error ? err.message : "Unable to check the Zoom meeting."); }
    finally { setBusy(""); }
  }
  async function removeStudent(studentId: unknown) {
    setBusy(`student:${String(studentId)}`);
    setError("");
    try { await post({ action: "remove_enrolment", classId: classRow.id, studentId }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to remove Student."); }
    finally { setBusy(""); }
  }
  const classAttendanceLock = useRef(false);
  async function start(row: Record<string, unknown>, mode: "QR" | "MANUAL" = "QR") {
    if (classAttendanceLock.current) return;
    classAttendanceLock.current = true;
    setBusy(String(row.occurrence_key));
    setError("");
    try {
      let occurrenceId = row.occurrence_id;
      if (!occurrenceId && row.class_slot_id) {
        const resolved = await post({ action: "ensure_regular_occurrence", classId: classRow.id, classSlotId: row.class_slot_id, lessonDate: row.lesson_date }, false);
        occurrenceId = (resolved.occurrence as Record<string, unknown> | undefined)?.id;
        if (!occurrenceId) throw new Error("This exact lesson could not be resolved. Refresh and try again.");
      }
      const result = await post({ action: "start_session", attendanceMode: mode, classId: classRow.id, lessonDate: row.lesson_date, occurrenceId: occurrenceId ?? "" });
      if (result.existing && result.session) {
        const existing = result.session as Record<string, unknown>;
        close();
        if (existing.status === "CLOSED") viewHistory(history.find((item) => item.id === existing.id) ?? existing);
        else openLive(existing);
        return;
      }
      close();
      openLive(result.session as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start Attendance.");
    } finally {
      setBusy("");
      classAttendanceLock.current = false;
    }
  }
  async function restoreLesson(row: Record<string, unknown>, recoverSource = false) {
    if (classAttendanceLock.current) return;
    classAttendanceLock.current = true;
    setBusy(String(row.occurrence_key));
    setError("");
    try { await post({ action: recoverSource ? "cancel_lesson" : "restore_lesson", classId: classRow.id, occurrenceId: row.occurrence_id, ...(recoverSource ? {lessonDate:row.lesson_date} : {}) }); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to restore Lesson."); }
    finally { classAttendanceLock.current = false; setBusy(""); }
  }
  function linkedReplacement(row: Record<string, unknown>) {
    return [...rowsByOccurrence.values()].find((candidate) => candidate.type === "REPLACEMENT"
      && String(candidate.occurrence_status ?? candidate.status) !== "CANCELLED"
      && (candidate.replaces_lesson_id ? String(candidate.replaces_lesson_id) === String(row.occurrence_id ?? row.id)
        : !candidate.class_slot_id && !row.class_slot_id && String(candidate.original_occurrence_date) === String(row.lesson_date)));
  }
  function lessonActions(row: Record<string, unknown>, state: string, session?: Record<string, unknown>) {
    const access = lessonAccess(row);
    if (!access.canOperate) return null;
    if (state === "NOT_RECORDED") { const manual = <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row,"MANUAL")}><ClipboardCheck/> {busy===String(row.occurrence_key)?"Opening…":"Manual Attendance"}</Button>;
      // An ended Replacement without Attendance stays cancellable (approved rule); other lesson types are unchanged.
      return row.type === "REPLACEMENT" ? <>{manual}<Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button></> : manual; }
    // An approved recurring Extra whose Zoom meeting is not verified yet has no Zoom-backed QR; Manual Attendance stays available.
    const zoomNotReady = row.type === "EXTRA" && Boolean(row.zoom_extra_recurring) && String(row.zoom_provider_status ?? "") !== "BOOKED";
    if (state === "AVAILABLE") return <>{zoomNotReady ? <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row,"MANUAL")}><ClipboardCheck/> Manual Attendance</Button> : <Button size="sm" disabled={busy===String(row.occurrence_key)} onClick={()=>start(row)}><QrCode/> Start QR</Button>}{row.lesson_action_state === "AVAILABLE" && <Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button>}</>;
    if (state === "UPCOMING") return <Button size="sm" variant="ghost" className="text-rose-700" onClick={()=>setCancelLessonTarget(row)}><CalendarX/> Cancel Lesson</Button>;
    if (state === "OPEN" && session) return <Button size="sm" onClick={()=>{close();openLive(session);}}><Eye/> Continue Attendance</Button>;
    if(state==='CANCELLED'&&row.type==='REPLACEMENT'&&row.zoom_soft_replacement){
      // Removed non-Zoom Replacement of a Zoom Regular: never restorable; only retry the exact original's recovery.
      const original=[...rowsByOccurrence.values()].find((candidate)=>String(candidate.occurrence_id ?? candidate.id)===String(row.replaces_lesson_id));
      return String(original?.occurrence_status ?? original?.status)==='REPLACED' ? <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row,true)}><RotateCcw/>{busy===String(row.occurrence_key)?'Recovering…':'Retry original Regular recovery'}</Button> : <span className="px-2 py-1 text-sm text-slate-500">No Attendance action</span>;
    }
    if(state==='CANCELLED'&&row.type==='REPLACEMENT'&&row.platform_type==='ZOOM'){
      // Retry only while the original still waits for recovery. An original outside the loaded lessons keeps the action.
      const original=[...rowsByOccurrence.values()].find((candidate)=>row.replaces_lesson_id&&String(candidate.occurrence_id ?? candidate.id)===String(row.replaces_lesson_id));
      if(original&&(String(original.occurrence_status ?? original.status)!=='REPLACED'||linkedReplacement(original)))return <span className="px-2 py-1 text-sm text-slate-500">No Attendance action</span>;
      return <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row,true)}><RotateCcw/>{busy===String(row.occurrence_key)?'Recovering…':'Retry original Regular recovery'}</Button></div>;
    }
    // Approved recurring Zoom Extra only: BrightPath-only Restore of the exact lesson. Legacy one-off Zoom Extras stay terminal.
    if (state === "CANCELLED" && row.type === "EXTRA" && Boolean(row.zoom_extra_recurring)) return <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row)}><RotateCcw/> {busy===String(row.occurrence_key)?"Restoring…":"Restore Lesson"}</Button>;
    if ((state === "CANCELLED" || (state === "REPLACED" && !linkedReplacement(row))) && (row.type === "REGULAR" || row.platform_type !== "ZOOM")) return <Button size="sm" variant="outline" disabled={busy===String(row.occurrence_key)} onClick={()=>void restoreLesson(row)}><RotateCcw/> {busy===String(row.occurrence_key)?"Restoring…":"Restore Lesson"}</Button>;
    if (state === "REPLACED") { const replacement=linkedReplacement(row); return replacement ? <Button size="sm" variant="outline" onClick={()=>setReplacedLessonTarget({original:row,replacement})}><Eye/> View Replacement</Button> : <span className="px-2 py-1 text-sm text-slate-500">Replacement unavailable</span>; }
    if (state === "CANCELLED") return <span className="px-2 py-1 text-sm text-slate-500">No Attendance action</span>;
    return <span className="px-2 py-1 text-sm text-slate-400">No action yet</span>;
  }
  return (
    <>
      <Dialog open onOpenChange={(value) => !value && close()}>
        <DialogContent data-class-lesson-details="true" className="max-h-[94vh] overflow-y-auto rounded-2xl sm:max-w-6xl">
          <DialogHeader className="class-tone-head min-w-0 rounded-xl border p-4 pr-10 text-left" style={classToneStyle(detailColor)}>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="class-teacher-icon rounded-lg p-2"><BookOpen className="size-5" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1 wrap-anywhere">{String(classRow.name)}</span>
              {removed && <StatusPill value="ARCHIVED" />}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2 wrap-anywhere">
              {String(classRow.subject)}
              {detailTeam.length > 1 ? detailTeam.map((member, index) => <span key={String(member.teacher_id)} className="inline-flex items-center gap-1"><TeacherColorLabel color={teacherLabelColorFromHex(data.teachers.find(row => row.id === member.teacher_id)?.label_color)}>{String(member.teacher_name ?? "Unassigned")}</TeacherColorLabel>{index === 0 && <span className="text-xs text-slate-500">Lead</span>}</span>) : <TeacherColorLabel color={detailColor}>{String(detailTeacher?.teacher_name ?? classRow.teacher_name ?? "Unassigned")}</TeacherColorLabel>}
              {String(classRow.location ?? "No location")}
            </DialogDescription>
            <CalendarStatusBadge enabled={Boolean(classRow.calendar_sync_enabled)} status={classRow.calendar_sync_status ?? classRow.calendar_status} connected={Boolean(classRow.teacher_calendar_connected)} />
          </DialogHeader>
    {!removed && Boolean(classRow.calendar_sync_enabled) && <div className="flex items-center gap-2 text-xs text-slate-600"><Button size="sm" variant="outline" disabled={busy === "calendar-sync"} onClick={() => void retryCalendarSync()}>{busy === "calendar-sync" ? "Retrying Calendar…" : "Retry Calendar sync"}</Button><span>Future Regular lessons only</span></div>}
    {slotProviderInfo.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500">{zoomSlotLines(slotProviderInfo, `${String(classRow.name)} · ${String(classRow.subject)}`).map((line) => <span key={line.key} className={line.healthy ? "text-emerald-700" : "text-amber-700"}>Zoom · {line.weekdays.map((weekday) => WEEKDAYS[weekday]).join(", ")} · {line.accountKey ? zoomProviderAccountLabel(line.accountKey) : "Account pending"}{line.healthy ? <>{" · "}<ZoomMeetingCopy classId={String(classRow.id)} classSlotIds={line.slotIds} meetingId={line.meetingId} canCopyUrl={canCopyZoomUrl}/></> : " · Sync failed"}</span>)}{!removed&&failedSlotProviderSync&&<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={()=>void retryZoomSetup()}>{busy==="zoom-setup"?"Retrying…":"Retry Zoom setup"}</Button>}</div>}
    {meetSlots.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500">{meetSlots.map((slot) => <span key={String(slot.id)} className={slot.meet_code ? "text-emerald-700" : "text-amber-700"}>Google Meet · {WEEKDAYS[Number(slot.weekday)]}{" · "}{slot.meet_code ? <GoogleMeetCopy meetCode={String(slot.meet_code)}/> : "Meeting ID not set"}</span>)}</div>}
    {classRow.platform_type === "ZOOM" && slotProviderInfo.length === 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500"><span className={`font-semibold ${zoomSyncFailed ? "text-rose-700" : "text-emerald-700"}`}>Zoom · {zoomProviderState === "MISSING" ? "Meeting missing" : zoomProviderState === "FAILED" ? "Select Zoom host to create meeting" : "Connected"}</span>{zoomMeetingId && <ZoomMeetingCopy key={zoomMeetingId} classId={String(classRow.id)} meetingId={zoomMeetingId} canCopyUrl={canCopyZoomUrl}/>}{!removed && zoomProviderState === "HEALTHY" && <Button size="sm" variant="ghost" disabled={busy === "zoom-check"} onClick={() => void checkZoomMeeting()}>{busy === "zoom-check" ? "Checking…" : "Check Zoom status"}</Button>}{!removed && zoomSyncFailed && <><select aria-label="Zoom Host" className="h-8 rounded-md border bg-white px-2 text-xs" value={retryZoomHostId} onChange={(event)=>setRetryZoomHostId(event.target.value)}><option value="">Select Zoom host</option>{retryZoomHosts.map((host)=><option key={String(host.id)} value={String(host.id)}>{String(host.name)}</option>)}</select><Button size="sm" variant="ghost" disabled={Boolean(busy) || !retryZoomHostId} onClick={() => void retryZoomSetup()}>{busy === "zoom-setup" ? "Recreating…" : zoomProviderState === "MISSING" ? "Recreate Zoom Meeting" : "Retry Zoom setup"}</Button></>}</div>}
    {zoomRetryFeedback && <p role={zoomRetryFeedback.failed ? "alert" : "status"} aria-live="polite" className={`rounded-lg p-3 text-sm ${zoomRetryFeedback.failed ? "bg-rose-50 text-rose-700" : "bg-sky-50 text-sky-800"}`}>{zoomRetryFeedback.message}</p>}
    {removed ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><span>Archived Class. History and Reports remain available.</span><Button variant="outline" className="text-rose-700" onClick={permanentDelete}><Trash2 /> Permanent Delete</Button></div> : <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" asChild><a aria-label="Download QR" href={`/qr-download?classId=${encodeURIComponent(String(classRow.id))}`} aria-disabled={refreshState === "loading" || undefined} className={refreshState === "loading" ? "opacity-50" : undefined} onClick={(event) => { if (refreshState === "loading") { event.preventDefault(); return; } if (!openQrDownload || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); openQrDownload(); }}><Download/> Download QR</a></Button><Button variant="outline" onClick={edit} aria-label="Edit Class"><Pencil /> Edit Class</Button><Button variant="outline" className="text-amber-700" onClick={remove} aria-label="Archive Class"><Archive /> Archive Class</Button><Button variant="outline" className="text-rose-700" onClick={permanentDelete}><Trash2 /> Permanent Delete</Button></div>}
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(320px,1fr)]">
      <section className="min-w-0"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><CalendarDays className="size-4 text-sky-700" /> Lessons & Attendance</h3><div className="flex flex-wrap gap-2">{!removed && <Button size="sm" variant="outline" onClick={schedule}><Plus /> Add Schedule</Button>}</div></div>
        {lessons.some(row=>row.zoom_soft_cancelled&&lessonAccess(row).inMyLessons)&&<label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={showCancelledLessons} onChange={event=>setShowCancelledLessons(event.target.checked)}/>Show cancelled lessons</label>}
        {refreshState === "loading" && <p role="status" className="mb-3 text-sm text-slate-600">Updating lesson status… Lesson buttons unlock when it finishes.</p>}
        {refreshState === "failed" && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-700"><span>The latest lesson status could not be loaded.</span><Button size="sm" variant="outline" onClick={retryRefresh}>Retry</Button></div>}
        <div className="space-y-2">{visibleLessons.length ? visibleLessons.map((row) => {
          const members = teacherDisplay.lesson(row).slice(0, 1);
          const primary = members[0];
          const state=String(row.attendance_state); const session=row.session as Record<string,unknown>|undefined; return <article id={`lesson-${String(row.occurrence_key)}`} key={String(row.occurrence_key)} style={classToneStyle(primary.color)} className={`${state==="UPCOMING" || state==="AVAILABLE" ? "class-tone-card" : ""} grid gap-3 rounded-xl border p-4 sm:grid-cols-[1fr_auto] sm:items-center ${state==="NOT_RECORDED"?"border-rose-200 bg-rose-50/70":state==="OPEN"?"border-emerald-200 bg-emerald-50/60":state==="CANCELLED"||state==="REPLACED"?"border-slate-200 bg-slate-50":"border-slate-200 bg-white"}`}><div><div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{lessonLabel(row.lesson_date)}</span><StatusPill value={row.type}/><StatusPill value={state}/></div><p className="mt-1 text-sm text-slate-600">{String(row.start_time)}–{String(row.end_time)}{Boolean(row.reason)?` · ${String(row.reason)}`:""}</p>{row.type==="REPLACEMENT"&&Boolean(row.original_occurrence_date)&&<p className="mt-1 text-xs text-slate-500">Replaces: {lessonLabel(row.original_occurrence_date)}</p>}<div className="mt-2 flex flex-wrap items-center gap-2"><LessonTeacherBadge name={primary.name} color={primary.color}/><span className="text-xs text-slate-500">{linkedPlatformLabel({...classRow,...row}, data)}</span></div>{state==="NOT_RECORDED"&&<p className="mt-2 text-sm font-medium text-rose-700">Attendance still needs to be completed.</p>}</div><fieldset disabled={Boolean(refreshState)} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-100 pt-3 sm:border-t-0 sm:pt-0 sm:justify-end">{lessonActions(row,state,session)}{!removed && ["UPCOMING","AVAILABLE"].includes(String(row.lesson_action_state)) && lessonAccess(row).canOperate && Boolean(row.occurrence_id) && <label className="flex items-center gap-1 text-xs"><input type="checkbox" aria-label="Lesson Calendar sync" checked={Boolean(row.calendar_sync_enabled)} disabled={busy==="calendar-sync"} onChange={(event)=>void setLessonCalendar(row,event.target.checked)}/>Calendar</label>}<LessonCalendarIndicator status={row.calendar_sync_status} canRetry={!removed && ["UPCOMING","AVAILABLE"].includes(String(row.lesson_action_state)) && lessonAccess(row).canOperate && Boolean(row.occurrence_id)} disabled={busy === "calendar-sync"} processing={calendarRetryOccurrence === String(row.occurrence_id)} onRetry={()=>void retryCalendarSync(row.occurrence_id)} recipients={Array.isArray(row.calendar_recipients) ? (row.calendar_recipients as Array<{teacherId:string;status:string}>).map(recipient=>({name:String(data.teachers.find(teacher=>teacher.id===recipient.teacherId)?.english_name ?? "Teacher"),status:recipient.status})) : []}/></fieldset></article>; }) : <EmptyState icon={CalendarDays} title="No lessons found" detail="Effective Regular, Replacement and Extra lessons will appear here."/>}</div>
      </section>
      <section className="min-w-0 rounded-2xl bg-slate-50/70 p-4"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><Users className="size-4 text-sky-700"/> {removed ? <>Student History ({students.length})</> : <>Current Students ({students.length})</>}</h3>{!removed && <Button size="sm" variant="outline" onClick={manage}><UserRoundPlus/> Enrol Student</Button>}</div>
        <div className="space-y-2">{studentPreview.isEmpty ? <p className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-sm text-slate-500">{removed?"No student history":EMPTY_CLASS_STUDENTS_MESSAGE}</p> : <>{studentPreview.preview.map((row)=>{const student=studentProfile(row.student_id);return <article key={String(row.student_id)} className="rounded-xl border border-slate-200 bg-white p-3"><p className="truncate font-medium">{String(row.english_full_name)}</p><div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500"><span>{String(row.level??"No level")}</span><StatusPill value={student?.status??"ACTIVE"}/></div></article>;})}<Button className="w-full" size="sm" variant="ghost" onClick={()=>setStudentsOpen(true)}>{studentPreview.actionLabel}</Button></>}</div>{error&&<p className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      </section>
    </div>
    <section><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><History className="size-4 text-sky-700"/> Attendance History</h3><Button size="sm" variant="ghost" onClick={viewAllHistory}><History/> View All</Button></div>
      {history.length ? <><div className="hidden overflow-x-auto rounded-xl border md:block"><Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Lesson Type</TableHead><TableHead>Teacher</TableHead><TableHead>Time</TableHead><TableHead>Lesson Note</TableHead><TableHead>Present</TableHead><TableHead>Absent</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader><TableBody>{history.slice(0,8).map((row)=><TableRow key={String(row.id)}><TableCell className="font-medium">{String(row.lesson_date)}</TableCell><TableCell><StatusPill value={row.type}/></TableCell><TableCell>{String(row.teacher_name??"—")}</TableCell><TableCell className="whitespace-nowrap">{String(row.start_time)}–{String(row.end_time)}</TableCell><TableCell className="max-w-48 truncate">{String(row.lesson_note??"—")}</TableCell><TableCell>{String(row.present_count)}</TableCell><TableCell>{String(row.absent_count)}</TableCell><TableCell><StatusPill value="COMPLETED"/></TableCell><TableCell className="text-right"><Button size="sm" variant="ghost" aria-label="View Attendance" title="View Attendance" onClick={()=>viewHistory(row)}><Eye/> View</Button></TableCell></TableRow>)}</TableBody></Table></div><div className="space-y-3 md:hidden">{history.slice(0,8).map((row)=><article key={String(row.id)} className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{lessonLabel(row.lesson_date)}</p><div className="mt-1 flex flex-wrap items-center gap-2"><StatusPill value={row.type}/><StatusPill value="COMPLETED"/></div></div><Button size="icon" variant="ghost" aria-label="View Attendance" title="View Attendance" onClick={()=>viewHistory(row)}><Eye/></Button></div><p className="mt-2 text-xs text-slate-500">{String(row.teacher_name??"—")} · {String(row.start_time)}–{String(row.end_time)}</p><p className="mt-3 text-sm">{String(row.present_count)} Present · {String(row.absent_count)} Absent</p>{Boolean(row.lesson_note)&&<p className="mt-2 text-xs leading-5 text-slate-600"><span className="font-semibold">Lesson Note:</span> {String(row.lesson_note)}</p>}</article>)}</div></> : <EmptyState icon={History} title="No completed sessions" detail="Closed Attendance Sessions for this Class will appear here."/>}
    </section>
        </DialogContent>
      </Dialog>
      {cancelLessonTarget && <CancelLessonDialog classRow={classRow} lessonRow={cancelLessonTarget} post={post} close={() => setCancelLessonTarget(null)} createReplacement={(lesson, reason) => { setCancelLessonTarget(null); scheduleReplacement(lesson, reason); }} />}


      {studentsOpen && <ClassStudentsDialog key={String(classRow.id)} onBulk={onBulk} accountId={String(data.user.id)} selectionContext={`${data.user.role}:${data.user.teacherId??""}`} classRow={classRow} classes={data.classes} students={students} studentProfiles={data.students} removed={removed} busy={busy} close={()=>setStudentsOpen(false)} viewStudent={(student)=>{setStudentsOpen(false);viewStudent(student);}} editStudent={(student)=>{setStudentsOpen(false);editStudent(student);}} removeStudent={(student)=>{setStudentsOpen(false);setRemoveStudentTarget(student);}} />}
      {replacedLessonTarget && <ReplacedLessonDialog classRow={classRow} original={replacedLessonTarget.original} replacement={replacedLessonTarget.replacement} post={post} close={()=>setReplacedLessonTarget(null)} viewReplacement={()=>{const key=String(replacedLessonTarget.replacement.occurrence_key);setReplacedLessonTarget(null);window.setTimeout(()=>document.getElementById(`lesson-${key}`)?.scrollIntoView({behavior:"smooth",block:"center"}),0);}}/>}
      {removeStudentTarget && <ConfirmationDialog title="Remove Student from Class?" description={<><strong>{String(removeStudentTarget.english_full_name)}</strong><br />From {String(classRow.name)}</>} confirmLabel="Remove" workingLabel="Removing…" icon={UserMinus} tone="warning" onConfirm={() => removeStudent(removeStudentTarget.student_id)} close={() => setRemoveStudentTarget(null)} />}
    </>
  );
}