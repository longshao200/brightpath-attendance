export function renderTestStatement(sql:string,values:unknown[]):string;
export function signTestStatement(sql:string,values:unknown[],transaction:string,key:string,now?:number):Promise<{payload:string;signature:string;returnsRows:boolean}>;
