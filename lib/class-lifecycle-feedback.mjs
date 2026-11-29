import { isZoomProviderAccountKey, zoomProviderAccountLabel } from "./zoom-provider-accounts.mjs";
export function zoomRestoreFailureReason(error) {
  if (error?.zoomCode === 3001 || error?.status === 404) return 'ORIGINAL_MEETING_MISSING';
  if ([401,403].includes(error?.status) || [124,200,4711].includes(error?.zoomCode)) return 'PROVIDER_PERMISSION_REQUIRED';
  if (error?.status === 504 || error?.name === 'AbortError') return 'PROVIDER_TIMEOUT';
  if (error?.message === 'zoom_not_configured') return 'PROVIDER_NOT_CONFIGURED';
  return 'RESTORE_VERIFICATION_FAILED';
}
export function classRestoreFailureMessage(failures, state = 'archived') {
  const instructions = {
    ORIGINAL_MEETING_MISSING: 'The original Zoom resource could not be confirmed. Ask the Main Admin to check its account and saved mapping before retrying Restore.',
    SAVED_HOST_UNAVAILABLE: 'The saved Zoom host is unavailable in this account. Ask the Main Admin to check the saved host and account before retrying Restore.',
    RESTORE_CREATION_FAILED: 'Creating or verifying a new Zoom meeting did not finish. Retry Restore safely; no additional meeting is created while its outcome is uncertain.',
    PROVIDER_PERMISSION_REQUIRED: 'Zoom permission is missing. Ask the Main Admin to check the original account credentials and meeting read permissions, then retry Restore.',
    PROVIDER_TIMEOUT: 'Zoom verification timed out. Retry Restore when Zoom is reachable.',
    PROVIDER_NOT_CONFIGURED: 'The original Zoom account is not configured. Ask the Main Admin to restore its configuration, then retry Restore.',
    FUTURE_OCCURRENCES_NOT_RECOVERED: 'The original Zoom series has an incomplete or conflicting future schedule. Ask the Main Admin to check it before retrying Restore; active meetings will not be duplicated.',
    ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS: 'The original Zoom mapping is missing or ambiguous. Ask the Main Admin to check this Class’s saved slot mappings.',
    ORIGINAL_MAPPING_INVALID: 'The original Zoom mapping is invalid. Ask the Main Admin to check this Class’s saved slot mappings.',
    ORIGINAL_MAPPING_CHANGED: 'The saved Zoom identity has changed. Ask the Main Admin to check the original account and meeting mapping.',
    ORIGINAL_PROVIDER_IDENTITY_MISMATCH: 'Zoom returned a different meeting or host. Ask the Main Admin to verify the original account and meeting identity.',
    RESTORE_VERIFICATION_FAILED: 'Zoom could not be verified temporarily. Retry Restore; if it persists, ask the Main Admin to check Zoom service availability.',
  };
  return `The Class remains ${state}. ${[...new Set(failures.map(f => `${isZoomProviderAccountKey(f.providerAccountKey) ? zoomProviderAccountLabel(f.providerAccountKey) : 'Zoom'}: ${instructions[f.reason] ?? instructions.RESTORE_VERIFICATION_FAILED}`))].join(' ')}`;
}
