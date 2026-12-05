# P5 — image Q&A performance work packages

## Current checkpoint (2026-09-16, uncommitted)

The package 1/2 sections below record their original checkpoints, not the current
absence of streaming. Package 3 is now integrated locally through Cloudflare
admission/execution, provider SSE, browser buffering and Chat/Solve/ordinary
Explain follow-up hooks. P5 as a whole is **not yet declared complete**. Native
Worker runtime/recovery and browser image-stream delivery checks now pass
locally. The departure lifecycle gap is now covered: in-flight partial text is
saved and marked incomplete before replacing a conversation, not only on
explicit Stop. Local/mock implementation and verification are complete at this
checkpoint; paid/live/R2/device acceptance remains separately gated. This is not
a claim that the new path is deployed or that production latency improved.

- `STUDY_IMAGE_STREAM_ENABLED=1` admits ordinary Cloudflare image jobs to the
  existing durable job lifecycle with a direct SSE delivery mode. Off/default,
  structured checks, batch and Netlify retain their existing Queue paths.
- The client opens the admitted original job's stream, queries that same job
  after interruption, and never blindly resubmits to Queue. Stable
  session/user-message generation identities and durable terminal receipts
  prevent storage retries from starting another generation.
- Visible deltas exclude internal title/evaluation/reasoning material. Normal
  EOF without successful completion is not done. Incomplete text remains in the
  original conversation and is explicitly marked incomplete. Successful result
  storage retries reuse the result rather than invoking the model again.
- Mounted hook tests cover Chat/Solve/Explain partial delivery, stop, retry,
  save failure, session switching and P4 incomplete-record round trips. Mock
  client/server tests cover admission, original job recovery and reference
  errors. These are not paid provider or real cross-device tests.
- No speculative authentication/billing cache or query parallelization was
  added. Production latency and improvement percentages remain unmeasured.

### Added runtime and browser evidence (2026-09-16)

- `test/study-image-stream-worker.test.ts` bundles the actual Cloudflare Worker
  entry/router/native handler and runs in local workerd through Miniflare.
  Every outbound fetch is intercepted: mock auth/database/provider, no live
  network passthrough. It verifies authentication/ownership, actual multimodal
  provider body (unchanged high reasoning), visible SSE delta while the
  provider is still open, durable final result, one generation and one settle.
- Server tests inject final job-response storage failure after a parsed result
  and billing receipt exist. The stream emits error, not done; subsequent
  original-job status reads retry storage and recover the result, without
  another provider invocation or settlement. Concurrent stream connections
  retain a single atomic execution claim.
- `test/browser/p5-image-stream.html` uses production ChatPage/useChatThread,
  studyApi/imageReplyJob, 40ms buffering, WorkingLineTranscript, MathText,
  ConversationScroll and composer. Only fetch/storage are mock boundaries;
  the test panel is not shipped product UI. Its synthetic picture is not user
  data. The mock journal validates P4 text canonical format, but is **not** an
  R2, actual IndexedDB, real entitlement or billing acceptance test.
- In the real local Chromium browser: before completion, visible body and
  rendered math existed with provider=running, busy=true and saves=0. On
  completion the saved and visible texts, conversationId and messageId matched.
- After a simulated P4-confirmed image receipt, ordinary follow-ups used the
  production reference conversion: three generations plus one recovery submit
  produced one inline-image transmission and three reference transmissions.
  The canonical conversation still contained the image. The first round, when
  no confirmed reference existed, deliberately retained the inline fallback.
- Closing the live channel queried the same running job, preserving the
  partial body. Stop saved it as incomplete. Completing that original mock
  job and explicitly retrying recovered the final result with the same
  assistant ID; generation/connection counts remained unchanged by recovery.
- A completed reply with injected save failure showed the explicit save
  error; retry increased saves from 4 to 5 while submits=4, generations=3 and
  connections=3 stayed fixed. No unexpected fetch was allowed by the fixture.
- Browser testing exposed a stop delay during polling sleep. The production
  timer is now abortable (and its listener/timer cleaned up), so stopping need
  not wait for the next poll. The added client test exercises the real timer,
  not an injected zero-delay pause. Browser retest immediately showed
  busy=false, savedIncomplete=true, original job unchanged.
- A retained partial or successful-but-unsaved answer no longer adds the
  misleading "message was not sent" failure node. Mounted rendering tests
  preserve that node for the actual unsent case. No node evaluation/color
  rules or refund semantics were changed.

Responsive browser geometry for the stopped-chat fixture, after viewport
events settle (CSS px; not a real keyboard):

| Viewport | Scroller client width × height | Composer bottom |
| --- | --- | --- |
| 1440 × 900 | 1136 × 698 | 876 |
| 820 × 1180 | 748 × 956 | 1160 |
| 820 × 590 | 748 × 366 | 570 |
| 390 × 844 | 354 × 588 | 766 |
| 390 × 420 | 354 × 164 | 342 |

Root scroll remained zero, the composer input stayed visible at settled sizes,
and overflowing chat remained a separate scroll region. The chat fixture
retains existing mobile navigation space; it is not evidence for Safari/PWA
keyboard attachment or an additional layout change. Temporary browser tabs
and viewport overrides were cleaned up.

### Departure checkpoint and final local verification

- Chat, Solve and ordinary Explain replies share a one-shot departure gate.
  Before switching, it freezes the original assistant ID/body, marks an
  unfinished reply incomplete, aborts the old subscription and awaits local
  persistence under the original account/session. It never saves per token.
- Save failure keeps the original session and partial text visible. Retry only
  saves that snapshot. Concurrent destination changes share one save and only
  the latest destination may continue. Existing request-generation and account
  guards still prevent late callbacks from writing into a different session.
- `visibilitychange`/`pagehide` request the same checkpoint on suspension. This
  is best-effort local persistence, not guaranteed execution after OS process
  termination, offline completion, or replay of missing SSE deltas.
- Structured question extraction does not acquire an ordinary-reply departure
  checkpoint. A regression found during verification initially blocked the
  next teaching step after extraction; the ordinary-only guard fixes it, and
  the existing structured extraction/confirmation lifecycle tests pass.
- The stream-open timing header is built after adoption of an existing durable
  job ID, so submit/recovery/open use the adopted diagnostic identity rather
  than the initially proposed one.
- Mounted hook suite: 22 tests cover all three hooks, including suspension,
  departure, blocked switch on save failure, rapid destinations, stop, original
  recovery, save-only retry and late-stream isolation. Restoration uses the
  real history deserializer with original image positions and message IDs.
- Local Chromium departure scenario: a simulated failed save kept the original
  session and partial body. Save-only retry then allowed switching; restoring
  the saved session recovered the same assistant ID, image and incomplete
  marker. Finishing the original mock job and retrying yielded identical saved
  and visible final text, with provider generations and stream connections
  both still 1. Unexpected fetch count remained 0. The test tab was closed and
  viewport override reset. This was not a real storage/provider/device test.
- Full `npm run verify`: **1129 tests passed, 0 failed**, all four TypeScript
  configurations and production/PWA build passed. `git diff --check` passed.
  The latest implementation verification log at this checkpoint is
  `/tmp/studywam-p5-verify-final-audit.log` (exit 0); earlier failed runs are superseded.
  Existing bundle-size warnings are not represented as a clean warning-free
  build. Rename/viewport focused recheck separately passed 29/29.

### Requirement-to-evidence audit

| Requirement | Current evidence | Remaining acceptance |
| --- | --- | --- |
| Content-free correlated timing; first actual answer, not headers/reasoning | `study-timing`, `answer-visibility` tests; real client/provider adapter instrumentation | Production per-stage measurements and physical-device display timing |
| Exact-version image reuse and ownership | `attachment-references` tests; browser confirmed-reference sequence; server byte/hash checks | Real private R2 objects and real entitled accounts |
| Body arrives before generation ends, including historical images | Native Worker/workerd, client and mounted hook tests; Chromium provider-open scenario | Actual provider multimodal SSE latency |
| No duplicate generation/settlement on interruption or retry | Concurrent claim, EOF, cancellation, status recovery and finalization-outage tests | Real disconnect/Worker lifetime and ledger observation |
| Same final text, conversation and message IDs; full P4 state | Hook restore/save tests; P4 cloud tests including images and red/teal target IDs | Authenticated cross-device cloud round trip |
| Plus and structured/batch behavior unchanged | Plus upload denial/text-only backup; 30-record read window; Queue admission and extraction regression tests in full verify | Real account entitlement checks; no new Plus temporary-reference API was found |
| Switching/background cannot corrupt another conversation | Departure checkpoint/race tests and Chromium save-failure/resume scenario | iOS background suspension; force-kill persistence is not guaranteed |
| Rollback without losing accepted work | Flag-off Queue admission; accepted stream job completion after flag disable | Approved environment rollout/rollback smoke |
| No UI/keyboard regressions | DOM focus tests and responsive browser geometry below | iPhone/iPad Safari/PWA soft keyboard and rename acceptance |

### Live gate (not authorized or executed)

Local release preflight (read-only, 2026-09-16): `wrangler.jsonc` targets
`studywam-candidate`, serves `dist`, and binds the existing candidate-named R2
buckets and Queue. It contains no separate `env` test configuration. Its name
is **not** evidence of isolation: the earlier route audit below associated
`studywam.com` with this Worker. Reconfirm live bindings before any approved
release; do not describe deployment to this target as staging by default.

The local `vars` block does not set `STUDY_IMAGE_STREAM_ENABLED`,
`STUDY_IMAGE_REUSE_ENABLED`, or `STUDY_TIMING_ENABLED`. These server flags are
global, not a per-test-account rollout. Code publication and flag activation
are distinct steps requiring an approved scope. Inspect existing remote
variables/routes first and preserve unrelated settings. An off/default deploy
does not demonstrate image streaming or reference reuse. Disabling admission
leaves accepted original stream jobs recoverable; it is not a promise that an
arbitrary old Worker version understands newly admitted jobs. Prefer the tested
feature-off path while draining accepted jobs rather than assuming an old-code
rollback is data-neutral. Do not add an isolated environment or duplicate
resources without approval.

Use one non-personal synthetic image and the same question sequence in a
baseline and candidate run. Per run: one image question, two ordinary follow-ups
with that historical image, and one text-only control. That is **8 total real
provider invocations**, including any replacements/retries, sequentially. This
is an initial paired observation, not enough samples for a general speed-up
percentage. Do not change the model, high reasoning, image quality or billing
reservations to make a test cheaper.

Before execution, obtain explicit approval of the exact deployment target,
test account/tier and a monetary ceiling calculated from current official
pricing and actual request limits. Recheck the live model/rates before each
test batch, count attempted calls, and stop if the next call cannot fit the
remaining conservative budget or its previous billing outcome is uncertain.
Deployment and paid testing are separate permissions. No previous P4 release
permission is treated as authorization to publish P5. Capture only numeric
timings/IDs and synthetic content; never expose credentials or student data.

Proposed provider-only ceiling for approval: **CNY 45 for at most 8 calls**.
The official pricing page's indexed table checked on 2026-09-16 lists peak
Flash cache-miss input at CNY 2/million and output at CNY 8/million:
<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>. Direct page retrieval
timed out; recheck rates and actual deployed model before execution. A deliberately
conservative bound using the local 1,048,576-token context and 384,000-token
request output ceiling separately is
`8 * (1.048576 * 2 + 0.384 * 8) = CNY 41.353216`; the shared context limit makes
this an overestimate, not expected usage. This is a test stop budget, not a new
provider-side hard limit, not a cap on unrelated account use, and excludes
Cloudflare/R2 infrastructure charges. No budget or deployment is approved yet.

Real Plus entitlement, cross-device R2 restore, cancellation billing and
iPhone/iPad keyboard tests remain explicit acceptance items; the 8-call
performance sample alone cannot certify all of them. Server-wait optimization
is deliberately deferred until measurements identify a real bottleneck.

### User-authorized UI follow-up: rename viewport and node alignment

The user corrected the trigger: opening the three-dot menu is not the reported
failure; selecting **Rename** is. The reported environment is iOS PWA with or
without an already-open keyboard. Safari browser-mode fixed layout is also in
scope. No real iOS failure was reproduced by this agent.

Code findings and narrow changes:

- The conversation-header InlineRename previously used a 13px input and plain
  autofocus. Its input now has a 16px floor regardless of primary pointer type
  (including iPads with trackpads); the header opts into stable callback-ref
  focus with `preventScroll`. Typing/re-rendering does not repeat focus.
- The menu focus lifecycle explicitly returns to its trigger, not a stale
  composer. Its sheet uses the visible viewport bounds. These are defensive
  focus-chain measures, not a claim that opening the menu reproduced the bug.
- Viewport synchronization ignores non-unit zoom scale instead of treating
  zoom as keyboard shrinkage. Window resize and pageshow refresh measurements;
  there is no global scroll reset or forced zoom reset.
- Normal Working Line marks were 3.8125px above the phone question first-line
  centre. Their offset now derives from the actual shared typography tokens;
  desktop ordinals share the circle centre. Expanded historical rows anchor
  their marks to the first line, not the centre of the entire turn. Leading
  rich-text heading/list margins no longer introduce an extra top gap. Learning
  state/color/shape semantics are unchanged.

Local browser evidence (Chromium responsive viewport, **not iOS Safari/PWA**):

| Viewport | Conversation client width × height | Composer bottom |
| --- | --- | --- |
| 390 × 844 | 354 × 659 | 836 |
| 390 × 420 | 354 × 235 | 412 |
| 820 × 1180 | 748 × 982 | 1172 |
| 820 × 590 | 748 × 392 | 582 |
| 1440 × 900 | 1136 × 688 | 892 |
| 1194 × 500 | 890 × 288 | 492 |

All measurements are CSS pixels from the synthetic real-SolvePage fixture.
Conversation overflow remained scrollable, root scroll stayed 0 and composers
stayed within the tested viewport. Bottom anchoring stayed within 0.5px. A
phone historical anchor at scrollTop 610.5 / visible offset 11 stayed unchanged
through 844 → 420 → 844 height changes. Rename input computed to 16px; cancel
and save worked and a pre-existing composer draft remained intact. Ordinary,
bold, heading and inline-formula lead rows had 0px circle/first-line-box centre
error; expanded historical samples likewise aligned at 15.3125px rather than
mid-turn. Screenshots were inspected; test tabs and viewport override cleaned up.

The focused DOM tests cover both initially focused/unfocused composer states,
menu focus, rename focus options, no repeat focus on render, save/cancel, zoom
guard and resize/pageshow cleanup. Impeccable hardening was limited to these
interaction/typography fixes; its changed-UI detector reported no findings.

Manual acceptance still required after a separately approved release: iPhone
and iPad, Safari and installed PWA, keyboard initially closed/open; rename a
conversation, type, save/cancel, then scroll history and refocus the composer.
Verify no involuntary scale change, no blank displaced shell, stable header,
composer above keyboard, retained draft and readable first-line marks. Safari
toolbar show/hide and iPad rotation must also be checked on-device. Desktop
viewport resize is not evidence for real software-keyboard animation or iOS
focus-zoom behavior. No deployment or paid call was performed.

## Baseline and scope (2026-09-16)

- Local starting HEAD: `d211bb4ecde8f59b485fb5048236cf14ebb35452` (`p4`). Worktree was clean before this package.
- P4 acceptance: explicitly confirmed by the user. This is not a fresh independent cross-device acceptance claim.
- Preserve P1–P4, inference parameters, image compression policy, canonical history, billing, Queue recovery, and responsive layout.
- No commit, push, deployment, migration, paid model invocation, bucket mutation or Netlify deletion by this work package.
- Netlify retirement is a separate plan after P5, per the latest user instruction.

## Package 1 — measurement

### Route audit

Read-only live checks, not an authenticated AI latency benchmark:

| Entry | Observed behavior / code path |
| --- | --- |
| `studywam.com/api/study-reply-status` | 401 without credentials; Cloudflare response |
| `studywam.com/api/study-reply-status` | 401 without credentials; Cloudflare response |
| `study-wam.netlify.app/api/study-reply-status` | 401 without credentials; Netlify response / Netlify request headers |
| Cloudflare `studywam.com` domain binding | `studywam-candidate`, production environment |
| Current version when checked | `2731701a-7d4c-42c4-9415-dfe7838b53e3`, 100%; deployment `11e9aefc-3a10-461e-b6a0-bec27299ebbd` |

The live version changed outside this work package; none of these checks proves that this uncommitted timing code is deployed.

Browser calls use relative `/api/...` URLs. Cloudflare native routes handle both `/api` and legacy `/.netlify/functions` aliases on the Cloudflare origin. The separate Netlify site still rewrites `/api/*` to its functions. There is no automatic Worker-to-Netlify inference fallback in the inspected router. Both provider adapters therefore retain compatible instrumentation until that site is retired.

### Confirmed code-path waiting (not production timing percentages)

- Any image anywhere in the model context, including a historical image in a text follow-up, selects `study-reply-submit → Queue/background worker → study-reply-status`.
- Queue answers use complete provider results, not incremental visible tokens. Polling normally sleeps 1500 ms; transient retries use bounded backoff. One must not describe that interval as measured average extra latency.
- The direct, ordinary text path already uses SSE and a 40 ms UI buffer. Structured extraction/checking retains its existing paths.
- Full image bytes still travel in those image request payloads. Reference reuse and image SSE are not implemented by package 1.
- Duplicate work/queries are not removed speculatively; attribution needs representative measurements first.

### Diagnostic contract

Diagnostics are off by default:

- Browser: explicitly set session storage `studywam:timing` to `1` to enable local console events. Remove it to disable. An injected `onTiming` sink is used in tests.
- Server: `STUDY_TIMING_ENABLED=1` enables allowlisted structured logs. The native Queue adapter propagates this to its reused job handlers. No remote setting is changed here.
- Headers carry a UUID `x-study-request-id`; Queue spans use the durable job ID, including resumed IDs. `spanId` separates browser, submit, status, worker, and recovery spans. An adopted existing task can change the diagnostic request ID; this does not change the execution identity or deduplication payload.
- Only stage, UUID correlation, runtime, numeric durations and outcome are emitted. No body, image, account ID, key, token, URL, exception text, reasoning or answer is emitted by these new timing events.
- Diagnostic sinks throwing cannot change a successful answer or storage result. Request-local AsyncLocalStorage separates concurrent server spans.
- No new remote telemetry service or persisted timing field in canonical history is introduced.

Stages distinguish image preparation; request/response roundtrips; auth/product mode/feature checks; reservation/provider-start/settlement; first-claim DB queue wait; provider headers/first non-whitespace answer text/full stream; Queue result receipt and finalization; polling sleep; received answer/UI delivery/visible frame; local save; cloud image upload/document request/confirmed save.

Interpretation limits:

- Image decode/compression/base64 preparation is recorded as a local duration before submission, keyed ephemerally by the processed Blob. It is linked only if that exact version is in the submitted messages, once. Parallel image durations must not be summed as wall-clock latency. Preparation failures and pre-existing restored images have no preparation sample. Explain's initial structured validation is not a visible-answer timing sample.
- `upload_roundtrip` includes transport, server work and response; it is not a pure upstream-upload stopwatch. `cloud_document_commit` likewise covers the request/response, not only a DB transaction.
- `first_ui_delivery` means the buffered callback ran. `first_visible_frame` requires the matching assistant node, non-empty text, a visible document, unclipped viewport overlap and two frame callbacks. It is browser DOM/frame evidence, not proof of physical device paint. A reply scrolled out of view correctly has no visible-frame event.
- Headers, heartbeats, whitespace and reasoning-only deltas are not first answer. Non-streaming image jobs cannot expose when the provider internally produced its first answer token; only their eventual complete result is observable.
- `cloud_save` is marked only after the expected receipt/hash/revision is validated and the local baseline write succeeds. Network or receipt failure is not confirmed save.
- Compare elapsed times only within the same span/clock. `queue_wait_db` subtracts the first-claim `started_at` and `created_at`, both written by PostgreSQL; later recovery claims are excluded. Never subtract browser timestamps from server timestamps.
- Cloudflare's high-resolution timer advances around I/O, not continuously during CPU-only work. These are I/O-bound spans, not precise CPU profiling: <https://developers.cloudflare.com/workers/runtime-apis/performance/>.

### Local validation

- New timing tests cover allowlisting/privacy, sink failure, concurrent request isolation, disabled diagnostics, DB-clock queue wait, both provider adapters excluding reasoning/heartbeats, visible text arriving before completion, malformed EOF, stable Queue IDs/call counts and unchanged poll delays.
- DOM/mock frame tests cover matching message, offscreen exclusion, two-frame delivery and abort cleanup; this is not a real browser/iPhone/iPad run.
- Mounted P4 runtime test verifies failed cloud writes produce no confirmed-save timing, retry reuses the original pending operation, and successful confirmation preserves the original conversation.
- Full `npm run verify` and `git diff --check` results are recorded in the handoff after the last change; an earlier successful run is not evidence for later edits.

### Still unmeasured / future packages

No real paid provider samples or end-to-end latency improvements have been measured. No speed-up percentage is claimed. Image SSE, disconnect recovery for that new path and measured wait optimizations remain subsequent work packages. There is no change to existing background/offline capability from package 1.

Before real measurements: obtain explicit approval of environment, any deployment, account/tier, sample count and cost cap. Suggested initial sample design: one processed image, first question plus two ordinary follow-ups (3 real generations), and one ordinary text control (1 generation), no batch tasks. This is only a proposed sample design, not approval or a monetary estimate; compute the budget from the current provider pricing and input/output bounds before running it. True iPhone/iPad acceptance remains separate.

## Package 2 — first P4 image-reference implementation (local/mock)

- Feature gate: Worker `STUDY_IMAGE_REUSE_ENABLED=1`; unset/off retains inline images. The P4 authenticated `get` response advertises support only to accounts with image access. No remote flag was enabled.
- Confirmed P4 assets are remembered as bounded, per-owner metadata hints. Initial/new/uncached/cropped images remain inline. Subsequent requests can use `study_attachment` with a SHA-256 content version, media type and size. This is not a provider `file_id` and is not a public URL.
- A transport copy changes only the request body. Canonical messages, message order and the existing Queue deduplication input retain the original data. The original job ID is preserved.
- The authenticated Worker checks current image entitlement, derives the private R2 key from the authenticated owner, verifies metadata/size/hash and reconstructs the exact provider-supported base64 image. Duplicate references within one request are read/encoded once but retained in every original position. The model still sees the images and image tokens are not waived.
- References are resolved before creating a new job/reserving/calling a model. An existing owned task is looked up first, after its existing mode permission check, so a retry reconnects even if the reference expired or the feature was subsequently disabled.
- P4 can skip re-uploading an unchanged previously confirmed image. Document commits still verify R2 objects server-side. A failed commit invalidates upload hints; retry retains the pending operation and can restore the original local bytes.
- Missing/corrupt/foreign/disabled references explicitly fail, never silently omit images and never automatically fall back to a second model call.
- Coverage is limited to the Cloudflare ordinary image-job path and already-confirmed P4 images for image-cloud entitled users (Pro/Max/Developer and existing legacy entitlement behavior). Plus without image access, unsynced images, the separate Netlify site and batch checks retain the existing path. No new Plus image storage or provider Files API is introduced. Page reloads/account changes may require P4 synchronization before hints become available again.
- This is image-byte transport reuse, **not** image streaming. Queue/background execution and polling are unchanged.
- New local tests exercise three submissions (initial inline plus two reference follow-ups), version changes, unchanged canonical/provider positions, different accounts, Plus denial, corrupt/missing objects, feature disable, existing-task reconnect and P4 image-upload retry. Focused regression suite: 50/50 passed; all four TypeScript configurations passed. A full verification after this package is run separately.

User approved continuing local/mock work packages and deferring deployment/paid testing approval until the end. P5 as a whole is not complete.
