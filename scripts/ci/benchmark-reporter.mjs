// Preserve native events and Error details for diagnostics and per-file summaries.
export default async function* reporter(source) {
  for await (const event of source) {
    yield JSON.stringify(event, (_key, value) => value instanceof Error
      ? {...value, name:value.name, message:value.message, stack:value.stack, cause:value.cause}
      : value) + '\n';
  }
}
