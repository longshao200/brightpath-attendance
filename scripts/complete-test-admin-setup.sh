#!/usr/bin/env bash
# Run only in a trusted interactive terminal with Test database connectivity.
set +x
set -euo pipefail
if [[ ! -t 0 ]]; then
  echo 'TEST_ADMIN_SETUP_BLOCKED: an interactive masked-input terminal is required.' >&2
  exit 1
fi
trap 'unset CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD TEST_INITIAL_ADMIN_PASSWORD task_admin_confirmation' EXIT
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  IFS= read -r -s -p 'Test-scoped Cloudflare API token: ' CLOUDFLARE_API_TOKEN
  printf '\n'
fi
if [[ -z "${TEST_SIGNING_KEY_INSTALL_DATABASE_URL:-}${TEST_DATABASE_URL:-}${TEST_BOOTSTRAP_PASSWORD:-}${SUPABASE_DB_PASSWORD:-}" ]]; then
  IFS= read -r -s -p 'Test Supabase setup-operator database password: ' TEST_BOOTSTRAP_PASSWORD
  printf '\n'
fi
if [[ -z "${TEST_INITIAL_ADMIN_PASSWORD:-}" ]]; then
  IFS= read -r -s -p 'Independent TEST ADMIN password (8+ characters): ' TEST_INITIAL_ADMIN_PASSWORD
  printf '\n'
  IFS= read -r -s -p 'Confirm TEST ADMIN password: ' task_admin_confirmation
  printf '\n'
else
  task_admin_confirmation="$TEST_INITIAL_ADMIN_PASSWORD"
fi
if [[ ${#TEST_INITIAL_ADMIN_PASSWORD} -lt 8 || "$TEST_INITIAL_ADMIN_PASSWORD" != "$task_admin_confirmation" ]]; then
  echo 'TEST_ADMIN_SETUP_BLOCKED: password length or confirmation mismatch.' >&2
  exit 1
fi
export CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD TEST_INITIAL_ADMIN_PASSWORD
export ENVIRONMENT=test
export CLOUDFLARE_ACCOUNT_ID=0b2ea2ac2d92ca178fc2552f519af3ca
task_script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "${task_script_dir}/complete-test-admin-setup.mjs" --apply
