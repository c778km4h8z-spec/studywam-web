import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createMemoryRouter } from "react-router-dom";
import { createServer } from "vite";

test("PaymentClaim cleanup uses Router replace navigation and preserves the rest of the URL", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { paymentClaimCleanupTarget } = await vite.ssrLoadModule("/src/payment/PaymentClaimPage.tsx");
    const source = await readFile(new URL("../src/payment/PaymentClaimPage.tsx", import.meta.url), "utf8");

    assert.match(source, /useLocation/);
    assert.match(source, /useNavigate/);
    assert.match(source, /navigate\(paymentClaimCleanupTarget\(location\), \{ replace: true \}\)/);
    assert.doesNotMatch(source, /(?:window\.)?history\.replaceState/);

    const initialLocation = {
      pathname: "/payment",
      search: "?payment-claim=abc&order=123&foo=bar&filter=active",
      hash: "#section",
    };
    const target = paymentClaimCleanupTarget(initialLocation);

    assert.deepEqual(target, {
      pathname: "/payment",
      search: "?foo=bar&filter=active",
      hash: "#section",
    });

    const router = createMemoryRouter([{ path: "*", element: null }], {
      initialEntries: ["/before", initialLocation],
      initialIndex: 1,
    });
    try {
      await router.navigate(target, { replace: true });

      // replace keeps the current entry and the Router location has the cleaned URL.
      assert.equal(router.state.historyAction, "REPLACE");
      assert.equal(router.state.location.pathname, "/payment");
      assert.equal(router.state.location.search, "?foo=bar&filter=active");
      assert.equal(router.state.location.hash, "#section");
      assert.doesNotMatch(router.state.location.search, /payment-claim|order/);

      // A following Router navigation must start from the cleaned location, not a stale query.
      await router.navigate({ pathname: "/account", search: "?next=1", hash: "#next" });
      assert.equal(router.state.historyAction, "PUSH");
      assert.equal(router.state.location.pathname, "/account");
      assert.equal(router.state.location.search, "?next=1");
      assert.equal(router.state.location.hash, "#next");

      // Going back once reaches the cleaned entry; going back again reaches the prior entry.
      // This verifies replace did not add a separate claim URL entry.
      await router.navigate(-1);
      assert.equal(router.state.location.pathname, "/payment");
      assert.equal(router.state.location.search, "?foo=bar&filter=active");
      await router.navigate(-1);
      assert.equal(router.state.location.pathname, "/before");
    } finally {
      router.dispose();
    }
  } finally {
    await vite.close();
  }
});
