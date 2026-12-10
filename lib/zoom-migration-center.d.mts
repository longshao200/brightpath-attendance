type Row = Record<string, unknown>;

export declare const ZOOM_MIGRATION_CENTER_SOURCE: "ZOOM_ACCOUNT_2";
export declare const ZOOM_MIGRATION_CENTER_TARGET: "ZOOM_ACCOUNT_4";
export declare const ZOOM_MIGRATION_COPIED: readonly string[];
export declare const ZOOM_MIGRATION_NOT_COPIED: readonly string[];

export type ZoomMigrationCenterState = "ELIGIBLE" | "IN_PROGRESS" | "COMPLETED" | "NEEDS_REVIEW";
export type ZoomMigrationCenterMeeting = { fromMeetingId: string; slotIds: string[]; status: "ELIGIBLE" | "IN_PROGRESS" | "NEEDS_REVIEW"; reasons: string[]; migrationId: string; phase: string | null; newMeetingId: string | null };
export type ZoomMigrationCenterCompleted = { migrationId: string; fromMeetingId: string; newMeetingId: string; committedAt: string | null; oldMeetingRetained: boolean; revertedAt: string | null; activeOnTarget: boolean };
export type ZoomMigrationCenterClass = {
  classId: string; className: string | null; subject: string | null; classStatus: string | null;
  state: ZoomMigrationCenterState; action: "MIGRATE" | "RESUME" | null; reasons: string[];
  meetings: ZoomMigrationCenterMeeting[]; completed: ZoomMigrationCenterCompleted[]; liveBookings: number;
};
export type ZoomMigrationCenter = {
  sourceAccount: string; targetAccount: string; sourceLabel: string; targetLabel: string; today: string;
  summary: { eligible: number; inProgress: number; completed: number; needsReview: number };
  classes: ZoomMigrationCenterClass[];
  retained: { orphanSlotPointers: number; liveBookings: number; historicalBookings: number };
  copied: readonly string[]; notCopied: readonly string[];
};

export declare function zoomMigrationCenter(input: { today: string; classes?: Row[]; mappings?: Row[]; slotPointers?: Row[]; bookings?: Row[]; receipts?: Row[] }): ZoomMigrationCenter;

type PlannedReceipt = { id: string; state: Row & { slotIds: string[]; fromMeetingId: string; fromHostId?: string }; before?: Row };
export type ZoomMigrationCenterStartPlan = {
  error?: { status: number; message: string };
  row?: ZoomMigrationCenterClass;
  completed?: boolean;
  inserts?: PlannedReceipt[];
  updates?: PlannedReceipt[];
  pointerSlotIds?: string[];
  guards?: { fromMeetingId: string; fromHostId?: string }[];
  migrationIds?: string[];
};

export declare function planZoomMigrationCenterStart(input: {
  center: ZoomMigrationCenter; classId: string; actorId: string;
  previousSlots: Row[]; mappings: Row[]; receipts: { id: string; state: Row }[]; operationId?: () => string;
}): ZoomMigrationCenterStartPlan;
