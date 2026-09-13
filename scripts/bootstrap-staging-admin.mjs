#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { createInterface, emitKeypressEvents } from "node:readline";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { hashPassword } from "../lib/password-security.mjs";

const ADMIN_USERNAME = "HO SHAOLONG";
const ADMIN_USERNAME_NORMALIZED = "HO SHAOLONG";

export function assertStagingBootstrapEnvironment(environment) {
  if (environment.ENVIRONMENT !== "staging" || environment.BRIGHTPATH_DATABASE !== "postgres") {
    throw new Error("Bootstrap is restricted to the staging PostgreSQL environment.");
  }
  if (!environment.STAGING_DATABASE_URL) throw new Error("STAGING_DATABASE_URL is required.");
}

export async function bootstrapMainAdmin(client, { password, recoveryEmail }) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL search_path TO brightpath, public");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('brightpath-main-admin-bootstrap'))");
    const existing = await client.query("SELECT id FROM accounts WHERE role='MAIN_ADMIN' LIMIT 1");
    if (existing.rowCount > 0) {
      await client.query("COMMIT");
      return { created: false };
    }
    const secured = await hashPassword(password);
    await client.query(
      `INSERT INTO accounts
       (id, username, username_normalized, password_hash, password_salt, role, status, recovery_email, session_version)
       VALUES ($1, $2, $3, $4, $5, 'MAIN_ADMIN', 'ACTIVE', $6, 1)`,
      [randomUUID(), ADMIN_USERNAME, ADMIN_USERNAME_NORMALIZED, secured.hash, secured.salt, recoveryEmail],
    );
    await client.query("COMMIT");
    return { created: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function readVisible(prompt) {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  return input.question(prompt).finally(() => input.close());
}

function readSecret(prompt) {
  if (!process.stdin.isTTY) throw new Error("An interactive terminal is required for the password prompt.");
  return new Promise((resolve, reject) => {
    let value = "";
    process.stderr.write(prompt);
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    function finish(error) {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("keypress", onKeypress);
      process.stderr.write("\n");
      if (error) reject(error); else resolve(value);
    }
    function onKeypress(character, key) {
      if (key?.ctrl && key.name === "c") return finish(new Error("Bootstrap cancelled."));
      if (key?.name === "return" || key?.name === "enter") return finish();
      if (key?.name === "backspace") value = value.slice(0, -1);
      else if (character && !key?.ctrl && !key?.meta) value += character;
    }
    process.stdin.on("keypress", onKeypress);
  });
}

export function nonInteractiveCredentials(environment) {
  const recoveryEmail = environment.STAGING_MAIN_ADMIN_RECOVERY_EMAIL?.trim().toLowerCase() ?? "";
  const password = environment.STAGING_MAIN_ADMIN_PASSWORD ?? "";
  if (!recoveryEmail || !password) throw new Error("Non-interactive bootstrap credentials are not configured.");
  return { recoveryEmail, password, confirmation: password };
}

async function main() {
  assertStagingBootstrapEnvironment(process.env);
  const nonInteractive = process.argv.slice(2).includes("--non-interactive");
  const credentials = nonInteractive
    ? nonInteractiveCredentials(process.env)
    : {
        recoveryEmail: (await readVisible("Main Admin recovery email: ")).trim().toLowerCase(),
        password: await readSecret("Main Admin password (input hidden): "),
        confirmation: await readSecret("Confirm password (input hidden): "),
      };
  const { recoveryEmail, password, confirmation } = credentials;
  if (!/^\S+@\S+\.\S+$/.test(recoveryEmail)) throw new Error("A valid recovery email is required.");
  if (password.length < 6) throw new Error("Password must be at least 6 characters.");
  if (password !== confirmation) throw new Error("Passwords do not match.");

  const client = new Client({ connectionString: process.env.STAGING_DATABASE_URL });
  try {
    await client.connect();
    const result = await bootstrapMainAdmin(client, { password, recoveryEmail });
    process.stdout.write(result.created ? "Staging Main Admin created.\n" : "A staging Main Admin already exists; no changes made.\n");
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(() => {
    // Database/client errors can contain connection details. Keep CI output
    // deliberately generic so bootstrap credentials can never enter logs.
    process.stderr.write("Staging Main Admin bootstrap failed.\n");
    process.exitCode = 1;
  });
}
