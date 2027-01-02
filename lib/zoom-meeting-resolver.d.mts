type MatchPolicy = 'strict' | 'reference' | 'sync' | 'replacement' | 'detail' | 'schedule';
export function meetingReferenceSql(reference: string, meeting: string, slot: string): string;
export function slotMeetingMatchSql(slot: string, policy?: MatchPolicy, mapping?: string): string;
export function slotMeetingJoinSql(slot: string, policy?: 'strict' | 'detail' | 'schedule' | 'replacement'): string;
export function classSlotMeetingsSql(selected: boolean): string;
export function indexSlotMeetings<T extends Record<string, unknown>>(rows: T[]): Map<string, T[]>;
export function replacementSourceJoinSql(): string;
