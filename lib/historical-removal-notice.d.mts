import type {BulkRun} from './student-bulk-client.mjs';
export const HISTORICAL_REMOVAL_DISMISSAL_KEY:string;
export function historicalRemovalNoticeDismissed(storage:Storage|undefined,run:BulkRun,memory?:Record<string,string>):boolean;
export function dismissHistoricalRemovalNotice(storage:Storage|undefined,run:BulkRun):Record<string,string>;
