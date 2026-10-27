#!/usr/bin/env bash
# Interactive operator only. No initialization or application deployment.
set +x
set -euo pipefail
[[ -t 0 && ( $# -eq 1 || ( $# -eq 2 && "$2" == --check-upload ) ) ]] || { echo 'TEST_PRIVATE_PROOF_BLOCKED: interactive terminal and dependency checkout required.' >&2; exit 1; }
trap 'unset CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD' EXIT
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  IFS= read -r -s -p 'Existing Test-scoped Cloudflare token: ' CLOUDFLARE_API_TOKEN
  printf '\n'
fi
if [[ "${2:-}" != --check-upload && -z "${TEST_SIGNING_KEY_INSTALL_DATABASE_URL:-}${TEST_DATABASE_URL:-}${TEST_BOOTSTRAP_PASSWORD:-}${SUPABASE_DB_PASSWORD:-}" ]]; then
  IFS= read -r -s -p 'Existing Test setup-operator database password: ' TEST_BOOTSTRAP_PASSWORD
  printf '\n'
fi
export CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD
export ENVIRONMENT=test
export CLOUDFLARE_ACCOUNT_ID=0b2ea2ac2d92ca178fc2552f519af3ca
task_script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
task_proof_args=()
if [[ "${2:-}" == --check-upload ]]; then task_proof_args=(--check-upload); fi
node "$task_script_dir/run-test-private-proof.mjs" "$task_script_dir/.." "$1" "${task_proof_args[@]}"
