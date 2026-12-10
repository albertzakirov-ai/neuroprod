import { createClient } from "npm:@supabase/supabase-js@2";

const ORIGIN = "https://neuro-prod.ru";
const STUDIO = ORIGIN + "/studio/";
const headers = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, traceparent, tracestate, baggage",
  "Vary": "Origin",
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};
function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers });
}
class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function requireOK<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error;
  return r.data;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (origin && origin !== ORIGIN) return reply(403, { error: "Недопустимый источник запроса." });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "Метод не поддерживается." });
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !secret || !anon) throw new RequestError(503, "Серверная функция не настроена.");
    const config = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
    const db = createClient(url, secret, config);
    const mail = createClient(url, anon, config);
    const token = req.headers.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) throw new RequestError(401, "Войди в админку заново.");
    const auth = await db.auth.getUser(token);
    if (auth.error || !auth.data.user) throw new RequestError(401, "Сессия недействительна. Войди заново.");
    const caller = auth.data.user.id;
    const role = requireOK(await db.from("alumni_admins").select("user_id").eq("user_id", caller).maybeSingle());
    if (!role) throw new RequestError(403, "Только администратор может выдавать доступ.");
    const body = await req.json().catch(() => null);
    const profileId = body?.profile_id;
    const action = body?.action;
    if (typeof profileId !== "string" || !/^NP-(?:[0-9]{4}|TEST)-[0-9]{3,}$/.test(profileId))
      throw new RequestError(400, "Некорректный ID выпускника.");
    if (!["invite", "status", "recovery"].includes(action)) throw new RequestError(400, "Неизвестное действие.");
    const profile = requireOK(await db.from("alumni_profiles").select("id,name").eq("id", profileId).maybeSingle());
    if (!profile) throw new RequestError(404, "Профиль не найден.");
    let draft = requireOK(await db.from("alumni_drafts").select("profile_id,owner_id").eq("profile_id", profileId).maybeSingle());
    if (action === "status") {
      if (!draft?.owner_id) return reply(200, { bound: false });
      const account = requireOK(await db.auth.admin.getUserById(draft.owner_id)).user;
      return reply(200, { bound: true, email: account?.email || null, confirmed: !!account?.email_confirmed_at, signed_in: !!account?.last_sign_in_at });
    }
    if (action === "recovery") {
      if (!draft?.owner_id) throw new RequestError(409, "Сначала выдай доступ.");
      const account = requireOK(await db.auth.admin.getUserById(draft.owner_id)).user;
      if (!account?.email) throw new RequestError(409, "У аккаунта нет электронной почты.");
      if (requireOK(await db.from("alumni_admins").select("user_id").eq("user_id", draft.owner_id).maybeSingle()))
        throw new RequestError(403, "Восстановление администраторов выполняется отдельно.");
      const result = await mail.auth.resetPasswordForEmail(account.email, { redirectTo: STUDIO });
      if (result.error) throw new RequestError(502, "Не удалось отправить письмо восстановления. Проверь лимит отправки и журнал Auth.");
      return reply(200, { message: "Письмо восстановления запрошено.", email: account.email });
    }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new RequestError(400, "Укажи корректную электронную почту.");
    if (draft?.owner_id) throw new RequestError(409, "Этот профиль уже привязан. Используй восстановление доступа.");
    if (!draft) {
      const created = await db.from("alumni_drafts").insert({ profile_id: profileId }).select("profile_id,owner_id").single();
      if (created.error?.code === "23505") throw new RequestError(409, "Профиль обновился. Повтори действие.");
      draft = requireOK(created);
    }
    // Admin-only, bounded lookup. No user list is sent to the browser.
    let account = null;
    for (let page = 1; page <= 20; page++) {
      const result = requireOK(await db.auth.admin.listUsers({ page, perPage: 1000 }));
      account = result.users.find(u => u.email?.toLowerCase() === email) || null;
      if (account || result.users.length < 1000) break;
      if (page === 20) throw new RequestError(503, "Превышен лимит поиска аккаунтов.");
    }
    const existing = !!account;
    if (!account) {
      const invited = await db.auth.admin.inviteUserByEmail(email, { redirectTo: STUDIO });
      if (invited.error || !invited.data.user)
        throw new RequestError(502, "Не удалось отправить приглашение. Проверь лимит отправки и журнал Auth. Если аккаунт успел создаться, повтори действие.");
      account = invited.data.user;
    }
    if (account.id === caller || requireOK(await db.from("alumni_admins").select("user_id").eq("user_id", account.id).maybeSingle()))
      throw new RequestError(403, "Нельзя привязать аккаунт администратора.");
    const other = requireOK(await db.from("alumni_drafts").select("profile_id").eq("owner_id", account.id).maybeSingle());
    if (other && other.profile_id !== profileId) throw new RequestError(409, "Эта почта уже привязана к другому ученику.");
    const bound = await db.from("alumni_drafts").update({ owner_id: account.id }).eq("profile_id", profileId).is("owner_id", null).select("profile_id").maybeSingle();
    if (bound.error || !bound.data) throw new RequestError(409, "Не удалось привязать аккаунт: профиль или почта уже заняты. Обнови список. Приглашение могло быть отправлено.");
    if (existing) {
      const sent = await mail.auth.resetPasswordForEmail(email, { redirectTo: STUDIO });
      return reply(200, { bound: true, email, message: sent.error
        ? "Существующий аккаунт привязан, но письмо восстановления не отправлено. Повтори отправку из карточки."
        : "Существующий аккаунт привязан. Запрошено письмо восстановления доступа." });
    }
    return reply(200, { bound: true, email, message: "Приглашение отправлено, аккаунт привязан к профилю." });
  } catch (e) {
    if (e instanceof RequestError) return reply(e.status, { error: e.message });
    console.error("invite-student failed", e instanceof Error ? e.name : "database error");
    return reply(500, { error: "Ошибка выдачи доступа. Проверь журнал Edge Function." });
  }
});
