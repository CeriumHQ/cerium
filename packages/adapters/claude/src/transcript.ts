export const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const contentOf = (body: unknown): string | ReadonlyArray<Record<string, unknown>> | undefined => {
  const content = record(body)?.["content"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content.flatMap((value: unknown) => {
    const block = record(value);
    return block === undefined ? [] : [block];
  });
};
