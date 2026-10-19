export type TeacherUpdateEvent = { type: "invalidate" | "health"; scopes?: ("app" | "attendance" | "zoom")[]; reason?: string; status?: string; committedAt?: number; receivedAt?: number; cursorChanged?: boolean; signal?: AbortSignal };
export function subscribeTeacherUpdates(callback: (event: TeacherUpdateEvent) => void): () => void;
export function beginUpdateMutation(path: string, init?: RequestInit): { id: string; done(): void } | null;
export function createUpdateRefresh(read: (scopes: string[], event: TeacherUpdateEvent | null) => Promise<unknown>, options?: { invalidate?: () => void; onError?: (error: unknown) => void; delayMs?: number }): { request(event: TeacherUpdateEvent): void; dispose(): void };

export function isPassiveUpdate(event: TeacherUpdateEvent | null | undefined): boolean;
