/**
 * Run: node --experimental-strip-types --test --test-isolation=none tests/britney-welcome.test.ts
 * HTTP contract/integration tests. Bank, PostgREST RPC and Resend are local test
 * doubles: no real money, database changes, or messages. The outbox double models
 * the RPC contract; these tests do not claim to execute/validate PostgreSQL locks.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bankToken, createHandler, WELCOME_SUBJECT } from "../supabase/functions/britney-welcome/index.ts";

type Dict = Record<string, any>;
const SECRET = "test_webhook_secret_not_for_deployment_1234567890";
const CONFIG: Record<string, string> = {
  SUPABASE_URL: "https://unit-test.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  TBANK_TERMINAL_KEY: "Terminal123", TBANK_PASSWORD: "bank-password",
  BRITNEY_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: "re_test_not_real",
  BRITNEY_MAIL_FROM: "BRITNEY <hello@example.com>",
};
const BASE = {
  TerminalKey: CONFIG.TBANK_TERMINAL_KEY, PaymentId: "123456", OrderId: "order-1",
  Amount: 2700000, Status: "CONFIRMED", Success: true, ErrorCode: "0",
  Data: { email: "student@example.com" },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" },
});
async function signed(overrides: Dict = {}): Promise<Dict> {
  const body: Dict = { ...structuredClone(BASE), ...overrides };
  body.Token = await bankToken(body, CONFIG.TBANK_PASSWORD);
  return body;
}
function request(body: unknown, suffix = `/notify/${SECRET}`, origin?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  return new Request(`https://unit-test.supabase.co/functions/v1/britney-welcome${suffix}`, {
    method: "POST", headers, body: JSON.stringify(body),
  });
}

function harness(options: {
  env?: Record<string, string>; state?: Dict;
  bank?: () => Response | Promise<Response>;
  mail?: (body: string, call: number) => Response | Promise<Response>;
  failFinishOnce?: boolean; claimOverride?: Dict; statusOverride?: Dict;
} = {}) {
  const env = { ...CONFIG, ...options.env };
  let clock = Date.now(), failedFinish = false;
  const calls: { kind: string; body: Dict; options: RequestInit }[] = [];
  const messages: { body: string; key: string }[] = [];
  const records = new Map<string, Dict>();
  const state: Dict = { ...BASE, ...options.state };
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = String(input), body = JSON.parse(String(init.body || "{}"));
    assert.equal(init.redirect, "error", "no credential-carrying request follows redirects");
    assert.ok(init.signal, "outbound requests have timeouts");
    if (url === "https://securepay.tinkoff.ru/v2/GetState") {
      calls.push({ kind: "bank", body, options: init });
      assert.equal(body.TerminalKey, env.TBANK_TERMINAL_KEY);
      assert.equal(body.Token, await bankToken(body, env.TBANK_PASSWORD));
      return options.bank ? options.bank() : json(state);
    }
    if (url === "https://api.resend.com/emails") {
      calls.push({ kind: "mail", body, options: init });
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Authorization"), `Bearer ${env.RESEND_API_KEY}`);
      messages.push({ body: String(init.body), key: headers.get("Idempotency-Key") || "" });
      return options.mail ? options.mail(String(init.body), messages.length) : json({ id: "provider-message-1" });
    }
    assert.ok(url.startsWith(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/`), `unexpected network destination: ${url}`);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("Authorization"), `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
    const rpc = url.split("/").at(-1)!;
    calls.push({ kind: rpc, body, options: init });
    if (rpc === "britney_welcome_claim") {
      if (options.claimOverride) return json(options.claimOverride);
      const pid = body.p_payment_id;
      let row = records.get(pid);
      if (!row) {
        row = { terminal: body.p_terminal_key, order: body.p_order_id, amount: body.p_amount,
          email: body.p_email, state: body.p_email ? "paid" : "paid_email_pending", status: "queued",
          payload: body.p_payload, lease: 0, first: clock, next: 0 };
        records.set(pid, row);
      } else if (row.terminal !== body.p_terminal_key || row.order !== body.p_order_id ||
          row.amount !== body.p_amount || (row.email && body.p_email && row.email !== body.p_email)) {
        return json({ error: "identity_changed" }, 409);
      }
      if (!row.email && body.p_email) {
        row.email = body.p_email; row.payload = body.p_payload; row.state = "paid";
      }
      if (!row.email) return json({ action: "missing" });
      if (row.status === "sent" || row.status === "review") return json({ action: row.status });
      if (clock >= row.first + 23 * 60 * 60 * 1000) { row.status = "review"; return json({ action: "review" }); }
      if (row.status === "sending" && row.lease > clock) return json({ action: "busy" });
      if (row.next > clock) return json({ action: "retry" });
      row.status = "sending"; row.lease = clock + 60000;
      return json({ action: "send", lease_token: "11111111-1111-4111-8111-111111111111",
        idempotency_key: `britney-welcome/test-${pid}`, payload: row.payload,
        first_attempt_at: new Date(row.first).toISOString() });
    }
    if (rpc === "britney_welcome_finish") {
      if (options.failFinishOnce && !failedFinish) { failedFinish = true; return json({}, 503); }
      const row = records.get(body.p_payment_id);
      if (row) {
        row.status = body.p_outcome === "retry" ? "queued" : body.p_outcome;
        row.lease = 0; row.next = clock + 60000;
        row.providerId = body.p_provider_id;
      }
      return json(true);
    }
    if (rpc === "britney_welcome_status") {
      if (options.statusOverride) return json(options.statusOverride);
      const row = records.get(body.p_payment_id);
      if (!row || row.order !== body.p_order_id || row.terminal !== body.p_terminal_key)
        return json({ payment: "pending", email: "missing" });
      return json({ payment: "confirmed", email: !row.email ? "missing" : row.status === "sent" ? "sent" : row.status === "review" ? "delayed" : "queued" });
    }
    throw new Error(`Unexpected RPC ${rpc}`);
  };
  return {
    env, state, calls, messages, records,
    handle: createHandler({ env: name => env[name], fetch: fetcher, now: () => clock }),
    advance: (ms: number) => { clock += ms; },
  };
}

test("documented token uses sorted root scalars, includes booleans, excludes Data", async () => {
  const expected = createHash("sha256")
    .update(["2700000", "0", "order-1", "bank-password", "123456", "CONFIRMED", "true", "Terminal123"].join(""))
    .digest("hex");
  assert.equal(await bankToken(BASE, CONFIG.TBANK_PASSWORD), expected);
  assert.equal(await bankToken({ ...BASE, Data: { email: "different@example.com" } }, CONFIG.TBANK_PASSWORD), expected);
});

test("verified payment is stored before mail; successful provider acceptance returns exactly OK", async () => {
  const h = harness();
  const result = await h.handle(request(await signed()));
  assert.equal(result.status, 200); assert.equal(await result.text(), "OK");
  assert.deepEqual(h.calls.map(call => call.kind), ["bank", "britney_welcome_claim", "mail", "britney_welcome_finish"]);
  assert.equal(h.records.get(BASE.PaymentId)?.status, "sent");
  const payload = JSON.parse(h.messages[0].body);
  assert.deepEqual(payload.to, [BASE.Data.email]);
  assert.equal(payload.subject, "Поздравляем! Вы в первом потоке BRITNEY");
  assert.equal(payload.subject, WELCOME_SUBJECT);
  assert.ok(!payload.html.includes(BASE.OrderId));
  assert.ok(!payload.text.includes(String(BASE.Amount)));
  assert.equal(h.calls.at(-1)?.body.p_provider_id, "provider-message-1");
});

test("each required secret/config missing fails closed without any outbound request", async () => {
  for (const name of Object.keys(CONFIG)) {
    const h = harness({ env: { [name]: "" } });
    const result = await h.handle(request(await signed()));
    assert.equal(result.status, 503, name); assert.equal(h.calls.length, 0, name);
    assert.equal(h.messages.length, 0, name);
  }
});

test("wrong secret path cannot supply an email even with a genuine signed notification", async () => {
  const h = harness();
  const body = await signed(); body.Data.email = "changed@example.com";
  const result = await h.handle(request(body, "/notify/incorrect_secret_123456789012345678901234567890"));
  assert.equal(result.status, 403); assert.equal(h.calls.length, 0);
});

test("changing signed amount/order/payment/terminal invalidates the notification before GetState", async () => {
  for (const change of [{ Amount: 3500000 }, { OrderId: "other-order" }, { PaymentId: "999999" }, { TerminalKey: "other" }]) {
    const h = harness(); const body = { ...await signed(), ...change };
    const result = await h.handle(request(body));
    assert.equal(result.status, 403); assert.equal(h.calls.length, 0);
  }
});

test("valid signed but non-confirmed bank lifecycle events never write or send", async () => {
  for (const Status of ["NEW", "AUTHORIZED", "REJECTED", "REFUNDED"]) {
    const h = harness(); const result = await h.handle(request(await signed({ Status })));
    assert.equal(result.status, 200); assert.equal(await result.text(), "OK"); assert.equal(h.calls.length, 0);
  }
});

test("10-ruble tests and non-catalog amounts are not enabled", async () => {
  for (const Amount of [1000, 100, 0, 2699999, 9999999]) {
    const h = harness(); const result = await h.handle(request(await signed({ Amount })));
    assert.equal(result.status, 422); assert.equal(h.records.size, 0); assert.equal(h.calls.length, 0);
  }
});

test("GetState must match every identifier, amount, terminal and CONFIRMED", async () => {
  for (const change of [
    { PaymentId: "999" }, { OrderId: "another" }, { Amount: 2000000 },
    { TerminalKey: "another-terminal" }, { Status: "AUTHORIZED" }, { Success: false },
  ]) {
    const h = harness({ state: change });
    const result = await h.handle(request(await signed()));
    assert.equal(result.status, 409); assert.deepEqual(h.calls.map(c => c.kind), ["bank"]);
    assert.equal(h.records.size, 0); assert.equal(h.messages.length, 0);
  }
});

test("bank transport failure cannot create a paid row or an email", async () => {
  for (const bank of [() => json({}, 502), () => { throw new Error("timeout"); }]) {
    const h = harness({ bank });
    const result = await h.handle(request(await signed()));
    assert.equal(result.status, 503); assert.equal(h.records.size, 0); assert.equal(h.messages.length, 0);
  }
});

test("missing, invalid or conflicting Data emails persist paid_email_pending without guessing", async () => {
  for (const Data of [undefined, {}, { Email: "invalid" }, { email: "a@example.com", Email: "b@example.com" }]) {
    const h = harness(); const result = await h.handle(request(await signed({ Data })));
    assert.equal(result.status, 200); assert.equal(await result.text(), "OK");
    assert.equal(h.records.get(BASE.PaymentId)?.state, "paid_email_pending");
    assert.equal(h.records.get(BASE.PaymentId)?.email, null); assert.equal(h.messages.length, 0);
    const status = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status"));
    assert.deepEqual(await status.json(), { payment: "confirmed", email: "missing" });
  }
});

test("Data.Email is accepted only through the same verified notification pipeline", async () => {
  const h = harness(); const result = await h.handle(request(await signed({ Data: { Email: "student@example.com" } })));
  assert.equal(result.status, 200); assert.equal(h.messages.length, 1);
});

test("missing email can be filled by a later verified notification, sending once", async () => {
  const h = harness();
  await h.handle(request(await signed({ Data: {} })));
  assert.equal(h.messages.length, 0);
  const result = await h.handle(request(await signed({ Data: { email: "student@example.com" } })));
  assert.equal(result.status, 200); assert.equal(h.records.size, 1); assert.equal(h.messages.length, 1);
});

test("a repeated confirmed notification rechecks bank but does not resend an accepted message", async () => {
  const h = harness();
  const first = await h.handle(request(await signed()));
  const second = await h.handle(request(await signed()));
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  assert.equal(h.calls.filter(c => c.kind === "bank").length, 2);
  assert.equal(h.messages.length, 1); assert.equal(h.records.size, 1);
});

test("two concurrent notifications respect the RPC lease; the second asks bank to retry", async () => {
  let release!: (response: Response) => void, started!: () => void;
  const mailStarted = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const h = harness({ mail: () => { started(); return pending; } });
  const first = h.handle(request(await signed()));
  await mailStarted;
  const duplicate = await h.handle(request(await signed()));
  assert.equal(duplicate.status, 503); assert.equal(h.messages.length, 1);
  release(json({ id: "accepted-once" }));
  assert.equal((await first).status, 200);
});

test("temporary mail failure preserves paid state and retries the immutable payload/key", async () => {
  const h = harness({ mail: (_, call) => call === 1 ? json({ message: "temporary" }, 503) : json({ id: "accepted" }) });
  const first = await h.handle(request(await signed()));
  assert.equal(first.status, 503); assert.equal(h.records.get(BASE.PaymentId)?.state, "paid");
  assert.equal(h.records.get(BASE.PaymentId)?.status, "queued");
  const status = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status"));
  assert.deepEqual(await status.json(), { payment: "confirmed", email: "queued" });
  h.env.BRITNEY_MAIL_FROM = "Changed <changed@example.com>";
  h.advance(61000);
  const second = await h.handle(request(await signed()));
  assert.equal(second.status, 200); assert.equal(h.messages.length, 2);
  assert.deepEqual(h.messages[0], h.messages[1], "same exact serialized payload and same key across retries");
});

test("mail acceptance followed by DB failure remains safely retryable with the same key", async () => {
  const h = harness({ failFinishOnce: true });
  const first = await h.handle(request(await signed()));
  assert.equal(first.status, 503); assert.equal(h.messages.length, 1);
  h.advance(61000);
  assert.equal((await h.handle(request(await signed()))).status, 200);
  assert.equal(h.messages.length, 2); assert.deepEqual(h.messages[0], h.messages[1]);
});

test("uncertain Resend success without a message ID is not marked sent", async () => {
  const h = harness({ mail: () => json({ success: true }) });
  assert.equal((await h.handle(request(await signed()))).status, 503);
  assert.equal(h.records.get(BASE.PaymentId)?.status, "queued");
  assert.equal(h.calls.at(-1)?.body.p_provider_id, null);
});

test("permanent mail rejection is retained for review and never pretends to be sent", async () => {
  const h = harness({ mail: () => json({ name: "validation_error" }, 422) });
  assert.equal((await h.handle(request(await signed()))).status, 200);
  assert.equal(h.records.get(BASE.PaymentId)?.status, "review");
  const status = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status"));
  assert.deepEqual(await status.json(), { payment: "confirmed", email: "delayed" });
  h.advance(61000);
  assert.equal((await h.handle(request(await signed()))).status, 200);
  assert.equal(h.messages.length, 1);
});

test("no blind retry after the 23-hour safety window", async () => {
  const h = harness({ mail: () => { throw new Error("unknown network outcome"); } });
  assert.equal((await h.handle(request(await signed()))).status, 503);
  h.advance(23 * 60 * 60 * 1000 + 1);
  assert.equal((await h.handle(request(await signed()))).status, 200);
  assert.equal(h.messages.length, 1); assert.equal(h.records.get(BASE.PaymentId)?.status, "review");
});

test("handler independently refuses an expired send lease returned by the database", async () => {
  const h = harness({ claimOverride: {
    action: "send", lease_token: "11111111-1111-4111-8111-111111111111", idempotency_key: "test-expired",
    payload: JSON.stringify({ to: [BASE.Data.email] }), first_attempt_at: new Date(Date.now() - 25 * 3600000).toISOString(),
  } });
  assert.equal((await h.handle(request(await signed()))).status, 200);
  assert.equal(h.messages.length, 0); assert.equal(h.calls.at(-1)?.body.p_outcome, "review");
});

test("a later email change cannot redirect a confirmed recipient", async () => {
  const h = harness();
  await h.handle(request(await signed()));
  const result = await h.handle(request(await signed({ Data: { email: "changed@example.com" } })));
  assert.equal(result.status, 503); assert.equal(h.records.get(BASE.PaymentId)?.email, BASE.Data.email);
  assert.equal(h.messages.length, 1);
});

test("public status strips all extra database fields and never returns personal/order details", async () => {
  const h = harness({ statusOverride: {
    payment: "confirmed", email: "sent", recipient: "private@example.com", order_id: "private-order",
    tariff: "PRO", amount: 2700000, Token: "private-token",
  } });
  const result = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status", "https://neuro-prod.ru"));
  assert.deepEqual(await result.json(), { payment: "confirmed", email: "sent" });
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), "https://neuro-prod.ru");
  assert.equal(h.messages.length, 0); assert.ok(!h.calls.some(c => c.kind === "bank"));
});

test("public PaymentId alone, an unknown pair, or a forged success URL do not confirm payment", async () => {
  const h = harness();
  assert.equal((await h.handle(request({ paymentId: BASE.PaymentId }, "/status"))).status, 400);
  const unknown = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status"));
  assert.deepEqual(await unknown.json(), { payment: "pending", email: "missing" });
  const forged = new Request(`https://unit-test.supabase.co/functions/v1/britney-welcome/status?PaymentId=${BASE.PaymentId}&success=true`);
  assert.equal((await h.handle(forged)).status, 405);
  assert.equal(h.records.size, 0); assert.equal(h.messages.length, 0);
});

test("status verifies both identifiers and CORS does not allow other origins", async () => {
  const h = harness(); await h.handle(request(await signed()));
  const wrongOrder = await h.handle(request({ paymentId: BASE.PaymentId, orderId: "wrong" }, "/status"));
  assert.deepEqual(await wrongOrder.json(), { payment: "pending", email: "missing" });
  const foreign = await h.handle(request({ paymentId: BASE.PaymentId, orderId: BASE.OrderId }, "/status", "https://untrusted.example"));
  assert.equal(foreign.status, 403); assert.equal(foreign.headers.get("Access-Control-Allow-Origin"), null);
});

test("oversized request is rejected before any bank/database/mail access", async () => {
  const h = harness();
  const body = await signed({ Data: { email: "student@example.com", extra: "x".repeat(33000) } });
  assert.equal((await h.handle(request(body))).status, 400); assert.equal(h.calls.length, 0);
});
