export function zoomRestoreFailureReason(error) {
  if (error?.zoomCode === 3001 || error?.status === 404) return 'ORIGINAL_MEETING_MISSING';
  if ([401,403].includes(error?.status) || [124,200,4711].includes(error?.zoomCode)) return 'PROVIDER_PERMISSION_REQUIRED';
  if (error?.status === 504 || error?.name === 'AbortError') return 'PROVIDER_TIMEOUT';
  if (error?.message === 'zoom_not_configured') return 'PROVIDER_NOT_CONFIGURED';
  return 'RESTORE_VERIFICATION_FAILED';
}
export function classRestoreFailureMessage(failures, state = 'archived') {
  const instructions = {
    ORIGINAL_MEETING_MISSING: 'The original Zoom meeting was not found. Recover it in the original Zoom account or contact Zoom Support, then retry Restore.',
    PROVIDER_PERMISSION_REQUIRED: 'Zoom permission is missing. Ask the Main Admin to check the original account credentials and meeting read permissions, then retry Restore.',
    PROVIDER_TIMEOUT: 'Zoom verification timed out. Retry Restore when Zoom is reachable.',
    PROVIDER_NOT_CONFIGURED: 'The original Zoom account is not configured. Ask the Main Admin to restore its configuration, then retry Restore.',
    FUTURE_OCCURRENCES_NOT_RECOVERED: 'Original Zoom occurrences are not recovered. Recover them in Zoom or contact Zoom Support, then retry Restore.',
    ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS: 'The original Zoom mapping is missing or ambiguous. Ask the Main Admin to check this Class’s saved slot mappings.',
    ORIGINAL_MAPPING_INVALID: 'The original Zoom mapping is invalid. Ask the Main Admin to check this Class’s saved slot mappings.',
    ORIGINAL_MAPPING_CHANGED: 'The saved Zoom identity has changed. Ask the Main Admin to check the original account and meeting mapping.',
    ORIGINAL_PROVIDER_IDENTITY_MISMATCH: 'Zoom returned a different meeting or host. Ask the Main Admin to verify the original account and meeting identity.',
    RESTORE_VERIFICATION_FAILED: 'Zoom could not be verified temporarily. Retry Restore; if it persists, ask the Main Admin to check Zoom service availability.',
  };
  return `The Class remains ${state}. ${[...new Set(failures.map(f => `${f.providerAccountKey === 'ZOOM_ACCOUNT_2' ? 'Zoom Account 2' : f.providerAccountKey === 'ZOOM_ACCOUNT_1' ? 'Zoom Account 1' : 'Zoom'}: ${instructions[f.reason] ?? instructions.RESTORE_VERIFICATION_FAILED}`))].join(' ')}`;
}
