export interface LocalBatchHooks {
  shouldStop?: () => boolean;
  onFailure?: (index: number, error: unknown) => void;
}

/**
 * Runs a local finite batch sequentially. A failed session is reported and
 * counted, but never prevents the remaining sessions from running.
 */
export async function runLocalBatch(
  total: number,
  run: (index: number) => Promise<void>,
  hooks: LocalBatchHooks = {},
): Promise<number> {
  let failures = 0;
  for (let index = 0; index < total; index++) {
    if (hooks.shouldStop?.()) break;
    try {
      await run(index);
    } catch (error) {
      failures++;
      // Failure diagnostics are best effort and must never abort the batch.
      try { hooks.onFailure?.(index, error); } catch { /* ignore reporting errors */ }
    }
  }
  return failures;
}
