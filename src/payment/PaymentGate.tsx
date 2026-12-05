import { PaymentHeading, PaymentPresubmit, PaymentOrderDetails } from "./PaymentGateParts.tsx";
import { ListenPaySection } from "./ListenPaySection.tsx";
import type { PaymentOrder, AdvanceStatus } from "./paymentGateTypes.ts";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { buildClaimUrl, createPaymentOperationId, listenChannelAvailability, listenPaymentRequest, paymentRequest } from "./api.js";
import type { ListenChannel, ListenChannelAvailability, ListenOrder } from "./api.js";
import { compressPaymentProof } from "./image.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { AUTH_SESSION_MESSAGE } from "../auth/sessionRequest.ts";
import { paymentCopy } from "../copy/payment.ts";


interface PaymentGateProps {
  existingOrderId?: string;
  onActivated?: (data?: unknown) => void;
  onEntitlementChanged?: (data?: unknown) => void | Promise<void>;
  planKey?: string | null;
  topupKey?: string | null;
  paymentKind?: string;
  planLabel?: string;
  qrPath?: string;
  amountCents?: number;
  paymentAvailable?: boolean;
  queuedSubscription?: boolean;
  /** 监听式自动支付入口（vmq 协议兼容）。仅全新订阅可用，默认关闭以不影响现有流程。 */
  listenPaymentAvailable?: boolean;
  /** 支付宝收款码占位路径；正式码到位后替换。 */
  alipayQrPath?: string;
  /** 微信收款码路径；由代码管家另外提交 public/payment-qr-wechat.png。 */
  wechatQrPath?: string;
}

export default function PaymentGate({
  existingOrderId,
  onActivated,
  onEntitlementChanged,
  planKey = null,
  topupKey = null,
  paymentKind = "legacy",
  planLabel = paymentCopy.defaultPlan,
  qrPath = "/payment-qr.png",
  amountCents = 0,
  paymentAvailable = true,
  queuedSubscription = false,
  listenPaymentAvailable = false,
  alipayQrPath = "/payment-qr-alipay.png",
  wechatQrPath = "/payment-qr-wechat.png",
}: PaymentGateProps) {
  const { accessToken, refreshSession, clearSession } = useAuth();
  const [order, setOrder] = useState<PaymentOrder | null>(null);
  const [checking, setChecking] = useState(true);
  const [proofDataUrl, setProofDataUrl] = useState("");
  const [activationCode, setActivationCode] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [qrError, setQrError] = useState("");
  const [advanceStatus, setAdvanceStatus] = useState<AdvanceStatus | null>(null);
  const [advanceGranted, setAdvanceGranted] = useState(false);
  const [pendingOrderBlocked, setPendingOrderBlocked] = useState(false);
  // 监听式自动支付只面向全新订阅（不含补充包/升级补差价/已有订单跟进）。
  const [payMode, setPayMode] = useState<"listen" | "manual">("listen");
  // 监听通道：默认支付宝；可用性由服务端 /api/listen-payment/channels 决定。
  const [listenChannel, setListenChannel] = useState<ListenChannel>("alipay");
  const [channelAvailability, setChannelAvailability] = useState<ListenChannelAvailability | null>(null);
  const listenOrderRef = useRef<ListenOrder | null>(null);
  const orderLookupKeyRef = useRef("");
  const operationIdsRef = useRef(new Map<string, string>());

  // 只有全新订阅（不是补充包、不是升级补差价）审核通过时才跳过一次性激活链接直接
  // 开通；升级/补充包继续走激活链接。是否能预支由最终提交审核时的服务端判断决定。
  const instantOnApprove = existingOrderId
    ? Boolean(order?.planKey) && !order?.topupKey && order?.paymentKind === "new"
    : Boolean(planKey) && !topupKey && paymentKind === "new";

  const paymentAuth = {
    accessToken,
    getSession: refreshSession,
    onAuthRetry: () => setError(AUTH_SESSION_MESSAGE),
    onAuthFailure: clearSession,
  };

  // 监听通道可用性：服务端说了算（key 已配置 + 5 分钟内有心跳）。
  // 只有全新订阅才查；任一通道不可用就隐藏，两个都不可用回落到人工审核。
  useEffect(() => {
    const eligible = listenPaymentAvailable && !existingOrderId && !topupKey && paymentKind === "new" && Boolean(planKey);
    if (!eligible || !accessToken) {
      setChannelAvailability(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const result = await listenChannelAvailability(paymentAuth);
        if (cancelled) return;
        setChannelAvailability(result);
        // 默认通道：支付宝优先；当前通道不可用时切到可用的。
        setListenChannel((current) => {
          if (result[current]) return current;
          if (result.alipay) return "alipay";
          if (result.wechat) return "wechat";
          return current;
        });
      } catch {
        if (!cancelled) setChannelAvailability({ wechat: false, alipay: false });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenPaymentAvailable, accessToken, planKey, topupKey, paymentKind, existingOrderId]);

  // 切换监听通道：先尽力取消旧通道的单（金额唯一索引按通道隔离，
  // 但同用户的待支付单会挡新单），再重建。
  const switchListenChannel = async (next: ListenChannel): Promise<void> => {
    if (next === listenChannel) return;
    const old = listenOrderRef.current;
    listenOrderRef.current = null;
    if (old) {
      try {
        await listenPaymentRequest(`/order/${encodeURIComponent(old.orderId)}/cancel`, {
          method: "POST",
          ...paymentAuth,
        });
      } catch {
        // 取消失败也不挡切换；旧单 24h 后自动过期，且金额索引按通道隔离。
      }
    }
    setListenChannel(next);
  };

  const operationIdFor = (key: string): string => {
    const existing = operationIdsRef.current.get(key);
    if (existing) return existing;
    const operationId = createPaymentOperationId();
    operationIdsRef.current.set(key, operationId);
    return operationId;
  };

  const forgetOperationId = (key: string): void => {
    operationIdsRef.current.delete(key);
  };

  const matchesSelection = (found: PaymentOrder): boolean =>
    topupKey ? found.topupKey === topupKey : found.planKey === planKey;

  const updateFromResponse = (data: Record<string, unknown>): void => {
    setOrder((data.order as PaymentOrder) || null);
    setAdvanceStatus((data.advance as AdvanceStatus) || null);
    setAdvanceGranted(Boolean(data.advanceGranted || (data.advance as AdvanceStatus)?.tier));
  };

  // 查到订单后统一落状态。待核对订单即使跟当前这张卡片选的套餐不是同一个，
  // 也要照常显示出来——只是多一条提示，绝不能因为"选的不是它"就把订单藏起来，
  // 那正是之前用户卡死的原因：出口存在，但站在死角里。
  const applyOrderLookup = (data: Record<string, unknown>): void => {
    updateFromResponse(data);
    const found = data.order as PaymentOrder;
    setPendingOrderBlocked(
      Boolean(
        !existingOrderId && found
          && (["created", "pending_review"] as string[]).includes(found.status || "")
          && !matchesSelection(found)
      )
    );
  };

  useEffect(() => {
    setOrder(null);
    setChecking(true);
    setProofDataUrl("");
    setActivationCode("");
    setError("");
    setNotice("");
    setQrError("");
    setAdvanceStatus(null);
    setAdvanceGranted(false);
    setPendingOrderBlocked(false);
  }, [planKey, topupKey, paymentKind, existingOrderId]);

  useEffect(() => {
    if (!accessToken || !paymentAvailable) {
      setChecking(false);
      return undefined;
    }
    const requestKey = `${accessToken}:${paymentAvailable}:${planKey || ""}:${topupKey || ""}:${paymentKind}:${existingOrderId || ""}`;
    if (orderLookupKeyRef.current === requestKey) return undefined;
    orderLookupKeyRef.current = requestKey;
    (async () => {
      try {
        // 只读检查有没有正在进行的订单，不会创建任何记录——选套餐、看收款码
        // 全部是纯前端状态，真正落库要等用户点"我已付款"。
        const data = await paymentRequest(existingOrderId ? "getStatus" : "getMyOrder",
          existingOrderId ? { orderId: existingOrderId } : { topup: Boolean(topupKey) }, paymentAuth);
        if (orderLookupKeyRef.current !== requestKey) return;
        applyOrderLookup(data);
      } catch (requestError) {
        if (orderLookupKeyRef.current === requestKey) setError((requestError as Error).message);
      } finally {
        if (orderLookupKeyRef.current === requestKey) setChecking(false);
      }
    })();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, paymentAvailable, planKey, topupKey, paymentKind, existingOrderId]);

  useEffect(() => {
    if (!["pending_review", "approved", "code_issued"].includes(order?.status || "")) return undefined;
    const timer = window.setInterval(() => refreshStatus({ quiet: true }), 6000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, order?.orderId, order?.status]);

  const refreshStatus = async ({ quiet = false }: { quiet?: boolean } = {}): Promise<void> => {
    const orderId = order?.orderId || existingOrderId;
    if (!orderId) return;
    if (!quiet) {
      setBusy("refresh");
      setError("");
    }
    try {
      const data = await paymentRequest("getStatus", { orderId }, paymentAuth);
      updateFromResponse(data);
      const found = data.order as PaymentOrder;
      if (found.status === "activated") onActivated?.(data);
    } catch (requestError) {
      if (!quiet) setError((requestError as Error).message);
    } finally {
      if (!quiet) setBusy("");
    }
  };

  const cancelExistingOrder = async (): Promise<void> => {
    if (busy) return;
    setBusy("cancel");
    setError("");
    const operationKey = `cancel:${order?.orderId || topupKey || planKey || "current"}`;
    try {
      await paymentRequest(
        "cancelOrder",
        {
          topup: Boolean(topupKey),
          orderId: order?.orderId,
          operationId: operationIdFor(operationKey),
        },
        paymentAuth
      );
      forgetOperationId(operationKey);
      setPendingOrderBlocked(false);
      setOrder(null);
      setAdvanceStatus(null);
      setProofDataUrl("");
      setChecking(false);
      try {
        await onEntitlementChanged?.();
      } catch {
        // 取消订单成功后权益刷新只是改善当前画面的最佳努力，不阻断取消结果。
      }
      setNotice(existingOrderId ? paymentCopy.orderResolved : paymentCopy.cancelled);
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const chooseProof = async (file: File | undefined): Promise<void> => {
    setError("");
    setNotice("");
    try {
      setProofDataUrl(await compressPaymentProof(file as File));
    } catch (imageError) {
      setProofDataUrl("");
      setError((imageError as Error).message);
    }
  };

  // 订单建立后先登记凭证；这个动作只写入凭证元数据，不会把订单推进到审核中。
  const attachProof = async (): Promise<void> => {
    if (busy || !proofDataUrl || !order?.orderId) return;
    setBusy("attach");
    setError("");
    setNotice("");
    const operationKey = `attach-proof:${order.orderId}`;
    try {
      const data = await paymentRequest(
        "attachProof",
        {
          orderId: order.orderId,
          topup: Boolean(topupKey),
          proofDataUrl,
          operationId: operationIdFor(operationKey),
        },
        paymentAuth
      );
      forgetOperationId(operationKey);
      updateFromResponse(data);
      setProofDataUrl("");
      setNotice(paymentCopy.proofAttached);
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const finalizePaymentSubmission = async (): Promise<void> => {
    if (busy || !order?.orderId || !order.proofRegistered) return;
    setBusy("finalize");
    setError("");
    setNotice("");
    const operationKey = `finalize:${order.orderId}`;
    try {
      const data = await paymentRequest(
        "finalizePaymentSubmission",
        {
          orderId: order.orderId,
          operationId: operationIdFor(operationKey),
        },
        paymentAuth
      );
      forgetOperationId(operationKey);
      updateFromResponse(data);
      setProofDataUrl("");
      if (data.advanceGranted) {
        try {
          await onEntitlementChanged?.(data);
        } catch {
          // 订单状态和预支额度已经在服务端一次性提交；摘要刷新失败不回滚结果。
        }
        setNotice(
          paymentCopy.submittedFor(Boolean(instantOnApprove))
        );
      } else {
        setNotice(paymentCopy.submitted);
      }
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const submitPayment = async (): Promise<void> => {
    if (busy) return;
    if (!window.confirm(paymentCopy.confirmPaid)) return;
    setBusy("submit");
    setError("");
    setNotice("");
    const operationKey = `submit:${topupKey || planKey || "legacy"}:${paymentKind}`;
    try {
      const data = await paymentRequest(
        "submitPayment",
        {
          ...(topupKey ? { topupKey } : { planKey, paymentKind }),
          operationId: operationIdFor(operationKey),
        },
        paymentAuth
      );
      forgetOperationId(operationKey);
      setPendingOrderBlocked(false);
      updateFromResponse(data);
      setNotice(paymentCopy.orderCreated);
    } catch (requestError) {
      if ((requestError as { reason?: string }).reason === "pending_order_exists") {
        setPendingOrderBlocked(true);
        // 把那笔占着名额的订单拉回来显示，用户才能就地补图或取消，
        // 而不是只看到一句"你有一笔订单正在核对中"然后无处可去。
        try {
          const existing = await paymentRequest(
            "getMyOrder",
            { topup: Boolean(topupKey) },
            paymentAuth
          );
          applyOrderLookup(existing);
          // The server said an order is in progress but none can be found (for example a database rule that still
          // counts a closed order): say so instead of leaving the page silently unchanged.
          if (!existing?.order) setError((requestError as Error).message);
        } catch {
          setError((requestError as Error).message);
        }
      } else {
        setError((requestError as Error).message);
      }
    } finally {
      setBusy("");
    }
  };

  const activate = async (): Promise<void> => {
    if (!activationCode.trim() || !order || busy) {
      if (!activationCode.trim()) setError(paymentCopy.codeRequired);
      return;
    }
    setBusy("activate");
    setError("");
    const operationKey = `activate:${order.orderId}`;
    try {
      const data = await paymentRequest("activate", {
        orderId: order.orderId,
        activationCode,
        operationId: operationIdFor(operationKey),
      }, paymentAuth);
      forgetOperationId(operationKey);
      setOrder(data.order as PaymentOrder);
      onActivated?.(data);
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const copyText = async (text: string | undefined, successMessage: string): Promise<void> => {
    try {
      // 调用方传进来的订单号/链接在理论上可能缺失（undefined），writeText 会照原样抛错，
      // 由下面的 catch 兜底成"复制失败"，行为和迁移前一致。
      await navigator.clipboard.writeText(text as string);
      setNotice(successMessage);
    } catch {
      setError(paymentCopy.copyFailed);
    }
  };

  const claimUrl = order?.claimToken ? buildClaimUrl(order.orderId, order.claimToken) : "";
  const showPresubmit = !order || order.status === "rejected";
  // 监听式自动支付只面向全新订阅（不含补充包/升级补差价/已有订单跟进）。
  const listenAvailable =
    listenPaymentAvailable && !existingOrderId && !topupKey && paymentKind === "new" && Boolean(planKey);
  const availableListenChannels = channelAvailability
    ? (["alipay", "wechat"] as ListenChannel[]).filter((c) => channelAvailability[c])
    : [];
  // 任一通道不可用就隐藏；两个都不可用时回到人工审核通道。
  const showListen = listenAvailable && showPresubmit && payMode === "listen" && availableListenChannels.length > 0;
  const listenQrPath = listenChannel === "alipay" ? alipayQrPath : wechatQrPath;

  return (
    <section className="payment-gate" aria-live="polite">
      {!existingOrderId && <PaymentHeading topupKey={topupKey} planLabel={planLabel} paymentKind={paymentKind}
        queuedSubscription={queuedSubscription || order?.maxGiftQueued === true} instantOnApprove={instantOnApprove} order={order} advanceGranted={advanceGranted}
      />}

      {!paymentAvailable ? (
        <div className="payment-alert payment-alert-error">
          <strong>{paymentCopy.unavailableTitle}</strong>
          <span>{paymentCopy.unavailableBody}</span>
        </div>
      ) : checking ? (
        <div className="payment-loading">
          <Loader2 className="payment-spin" size={18} />
          <span>{paymentCopy.checking}</span>
        </div>
      ) : existingOrderId && showPresubmit ? (
        <p>{order?.status === "rejected" ? paymentCopy.status.rejected : notice || error ? "" : paymentCopy.noExistingOrder}</p>
      ) : showPresubmit ? (
        <>
          {listenAvailable && (
            <div className="payment-listen-tabs" role="tablist" aria-label={paymentCopy.listenTabAuto}>
              <button
                type="button"
                className={`payment-listen-tab${payMode === "listen" ? " active" : ""}`}
                role="tab"
                aria-selected={payMode === "listen"}
                onClick={() => setPayMode("listen")}
              >
                {paymentCopy.listenTabAuto}
              </button>
              <button
                type="button"
                className={`payment-listen-tab${payMode === "manual" ? " active" : ""}`}
                role="tab"
                aria-selected={payMode === "manual"}
                onClick={() => setPayMode("manual")}
              >
                {paymentCopy.listenTabManual}
              </button>
            </div>
          )}
          {showListen ? (
            <>
              {availableListenChannels.length > 1 && (
                <div className="payment-listen-channels" role="tablist" aria-label={paymentCopy.listenChannelPick}>
                  {availableListenChannels.map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="tab"
                      aria-selected={listenChannel === c}
                      className={`payment-listen-channel${listenChannel === c ? " active" : ""}`}
                      onClick={() => void switchListenChannel(c)}
                    >
                      {c === "alipay" ? paymentCopy.listenChannelAlipay : paymentCopy.listenChannelWechat}
                    </button>
                  ))}
                </div>
              )}
              <ListenPaySection
                key={listenChannel}
                planKey={planKey || ""}
                planLabel={planLabel}
                channel={listenChannel}
                qrPath={listenQrPath}
                auth={paymentAuth}
                onOrderChange={(order) => {
                  listenOrderRef.current = order;
                }}
                onActivated={() => {
                  refreshStatus();
                  if (onActivated) onActivated();
                }}
                onSwitchToManual={() => setPayMode("manual")}
              />
            </>
          ) : (
            <PaymentPresubmit order={order} qrPath={qrPath} planLabel={planLabel}
              setQrError={setQrError} qrError={qrError} amountCents={amountCents}
              proofDataUrl={proofDataUrl} chooseProof={chooseProof} busy={busy} submitPayment={submitPayment}
            />
          )}
        </>
      ) : (
        <PaymentOrderDetails queuedSubscription={queuedSubscription || order?.maxGiftQueued === true}
          order={order} copyText={copyText} instantOnApprove={instantOnApprove}
          pendingOrderBlocked={pendingOrderBlocked} busy={busy} refreshStatus={refreshStatus}
          proofDataUrl={proofDataUrl} chooseProof={chooseProof} attachProof={attachProof}
          finalizePaymentSubmission={finalizePaymentSubmission} cancelExistingOrder={cancelExistingOrder}
          advanceStatus={advanceStatus} advanceGranted={advanceGranted} topupKey={existingOrderId && typeof order.topupKey === "string" ? order.topupKey : topupKey}
          planLabel={planLabel} claimUrl={claimUrl} activationCode={activationCode}
          setActivationCode={setActivationCode} activate={activate} onNewOrder={existingOrderId ? undefined : () => setOrder(null)}
        />
      )}

      {notice && <p className="payment-message payment-message-success">{notice}</p>}
      {error && (
        <div className="payment-message payment-message-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => (order || existingOrderId ? refreshStatus() : setChecking(false))}>
            {paymentCopy.retry}
          </button>
        </div>
      )}
    </section>
  );
}
