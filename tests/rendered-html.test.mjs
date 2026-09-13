import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const layout = await readFile(new URL("../app/layout.tsx", import.meta.url), "utf8");

test("renders development preview metadata through the Next.js Metadata API", () => {
  assert.match(layout, /export const metadata:\s*Metadata\s*=\s*\{/);
  assert.match(layout, /other:\s*\{[\s\S]*?["']codex-preview["']:\s*["']development["']/);
});
