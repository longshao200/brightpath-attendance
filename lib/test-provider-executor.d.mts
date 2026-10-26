export type ReviewedTestProviderPolicy = {
  environment: 'test'; project: string; bucket: string; origin: string;
  teacherOrigin: string; productionOrigin: string; zoomAccount: string; zoomHost: string; zoomClient: string;
  googleClient: string; googleSubject: string; googleCalendar: string; sender: string;
  recipients: string[]; automaticCron: false; protectedIdentities: Record<string, string[]>;
  secondZoomAccount?: {account:string;host:string;client:string};
};
export function createTestProviderExecutor(runtime: Record<string, unknown>, policy: ReviewedTestProviderPolicy, transport?: typeof fetch): Record<'zoom' | 'zoomToken' | 'google' | 'email', (url: string, init?: RequestInit) => Promise<Response>>;
