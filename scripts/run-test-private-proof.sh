#!/usr/bin/env bash
# Interactive operator only. No initialization or application deployment.
set +x
set -euo pipefail
[[ -t 0 && ( $# -eq 3 || ( $# -eq 4 && ( "$4" == --check-upload || "$4" == --check-telemetry ) ) ) && "$2" =~ ^[a-f0-9]{40}$ && "$3" =~ ^[1-9][0-9]*$ ]] || { echo 'TEST_PRIVATE_PROOF_BLOCKED: interactive terminal, dependency checkout, exact release SHA and merged PR required.' >&2; exit 1; }
trap 'unset CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD GITHUB_TOKEN' EXIT
if [[ -z "${GITHUB_TOKEN:-}" ]] && command -v gh >/dev/null 2>&1; then
  GITHUB_TOKEN="$(gh auth token --hostname github.com 2>/dev/null)" || true
fi
export GITHUB_TOKEN
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  IFS= read -r -s -p 'Existing Test-scoped Cloudflare token: ' CLOUDFLARE_API_TOKEN
  printf '\n'
fi
if [[ $# -eq 3 && -z "${TEST_SIGNING_KEY_INSTALL_DATABASE_URL:-}${TEST_DATABASE_URL:-}${TEST_BOOTSTRAP_PASSWORD:-}${SUPABASE_DB_PASSWORD:-}" ]]; then
  IFS= read -r -s -p 'Existing Test setup-operator database password: ' TEST_BOOTSTRAP_PASSWORD
  printf '\n'
fi
export CLOUDFLARE_API_TOKEN TEST_BOOTSTRAP_PASSWORD
export ENVIRONMENT=test
export CLOUDFLARE_ACCOUNT_ID=0b2ea2ac2d92ca178fc2552f519af3ca
task_script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
task_proof_args=()
if [[ $# -eq 4 ]]; then task_proof_args=("$4"); fi
node "$task_script_dir/run-test-private-proof.mjs" "$task_script_dir/.." "$1" "$2" "$3" "${task_proof_args[@]}"
