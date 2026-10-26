import type { ApplicationDatabase } from './database';
import type { AppUser } from './server-auth';
export function executeTestManualJob(db: ApplicationDatabase, actor: AppUser, input: {name:string;key:string}, run:()=>Promise<unknown>): Promise<unknown>;
