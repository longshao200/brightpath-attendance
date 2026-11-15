import type { ApplicationDatabase } from "@/lib/database";

export type AccountTheme = "light" | "dark";

export function preferenceStorageMissing(error: unknown) {
  // Only the additive preference table may be absent during a rolling upgrade.
  const message = error instanceof Error ? error.message : String(error);
  return /(?:no such table|does not exist|could not find.*table).*account_preferences|account_preferences.*(?:does not exist|schema cache)/i.test(message);
}

export async function readAccountTheme(db: ApplicationDatabase, accountId: string): Promise<AccountTheme> {
  try {
    const row = await db.prepare("SELECT theme FROM account_preferences WHERE account_id = ?").bind(accountId).first();
    return row?.theme === "dark" ? "dark" : "light";
  } catch (error) {
    if (preferenceStorageMissing(error)) return "light";
    throw error;
  }
}

export async function saveAccountTheme(db: ApplicationDatabase, accountId: string, theme: AccountTheme) {
  await db.prepare("INSERT INTO account_preferences (account_id, theme, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT (account_id) DO UPDATE SET theme = excluded.theme, updated_at = CURRENT_TIMESTAMP").bind(accountId, theme).run();
}
