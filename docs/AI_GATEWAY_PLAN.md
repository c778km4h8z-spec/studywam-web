# DeepSeek AI Gateway observability

## Scope and decisions

Route only production Worker DeepSeek chat completions through the authenticated Workers AI binding. No changes to prompts, model parameters, quota, billing, parsing, or existing retries. Search/fetch tools, Qwen, Typesafe and scripts remain direct.

Use AsyncLocalStorage at Worker fetch/queue/scheduled entry points to carry the optional binding and two plain vars into the shared DeepSeek transport. This avoids editing many callers and isolates concurrent invocations. Only the two DeepSeek transport exits use the helper; requestJson's Qwen path remains unchanged. With flag off or binding missing, pass the original URL/init directly to fetch.

The installed workerd/worker.mjs AiGateway.run declaration accepts a universal request and options containing signal, returning Promise<Response>. Pass the original signal and preserve the existing timeout scope; race cancellation defensively if the binding ignores the signal. Disable gateway cache and gateway retries (skipCache: true, maxAttempts: 1) to keep this observability-only. Fall back only on throw (unless aborted), >=500, 401/403/404. Return all other responses untouched; never fall back after handing out a body. Log one content-free structured warning on fallback.

## Ownership and checklist

| Batch | Executor | Branch | Status |
| --- | --- | --- | --- |
| G1 | Codex direct implementation and review | feat/ai-gateway | Complete (uncommitted) |

G1 files: cloudflare/api/ai/aiGateway.ts (new transport/context), cloudflare/api/types.ts (structural binding and vars), cloudflare/api/ai/deepseek-billing.js (two transport exits only), cloudflare/worker.ts (invocation context), wrangler.jsonc (binding and vars), test/ai-gateway.test.ts (new).

Acceptance: unchanged direct init/body/auth; gateway provider/endpoint/body/auth correct; disabled/missing-binding path direct; throw/status fallback policy; abort and timeout prevent fallback; streaming response identity/body preserved; invocations isolated. No secrets or dependencies. No commits, pushes, deployment, browser, build or full verify. Do not modify .codex-briefs/ or wrangler.release.generated.json.

## Validation scope

Only run node --experimental-strip-types --test test/ai-gateway.test.ts plus files found by rg -l "deepseek-billing" test/, test/compat-adapters.test.ts, test/i18n-cjk-ratchet.test.ts; npm run typecheck:cloudflare; git diff --check. Check patch applicability to 355d7f6b in /tmp/wt-355 without stashing.

## Implementation record

Implemented the transport helper, invocation context, structural binding type and plain configuration vars. The two existing DeepSeek transport exits now call the helper without changing caller signatures. The installed run type supports signal; defensive racing cancels late bodies and discarded fallback responses without waiting. An internal gateway timeout with a live caller signal still falls back; caller cancellation does not.

Validation: new test/ai-gateway.test.ts 29/29; selected DeepSeek/compat/CJK tests (including the new file selected by rg) 168/168; npm run typecheck:cloudflare and git diff --check passed. No full verify, full npm test, build, browser, paid model calls, commit, push or deployment. No forbidden files modified.

Both HEAD and release 355d7f6b have nodejs_compat with compatibility_date 2026-09-11. worker.ts, api/types.ts and deepseek-billing.js are identical across these baselines; wrangler.jsonc differs only in an unrelated three-line var/comment addition. A temporary git worktree was blocked by read-only .git metadata and escalation was denied; validate against a git archive snapshot in /tmp/wt-355 instead, without changing repository metadata or stashing. Full patch (all code, configuration, tests and documentation, including new files) applies cleanly: git apply --check /tmp/aigw.patch succeeds in the exported 355d7f6b snapshot.

Deviation: the user requested direct implementation after a capacity failure; the root completed the implementation and tests. This plan/record and a short ROADMAP status are retained because AGENTS.md requires them.

Android impact: server-side provider transport only; no packaged UI, auth, storage or external browser scripts changed. No database migration or production action in this task.
