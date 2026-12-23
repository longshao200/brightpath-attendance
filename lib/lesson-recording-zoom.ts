import { getZoomAccessToken, getZoomMeetingRecording, listPastMeetingInstances, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { restoredZoomLessonProjection } from "@/lib/zoom-restore-provider";
import { findLessonZoomMeeting, runLessonRecordingChecks, type RecordingDb, type RecordingDeps, type ZoomErrorKind } from "@/lib/lesson-recordings";

// Connects the recording checks to the real Zoom accounts. Read-only: it never
// creates, changes or deletes a Zoom meeting or recording.

export function classifyZoomRecordingError(error: unknown): ZoomErrorKind {
  if (!(error instanceof ZoomApiError)) return "RETRY";
  // 3301: no recording for this meeting yet. 3001: meeting not found.
  if (error.status === 404 || error.zoomCode === 3301 || error.zoomCode === 3001) return "MISSING";
  // Missing scope, revoked app or a host outside this account.
  if (error.status === 401 || error.status === 403 || error.zoomCode === 4711 || error.zoomCode === 124) return "NO_ACCESS";
  return "RETRY";
}

export function zoomRecordingDeps(db: RecordingDb): RecordingDeps {
  const token = (account: string) => getZoomAccessToken(account as ZoomProviderAccountKey);
  return {
    resolveMeeting: lesson => findLessonZoomMeeting(db, lesson, rows => restoredZoomLessonProjection(rows)),
    listInstances: async meeting => listPastMeetingInstances(meeting.account as ZoomProviderAccountKey, await token(meeting.account), meeting.meetingId),
    getRecording: async (meeting, id) => getZoomMeetingRecording(meeting.account as ZoomProviderAccountKey, await token(meeting.account), id),
    classifyError: classifyZoomRecordingError,
  };
}

export function runZoomRecordingChecks(db: RecordingDb, nowMs = Date.now()) {
  return runLessonRecordingChecks(db, zoomRecordingDeps(db), nowMs);
}
