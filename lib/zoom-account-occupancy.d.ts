export function strictZoomOverlap(startA: unknown, endA: unknown, startB: unknown, endB: unknown): boolean;
export function zoomAccountAvailability(items: Array<Record<string, unknown>>, interval: { date: string; start: string; end: string }, accounts?: ReadonlyArray<{ key: string; label: string }>): { states: Array<{ key: string; label: string; busy: boolean; conflicts: Array<Record<string, unknown>> }>; occupied: number; available: number; full: boolean; capacity: number };
export function withZoomAccountLabel(row: Record<string, unknown>): Record<string, unknown>;
