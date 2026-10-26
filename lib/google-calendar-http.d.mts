export class GoogleRequestError extends Error {
  readonly status: number;
  readonly reason: string | null;
  constructor(status:number,reason?:string|null);
}
export function safeGoogleJson(url:string,init?:RequestInit,timeoutMs?:number,transport?:(url:string,init?:RequestInit)=>Promise<Response>):Promise<Record<string,unknown>>;
export function optionalGoogleJson(url:string,init?:RequestInit):Promise<Record<string,unknown>|null>;
