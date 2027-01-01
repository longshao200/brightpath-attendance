
"use client";
/* eslint-disable @next/next/no-img-element, react-hooks/refs */
import QrDownloadView from "@/components/qr-download-view";
import { OnlineUsers, StaffActivityTracker } from "@/components/online-users";
import { ForegroundActivityTracker, TeacherLastAccess } from "@/components/account-activity";
import { ApplicationSidebar, MobileTabBar } from "@/components/application-sidebar";
import { ReportsV2 } from "@/components/reports-v2";
import { zoomBookingReviewTarget } from "@/lib/zoom-booking-review.mjs";
import { AccountThemeSession, AppearanceSettings } from "@/components/account-theme";
import { QrExpirySettings } from "@/components/qr-expiry-settings";
import { AdminZoomLogins, TeacherZoomLogins } from "@/components/zoom-account-logins";
import { qrWindow } from "@/lib/lesson-qr-window";
import { useSessionPresence } from "@/lib/session-presence";
import { closeTopDialog, openDialogCount, useViewHistory } from "@/lib/view-history";
import { StudentBulkList, type StudentBulkExecutor } from "@/components/student-bulk-list";
import { runStudentBulk, applyStudentBatch, studentBulkAuthorityRequest, assertStudentRemovalUnreserved, savedPermanentRemovalRuns, studentBulkVerificationBlocked } from "@/lib/student-bulk-client.mjs";
import { attendanceReportType, effectiveAttendanceLesson } from "@/lib/monthly-attendance.mjs";
import { applyClassLifecycle, resolveClassLifecycle } from "@/lib/class-lifecycle-client.mjs";
import { zoomReplacementContext } from "@/lib/zoom-replacement-context.mjs";
import { calendarLifecycleNotice } from "@/lib/calendar-lifecycle-feedback.mjs";
import { completeSavedClassZoomSync, classSaveNotice, reconcileSavedClassRefresh } from "@/lib/class-save-feedback.mjs";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, Archive, BarChart3, BookOpen, BookPlus, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Eye, GraduationCap, History, KeyRound, LayoutDashboard, LoaderCircle, Menu, MoreVertical, Pencil, Plus, QrCode, RotateCcw, Search, Settings, Trash2, UserRoundPlus, Users, Video, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { malaysiaLessonTiming } from "@/lib/lesson-time";
import { formatMalaysiaDate } from "@/lib/malaysia-date-time";
import { AttendanceHistoryControls } from "@/components/attendance-history-controls";
import { TeacherTimetable } from "@/components/teacher-timetable";
import { CentreCalendar } from "@/components/centre-calendar";
import { TeacherWeeklyBoard } from "@/components/teacher-weekly-board";
import { ZoomSchedule, type ZoomBookingContext } from "@/components/zoom-schedule";
import { linkedPlatformLabel } from "@/lib/zoom-platform-label.mjs";
import { classWeeklySchedule } from "@/lib/class-weekly-schedule.mjs";
import { classDetailLessonAccess } from "@/lib/class-detail-lessons.mjs";
import { applyLessonCancellation } from "@/lib/lesson-cancellation-state.mjs";
import { applySharedSessions } from "@/lib/shared-session-state.mjs";
import { subscribeTeacherUpdates, createUpdateRefresh } from "@/lib/teacher-update-client.mjs";
import { applyStudentBulkRemoval, resolveStudentRemoval } from "@/lib/student-bulk-removal-client.mjs";
import { applyTeacherPermanentRemoval } from "@/lib/teacher-removal-state.mjs";
import { applyAttendanceFinalization } from "@/lib/attendance-occurrence.mjs";
import type { ZoomClassPrefill } from "@/components/zoom-import";
import { queueZoomClassReview } from "@/lib/zoom-import-prefill.mjs";
import { ClassTeacherAvatarFilter } from "@/components/class-teacher-avatar-filter";
import { classTeacherFilterOptions, filterClassesByTeacher } from "@/lib/class-teacher-filter";
import { buildTeacherDisplay, buildTeacherLabelColorIndex, teacherLabelColor, classToneStyle } from "@/lib/teacher-label-colors";
import { TeacherAvatar, TeacherChips, TeacherColorLabel } from "@/components/teacher-color-label";
import { type User, type Data, type ImportClassDraft, APP_MUTATION_SIGNAL } from "@/components/home/types";
import { type View, labels, getMalaysiaDefaults, addIsoDays, malaysiaWeek, weekForDate, formatLessonDate, formatWeekRange, ApiError } from "@/components/home/view-helpers";
import { api, StatusPill, EmptyState } from "@/components/home/app-client";
import { RecoveryCenter } from "@/components/home/recovery-center";
import { Login } from "@/components/home/login";
import { ConfirmationDialog, WeekPickerDialog } from "@/components/home/form-controls";
import { RecordDialog } from "@/components/home/record-dialog";
import { LiveSession } from "@/components/home/live-session";
import { HistoryDetail, AttendanceHistoryTable, RecordingLinkDialog, EditClosedAttendanceDialog } from "@/components/home/attendance-history";
import { TeacherEditDialog } from "@/components/home/teacher-edit-dialog";
import { StudentEditDialog, StudentDetail } from "@/components/home/student-dialogs";
import { TeacherAddDialog } from "@/components/home/teacher-add-dialog";
import { ClassEditDialog, RemoveClassDialog, RestoreClassDialog, PermanentDeleteClassDialog } from "@/components/home/class-dialogs";
import { PermanentDeleteStudentDialog } from "@/components/home/student-permanent-delete-dialog";
import { TeacherPermanentRemovalMenu, PermanentDeleteTeacherDialog, TeacherDetail } from "@/components/home/teacher-detail";
import { ScheduleLessonDialog } from "@/components/home/schedule-lesson-dialog";
import { ManageEnrolmentDialog } from "@/components/home/enrolment-dialog";
import { EditSessionDialog } from "@/components/home/lesson-dialogs";
import { ClassDetail } from "@/components/home/class-detail";

function ReportsPanel({data,results=false,onRun,onBack}: { onRun:()=>void;onBack:()=>void;results?:boolean; data: Data; openHistory: (filters: { classId?: string; teacherId?: string; studentId?: string; startDate?: string; endDate?: string }) => void; openLesson: (lesson: Record<string, unknown>) => Promise<void>; reportError: (message: string) => void }) {return <ReportsV2 key={`${data.user.id}:${data.user.role}`} embedded results={results} onRun={onRun} onBack={onBack}/>;}

export default function Home({reportPage}:{reportPage?:'home'|'results'} = {}) {
  const sessionPresent = useSessionPresence();
  // Legacy classStatusFilter options ["active", "removed", "all"] were
  // intentionally replaced by Active Classes plus a collapsed archive section.
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(sessionPresent);
  const [bootstrapUnavailable, setBootstrapUnavailable] = useState(false);
  const [sharedSessionsUnavailable, setSharedSessionsUnavailable] = useState(false);
  const [view, setView] = useState<View>(reportPage ? "reports" : "dashboard");
  const [reportResults, setReportResults] = useState(reportPage === "results");
  // Every page change starts at the top, including jumps made from code (e.g.
  // Schedule Lesson -> Request Zoom Slot). Otherwise the window keeps the old
  // page's scroll position and the new page can show as an empty area.
  const shownView = useRef(view);
  useLayoutEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [view]);
  useEffect(()=>{const restore=()=>{setReportResults(window.location.pathname==='/reports/results');if(window.location.pathname.startsWith('/reports'))setView('reports');};window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);},[]);
  useEffect(() => {
    if (user?.role !== "MAIN_ADMIN" || !zoomBookingReviewTarget(window.location.search)) return;
    const timer = window.setTimeout(() => setView("zoom"), 0);
    return () => window.clearTimeout(timer);
  }, [user?.role]);
  const [mobileNav, setMobileNav] = useState(false);
  // Back, Forward and refresh follow the same screens the sidebar offers this account.
  const qrTraverse = useRef<(() => boolean) | null>(null);
  useViewHistory<View>({
    intercept: () => qrTraverse.current?.() ?? false,
    view, home: "dashboard", ready: Boolean(user && data?.user),
    allowed: (Object.keys(labels) as View[]).filter((id) => (!["teachers", "recovery"].includes(id) || user?.role === "MAIN_ADMIN") && (id !== "zoom" || user?.role === "MAIN_ADMIN" || Boolean(user?.zoomSchedulingEnabled))),
    onRestore: (id) => { setMobileNav(false); setReturnClassId(null); setHistoryContextClassId(null); if (id === "history") clearHistoryFilters(); setView(id); },
  });
  const [dialog, setDialog] = useState<"student" | "teacher" | "class" | "enrol" | "session" | null>(null);
  const [importClassQueue, setImportClassQueue] = useState<ImportClassDraft[]>([]);
  const [importClassIndex, setImportClassIndex] = useState(0);
  const [activeSession, setActiveSession] = useState<Record<string, unknown> | null>(null);
  const [editSession, setEditSession] = useState<Record<string, unknown> | null>(null);
  const [historySession, setHistorySession] = useState<Record<string, unknown> | null>(null);
  const [closedAttendanceEdit, setClosedAttendanceEdit] = useState<Record<string, unknown> | null>(null);
  const [recordingSession, setRecordingSession] = useState<Record<string, unknown> | null>(null);
  const [editTeacher, setEditTeacher] = useState<Record<string, unknown> | null>(null);
  const [selectedTeacher, setSelectedTeacher] = useState<Record<string, unknown> | null>(null);
  const [teacherActionTarget, setTeacherActionTarget] = useState<{ teacher: Record<string, unknown>; action: "remove" | "restore" } | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<Record<string, unknown> | null>(null);
  const [editStudent, setEditStudent] = useState<Record<string, unknown> | null>(null);
  const [returnStudentId, setReturnStudentId] = useState<string | null>(null);
  const [deleteStudentTarget, setDeleteStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [restoreStudentTarget, setRestoreStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [archiveStudentTarget, setArchiveStudentTarget] = useState<Record<string, unknown> | null>(null);
  const [studentBulkBusy,setStudentBulkBusy] = useState(false);
  const studentBulkAccount = useRef("");
  const studentBulkContext=useRef("");
  const studentBulkLock = useRef(false);
  const studentAuthorityVersion = useRef(0);
  const [, setSelectedStudentIds] = useState<string[]>([]);
  const [archivedStudentsOpen, setArchivedStudentsOpen] = useState(false);
  const [deleteTeacherTarget, setDeleteTeacherTarget] = useState<Record<string, unknown> | null>(null);
  const [teacherFilter, setTeacherFilter] = useState<"active" | "inactive">("active");
  const [archivedClassesOpen, setArchivedClassesOpen] = useState(false);
  const [classTeacherFilter, setClassTeacherFilter] = useState("all");
  const [selectedClass, setSelectedClass] = useState<Record<string, unknown> | null>(null);
  const [returnClassId, setReturnClassId] = useState<string | null>(null);
  const [historyContextClassId, setHistoryContextClassId] = useState<string | null>(null);
  const [editClass, setEditClass] = useState<Record<string, unknown> | null>(null);
  const [removeClassTarget, setRemoveClassTarget] = useState<Record<string, unknown> | null>(null);
  const [restoreClassTarget, setRestoreClassTarget] = useState<Record<string, unknown> | null>(null);
  const [deleteClassTarget, setDeleteClassTarget] = useState<Record<string, unknown> | null>(null);
  const [manageClass, setManageClass] = useState<Record<string, unknown> | null>(null);
  const [scheduleLessonTarget, setScheduleLessonTarget] = useState<{ classRow: Record<string, unknown>; originalLesson?: Record<string, unknown>; replacementOnly?: boolean } | null>(null);
  const [zoomContext, setZoomContext] = useState<ZoomBookingContext>(null);
  const [historyClassFilter, setHistoryClassFilter] = useState<string | null>(null);
  const [historyTeacherFilter, setHistoryTeacherFilter] = useState("all");
  const initialHistoryMonth = getMalaysiaDefaults().date.slice(0, 7);
  const [historyMonth, setHistoryMonth] = useState(initialHistoryMonth);
  const [historyStartDate, setHistoryStartDate] = useState(`${initialHistoryMonth}-01`);
  const [historyEndDate, setHistoryEndDate] = useState(addIsoDays(`${initialHistoryMonth}-01`, new Date(Date.UTC(Number(initialHistoryMonth.slice(0,4)), Number(initialHistoryMonth.slice(5,7)), 0)).getUTCDate()-1));
  const [historySearch, setHistorySearch] = useState("");
  const dashboardMutationLock = useRef(false);
  const [dashboardWeekStart, setDashboardWeekStart] = useState(() => malaysiaWeek(0).start);
  const [weekPickerOpen, setWeekPickerOpen] = useState(false);
  const [dashboardTeacherId, setDashboardTeacherId] = useState("all");
  const [timetableTeacherId, setTimetableTeacherId] = useState("");
  const [dashboardBusy, setDashboardBusy] = useState("");
  const dashboardAttendanceLock = useRef("");
  const [activationLinkBusy, setActivationLinkBusy] = useState("");
  const teacherEmailLock = useRef(false);
  const [passwordResetBusy, setPasswordResetBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [classCleanupWarning, setClassCleanupWarning] = useState("");
  const [noticeKind, setNoticeKind] = useState<"success" | "error">("success");
  const [calendarConnection, setCalendarConnection] = useState<Record<string, unknown> | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [signInError, setSignInError] = useState("");
  const hasAuthenticated = useRef(false);
  const dataVersion = useRef(0);
  // Download QR opens over Class Detail, so returning never reloads the website.
  const [qrDownloadClassId, setQrDownloadClassId] = useState<string | null>(null);
  const qrDownloadOpen = useRef<string | null>(null);
  const qrDownloadVisit = useRef(0);
  const qrDownloadSession = useRef<Record<string, unknown> | null>(null);
  const qrPendingChanges = useRef(new Map<string, number>());
  const qrRefreshGeneration = useRef(new Map<string, number>());
  const [classRefresh, setClassRefresh] = useState<Record<string, "loading" | "failed">>({});
  const loadSequence = useRef(0);
  const loadRequests = useRef(new Map<string, Promise<Data | false | undefined>>());
  const updateContext = useRef({ data, activeSession });
  useEffect(() => { updateContext.current = { data, activeSession }; }, [data, activeSession]);
  const acceptPeerSessionProjection = useCallback((result: Record<string, unknown>) => {
    setData((current) => current ? applySharedSessions(current, result) : current);
    setActiveSession((current) => current ? { ...current, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(current.id)) } : current);
  }, []);
  const load = useCallback(async (version = dataVersion.current, signal?: AbortSignal) => {
    if (version !== dataVersion.current || signal?.aborted) return;
    const key = `${version}:${dashboardWeekStart}`;
    const pending = loadRequests.current.get(key);
    if (pending) {
      try { return await pending; }
      catch (error) { if (signal && !signal.aborted) throw error; return false; }
    }
    // Share only an in-flight read of the same version/week. A mutation, login
    // or week change must still make its own authoritative request.
    setLoading(true);
    const request = (async () => {
    const sequence = ++loadSequence.current;
    try {
      const result = await api(`/api/app?weekStart=${encodeURIComponent(dashboardWeekStart)}`, signal ? { signal } : undefined);
      if (version !== dataVersion.current) return;
      if (sequence !== loadSequence.current || signal?.aborted) return;
      hasAuthenticated.current = true;
      setSignInError("");
      ++studentAuthorityVersion.current;
      setData(result);
      setUser(result.user);
      if (result.user.role === "TEACHER" && !result.user.zoomSchedulingEnabled) {
        setZoomContext(null);
        setView((current) => current === "zoom" ? "dashboard" : current);
      }
      setSelectedClass((current) => current
        ? [...result.classes, ...result.removedClasses].find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setSelectedStudent((current) => current
        ? result.students.find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setSelectedTeacher((current) => current
        ? result.teachers.find((row: Record<string, unknown>) => String(row.id) === String(current.id)) ?? null
        : null);
      setBootstrapUnavailable(false);
      setSharedSessionsUnavailable(false);
      return result as Data;
    } catch (err) {
      if (version !== dataVersion.current || sequence !== loadSequence.current || signal?.aborted) return;
      if (err instanceof ApiError && err.status === 401) {
        setSignInError(hasAuthenticated.current ? "Your sign-in session is unavailable or expired. Please sign in again." : "");
        setUser(null);
        setData(null);
        setBootstrapUnavailable(false);
      } else {
        setBootstrapUnavailable(true);
      }
      // Keep the original failure in the shared flight for retry subscribers.
      throw err;
    } finally {
      if (version === dataVersion.current && sequence === loadSequence.current) setLoading(false);
    }
    })();
    loadRequests.current.set(key, request);
    try { return await request; }
    catch (error) { if (signal && !signal.aborted) throw error; return false; }
    finally { if (loadRequests.current.get(key) === request) loadRequests.current.delete(key); }
  }, [dashboardWeekStart]);
  useEffect(() => {
    const accountId = user?.id;
    if (!accountId) return;
    const refresh = createUpdateRefresh(async (scopes, event) => {
      const started = performance.now();
      const version = dataVersion.current;
      if (scopes.includes("app")) {
        const refreshed = await load(version, event?.signal);
        if (refreshed) {
          setActiveSession((current) => {
            if (!current) return current;
            const saved = [...refreshed.sessions, ...refreshed.history].find(row => String(row.id) === String(current.id));
            return saved ? { ...current, ...saved } : { ...current, status: "UNAVAILABLE", qr_available: 0, qr_access_code: null };
          });
          setHistorySession((current) => current ? refreshed.history.find(row => String(row.id) === String(current.id)) ?? null : current);
        }
      } else if (scopes.includes("attendance")) {
        const current = updateContext.current;
        const ids = [...new Set([...(current.data?.sessions ?? []).map(row => String(row.id)), ...(current.activeSession?.id ? [String(current.activeSession.id)] : [])])];
        if (!ids.length) await load(version, event?.signal);
        else try {
          for (let offset = 0; offset < ids.length; offset += 64) {
            const result = await api("/api/app", { method: "POST", body: JSON.stringify({ action: "refresh_shared_sessions", sessionIds: ids.slice(offset,offset+64) }), signal: event?.signal });
            if (version !== dataVersion.current || event?.signal?.aborted) return;
            setData((data) => data ? applySharedSessions(data, result) : data);
            setActiveSession((session) => session ? { ...session, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(session.id)) } : session);
            setHistorySession((session) => session ? { ...session, ...(result.sessions as Record<string, unknown>[]).find(row => String(row.id) === String(session.id)) } : session);
          }
          setSharedSessionsUnavailable(false);
        } catch (error) {
          if (version !== dataVersion.current || event?.signal?.aborted) return;
          setSharedSessionsUnavailable(true);
          throw error;
        }
      }
      console.info("brightpath_peer_update_read", { reason: event?.reason, scopes, notification_age_ms: event?.committedAt && event?.receivedAt ? event.receivedAt-event.committedAt : null, api_ms: Math.round(performance.now()-started) });
    }, { invalidate: () => { ++dataVersion.current; }, onError: (error) => {
      if (error instanceof ApiError && error.status === 401) { setSignInError("Your sign-in session is unavailable or expired. Please sign in again.");setUser(null);setData(null); }
      // Read failures belong to their data surface, never global action notices.
    } });
    const unsubscribe = subscribeTeacherUpdates((event) => {
      if (event.type === "invalidate" && event.scopes?.some(scope => scope === "app" || scope === "attendance")) refresh.request(event);
    });
    return () => { unsubscribe(); refresh.dispose(); };
  }, [user?.id, load]);
  useEffect(() => {
    if (!sessionPresent && !hasAuthenticated.current) return;
    const kickoff = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(kickoff);
  }, [load, sessionPresent]);
  useEffect(() => {
    if (!data) return;
    const qrLesson = new URLSearchParams(window.location.search).get("qrLesson");
    if (qrLesson) {
      const session = data.sessions.find(row => String(row.lesson_instance_id) === qrLesson && row.status === "OPEN");
      const timer = window.setTimeout(() => {
        if (session) { setReturnClassId(null); setActiveSession(session); setView("attendance"); }
        window.history.replaceState({}, "", window.location.pathname);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    const qrReturnClass = new URLSearchParams(window.location.search).get("qrClass");
    if (!qrReturnClass) return;
    const returned = data.classes.find(row => String(row.id) === qrReturnClass);
    const timer = window.setTimeout(() => {
      if (returned) { setSelectedClass(returned); setView("classes"); }
      window.history.replaceState({}, "", window.location.pathname);
    },0);
    return () => window.clearTimeout(timer);
  },[data]);
  // Reads data newer than any QR change. A read replaced by a live update is read again.
  const loadLatest = useCallback(async () => {
    let result = await load(++dataVersion.current);
    for (let attempt = 0; result === undefined && attempt < 4; attempt++) result = await load(dataVersion.current);
    return result || null;
  }, [load]);
  const refreshReturnedClass = useCallback(async (classId: string) => {
    const generation = (qrRefreshGeneration.current.get(classId) ?? 0) + 1;
    qrRefreshGeneration.current.set(classId, generation);
    setClassRefresh(current => ({ ...current, [classId]: "loading" }));
    // A read before a pending QR write settles cannot unlock the lesson actions.
    // Its completion will start a fresh read even if the QR view has unmounted.
    if (qrPendingChanges.current.has(classId)) return;
    const latest = await loadLatest();
    if (qrRefreshGeneration.current.get(classId) !== generation || qrPendingChanges.current.has(classId)) return;
    setClassRefresh(current => {
      if (!latest) return { ...current, [classId]: "failed" };
      const next = { ...current };
      delete next[classId];
      return next;
    });
  }, [loadLatest]);
  function qrChangeStarted(classId: string) {
    qrPendingChanges.current.set(classId, (qrPendingChanges.current.get(classId) ?? 0) + 1);
    qrRefreshGeneration.current.set(classId, (qrRefreshGeneration.current.get(classId) ?? 0) + 1);
    setClassRefresh(current => ({ ...current, [classId]: "loading" }));
  }
  function qrChangeFinished(classId: string) {
    const remaining = (qrPendingChanges.current.get(classId) ?? 1) - 1;
    if (remaining > 0) { qrPendingChanges.current.set(classId, remaining); return; }
    qrPendingChanges.current.delete(classId);
    if (qrDownloadOpen.current !== classId) void refreshReturnedClass(classId);
  }
  // Same page address, so the router keeps the app mounted on Back and Forward.
  const qrDownloadAddress = (classId: string) => `/?qrDownload=${encodeURIComponent(classId)}${window.location.hash}`;
  const showQrDownload = useCallback((classId: string) => {
    ++qrDownloadVisit.current;
    qrDownloadOpen.current = classId;
    qrDownloadSession.current = null;
    setQrDownloadClassId(classId);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);
  useEffect(() => {
    // Every Back and Forward: one Back leaves one layer, and Forward reopens the page.
    qrTraverse.current = () => {
      const open = qrDownloadOpen.current;
      const target = new URLSearchParams(window.location.search).get("qrDownload");
      if (open && openDialogCount()) {
        // Close only the confirmation; the page, its selection and page number stay.
        qrDownloadSession.current = null;
        window.history.pushState({ qrDownload: true }, "", qrDownloadAddress(open));
        closeTopDialog();
        return true;
      }
      if (open && !target) {
        const session = qrDownloadSession.current;
        qrDownloadOpen.current = null;
        qrDownloadSession.current = null;
        ++qrDownloadVisit.current;
        setQrDownloadClassId(null);
        if (session) {
          setReturnClassId(null);
          setSelectedClass(null);
          setActiveSession(session);
          setView("attendance");
        } else void refreshReturnedClass(open);
        return false; // The address may also name another screen.
      }
      if (!target) return false;
      // A form open above Class Detail closes first, by the normal Back rule.
      if (openDialogCount() > (selectedClass ? 1 : 0)) { window.history.back(); return true; }
      return reopenQrDownload(target);
    };
  });
  useEffect(() => {
    // Refresh while Download QR is open.
    const target = new URLSearchParams(window.location.search).get("qrDownload");
    if (!data || !target || qrDownloadOpen.current) return;
    const timer = window.setTimeout(() => reopenQrDownload(target), 0);
    return () => window.clearTimeout(timer);
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("calendar");
    const messages: Record<string, [string, "success" | "error"]> = {
      connected: ["Google Calendar connected successfully.", "success"],
      cancelled: ["Google Calendar authorization was cancelled.", "error"],
      invalid_state: ["The Google authorization request expired or was invalid. Please try again.", "error"],
      missing_code: ["Google did not return an authorization code. Please try again.", "error"],
      connection_failed: ["Google Calendar could not be connected. Please try again.", "error"],
      not_configured: ["Google Calendar is not configured. Please contact the Main Admin.", "error"],
    };
    const kickoff = window.setTimeout(() => {
      if (params.get("view") === "settings") setView("settings");
      if (params.get("view") === "reports") setView("reports");
      if (result && messages[result]) {
        setNotice(messages[result][0]); setNoticeKind(messages[result][1]);
        window.history.replaceState({}, "", window.location.pathname);
      }
    }, 0);
    return () => window.clearTimeout(kickoff);
  }, []);
  useEffect(() => {
    if (!user || user.actorRole !== "TEACHER" || view !== "settings") return;
    void api("/api/google-calendar").then(setCalendarConnection).catch((error) => showNotice(error instanceof Error ? error.message : "Unable to load Google Calendar status.", "error"));
  }, [user, view]);
  useEffect(() => {
    if (!notice || noticeKind !== "success") return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice, noticeKind]);
  useEffect(() => { studentBulkAccount.current = String(user?.id);studentBulkContext.current=`${user?.id}:${user?.role}:${user?.teacherId??""}`; }, [user?.id,user?.role,user?.teacherId]);
  function showNotice(message: string, kind: "success" | "error" = "success") {
    setNoticeKind(kind);
    setNotice(message);
  }
  function findClass(classId: string) {
    return [...(data?.classes ?? []), ...(data?.removedClasses ?? [])].find((row) => String(row.id) === classId) ?? null;
  }
  function findStudent(studentId: string) {
    return data?.students.find((row) => String(row.id) === studentId) ?? null;
  }
  function restoreClassContext() {
    if (!returnClassId) return;
    const classRow = findClass(returnClassId);
    setReturnClassId(null);
    if (classRow) setSelectedClass(classRow);
  }
  function openQrDownload(classId: string) {
    showQrDownload(classId);
    window.history.pushState({ qrDownload: true }, "", qrDownloadAddress(classId));
  }
  function reopenQrDownload(classId: string) {
    const row = data?.classes.find((item) => String(item.id) === classId);
    if (!row) { window.history.replaceState({}, "", `/${window.location.hash}`); return false; }
    setSelectedClass(row);
    showQrDownload(classId);
    return true;
  }
  function leaveQrDownload() {
    if (window.history.state?.qrDownload) return window.history.back();
    // Opened from a pasted address: there is no earlier screen of this app to go back to.
    window.history.replaceState({}, "", `/${window.location.hash}`);
    qrTraverse.current?.();
  }
  async function continueFromQrDownload(lessonId: string) {
    const classId = qrDownloadOpen.current;
    if (!classId) return;
    const visit = qrDownloadVisit.current;
    const generation = qrRefreshGeneration.current.get(classId);
    const latest = await loadLatest();
    // Back and even reopening the same class invalidate the original request.
    if (qrDownloadVisit.current !== visit || qrDownloadOpen.current !== classId) return;
    if (!latest) throw new Error("Unable to open Live Attendance. Please try again.");
    const session = latest.sessions.find((row) => String(row.class_id) === classId && String(row.lesson_instance_id) === lessonId && row.status === "OPEN");
    if (!session) throw new Error("Attendance for this lesson is no longer open.");
    if (!qrPendingChanges.current.has(classId) && qrRefreshGeneration.current.get(classId) === generation) {
      // Continue already completed the fresh read; do not leave a hidden loading lock behind.
      setClassRefresh(current => {
        if (!current[classId]) return current;
        const next = { ...current };
        delete next[classId];
        return next;
      });
    }
    qrDownloadSession.current = session;
    leaveQrDownload();
  }
  function openClassDetail(classRow: Record<string, unknown>) {
    setQrDownloadClassId(null);
    setHistoryContextClassId(null);
    setReturnClassId(null);
    setSelectedClass(classRow);
  }
  const resumeImport = useRef<((savedCount: number) => void) | null>(null);
  function reviewZoomClasses(drafts: ZoomClassPrefill[], resume: (savedCount: number) => void) {
    resumeImport.current = resume;
    queueZoomClassReview(drafts, {
      setQueue: setImportClassQueue,
      resetIndex: () => setImportClassIndex(0),
      openClassDialog: () => setDialog("class"),
    });
  }
  function openDashboardClass(lesson: { classId: string; key: string }) {
    const classRow = findClass(lesson.classId);
    if (!classRow) { showNotice("This Class is no longer available.", "error"); return; }
    openClassDetail(classRow);
    window.setTimeout(() => document.getElementById(`lesson-${lesson.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
  }
  function openZoomClassDetail(classId: string) {
    const classRow = findClass(classId);
    if (!classRow || classRow.status !== "ACTIVE") { showNotice("This Class is no longer available or you no longer have access.", "error"); return; }
    setView("classes");
    openClassDetail(classRow);
  }
  function openZoomAttendance(lesson: Record<string, unknown>) {
    const occurrenceId = String(lesson.occurrence_id ?? lesson.id ?? "");
    const openSession = data?.sessions.find((session) => String(session.lesson_instance_id) === occurrenceId);
    if (openSession) { setView("dashboard"); setActiveSession(openSession); return; }
    const closedSession = data?.history.find((session) => String(session.lesson_instance_id) === occurrenceId);
    if (closedSession) { setHistorySession(closedSession); return; }
    showNotice("Attendance state changed. Refreshing the latest lesson data.", "error");
    void load();
  }
  function createZoomReplacement(lesson: Record<string, unknown>) {
    const classRow = findClass(String(lesson.class_id));
    if (!classRow || !lesson.occurrence_id) { showNotice("The exact source lesson is no longer available.", "error"); return; }
    if (data?.user.role === "TEACHER" && !data.user.zoomSchedulingEnabled) { showNotice("Zoom Schedule access is disabled. Ask the Main Admin for access.", "error"); return; }
    setZoomContext(zoomReplacementContext(lesson, data?.slotProviderMappings ?? []));
    setView("zoom");
  }
  function applyAuthoritativeRoster(classId: string, roster: Record<string, unknown>[]) {
    setData((current) => current ? {
      ...current,
      classStudents: [...current.classStudents.filter((row) => String(row.class_id) !== classId), ...roster.map((row) => ({ ...row, class_id: classId, student_id: row.student_id ?? row.id }))],
      classes: current.classes.map((row) => String(row.id) === classId ? { ...row, student_count: roster.length, active_enrolment_count: roster.length } : row),
      removedClasses: current.removedClasses.map((row) => String(row.id) === classId ? { ...row, student_count: roster.length, active_enrolment_count: roster.length } : row),
      sessions: current.sessions.map((row) => String(row.class_id) === classId ? { ...row, roster_count: roster.length } : row),
    } : current);
    setSelectedClass((current) => current && String(current.id) === classId ? { ...current, student_count: roster.length, active_enrolment_count: roster.length } : current);
  }
  function applyZoomCancellation(response: Record<string, unknown>) {
    ++dataVersion.current;
    setData((current) => current ? applyLessonCancellation(current, response) : current);
    const refreshStartedAt = performance.now();
    void load().then((refreshed) => console.info("brightpath_cancel_lesson_refresh_timing", { refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) }));
  }
  async function handleStudentBulk(run: Parameters<StudentBulkExecutor>[0], options: Parameters<StudentBulkExecutor>[1]) {
    const accountId = String(user?.id);
    const accountContext=`${user?.id}:${user?.role}:${user?.teacherId??""}`;
    if (run.accountId !== accountId) throw new Error("The signed-in account changed; select Students again.");
    if(studentBulkLock.current)throw new Error("Student changes are already processing.");
    studentBulkLock.current=true;
    let foregroundFinished=false;
    let lastConfirmedCount=0;
    setStudentBulkBusy(true);
    ++dataVersion.current;
    try {
      let authorityAdvanced=false;
      const request=studentBulkAuthorityRequest(api,()=>studentAuthorityVersion.current);
      const outcome = await runStudentBulk(request, run, { storage: localStorage, ...options, background:true, active:()=>hasAuthenticated.current&&run.accountId===studentBulkAccount.current&&studentBulkContext.current===accountContext, onSettled:outcome=>{
        options.onSettled?.(outcome);
        const confirmed=outcome.results.filter(row=>row.status==="SUCCEEDED").length;
        if(foregroundFinished&&confirmed>lastConfirmedCount&&hasAuthenticated.current&&studentBulkContext.current===accountContext)void load(++dataVersion.current);
        lastConfirmedCount=confirmed;
      }, onConfirmed: (result, payload) => {
        if (!hasAuthenticated.current || run.accountId !== studentBulkAccount.current || studentBulkContext.current!==accountContext) return;
        if(result._studentAuthorityVersion!==studentAuthorityVersion.current){authorityAdvanced=true;return;}
        ++dataVersion.current;
        setData(current => current && String(current.user.id) === accountId ? applyStudentBatch(current, result, payload) : current);
        const ids = new Set(result.studentIds as string[]);
        setSelectedClass(current=>{
          if(!current)return current;
          const roster=(data?.classStudents??[]).filter(row=>String(row.class_id)===String(current.id)&&row.enrolment_status==="ACTIVE"&&row.student_status==="ACTIVE");
          const matching=roster.filter(row=>ids.has(String(row.student_id))).length;
          const delta=run.mode==="enrol"?(String(current.id)===run.classId?ids.size-matching:0):run.mode==="remove"&&String(current.id)!==run.classId?0:-matching;
          const count=Math.max(0,Number(current.student_count??roster.length)+delta);
          return {...current,student_count:count,active_enrolment_count:count};
        });
        if (run.mode === "permanent") {
          setSelectedStudent(current => ids.has(String(current?.id)) ? null : current);
          setEditStudent(current => ids.has(String(current?.id)) ? null : current);
        }
        const patch = (current: Record<string,unknown> | null) => current && Array.isArray(current.roster) && (run.mode === "permanent" || (run.mode === "archive" && current.status === "OPEN") || (run.mode === "remove" && String(current.class_id) === run.classId && current.status === "OPEN")) ? {...current,...(result.sessionCounts as Record<string,unknown>[]|undefined)?.find(row=>String(row.id)===String(current.id)),roster:current.roster.filter((row:Record<string,unknown>)=>!ids.has(String(row.student_id??row.id)))} : current;
        setActiveSession(patch);setHistorySession(patch);
        try { localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:bulk_students`); } catch { /* committed state remains authoritative */ }
        options.onConfirmed?.(result,payload);
      }});
      if(outcome.complete)showNotice(outcome.run.batches.some(batch=>batch.state==="superseded")?"Previous verification was superseded by a newer completed Permanent Remove; the original outcome remains unconfirmed.":authorityAdvanced||outcome.results.some(row=>row.reason)?"The operation was confirmed. Newer Student changes were preserved.":`${outcome.results.length} Student${outcome.results.length===1?"":"s"} ${run.mode==="enrol"?"enrolled":run.mode==="remove"?"removed from Class":run.mode==="archive"?"archived":"permanently removed"}.`);
      return outcome;
    } finally {
      foregroundFinished=true;
      studentBulkLock.current=false;
      setStudentBulkBusy(false);
      // One background reconciliation after the run, not one full GET per batch.
      const version = ++dataVersion.current;
      void load(version).then(ok=>{if(ok===false)showNotice("The latest Student list could not be refreshed. Confirmed items remain saved; use Refresh.","error");});
    }
  };
  useEffect(()=>{
    if(!user||!["MAIN_ADMIN","TEACHER"].includes(user.role))return;
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    const resume=async()=>{
      if(cancelled)return;
      try{
        const saved=[...savedPermanentRemovalRuns(localStorage,String(user.id)),...savedPermanentRemovalRuns(sessionStorage,String(user.id))];
        if(studentBulkLock.current){timer=setTimeout(resume,2000);return;}
        const seen=new Set<string>();
        for(const run of saved){
          const identity=run.batches.map(batch=>batch.operationId).join(':');
          if(cancelled||seen.has(identity)||studentBulkVerificationBlocked(run)||!run.batches.some(batch=>['pending','running','unconfirmed'].includes(batch.state)))continue;
          seen.add(identity);run.journalHistory=true;await handleStudentBulk(run,{checkOnly:true,onProgress:()=>{}});
        }
      }catch(error){
        if(!cancelled&&!(error&&typeof error==="object"&&"superseded" in error))timer=setTimeout(resume,2000);
      }
    };
    // Rehydrate on authenticated app startup, including Dashboard/Reports.
    // The list has its own foreground recovery; this waits for its lock.
    timer=setTimeout(resume,100);
    return()=>{cancelled=true;clearTimeout(timer);};
    // Startup is keyed by authenticated identity/context, not render callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[user?.id,user?.role,user?.teacherId]);
  async function post(payload: Record<string, unknown>, refresh = true, onStage?: (stage: string) => void) {
    if(payload.action==='permanent_delete_student'||(payload.action==='bulk_permanent_remove_students'&&!payload.checkOnly)){
      assertStudentRemovalUnreserved(localStorage,String(studentBulkAccount.current),payload.action==='permanent_delete_student'?[String(payload.studentId)]:(payload.studentIds as string[]));
    }
    ++dataVersion.current;
    const clientStartedAt = performance.now();
    const requestStartedAt = performance.now();
    if (["add_class", "edit_class"].includes(String(payload.action))) onStage?.(payload.action === "edit_class" ? "Saving Class and Weekly Slots…" : "Saving Class and reconciling required Zoom changes…");
    const classLifecycle = ["remove_class", "restore_class", "permanent_delete_class"].includes(String(payload.action));
    const request = classLifecycle
      ? resolveClassLifecycle(api, payload, {accountId:user?.id ?? "", storage: typeof sessionStorage === "undefined" ? undefined : sessionStorage})
      : payload.action === "bulk_permanent_remove_students"
      ? resolveStudentRemoval(api, payload, { checkOnly: Boolean(payload.checkOnly) })
      : api("/api/app", {
      method: "POST",
      body: JSON.stringify(payload),
      // Class writes are mutation-idempotent. Do not abort a request after the
      // database may have committed and falsely present the save as uncommitted.
    });
    let result = await request;
    if (payload.action === "resend_activation_email" && result.emailAccepted !== true) throw new Error(String(result.emailError ?? "Email delivery is unconfirmed. Check the provider before retrying."));
    const serverResponseAt = performance.now();
    if (payload.action === "edit_class" && result.classSaved === true) {
      showNotice(classSaveNotice(result));
      onStage?.(classSaveNotice(result));
      result = await completeSavedClassZoomSync(result, (syncPayload: Record<string, unknown>) => api("/api/app", { method: "POST", body: JSON.stringify(syncPayload) }));
    }

    // A GET started while this write was in flight may still contain OPEN.
    const schedulingActions = new Set(["add_class", "edit_class", "schedule_lesson", "edit_scheduled_lesson", "reschedule_replacement", "cancel_lesson", "restore_lesson", "remove_class", "restore_class", "permanent_delete_class", "retry_zoom_class_setup", "reconcile_zoom_class_provider", "retry_calendar_sync"]);
    const version = ++dataVersion.current;
    if (classLifecycle || schedulingActions.has(String(payload.action)) || ["bulk_students", "bulk_permanent_remove_students"].includes(String(payload.action))) {
      try { localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:${String(payload.action ?? "mutation")}`); } catch { /* storage failure must not hide a committed mutation */ }
    } else localStorage.setItem(APP_MUTATION_SIGNAL, `${Date.now()}:${String(payload.action ?? "mutation")}`);
    if (classLifecycle) {
      setData((current) => current ? applyClassLifecycle(current, result, String(payload.action)) : current);
      setSelectedClass((current) => String(current?.id) === String(payload.classId) ? payload.action === "permanent_delete_class" ? null : {...current,status:payload.action === "restore_class" ? "ACTIVE" : "ARCHIVED"} : current);
      if (payload.action === "permanent_delete_class") {
        setSelectedStudent((current) => current ? {...current,...(result.studentMemberships as Record<string,unknown>[] | undefined)?.find(row => String(row.id) === String(current.id))} : current);
        setEditClass((current) => String(current?.id) === String(payload.classId) ? null : current);
        setScheduleLessonTarget((current) => String(current?.classRow.id) === String(payload.classId) ? null : current);
        setActiveSession((current) => String(current?.class_id) === String(payload.classId) ? null : current);
      }
      setClassCleanupWarning(result.calendarCleanupWarning ? String(result.calendarCleanupWarning) : "");
    }
    if (result.teacherPermanentlyDeleted) {
      setData((current) => current ? applyTeacherPermanentRemoval(current, result) : current);
      setSelectedTeacher((current) => String(current?.id ?? "") === String(result.teacherId) ? null : current);
      setEditTeacher((current) => String(current?.id ?? "") === String(result.teacherId) ? null : current);
      setActiveSession((current) => (result.removedSessionIds as string[] | undefined)?.includes(String(current?.id)) ? null : current);
    }
    if (payload.action === "cancel_lesson" || payload.action === "restore_lesson") setData((current) => current ? applyLessonCancellation(current, result) : current);
    const copiedLink = result.activationUrl ?? result.passwordResetUrl;
    const lifecycleNotice = ["restore_class","cancel_lesson","retry_calendar_sync"].includes(String(payload.action)) ? calendarLifecycleNotice(payload.action, result) : null;
    const calendarSummary = result.calendarSync && typeof result.calendarSync === "object" ? result.calendarSync as Record<string, unknown> : null;
    if (payload.action === "edit_class" && result.classSaved === true) showNotice(classSaveNotice(result), result.zoomSync === "FAILED" ? "error" : "success");
    else if (result.zoomOriginalNotice) showNotice(String(result.zoomOriginalNotice));
    else if (result.refreshWarning) showNotice(String(result.refreshWarning), "error");
    else if (result.zoomCancellationWarning) showNotice([result.zoomCancellationWarning,result.calendarCleanupWarning].filter(Boolean).join(" "),result.calendarCleanupWarning?"error":"success");
    else if (result.originalRestoreStatus === "NOT_RESTORED" && result.originalRestoreWarning) showNotice(String(result.originalRestoreWarning));
    else if (result.originalRestoreWarning) showNotice(String(result.originalRestoreWarning), "error");
    else if (payload.action === "reschedule_replacement") showNotice("Replacement rescheduled.");
    else if (result.originalRestoreStatus === "RESTORED") showNotice("Replacement cancelled. Original Regular restored.");
    else if (lifecycleNotice && !result.zoomCleanupWarning && result.zoomSync !== "FAILED") showNotice(lifecycleNotice, payload.action === "retry_calendar_sync" && ["FAILED","PARTIAL_FAILED"].includes(String(result.calendarSync)) || result.calendarNotConnected || result.calendarCleanupWarning ? "error" : "success");
    else if (result.zoomCleanupWarning) showNotice(String(result.zoomCleanupWarning), "error");
    else if (result.zoomSync === "FAILED" && payload.action === "add_class") showNotice("Class created. Zoom setup failed. Retry from Class details.", "error");
    else if (result.zoomSync === "CREATED" && payload.action === "add_class") showNotice("Class created. Zoom meeting created.");
    else if (result.zoomSync === "FAILED" && payload.action === "edit_class") showNotice("Class saved. Zoom update failed. Retry from Class details.", "error");
    else if (result.zoomSync === "FAILED" && payload.action === "restore_class") showNotice("Class restored. Zoom setup failed; retry from Class details.", "error");
    else if (result.zoomSync === "UPDATED" && payload.action === "retry_zoom_class_setup") showNotice("Zoom meeting updated.");
    else if (result.zoomSync === "CREATED" && payload.action === "retry_zoom_class_setup") showNotice("Zoom meeting created.");
    else if (result.calendarCleanupWarning && !classLifecycle) showNotice(String(result.calendarCleanupWarning), "error");
    else if (payload.action === "restore_class" && result.calendarReconnectRequired) showNotice("Class restored. Reconnect Google Calendar to restore Calendar events.", "error");
    else if (payload.action === "restore_class") showNotice("Class restored.");
    else if (calendarSummary && Number(calendarSummary.failed ?? 0) > 0) showNotice("Class saved.");
    else if (calendarSummary && Number(calendarSummary.synced ?? 0) > 0) showNotice("Class saved. Google Calendar synced.");
    else if (result.calendarReconnectRequired) showNotice("Lesson saved, but Google Calendar permission is missing. Reconnect Google Calendar in Settings.", "error");
    else if (result.calendarSync === "SYNCED") showNotice("Google Calendar synced");
    else if (payload.action === "add_teacher" && result.emailAccepted !== true) showNotice(`Teacher created. ${String(result.emailError ?? "Email sending failed.")} Use Resend Email for this Teacher; do not create another account.`, "error");
    else if (payload.action === "resend_activation_email") showNotice("Email accepted by the provider. Inbox delivery is not yet verified.");
    else if (result.emailAccepted === true) showNotice("Teacher created. Email accepted by the provider; inbox delivery is not yet verified.");
    else if (payload.action === "restore_teacher") showNotice(result.teacherStatus === "ACTIVE" ? "Teacher restored. Existing login and password retained." : "Teacher restored. Use Resend Email to send an activation invitation.");
    else if (copiedLink) {
      await navigator.clipboard.writeText(copiedLink);
      if (result.passwordResetUrl) showNotice("Teacher password reset link copied.");
      else
      showNotice(result.restored ? "Teacher restored. New activation link copied." : result.activationRecovered ? "New activation link copied." : "Teacher created. Activation link copied.");
    } else if (result.removed) showNotice("Class archived. Attendance History and Reports were preserved.");
    else if (result.teacherRemoved) showNotice("Teacher removed. Historical Attendance was preserved.");
    else if (result.permanentlyDeleted) showNotice("Class was permanently deleted.");
    else if (result.studentPermanentlyDeleted) showNotice("Student was permanently deleted.");
    else if (Array.isArray(result.restoredStudentIds) && result.restoredStudentIds.length) showNotice("The original removal completed. Some Students are present again after recovery; no new deletion was sent. Refreshing current data.");
    else if (result.studentsPermanentlyRemoved) showNotice(`${(result.studentIds as unknown[]).length} Student${(result.studentIds as unknown[]).length === 1 ? "" : "s"} permanently removed.`);
    else if (result.teacherPermanentlyDeleted) showNotice("Teacher permanently removed. Their Attendance history and Lesson Notes were deleted; shared Class and Student data were retained.");
    else if (Number(result.voidedSessions ?? 0)) showNotice(`${Number(result.voidedSessions)} empty Attendance Session${Number(result.voidedSessions) === 1 ? " was" : "s were"} voided. You can retry the Class action now.`);
    else if (result.existing) showNotice("Existing Attendance Session opened. No duplicate was created.");
    else showNotice("Saved successfully.");
    if (result.roster && payload.classId && payload.action !== "start_session") applyAuthoritativeRoster(String(payload.classId), result.roster as Record<string, unknown>[]);
    if (Array.isArray(result.studentMemberships)) {
      const memberships = result.studentMemberships as Record<string, unknown>[];
      const patch = (student: Record<string, unknown>) => {
        const confirmed = memberships.find((row) => String(row.id) === String(student.id));
        return confirmed ? { ...student, classes: confirmed.classes, active_enrolment_count: confirmed.active_enrolment_count } : student;
      };
      setData((current) => current ? { ...current, students: current.students.map(patch) } : current);
      setSelectedStudent((current) => current ? patch(current) : current);
    }
    if (payload.action === "bulk_students" && result.classId && Array.isArray(result.studentIds)) {
      const classId = String(result.classId);
      const className = String(findClass(classId)?.name ?? "");
      const affected = new Set((result.studentIds as unknown[]).map(String));
      setData((current) => current ? { ...current, students: current.students.map((student) => {
        if (!affected.has(String(student.id))) return student;
        const memberships = String(student.classes ?? "").split(",").map((name) => name.trim()).filter(Boolean).filter((name) => name !== "Not enrolled");
        const next = payload.mode === "enrol" ? [...new Set([...memberships, className].filter(Boolean))] : memberships.filter((name) => name !== className);
        return { ...student, classes: next.join(", ") || null, active_enrolment_count: next.length };
      }) } : current);
    }
    if (result.student) setData((current) => current ? { ...current, students: [result.student as Record<string, unknown>, ...current.students.filter((row) => row.id !== (result.student as Record<string, unknown>).id)], summary: { ...current.summary, students: current.summary.students + 1 } } : current);
    if (result.class && payload.action === "add_class") setData((current) => current ? { ...current, classes: current.classes.some((row) => row.id === (result.class as Record<string, unknown>).id) ? current.classes : [...current.classes, result.class as Record<string, unknown>], upcoming: [...current.upcoming, ...((result.occurrences as Record<string, unknown>[] | undefined) ?? [])], attendanceLessons: [...current.attendanceLessons, ...((result.attendanceLessons as Record<string, unknown>[] | undefined) ?? [])], summary: { ...current.summary, classes: current.classes.some((row) => row.id === (result.class as Record<string, unknown>).id) ? current.summary.classes : current.summary.classes + 1 } } : current);
    if (result.class && payload.action === "edit_class") setData((current) => current ? { ...current, classes: current.classes.map((row) => row.id === (result.class as Record<string, unknown>).id ? result.class as Record<string, unknown> : row) } : current);
    if (result.retried && payload.action === "add_class") void load(version);
    if (result.session && !["close_session", "edit_closed_attendance"].includes(String(payload.action))) setData((current) => {
      if (!current) return current;
      const session = result.session as Record<string, unknown>;
      const claimed = result.claimedOccurrence as Record<string, unknown> | undefined;
      return { ...current,
        sessions: [session, ...current.sessions.filter((row) => row.id !== session.id)],
        attendanceLessons: current.attendanceLessons.map((row) => String(row.occurrence_id ?? "") === String(session.lesson_instance_id ?? "") ? { ...row, ...(claimed ? { teacher_id: claimed.teacher_id } : {}), attendance_state: session.status === "CLOSED" ? "CLOSED" : "OPEN", session_id: session.id, session } : row),
      };
    });
    if (result.claimedOccurrence) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => console.info("brightpath_mutation_refresh_timing", { operation: payload.action, refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) }));
    }
    if ((payload.action === "archive_student" || payload.action === "bulk_students") && result.status === "ARCHIVED") {
      const ids = new Set(((result.studentIds as string[] | undefined) ?? [String(result.studentId)]));
      setSelectedClass((current) => current ? { ...current, student_count: (data?.classStudents ?? []).filter(row => String(row.class_id) === String(current.id) && !ids.has(String(row.student_id))).length } : current);
      setData((current) => {
        if (!current) return current;
        const rosters = current.classStudents.filter(row => !ids.has(String(row.student_id)));
        const affected = new Set(current.classStudents.filter(row => ids.has(String(row.student_id))).map(row => String(row.class_id)));
        const patchClass = (row: Record<string, unknown>) => affected.has(String(row.id)) ? { ...row, student_count: rosters.filter(student => String(student.class_id) === String(row.id)).length, active_enrolment_count: rosters.filter(student => String(student.class_id) === String(row.id)).length } : row;
        return { ...current, classStudents: rosters, classes: current.classes.map(patchClass), removedClasses: current.removedClasses.map(patchClass), students: current.students.map(row => ids.has(String(row.id)) ? { ...row, status: "ARCHIVED", classes: null, active_enrolment_count: 0 } : row), summary: { ...current.summary, students: Math.max(0, current.summary.students - current.students.filter(row => ids.has(String(row.id)) && row.status === "ACTIVE").length) } };
      });
    }
    if (payload.action === "bulk_permanent_remove_students" && Array.isArray(result.studentIds)) {
      setData((current) => current ? applyStudentBulkRemoval(current, result) : current);
      const removed = new Set((result.studentIds as string[]).map(String));
      const counts = result.sessionCounts as Record<string, unknown>[];
      const patchSession = (current: Record<string, unknown> | null) => current ? { ...current, ...counts.find(row => String(row.id) === String(current.id)), ...(Array.isArray(current.roster) ? { roster: current.roster.filter((row: Record<string, unknown>) => !removed.has(String(row.student_id ?? row.id))) } : {}) } : current;
      setActiveSession(patchSession);
      setHistorySession(patchSession);
      setSelectedStudent((current) => removed.has(String(current?.id ?? "")) ? null : current);
      setEditStudent((current) => removed.has(String(current?.id ?? "")) ? null : current);
      setSelectedStudentIds((current) => current.filter(id => !removed.has(id)));
      setSelectedClass((current) => current && (result.affectedClassIds as string[]).includes(String(current.id)) ? { ...current, student_count: (result.rosters as Record<string, unknown>[]).filter(row => String(row.class_id) === String(current.id)).length, active_enrolment_count: (result.rosters as Record<string, unknown>[]).filter(row => String(row.class_id) === String(current.id)).length } : current);
    }
    if (payload.action === "archive_student" && result.status === "ACTIVE") setData((current) => current ? { ...current, students: current.students.map((row) => String(row.id) === String(result.studentId) ? { ...row, status: "ACTIVE" } : row), summary: { ...current.summary, students: current.summary.students + 1 } } : current);
    if (payload.action === "edit_student") setData((current) => current ? { ...current, students: current.students.map((row) => String(row.id) === String(payload.studentId) ? { ...row, english_full_name: payload.englishFullName, preferred_name: payload.preferredName, phone: payload.phone, ...(Object.hasOwn(payload,'guardianName')?{guardian_name: payload.guardianName}:{}), ...(Object.hasOwn(payload,'guardianContact')?{guardian_contact: payload.guardianContact}:{}), ...(Object.hasOwn(payload,'fatherPhone')?{father_phone:payload.fatherPhone}:{}), ...(Object.hasOwn(payload,'motherPhone')?{mother_phone:payload.motherPhone}:{}), school: payload.school, level: payload.level, notes: payload.notes, status: payload.status ?? row.status, ...((result.student as Record<string,unknown>)??{}) } : row) } : current);
    const targetedActions = new Set(["add_student", "edit_student", "archive_student", "bulk_students", "bulk_permanent_remove_students", "add_class", "edit_class", "enrol_student", "remove_enrolment", "start_session", "set_attendance", "save_lesson_note"]);
    if (["bulk_students", "bulk_permanent_remove_students"].includes(String(payload.action))) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => {
        console.info("brightpath_student_bulk_client_timing", { operation: payload.action, request_ms: Math.round(serverResponseAt - requestStartedAt), refresh_ms: Math.round(performance.now() - refreshStartedAt), refresh_succeeded: Boolean(refreshed) });
        if (refreshed === false) showNotice("Student changes were saved. Latest data could not be refreshed; use Refresh to reconcile the page.", "error");
      });
    }
    if (["close_session", "edit_closed_attendance"].includes(String(payload.action)) && result.session) {
      setData((current) => current ? applyAttendanceFinalization(current, result) : current);
      if (refresh) void load(version).then((refreshed) => {
        if (refreshed === false) showNotice("Attendance saved. Latest data could not be refreshed yet. Retry Refresh when convenient.", "error");
      });
    } else if (refresh && classLifecycle) {
      // The dialog resolves from the committed result, independently of this GET.
      void load(version).then((refreshed) => {
        if (refreshed === false) showNotice("Class change saved. Latest data could not be refreshed; use Refresh.", "error");
      });
    } else if (refresh && (payload.action === "cancel_lesson" || payload.action === "restore_lesson")) {
      const refreshStartedAt = performance.now();
      void load(version).then((refreshed) => {
        console.info("brightpath_cancel_lesson_client_timing", { request_ms: Math.round(serverResponseAt - requestStartedAt), refresh_ms: Math.round(performance.now() - refreshStartedAt), total_to_refresh_ms: Math.round(performance.now() - clientStartedAt), refresh_succeeded: Boolean(refreshed) });
        if (!refreshed) showNotice("Lesson change saved. Latest data could not be refreshed yet.", "error");
      });
    } else if (refresh && (schedulingActions.has(String(payload.action)) || !targetedActions.has(String(payload.action)))) {
      if (["add_class", "edit_class"].includes(String(payload.action))) onStage?.("Refreshing saved Class and timetable data…");
      const refreshStartedAt = performance.now();
      const refreshed = await load(version);
      const refreshCompletedAt = performance.now();
      if (refreshed && payload.action === "edit_class" && result.classSaved === true) {
        result = reconcileSavedClassRefresh(result, refreshed.classes.find((row) => String(row.id) === String(payload.classId)));
        showNotice(classSaveNotice(result), result.zoomSync === "FAILED" ? "error" : "success");
      }

      if (["add_class", "edit_class"].includes(String(payload.action))) console.info("brightpath_class_mutation_client_stages", { operation: payload.action, server_request_ms: Math.round(serverResponseAt - requestStartedAt), client_processing_ms: Math.round(refreshStartedAt - serverResponseAt), authoritative_refresh_ms: Math.round(refreshCompletedAt - refreshStartedAt), total_ms: Math.round(refreshCompletedAt - clientStartedAt), refresh_succeeded: Boolean(refreshed) });
      if (!refreshed) showNotice(`${payload.action === "edit_class" ? classSaveNotice(result) : "Saved."} Latest data could not be refreshed yet. Retry Refresh when convenient.`, "error");
    }
    if (["enrol_student", "start_session", "set_attendance"].includes(String(payload.action))) console.info("brightpath_mutation_client_stages", { operation: payload.action, attendance_mode: payload.attendanceMode ?? null, server_request_ms: Math.round(serverResponseAt - requestStartedAt), client_processing_ms: Math.round(performance.now() - serverResponseAt), authoritative_refresh_ms: null, refresh_mode: result.claimedOccurrence ? "background_claim_refresh" : "mutation_response", total_ms: Math.round(performance.now() - clientStartedAt) });
    return result as Record<string, unknown>;
  }
  // Main Admin Remove / Restore of finalized Attendance. post() reloads Dashboard, History, Reports and Class Detail.
  async function changeAttendance(action: "remove_attendance" | "restore_attendance", ids: string[]) {
    const removing = action === "remove_attendance";
    try {
      const result = await post({ action, sessionIds: ids });
      const done = Array.isArray(result.done) ? result.done.length : 0;
      const failed = Array.isArray(result.failed) ? result.failed as Record<string, unknown>[] : [];
      if (failed.length) showNotice(`${done} ${removing ? "removed" : "restored"}. ${failed.length} not changed: ${String(failed[0].error ?? "")}`, "error");
      else showNotice(`${done} Attendance ${done === 1 ? "record" : "records"} ${removing ? "removed" : "restored"}.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : `Unable to ${removing ? "remove" : "restore"} Attendance.`, "error");
    }
  }
  async function openReportLesson(lesson: Record<string, unknown>) {
    const state = String(lesson.attendance_state);
    if (state === "CLOSED") {
      const finalized = data?.history.find((row) => String(row.id) === String(lesson.session_id));
      if (finalized) setHistorySession(finalized);
      else { showNotice("This attendance has already been completed. Refreshing the report.", "error"); await load(); }
      return;
    }
    if (state === "OPEN") {
      const session = lesson.session as Record<string, unknown> | undefined;
      if (session?.id) setActiveSession(session);
      else { showNotice("This attendance session changed. Refreshing the report.", "error"); await load(); }
      return;
    }
    if (!["AVAILABLE", "NOT_RECORDED"].includes(state)) {
      showNotice(state === "UPCOMING" ? "Attendance can be started during the effective lesson time, or completed manually after it ends." : "Attendance is unavailable for this lesson state. Refresh and check the exact occurrence.", "error");
      return;
    }
    const timing = malaysiaLessonTiming(String(lesson.lesson_date), String(lesson.start_time), String(lesson.end_time));
    const attendanceMode = timing.active ? "QR" : timing.ended ? "MANUAL" : null;
    if (!attendanceMode) { showNotice("This lesson has not started. Attendance opens during the effective lesson time.", "error"); return; }
    try {
      const result = await post({ action: "start_session", attendanceMode, classId: lesson.class_id, lessonDate: lesson.lesson_date, occurrenceId: lesson.occurrence_id ?? "" }, false);
      const session = result.session as Record<string, unknown> | undefined;
      if (session?.status === "CLOSED") {
        showNotice("This attendance has already been completed. Refreshing the report.", "error");
        await load();
      } else if (session?.id) setActiveSession(session);
      else showNotice("Attendance could not be opened. Refresh and try again.", "error");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "This lesson is no longer available.", "error");
      await load();
    }
  }
  async function resolveDashboardAttendanceOccurrence(row: Record<string, unknown>) {
    let occurrenceId = row.occurrence_id;
    if (!occurrenceId && row.class_slot_id) {
      if (row.type !== "REGULAR") throw new Error("This exact lesson could not be resolved. Refresh and try again.");
      const resolved = await post({ action: "ensure_regular_occurrence", classId: row.class_id, classSlotId: row.class_slot_id, lessonDate: row.lesson_date }, false);
      occurrenceId = (resolved.occurrence as Record<string, unknown> | undefined)?.id;
      if (!occurrenceId) throw new Error("This exact lesson could not be resolved. Refresh and try again.");
    }
    return occurrenceId ?? "";
  }
  async function openDashboardAttendance(lesson: { key: string; classId: string; date: string; startTime: string; endTime: string }): Promise<boolean> {
    const row = data?.attendanceLessons.find((candidate) => String(candidate.occurrence_key) === lesson.key);
    if (!row) {
      showNotice("This lesson is no longer available. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    const state = String((row.session as Record<string,unknown> | undefined)?.status ?? row.attendance_state);
    if (state === "OPEN") {
      const session = row.session as Record<string, unknown> | undefined;
      if (session?.id) { setActiveSession(session); return true; }
      showNotice("This attendance session changed. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    if (state === "CLOSED") {
      const finalized = data?.history.find((item) => String(item.id) === String(row.session_id));
      if (finalized) { setHistorySession(finalized); return true; }
      showNotice("This attendance has already been completed. Refreshing the Dashboard.", "error");
      await load();
      return false;
    }
    if (state !== "NOT_RECORDED" && state !== "AVAILABLE") return false;
    const timing = malaysiaLessonTiming(String(row.lesson_date), String(row.start_time), String(row.end_time));
    const attendanceMode = qrWindow(row).active ? "QR" : timing.ended && state === "NOT_RECORDED" ? "MANUAL" : null;
    if (!attendanceMode || dashboardAttendanceLock.current) return false;
    dashboardAttendanceLock.current = lesson.key;
    setDashboardBusy(lesson.key);
    try {
      const occurrenceId = await resolveDashboardAttendanceOccurrence(row);
      const result = await post({ action: "start_session", attendanceMode, classId: row.class_id, lessonDate: row.lesson_date, occurrenceId }, false);
      const session = result.session as Record<string, unknown> | undefined;
      if (session?.status === "CLOSED") {
        const finalized = data?.history.find((item) => String(item.id) === String(session.id));
        if (finalized) { setHistorySession(finalized); return true; }
        await load();
        return false;
      }
      if (session?.id) { setActiveSession(session); return true; }
      showNotice("Attendance could not be opened. Refreshing the Dashboard.", "error");
      await load();
      return false;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "This lesson is no longer available.", "error");
      await load();
      return false;
    } finally {
      dashboardAttendanceLock.current = "";
      setDashboardBusy("");
    }
  }
  async function removeTeacher(teacher: Record<string, unknown>) {
    await post({
      action: "remove_teacher",
      teacherId: teacher.id,
      confirmed: true,
    });
  }
  async function copyActivationLink(teacher: Record<string, unknown>) {
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "copy_activation_link", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create an activation link.", "error");
    } finally {
      setActivationLinkBusy("");
    }
  }
  async function resendActivationEmail(teacher: Record<string, unknown>) {
    if (teacherEmailLock.current) return;
    teacherEmailLock.current = true;
    setActivationLinkBusy(String(teacher.id));
    try {
      await post({ action: "resend_activation_email", teacherId: teacher.id }, false);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to send the Teacher email.", "error");
    } finally {
      teacherEmailLock.current = false;
      setActivationLinkBusy("");
    }
  }
  async function resetTeacherPassword(teacher: Record<string, unknown>) {
    setPasswordResetBusy(String(teacher.id));
    try {
      await post({ action: "reset_teacher_password", teacherId: teacher.id });
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to create a password reset link.", "error");
    } finally {
      setPasswordResetBusy("");
    }
  }
  async function restoreTeacher(teacher: Record<string, unknown>) {
    await post({ action: "restore_teacher", teacherId: teacher.id });
    setSelectedTeacher(null);
    setTeacherFilter("active");
  }
  async function logout() {
    // Fence pending reads before revoking the cookie, including peer refreshes.
    ++dataVersion.current;
    setUser(null);
    setData(null);
    setLoading(true);
    setBootstrapUnavailable(false);
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
      setSignInError("");
    } catch {
      setBootstrapUnavailable(true);
    } finally {
      setLoading(false);
    }
  }
  async function enterTeacherView(teacher: Record<string, unknown>) {
    await api("/api/auth/teacher-view", { method: "POST", body: JSON.stringify({ teacherId: teacher.id }) });
    setSelectedTeacher(null); setView("dashboard"); setData(null); setUser(null); setLoading(true); await load(++dataVersion.current);
  }
  async function returnToMainAdmin() {
    await api("/api/auth/teacher-view", { method: "DELETE", body: "{}" });
    setView("dashboard"); setData(null); setUser(null); setLoading(true); await load(++dataVersion.current);
  }
  const pendingAccess = <div className="app-shell"><ApplicationSidebar items={[]} active="" mobileNav={mobileNav} onNavigate={()=>{}} onLogout={()=>{}} onClose={()=>setMobileNav(false)}/><main className="app-main"><header className="app-header"><Button size="icon" variant="ghost" className="md:hidden" aria-label="Open navigation" onClick={()=>setMobileNav(!mobileNav)}><Menu/></Button><h1 className="app-title">{reportPage?'Reports':'BrightPath'}</h1></header><div role="status" className="flex items-center gap-2 p-5 text-sm text-slate-500"><LoaderCircle className="size-4 animate-spin"/>Checking your session…</div></main></div>;
  if (loading && (!user || !data)) return pendingAccess;
  if (bootstrapUnavailable && !data)
    return (
      <main className="auth-canvas grid min-h-screen place-items-center p-6">
        <section className="max-w-md rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm" role="alert">
          <AlertCircle className="mx-auto size-8 text-amber-600" />
          <h1 className="mt-3 text-lg font-semibold">BrightPath is temporarily unavailable</h1>
          <p className="mt-2 text-sm text-slate-600">Your signed-in session has been preserved. Please retry when the connection is available.</p>
          <Button className="mt-5" onClick={() => { setLoading(true); void load(); }}>Retry</Button>
        </section>
      </main>
    );
  // `user` is the authenticated bootstrap identity.  A partially hydrated data
  // payload must never be allowed into role-aware children (RecordDialog is
  // mounted from the same page as Zoom Schedule and reads data.user.role).
  if (user && data && !data.user) return pendingAccess;
  if (!user || !data)
    return (
      <Login
        initialError={signInError}
        onLogin={(value) => {
          hasAuthenticated.current = true;
          setSignInError("");
          setUser(value);
          setLoading(true);
          void load(++dataVersion.current);
        }}
      />
    );
  if (qrDownloadClassId && String(selectedClass?.id) === qrDownloadClassId)
    return <QrDownloadView
      classId={qrDownloadClassId}
      onBack={leaveQrDownload}
      onContinue={continueFromQrDownload}
      onChanging={() => qrChangeStarted(qrDownloadClassId)}
      onChanged={() => qrChangeFinished(qrDownloadClassId)}
    />;
  const nav: { id: View; icon: typeof Users; admin?: boolean }[] = [
    { id: "dashboard", icon: LayoutDashboard },
    { id: "timetable", icon: CalendarDays },
    { id: "zoom", icon: Video },
    { id: "students", icon: Users },
    { id: "teachers", icon: UserRoundPlus, admin: true },
    { id: "classes", icon: BookOpen },
    { id: "attendance", icon: QrCode },
    { id: "history", icon: History },
    { id: "reports", icon: BarChart3 },
    { id: "recovery", icon: RotateCcw, admin: true },
    { id: "settings", icon: Settings },
  ];
  const visible = nav.filter((item) => (!item.admin || user.role === "MAIN_ADMIN") && (item.id !== "zoom" || user.role === "MAIN_ADMIN" || user.zoomSchedulingEnabled));
  // Permanent Delete remains available through setDeleteStudentTarget(s) semantics on each eligible row.
  const activeStudents = data.students.filter((s) => s.status !== "ARCHIVED");
  const archivedStudents = data.students.filter((s) => s.status === "ARCHIVED");
  const matchesStudentSearch = (s:Record<string,unknown>) => [s.english_full_name,s.preferred_name,s.school].some(value=>String(value??"").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const filteredStudents = activeStudents.filter(matchesStudentSearch);
  const actions = (
    <div className="flex shrink-0 items-center gap-2">
      {/* Narrow screens: one Add menu, so the header stays a single line. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" aria-label="Add" className="xl:hidden"><Plus /> <span className={view === "attendance" ? "hidden sm:inline" : undefined}>Add</span></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setDialog("student")}><UserRoundPlus /> Add Student</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("class")}><BookPlus /> Add Class</DropdownMenuItem>
          {user.role === "MAIN_ADMIN" && <><DropdownMenuItem onSelect={() => setDialog("teacher")}><UserRoundPlus /> Add Teacher</DropdownMenuItem><DropdownMenuItem onSelect={() => setDialog("enrol")}><Users /> Enrol Student</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="hidden gap-2 xl:flex">
      <Button variant="outline" onClick={() => setDialog("student")}>
        <UserRoundPlus /> Add Student
      </Button>
      <Button variant="outline" onClick={() => setDialog("class")}>
        <BookPlus /> Add Class
      </Button>
      {user.role === "MAIN_ADMIN" && (
        <><Button variant="outline" onClick={() => setDialog("teacher")}><UserRoundPlus /> Add Teacher</Button><Button variant="outline" onClick={() => setDialog("enrol")}><Users /> Enrol Student</Button></>
      )}
      </div>
      {view === "attendance" && <Button onClick={() => setDialog("session")} className="bg-primary hover:bg-primary/90"><QrCode /> Start QR</Button>}
    </div>
  );
  const liveSessions = data.sessions.filter((row) => row.display_status === "OPEN");
  const attendanceCards: Record<string, unknown>[] = [
    ...data.sessions,
    ...data.history.filter(effectiveAttendanceLesson).slice(0, 10).map<Record<string, unknown>>((row) => ({
      ...row,
      display_status: "CLOSED",
    })),
  ];
  const visibleHistory = data.history.filter((row) => effectiveAttendanceLesson(row) && (!historyClassFilter || String(row.class_id) === historyClassFilter)
    && (historyTeacherFilter === "all" || String(row.teacher_id) === historyTeacherFilter)
    && (!historyStartDate || String(row.lesson_date) >= historyStartDate)
    && (!historyEndDate || String(row.lesson_date) <= historyEndDate)
    && (!historySearch || `${String(row.class_name)} ${String(row.lesson_note ?? "")}`.toLowerCase().includes(historySearch.toLowerCase())));
  // Removed Attendance (Main Admin only) follows the same Class, date and search filters.
  const visibleRemovedAttendance = (data.removedAttendance ?? []).filter((row) => (!historyClassFilter || String(row.class_id) === historyClassFilter)
    && (!historyStartDate || String(row.lesson_date) >= historyStartDate)
    && (!historyEndDate || String(row.lesson_date) <= historyEndDate)
    && (!historySearch || String(row.class_name ?? "").toLowerCase().includes(historySearch.toLowerCase())));
  const allClassesForHistory = [...data.classes, ...data.removedClasses];
  const dashboardWeek = { start: dashboardWeekStart, end: addIsoDays(dashboardWeekStart, 6) };
  const dashboardOccurrenceMap = new Map<string, Record<string, unknown>>();
  data.upcoming.forEach((row) => {
    const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
    dashboardOccurrenceMap.set(String(row.occurrence_key), { ...row, attendance_state: ["CANCELLED", "REPLACED"].includes(occurrenceStatus) ? occurrenceStatus : "UPCOMING" });
  });
  data.attendanceLessons.forEach((row) => dashboardOccurrenceMap.set(String(row.occurrence_key), row));
  function dashboardLessonAccess(row: Record<string, unknown>) {
    const classRow = data!.classes.find((candidate) => String(candidate.id) === String(row.class_id)) ?? { id: row.class_id };
    const slot = data!.weeklySlots.find((candidate) => String(candidate.id) === String(row.class_slot_id));
    return classDetailLessonAccess(row, user!, classRow, slot, data!.classTeachers);
  }
  const visibleDashboardRows = [...dashboardOccurrenceMap.values()].filter((row) =>
    (row.occurrence_status ?? row.status) !== "CANCELLED" && row.attendance_state !== "CANCELLED"
  );
  const dashboardLessons = visibleDashboardRows
    .filter((row) => dashboardLessonAccess(row).inMyLessons)
    .filter((row) => String(row.lesson_date) >= dashboardWeek.start && String(row.lesson_date) <= dashboardWeek.end)
    .filter((row) => dashboardTeacherId === "all" || String(row.teacher_id) === dashboardTeacherId)
    .map((row): Record<string, unknown> => {
      const classRow = data.classes.find((item) => item.id === row.class_id);
      return { ...row, subject: classRow?.subject, location: classRow?.location, classRow };
    })
    .sort((a, b) => `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`));
  const dashboardLessonGroups = Array.from(new Map(dashboardLessons.map((row) => [String(row.lesson_date), dashboardLessons.filter((item) => item.lesson_date === row.lesson_date)])).entries());
  const current = malaysiaWeek(0);
  const currentWeekLessonCount = visibleDashboardRows.filter((row) => dashboardLessonAccess(row).inMyLessons && !["CANCELLED", "REPLACED"].includes(String(row.attendance_state)) && String(row.lesson_date) >= current.start && String(row.lesson_date) <= current.end).length;
  const dashboardSummary = user.role === "MAIN_ADMIN"
    ? [
        { label: "Active Students", value: data.summary.students, icon: Users },
        { label: "Teachers", value: data.summary.teachers ?? 0, icon: GraduationCap },
        { label: "Active Classes", value: data.summary.classes, icon: BookOpen },
        { label: "Attendance Rate", value: data.summary.attendanceRate === null ? "—" : `${data.summary.attendanceRate}%`, icon: ClipboardCheck },
      ]
    : [
        { label: "Students", value: data.summary.students, icon: Users },
        { label: "My Classes", value: data.summary.classes, icon: GraduationCap },
        { label: "Lessons This Week", value: currentWeekLessonCount, icon: CalendarDays },
        { label: "My Attendance Rate", value: data.summary.attendanceRate === null ? "—" : `${data.summary.attendanceRate}%`, icon: ClipboardCheck },
      ];
  async function startDashboardLesson(row: Record<string, unknown>, mode: "QR" | "MANUAL" = "QR") {
    if (dashboardMutationLock.current) return;
    dashboardMutationLock.current = true;
    setDashboardBusy(String(row.occurrence_key));
    try {
      const occurrenceId = await resolveDashboardAttendanceOccurrence(row);
      const result = await post({ action: "start_session", attendanceMode: mode, classId: row.class_id, lessonDate: row.lesson_date, occurrenceId });
      if (result.session) setActiveSession(result.session as Record<string, unknown>);
      else {
        const token = String(result.qrUrl ?? "").split("token=")[1] ?? "";
        setActiveSession({ ...row, id: result.sessionId, status: "OPEN", display_status: "OPEN", qr_access_code: decodeURIComponent(token), qr_available: mode === "QR" ? 1 : 0, present_count: 0 });
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Unable to start Attendance.", "error");
    } finally {
      setDashboardBusy("");
      dashboardMutationLock.current = false;
    }
  }
  function clearHistoryFilters() {
    setHistoryClassFilter(null);
    setHistoryTeacherFilter("all");
    setHistoryStartDate("");
    setHistoryEndDate("");
  }
  const teacherLabelIndex = buildTeacherLabelColorIndex(data.teachers);
  const teacherColorFor = (teacherId: unknown) => teacherLabelColor(teacherLabelIndex, teacherId);
  const teacherDisplay = buildTeacherDisplay(data, teacherColorFor);
  // Main Admin and Teacher both get the avatar row; a Teacher only receives the roster of their own Classes from the server.
  const classTeacherOptions = classTeacherFilterOptions(data.classes, teacherDisplay.members, user.role === "TEACHER" ? user.teacherId : null);
  // A Teacher who left every Class since it was picked falls back to all Classes.
  const activeClassTeacherFilter = classTeacherOptions.some((option) => option.id === classTeacherFilter) ? classTeacherFilter : "all";
  const shownClasses = activeClassTeacherFilter === "all" ? data.classes : filterClassesByTeacher(data.classes, activeClassTeacherFilter, teacherDisplay.members);
  const navItems = visible.map(({id,icon})=>({id,icon,label:user.role === 'TEACHER' && id === 'classes'?'My Classes':user.role === 'TEACHER' && id === 'attendance'?'My Attendance':labels[id]}));
  function navigate(target: string) {
        const id=target as View;
        if(reportPage||view==='reports'){setReportResults(false);if(id==='reports')window.history.replaceState({},'','/reports');}
        if (id !== view && typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "instant" });
        if(id==='history')clearHistoryFilters();
        setHistoryContextClassId(null);setReturnClassId(null);setView(id);setMobileNav(false);
  }
  return (
    <div className="app-shell">
      <AccountThemeSession accountId={user.id} />
      {!user.viewingAsTeacher && <StaffActivityTracker accountId={user.id} />}
      <ForegroundActivityTracker enabled={user.actorRole === "TEACHER" && user.role === "TEACHER"}/>
      <ApplicationSidebar items={navItems} active={view} mobileNav={mobileNav} user={user} onLogout={()=>{setMobileNav(false);void logout();}} onClose={()=>setMobileNav(false)} onNavigate={navigate}/>
      <MobileTabBar items={navItems} active={view} onNavigate={navigate} onMore={()=>setMobileNav(true)}/>
      <main className="app-main">
        {user.viewingAsTeacher && <div role="status" className="sticky top-0 z-40 flex h-12 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-950 md:px-8"><strong className="min-w-0 truncate">Viewing as {user.viewingAsTeacher.name}</strong><Button size="sm" variant="outline" className="shrink-0" onClick={()=>void returnToMainAdmin()}>Return to Main Admin</Button></div>}
        <header className="app-header" data-below-banner={user.viewingAsTeacher?true:undefined}>
          <div className="flex min-w-0 items-center gap-3">
            <Button size="icon" variant="ghost" className="md:hidden" aria-label="Open navigation" aria-expanded={mobileNav} onClick={() => setMobileNav(!mobileNav)}>
              <Menu />
            </Button>
            <div>
              <h1 key={view} className="app-title">{user.role === "TEACHER" && view === "timetable" ? "My Timetable" : user.role === "MAIN_ADMIN" && view === "timetable" ? "Centre Timetable" : user.role === "TEACHER" && view === "classes" ? "My Classes" : user.role === "TEACHER" && view === "attendance" ? "My Attendance" : labels[view]}</h1>
            </div>
          </div>
          {loading&&<span role="status" className="flex items-center gap-2 text-sm text-slate-500"><LoaderCircle className="size-4 animate-spin"/>Updating…</span>}
          {(view === "dashboard" || (view === "attendance" && user.role === "MAIN_ADMIN")) && actions}
        </header>
        <div key={view} className={`app-page mx-auto ${view === "reports" ? "w-full p-5 md:p-8" : `p-5 md:p-8 ${view === "dashboard" && user.role === "TEACHER" ? "max-w-[1440px]" : "max-w-7xl"}`}`}>
          {(bootstrapUnavailable||sharedSessionsUnavailable)&&data&&<div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">Unable to refresh. Showing the last loaded page.<Button variant="outline" onClick={()=>void load()}>Retry refresh</Button></div>}
          {classCleanupWarning && <div role="status" className="mb-3 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><span><strong>Calendar warning:</strong> {classCleanupWarning}</span><Button variant="ghost" size="icon" aria-label="Dismiss Calendar warning" onClick={() => setClassCleanupWarning("")}><XCircle /></Button></div>}
          {notice && (
            <div className={`notice-in mb-5 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${noticeKind==="success"?"border-emerald-200 bg-emerald-50 text-emerald-800":"border-rose-200 bg-rose-50 text-rose-800"}`}>
              <span className="flex items-center gap-2">
                {noticeKind==="success"?<CheckCircle2 className="size-4"/>:<AlertCircle className="size-4"/>}
                {notice}
              </span>
              <button type="button" aria-label="Dismiss message" onClick={() => setNotice("")}>
                <XCircle className="size-4" />
              </button>
            </div>
          )}
          {view === "settings" && (
            <div className="stagger grid items-stretch gap-4 sm:gap-6 lg:grid-cols-2">
              <AppearanceSettings />
              {user.role === "TEACHER" && user.teacherId && <QrExpirySettings key={user.teacherId}/>}
              {user.role === "TEACHER" && <section aria-labelledby="google-calendar-heading" className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <header className="flex items-center justify-between gap-3"><h2 id="google-calendar-heading" className="text-lg font-semibold text-slate-900">Google Calendar</h2>{user.actorRole !== "MAIN_ADMIN" && calendarConnection?.connected && <StatusPill value="CONNECTED" />}</header>
                {user.actorRole === "MAIN_ADMIN" ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    Google Calendar is not available in Enter Teacher View. The Teacher must sign in and connect their own Google account.
                  </div>
                ) : calendarConnection?.connected ? (
                  <div className="flex flex-1 flex-col">
                    <div className="flex-1 space-y-5 py-6">
                    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
                      <dt className="text-slate-500">Google Account</dt><dd className="break-words font-medium text-slate-900">{String(calendarConnection.googleAccountEmail ?? "Not available")}</dd>
                      <dt className="text-slate-500">Calendar</dt><dd className="break-words font-medium text-slate-900">{String(calendarConnection.calendarName ?? calendarConnection.calendarId ?? "Primary calendar")}</dd>
                    </dl>
                    <label className="flex items-center justify-between gap-4 rounded-xl border p-3 text-sm font-medium"><span>Automatically sync new lessons</span><Checkbox checked={Boolean(calendarConnection.calendarSyncDefaultEnabled)} disabled={calendarBusy} onCheckedChange={async(value)=>{const enabled=value===true;setCalendarBusy(true);try{await api("/api/google-calendar",{method:"PATCH",body:JSON.stringify({calendarSyncDefaultEnabled:enabled})});setCalendarConnection((current)=>({...current,calendarSyncDefaultEnabled:enabled}));showNotice("Calendar preference saved.");}catch(error){showNotice(error instanceof Error?error.message:"Unable to save Calendar preference.","error");}finally{setCalendarBusy(false);}}}/></label>
                    {Boolean(calendarConnection.needsReconnect) && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Google access expired. Reconnect to restore access.</div>}
                    </div>
                    <footer className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                    {Boolean(calendarConnection.needsReconnect) && <Button asChild><a href="/api/google-calendar/connect">Reconnect Google Calendar</a></Button>}
                    <Button variant="outline" disabled={calendarBusy} onClick={async()=>{setCalendarBusy(true);try{await api("/api/google-calendar/disconnect",{method:"POST"});setCalendarConnection({connected:false});showNotice("Google Calendar disconnected.");}catch(error){showNotice(error instanceof Error?error.message:"Unable to disconnect Google Calendar.","error");}finally{setCalendarBusy(false);}}}>Disconnect</Button></footer>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col">
                    <div className="flex-1 py-6"><p className="text-sm text-slate-500">Not connected</p></div><footer className="border-t border-slate-100 pt-4">
                    <Button asChild><a href="/api/google-calendar/connect">Connect Google Calendar</a></Button></footer>
                  </div>
                )}
              </section>}
              {user.role === "TEACHER" && user.teacherId && <TeacherZoomLogins key={user.teacherId}/>}
              {user.role === "MAIN_ADMIN" && user.actorRole === "MAIN_ADMIN" && <AdminZoomLogins/>}
            </div>
          )}
          {view === "timetable" && user.role === "MAIN_ADMIN" && <CentreCalendar teachers={data.teachers} classes={data.classes} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openLesson={(lesson) => { const attendanceLesson = data.attendanceLessons.find((row) => String(row.occurrence_key) === lesson.key); if (attendanceLesson) void openReportLesson(attendanceLesson); else { const classRow = findClass(lesson.classId); if (classRow) openClassDetail(classRow); } }} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "timetable" && user.role !== "MAIN_ADMIN" && <TeacherTimetable role={user.role} effectiveTeacherId={user.role === "TEACHER" ? user.teacherId : timetableTeacherId || null} setTeacherId={setTimetableTeacherId} teachers={data.teachers} classes={data.classes} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openLesson={(lesson) => { const attendanceLesson = data.attendanceLessons.find((row) => String(row.occurrence_key) === lesson.key); if (attendanceLesson) void openReportLesson(attendanceLesson); else { const classRow = findClass(lesson.classId); if (classRow) openClassDetail(classRow); } }} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "zoom" && (user.role === "MAIN_ADMIN" || user.zoomSchedulingEnabled) && <ZoomSchedule currentUser={user} initialContext={zoomContext} clearContext={() => setZoomContext(null)} notify={showNotice} openClassDetail={openZoomClassDetail} createClassFromZoom={reviewZoomClasses} createReplacement={createZoomReplacement} openAttendance={openZoomAttendance} onOccurrenceCancelled={applyZoomCancellation} lessonTeachers={teacherDisplay.lesson} teacherColor={teacherColorFor} />}
          {view === "dashboard" && user.role === "TEACHER" && <TeacherWeeklyBoard teacherId={user.teacherId} lessonSurface={(row) => classToneStyle(teacherDisplay.lesson(row)[0].color)} teachers={data.teachers} classes={data.classes} classStudents={data.classStudents} upcoming={data.upcoming} attendanceLessons={data.attendanceLessons} weekStart={dashboardWeekStart} setWeekStart={setDashboardWeekStart} openClass={openDashboardClass} openLesson={openDashboardAttendance} attendanceBusy={dashboardBusy} />}
          {view === "dashboard" && user.role === "MAIN_ADMIN" && (
            <>
              <div className="stagger grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                {dashboardSummary.map(({ label, value, icon: Icon }) => (
                  <article key={label} className="stat-card rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
                    <div className="flex items-center justify-between">
                      <div className="stat-icon rounded-xl p-2.5">
                        <Icon className="size-5" />
                      </div>
                    </div>
                    <div className="mt-4 text-3xl font-semibold tracking-tight tabular-nums sm:mt-5 sm:text-4xl">{value}</div>
                    <div className="mt-1 text-sm text-slate-500">{label}</div>
                  </article>
                ))}
              </div>
              {liveSessions.length > 0 && <section className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4"><div className="mb-3 flex items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-semibold text-emerald-950"><QrCode className="size-4"/> Open Attendance</h2><button className="text-sm font-medium text-emerald-800" onClick={()=>setView("attendance")}>View all</button></div><div className="grid gap-2 md:grid-cols-2">{liveSessions.slice(0,4).map((s)=><button key={String(s.id)} onClick={()=>setActiveSession(s)} className="flex items-center justify-between gap-3 rounded-xl bg-white p-3 text-left"><div><p className="font-medium">{String(s.class_name)}</p><p className="mt-1 text-xs text-slate-500">{String(s.start_time)}–{String(s.end_time)}{user.role==="MAIN_ADMIN"&&s.teacher_name?` · ${String(s.teacher_name)}`:""}</p></div><span className="flex items-center gap-1 text-sm font-medium text-emerald-700"><Eye className="size-4"/> Continue Attendance</span></button>)}</div></section>}
              <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,.6fr)]">
                <section className="min-w-0">
                  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                    <div><h2 className="flex items-center gap-2 font-semibold"><CalendarDays className="size-4 text-sky-700"/> {user.role==="MAIN_ADMIN"?"All Lessons":"My Lessons"}</h2><p className="mt-1 text-sm text-slate-500">Malaysia time</p></div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={()=>{setDashboardWeekStart(weekForDate(getMalaysiaDefaults().date).start);setDashboardTeacherId("all");setWeekPickerOpen(false)}}>Reset</Button>{user.role==="MAIN_ADMIN"&&<Select value={dashboardTeacherId} onValueChange={setDashboardTeacherId}><SelectTrigger className="h-9 w-44 rounded-xl bg-white"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">All Teachers</SelectItem>{data.teachers.filter((teacher)=>teacher.status!=="DISABLED").map((teacher)=><SelectItem key={String(teacher.id)} value={String(teacher.id)}>{String(teacher.english_name)}</SelectItem>)}</SelectContent></Select>}
                      <Button size="icon" variant="outline" aria-label="Previous Week" title="Previous Week" onClick={()=>setDashboardWeekStart((value)=>addIsoDays(value,-7))}><ChevronLeft/></Button>
                      <button type="button" onClick={()=>setWeekPickerOpen(true)} className="min-w-52 rounded-xl border border-slate-200 bg-white px-3 py-2 text-center text-sm font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-800" aria-label="Select Week"><CalendarDays className="mr-2 inline size-4"/>{formatWeekRange(dashboardWeek.start,dashboardWeek.end)}</button>
                      <Button size="icon" variant="outline" aria-label="Next Week" title="Next Week" onClick={()=>setDashboardWeekStart((value)=>addIsoDays(value,7))}><ChevronRight/></Button>
                    </div>
                  </div>
                  {dashboardLessonGroups.length ? <div className="space-y-5">{dashboardLessonGroups.map(([date,rows])=><div key={date}><h3 className="mb-2 text-sm font-semibold text-slate-600">{formatLessonDate(date)}</h3><div className="space-y-2">{rows.map((row)=>{const { canOperate, canClaim }=dashboardLessonAccess(row);const state=String(row.attendance_state);const status=state==="CLOSED"?"COMPLETED":state==="NOT_RECORDED"?"Attendance Not Recorded":state;const session=row.session as Record<string,unknown>|undefined;const classRow=row.classRow as Record<string,unknown>|undefined;return <article key={String(row.occurrence_key)} style={classToneStyle(teacherDisplay.lesson(row)[0].color)} className={`${state==="UPCOMING" || state==="AVAILABLE" ? "class-tone-card" : ""} rounded-2xl border p-4 shadow-sm ${state==="NOT_RECORDED"?"border-rose-200 bg-white":state==="OPEN"?"border-emerald-200 bg-white":state==="CANCELLED"||state==="REPLACED"?"border-slate-200 bg-slate-50":"border-slate-200 bg-white"}`}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><button className="text-left font-semibold text-sky-800 hover:underline" onClick={()=>classRow&&openClassDetail(classRow)}>{String(row.class_name)}</button><p className="mt-1 text-sm text-slate-600">{String(row.subject??"No subject")} · {String(row.start_time)}–{String(row.end_time)}</p><div className="mt-2 flex flex-wrap items-center gap-2"><StatusPill value={row.type}/><StatusPill value={status}/>{user.role==="MAIN_ADMIN"&&<span className="text-xs text-slate-500"><TeacherChips members={teacherDisplay.lesson(row)} /></span>}{Boolean(row.location)&&<span className="text-xs text-slate-500">· {String(row.location)}</span>}</div></div><div className="flex shrink-0 flex-wrap gap-2">{!canOperate&&!canClaim?null:state==="NOT_RECORDED"?<Button size="sm" disabled={dashboardBusy===String(row.occurrence_key)} onClick={()=>startDashboardLesson(row,"MANUAL")}><ClipboardCheck/> Manual Attendance</Button>:state==="AVAILABLE"?<Button size="sm" disabled={dashboardBusy===String(row.occurrence_key)} onClick={()=>startDashboardLesson(row)}><QrCode/> Start QR</Button>:state==="OPEN"&&session?<Button size="sm" variant="outline" onClick={()=>{setReturnClassId(null);setActiveSession(session);}}><Eye/> Continue Attendance</Button>:state==="CLOSED"?<Button size="sm" variant="outline" onClick={()=>{setReturnClassId(null);const closed=data.history.find((item)=>item.id===row.session_id||item.id===session?.id);if(closed)setHistorySession(closed);}}><History/> View Attendance</Button>:<Button size="sm" variant="ghost" onClick={()=>classRow&&openClassDetail(classRow)}><BookOpen/> View Class</Button>}</div></div></article>;})}</div></div>)}</div>:<EmptyState icon={CalendarDays} title="No lessons this week" detail="Select another week."/>}
                </section>
                <section>
                  <OnlineUsers key={user.id} />
                  <h2 className="mb-3 flex items-center gap-2 font-semibold"><History className="size-4 text-sky-700"/> Recent Attendance</h2>
                  {data.history.length ? (
                    <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
                      {data.history.slice(0, 4).map((h) => (
                        <button key={String(h.id)} onClick={()=>setHistorySession(h)} className="block w-full border-b border-slate-100 p-3 text-left last:border-0 hover:bg-slate-50">
                          <div className="flex justify-between gap-3">
                            <span className="text-sm font-medium">{String(h.class_name)}</span>
                            <span className="shrink-0 whitespace-nowrap text-xs text-slate-500">{String(h.lesson_date)}</span>
                          </div>
                          <div className="mt-1 text-xs text-slate-500">
                            {String(h.present_count)} of {String(h.total_count)} present
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <EmptyState icon={History} title="No completed sessions" detail="Closed attendance sessions will appear here automatically." />
                  )}
                </section>
              </div>
            </>
          )}
          {view === "students" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div className="relative w-full max-w-sm"><Search className="absolute left-3 top-3 size-4 text-slate-400"/><Input value={search} disabled={studentBulkBusy} onChange={(e)=>setSearch(e.target.value)} className="h-10 rounded-xl pl-9" placeholder="Search Student"/></div><Button onClick={()=>setDialog("student")}><UserRoundPlus/> Add Student</Button></div>
              <StudentBulkList key={`${user.id}:${user.role}:${user.teacherId??""}:students:${search}`} accountId={String(user.id)} scope="students:active" layout="table" showFilter={false} disabled={studentBulkBusy} students={filteredStudents} classes={data.classes} onExecute={handleStudentBulk} single={(student,working)=><><Button disabled={working} size="sm" variant="ghost" onClick={()=>setSelectedStudent(student)}><Eye/> View</Button><Button disabled={working} size="sm" variant="ghost" aria-label="Edit Student" onClick={()=>setEditStudent(student)}><Pencil/> Edit</Button><DropdownMenu><DropdownMenuTrigger asChild><Button disabled={working} size="icon" variant="ghost" aria-label={`More Actions for ${String(student.english_full_name)}`}><MoreVertical/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>setArchiveStudentTarget(student)}><Archive/> Archive Student</DropdownMenuItem><DropdownMenuSeparator/><DropdownMenuItem variant="destructive" onSelect={()=>setDeleteStudentTarget(student)}><Trash2/> Permanently Remove Student</DropdownMenuItem></DropdownMenuContent></DropdownMenu></>}/>
              <div className="mt-6 rounded-2xl border bg-white"><button className="flex w-full items-center justify-between p-4 font-semibold" onClick={()=>setArchivedStudentsOpen(open=>!open)}>Archived Students ({archivedStudents.length})<ChevronDown className={`transition ${archivedStudentsOpen?"rotate-180":""}`}/></button>{archivedStudentsOpen&&<div className="border-t p-3"><StudentBulkList key={`${user.id}:${user.role}:${user.teacherId??""}:archived`} accountId={String(user.id)} scope="students:archive" layout="table" showFilter={false} disabled={studentBulkBusy} students={archivedStudents.filter(matchesStudentSearch)} modes={["permanent"]} onExecute={handleStudentBulk} single={(student,working)=><Button disabled={working} size="sm" variant="outline" onClick={()=>setRestoreStudentTarget(student)}><RotateCcw/> Restore Student</Button>}/></div>}</div>
            </section>
          )}
          {view === "teachers" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex rounded-xl border border-slate-200 bg-white p-1">
                  <button onClick={() => setTeacherFilter("active")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "active" ? "bg-primary text-white" : "text-slate-600"}`}>
                    Active / Pending
                  </button>
                  <button onClick={() => setTeacherFilter("inactive")} className={`rounded-lg px-3 py-2 text-sm font-medium ${teacherFilter === "inactive" ? "bg-primary text-white" : "text-slate-600"}`}>
                    Removed
                  </button>
                </div>
                <Button onClick={() => setDialog("teacher")}>
                  <Plus /> Add Teacher
                </Button>
              </div>
              {data.teachers.filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED")).length ? (
                <div data-sticky-actions className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Teacher</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead>Classes</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Last Access (MYT)</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.teachers
                        .filter((t) => (teacherFilter === "inactive" ? t.status === "DISABLED" : t.status !== "DISABLED"))
                        .map((t) => (
                          <TableRow key={String(t.id)}>
                            <TableCell data-row-title>
                              <button className="max-w-full font-medium hover:underline" onClick={() => setSelectedTeacher(t)}>
                                <TeacherColorLabel color={teacherColorFor(t.id)}>{String(t.english_name)}</TeacherColorLabel>
                              </button>
                            </TableCell>
                            <TableCell data-label="Email">{String(t.email)}</TableCell>
                            <TableCell data-label="Phone">{String(t.phone ?? "—")}</TableCell>
                            <TableCell data-label="Classes">{String(t.class_count ?? 0)}</TableCell>
                            <TableCell data-label="Status">
                              <StatusPill value={t.status} />
                            </TableCell>
                            <TableCell data-label="Last Access (MYT)"><TeacherLastAccess teacherId={t.id} accountId={user.id}/></TableCell>
                            <TableCell>
                              <div className="flex min-w-64 flex-wrap justify-end gap-1">
                                <Button size="sm" variant="ghost" onClick={() => setSelectedTeacher(t)}>
                                  <Eye /> View
                                </Button>
                                {t.status === "ACTIVE" && <Button size="sm" variant="ghost" aria-label={`Enter Teacher View for ${String(t.english_name)}`} onClick={() => void enterTeacherView(t)}><Eye /> Enter Teacher View</Button>}
                                <Button size="sm" variant="ghost" aria-label="Edit teacher" onClick={() => setEditTeacher(t)}>
                                  <Pencil /> Edit
                                </Button>
                                {(t.status === "PENDING" || t.status === "PENDING_ACTIVATION") && (
                                  <><Button size="sm" variant="ghost" className="text-sky-700" aria-label="Copy Activation Link" disabled={activationLinkBusy === String(t.id)} onClick={() => void copyActivationLink(t)}><Copy /> {activationLinkBusy === String(t.id) ? "Working…" : "Copy / Regenerate Link"}</Button></>
                                )}
                                {t.status !== "DISABLED" && <Button size="sm" variant="ghost" className="text-sky-700" disabled={Boolean(activationLinkBusy)} onClick={() => void resendActivationEmail(t)}>{activationLinkBusy === String(t.id) ? "Sending…" : "Resend Email"}</Button>}
                                {t.status === "ACTIVE" && (
                                  <Button size="sm" variant="ghost" className="text-sky-700" aria-label="Reset Password" disabled={passwordResetBusy === String(t.id)} onClick={() => void resetTeacherPassword(t)}>
                                    <KeyRound /> {passwordResetBusy === String(t.id) ? "Creating…" : "Reset Password"}
                                  </Button>
                                )}
                                {t.status === "DISABLED" ? (
                                  <>
                                    <Button size="sm" variant="ghost" className="text-emerald-700" onClick={() => setTeacherActionTarget({ teacher: t, action: "restore" })}>
                                      <RotateCcw /> Restore
                                    </Button>
                                    <TeacherPermanentRemovalMenu teacher={t} role={user.role} onRemove={setDeleteTeacherTarget} />
                                  </>
                                ) : (
                                  <Button size="sm" variant="ghost" className="text-amber-700" aria-label="Remove Teacher" onClick={() => setTeacherActionTarget({ teacher: t, action: "remove" })}>
                                    <Archive /> Remove
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <EmptyState icon={GraduationCap} title={teacherFilter === "inactive" ? "No removed Teachers" : "No active Teachers"} detail={teacherFilter === "inactive" ? "Removed Teachers will appear here and can be restored." : "Create a Teacher to generate a one-time activation link."} />
              )}
            </section>
          )}
          {view === "classes" && (
            <section>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-xl font-semibold">{user.role === "TEACHER" ? "My Classes" : "Classes"}</h2><p className="mt-1 text-sm text-slate-500">Active Classes</p></div>
                <div className="flex flex-wrap gap-2">
                  {user.role === "MAIN_ADMIN" && <Button variant="outline" onClick={() => setDialog("enrol")}><Users /> Enrol Student</Button>}
                  <Button onClick={() => setDialog("class")}><BookPlus /> Add Class</Button>
                </div>
              </div>

              {classTeacherOptions.length > 0 && <ClassTeacherAvatarFilter options={classTeacherOptions} total={data.classes.length} selected={activeClassTeacherFilter} onSelect={setClassTeacherFilter} />}
              {shownClasses.length ? (
                <div className="stagger grid gap-4 sm:gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {shownClasses.map((c) => {
                    const removed = c.status === "REMOVED" || c.status === "ARCHIVED";
                    const team = teacherDisplay.members(c.id);
                    const lead = team[0];
                    const teacherColor = lead?.color ?? teacherColorFor(c.teacher_id);
                    const teacherName = lead?.name ?? String(c.teacher_name ?? "Unassigned");
                    const schedule = classWeeklySchedule(c, data.weeklySlots);
                    const students = Number(c.student_count ?? 0);
                    return <article key={String(c.id)} data-class-card="true" className="class-calm-card lift flex h-full min-w-0 flex-col rounded-2xl border p-5" style={classToneStyle(teacherColor)}>
                      <div className="flex min-h-10 items-center gap-3">
                        <TeacherAvatar color={teacherColor} name={teacherName} />
                        <span data-class-teacher="true" className="min-w-0 flex-1 truncate text-sm font-semibold">{teacherName}</span>
                        {removed && <StatusPill value="ARCHIVED" />}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="-mr-2 shrink-0" aria-label={`More Actions for ${String(c.name)}`} title="More Actions"><MoreVertical /></Button></DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem disabled={removed} onSelect={()=>{setReturnClassId(null);setEditClass(c);setSelectedClass(null);}}><Pencil /> Edit Class</DropdownMenuItem>
                            {removed ? <DropdownMenuItem onSelect={()=>{setReturnClassId(null);setRestoreClassTarget(c);}}><RotateCcw /> Restore Class</DropdownMenuItem> : <DropdownMenuItem onSelect={()=>{setReturnClassId(null);setRemoveClassTarget(c);}}><Archive /> Archive Class</DropdownMenuItem>}
                            <><DropdownMenuSeparator/><DropdownMenuItem variant="destructive" onSelect={()=>setDeleteClassTarget(c)}><Trash2 /> Permanently Remove</DropdownMenuItem></>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                      <div className="mt-4 min-h-[4.75rem]">
                        <h3 className="line-clamp-2 wrap-anywhere text-lg font-semibold leading-[1.45]" title={String(c.name)}>{String(c.name)}</h3>
                        <p className="truncate text-sm text-slate-500 dark:text-slate-400">{String(c.subject)}</p>
                      </div>
                      <div className="mt-4 flex-1">
                        {schedule.length ? <ul className="space-y-1" aria-label={`Weekly Schedule for ${String(c.name)}`}>{schedule.map((slot) => <li key={slot.id} className="flex items-baseline justify-between gap-3 text-[15px]"><span>{slot.day || "Weekly"}</span><span className="tabular-nums font-semibold">{slot.time}</span></li>)}</ul> : <p className="text-[15px] text-slate-500 dark:text-slate-400">Not scheduled</p>}
                      </div>
                      <div className="class-calm-rule mt-4 flex items-center justify-between gap-3 border-t pt-3 text-sm text-slate-500 dark:text-slate-400">
                        <span className="min-w-0 truncate">{students} {students === 1 ? "student" : "students"} · {linkedPlatformLabel(c, data)}</span>
                        <Button variant="ghost" size="sm" className="-mr-2 shrink-0 font-semibold text-sky-800 dark:text-sky-300" onClick={() => openClassDetail(c)}>Open Class Detail</Button>
                      </div>
                    </article>;
                  })}
                </div>
              ) : (
                <EmptyState icon={BookOpen} title="No active Classes" detail="Create a Class to begin managing lessons and attendance." />
              )}
              <div className="mt-7 rounded-2xl border bg-white"><button className="flex w-full items-center justify-between p-4 font-semibold" onClick={()=>setArchivedClassesOpen((open)=>!open)}>Archived Classes ({data.removedClasses.length})<ChevronDown className={`transition ${archivedClassesOpen?"rotate-180":""}`}/></button>{archivedClassesOpen&&<div className="grid gap-3 border-t p-4 md:grid-cols-2">{data.removedClasses.length?data.removedClasses.map((classRow)=><article key={String(classRow.id)} className="rounded-xl border bg-slate-50 p-4"><div className="flex items-start justify-between"><div><strong>{String(classRow.name)}</strong><p className="text-sm text-slate-500">{String(classRow.subject)}</p></div><div className="flex flex-wrap gap-2"><StatusPill value="ARCHIVED"/>{Boolean(classRow.auto_archived)&&<span className="rounded-full bg-blue-100 px-2 py-1 text-xs font-medium text-blue-800">Auto Archived</span>}</div></div><div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={()=>openClassDetail(classRow)}><Eye/> View</Button><Button size="sm" variant="outline" onClick={()=>setRestoreClassTarget(classRow)}><RotateCcw/> Restore Class</Button></div></article>):<p className="text-sm text-slate-500">No archived Classes.</p>}</div>}</div>
            </section>
          )}
          {view === "attendance" && (
            <section>
              {attendanceCards.length ? (
                <div className="stagger grid gap-4 lg:grid-cols-2">
                  {attendanceCards.map((s) => {
                    const status = String(s.display_status ?? s.status);
                    return (
                      <article key={`${status}:${String(s.id)}`} className="lift rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                        <div className="flex justify-between gap-3">
                          <div>
                            <div className="font-semibold">{String(s.class_name)}</div>
                            <p className="mt-1 text-sm text-slate-500">
                              {String(status === "CLOSED" ? attendanceReportType(s.type) : s.type)} · {formatMalaysiaDate(s.lesson_date)} · {String(s.start_time)}–{String(s.end_time)}
                            </p>
                          </div>
                          <StatusPill value={status} />
                        </div>
                        <p className="mt-4 text-sm text-slate-600">{`${String(s.present_count)} of ${String(status === "CLOSED" ? s.total_count : s.roster_count)} present`}</p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          {status === "OPEN" && <Button size="sm" onClick={() => setActiveSession(s)}><Eye /> Continue Attendance</Button>}
                          {status === "CLOSED" && (
                            <Button size="sm" variant="outline" onClick={() => setHistorySession(s)}>
                              <History /> View History
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <EmptyState icon={QrCode} title="No Attendance Sessions" detail="Start QR Attendance for a valid lesson occurrence." />
              )}
            </section>
          )}
          {view === "history" && (
            <section>
              {historyContextClassId&&<Button className="mb-4" variant="outline" onClick={()=>{const row=findClass(historyContextClassId);setHistoryContextClassId(null);if(row)setSelectedClass(row)}}><ChevronLeft/> Back to Class Detail</Button>}
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">Attendance History</h2><p className="mt-1 text-sm text-slate-500">Completed Attendance records. Detailed Attendance Sessions remain available through View.</p></div><AttendanceHistoryControls search={historySearch} classId={historyClassFilter} classes={allClassesForHistory} today={getMalaysiaDefaults().date} week={weekForDate(getMalaysiaDefaults().date)} month={historyMonth} start={historyStartDate} end={historyEndDate} formatRange={formatWeekRange} onSearchChange={setHistorySearch} onClassChange={setHistoryClassFilter} onMonthChange={setHistoryMonth} onRangeChange={(start, end) => { setHistoryStartDate(start); setHistoryEndDate(end); }}/></div>
              <AttendanceHistoryTable rows={visibleHistory} removedRows={visibleRemovedAttendance} isAdmin={user.role === "MAIN_ADMIN"} onView={setHistorySession} onEdit={setClosedAttendanceEdit} onRemove={(ids) => changeAttendance("remove_attendance", ids)} onRestore={(ids) => changeAttendance("restore_attendance", ids)} onRecording={setRecordingSession}/>
            </section>
          )}
          {view === "reports" && <ReportsPanel onRun={()=>setReportResults(true)} onBack={()=>setReportResults(false)} results={reportResults} data={data} reportError={(message)=>showNotice(message,"error")} openLesson={openReportLesson} openHistory={(filters)=>{clearHistoryFilters();if(filters.classId)setHistoryClassFilter(filters.classId);if(filters.teacherId)setHistoryTeacherFilter(filters.teacherId);if(filters.startDate)setHistoryStartDate(filters.startDate);if(filters.endDate)setHistoryEndDate(filters.endDate);setView("history");}} />}
          {view === "recovery" && user.role === "MAIN_ADMIN" && <RecoveryCenter refreshApp={load} />}
        </div>
      </main>
      {dialog && dialog !== "teacher" && <RecordDialog key={dialog === "class" && importClassQueue.length ? `zoom-import-${importClassIndex}` : dialog} kind={dialog} open data={data} calendarConnection={calendarConnection} classPrefill={dialog === "class" ? importClassQueue[importClassIndex] ?? null : null} reviewPosition={importClassIndex + 1} reviewTotal={importClassQueue.length || 1} initialClassId={dialog === "student" ? returnClassId ?? "" : ""} onClose={(saved) => {
        const shouldReturnToClass = dialog === "student" && Boolean(returnClassId);
        if (dialog === "class" && saved && importClassIndex < importClassQueue.length - 1) {
          setImportClassIndex((index) => index + 1);
          return;
        }
        setDialog(null);
        if (dialog === "class") {
          if (!saved && importClassQueue.length) resumeImport.current?.(importClassIndex);
          resumeImport.current = null;
          setImportClassQueue([]);
          setImportClassIndex(0);
        }
        if (shouldReturnToClass) restoreClassContext();
      }} submit={(payload, onStage) => post(payload, true, onStage)} />}
      {dialog === "teacher" && <TeacherAddDialog submit={post} close={() => setDialog(null)} viewTeacher={setSelectedTeacher} editTeacher={setEditTeacher} />}{" "}
      {activeSession && (
        <LiveSession
          key={String(activeSession.id)}
          session={activeSession}
          onProjection={acceptPeerSessionProjection}
          viewHistory={() => { const saved = data.history.find(row => String(row.id) === String(activeSession.id)); if (saved) { setHistorySession(saved);setActiveSession(null); } }}
          post={(payload) => payload.action === "close_session" ? post(payload) : api("/api/app", { method: "POST", body: JSON.stringify(payload) })}
          close={() => {
            setActiveSession(null);
            void load();
            restoreClassContext();
          }}
        />
      )}
      {editSession && <EditSessionDialog session={editSession} data={data} post={post} close={() => { setEditSession(null); restoreClassContext(); }} />} {historySession && <HistoryDetail session={historySession} records={data.historyRecords} edit={()=>{setClosedAttendanceEdit(historySession);setHistorySession(null);}} close={() => { setHistorySession(null); restoreClassContext(); }} />}
      {recordingSession && <RecordingLinkDialog key={String(recordingSession.id)} session={recordingSession} save={post} close={()=>setRecordingSession(null)}/>}
      {closedAttendanceEdit && <EditClosedAttendanceDialog session={closedAttendanceEdit} records={data.historyRecords} save={post} close={()=>{setClosedAttendanceEdit(null);}}/>}

      {editTeacher && (
        <TeacherEditDialog
          teacher={editTeacher}
          submit={async (payload) => {
            await post(payload);
            setSelectedTeacher({
              ...editTeacher,
              english_name: payload.englishName,
              chinese_name: payload.chineseName,
              email: payload.email,
              phone: payload.phone,
            });
          }}
          close={() => setEditTeacher(null)}
        />
      )}{" "}
      {selectedStudent && (
        <StudentDetail
          student={selectedStudent}
          data={data}
          close={() => {
            setSelectedStudent(null);
            restoreClassContext();
          }}
          edit={() => {
            setReturnStudentId(String(selectedStudent.id));
            setEditStudent(selectedStudent);
            setSelectedStudent(null);
          }}
        />
      )}
      {editStudent && (
        <StudentEditDialog
          student={editStudent}
          user={user}
          submit={async (payload) => {
            const result = await post(payload);
            if (returnStudentId) setSelectedStudent({
                ...editStudent,
                english_full_name: payload.englishFullName,
                preferred_name: payload.preferredName,
                phone: payload.phone,
                father_phone: payload.fatherPhone,
                mother_phone: payload.motherPhone,
                school: payload.school,
                level: payload.level,
                notes: payload.notes,
                status: user.role === "MAIN_ADMIN" ? payload.status : editStudent.status,
                classes: user.role === "MAIN_ADMIN" && payload.status === "ARCHIVED" ? "Not enrolled" : editStudent.classes,
                active_enrolment_count: user.role === "MAIN_ADMIN" && payload.status === "ARCHIVED" ? 0 : editStudent.active_enrolment_count,
                ...((result.student as Record<string,unknown>)??{}),
              });
          }}
          close={(saved) => {
            setEditStudent(null);
            if (returnStudentId) {
              if (!saved) setSelectedStudent(findStudent(returnStudentId) ?? editStudent);
              setReturnStudentId(null);
            } else restoreClassContext();
          }}
        />
      )}
      {selectedTeacher && (
        <TeacherDetail
          teacher={selectedTeacher}
          data={data}
          close={() => setSelectedTeacher(null)}
          enterView={() => void enterTeacherView(selectedTeacher)}
          edit={() => {
            setEditTeacher(selectedTeacher);
            setSelectedTeacher(null);
          }}
          copyActivationLink={() => void copyActivationLink(selectedTeacher)}
          resendActivationEmail={() => void resendActivationEmail(selectedTeacher)}
          activationLinkBusy={activationLinkBusy === String(selectedTeacher.id)}
          resetPassword={() => void resetTeacherPassword(selectedTeacher)}
          passwordResetBusy={passwordResetBusy === String(selectedTeacher.id)}
          remove={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "remove" });
            setSelectedTeacher(null);
          }}
          restore={() => {
            setTeacherActionTarget({ teacher: selectedTeacher, action: "restore" });
            setSelectedTeacher(null);
          }}
          openClass={(row) => {
            openClassDetail(row);
            setSelectedTeacher(null);
          }}
        />
      )}
      {selectedClass && (
        <ClassDetail
          onBulk={handleStudentBulk}
          classRow={selectedClass}
          refreshState={classRefresh[String(selectedClass.id)]}
          retryRefresh={() => void refreshReturnedClass(String(selectedClass.id))}
          openQrDownload={() => openQrDownload(String(selectedClass.id))}
          teacherDisplay={teacherDisplay}
          teacherColor={teacherColorFor(selectedClass.teacher_id)}
          data={data}
          post={post}
          refresh={async () => Boolean(await load(++dataVersion.current))}
          close={() => {
            setSelectedClass(null);
            setReturnClassId(null);
          }}
          schedule={() => {
            // Both entry points use the same Schedule Lesson form; Zoom is chosen there as a Zoom Slot Request.
            setReturnClassId(String(selectedClass.id));
            setScheduleLessonTarget({ classRow: selectedClass });
            setSelectedClass(null);
          }}
          scheduleReplacement={(lesson) => {
            setReturnClassId(String(selectedClass.id));
            setScheduleLessonTarget({ classRow: selectedClass, originalLesson: lesson, replacementOnly: true });
            setSelectedClass(null);
          }}
          edit={() => {
            setReturnClassId(String(selectedClass.id));
            setEditClass(selectedClass);
            setSelectedClass(null);
          }}
          remove={() => {
            setReturnClassId(String(selectedClass.id));
            setRemoveClassTarget(selectedClass);
            setSelectedClass(null);
          }}
          permanentDelete={() => {
            setReturnClassId(null);
            setDeleteClassTarget(selectedClass);
            setSelectedClass(null);
          }}
          manage={() => {
            setReturnClassId(String(selectedClass.id));
            setManageClass(selectedClass);
            setSelectedClass(null);
          }}
          openLive={(session) => {
            setReturnClassId(String(selectedClass.id));
            setActiveSession(session);
          }}
          editAttendance={(session) => {
            setReturnClassId(String(selectedClass.id));
            setEditSession(session);
          }}
          viewAllHistory={() => {
            clearHistoryFilters();
            setHistoryClassFilter(String(selectedClass.id));
            setHistoryContextClassId(String(selectedClass.id));
            setView("history");
            setSelectedClass(null);
          }}
          viewHistory={(session) => {
            setReturnClassId(String(selectedClass.id));
            setHistorySession(session);
            setSelectedClass(null);
          }}
          viewStudent={(student) => {
            setReturnClassId(String(selectedClass.id));
            setSelectedStudent(student);
            setSelectedClass(null);
          }}
          editStudent={(student) => {
            setReturnClassId(String(selectedClass.id));
            setReturnStudentId(null);
            setEditStudent(student);
            setSelectedClass(null);
          }}
        />
      )}
      {editClass && (
        <ClassEditDialog
          classRow={editClass}
          data={data}
          submit={async (payload, onStage) => {
            const result = await post(payload, true, onStage);
            if (returnClassId && result.class) setSelectedClass(result.class as Record<string, unknown>);
          }}
          close={(saved) => {
            if (returnClassId) {
              if (!saved) setSelectedClass(findClass(returnClassId) ?? editClass);
              setReturnClassId(null);
            }
            setEditClass(null);
          }}
        />
      )}{" "}
      {teacherActionTarget && (() => {
        const teacher = teacherActionTarget.teacher;
        const restoring = teacherActionTarget.action === "restore";
        const assigned = data.classes.filter((row) => row.teacher_id === teacher.id);
        return <ConfirmationDialog
          title={restoring ? "Restore Teacher?" : "Remove Teacher?"}
          description={restoring
            ? <><strong>{String(teacher.english_name)}</strong><br />A new activation link will be created.</>
            : assigned.length
              ? <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. Assigned Classes will become Unassigned.</>
              : <><strong>{String(teacher.english_name)}</strong><br />Login will be disabled. This Teacher can be restored later.</>}
          confirmLabel={restoring ? "Restore" : "Remove"}
          workingLabel={restoring ? "Restoring…" : "Removing…"}
          icon={restoring ? RotateCcw : Archive}
          tone={restoring ? "success" : "warning"}
          onConfirm={() => restoring ? restoreTeacher(teacher) : removeTeacher(teacher)}
          close={() => setTeacherActionTarget(null)}
        />;
      })()}
      {deleteStudentTarget && <PermanentDeleteStudentDialog student={deleteStudentTarget} submit={post} close={() => setDeleteStudentTarget(null)} />}
      {restoreStudentTarget && <ConfirmationDialog title="Restore Student?" description={<><strong>{String(restoreStudentTarget.english_full_name)}</strong><br />Returns to active Students; enrolments are not restored.</>} confirmLabel="Restore" workingLabel="Restoring…" icon={RotateCcw} tone="success" onConfirm={()=>post({action:"archive_student",studentId:restoreStudentTarget.id,status:"ACTIVE"}).then(()=>undefined)} close={()=>setRestoreStudentTarget(null)}/>}
      {archiveStudentTarget && <ConfirmationDialog title="Archive Student?" description={<><strong>{String(archiveStudentTarget.english_full_name)}</strong><br />Attendance History is kept; active enrolments end.</>} confirmLabel="Archive" workingLabel="Archiving…" icon={Archive} tone="warning" onConfirm={()=>post({action:"archive_student",studentId:archiveStudentTarget.id}).then(()=>undefined)} close={()=>setArchiveStudentTarget(null)}/>}

      {deleteTeacherTarget && <PermanentDeleteTeacherDialog key={String(deleteTeacherTarget.id)} teacher={deleteTeacherTarget} submit={post} close={() => setDeleteTeacherTarget(null)} />}
      {removeClassTarget && <RemoveClassDialog classRow={removeClassTarget} submit={post} close={(removed) => {
        const returnId = returnClassId;
        setRemoveClassTarget(null);
        setReturnClassId(null);
        if (returnId) setSelectedClass(removed ? { ...removeClassTarget, status: "ARCHIVED" } : findClass(returnId) ?? removeClassTarget);
      }} />}
      {restoreClassTarget && <RestoreClassDialog classRow={restoreClassTarget} submit={post} close={() => setRestoreClassTarget(null)} />}
      {deleteClassTarget && <PermanentDeleteClassDialog classRow={deleteClassTarget} submit={post} close={() => setDeleteClassTarget(null)} />}
      {manageClass && <ManageEnrolmentDialog onBulk={handleStudentBulk} classRow={manageClass} data={data} post={post} addStudent={() => {
        setManageClass(null);
        setDialog("student");
      }} close={() => {
        setManageClass(null);
        restoreClassContext();
      }} />} {scheduleLessonTarget && <ScheduleLessonDialog classRow={scheduleLessonTarget.classRow} data={data} submit={post} originalLesson={scheduleLessonTarget.originalLesson} replacementOnly={scheduleLessonTarget.replacementOnly}
        canRequestZoom={user.role === "MAIN_ADMIN" || Boolean(user.zoomSchedulingEnabled)}
        requestZoomSlot={(handoff) => {
          const classId = String(scheduleLessonTarget.classRow.id);
          const timing = { teacherId: handoff.teacherId, lessonDate: handoff.lessonDate, startTime: handoff.startTime, endTime: handoff.endTime, calendarSyncEnabled: handoff.calendarSyncEnabled };
          // Existing Request Zoom Slot interface: account choice, occupancy checks, Submit Request and Main Admin approval.
          setZoomContext(handoff.type === "REPLACEMENT" && handoff.originalLesson
            ? { ...zoomReplacementContext(handoff.originalLesson, data.slotProviderMappings, ""), ...timing }
            : { classId, type: "EXTRA", ...timing });
          setScheduleLessonTarget(null);
          setReturnClassId(null);
          setView("zoom");
        }}
        close={() => {
        setScheduleLessonTarget(null);
        restoreClassContext();
      }} />}
      {weekPickerOpen && <WeekPickerDialog currentStart={dashboardWeekStart} select={(weekStart) => { setDashboardWeekStart(weekStart); setWeekPickerOpen(false); }} close={() => setWeekPickerOpen(false)} />}
    </div>
  );
}
