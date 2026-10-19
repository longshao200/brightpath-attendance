export function reconcileLessonRequest(intent: Record<string, unknown>, fetcher?: typeof fetch, pause?: (ms: number) => Promise<void>): Promise<Record<string, unknown>>;
