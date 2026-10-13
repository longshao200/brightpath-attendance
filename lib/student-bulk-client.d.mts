export type BulkMode = 'enrol'|'remove'|'archive'|'permanent';
export type BulkResult = {studentId:string;status:'SUCCEEDED'|'FAILED'|'UNCONFIRMED'|'SUPERSEDED';reason:string};
export type BulkRun = {accountId:string;scope:string;mode:BulkMode;startedAt?:string;diagnosticOriginalRun?:BulkRun;journalHistory?:boolean;legacyJournal?:Record<string,unknown>;studentNames?:Record<string,string>;receiptVersion?:number;runId?:string;targetStudentIds?:string[];notifiedStudentIds?:string[];classId:string;total:number;batches:{operationId:string;studentIds:string[];state:string;results:BulkResult[];notifiedStudentIds?:string[];receiptVersion?:number;supersession?:{operationId:string;accountId:string;receiptCreatedAt:string;coveredStudentIds:string[]};verificationBlocked?:{code:string;reason:string};verificationRounds?:number;verificationAttempts?:Record<string,unknown>[]}[]};
export const STUDENT_BULK_PENDING_KEY:string;
export function newStudentBulkRun(accountId:string,scope:string,mode:BulkMode,ids:string[],classId?:string):BulkRun;
export function retryStudentBulk(run:BulkRun):BulkRun;
export function boundedStudentRequest(request:(path:string,init?:RequestInit)=>Promise<Record<string,unknown>>,payload:Record<string,unknown>,timeoutMs?:number):Promise<Record<string,unknown>>;
export function runStudentBulk(request:(path:string,init?:RequestInit)=>Promise<Record<string,unknown>>,run:BulkRun,options?:{storage?:Storage;onProgress?:(progress:{completed:number;total:number;results:BulkResult[]})=>void;onConfirmed?:(result:Record<string,unknown>,payload:Record<string,unknown>)=>void;checkOnly?:boolean;timeoutMs?:number;background?:boolean;backgroundDelay?:number;automatic?:boolean;active?:()=>boolean;onSettled?:(outcome:{run:BulkRun;results:BulkResult[];complete:boolean})=>void}):Promise<{run:BulkRun;results:BulkResult[];complete:boolean}>;
export function applyStudentBatch<T>(data:T,result:Record<string,unknown>,payload:Record<string,unknown>):T;

export function savedStudentBulkRun(storage:Storage,accountId:string,scope:string):BulkRun|null;
export function studentBulkAuthorityRequest(request:(path:string,init?:RequestInit)=>Promise<Record<string,unknown>>,version:()=>number):(path:string,init?:RequestInit)=>Promise<Record<string,unknown>>;

export function savedPermanentRemovalRun(storage:Storage,accountId:string):BulkRun|null;
export function studentBulkDisplayName(run:BulkRun|null,studentId:string,students?:Record<string,unknown>[]):string;

export const STUDENT_REMOVAL_DIAGNOSIS_KEY:string;
export function studentBulkRunResults(run:BulkRun):BulkResult[];

export function savedPermanentRemovalRuns(storage:Storage,accountId:string):BulkRun[];
export function savedStudentBulkHistory(storage:Storage,accountId:string,scope?:string):BulkRun[];
export function studentBulkVerificationBlocked(run:BulkRun|null):boolean;

export function assertStudentRemovalUnreserved(storage:Storage,accountId:string,studentIds:string[]):void;
