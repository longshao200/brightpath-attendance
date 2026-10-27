import { TEST_RESOURCES } from './test-resource-boundaries.mjs';

// Reviewed basic-website release. Provider enablement requires a separate source review.
export const TEST_WEBSITE_ORIGIN = 'https://brightpath-attendance-test.shaolongho22214.workers.dev';
export function assertTestWebsiteRuntime(runtime, origin) {
  const reject = () => { throw new Error('TEST_SANDBOX_NOT_VERIFIED'); };
  if (runtime.ENVIRONMENT !== 'test' || origin !== TEST_WEBSITE_ORIGIN
    || runtime.TEST_WEBSITE_ORIGIN !== TEST_WEBSITE_ORIGIN
    || runtime.BRIGHTPATH_DATABASE !== 'postgres' || runtime.DB
    || runtime.TEST_SUPABASE_PROJECT_REF !== TEST_RESOURCES.project
    || runtime.TEST_HYPERDRIVE_ID !== TEST_RESOURCES.hyperdrive
    || runtime.TEST_BACKUP_BUCKET_NAME !== TEST_RESOURCES.bucket
    || !/^[a-f0-9]{40}$/.test(runtime.APPLICATION_VERSION ?? '')
    || !/^[a-f0-9]{64}$/.test(runtime.TEST_RUNTIME_SQL_SIGNING_KEY ?? '')
    || typeof runtime.SYSTEM_BACKUPS?.get !== 'function' || typeof runtime.SYSTEM_BACKUPS?.put !== 'function'
    || typeof runtime.ASSETS?.fetch !== 'function' || typeof runtime.TEACHER_UPDATES?.getByName !== 'function') reject();
  if (Object.keys(runtime).some(name => /^(ZOOM_|GOOGLE_|RESEND_|TEST_ZOOM_|TEST_GOOGLE_|TEST_RESEND_|DATABASE_URL$|STAGING_|PRODUCTION_|WEBHOOK_|APP_BASE_URL$|NOTIFICATION_|PASSWORD_RESET_)/.test(name))) reject();
  let connection;
  try { connection = new URL(runtime.HYPERDRIVE?.connectionString); } catch { reject(); }
  if (!['postgres:', 'postgresql:'].includes(connection.protocol)
    || decodeURIComponent(connection.username) !== TEST_RESOURCES.role
    || connection.pathname !== '/postgres' || !connection.password || connection.search || connection.hash) reject();
}

export function testWebsiteProviderRoute(path) {
  return /^\/api\/(zoom(?:-|\/|$)|google-calendar(?:\/|$))/.test(path)
    || /^\/api\/auth\/(forgot-password|reset-teacher|reset-password|activate|account-recovery|recover-admin)$/.test(path);
}
