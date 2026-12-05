import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Loader2, RefreshCw, ScanLine, ShieldCheck } from "lucide-react";
import { paymentCopy } from "../copy/payment.ts";
import type { AuthRetryCallback, AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import {
  createPaymentOperationId,
  formatPaymentAmount,
  listenOrderFrom,
  listenPaymentRequest,
  PaymentRequestError,
  type ListenChannel,
  type ListenOrder,
} from "./api.ts";

const ALIPAY_SCAN_SCHEME = "alipays://platformapi/startapp?appId=10000007";
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_ATTEMPTS = 60; // 约 5 分钟

interface ListenAuth {
  accessToken: string;
  getSession?: AuthSessionGetter;
  onAuthRetry?: AuthRetryCallback;
  onAuthFailure?: AuthFailureCallback;
}

interface ListenPaySectionProps {
  planKey: string;
  planLabel: string;
  channel: ListenChannel;
  qrPath: string;
  auth: ListenAuth;
  onActivated: () => void;
  onSwitchToManual: () => void;
  onOrderChange?: (order: ListenOrder | null) => void;
}

type Phase = "pick" | "pay" | "polling" | "success" | "failed";

export function ListenPaySection({
  planKey,
  planLabel,
  channel,
  qrPath,
  auth,
  onActivated,
  onSwitchToManual,
  onOrderChange,
}: ListenPaySectionProps) {
  const [order, setOrder] = useState<ListenOrder | null>(null);
  const [phase, setPhase] = useState<Phase>("pick");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [qrError, setQrError] = useState("");
  const [listenerOnline, setListenerOnline] = useState(true);
  const pollTimerRef = useRef<number | null>(null);
  const pollAttemptsRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  // 把当前订单同步给父组件，供切换通道时取消旧单。
  useEffect(() => {
    onOrderChange?.(order);
  }, [order, onOrderChange]);

  const copyText = useCallback(async (text: string, doneMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(doneMessage);
    } catch {
      setError(paymentCopy.copyFailed);
    }
  }, []);

  const refreshOrder = useCallback(async (orderId: string): Promise<ListenOrder | null> => {
    const data = await listenPaymentRequest(`/order/${encodeURIComponent(orderId)}`, { ...auth });
    if (typeof data.listenerOnline === "boolean") setListenerOnline(data.listenerOnline);
    return listenOrderFrom(data);
  }, [auth]);

  const handleActivated = useCallback(() => {
    stopPolling();
    setPhase("success");
    onActivated();
  }, [onActivated, stopPolling]);

  const markFailed = useCallback(() => {
    stopPolling();
    setPhase("failed");
  }, [stopPolling]);

  const pollOnce = useCallback(async (orderId: string) => {
    pollAttemptsRef.current += 1;
    try {
      const latest = await refreshOrder(orderId);
      if (!latest) {
        markFailed();
        return;
      }
      setOrder(latest);
      if (latest.status === "activated") {
        handleActivated();
        return;
      }
      if (latest.status === "expired" || latest.status === "cancelled") {
        markFailed();
        return;
      }
      if (pollAttemptsRef.current >= POLL_MAX_ATTEMPTS) {
        markFailed();
      }
    } catch (pollError) {
      // 轮询中的网络抖动不直接判失败，耗尽次数后才判失败。
      if (pollAttemptsRef.current >= POLL_MAX_ATTEMPTS) markFailed();
    }
  }, [refreshOrder, handleActivated, markFailed]);

  const startPolling = useCallback((orderId: string) => {
    stopPolling();
    pollAttemptsRef.current = 0;
    setPhase("polling");
    void pollOnce(orderId);
    pollTimerRef.current = window.setInterval(() => {
      void pollOnce(orderId);
    }, POLL_INTERVAL_MS);
  }, [pollOnce, stopPolling]);

  // 刷新页面后恢复未完成的监听单，继续支付/轮询。（只跑一次：auth 对象每 render 身份会变）
  const mountedRef = useRef(false);
  useEffect(() => {
    if (mountedRef.current) return;
    mountedRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const data = await listenPaymentRequest("/order/active", { ...auth });
        if (cancelled) return;
        if (typeof data.listenerOnline === "boolean") setListenerOnline(data.listenerOnline);
        const active = listenOrderFrom(data);
        if (active && active.planKey === planKey) {
          setOrder(active);
          setPhase(active.status === "activated" ? "success" : "pay");
          if (active.status === "activated") onActivated();
        }
      } catch {
        // 读不到就停留在选通道页，不挡主流程。
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createOrder = useCallback(async () => {
    setBusy("create");
    setError("");
    setNotice("");
    try {
      const data = await listenPaymentRequest("/order", {
        method: "POST",
        body: {
          planKey,
          channel,
          operationId: createPaymentOperationId(),
        },
        ...auth,
      });
      if (typeof data.listenerOnline === "boolean") setListenerOnline(data.listenerOnline);
      const created = listenOrderFrom(data);
      if (!created) throw new Error("order_missing");
      setOrder(created);
      setPhase("pay");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : paymentCopy.unavailable);
    } finally {
      setBusy("");
    }
  }, [auth, channel, planKey]);

  const cancelOrder = useCallback(async () => {
    if (!order) return;
    setBusy("cancel");
    setError("");
    try {
      await listenPaymentRequest(`/order/${encodeURIComponent(order.orderId)}/cancel`, {
        method: "POST",
        ...auth,
      });
    } catch (cancelError) {
      if (cancelError instanceof PaymentRequestError && cancelError.status === 409) {
        try {
          const latest = await refreshOrder(order.orderId);
          if (latest?.status === "activated") {
            setOrder(latest);
            handleActivated();
            return;
          }
          if (latest && ["expired", "cancelled", "rejected"].includes(latest.status)) {
            stopPolling();
            setOrder(null);
            setPhase("pick");
            return;
          }
          if (latest) setOrder(latest);
        } catch {
          // 刷新失败时保留当前订单，允许用户重试。
        }
      }
      // 取消没成功时旧单仍在，回到选择页再下单会被它挡住（审计 F4）：留在付款页，提示重试。
      setError(paymentCopy.listenCancelFailed);
      return;
    } finally {
      setBusy("");
    }
    stopPolling();
    setOrder(null);
    setPhase("pick");
  }, [auth, handleActivated, order, refreshOrder, stopPolling]);

  const switchToManual = useCallback(async () => {
    if (order) {
      try {
        await listenPaymentRequest(`/order/${encodeURIComponent(order.orderId)}/cancel`, {
          method: "POST",
          ...auth,
        });
      } catch {
        // 取消失败不能静默切人工页：listen 单仍是 created，截图提交会撞上
        // pending_order_exists 让用户困惑。留在当前页，提示用户重试。
        setError(paymentCopy.listenSwitchManualBlocked);
        return;
      }
    }
    stopPolling();
    onSwitchToManual();
  }, [auth, onSwitchToManual, order, stopPolling]);

  const isAlipay = channel === "alipay";
  const scanScheme = isAlipay ? ALIPAY_SCAN_SCHEME : null;
  const scanLabel = paymentCopy.listenOpenAlipayScan;
  const qrPendingCopy = isAlipay ? paymentCopy.listenAlipayQrPending : paymentCopy.listenWechatQrPending;
  const scanHintCopy = isAlipay ? paymentCopy.listenScanHint : paymentCopy.listenWechatScanHint;
  const amountText = order ? formatPaymentAmount(order.amountCents, order.currency) : "";

  return (
    <div className="payment-listen">
      {phase === "pick" && (
        <div className="payment-listen-pick">
          <button
            type="button"
            className="msc-btn msc-btn-primary payment-wide-button"
            disabled={busy === "create"}
            onClick={createOrder}
          >
            {busy === "create" && <Loader2 className="payment-spin" size={15} />}
            {paymentCopy.listenCreateOrder}
          </button>
          {error && <p className="payment-alert payment-alert-error">{error}</p>}
        </div>
      )}

      {(phase === "pay" || phase === "polling") && order && (
        <div className="payment-listen-pay">
          <div className="payment-qr-wrap">
            <img
              src={qrPath}
              alt={paymentCopy.qrAlt(planLabel)}
              onError={(event) => {
                event.currentTarget.hidden = true;
                setQrError(qrPendingCopy);
              }}
            />
            {qrError && <p className="payment-alert payment-alert-error">{qrError}</p>}
            {!qrError && <p className="payment-listen-scan-hint">{scanHintCopy}</p>}
          </div>

          <p className="payment-listen-amount-line">
            <strong className="payment-listen-amount">{amountText}</strong>
            <button
              type="button"
              className="payment-icon-button"
              onClick={() => copyText(String((order.amountCents / 100).toFixed(2)), paymentCopy.listenAmountCopied)}
            >
              <Copy size={16} /> {paymentCopy.listenCopyAmount}
            </button>
          </p>
          <p className="payment-listen-exact-warn" role="alert">
            {paymentCopy.listenExactWarn(amountText)}
          </p>

          <div className="payment-listen-actions">
            {scanScheme && (
              <a className="msc-btn msc-btn-ghost" href={scanScheme}>
                <ScanLine size={15} /> {scanLabel}
              </a>
            )}
            {phase === "pay" ? (
              <button
                type="button"
                className="msc-btn msc-btn-primary payment-wide-button"
                disabled={busy === "poll"}
                onClick={() => startPolling(order.orderId)}
              >
                {paymentCopy.listenPaidButton}
              </button>
            ) : (
              <div className="payment-listen-waiting">
                <Loader2 className="payment-spin" size={16} />
                <span>{paymentCopy.listenWaiting}</span>
                <button
                  type="button"
                  className="payment-icon-button"
                  onClick={() => void pollOnce(order.orderId)}
                >
                  <RefreshCw size={16} /> {paymentCopy.listenRefresh}
                </button>
              </div>
            )}
          </div>

          {!listenerOnline && (
            <p className="payment-alert payment-alert-error">
              <strong>{paymentCopy.listenFailed}</strong>
            </p>
          )}

          <div className="payment-pending-footer">
            <button type="button" className="msc-btn msc-btn-ghost" disabled={busy === "cancel"} onClick={cancelOrder}>
              {busy === "cancel" && <Loader2 className="payment-spin" size={15} />}
              {paymentCopy.listenCancelOrder}
            </button>
          </div>
        </div>
      )}

      {phase === "success" && (
        <div className="payment-listen-success" role="status">
          <ShieldCheck size={28} />
          <h3>{paymentCopy.listenSuccess}</h3>
        </div>
      )}

      {phase === "failed" && (
        <div className="payment-listen-failed">
          <p className="payment-alert payment-alert-error">
            <strong>{paymentCopy.listenFailed}</strong>
            <span>{paymentCopy.listenFailedHint}</span>
          </p>
          <div className="payment-listen-actions">
            {order && (
              <button
                type="button"
                className="msc-btn msc-btn-ghost"
                onClick={() => startPolling(order.orderId)}
              >
                <RefreshCw size={15} /> {paymentCopy.listenRefresh}
              </button>
            )}
            <button type="button" className="msc-btn msc-btn-primary" onClick={switchToManual}>
              {paymentCopy.listenFallback}
            </button>
          </div>
        </div>
      )}

      {notice && <p className="payment-message payment-message-success">{notice}</p>}
      {error && phase !== "pick" && <p className="payment-alert payment-alert-error">{error}</p>}
    </div>
  );
}
