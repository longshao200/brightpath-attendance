"use client";
import { platformLabel } from "@/lib/platform.mjs";

import { zoomBookingReviewTarget } from "@/lib/zoom-booking-review.mjs";

import { reconcileLessonRequest } from "@/lib/lesson-request-reconciliation.mjs";

import { subscribeTeacherUpdates, beginUpdateMutation, createUpdateRefresh, isPassiveUpdate } from "@/lib/teacher-update-client.mjs";
import { classTeacherStyle, type LessonTeachers, TEACHER_LABEL_FALLBACK, type TeacherLabelColor } from "@/lib/teacher-label-colors";
import { TeacherChips } from "@/components/teacher-color-label";
import { LessonCalendarIndicator, LessonTeacherBadge } from "@/components/lesson-card-meta";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, ExternalLink, Plus, Video, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { addDays, displayTime, malaysiaToday, minutes, monthDay, startOfWeek, weekday, weekRangeLabel } from "@/lib/zoom-schedule-formatters.mjs";
import { ZOOM_SCHEDULE_END_HOUR as END_HOUR, ZOOM_SCHEDULE_HOUR_HEIGHT as HOUR_HEIGHT, ZOOM_SCHEDULE_START_HOUR as START_HOUR, zoomScheduleGeometry } from "@/lib/zoom-schedule-board.mjs";
import { lessonIdentity } from "@/lib/lesson-identity.mjs";
import { ZoomImport } from "@/components/zoom-import";
import type { ZoomClassPrefill } from "@/components/zoom-import";
import { zoomAccountAvailability } from "@/lib/zoom-account-occupancy.mjs";
import { ZOOM_PROVIDER_ACCOUNTS, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountSelectable } from "@/lib/zoom-provider-accounts.mjs";
import { zoomReplacementContext, clearZoomReplacementSource } from "@/lib/zoom-replacement-context.mjs";
import { zoomSchedulePermissions } from "@/lib/zoom-schedule-permissions.mjs";
import { malaysiaLessonTiming } from "@/lib/lesson-time";
import { zoomMeetingRequestKey } from "@/lib/zoom-schedule-projection.mjs";
import { normalizeZoomRescheduleDraft, zoomRescheduleStorageKey } from "@/lib/zoom-reschedule-draft.mjs";

type Row = Record<string, unknown>;
// Select value for "the whole saved Teaching Team". Never sent to the server as a Teacher id.
export const TEAM_TEACHER_CHOICE = "__team";
type ZoomScheduleUser = {id?: string; role: "MAIN_ADMIN" | "TEACHER"; teacherId?: string | null; zoomSchedulingEnabled?: boolean};
export type ZoomBookingContext = { classSlotId?: string; originalProviderAccountKey?: string; originalMeetingId?: string; originalLessonDate?: string; originalStartTime?: string; originalEndTime?: string; classId?: string; teacherId?: string; type?: "REPLACEMENT" | "EXTRA"; originalLessonId?: string; draftId?: string; sourceOccurrenceId?: string; sourceBookingId?: string; lessonDate?: string; startTime?: string; endTime?: string; providerAccountKey?: string; notes?: string; calendarSyncEnabled?: boolean; cancellationStatus?: "CANCELLING" | "CANCELLED" } | null;
type Context = ZoomBookingContext;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, index) => index + START_HOUR);
const TIME_LABELS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, index) => index + START_HOUR);
const timeValue = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
const lessonType = (row: Row) => String(row.booking_type ?? row.type).replace("REGULAR", "Regular Class").replace("REPLACEMENT", "Replacement").replace("EXTRA", "Extra Lesson");
// Status badges keep their own tone, even on a teacher-coloured surface.
const eventTone = (row: Row) => {
  const status = String(row.status);
  if (["CANCELLED", "REPLACED"].includes(status)) return "border-slate-300 bg-slate-100 text-slate-500";
  if (status === "PENDING") return "border-amber-200 bg-[#fff9e9] text-amber-950";
  if (String(row.booking_type ?? row.type) === "REPLACEMENT") return "border-violet-200 bg-violet-50 text-violet-950";
  if (String(row.booking_type ?? row.type) === "EXTRA") return "border-teal-200 bg-teal-50 text-teal-950";
  return "border-sky-200 bg-[#eef8ff] text-sky-950";
};
const eventLabel = (row: Row) => ["CANCELLED", "REPLACED"].includes(String(row.status)) ? "Cancelled" : String(row.status) === "PENDING" ? "Pending" : lessonType(row);
const APP_MUTATION_SIGNAL = "brightpath:authoritative-mutation";
const signalMutation = (action: string) => localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:${action}`);

function ZoomLessonStatus({ selected, meetingUrl, meetingUrlState }: { selected: Row; meetingUrl: string; meetingUrlState: string }) {
  const bookingStatus = selected.booking_status ?? (selected.booking_id ? selected.status : "Not applicable");
  const attendanceState = String(selected.attendance_state ?? "UNKNOWN");
  return <section className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-6 py-3 text-sm">
    <dl className="grid min-w-0 grid-cols-2 gap-x-5 gap-y-1">
      <dt className="text-slate-500">Booking</dt><dd className="font-medium text-slate-800">{String(bookingStatus)}</dd>
      <dt className="text-slate-500">Attendance</dt><dd className="font-medium text-slate-800">{attendanceState}</dd>
    </dl>
    {meetingUrlState === "AVAILABLE" && meetingUrl
      ? <a href={meetingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-white hover:bg-[#164d73]"><ExternalLink className="size-4"/>Join / Open Meeting</a>
      : <span className="text-xs text-slate-500">{meetingUrlState === "LOADING" ? "Resolving meeting link…" : meetingUrlState === "FAILED" ? "Meeting link could not be verified." : meetingUrlState === "UNAVAILABLE" ? "Meeting link unavailable." : meetingUrlState === "RESTRICTED" ? "This slot is reserved. Meeting links are available to its Class teaching team." : ""}</span>}
  </section>;
}

async function request(url: string, init?: RequestInit) {
  const mutation = typeof window === "undefined" ? null : beginUpdateMutation(url, init);
  const approval = typeof init?.body === "string" && /"action"\s*:\s*"approve"/.test(init.body);
  const lifecycle = typeof init?.body === "string" && /"action"\s*:\s*"(?:cancel_lesson|restore_lesson)"/.test(init.body);
  const payload = lifecycle ? JSON.parse(String(init?.body)) : null;
  const intent = payload ? { ...payload, operationId: payload.operationId ?? crypto.randomUUID() } : null;
  if (intent) init = { ...init, body: JSON.stringify(intent) };
  const approvalStarted=performance.now();
  const controller = lifecycle || approval ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = async () => {
    const response = await fetch(url, { ...init, ...(controller ? { signal: controller.signal } : {}), cache: "no-store", credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}), ...(mutation ? { "x-brightpath-mutation-id": mutation.id } : {}) } });
    const body = await response.json().catch(error => { if(lifecycle||approval)throw new TypeError('Approval or lesson response was unreadable.'); throw error; }) as Row;
    if (!response.ok) throw new Error(String(body.error ?? "Unable to update Zoom Schedule."));
    if((lifecycle||approval) && body.ok !== true)throw new TypeError('Result requires receipt verification.');
    if(approval && body.status!=='BOOKED')throw new TypeError('Approval result requires receipt verification.');
    return body;
    };
    if (!lifecycle && !approval) return await operation();
    try { const result=await Promise.race([operation(),new Promise<never>((_,reject) => {
      timer = setTimeout(() => { controller?.abort(); reject(new Error(approval ? "Approval response timed out; checking its saved result." : "Lesson request timed out; its final status is unconfirmed. Refresh Class Detail before retrying the exact lesson.")); },60_000);
    })]);
      if(approval)console.info('brightpath_zoom_approval_client_timing',{request_ms:Math.round(performance.now()-approvalStarted),reconciled:false});
      return result;
    } catch (error) {
      if(approval && (controller?.signal.aborted || error instanceof TypeError)){
        // A failed response is not proof that approval failed. Read only; never
        // replay the mutation or infer success from a local Pending card.
        const requestMs=performance.now()-approvalStarted;
        const bookingId=JSON.parse(String(init?.body)).bookingId;
        const check=new AbortController();
        const checkTimer=setTimeout(()=>check.abort(),20_000);
        try{
          const result=await request(url,{method:'POST',signal:check.signal,body:JSON.stringify({action:'booking_status',bookingId})});
          if(result.ok===true&&result.status==='BOOKED'){
            console.info('brightpath_zoom_approval_client_timing',{request_ms:Math.round(requestMs),reconciliation_ms:Math.round(performance.now()-approvalStarted-requestMs),reconciled:true});
            return result;
          }
        }catch{/* Preserve the uncertainty, including a failed reconciliation read. */}
        finally{clearTimeout(checkTimer);}
        throw new Error('Approval is unconfirmed. Refresh or retry the same booking; no new Zoom operation was submitted by this check.');
      }
      if (intent && (controller?.signal.aborted || error instanceof TypeError)) return await reconcileLessonRequest(intent);
      throw error;
    }
  } finally { clearTimeout(timer); mutation?.done(); }
}

const EXTRA_ATTACHING = "Extra approved. Its Zoom link will follow shortly.";
/** An approved Extra gets its Zoom meeting after the response. Look for it, then ask once what blocks it. */
async function followExtraMeeting(bookingId: string, report: (message: string, ready: boolean) => void, pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {
  const ready = () => report("The Zoom meeting for the Extra is ready.", true);
  try {
    for (const wait of [4_000, 6_000]) {
      await pause(wait);
      const saved = await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "booking_status", bookingId }) });
      // Cancelled or changed meanwhile: nothing left to follow.
      if (saved.ok !== true) return;
      if (!saved.awaitingOccurrence) return ready();
    }
    const retry = await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "approve", bookingId }) });
    if (!retry.awaitingOccurrence) return ready();
    report(String(retry.providerWarning || "The Extra is approved, but its Zoom meeting is not ready yet. BrightPath keeps trying."), false);
  } catch { /* The approval is saved and the scheduled processor continues. */ }
}

const SCHEDULE_LOAD_LIMIT_MS = 20_000;
async function loadSchedule(url: string, signal?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort",cancel,{once:true});
  const timeout = window.setTimeout(() => controller.abort(), SCHEDULE_LOAD_LIMIT_MS);
  try {
    return await request(url, { signal: controller.signal });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw new Error("Zoom Schedule took too long to load. Retry the schedule.");
    throw cause;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort",cancel);
  }
}

function applyScheduleResult(current: Row | null, result: Row, selected: Row) {
  if (!current) return current;
  let rows = (current.items as Row[] | undefined) ?? [];
  const matches = (row: Row, target: Row) => String(row.occurrence_id ?? row.id ?? "") === String(target.occurrence_id ?? target.id ?? "")
    || ["class_id","class_slot_id","lesson_date","start_time","end_time"].every(key => String(row[key] ?? "") === String(target[key] ?? ""));
  const cancelled = result.cancelledOccurrence as Row | undefined;
  const restored = result.reactivatedOccurrence as Row | undefined;
  if (cancelled) rows = rows.filter(row => !matches(row,cancelled));
  if (restored) {
    const previous = rows.find(row => matches(row,restored));
    rows = rows.filter(row => !matches(row,restored));
    rows.push({...selected,...previous,...restored,id:restored.id ?? restored.occurrence_id,occurrence_id:restored.id ?? restored.occurrence_id,
      type:"REGULAR",booking_type:"REGULAR",booking_id:null,status:"ACTIVE",attendance_state:"UPCOMING"});
  }
  let providerReservations=(current.providerReservations as Row[]|undefined)??[];
  if(cancelled)providerReservations=providerReservations.filter(row=>!matches(row,cancelled));
  if(restored)providerReservations=providerReservations.filter(row=>!matches(row,restored));
  return {...current,providerReservations,items:rows.filter(row => !["CANCELLED","REPLACED","REJECTED"].includes(String(row.status)))};
}

function ApprovalAccountSelector({ availability, value, onChange }: { availability: ReturnType<typeof zoomAccountAvailability>; value: string; onChange: (key: string) => void }) {
  return <label className="block text-sm font-medium text-slate-700">Approval Zoom account<Select value={value} onValueChange={onChange}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select an available account"/></SelectTrigger><SelectContent>{availability.states.map((account) => <SelectItem key={account.key} value={account.key} disabled={account.busy}>{account.label}{account.busy ? " — unavailable" : ""}</SelectItem>)}</SelectContent></Select></label>;
}

export function ZoomSchedule({ lessonTeachers, teacherColor = () => TEACHER_LABEL_FALLBACK, currentUser, initialContext, clearContext, notify, openClassDetail, createClassFromZoom, createReplacement, openAttendance, onOccurrenceCancelled }: { currentUser?: ZoomScheduleUser | null; initialContext: Context; clearContext: () => void; notify: (message: string, kind?: "success" | "error") => void; openClassDetail?: (classId: string) => void; createClassFromZoom?: (drafts: ZoomClassPrefill[], resume: (savedCount: number) => void) => void; createReplacement?: (lesson: Row) => void; openAttendance?: (lesson: Row) => void; onOccurrenceCancelled?: (response: Record<string, unknown>) => void; lessonTeachers?: LessonTeachers; teacherColor?: (teacherId: unknown) => TeacherLabelColor }) {
  const permissions = zoomSchedulePermissions(currentUser);
  const reviewRequest = permissions.canApprove && typeof window !== "undefined" && window.location ? zoomBookingReviewTarget(window.location.search) : null;
  const today = malaysiaToday();
  const [weekStart, setWeekStart] = useState(() => startOfWeek(reviewRequest?.lessonDate ?? today));
  const [datePickerOpen, setDatePickerOpen] = useState(false), [focusDate, setFocusDate] = useState<string | null>(null);
  const [data, setData] = useState<Row | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [drawer, setDrawer] = useState(false), [busy, setBusy] = useState(false), [selected, setSelected] = useState<Row | null>(null), [approvalAccount, setApprovalAccount] = useState("");
  const [meetingLink, setMeetingLink] = useState<{ key: string; url?: string; status: "AVAILABLE" | "UNAVAILABLE" | "FAILED" }>({ key: "", status: "UNAVAILABLE" });
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [boardAccount, setBoardAccount] = useState("ZOOM_ACCOUNT_1");
  const [cancelOpen, setCancelOpen] = useState(false), [cancelChoice, setCancelChoice] = useState<"cancel" | "replacement" | null>(null);
  const [form, setForm] = useState({ bookingId: crypto.randomUUID(), type: "EXTRA", classId: "", teacherId: "", lessonDate: "", startTime: "16:00", endTime: "17:00", originalLessonId: "", classSlotId: "", originalProviderAccountKey: "", originalMeetingId: "", originalLessonDate: "", originalStartTime: "", originalEndTime: "", providerAccountKey: "", notes: "", calendarSyncEnabled: false });
  const [rescheduleDraft, setRescheduleDraft] = useState<Context>(() => normalizeZoomRescheduleDraft(initialContext));
  const [recoveryVerified,setRecoveryVerified]=useState(false);
  const [calendarRetrying,setCalendarRetrying]=useState(false);
  const [editDraft,setEditDraft]=useState<{lesson: Row;operationId: string;lessonDate: string;startTime: string;endTime: string}|null>(null);
  const loadVersion = useRef(0), mutationInFlight = useRef(false);
  const drawerOrigin = useRef<HTMLElement | null>(null), cancelOrigin = useRef<HTMLElement | null>(null);
  const drawerContent = useRef<HTMLDivElement | null>(null), boardHeading = useRef<HTMLHeadingElement | null>(null);
  const drawerOpen = useRef(drawer);
  useEffect(() => { drawerOpen.current = drawer; }, [drawer]);
  function releaseModalOrigin(origin: { current: HTMLElement | null }) {
    // These dialogs open imperatively (there is no single Radix Trigger).
    // Release focus before Radix hides the old layer, then let its FocusScope
    // focus/trap the new layer. Remember the actual keyboard/click origin.
    const focused = document.activeElement;
    if (focused && typeof HTMLElement !== "undefined" && focused instanceof HTMLElement) { origin.current = focused; focused.blur(); }
  }
  function returnModalFocus(origin: { current: HTMLElement | null }) {
    requestAnimationFrame(() => {
      const target = origin.current;
      if (target?.isConnected && !target.closest('[aria-hidden="true"], [role="dialog"][data-state="closed"]')) target.focus();
      else if (boardHeading.current && !boardHeading.current.closest('[aria-hidden="true"]')) boardHeading.current.focus();
    });
  }
  const scheduleRead = useRef<{ week: string; version: number; promise: Promise<void> } | null>(null);
  // The load of the week on screen. An action that started on another week refreshes through it.
  const latestLoad = useRef<{ week: string; load: (silent?: boolean, afterMutation?: boolean, signal?: AbortSignal) => Promise<void> } | null>(null);
  const liveUpdatesConnected = useRef(false);
  const load = useCallback((silent = false, afterMutation = false, signal?: AbortSignal): Promise<void> => {
    if (!permissions.canRequest) return Promise.resolve();
    if (latestLoad.current && latestLoad.current.week !== weekStart) return latestLoad.current.load(silent, afterMutation, signal);
    const active=scheduleRead.current;
    if(!afterMutation&&active?.week===weekStart&&active.version===loadVersion.current)return active.promise;
    // Passive refreshes share a read for this week; mutations and authoritative
    // change notifications still supersede pre-write snapshots.
    const version = ++loadVersion.current;
    if (!silent) { setLoading(true); setError(""); }
    const promise=(async()=>{
    try {
      const nextData = await loadSchedule(`/api/zoom-schedule?weekStart=${weekStart}`, signal);
      if (version === loadVersion.current && !signal?.aborted) {
        setData(nextData);
        setSelected((current) => {
          if (!current) return current;
          const rows = (nextData.items as Row[] | undefined) ?? [];
          const saved = rows.find(row => current.booking_id ? String(row.booking_id) === String(current.booking_id) : String(row.occurrence_id ?? row.id) === String(current.occurrence_id ?? current.id));
          const materialized = saved ?? (String(current.type) === "REGULAR" ? rows.find(row => String(row.type) === "REGULAR" && ["class_id","class_slot_id","lesson_date","start_time","end_time"].every(key => String(row[key] ?? "") === String(current[key] ?? ""))) : undefined);
          return materialized ? { ...current, ...materialized } : { ...current, status: "UNAVAILABLE", can_open_class_detail: 0, can_request_booking: 0 };
        });
        setError("");
      }
    } catch (cause) {
      if(signal?.aborted || version !== loadVersion.current)return;
      if (version === loadVersion.current) setError(cause instanceof Error ? cause.message : "Unable to load Zoom Schedule.");
      if(signal)throw cause;
    } finally {
      if (version === loadVersion.current) setLoading(false);
      if(scheduleRead.current?.version===version)scheduleRead.current=null;
    }
    })();
    scheduleRead.current={week:weekStart,version,promise};
    return promise;
  }, [weekStart, permissions.canRequest]);
  useEffect(() => { latestLoad.current = { week: weekStart, load }; }, [weekStart, load]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const initialDraft = normalizeZoomRescheduleDraft(initialContext);
      if (initialDraft) { setRescheduleDraft(initialDraft); return; }
      if (!currentUser?.id) return;
      const draftKey = zoomRescheduleStorageKey(currentUser.id);
      const stored = sessionStorage.getItem(draftKey);
      if (!stored) return;
      try { const draft = normalizeZoomRescheduleDraft(JSON.parse(stored)); if (draft) setRescheduleDraft(draft); }
      catch { setError("A legacy booking recovery record could not be read. Keep it for support review."); }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [currentUser?.id, initialContext]);
  useEffect(() => { const kickoff = window.setTimeout(() => void load(), 0); return () => { window.clearTimeout(kickoff); loadVersion.current += 1; }; }, [load]);
  useEffect(() => {
    if (!permissions.canRequest) return;
    const refreshVisibleSchedule = () => { if (document.visibilityState === "visible" && !mutationInFlight.current && !liveUpdatesConnected.current) void load(true); };
    const timer = window.setInterval(refreshVisibleSchedule, 5000);
    const updates = createUpdateRefresh(async (_scopes,event) => { await load(true,!isPassiveUpdate(event),event?.signal); }, { invalidate: () => { ++loadVersion.current; }, onError: () => setError("Unable to read the latest schedule. Reconnecting will reconcile it.") });
    const unsubscribe = subscribeTeacherUpdates(event => {
      if (event.type === "health") liveUpdatesConnected.current = event.status === "connected";
      if (event.type === "invalidate" && event.scopes?.includes("zoom")) updates.request(event);
    });
    return () => { window.clearInterval(timer);unsubscribe();updates.dispose(); };
  }, [load, permissions.canRequest]);
  const classes = (data?.classes as Row[] | undefined) ?? [], items = (data?.items as Row[] | undefined) ?? [];
  const activeItems = [...items,...((data?.providerReservations as Row[]|undefined)??[])];
  const canApprove = permissions.canApprove && data?.canApprove === true;
  const selectedMeetingKey = selected ? zoomMeetingRequestKey(selectionVersion, selected) : "";
  const selectedMeetingLink = meetingLink.key === selectedMeetingKey ? meetingLink : null;
  // Occupancy cards are visible across Classes; their links remain private.
  const selectedCanReadMeeting = Boolean(selected && (canApprove || selected.can_request_booking));
  const selectedCanHaveMeeting = Boolean(drawer && selectedCanReadMeeting && selected && ["ACTIVE", "BOOKED"].includes(String(selected.status)));
  const selectedHasMeeting = Boolean(selected?.zoom_meeting_id ?? selected?.provider_meeting_id);
  const meetingUrl = selectedMeetingLink?.url ?? "";
  const meetingUrlState = selected && !selectedCanReadMeeting ? "RESTRICTED" : !selectedCanHaveMeeting ? "IDLE"
    : !selectedHasMeeting ? "UNAVAILABLE"
      : selectedMeetingLink?.status ?? "LOADING";
  // Provider identity is static application metadata, so account labels need
  // not wait for the week-specific schedule response.
  // Hidden accounts (old Zoom Account 2) get no board tab.
  const providerAccounts = ((data?.providerAccounts as Row[] | undefined) ?? ZOOM_PROVIDER_ACCOUNTS).filter((account) => !account.hidden);
  const visibleItems = items.filter((row) => String(row.provider_account_key) === boardAccount);
  // Board rows stay Zoom-only; a Zoom Slot Request may also target a non-Zoom Class (new meeting, Class Platform unchanged).
  const requestClasses = (data?.requestClasses as Row[] | undefined) ?? [];
  const bookableClasses = [...classes, ...requestClasses].filter((row, index, all) => (!data?.teacherId || Boolean(row.can_request_booking)) && all.findIndex((item) => item.id === row.id) === index);
  const allReplacementSourceLessons = (data?.replacementSourceLessons as Row[] | undefined) ?? [];
  const replacementSourceLessons = allReplacementSourceLessons.filter((row) => String(row.class_id) === form.classId);
  const selectedReplacementSource = replacementSourceLessons.find((row) => String(row.id) === form.originalLessonId);
  const appliedContext = useRef<Context>(null);
  useEffect(() => {
    if (!initialContext || initialContext === appliedContext.current || !data || !permissions.canRequest || normalizeZoomRescheduleDraft(initialContext)) return;
    const timer = window.setTimeout(() => {
      appliedContext.current = initialContext;
      if (initialContext.type === "REPLACEMENT") {
        const source = ((data.replacementSourceLessons as Row[] | undefined) ?? []).find((row) => String(row.class_id) === initialContext.classId && String(row.id) === initialContext.originalLessonId);
        if (!source) { notify("The selected Regular lesson is no longer eligible for Replacement.", "error"); clearContext(); return; }
        const context = zoomReplacementContext(source, [], initialContext.notes ?? "");
        // Schedule Lesson hand-off may carry the Teacher, new date/time and Calendar choice already entered.
        setForm((current) => ({ ...clearZoomReplacementSource(current), ...context, bookingId: crypto.randomUUID(), teacherId: initialContext.teacherId ?? "", calendarSyncEnabled: Boolean(initialContext.calendarSyncEnabled),
          lessonDate: initialContext.lessonDate ?? "", startTime: initialContext.startTime ?? context.originalStartTime, endTime: initialContext.endTime ?? context.originalEndTime }));
        if (context.providerAccountKey) setBoardAccount(context.providerAccountKey);
      } else {
        setForm((current) => ({ ...clearZoomReplacementSource(current), bookingId: crypto.randomUUID(), type: "EXTRA", classId: initialContext.classId ?? "", teacherId: initialContext.teacherId ?? "", calendarSyncEnabled: Boolean(initialContext.calendarSyncEnabled),
          lessonDate: initialContext.lessonDate ?? "", ...(initialContext.startTime ? { startTime: initialContext.startTime } : {}), ...(initialContext.endTime ? { endTime: initialContext.endTime } : {}), notes: "" }));
      }
      releaseModalOrigin(drawerOrigin); setSelected(null); setDrawer(true); clearContext();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialContext, data, permissions.canRequest, clearContext, notify]);
  // Booking and approval pickers offer only selectable accounts; hidden accounts
  // (old Zoom Account 2) never appear, even for a Replacement source or request on one.
  const selectedAvailability = zoomAccountAvailability(activeItems, { date: form.lessonDate, start: form.startTime, end: form.endTime }, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS);
  const selectedAccountKey = selectedAvailability.states.find((account) => account.key === form.providerAccountKey && !account.busy)?.key ?? "";
  const reviewAvailability = selected ? zoomAccountAvailability(activeItems.filter((row) => String(row.booking_id ?? "") !== String(selected.booking_id ?? "")), { date: String(selected.lesson_date), start: String(selected.start_time), end: String(selected.end_time) }, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS) : null;
  const approvalAccountKey = reviewAvailability?.states.some((account) => account.key === approvalAccount && !account.busy) ? approvalAccount : "";
  const dates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const scheduleViewport = useRef<HTMLDivElement>(null), initialScrollSet = useRef(false);

  useEffect(() => {
    if (!scheduleViewport.current || initialScrollSet.current) return;
    scheduleViewport.current.scrollTop = (14 - START_HOUR) * HOUR_HEIGHT;
    initialScrollSet.current = true;
  }, []);

  const changeWeek = (amount: -7 | 7) => { setFocusDate(null); setDatePickerOpen(false); setWeekStart(addDays(weekStart, amount)); };
  const chooseDate = (value: string) => { if (!value) return; setFocusDate(value); setWeekStart(startOfWeek(value)); setDatePickerOpen(false); };
  const goToday = () => { const malaysiaDate = malaysiaToday(); setFocusDate(malaysiaDate); setWeekStart(startOfWeek(malaysiaDate)); setDatePickerOpen(false); };

  function openSlot(date: string, minute: number, providerAccountKey: string) {
    const start = Math.max(START_HOUR * 60, Math.min((END_HOUR - 1) * 60, Math.round(minute / 30) * 30));
    const availability = zoomAccountAvailability(activeItems, { date, start: timeValue(start), end: timeValue(start + 60) });
    if (availability.states.find((account) => account.key === providerAccountKey)?.busy) return;
    setForm((current) => ({ ...clearZoomReplacementSource(current), bookingId: crypto.randomUUID(), classId: current.classId, teacherId: "", calendarSyncEnabled: false,
      type: "EXTRA", lessonDate: date, startTime: timeValue(start), endTime: timeValue(start + 60), providerAccountKey: isZoomProviderAccountSelectable(providerAccountKey) ? providerAccountKey : "", notes: "" }));
    clearContext();
    releaseModalOrigin(drawerOrigin); setSelected(null); setDrawer(true);
  }
  function openSchedule() {
    setForm((current) => ({ ...clearZoomReplacementSource(current), bookingId: crypto.randomUUID(),
      type: "EXTRA", classId: "", teacherId: "", lessonDate: "", startTime: "16:00", endTime: "17:00",
      providerAccountKey: isZoomProviderAccountSelectable(boardAccount) ? boardAccount : "", notes: "", calendarSyncEnabled: false }));
    clearContext();
    releaseModalOrigin(drawerOrigin); setSelected(null); setDrawer(true);
  }
  function closeDrawer() {
    if (busy) return;
    setDrawer(false); setSelected(null); clearContext();
    setForm((current) => ({ ...clearZoomReplacementSource(current), type: "EXTRA", teacherId: "", calendarSyncEnabled: false, notes: "" }));
  }
  function chooseReplacementSource(originalLessonId: string) {
    const source = replacementSourceLessons.find((row) => String(row.id) === originalLessonId);
    setForm((current) => {
      if (!source) return clearZoomReplacementSource(current);
      const context = zoomReplacementContext(source, [], current.notes);
      // A Teaching Team Regular defaults its Replacement to Teaching Team until a Teacher is chosen.
      const teamSource = Boolean(source.class_slot_id) && classes.some((row) => row.class_slot_id === source.class_slot_id && row.assignment_mode === "TEAM");
      return { ...current, ...context, teacherId: current.teacherId || (teamSource ? TEAM_TEACHER_CHOICE : ""), providerAccountKey: current.providerAccountKey || context.providerAccountKey };
    });
  }
  function inspect(row: Row) { releaseModalOrigin(drawerOrigin); setEditDraft(null); setSelectionVersion((version) => version + 1); setSelected(row); setApprovalAccount(String(row.provider_account_key ?? "")); setDrawer(true); }
  const reviewedRequest = useRef("");
  const reviewBookingId = reviewRequest?.bookingId, reviewDate = reviewRequest?.lessonDate;
  useEffect(() => {
    if (!reviewBookingId || !reviewDate || !data || data.weekStart !== startOfWeek(reviewDate) || reviewedRequest.current === reviewBookingId) return;
    const row = ((data.items as Row[] | undefined) ?? []).find(item => item.booking_id === reviewBookingId);
    if (!row) return;
    const timer = window.setTimeout(() => {
      reviewedRequest.current = reviewBookingId;
      drawerOrigin.current = null;
      setSelected(row); setApprovalAccount(String(row.provider_account_key ?? "")); setDrawer(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [data, reviewBookingId, reviewDate]);
  useEffect(() => {
    if (!selectedCanHaveMeeting || !selectedHasMeeting || !selected) return;
    let current = true;
    void request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({
      action: "meeting_link", classId: selected.class_id, classSlotId: selected.class_slot_id,
      occurrenceId: selected.occurrence_id, lessonDate: selected.lesson_date, type: selected.type,
      bookingId: selected.booking_id,
    }) }).then((result) => {
      if (!current) return;
      setMeetingLink({ key: selectedMeetingKey, url: typeof result.meetingUrl === "string" ? result.meetingUrl : undefined, status: result.status === "AVAILABLE" && typeof result.meetingUrl === "string" ? "AVAILABLE" : "UNAVAILABLE" });
    }).catch(() => { if (current) setMeetingLink({ key: selectedMeetingKey, status: "FAILED" }); });
    return () => { current = false; };
  // The identity key includes schedule/resource changes. Polling replaces row
  // objects; object identity must not refetch an unchanged provider link.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCanHaveMeeting, selectedHasMeeting, selectedMeetingKey]);
  async function exactOccurrence(row: Row): Promise<Row> {
    if (row.occurrence_id) return { ...row, id: row.occurrence_id, occurrence_id: row.occurrence_id };
    if (row.type !== "REGULAR" || !row.class_slot_id) throw new Error("This exact lesson occurrence is no longer available. Refresh Zoom Schedule and try again.");
    const result = await request("/api/app", { method: "POST", body: JSON.stringify({ action: "ensure_regular_occurrence", classId: row.class_id, classSlotId: row.class_slot_id, lessonDate: row.lesson_date }) });
    const occurrence = result.occurrence as Row;
    return { ...row, ...occurrence, occurrence_id: occurrence.id };
  }
  async function verifyRecoverySource() {
    if(!rescheduleDraft || mutationInFlight.current)return;
    mutationInFlight.current=true;setBusy(true);
    try{
      const result=await request("/api/app",{method:"POST",body:JSON.stringify({action:"lesson_cancellation_state",classId:rescheduleDraft.classId,occurrenceId:rescheduleDraft.sourceOccurrenceId,bookingId:rescheduleDraft.sourceBookingId})});
      setRecoveryVerified(result.cancellationConfirmed === true);
      notify(result.cancellationConfirmed === true ? "Cancellation confirmed. Add a new schedule manually." : "Cancellation is unconfirmed. Retry Cancel Lesson on the source; recovery evidence is retained.",result.cancellationConfirmed === true ? "success" : "error");
    }catch(error){notify(error instanceof Error?error.message:"Recovery verification failed; evidence is retained.","error");}
    finally{mutationInFlight.current=false;setBusy(false);}
  }
  function followExtra(result: Row) {
    if (!result?.attachingMeeting) return;
    void followExtraMeeting(String(result.id), (message, ready) => { notify(message, ready ? "success" : "error"); if (ready) void load(true, true); });
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (mutationInFlight.current || (form.type === "REPLACEMENT" && !selectedAccountKey)) return;
    if(rescheduleDraft && !recoveryVerified){notify("Verify the legacy cancellation before adding a booking.","error");return;}
    if (!form.teacherId) { notify("Select Teacher for this lesson.", "error"); return; }
    mutationInFlight.current = true; setBusy(true);
    try {
      // An Extra names no Weekly Slot: the server borrows the Class meeting's last Regular (owner decision 2026-12-25).
      const {teacherId:selectedTeacherId,classSlotId,...rest}=form;
      const fields=form.type==="EXTRA"?rest:{...rest,classSlotId};
      const result = await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "submit", ...fields,
        ...(selectedTeacherId===TEAM_TEACHER_CHOICE?{teamAssignment:true}:{teacherId:selectedTeacherId}),
        providerAccountKey: selectedAccountKey }) });
      signalMutation("zoom-submit"); setDrawer(false); clearContext(); setForm((current) => ({ ...clearZoomReplacementSource(current), type: "EXTRA", teacherId: "", notes: "" }));
      notify(result?.awaitingOccurrence ? String(result.providerWarning || EXTRA_ATTACHING) : canApprove ? "Zoom lesson scheduled." : "Zoom slot request submitted for approval.");
      followExtra(result);
      await load(false,true);
    }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to submit booking.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }
  async function review(action: "approve" | "reject") {
    if (!selected?.booking_id || mutationInFlight.current) return;
    mutationInFlight.current = true; setBusy(true);
    try {
      const result = await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action, bookingId: selected.booking_id,
        ...(action === "approve" && selected.booking_type !== "EXTRA" ? { providerAccountKey: approvalAccountKey } : {}) }) });
      try { signalMutation(`zoom-${action}`); } catch { /* Saved approval still refreshes without browser storage. */ }
      setDrawer(false);
      notify(result?.awaitingOccurrence ? String(result.providerWarning || EXTRA_ATTACHING) : action === "approve" ? "Zoom booking approved." : "Zoom booking rejected.");
      followExtra(result);
      await load(false,true);
    }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Unable to review booking.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }

  async function beginEdit() {
    if(!selected||mutationInFlight.current)return;
    mutationInFlight.current=true;setBusy(true);
    try{const lesson=await exactOccurrence(selected);setEditDraft({lesson,operationId:crypto.randomUUID(),lessonDate:String(lesson.lesson_date),startTime:String(lesson.start_time).slice(0,5),endTime:String(lesson.end_time).slice(0,5)});}
    catch(error){notify(error instanceof Error?error.message:'Unable to edit lesson.','error');}
    finally{mutationInFlight.current=false;setBusy(false);}
  }
  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();if(!editDraft||mutationInFlight.current)return;
    mutationInFlight.current=true;setBusy(true);
    try{
      await request('/api/app',{method:'POST',body:JSON.stringify({action:'edit_scheduled_lesson',classId:editDraft.lesson.class_id,occurrenceId:editDraft.lesson.id,operationId:editDraft.operationId,expected:editDraft.lesson,lessonDate:editDraft.lessonDate,startTime:editDraft.startTime,endTime:editDraft.endTime})});
      try{signalMutation('edit_scheduled_lesson');}catch{/* Confirmed saves still refresh when browser storage is unavailable. */}setEditDraft(null);setDrawer(false);notify('Lesson time saved.');await load(true,true);
    }catch(error){notify(error instanceof Error?error.message:'The occurrence edit is unverified.','error');}
    finally{mutationInFlight.current=false;setBusy(false);}
  }

  async function restoreSelected() {
    if (!selected || selected.status !== "CANCELLED" || String(selected.booking_type ?? selected.type) !== "REGULAR" || !selected.occurrence_id || mutationInFlight.current) return;
    mutationInFlight.current = true; setBusy(true);
    try {
      const result = await request("/api/app", { method: "POST", body: JSON.stringify({ action: "restore_lesson", classId: selected.class_id, occurrenceId: selected.occurrence_id }) });
      ++loadVersion.current;
      setData(current => applyScheduleResult(current,result,selected));
      onOccurrenceCancelled?.(result);
      signalMutation("zoom-restore-lesson"); setDrawer(false); notify(result.zoomRestoreMode === "ORIGINAL_OCCURRENCE" ? "Original Zoom occurrence verified and restored." : "Lesson restored with a verified Zoom meeting.");
      void load(true,true);
    } catch (cause) { if (cause instanceof Error && cause.message.includes("timed out")) void load(true,true); notify(cause instanceof Error ? cause.message : "Unable to verify and restore this occurrence. The lesson remains cancelled.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }

  async function cancelSelected(choice: "cancel" | "replacement" = "cancel") {
    if (!selected || mutationInFlight.current) return;
    mutationInFlight.current = true; setBusy(true);
    try {
      if (selected.status === "PENDING") { await request("/api/zoom-schedule", { method: "POST", body: JSON.stringify({ action: "cancel", bookingId: selected.booking_id }) }); ++loadVersion.current; setData(current => current ? {...current,items:(current.items as Row[]).filter(row => row.booking_id !== selected.booking_id)} : current); }
      else {
        const occurrence = await exactOccurrence(selected);
        if (choice === "replacement") {
          setCancelOpen(false); setDrawer(false); createReplacement?.(occurrence); return;
        }
        const requestStartedAt = performance.now();
        const result = await request("/api/app", { method: "POST", body: JSON.stringify({ action: "cancel_lesson", classId: selected.class_id, occurrenceId: occurrence.occurrence_id, lessonDate: selected.lesson_date, reason: "Zoom lesson cancelled" }) });
        const requestCompletedAt = performance.now();
        ++loadVersion.current;
        onOccurrenceCancelled?.(result);
        setData(current => applyScheduleResult(current,result,selected));
        signalMutation("zoom-cancel-lesson");
        const cancellationNotice=[result.zoomCancellationWarning,result.originalRestoreWarning,result.calendarCleanupWarning].filter(Boolean).join(" ") || (result.originalRestoreStatus === "RESTORED" ? "Replacement cancelled. Original Regular restored." : "Lesson cancelled.");
        setCancelOpen(false); setDrawer(false); notify(cancellationNotice,result.originalRestoreWarning || result.calendarCleanupWarning ? "error" : "success");
        const refreshStartedAt = performance.now();
        void load(true, true).then(() => console.info("brightpath_zoom_cancel_client_timing", { request_ms: Math.round(requestCompletedAt - requestStartedAt), refresh_ms: Math.round(performance.now() - refreshStartedAt) }));
        return;
      }
      setCancelOpen(false); setDrawer(false); notify(selected.status === "PENDING" ? "Zoom request cancelled." : "Lesson cancelled."); await load();
    } catch (cause) { void load(true,true); notify(cause instanceof Error ? cause.message : "Unable to cancel Zoom lesson.", "error"); }
    finally { mutationInFlight.current = false; setBusy(false); }
  }

  async function retrySelectedCalendar() {
    if(!selected || mutationInFlight.current)return;
    mutationInFlight.current=true;setBusy(true);setCalendarRetrying(true);
    try {const occurrence=await exactOccurrence(selected);const result=await request("/api/app",{method:"POST",body:JSON.stringify({action:"retry_calendar_sync",classId:selected.class_id,occurrenceId:occurrence.occurrence_id})});notify(result.calendarSync === "PARTIAL_FAILED" ? "Some Teacher calendars failed; retry remains available." : result.calendarSync === "FAILED" ? "Calendar sync failed; retry remains available." : result.calendarNotConnected ? "Teacher Calendar not connected; connect in Settings." : result.calendarSync === "SYNCED" ? "Calendar synced." : "Calendar retry finished.",["FAILED","PARTIAL_FAILED"].includes(String(result.calendarSync)) || result.calendarNotConnected ? "error" : "success");signalMutation("lesson-calendar-retry");await load();setDrawer(false);}
    catch(error){notify(error instanceof Error?error.message:"Calendar retry failed.","error");}
    finally{mutationInFlight.current=false;setBusy(false);setCalendarRetrying(false);}
  }
  if (!permissions.roleKnown) return <section className="mx-auto max-w-[1480px]" aria-busy="true"><p className="text-sm text-slate-500">Loading Zoom Schedule access…</p></section>;

  const selectedTiming = selected ? malaysiaLessonTiming(String(selected.lesson_date), String(selected.start_time), String(selected.end_time)) : null;
  const selectedAttendanceOpen = String(selected?.attendance_state ?? selected?.attendance_status ?? "") === "OPEN";
  const selectedCompleted = selected?.status === "COMPLETED" || selected?.attendance_state === "CLOSED" || selected?.attendance_status === "CLOSED";
  const selectedEnded = Boolean(selectedTiming?.ended);
  if (!permissions.canRequest) return <p role="alert" className="p-6 text-sm text-slate-600">Zoom Schedule access is disabled. Ask the Main Admin for access.</p>;
  const cancellationHasChoice = selected?.type === "REGULAR" && selected.status !== "PENDING";
  const pendingRequestSelected = selected?.status === "PENDING";
  return <section className="mx-auto max-w-[1480px]">
    <header className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 ref={boardHeading} tabIndex={-1} className="text-2xl font-semibold tracking-[-0.025em] text-[#123b57]">Zoom Schedule</h2>
      </div>
      <div className={`flex flex-wrap items-center gap-2 ${currentUser?.role === "MAIN_ADMIN" ? "" : "ml-auto"}`}>{rescheduleDraft?.cancellationStatus && <><span role="status" className="text-sm text-slate-600">{recoveryVerified ? "Legacy cancellation confirmed · book manually" : "Legacy cancellation unconfirmed · recovery evidence retained"}</span><Button size="sm" variant="outline" disabled={busy} onClick={()=>void verifyRecoverySource()}>Check source</Button></>}<Button size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={openSchedule}><Plus className="size-3.5"/>Add Schedule</Button>{createClassFromZoom && currentUser?.role === "MAIN_ADMIN" && <ZoomImport notify={notify} openCreateClass={createClassFromZoom} openClassDetail={openClassDetail}/>}</div>
    </header>
    {canApprove && Array.isArray(data?.extraLoans) && (data.extraLoans as Row[]).map(loan =>
      <p key={String(loan.bookingId)} role={loan.warning ? "alert" : "status"}
        className={loan.warning ? "mb-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950" : "mb-2 text-sm text-slate-600"}>
        {String(loan.className)} · Regular {String(loan.regular)} MYT · Extra {String(loan.extra)} MYT · {String(loan.message)}
      </p>)}

    {error && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"><span>{error}</span><Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}>{loading ? "Retrying…" : "Retry schedule"}</Button></div>}

    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_12px_40px_rgba(14,58,90,0.07)]">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-[#f8fafc] px-4 py-2.5" aria-label="Zoom Schedule week controls">
        <div className="flex min-w-0 grow basis-[26rem] items-center gap-1 sm:max-w-xl">
          <Button aria-label="Previous week" size="sm" variant="ghost" onClick={() => changeWeek(-7)}><ChevronLeft className="size-4"/><span className="hidden sm:inline">Previous</span></Button>
          <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}><div className="min-w-0 flex-1 text-center"><PopoverTrigger asChild><button type="button" aria-label="Jump to date" aria-expanded={datePickerOpen} className="w-full rounded-md px-2 py-1.5 text-xs font-semibold tabular-nums text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 sm:text-sm"><CalendarDays className="mr-1.5 inline size-3.5 -translate-y-px text-slate-400"/>{weekRangeLabel(weekStart, addDays(weekStart, 6))}</button></PopoverTrigger><PopoverContent role="dialog" aria-label="Jump to date" align="center" className="w-64 rounded-lg border-slate-200 bg-white p-3 text-left shadow-lg"><label className="block text-xs font-semibold text-slate-600">Select a date<input aria-label="Select a date" type="date" value={focusDate ?? ""} className="mt-2 block w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm text-slate-800" onChange={(event) => chooseDate(event.target.value)}/></label><Button size="sm" variant="ghost" className="mt-2 w-full" onClick={goToday}>Today</Button></PopoverContent></div></Popover>
          <Button aria-label="Next week" size="sm" variant="ghost" onClick={() => changeWeek(7)}><span className="hidden sm:inline">Next</span><ChevronRight className="size-4"/></Button>
        </div>
        <div className="flex items-center gap-2"><Video className="hidden size-3.5 text-sky-700 sm:block"/><span className="hidden text-xs font-medium text-slate-600 sm:inline">Zoom Account</span><div role="radiogroup" aria-label="Zoom Account" className="flex rounded-lg bg-white p-1 ring-1 ring-slate-200">{providerAccounts.map((account) => { const key = String(account.key); const chosen = key === boardAccount; return <button key={key} type="button" role="radio" aria-checked={chosen} onClick={() => setBoardAccount(key)} className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-700 ${chosen ? "bg-primary text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}>{chosen && <Check className="mr-1 inline size-3"/>}{String(account.label)}</button>; })}</div></div>
      </div>

      <div ref={scheduleViewport} data-schedule-scroll-viewport="true" className="h-[min(620px,calc(100dvh-17rem))] min-h-[420px] overflow-y-auto overflow-x-auto overscroll-contain scrollbar-thin">
        <div className="min-w-[760px] lg:min-w-0">
          <div className="sticky top-0 z-30 grid grid-cols-[68px_repeat(7,minmax(0,1fr))] border-b border-slate-200 bg-white/95 shadow-[0_1px_0_rgba(15,23,42,0.04)] backdrop-blur">
            <div className="flex items-center justify-center text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-400">Time</div>
            {dates.map((date) => <div key={date} aria-current={date === focusDate ? "date" : undefined} className={`ml-1 rounded-t-lg px-1 py-2 text-center ${date === focusDate ? "bg-sky-100 ring-1 ring-inset ring-sky-300" : date === today ? "bg-[#eaf5fb]" : ""}`}><div className={`text-[10px] font-semibold uppercase tracking-[0.08em] ${date === today ? "text-sky-700" : "text-slate-400"}`}>{weekday(date)}</div><div className={`mt-0.5 text-xs font-semibold tabular-nums ${date === today ? "text-[#123b57]" : "text-slate-700"}`}>{monthDay(date)}{date === today && <span className="ml-1 hidden rounded bg-primary px-1 py-0.5 text-[8px] uppercase tracking-wide text-white xl:inline">Today</span>}</div></div>)}
          </div>
          <div className="grid grid-cols-[68px_repeat(7,minmax(0,1fr))] bg-white">
            <div className="relative bg-[#fafbfd]" style={{ height: HOURS.length * HOUR_HEIGHT }}>{TIME_LABELS.map((hour) => {
              const boundary = hour === START_HOUR ? "start" : hour === END_HOUR ? "end" : undefined;
              const boundaryPosition = boundary === "start" ? "translate-y-1" : boundary === "end" ? "-translate-y-full -mt-1" : "-translate-y-1/2";
              return <span key={hour} data-time-boundary={boundary} className={`absolute inset-x-0 whitespace-nowrap pr-2 text-right text-[10px] font-medium tabular-nums text-slate-500 sm:text-[11px] ${boundaryPosition}`} style={{ top: (hour - START_HOUR) * HOUR_HEIGHT }}>{displayTime(`${String(hour % 24).padStart(2, "0")}:00`)}</span>;
            })}</div>
            {dates.map((date) => <div key={date} data-selected-day-body={date === focusDate || undefined} className={`relative ml-1 bg-slate-50/60 ${date === focusDate ? "bg-sky-50/50 ring-1 ring-inset ring-sky-200" : date === today ? "bg-[#f7fbfd]" : ""}`} style={{ height: HOURS.length * HOUR_HEIGHT }}>
              {HOURS.map((hour) => { const accountBusy = zoomAccountAvailability(activeItems, { date, start: timeValue(hour * 60), end: timeValue(hour * 60 + 60) }).states.find((account) => account.key === boardAccount)?.busy; return <button key={hour} type="button" disabled={accountBusy} aria-label={`${accountBusy ? "Busy" : "Book"} ${providerAccounts.find((account) => String(account.key) === boardAccount)?.label ?? "Zoom account"} on ${date} at ${displayTime(`${hour}:00`)}`} onClick={() => openSlot(date, hour * 60, boardAccount)} className={`group/slot absolute inset-x-0 flex items-center justify-center border-t border-slate-100 transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-sky-600 ${accountBusy ? "cursor-not-allowed bg-slate-100/40" : "hover:bg-sky-50/70 focus-visible:bg-sky-50"}`} style={{ top: (hour - START_HOUR) * HOUR_HEIGHT, height: HOUR_HEIGHT }}><span className="grid size-5 scale-75 place-items-center rounded-full border border-sky-200 bg-white text-sky-700 opacity-0 shadow-sm transition-[opacity,transform] group-hover/slot:scale-100 group-hover/slot:opacity-100 group-focus-visible/slot:scale-100 group-focus-visible/slot:opacity-100"><Plus className="size-3"/></span></button>; })}
              {visibleItems.filter((row) => String(row.lesson_date) === date).map((row) => {
                const start = minutes(row.start_time);
                const end = minutes(row.end_time);
                if (start === null || end === null) return null;
                const geometry = zoomScheduleGeometry(start, end);
                if (!geometry) return null;
                const { top, height } = geometry;
                const members = (lessonTeachers?.(row) ?? [{ id: String(row.teacher_id ?? ""), name: String(row.teacher_name ?? "Unassigned"), color: teacherColor(row.teacher_id) }]).slice(0, 1);
                const rowTeacherColor = members[0].color;
                const surface = classTeacherStyle(rowTeacherColor, members);
                const activeColor = rowTeacherColor.known && !["PENDING", "CANCELLED", "REPLACED", "REJECTED"].includes(String(row.status));
                return <button key={String(row.id)} type="button" data-zoom-card="true" data-teacher-color={rowTeacherColor.known ? rowTeacherColor.background : "fallback"} onClick={() => inspect(row)} className={`absolute left-1 right-1 z-20 overflow-hidden rounded-[6px] border py-1.5 pl-2.5 pr-1.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600 ${activeColor ? "zoom-teacher-surface" : eventTone(row)}`} style={{ top, height, ...surface }}>
                  <span aria-hidden="true" data-zoom-teacher-accent className="absolute inset-y-0 left-0 w-[4px]" style={{ backgroundColor: rowTeacherColor.background, backgroundImage: surface["--class-stripe"], boxShadow: `inset -1px 0 0 ${rowTeacherColor.accent}` }}/>
                  <span className="line-clamp-2 block text-[10px] font-semibold leading-3" title={lessonIdentity(row)}>{lessonIdentity(row)}</span>
                  <span className="block whitespace-nowrap text-[8px] font-medium leading-3 tabular-nums">{displayTime(row.start_time)}–{displayTime(row.end_time)}</span>
                  <span className="block truncate leading-3"><TeacherChips members={members} compact /></span>
                  <span className={`mt-px inline-block max-w-full truncate rounded-sm border px-1 text-[8px] font-semibold leading-2.5 ${eventTone(row)}`}>{eventLabel(row)}</span>
                </button>;
              })}
            </div>)}
          </div>
        </div>
      </div>
      <div className="flex justify-end border-t border-slate-200 bg-[#f8fafc] px-4 py-2 text-[10px] text-slate-500">{loading ? "Updating…" : `${visibleItems.length} scheduled ${visibleItems.length === 1 ? "item" : "items"}`}</div>
    </div>

    <Sheet open={drawer} onOpenChange={(open) => { if (!open) closeDrawer(); else setDrawer(true); }}><SheetContent ref={drawerContent} onOpenAutoFocus={event => { event.preventDefault(); drawerContent.current?.focus(); }} onCloseAutoFocus={event => { event.preventDefault(); returnModalFocus(drawerOrigin); }} className="flex w-full flex-col overflow-hidden p-0 sm:max-w-[480px]"><SheetHeader className="border-b border-slate-200 bg-[#f8fafc] px-6 pb-5 pt-6"><div className="mb-2 grid size-9 place-items-center rounded-lg bg-primary text-white"><Video className="size-4"/></div><SheetTitle className="text-xl tracking-tight text-[#123b57]">{selected ? "Zoom lesson details" : canApprove ? "Create Zoom Lesson" : "Request Zoom Slot"}</SheetTitle></SheetHeader>
          {selected ? <div className="flex-1 overflow-y-auto p-6"><div className="overflow-hidden rounded-xl bg-primary text-white shadow-[0_8px_24px_rgba(14,58,90,0.15)]"><div className="border-b border-white/10 px-5 py-4"><span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-200">{eventLabel(selected)} · {String(selected.provider_account_label ?? "Account not assigned")}</span><p className="mt-1 text-lg font-semibold">{String(selected.class_name)}</p><p className="mt-0.5 text-sm text-sky-100">{String(selected.subject ?? "No subject")}</p></div><div className="grid grid-cols-2 divide-x divide-white/10"><div className="px-5 py-3"><span className="block text-[10px] text-sky-200">Date</span><strong className="mt-0.5 block text-sm">{weekday(String(selected.lesson_date))}, {monthDay(String(selected.lesson_date))}</strong></div><div className="px-5 py-3"><span className="block text-[10px] text-sky-200">Time</span><strong className="mt-0.5 block text-sm tabular-nums">{displayTime(selected.start_time)}–{displayTime(selected.end_time)}</strong></div></div></div><div className="mt-7"><p className="mb-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Lesson information</p><dl className="divide-y divide-slate-100 border-y border-slate-100 text-sm"><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Account</dt><dd className="font-medium text-slate-800">{String(selected.provider_account_label ?? "Account not assigned")}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Teacher</dt><dd className="font-medium text-slate-800">{lessonTeachers ? <TeacherChips members={lessonTeachers(selected)} /> : <LessonTeacherBadge name={String(selected.teacher_name ?? "Unassigned")}/>}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Type</dt><dd className="font-medium text-slate-800">{lessonType(selected)}</dd></div><div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Status</dt><dd className="font-medium text-slate-800">{String(selected.status)}</dd></div>{Boolean(selected.zoom_meeting_id ?? selected.provider_meeting_id) && <div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Meeting ID</dt><dd className="font-mono text-slate-800">{String(selected.zoom_meeting_id ?? selected.provider_meeting_id)}</dd></div>}{Boolean(selected.notes) && <div className="grid grid-cols-[92px_1fr] gap-3 py-3"><dt className="text-slate-500">Notes</dt><dd className="text-slate-700">{String(selected.notes)}</dd></div>}</dl></div>{Boolean(selected.can_request_booking) && openClassDetail && <div className="mt-6 flex justify-end"><Button variant="outline" onClick={()=>{setDrawer(false);openClassDetail(String(selected.class_id));}}>Open Class Detail</Button></div>}{canApprove && selected.status === "PENDING" && <>{selected.booking_type !== "EXTRA" && <div className="mt-6"><ApprovalAccountSelector availability={reviewAvailability!} value={approvalAccountKey} onChange={setApprovalAccount}/></div>}<div className="mt-6 flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => void review("reject")}><X/>Reject</Button><Button className="bg-primary hover:bg-[#164d72]" disabled={busy || (selected.booking_type !== "EXTRA" && (!approvalAccountKey || Boolean(reviewAvailability?.states.find((account) => account.key === approvalAccountKey)?.busy)))} onClick={() => void review("approve")}><Check/>Approve booking</Button></div></>}{selected.status === "PENDING" && !canApprove && Boolean(selected.can_request_booking) && <div className="mt-6 flex justify-end"><Button variant="outline" className="text-rose-700" disabled={busy} onClick={() => void cancelSelected()}><X/>Cancel Request</Button></div>}{Boolean(selected.can_request_booking) && selected.status === "ACTIVE" && <div className="mt-4 flex flex-wrap items-center gap-2"><LessonCalendarIndicator status={selected.calendar_sync_status} canRetry={!selectedCompleted && !selectedEnded} processing={calendarRetrying} disabled={busy} onRetry={()=>void retrySelectedCalendar()} recipients={Array.isArray(selected.calendar_recipients) ? (selected.calendar_recipients as Array<{teacherId:string;status:string}>).map(recipient=>({name:String(((data?.teachers as Row[]|undefined)??[]).find(teacher=>teacher.id===recipient.teacherId)?.english_name ?? "Teacher"),status:recipient.status})) : []}/>{!selectedAttendanceOpen && ["AVAILABLE","NOT_RECORDED"].includes(String(selected.attendance_state)) && <Button disabled={busy} onClick={()=>{setDrawer(false);openAttendance?.(selected);}}>Attendance / Lesson Note</Button>}</div>}{selectedAttendanceOpen && Boolean(selected.can_request_booking) && <div className="mt-6 flex justify-end"><Button disabled={busy} onClick={()=>{setDrawer(false);openAttendance?.(selected);}}>Continue Attendance</Button></div>}{selectedCompleted && Boolean(selected.can_request_booking) && <div className="mt-6 flex justify-end"><Button variant="outline" onClick={()=>{setDrawer(false);openAttendance?.(selected);}}>View Attendance</Button></div>}{selected.status === "CANCELLED" && String(selected.booking_type ?? selected.type)==="REPLACEMENT" && Boolean(selected.occurrence_id) && (canApprove || Boolean(selected.can_request_booking)) && <Button className="mt-3" variant="outline" disabled={busy} onClick={()=>void cancelSelected("cancel")}>{busy?'Recovering…':'Retry original Regular recovery'}</Button>}{selected.status === "CANCELLED" && String(selected.booking_type ?? selected.type) === "REGULAR" && Boolean(selected.occurrence_id) && (canApprove || Boolean(selected.can_request_booking)) && <Button className="mt-3" variant="outline" disabled={busy} onClick={()=>void restoreSelected()}>{busy ? "Restoring…" : "Restore Lesson"}</Button>}{selected.status === "CANCELLED" && String(selected.booking_type ?? selected.type) === "EXTRA" && <p className="mt-3 text-sm text-slate-500">Book a new lesson manually in Zoom Schedule.</p>}{data?.zoomLifecycleV3===true && selected.status==='ACTIVE' && !selectedAttendanceOpen && !selectedCompleted && !selectedEnded && ['REGULAR','REPLACEMENT'].includes(String(selected.booking_type??selected.type)) && (canApprove||Boolean(selected.can_request_booking)) && <div className="mt-4">{editDraft ? <form onSubmit={saveEdit} className="space-y-3"><label className="block text-sm">Lesson date<Input type="date" required value={editDraft.lessonDate} onChange={event=>setEditDraft({...editDraft,lessonDate:event.target.value})}/></label><label className="block text-sm">Start time<Input type="time" required value={editDraft.startTime} onChange={event=>setEditDraft({...editDraft,startTime:event.target.value})}/></label><label className="block text-sm">End time<Input type="time" required value={editDraft.endTime} onChange={event=>setEditDraft({...editDraft,endTime:event.target.value})}/></label><Button type="submit" disabled={busy}>Save lesson time</Button><Button type="button" variant="ghost" disabled={busy} onClick={()=>setEditDraft(null)}>Cancel edit</Button></form> : <Button variant="outline" disabled={busy} onClick={()=>void beginEdit()}>Edit lesson time</Button>}</div>}{selected.status === "ACTIVE" && !selectedAttendanceOpen && !selectedCompleted && !selectedEnded && (canApprove || Boolean(selected.can_request_booking)) && <div className="mt-6 flex justify-end"><Button variant="outline" className="text-rose-700" disabled={busy} onClick={()=>{setCancelChoice(null);releaseModalOrigin(cancelOrigin);setCancelOpen(true);}}><X/>Cancel Lesson</Button></div>}</div> : <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col"><div className="flex-1 space-y-5 overflow-y-auto p-6"><div className="grid grid-cols-[1fr_auto] items-center overflow-hidden rounded-xl border border-sky-100 bg-[#eef8fc]"><div className="px-4 py-3"><p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-700">Selected slot</p><p className="mt-1 text-sm font-semibold text-[#123b57]">{form.lessonDate ? `${weekday(form.lessonDate)}, ${monthDay(form.lessonDate)}` : "Choose a date"}</p></div><div className="border-l border-sky-100 px-4 py-3 text-sm font-semibold tabular-nums text-[#123b57]">{displayTime(form.startTime)}–{displayTime(form.endTime)}</div></div>{form.type === "REPLACEMENT" && <label className="block text-sm font-medium text-slate-700">Zoom Account<Select value={form.providerAccountKey} onValueChange={(providerAccountKey) => setForm({ ...form, providerAccountKey })}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select Zoom account"/></SelectTrigger><SelectContent>{selectedAvailability.states.map((account) => <SelectItem key={account.key} value={account.key} disabled={account.busy}>{account.label}{account.busy ? " — unavailable" : ""}</SelectItem>)}</SelectContent></Select>{form.providerAccountKey && !selectedAccountKey && <span role="alert" className="mt-1.5 block text-xs font-medium text-rose-700">{selectedAvailability.states.find((account) => account.key === form.providerAccountKey)?.label ?? "This Zoom account"} is unavailable at this time. Choose another account.</span>}</label>}<div><p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Lesson details</p><div className="space-y-4"><label className="block text-sm font-medium text-slate-700">Lesson type<Select value={form.type} onValueChange={(type) => { clearContext(); setForm({ ...clearZoomReplacementSource(form), type }); }}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="REPLACEMENT">Replacement</SelectItem><SelectItem value="EXTRA">Extra Lesson</SelectItem></SelectContent></Select></label><label className="block text-sm font-medium text-slate-700">Class<Select value={form.classId} onValueChange={(classId) => { clearContext(); setForm({ ...clearZoomReplacementSource(form), classId, teacherId: "", calendarSyncEnabled: false }); }}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select Class"/></SelectTrigger><SelectContent>{bookableClasses.map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.name)}</SelectItem>)}</SelectContent></Select></label><label className="block text-sm font-medium text-slate-700">Select Teacher *<Select value={form.teacherId} onValueChange={(teacherId) => {const memberIds=teacherId===TEAM_TEACHER_CHOICE?((data?.classTeachers as Row[]|undefined)??[]).filter((member)=>String(member.class_id)===form.classId).map((member)=>String(member.teacher_id)):[teacherId];const teachers=((data?.teachers as Row[]|undefined)??[]).filter((row)=>memberIds.includes(String(row.id)));setForm({...form,teacherId,calendarSyncEnabled:teachers.some((teacher)=>Boolean(teacher.calendar_connected)&&Boolean(teacher.calendar_sync_default_enabled))});}}><SelectTrigger className="mt-1.5 w-full"><SelectValue placeholder="Select Teacher or Teaching Team"/></SelectTrigger><SelectContent>{((data?.classTeachers as Row[]|undefined)??[]).some((member)=>String(member.class_id)===form.classId)&&<SelectItem value={TEAM_TEACHER_CHOICE}>Teaching Team</SelectItem>}{((data?.classTeachers as Row[]|undefined)??[]).filter((member)=>String(member.class_id)===form.classId).map((member)=><SelectItem key={String(member.teacher_id)} value={String(member.teacher_id)}>{String(member.teacher_name)}</SelectItem>)}</SelectContent></Select></label>{form.type === "REPLACEMENT" && <div className="space-y-2"><label className="block text-sm font-medium text-slate-700">Replacement for<Select value={form.originalLessonId} onValueChange={chooseReplacementSource}><SelectTrigger className="mt-1.5 w-full bg-white"><SelectValue placeholder="Select an upcoming lesson"/></SelectTrigger><SelectContent>{replacementSourceLessons.map((lesson) => <SelectItem key={String(lesson.id)} value={String(lesson.id)}>{weekday(String(lesson.lesson_date))}, {monthDay(String(lesson.lesson_date))} · {displayTime(lesson.start_time)}–{displayTime(lesson.end_time)}</SelectItem>)}</SelectContent></Select></label>{selectedReplacementSource && <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-800">Original Regular lesson: {monthDay(String(selectedReplacementSource.lesson_date))} · {displayTime(selectedReplacementSource.start_time)}–{displayTime(selectedReplacementSource.end_time)} · {selectedReplacementSource.original_platform_type && selectedReplacementSource.original_platform_type !== "ZOOM" ? platformLabel({platform_type:selectedReplacementSource.original_platform_type}) : String(ZOOM_PROVIDER_ACCOUNTS.find((account) => account.key === selectedReplacementSource.original_provider_account_key)?.label ?? "Account unavailable")}</p>}{replacementSourceLessons.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">No eligible upcoming lessons are available to replace.</p>}</div>}</div></div><div><p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Date and time</p><div className="space-y-4"><label className="block text-sm font-medium text-slate-700">Date<Input className="mt-1.5" type="date" required value={form.lessonDate} onChange={(event) => setForm({ ...form, lessonDate: event.target.value })}/></label><div className="grid grid-cols-2 gap-3"><label className="block text-sm font-medium text-slate-700">Start time<Input className="mt-1.5" type="time" required step="1800" value={form.startTime} onChange={(event) => setForm({ ...form, startTime: event.target.value })}/></label><label className="block text-sm font-medium text-slate-700">End time<Input className="mt-1.5" type="time" required step="1800" value={form.endTime} onChange={(event) => setForm({ ...form, endTime: event.target.value })}/></label></div><p className="flex items-center gap-1.5 text-xs text-slate-400"><Clock3 className="size-3.5"/>Adjustments use 30-minute increments.</p></div></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.calendarSyncEnabled} onChange={(event)=>setForm({...form,calendarSyncEnabled:event.target.checked})}/>Sync to Google Calendar</label><label className="block text-sm font-medium text-slate-700">Notes <span className="font-normal text-slate-400">(optional)</span><Textarea className="mt-1.5 min-h-20" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })}/></label></div><SheetFooter className="flex-row justify-end border-t border-slate-200 bg-white px-6 py-4"><Button type="button" variant="ghost" onClick={closeDrawer}>Cancel</Button><Button className="bg-primary hover:bg-[#164d72]" disabled={busy || Boolean(rescheduleDraft && !recoveryVerified) || !form.teacherId || !form.classId || !form.lessonDate || (form.type === "REPLACEMENT" && (!selectedAccountKey || selectedAvailability.full || !form.originalLessonId))}>{busy ? (canApprove ? "Creating…" : "Submitting…") : canApprove ? "Create Zoom Lesson" : "Submit Request"}</Button></SheetFooter></form>}
      {selected && <ZoomLessonStatus selected={selected} meetingUrl={meetingUrl} meetingUrlState={meetingUrlState}/>}
    </SheetContent></Sheet>
    <AlertDialog open={cancelOpen} onOpenChange={(open)=>{if(!busy){setCancelOpen(open);if(!open)setCancelChoice(null);}}}><AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); if (drawerOpen.current) returnModalFocus(cancelOrigin); }}><AlertDialogHeader><AlertDialogTitle>{selectedTiming?.active?"Cancel ongoing lesson?":"Cancel Lesson?"}</AlertDialogTitle>{(selectedTiming?.active||cancellationHasChoice)&&<AlertDialogDescription>{selectedTiming?.active?"This lesson has started. Choose for this occurrence.":"Choose an action."}</AlertDialogDescription>}</AlertDialogHeader>{cancellationHasChoice&&<div className="grid gap-3 sm:grid-cols-2"><button type="button" disabled={busy} aria-pressed={cancelChoice==="cancel"} onClick={()=>setCancelChoice("cancel")} className={`rounded-xl border p-4 text-left ${cancelChoice==="cancel"?"border-rose-400 bg-rose-50":"border-slate-200"}`}><strong>Cancel</strong></button><button type="button" disabled={busy} aria-pressed={cancelChoice==="replacement"} onClick={()=>setCancelChoice("replacement")} className={`rounded-xl border p-4 text-left ${cancelChoice==="replacement"?"border-sky-400 bg-sky-50":"border-slate-200"}`}><strong>Replacement</strong></button></div>}<AlertDialogFooter><AlertDialogCancel disabled={busy}>Back</AlertDialogCancel><Button variant={cancelChoice==="cancel"?"destructive":"default"} disabled={busy||(cancellationHasChoice&&!cancelChoice)} onClick={()=>void cancelSelected(cancelChoice??"cancel")}>{busy?"Cancelling…":cancellationHasChoice?"Continue":pendingRequestSelected?"Cancel Request":"Cancel Lesson"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>

  </section>;
}
