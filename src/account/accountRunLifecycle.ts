export interface AccountRunRef<T> {
  current: T | null;
}

export interface FinalizeAccountRunOptions<T> {
  run: T;
  runRef: AccountRunRef<T>;
  isCurrent: (run: T) => boolean;
  setLoading: (loading: boolean) => void;
}

/**
 * Finish one account-scoped async run. The current check must happen before
 * clearing the ref so a stale run cannot clear the active run's loading state.
 */
export function finalizeAccountRun<T>({
  run,
  runRef,
  isCurrent,
  setLoading,
}: FinalizeAccountRunOptions<T>) {
  const current = isCurrent(run);
  if (current) setLoading(false);
  if (runRef.current === run) runRef.current = null;
}
