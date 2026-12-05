import { finalizeAccountRun } from "./accountRunLifecycle.ts";

export interface PaymentOrdersRunRef<T> {
  current: T | null;
}

export interface FinalizePaymentOrdersRunOptions<T> {
  run: T;
  paymentRunRef: PaymentOrdersRunRef<T>;
  isCurrent: (run: T) => boolean;
  setLoading: (loading: boolean) => void;
}

/**
 * Finish one payment-order request without allowing a stale run to clear the
 * current request's loading state. The identity check intentionally happens
 * before clearing paymentRunRef so it can still observe the active run.
 */
export function finalizePaymentOrdersRun<T>({
  run,
  paymentRunRef,
  isCurrent,
  setLoading,
}: FinalizePaymentOrdersRunOptions<T>) {
  finalizeAccountRun({
    run,
    runRef: paymentRunRef,
    isCurrent,
    setLoading,
  });
}
