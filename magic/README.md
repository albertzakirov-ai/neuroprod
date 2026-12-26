# NEUROPROD MAGIC — MVP
Isolated feature branch; do not merge/deploy as a live payment service yet.
## Run
Node.js 20+ (no npm dependencies). From repository root:
```sh
node magic/server.mjs
```
Open http://127.0.0.1:8787/magic/. The form previews a local JPG/PNG/WebP under 8 MB, then creates a demo order without sending name, email or photo. No charges or AI requests occur. Orders are in memory with one-hour retention. There is no live admin, payment or generation yet.
## Product defaults (provisional)
- winter-v1; 30 seconds; 720p; 1490 RUB; Russian; original fairy-tale characters. Final prompt and reference format pending creative approval.
- Model registry in server.mjs: fal HappyWan, fal Seedance, Higgsfield and Alibaba direct. Registry only, not a live adapter.
- One paid order = one delivered video; provider credits belong to the business. No customer-facing credit system required for v1.
## Provider comparison
- fal HappyWan: https://fal.ai/models/alibaba/happy-wan/reference-to-video/api (up to 45 seconds; listed base 720p $0.10/sec, 1080p $0.20/sec; temporary discounts excluded from unit economics).
- fal Seedance: https://fal.ai/seedance-2.5 (2.5 up to 30 seconds; listed 720p $0.473/sec); registry currently includes 2.0 for comparison, limited to 15 seconds per request.
- Alibaba direct: https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference (regional model, workspace and key required).
- Verify real-minor photo processing, service resale, data retention and regions with each provider before enabling. Do not retry policy refusals via another model.
## Production design (not implemented)
1. Backend creates order with a server-owned price and prompt version. Private uploads, format and decoded size validation, EXIF removal, consent receipt, signed limited-time access.
2. Payment API via merchant account (e.g. YooKassa); unique idempotency key and server-side confirmation of merchant, payment ID, amount and currency. No trust in redirect or client request. Receipt and refund handling.
3. Database order states: awaiting_payment -> paid -> queued -> generating -> review -> ready; failures -> review/refund. Transactional unique paid job; never duplicate charge or submit blind retry on timeout. Durable job worker, provider job ID, concurrency and daily budget.
4. Provider interface: submit({templateVersion, approvedPrompt, referenceAsset, duration, resolution, idempotencyKey}), status(jobId), download(jobId). Store secrets only in server environment or secret manager. Verify provider responses, restrict download destinations, validate media.
5. Quality: verify length, aspect ratio, playback, speech/name accuracy and age-appropriate content; manual review for MVP. Repeat only transient failure within a fixed cost cap; never bypass moderation. Secure signed result link, email notification and support/refund path.
6. Admin: authenticated role-restricted interface, prompt version activation, provider/model, test mode, balance/spend metrics, orders, error review and refunds. Audit log without child photos or names.
7. Privacy: before launch obtain documented lawful representative consent; legal review of Russian 152-FZ, localization, cross-border transfers, provider terms, deletion and retention; private storage, short TTL, no analytics or ads on upload flow. No child data or API keys in GitHub or logs.
## Launch blockers
Approved prompt and licensed demo; documented provider eligibility for child portraits and commercial service; API credentials and test budget; legal/privacy review; payment credentials/fiscal receipts; durable storage/queue; integration and security tests; deployment approval.
