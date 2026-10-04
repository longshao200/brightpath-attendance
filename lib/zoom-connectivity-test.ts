import {
  createZoomMeeting,
  deleteZoomMeeting,
  getZoomAccessTokenResult,
  getZoomMeeting,
  listZoomUsers,
  updateZoomMeeting,
  ZoomApiError,
  type ZoomMeeting,
  type ZoomUser,
  ZOOM_ACCOUNT_1,
} from "@/lib/zoom-api";

const TEST_TOPIC = "[BRIGHTPATH TEST] Zoom API Connectivity";
const UPDATED_TEST_TOPIC = `${TEST_TOPIC} - Updated`;

type StageResult = { status: "PASS"; httpStatus: number };

export type ZoomConnectivityResult = {
  oauth: StageResult;
  users: StageResult;
  selectedHost: Pick<ZoomUser, "id" | "display_name" | "first_name" | "last_name" | "email" | "type">;
  create: StageResult & Pick<ZoomMeeting, "id" | "topic" | "start_time" | "duration" | "join_url" | "host_id">;
  read: StageResult;
  update: StageResult;
  readAfterUpdate: StageResult;
  delete: StageResult;
  readAfterDelete: StageResult;
};

export class ZoomConnectivityCleanupError extends Error {
  constructor(
    readonly meetingId: number,
    readonly providerStatus: number | null,
    readonly providerCode: number | null,
  ) {
    super("zoom_connectivity_cleanup_failed");
    this.name = "ZoomConnectivityCleanupError";
  }
}

function sameInstant(actual: string, expected: string) {
  return Number.isFinite(Date.parse(actual)) && Date.parse(actual) === Date.parse(expected);
}

function assertMeeting(
  meeting: ZoomMeeting,
  expected: { topic: string; startTime: string; hostId: string },
) {
  if (
    meeting.topic !== expected.topic
    || !sameInstant(meeting.start_time, expected.startTime)
    || meeting.host_id !== expected.hostId
  ) throw new Error("zoom_meeting_verification_failed");
}

function selectHost(users: ZoomUser[]) {
  const valid = users.filter((user) => typeof user.id === "string" && user.id.length > 0);
  // Prefer a licensed/on-prem host, while still allowing a Basic user to prove connectivity.
  return valid.find((user) => typeof user.type === "number" && user.type > 1) ?? valid[0];
}

/**
 * Runs one isolated Zoom CRUD probe. The caller must enforce staging and Main Admin access.
 * If any post-create stage fails, cleanup still targets only the returned meeting ID.
 */
export async function runZoomConnectivityTest(): Promise<ZoomConnectivityResult> {
  const oauth = await getZoomAccessTokenResult(ZOOM_ACCOUNT_1);
  const token = oauth.token;
  const listed = await listZoomUsers(ZOOM_ACCOUNT_1, token);
  const host = selectHost(listed.data.users);
  if (!host) throw new Error("zoom_no_active_host");

  const startTime = new Date(Date.now() + 15 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  let meetingId: number | null = null;
  let deleted = false;

  try {
    const created = await createZoomMeeting(ZOOM_ACCOUNT_1, token, host.id, {
      topic: TEST_TOPIC,
      startTime,
      duration: 15,
      timezone: "UTC",
    });
    meetingId = created.data.id;
    assertMeeting(created.data, { topic: TEST_TOPIC, startTime, hostId: host.id });

    const read = await getZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId);
    assertMeeting(read.data, { topic: TEST_TOPIC, startTime, hostId: host.id });

    const updated = await updateZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId, { topic: UPDATED_TEST_TOPIC });
    const readAfterUpdate = await getZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId);
    assertMeeting(readAfterUpdate.data, { topic: UPDATED_TEST_TOPIC, startTime, hostId: host.id });

    const removed = await deleteZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId);
    deleted = true;

    let readAfterDeleteStatus: number;
    try {
      await getZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId);
      throw new Error("zoom_deleted_meeting_still_available");
    } catch (error) {
      if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) throw error;
      readAfterDeleteStatus = error.status;
    }

    return {
      oauth: { status: "PASS", httpStatus: oauth.status },
      users: { status: "PASS", httpStatus: listed.status },
      selectedHost: {
        id: host.id,
        display_name: host.display_name,
        first_name: host.first_name,
        last_name: host.last_name,
        email: host.email,
        type: host.type,
      },
      create: {
        status: "PASS",
        httpStatus: created.status,
        id: created.data.id,
        topic: created.data.topic,
        start_time: created.data.start_time,
        duration: created.data.duration,
        join_url: created.data.join_url,
        host_id: created.data.host_id,
      },
      read: { status: "PASS", httpStatus: read.status },
      update: { status: "PASS", httpStatus: updated.status },
      readAfterUpdate: { status: "PASS", httpStatus: readAfterUpdate.status },
      delete: { status: "PASS", httpStatus: removed.status },
      readAfterDelete: { status: "PASS", httpStatus: readAfterDeleteStatus },
    };
  } catch (error) {
    if (meetingId !== null && !deleted) {
      try {
        await deleteZoomMeeting(ZOOM_ACCOUNT_1, token, meetingId);
      } catch (cleanupError) {
        throw new ZoomConnectivityCleanupError(
          meetingId,
          cleanupError instanceof ZoomApiError ? cleanupError.status : null,
          cleanupError instanceof ZoomApiError ? cleanupError.zoomCode : null,
        );
      }
    }
    throw error;
  }
}
