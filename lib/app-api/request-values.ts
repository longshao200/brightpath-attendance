

export type Payload = Record<string, unknown> & { action?: string };

export function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
export function required(value: unknown, label: string) {
  const result = text(value);
  if (!result) throw new Error(`${label} is required.`);
  return result;
}
export function id() {
  return crypto.randomUUID();
}