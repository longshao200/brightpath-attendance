export const STUDENT_REMOVAL_PENDING_KEY: string;
export class StudentRemovalUnconfirmedError extends Error { unconfirmed: boolean; }
export function resolveStudentRemoval(request: (path: string, init?: RequestInit) => Promise<Record<string, unknown>>, payload: Record<string, unknown>, options?: { checkOnly?: boolean; timeoutMs?: number; statusTimeoutMs?: number; onAttempt?:(attempt:Record<string,unknown>)=>void }): Promise<Record<string, unknown>>;
export function applyStudentBulkRemoval<T>(data: T, result: Record<string, unknown>): T;
