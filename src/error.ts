// forceFlush and shutdown reject with an array of errors, which JSON.stringify turns into "[{}]".
function formatError(error: unknown): string {
  if (Array.isArray(error)) {
    return error.map(formatError).join("; ");
  }
  if (error instanceof AggregateError && error.errors.length > 0) {
    return formatError(error.errors);
  }
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

export { formatError };
