export function completeSavedClassZoomSync(saved: Record<string, unknown>, request: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>>;
export function classSaveNotice(result: Record<string, unknown>): string;
export function zoomSyncNotice(result: Record<string, unknown>): string;
export function reconcileSavedClassRefresh(saved: Record<string, unknown>, classRow: Record<string, unknown> | undefined): Record<string, unknown>;
