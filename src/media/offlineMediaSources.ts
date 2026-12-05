export interface EnsuredMediaSources {
  readonly ok: readonly string[];
  readonly restored: readonly string[];
  readonly missing: readonly string[];
}

/**
 * Return only sources whose reachability still needs a direct check.
 *
 * `ensureMediaSrcs` already checks upload-backed sources and may restore them
 * from the local blob cache. Those confirmed sources do not need a second
 * network request. Missing or differently restored sources remain uncertain
 * and are checked again so transient failures keep their existing behaviour.
 */
export function sourcesNeedingReachabilityCheck(
  sources: readonly string[],
  ensured: EnsuredMediaSources | null,
): string[] {
  if (!ensured) return [...sources];
  const reachableUploads = new Set([...ensured.ok, ...ensured.restored]);
  return sources.filter((src) => (
    !src.startsWith('/media/uploads/') || !reachableUploads.has(src)
  ));
}

/** Map async work with a fixed concurrency limit while preserving input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.min(items.length, Math.max(1, Math.floor(limit)));
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
