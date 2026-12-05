import { bindSearchOwner, searchAvailableForUsage, setSearchAvailability } from "../search/searchPreference.ts";
import { MaxGiftProvider } from "./MaxGiftProvider.tsx";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { paymentRequest } from "../payment/api.ts";
import { productModeRequest } from "./productModeRequest.ts";
import {
  featuresForPlan,
  maxImagesPerTurnForPlan,
  planForKey,
  topupForKey,
} from "../../shared/billing.ts";
import {
  PRODUCT_MODES,
  isAllFreeProductMode,
  normalizeProductMode,
} from "../../shared/productMode.ts";
import {
  AUTH_SESSION_ERROR_REASON,
  AUTH_SESSION_MESSAGE,
} from "../auth/sessionRequest.ts";
import {
  checkUsage,
  USAGE_REQUEST_TIMEOUT_REASON,
} from "../ai/studyApi.ts";
import { evaluateQuotaAlert, quotaAlertPeriodKey } from "../usageAlerts.ts";
import {
  readEntitlementCache,
  writeEntitlementCache,
} from "./runtimeStorage.ts";
import { finalizeAccountRun } from "./accountRunLifecycle.ts";
import { finalizePaymentOrdersRun } from "./paymentOrdersRuntime.ts";
import { accountCopy } from "../copy/account.ts";
import { billingCopy } from "../copy/billing.ts";
import { notebookAccessAfterUsage, notebookStudyAdmissionPending } from "../notebookStudy/notebookStudyAccess.ts";
import { notebookStudyUiEnabled } from "../notebookStudy/feature.ts";
import { normalizeUsageAvailability } from "./usageAvailability.ts";

const EntitlementContext = createContext<any>(null);

function messageForUsageError(error: any) {
  return error?.reason === AUTH_SESSION_ERROR_REASON
    ? AUTH_SESSION_MESSAGE
    : error?.reason === USAGE_REQUEST_TIMEOUT_REASON
      ? accountCopy.usageTimeout
      : error?.reason === "network_error"
        ? accountCopy.usageNetwork
        : accountCopy.usageUnavailable;
}

function createRun(ref: { current: any }, key: string, version: number): any {
  const current = ref.current;
  if (current && current.key === key && !current.controller.signal.aborted) {
    if (current.cleanupTimer) clearTimeout(current.cleanupTimer);
    current.cleanupTimer = null;
    current.cancelled = false;
    return current;
  }
  if (current) {
    if (current.cleanupTimer) clearTimeout(current.cleanupTimer);
    current.controller.abort();
  }
  const run = {
    key,
    version,
    controller: new AbortController(),
    started: false,
    cleanupTimer: null,
    cancelled: false,
  };
  ref.current = run;
  return run;
}

function deferRunCleanup(ref: { current: any }, run: any) {
  if (run.cleanupTimer) clearTimeout(run.cleanupTimer);
  run.cancelled = true;
  const timer = setTimeout(() => {
    if (run.cleanupTimer !== timer) return;
    run.controller.abort();
    if (ref.current === run) ref.current = null;
  }, 0);
  run.cleanupTimer = timer;
}

function cancelRun(ref: { current: any }) {
  const run = ref.current;
  if (!run) return;
  if (run.cleanupTimer) clearTimeout(run.cleanupTimer);
  run.cancelled = true;
  run.controller.abort();
  if (ref.current === run) ref.current = null;
}

export function EntitlementProvider({ children }: { children: ReactNode }) {
  const { accessToken, user, refreshSession, clearSession } = useAuth() as any;
  const userId = String(user?.id || "").trim();
  useLayoutEffect(() => { bindSearchOwner(userId || null); }, [userId]);
  const [entitlement, setEntitlement] = useState<any>(() => readEntitlementCache(userId));
  const [entitlementLoadError, setEntitlementLoadError] = useState("");
  const [entitlementSyncing, setEntitlementSyncing] = useState(false);
  // The cached entitlement can be from before an upgrade on another device. Pages it would lock wait for the server's
  // answer (or its failure) before redirecting (audit F3).
  const [entitlementConfirmed, setEntitlementConfirmed] = useState(false);
  const [subscriptionNotice, setSubscriptionNotice] = useState("");
  const [usageCheckError, setUsageCheckError] = useState("");
  const [quotaAlert, setQuotaAlert] = useState<any>(null);
  const [paymentOrders, setPaymentOrders] = useState<any[]>([]);
  const [paymentOrdersLoading, setPaymentOrdersLoading] = useState(false);
  const [paymentOrdersError, setPaymentOrdersError] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [isAdminReady, setIsAdminReady] = useState(false);
  const [productMode, setProductMode] = useState(() =>
    normalizeProductMode(readEntitlementCache(userId)?.productMode)
  );
  const [productModeSaving, setProductModeSaving] = useState(false);
  const [productModeError, setProductModeError] = useState("");
  const [ordersActive, setOrdersActive] = useState(false);

  const accountVersionRef = useRef<number>(0);
  const entitlementRef = useRef<any>(entitlement);
  const usageRunRef = useRef<any>(null);
  const adminRunRef = useRef<any>(null);
  const paymentRunRef = useRef<any>(null);

  entitlementRef.current = entitlement;

  useEffect(() => {
    accountVersionRef.current += 1;
    cancelRun(usageRunRef);
    cancelRun(adminRunRef);
    cancelRun(paymentRunRef);
    const cached = readEntitlementCache(userId);
    entitlementRef.current = cached;
    setEntitlement(cached);
    setEntitlementConfirmed(false);
    setEntitlementLoadError("");
    setEntitlementSyncing(false);
    setUsageCheckError("");
    setQuotaAlert(null);
    setPaymentOrders([]);
    setPaymentOrdersLoading(false);
    setPaymentOrdersError("");
    setIsAdmin(false);
    setIsAdminReady(false);
    setProductMode(normalizeProductMode(cached?.productMode));
    setProductModeSaving(false);
    setProductModeError("");
  }, [userId]);

  const isCurrent = useCallback((run: any) => (
    accountVersionRef.current === run.version
    && !run.controller.signal.aborted
    && !run.cancelled
    && (usageRunRef.current === run || adminRunRef.current === run || paymentRunRef.current === run)
  ), []);

  const applyUsageResult = useCallback((result: any, expectedRun: any = null) => {
    if (expectedRun && !isCurrent(expectedRun)) return null;
    setEntitlementConfirmed(true);
    setUsageCheckError("");
    const hasOwn = (object: any, key: string) => Object.prototype.hasOwnProperty.call(object || {}, key);
    const previousEntitlement = entitlementRef.current;
    const nextProductMode = normalizeProductMode(result.productMode ?? previousEntitlement?.productMode);
    setProductMode(nextProductMode);
    const planKey = result.effectivePlanKey || result.planKey || (result.unlocked ? "lifetime" : "free");
    const plan = planForKey(planKey);
    const allowedModels = Array.isArray(result.allowedModels)
      ? result.allowedModels
      : [...plan.allowedModels];
    const periodStartedAt = result.periodStartedAt
      || (result.periodEndsAt ? previousEntitlement?.periodStartedAt || null : null);
    const resultPlanKey = result.effectivePlanKey || result.planKey || planKey;
    const pendingWasRejected = result.pendingAdvanceApplied === false && resultPlanKey === "free";
    const previousPending = previousEntitlement?.pendingAdvance;
    const pendingAdvance = hasOwn(result, "pendingAdvance")
      ? result.pendingAdvance
      : pendingWasRejected
        ? null
        : previousPending
          ? {
              ...previousPending,
              quotaLimit: hasOwn(result, "quotaLimit") ? result.quotaLimit : previousPending.quotaLimit,
              quotaUsed: hasOwn(result, "quotaUsed") ? result.quotaUsed : previousPending.quotaUsed,
              remaining: hasOwn(result, "remaining") ? result.remaining : previousPending.remaining,
            }
          : null;
    const topupBalance = result.topupBalance ?? previousEntitlement?.topupBalance ?? 0;
    const topupGranted = result.topupGranted ?? previousEntitlement?.topupGranted ?? 0;
    const hasTopup = Number(topupGranted) > 0 || Number(topupBalance) > 0;
    const topupRemainingPercent = hasTopup
      ? hasOwn(result, "topupRemainingPercent")
        ? result.topupRemainingPercent
        : previousEntitlement?.topupRemainingPercent ?? null
      : null;
    const nextEntitlement = normalizeUsageAvailability({
      ...result,
      ...(notebookAccessAfterUsage(result, previousEntitlement) !== undefined
        ? { notebookStudyAccess: notebookAccessAfterUsage(result, previousEntitlement) } : {}),
      maxGiftQueueEndsAt: hasOwn(result, "maxGiftQueueEndsAt") ? result.maxGiftQueueEndsAt : previousEntitlement?.maxGiftQueueEndsAt || null,
      maxGiftEndsAt: hasOwn(result, "maxGiftEndsAt") ? result.maxGiftEndsAt : previousEntitlement?.maxGiftEndsAt || null,
      basePlanKey: result.basePlanKey || previousEntitlement?.basePlanKey || planKey,
      currentPlanKey: result.currentPlanKey || previousEntitlement?.currentPlanKey || result.basePlanKey || planKey,
      storedPlanKey: result.storedPlanKey || previousEntitlement?.storedPlanKey || result.basePlanKey || planKey,
      effectivePlanKey: planKey,
      pendingAdvanceApplied: result.pendingAdvanceApplied === true || Boolean(pendingAdvance),
      planKey,
      planLabel: result.planLabel || plan.label,
      quotaLimit: result.quotaLimit ?? result.limit ?? plan.quotaLimit,
      quotaUsed: result.quotaUsed ?? result.usedCount ?? 0,
      remaining: hasOwn(result, "remaining") ? result.remaining : (result.unlocked ? null : plan.quotaLimit),
      topupBalance,
      topupGranted,
      remainingPercent: hasOwn(result, "remainingPercent")
        ? result.remainingPercent
        : previousEntitlement?.remainingPercent ?? null,
      topupRemainingPercent,
      usageState: result.usageState || previousEntitlement?.usageState || null,
      allowedModels,
      selectableModels: Array.isArray(result.selectableModels)
        ? result.selectableModels
        : (previousEntitlement?.selectableModels || allowedModels),
      modelAvailability: result.modelAvailability || previousEntitlement?.modelAvailability || null,
      features: result.features || featuresForPlan(planKey),
      canUploadImages: result.canUploadImages ?? Boolean(plan.canUploadImages),
      maxImagesPerTurn: result.maxImagesPerTurn ?? maxImagesPerTurnForPlan(planKey),
      canStoreWrongBookImages: result.canStoreWrongBookImages
        ?? previousEntitlement?.canStoreWrongBookImages
        ?? Boolean(plan.wrongBookImageCloud),
      quota: result.quota || previousEntitlement?.quota || null,
      quotaSource: result.quotaSource || previousEntitlement?.quotaSource || null,
      quotaBasis: result.quotaBasis || previousEntitlement?.quotaBasis || null,
      quotaAvailable: result.quotaAvailable !== false,
      modelUsage: result.modelUsage || {},
      periodStartedAt,
      pendingAdvance,
      productMode: nextProductMode,
    }, {
      remaining: hasOwn(result, "remaining") && result.remaining != null,
      topupBalance: result.topupBalance != null || previousEntitlement?.topupBalance != null,
    });
    entitlementRef.current = nextEntitlement;
    setEntitlement(nextEntitlement);
    writeEntitlementCache(userId, nextEntitlement);
    if (nextEntitlement.pendingAdvance) {
      setQuotaAlert(null);
    } else {
      const alert = evaluateQuotaAlert(userId, nextEntitlement);
      const periodKey = quotaAlertPeriodKey(userId, nextEntitlement);
      setQuotaAlert((current: any) => {
        if (alert) return alert;
        if (current && current.periodKey !== periodKey) return null;
        return current;
      });
    }
    return nextEntitlement;
  }, [isCurrent, userId]);

  const requestUsage = useCallback((options: any = {}, currentRun: any = null) => checkUsage(accessToken, {
    ...options,
    getSession: refreshSession,
    onAuthRetry: () => {
      if (!currentRun || isCurrent(currentRun)) setUsageCheckError(AUTH_SESSION_MESSAGE);
    },
    onAuthFailure: () => {
      if (!currentRun || isCurrent(currentRun)) clearSession();
    },
  }).then(result => {
    if (!currentRun || isCurrent(currentRun)) setSearchAvailability(userId, searchAvailableForUsage(result));
    return { ...result, notebookStudyAccess: result.notebookStudyAccess ?? null };
  }), [accessToken, clearSession, isCurrent, refreshSession, userId]);

  const refreshEntitlement = useCallback(async () => {
    if (!accessToken || !userId) return null;
    const run = createRun(usageRunRef, `manual:${accessToken}`, accountVersionRef.current);
    if (!run.started) run.started = true;
    setEntitlementSyncing(true);
    try {
      const result = await requestUsage({ peek: true, signal: run.controller.signal }, run);
      if (!isCurrent(run)) return null;
      applyUsageResult(result, run);
      setEntitlementLoadError("");
      return result;
    } finally {
      finalizeAccountRun({
        run,
        runRef: usageRunRef,
        isCurrent,
        setLoading: setEntitlementSyncing,
      });
    }
  }, [accessToken, applyUsageResult, isCurrent, requestUsage, userId]);

  const refreshPaymentOrders = useCallback(async () => {
    if (!accessToken || !userId || isAllFreeProductMode(productMode)) return;
    const run = createRun(paymentRunRef, `orders:${accessToken}`, accountVersionRef.current);
    if (run.started) return;
    run.started = true;
    setPaymentOrdersLoading(true);
    setPaymentOrdersError("");
    try {
      const data: any = await (paymentRequest as any)("getMyOrders", {}, {
        accessToken,
        getSession: refreshSession,
        signal: run.controller.signal,
        onAuthRetry: () => {
          if (!run.controller.signal.aborted) setPaymentOrdersError(AUTH_SESSION_MESSAGE);
        },
        onAuthFailure: () => {
          if (!run.controller.signal.aborted) clearSession();
        },
      });
      if (isCurrent(run)) setPaymentOrders(Array.isArray(data.orders) ? data.orders : []);
    } catch (error: any) {
      if (isCurrent(run) && error?.name !== "AbortError") {
        setPaymentOrdersError(error?.message || accountCopy.ordersFailed);
      }
    } finally {
      finalizePaymentOrdersRun({
        run,
        paymentRunRef,
        isCurrent,
        setLoading: setPaymentOrdersLoading,
      });
    }
  }, [accessToken, clearSession, isCurrent, productMode, refreshSession, userId]);

  const handleProductModeChange = useCallback(async (enabled: boolean) => {
    if (!accessToken || !isAdmin || productModeSaving || !userId) return;
    const nextMode = enabled ? PRODUCT_MODES.allFree : PRODUCT_MODES.subscriptions;
    setProductModeSaving(true);
    setProductModeError("");
    const run = createRun(adminRunRef, `set-mode:${accessToken}`, accountVersionRef.current);
    run.started = true;
    try {
      const data = await productModeRequest("setProductMode", { mode: nextMode }, {
        accessToken,
        getSession: refreshSession,
        signal: run.controller.signal,
        onAuthRetry: () => {
          if (isCurrent(run)) setProductModeError(AUTH_SESSION_MESSAGE);
        },
        onAuthFailure: () => {
          if (isCurrent(run)) clearSession();
        },
      });
      if (!isCurrent(run)) return;
      setProductMode(normalizeProductMode(data.mode));
      if (isAllFreeProductMode(data.mode)) setSubscriptionNotice("");
      try {
        await refreshEntitlement();
      } catch (error: any) {
        if (isCurrent(run)) {
          setUsageCheckError(
            error?.reason === AUTH_SESSION_ERROR_REASON
              ? AUTH_SESSION_MESSAGE
              : accountCopy.modeSavedNotRefreshed
          );
        }
      }
    } catch (error: any) {
      if (isCurrent(run) && error?.name !== "AbortError") {
        setProductModeError(error?.message || accountCopy.modeSaveFailed);
      }
    } finally {
      if (isCurrent(run)) setProductModeSaving(false);
      if (adminRunRef.current === run) adminRunRef.current = null;
    }
  }, [accessToken, clearSession, isAdmin, isCurrent, productModeSaving, refreshEntitlement, refreshSession, userId]);

  const retryEntitlement = useCallback(async () => {
    setEntitlementLoadError("");
    try {
      await refreshEntitlement();
    } catch (error: any) {
      const message = messageForUsageError(error);
      setUsageCheckError(message);
      setEntitlementLoadError(message);
    }
  }, [refreshEntitlement]);

  useEffect(() => {
    if (!accessToken || !userId) {
      cancelRun(usageRunRef);
      setEntitlement(null);
      entitlementRef.current = null;
      setEntitlementConfirmed(true);
      setEntitlementLoadError("");
      setEntitlementSyncing(false);
      setUsageCheckError("");
      setQuotaAlert(null);
      setPaymentOrders([]);
      setPaymentOrdersError("");
      setPaymentOrdersLoading(false);
      setIsAdmin(false);
      setIsAdminReady(true);
      setProductMode(PRODUCT_MODES.subscriptions);
      return undefined;
    }
    const run = createRun(usageRunRef, accessToken, accountVersionRef.current);
    if (run.started) return () => deferRunCleanup(usageRunRef, run);
    run.started = true;
    setEntitlementSyncing(true);
    setEntitlementLoadError("");
    void requestUsage({ peek: true, signal: run.controller.signal }, run)
      .then((result) => {
        if (isCurrent(run)) applyUsageResult(result, run);
      })
      .catch((error: any) => {
        if (!isCurrent(run) || error?.name === "AbortError") return;
        const message = messageForUsageError(error);
        setUsageCheckError(message);
        setEntitlementConfirmed(true);
        if (!entitlementRef.current || notebookStudyAdmissionPending("notebooks", notebookStudyUiEnabled, entitlementRef.current)) setEntitlementLoadError(message);
      })
      .finally(() => {
        if (isCurrent(run)) setEntitlementSyncing(false);
      });
    return () => deferRunCleanup(usageRunRef, run);
  }, [accessToken, applyUsageResult, isCurrent, requestUsage, userId]);

  useEffect(() => {
    if (!accessToken || !userId) {
      cancelRun(adminRunRef);
      setIsAdmin(false);
      setIsAdminReady(true);
      return undefined;
    }
    const run = createRun(adminRunRef, `admin:${accessToken}`, accountVersionRef.current);
    if (run.started) return () => deferRunCleanup(adminRunRef, run);
    run.started = true;
    setIsAdminReady(false);
    void (async () => {
      try {
        await (paymentRequest as any)("getAdminStatus", {}, {
          accessToken,
          getSession: refreshSession,
          signal: run.controller.signal,
          onAuthRetry: () => {
            if (isCurrent(run)) setProductModeError(AUTH_SESSION_MESSAGE);
          },
          onAuthFailure: () => {
            if (isCurrent(run)) clearSession();
          },
        });
        if (!isCurrent(run)) return;
        setIsAdmin(true);
        setIsAdminReady(true);
        setProductModeError("");
        try {
          const data = await productModeRequest("getAdminState", {}, {
            accessToken,
            getSession: refreshSession,
            signal: run.controller.signal,
            onAuthRetry: () => {
              if (isCurrent(run)) setProductModeError(AUTH_SESSION_MESSAGE);
            },
            onAuthFailure: () => {
              if (isCurrent(run)) clearSession();
            },
          });
          if (isCurrent(run)) setProductMode(normalizeProductMode(data.mode));
        } catch (error: any) {
          if (isCurrent(run) && error?.name !== "AbortError") {
            setProductModeError(error?.message || accountCopy.modeLoadFailed);
          }
        }
      } catch (error: any) {
        if (isCurrent(run) && error?.name !== "AbortError") {
          setIsAdmin(false);
          setIsAdminReady(true);
        }
      } finally {
        if (adminRunRef.current === run) adminRunRef.current = null;
      }
    })();
    return () => deferRunCleanup(adminRunRef, run);
  }, [accessToken, clearSession, isCurrent, refreshSession, userId]);

  useEffect(() => {
    if (!isAllFreeProductMode(productMode)) return undefined;
    setSubscriptionNotice("");
    setUsageCheckError("");
    setEntitlementLoadError("");
    setQuotaAlert(null);
    setPaymentOrders([]);
    setPaymentOrdersError("");
    return undefined;
  }, [productMode]);

  useEffect(() => {
    if (!ordersActive || !accessToken || !userId || isAllFreeProductMode(productMode)) {
      if (isAllFreeProductMode(productMode)) {
        setPaymentOrders([]);
        setPaymentOrdersError("");
        setPaymentOrdersLoading(false);
      }
      return undefined;
    }
    void refreshPaymentOrders();
    return undefined;
  }, [accessToken, ordersActive, productMode, refreshPaymentOrders, userId]);

  const handlePaymentActivated = useCallback(async (paymentData: any = {}) => {
    if (paymentData.topupKey) {
      const topup = topupForKey(paymentData.topupKey);
      setSubscriptionNotice(
        topup ? accountCopy.topupArrived(billingCopy.topups[topup.key] || topup.label) : accountCopy.topupArrivedGeneric
      );
    } else if (paymentData.planKey) {
      setSubscriptionNotice(accountCopy.planActivated(billingCopy.plans[planForKey(paymentData.planKey).key] || planForKey(paymentData.planKey).label));
    }
    try {
      await refreshEntitlement();
      await refreshPaymentOrders();
    } catch {
      setUsageCheckError(accountCopy.activationSyncFailed);
    }
  }, [refreshEntitlement, refreshPaymentOrders]);

  const allFreeMode = isAllFreeProductMode(productMode);
  const cloudBackupEntitled = Boolean(allFreeMode || entitlement?.features?.cloudBackup === true);
  const wrongBookImageCloudEntitled = Boolean(
    allFreeMode
    || isAdmin
    || entitlement?.unlocked === true
    || entitlement?.canStoreWrongBookImages === true
    || (entitlement?.effectivePlanKey && ["pro", "max", "lifetime"].includes(entitlement.effectivePlanKey))
  );
  const localWrongBookImagesEnabled = Boolean(allFreeMode || entitlement?.features?.wrongBook === true);
  const usageBlocked = Boolean(!allFreeMode && entitlement && entitlement.accessMode !== "local_unlimited" && entitlement.ok === false);
  const canUploadImages = allFreeMode || (entitlement?.canUploadImages ?? true);
  const hasFeature = useCallback((featureKey: string) => (
    allFreeMode
    || !entitlement
    || entitlement.accessMode === "local_unlimited"
    || entitlement.features?.[featureKey] === true
  ), [allFreeMode, entitlement]);

  const value = {
    accessToken,
    user,
    entitlement,
    entitlementLoadError,
    entitlementSyncing,
    entitlementConfirmed,
    subscriptionNotice,
    setSubscriptionNotice,
    usageCheckError,
    setUsageCheckError,
    quotaAlert,
    setQuotaAlert,
    paymentOrders,
    paymentOrdersLoading,
    paymentOrdersError,
    isAdmin,
    isAdminReady,
    productMode,
    productModeSaving,
    productModeError,
    allFreeMode,
    cloudBackupEntitled,
    wrongBookImageCloudEntitled,
    localWrongBookImagesEnabled,
    usageBlocked,
    canUploadImages,
    hasFeature,
    applyUsageResult,
    requestUsage,
    refreshEntitlement,
    retryEntitlement,
    refreshPaymentOrders,
    handleProductModeChange,
    handlePaymentActivated,
    setOrdersActive,
  };

  return <EntitlementContext.Provider value={value}><MaxGiftProvider entitlement={entitlement} enabled={!allFreeMode && !isAdmin && Boolean(accessToken)} onClaimed={refreshEntitlement}>{children}</MaxGiftProvider></EntitlementContext.Provider>;
}

export function useEntitlement() {
  const value = useContext(EntitlementContext);
  if (!value) throw new Error("useEntitlement must be used inside EntitlementProvider");
  return value;
}
