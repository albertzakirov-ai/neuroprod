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

// A correction is intentionally restricted to an unused, empty account.
function emptyDraft(d: { photo_path?: unknown; bio?: unknown; socials?: unknown; works?: unknown }) {
  const emptyList = (v: unknown) => v == null || (Array.isArray(v) && v.length === 0);
  return (d.photo_path == null || d.photo_path === "") && (d.bio == null || d.bio === "") &&
    emptyList(d.socials) && emptyList(d.works);
}
function unusedAccount(u: { email_confirmed_at?: string | null; last_sign_in_at?: string | null } | null | undefined) {
  return !!u && !u.email_confirmed_at && !u.last_sign_in_at;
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
    if (!["invite", "status", "recovery", "correct_email"].includes(action)) throw new RequestError(400, "Неизвестное действие.");
    const profile = requireOK(await db.from("alumni_profiles").select("id,name").eq("id", profileId).maybeSingle());
    if (!profile) throw new RequestError(404, "Профиль не найден.");
    let draft = requireOK(await db.from("alumni_drafts").select("profile_id,owner_id,photo_path,bio,socials,works").eq("profile_id", profileId).maybeSingle());
    if (action === "status") {
      if (!draft?.owner_id) return reply(200, { bound: false });
      const account = requireOK(await db.auth.admin.getUserById(draft.owner_id)).user;
      return reply(200, { bound: true, email: account?.email || null, confirmed: !!account?.email_confirmed_at, signed_in: !!account?.last_sign_in_at, can_correct_email: unusedAccount(account) && emptyDraft(draft) });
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
    if (action === "correct_email") {
      if (!draft?.owner_id) throw new RequestError(409, "Сначала выдай доступ.");
      const previousOwner = draft.owner_id;
      const previous = requireOK(await db.auth.admin.getUserById(previousOwner)).user;
      const expectedEmail = typeof body.expected_email === "string" ? body.expected_email.trim().toLowerCase() : "";
      if (!previous?.email || previous.email.toLowerCase() !== expectedEmail)
        throw new RequestError(409, "Почта изменилась. Обнови карточку и проверь адрес.");
      if (email === expectedEmail) throw new RequestError(400, "Новая почта совпадает со старой.");
      if (!unusedAccount(previous) || !emptyDraft(draft))
        throw new RequestError(409, "Аккаунт уже активирован или содержит данные. Нужна отдельная проверка владельца.");
      if (previousOwner === caller || requireOK(await db.from("alumni_admins").select("user_id").eq("user_id", previousOwner).maybeSingle()))
        throw new RequestError(403, "Нельзя менять доступ администратора.");
      // Never transfer the old Auth identity: an outstanding invitation to the wrong
      // address must not be able to access the profile after the owner is switched.
      let replacement = null;
      for (let page = 1; page <= 20; page++) {
        const result = requireOK(await db.auth.admin.listUsers({ page, perPage: 1000 }));
        replacement = result.users.find(u => u.email?.toLowerCase() === email) || null;
        if (replacement || result.users.length < 1000) break;
        if (page === 20) throw new RequestError(503, "Превышен лимит поиска аккаунтов.");
      }
      const existing = !!replacement;
      if (replacement) {
        if (replacement.id === caller || requireOK(await db.from("alumni_admins").select("user_id").eq("user_id", replacement.id).maybeSingle()))
          throw new RequestError(403, "Нельзя привязать аккаунт администратора.");
        const other = requireOK(await db.from("alumni_drafts").select("profile_id").eq("owner_id", replacement.id).maybeSingle());
        if (other) throw new RequestError(409, "Эта почта уже привязана к профилю.");
        if (!unusedAccount(replacement)) throw new RequestError(409, "Новая почта принадлежит активированному аккаунту. Требуется отдельная проверка.");
      } else {
        const invited = await db.auth.admin.inviteUserByEmail(email, { redirectTo: STUDIO });
        if (invited.error || !invited.data.user)
          throw new RequestError(502, "Не удалось отправить новое приглашение. Старый доступ не изменён. Проверь журнал Auth и повтори.");
        replacement = invited.data.user;
      }
      if (!replacement || replacement.id === previousOwner)
        throw new RequestError(409, "Не удалось создать отдельный аккаунт.");
      // Re-read old Auth state after inviting; compare-and-swap the draft owner and
      // empty content snapshot to avoid overwriting a concurrent profile edit.
      const latest = requireOK(await db.auth.admin.getUserById(previousOwner)).user;
      if (!unusedAccount(latest) || latest?.email?.toLowerCase() !== expectedEmail)
        throw new RequestError(409, "Старый аккаунт изменился. Доступ не перенесён; новое приглашение могло быть отправлено.");
      let update = db.from("alumni_drafts").update({ owner_id: replacement.id })
        .eq("profile_id", profileId).eq("owner_id", previousOwner);
      for (const key of ["photo_path", "bio", "socials", "works"] as const) {
        const value = draft[key];
        update = value == null ? update.is(key, null) : update.eq(key, Array.isArray(value) ? JSON.stringify(value) : value);
      }
      const switched = await update.select("profile_id").maybeSingle();
      if (switched.error || !switched.data)
        throw new RequestError(409, "Профиль изменился или новая почта уже занята. Доступ не перенесён; новое приглашение могло быть отправлено.");
      if (existing) {
        const sent = await mail.auth.resetPasswordForEmail(email, { redirectTo: STUDIO });
        return reply(200, { bound: true, email, message: sent.error
          ? "Почта исправлена. Старый аккаунт отвязан; письмо не отправлено. Отправь восстановление доступа из карточки."
          : "Почта исправлена. Старый аккаунт отвязан; запрошено письмо восстановления на новый адрес." });
      }
      return reply(200, { bound: true, email, message: "Почта исправлена. Старый аккаунт отвязан, приглашение отправлено на новый адрес." });
    }
    if (draft?.owner_id) throw new RequestError(409, "Этот профиль уже привязан. Используй восстановление доступа.");
    if (!draft) {
      const created = await db.from("alumni_drafts").insert({ profile_id: profileId }).select("profile_id,owner_id,photo_path,bio,socials,works").single();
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
