# Test Session Pooler backend TLS investigation

Target: Supabase project `gglcsbjuctkumorhlqsw` only. PR #302. No configuration change is authorized by this plan.

The read-only setup diagnostic now includes `backendTls.rowPresent` (boolean or null), `backendTls.backendSsl` (`TRUE`, `FALSE`, or `NULL`), and `backendTls.version` (allowlisted TLS version or null), including on identity rejection. No backend addresses, process IDs, credentials, connection strings, certificate contents or arbitrary database values are returned. Missing rows and null values remain rejected. The existing requirement `ssl === true`, strict client CA/hostname validation, receipt, role, project, plan, ACL and RLS guards are unchanged.

Operator evidence at the preceding diagnostic head: Codespaces client-to-Pooler TLS1.3 and hostname verification PASS; ten non-TLS checks PASS; backend TLS guard FAIL. This did not distinguish false from null/missing. Repeat only the existing masked-input read-only diagnostic at the new reviewed head; no installer or initial-admin command.

## Read-only SSL enforcement check

The Supabase connector confirms the exact Test project ACTIVE_HEALTHY but its project metadata does not include SSL enforcement and its available tools do not expose that Management endpoint. The previously rejected Codespaces Management token has not been retried. Current Test enforcement is therefore BLOCKED/unverified, not disabled by assumption. PostgreSQL `SHOW ssl` proves TLS availability, not platform enforcement.

Read the Test project's Database Settings / SSL Configuration in the authenticated dashboard without changing it. Alternatively, with a separately verified existing Management authorization, GET only `https://api.supabase.com/v1/projects/gglcsbjuctkumorhlqsw/ssl-enforcement`. Record only `currentConfig.database` and `appliedSuccessfully`. The documented read permission is `database:read` or `database_ssl_config_read`. Never print authorization headers/token or retry a rejected credential automatically. A configured true value without successful application is insufficient assurance.

## Conditional change plan requiring explicit approval

Only if the same-session observation is `rowPresent=true, backendSsl=FALSE` and the exact Test project's enforcement is confirmed disabled:

1. Record the pre-change Test project identity and enforcement state; keep the Test setup/deployment lock. Confirm no active Test jobs or transactions and choose a Test maintenance window.
2. Request explicit approval to enable SSL enforcement on this Test project. Supabase documents a database reboot and connection disruption; in-flight Test transactions/connections may fail and need safe recovery. This is not a credentials rotation or migration.
3. After approval only, enable the platform SSL enforcement setting for this project, without changing any Teacher/Production setting or client verification.
4. Wait for Test health and successful application; read back enforcement. Open a fresh Session Pooler connection so an old backend connection is not reused as evidence.
5. Repeat IPv4 TCP, strict certificate/hostname/TLS checks and the read-only SQL diagnostic. Require row present, backendSsl TRUE, expected TLS version, and every existing identity/security check PASS. Separately revalidate the restricted runtime/Hyperdrive path read-only before considering any future setup.
6. If enforcement is already enabled/applied but native backend TLS remains FALSE, or the row is absent/null, remain BLOCKED and obtain Supabase investigation. Do not substitute client TLS or presumed private-network encryption for backend TLS proof.
7. If the change disrupts Test, keep setup locked and diagnose. Any rollback that disables enforcement requires an explicit reviewed decision; never silently restore insecure connectivity. Do not install secrets, initialize Admin, merge or deploy as part of this plan.

Even backend SSL TRUE proves native encryption, not Supavisor's upstream certificate/hostname verification policy. That assurance requires separate provider configuration/evidence.

References: [PostgreSQL pg_stat_ssl](https://www.postgresql.org/docs/current/monitoring-stats.html#MONITORING-PG-STAT-SSL-VIEW), [Supabase SSL enforcement and restart impact](https://supabase.com/docs/guides/platform/ssl-enforcement), [read-only SSL enforcement endpoint](https://supabase.com/docs/reference/api/v1-get-ssl-enforcement-config).
