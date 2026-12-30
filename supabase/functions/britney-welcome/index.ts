/**
 * BRITNEY payment confirmation and one welcome email. No npm dependencies.
 * Deploy with verify_jwt=false; /notify/<secret> authenticates the bank itself.
 * Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TBANK_TERMINAL_KEY,
 * TBANK_PASSWORD, BRITNEY_WEBHOOK_SECRET (random URL-safe, >=32 characters),
 * RESEND_API_KEY, BRITNEY_MAIL_FROM (verified Resend sender).
 *
 * The bank must enable extended Data.email/Email on this terminal. Its normal
 * Token does NOT cover nested Data: the private webhook path is an additional
 * credential. Never put that URL in HTML, return URLs, client code, or logs.
 * The amount allowlist assumes this terminal's matching payments are BRITNEY.
 * A shared terminal with unrelated products at these prices needs an additional
 * bank-authenticated product/order mapping before enabling this handler.
 *
 * /status accepts the bank's {paymentId, orderId} pair and discloses only generic
 * states. The pair is not user authentication; this grants no course access.
 * A forged browser success URL never confirms or creates a payment.
 */

const ORIGIN = "https://neuro-prod.ru";
const BANK_STATE_URL = "https://securepay.tinkoff.ru/v2/GetState";
const RESEND_URL = "https://api.resend.com/emails";
const AMOUNTS = new Set([2000000, 2700000, 3500000, 2500000, 3200000, 4000000]);
const MAX_BODY = 32768;
// Resend retains idempotency keys for 24h. Stop at 23h, leaving a safety margin.
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

export const WELCOME_SUBJECT = "Поздравляем! Вы в первом потоке BRITNEY";
export const WELCOME_TEMPLATE_VERSION = "welcome-v1";
// Approved static template, mirrored from britney/emails/welcome.html and .txt.
// The SQL outbox freezes the entire payload before the first request to Resend.
export const WELCOME_HTML = "<!doctype html>\n<html lang=\"ru\" xmlns=\"http://www.w3.org/1999/xhtml\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <meta name=\"x-apple-disable-message-reformatting\">\n  <meta name=\"color-scheme\" content=\"light\">\n  <meta name=\"supported-color-schemes\" content=\"light\">\n  <title>Поздравляем! Вы в BRITNEY</title>\n</head>\n<body style=\"margin:0;padding:0;width:100%;background-color:#161513;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;\">\n  <div style=\"display:none;font-size:1px;line-height:1px;color:#161513;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;\">Спасибо за доверие. До встречи на первом потоке BRITNEY!</div>\n\n  <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" bgcolor=\"#161513\" style=\"width:100%;border-collapse:collapse;background-color:#161513;\">\n    <tr>\n      <td align=\"center\" style=\"padding:24px 16px 40px;\">\n        <!--[if mso]>\n        <table role=\"presentation\" width=\"600\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tr><td>\n        <![endif]-->\n        <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"width:100%;max-width:600px;border-collapse:collapse;\">\n          <tr>\n            <td align=\"left\" style=\"padding:0 0 20px;\">\n              <img src=\"https://neuro-prod.ru/britney/logo.png\" width=\"176\" height=\"76\" alt=\"BRITNEY\" border=\"0\" style=\"display:block;width:176px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;color:#e32222;font-family:Arial,Helvetica,sans-serif;font-size:28px;font-weight:bold;\">\n            </td>\n          </tr>\n          <tr>\n            <td height=\"6\" bgcolor=\"#e32222\" style=\"height:6px;background-color:#e32222;font-size:0;line-height:0;\">&nbsp;</td>\n          </tr>\n          <tr>\n            <td bgcolor=\"#f3e5ce\" style=\"padding:32px 24px;background-color:#f3e5ce;color:#161513;font-family:Arial,Helvetica,sans-serif;\">\n              <h1 style=\"margin:0 0 24px;color:#161513;font-family:Arial,Helvetica,sans-serif;font-size:32px;line-height:38px;font-weight:700;\">Поздравляем<span style=\"color:#b20000;\">!</span></h1>\n              <p style=\"margin:0 0 28px;color:#161513;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:30px;font-weight:700;\">Вы в первом потоке онлайн-курса BRITNEY.</p>\n\n              <p style=\"margin:0 0 16px;color:#161513;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:28px;\">Спасибо за доверие.</p>\n              <p style=\"margin:0;color:#161513;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:28px;\">Впереди — практика, работа с нейросетями и создание собственных видео. Будем учиться превращать идеи в готовые работы.</p>\n\n              <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"width:100%;border-collapse:collapse;\">\n                <tr>\n                  <td style=\"padding-top:28px;\">\n                    <table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"width:100%;border-collapse:collapse;\">\n                      <tr>\n                        <td style=\"padding-top:24px;border-top:1px solid #c8bca8;\">\n                          <p style=\"margin:0 0 24px;color:#b20000;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:28px;font-weight:700;\">До встречи на обучении!</p>\n                          <p style=\"margin:0;color:#161513;font-family:Arial,Helvetica,sans-serif;font-size:20px;line-height:26px;font-weight:700;\">Альберт Закиров</p>\n                        </td>\n                      </tr>\n                    </table>\n                  </td>\n                </tr>\n              </table>\n            </td>\n          </tr>\n        </table>\n        <!--[if mso]>\n        </td></tr></table>\n        <![endif]-->\n      </td>\n    </tr>\n  </table>\n</body>\n</html>\n";
export const WELCOME_TEXT = "Поздравляем — вы в первом потоке онлайн-курса BRITNEY!\n\nСпасибо за доверие. Впереди — практика, работа с нейросетями и создание собственных видео. Будем учиться превращать идеи в готовые работы.\n\nДо встречи на обучении!\nАльберт Закиров\n";

type Dict = Record<string, unknown>;
type Env = (name: string) => string | undefined;
type Runtime = {
  env: { get: Env };
  serve: (handler: (request: Request) => Promise<Response>) => unknown;
};
type Dependencies = { env: Env; fetch?: typeof fetch; now?: () => number };
type Config = {
  database: string; serviceKey: string; terminal: string; password: string;
  webhookSecret: string; resendKey: string; from: string;
};
type Payment = { paymentId: string; orderId: string; amount: number };

function object(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function string(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    !/[\x00-\x1f\x7f]/.test(value);
}
function paymentId(value: unknown): string | null {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0)) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const result = String(value);
  return /^[1-9][0-9]{0,29}$/.test(result) ? result : null;
}
function email(value: unknown): string | null {
  if (!string(value, 254)) return null;
  const result = value.trim();
  return /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(result) ? result : null;
}
function recipient(data: unknown): string | null {
  if (!object(data)) return null;
  const values = [data.email, data.Email].filter(value => value !== undefined && value !== null && value !== "");
  if (!values.length) return null;
  const emails = values.map(email);
  // Conflicting aliases are not an invitation to guess which address is right.
  if (emails.some(value => value === null) || emails.some(value => value !== emails[0])) return null;
  return emails[0];
}
function config(env: Env): Config | null {
  const database = env("SUPABASE_URL") || "";
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY") || "";
  const terminal = env("TBANK_TERMINAL_KEY") || "";
  const password = env("TBANK_PASSWORD") || "";
  const webhookSecret = env("BRITNEY_WEBHOOK_SECRET") || "";
  const resendKey = env("RESEND_API_KEY") || "";
  const from = env("BRITNEY_MAIL_FROM") || "";
  const sender = from.match(/<([^<>]+)>$/)?.[1] || from;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(database) ||
      !string(serviceKey, 4096) || !string(terminal, 64) || !string(password, 512) ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(webhookSecret) || !string(resendKey, 512) ||
      !string(from, 320) || !email(sender)) return null;
  return { database, serviceKey, terminal, password, webhookSecret, resendKey, from };
}

/** T-Bank's documented root-scalar token; never infer that it signs Data. */
export async function bankToken(fields: Dict, password: string): Promise<string> {
  const scalars: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === "Token" || key === "Password") continue;
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
      scalars[key] = String(value);
  }
  scalars.Password = password;
  const input = Object.keys(scalars).sort().map(key => scalars[key]).join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}
async function sameSecret(a: string, b: string): Promise<boolean> {
  // Compare fixed-length digests; do not exit early on the first different byte.
  const [left, right] = await Promise.all([a, b].map(value =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
  const l = new Uint8Array(left), r = new Uint8Array(right);
  let different = 0;
  for (let i = 0; i < l.length; i++) different |= l[i] ^ r[i];
  return different === 0;
}

async function readJSON(response: Request | Response, limit = MAX_BODY): Promise<unknown> {
  const length = Number(response.headers.get("content-length") || 0);
  if (!Number.isFinite(length) || length < 0 || length > limit || !response.body)
    throw new Error("invalid_body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { await reader.cancel(); throw new Error("body_too_large"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
function response(status: number, body: string | Dict, cors = false): Response {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
  };
  if (cors) {
    headers["Access-Control-Allow-Origin"] = ORIGIN;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "content-type";
    headers.Vary = "Origin";
  }
  if (status === 503) headers["Retry-After"] = "60";
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
}

export function createHandler(deps: Dependencies): (request: Request) => Promise<Response> {
  const performFetch = deps.fetch || globalThis.fetch;
  const now = deps.now || Date.now;
  async function rpc(c: Config, name: string, parameters: Dict): Promise<unknown> {
    const result = await performFetch(`${c.database}/rest/v1/rpc/${name}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
      headers: { "Content-Type": "application/json", apikey: c.serviceKey, Authorization: `Bearer ${c.serviceKey}` },
      body: JSON.stringify(parameters),
    });
    if (!result.ok) throw new Error("database_unavailable");
    return readJSON(result, 65536);
  }
  async function finish(c: Config, pid: string, lease: string, outcome: string, providerId: string | null, errorCode: string | null) {
    const result = await rpc(c, "britney_welcome_finish", {
      p_payment_id: pid, p_lease_token: lease, p_outcome: outcome,
      p_provider_id: providerId, p_error_code: errorCode,
    });
    if (result !== true) throw new Error("lease_not_owned");
  }
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/(?:functions\/v1\/)?britney-welcome(?=\/|$)/, "");
    const statusRoute = path === "/status";
    const notify = path.match(/^\/notify\/([A-Za-z0-9_-]{32,128})$/);
    if (!statusRoute && !notify) return response(404, "NOT_FOUND");
    const origin = request.headers.get("origin");
    if ((statusRoute && origin && origin !== ORIGIN) || (!statusRoute && origin))
      return response(403, "FORBIDDEN");
    if (statusRoute && request.method === "OPTIONS") return response(200, "", true);
    if (request.method !== "POST") return response(405, "METHOD_NOT_ALLOWED", statusRoute);
    const c = config(deps.env);
    if (!c) return response(503, "NOT_CONFIGURED", statusRoute);
    if (notify && !(await sameSecret(notify[1], c.webhookSecret))) return response(403, "FORBIDDEN");
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || ""))
      return response(415, "JSON_REQUIRED", statusRoute);
    let body: unknown;
    try { body = await readJSON(request); } catch { return response(400, "INVALID_BODY", statusRoute); }
    if (!object(body)) return response(400, "INVALID_BODY", statusRoute);

    if (statusRoute) {
      const pid = paymentId(body.paymentId), oid = body.orderId;
      if (!pid || !string(oid, 128) || Object.keys(body).some(key => !["paymentId", "orderId"].includes(key)))
        return response(400, "INVALID_REFERENCE", true);
      try {
        const result = await rpc(c, "britney_welcome_status", {
          p_payment_id: pid, p_order_id: oid, p_terminal_key: c.terminal,
        });
        if (!object(result) || !["pending", "confirmed"].includes(String(result.payment)) ||
            !["sent", "queued", "missing", "delayed"].includes(String(result.email))) throw new Error("invalid_status");
        // Deliberately pick fields: never return a database row or bank response.
        return response(200, { payment: result.payment, email: result.email }, true);
      } catch { return response(503, "TRY_AGAIN", true); }
    }

    if (body.TerminalKey !== c.terminal || !string(body.Token, 64) ||
        !/^[a-fA-F0-9]{64}$/.test(body.Token) || Object.hasOwn(body, "Password"))
      return response(403, "INVALID_NOTIFICATION");
    if (!(await sameSecret(body.Token.toLowerCase(), await bankToken(body, c.password))))
      return response(403, "INVALID_NOTIFICATION");
    // Other bank lifecycle notifications are accepted but cannot create a payment.
    if (body.Status !== "CONFIRMED" || body.Success !== true) return response(200, "OK");
    const pid = paymentId(body.PaymentId), oid = body.OrderId, amount = body.Amount;
    if (!pid || !string(oid, 128) || typeof amount !== "number" || !Number.isSafeInteger(amount))
      return response(400, "INVALID_PAYMENT");
    if (!AMOUNTS.has(amount)) return response(422, "UNSUPPORTED_AMOUNT");
    const payment: Payment = { paymentId: pid, orderId: oid, amount };
    try {
      const query: Dict = { TerminalKey: c.terminal, PaymentId: payment.paymentId };
      query.Token = await bankToken(query, c.password);
      const checked = await performFetch(BANK_STATE_URL, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(query),
      });
      if (!checked.ok) throw new Error("bank_unavailable");
      const state = await readJSON(checked);
      if (!object(state) || state.Success !== true || state.TerminalKey !== c.terminal ||
          paymentId(state.PaymentId) !== payment.paymentId || state.OrderId !== payment.orderId ||
          state.Amount !== payment.amount) return response(409, "PAYMENT_MISMATCH");
      if (state.Status !== "CONFIRMED") return response(409, "PAYMENT_NOT_CONFIRMED");

      // Email is considered only here, after the private path, Token, and bank check.
      const to = recipient(body.Data);
      const payload = to ? JSON.stringify({
        from: c.from, to: [to], subject: WELCOME_SUBJECT, html: WELCOME_HTML, text: WELCOME_TEXT,
      }) : null;
      const claim = await rpc(c, "britney_welcome_claim", {
        p_payment_id: payment.paymentId, p_terminal_key: c.terminal,
        p_order_id: payment.orderId, p_amount: payment.amount, p_email: to,
        p_payload: payload, p_template_version: WELCOME_TEMPLATE_VERSION,
      });
      if (!object(claim)) throw new Error("invalid_claim");
      if (["sent", "missing", "review"].includes(String(claim.action))) return response(200, "OK");
      if (["busy", "retry"].includes(String(claim.action))) return response(503, "TRY_AGAIN");
      if (claim.action !== "send" || !string(claim.lease_token, 36) ||
          !/^[0-9a-f-]{36}$/.test(claim.lease_token) || !string(claim.idempotency_key, 256) ||
          typeof claim.payload !== "string" || claim.payload.length > MAX_BODY ||
          typeof claim.first_attempt_at !== "string") throw new Error("invalid_claim");
      const firstAttempt = Date.parse(claim.first_attempt_at);
      if (!Number.isFinite(firstAttempt) || now() - firstAttempt >= RETRY_WINDOW_MS || firstAttempt > now() + 60000) {
        await finish(c, pid, claim.lease_token, "review", null, "retry_window_expired");
        return response(200, "OK");
      }
      let outcome = "retry", providerId: string | null = null, errorCode = "mail_unknown_outcome";
      try {
        const sent = await performFetch(RESEND_URL, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(2500),
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.resendKey}`,
            "Idempotency-Key": claim.idempotency_key },
          // Use the immutable database text even after templates or sender change.
          body: claim.payload,
        });
        const answer = await readJSON(sent).catch(() => null);
        if (sent.ok && object(answer) && string(answer.id, 128)) {
          outcome = "sent"; providerId = answer.id;
        } else {
          const concurrent = sent.status === 409 && object(answer) && answer.name === "concurrent_idempotent_requests";
          const retryable = sent.ok || sent.status === 408 || sent.status === 429 || sent.status >= 500 || concurrent;
          outcome = retryable ? "retry" : "review";
          errorCode = `mail_http_${sent.status}`;
        }
      } catch { /* Keep an uncertain result retryable with exactly the same key/body. */ }
      await finish(c, pid, claim.lease_token, outcome, providerId, outcome === "sent" ? null : errorCode);
      return outcome === "retry" ? response(503, "TRY_AGAIN") : response(200, "OK");
    } catch {
      // No payload, email, secret URL, API error body, or credentials in logs.
      return response(503, "TRY_AGAIN");
    }
  };
}

const deno = (globalThis as unknown as { Deno?: Runtime }).Deno;
if (deno) deno.serve(createHandler({ env: name => deno.env.get(name) }));
