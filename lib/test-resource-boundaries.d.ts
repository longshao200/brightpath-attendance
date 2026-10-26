export const TEST_RESOURCES: Readonly<{ project: string; host: string; hyperdrive: string; bucket: string; role: string }>;
export function validateTestIntegrationConfiguration(runtime: Record<string, unknown>, reviewed: unknown): void;
export function assertTestDatabaseIdentity(identity: Record<string, unknown>): void;
export function assertTestBackupKey(key: string): void;
export function assertTestRestore(point: Record<string, unknown>, destination: string, manifest?: Record<string, unknown>, payload?: { sourceEnvironment?: unknown }): void;
export function testBackupBucket(bucket: import('./system-recovery').RecoveryBucket, bucketName: string | undefined): import('./system-recovery').RecoveryBucket;
