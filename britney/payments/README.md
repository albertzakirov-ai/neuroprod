# BRITNEY — T-Bank payment QA (not production)
No external services added. No live money, no live receipt, no course entitlement, no credit/installment application. Main branch unchanged.

## Run locally
Python 3.10+; standard library only. Check out feature/britney-payments.
Use the DEMO terminal from T-Bank Business > acquiring > BRITNEY > terminals.
Set TBANK_DEMO_TERMINAL and TBANK_DEMO_PASSWORD privately in the process environment. Never put them in git, frontend, screenshots or chat. Optional TBANK_DEMO_BEARER if required by the bank for this terminal. The module rejects non-DEMO terminal IDs.
Run:
```sh
python3 britney/payments/demo.py
```
Open http://127.0.0.1:8788/britney/?payment-demo=1 or http://127.0.0.1:8788/ directly. The landing preview does not serve video/static media; use the direct checkout if necessary. Do NOT expose this loopback tool via tunnel or reverse proxy.
Select a tariff, create a DEMO payment, open the hosted bank form and use the test card from the bank's test-case screen. Return to the local page and click status (bank may require an approved public return URL; if the redirect fails, reopen the local order). Test refund only on a known confirmed DEMO payment, then refresh. No auto retry for ambiguous Init/Cancel. Check the bank dashboard before creating another order after failure.

## Documentation
- https://developer.tbank.ru/eacq/intro/errors/test-cases — DEMO terminal uses securepay.tinkoff.ru/v2.
- https://developer.tbank.ru/eacq/api/init — amount in kopecks, server-generated OrderId.
- https://developer.tbank.ru/eacq/api/get-state — server verification.
- https://developer.tbank.ru/eacq/intro/developer/token — SHA-256 request signature.
- https://developer.tbank.ru/eacq/intro/developer/notification/ — production notifications.

## Test cases
1. Successful test payment: verify terminal, order ID, payment ID and amount; CONFIRMED only, no entitlement granted.
2. Rejected payment: never report paid; verify in bank.
3. Full test refund: verify status and dashboard.
4. Invalid non-DEMO credentials: server must refuse to start.
5. Client price tampering: server ignores amount from browser; catalog only.
No end-to-end test has been run yet. If Init rejects missing Receipt (terminal fiscalization settings), align sandbox receipt parameters with T-Bank support before retrying. No real customer details.

## Before production
- Confirm current price of PRO (site code 25,000 RUB before Dec 31 vs prior discussion 27,000); finalize all prices and discount expiry in authoritative server catalog. GROUP and INDIVIDUAL are test entries only, not new public offers. MENTOR seat limit 10 must be enforced.
- Select backend deployment with private secrets, durable DB and authenticated order ownership; public HTTPS notification URL. Verify token and terminal/order/amount/payment ID; transactional idempotency; retry/reconciliation; fraud and rate limits.
- Finalize legal offer, privacy policy and contact collection; customer email; approved receipt parameters and fiscalization incl advance/full settlement/refund. Confirm bank activation and test receipts.
- Create an entitlement only after verified CONFIRMED status, exactly once. No success from redirects alone. Keep existing application workflow until production is approved.
- Installment separate T-Installment API, not Dolyame. No live installment until merchant credentials and compatible fiscalization confirmed. No duplicate cash register fees.
- Never deploy this DEMO server to production. Live integration needs separate reviewed code.
