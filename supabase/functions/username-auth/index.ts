import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://kurosns.cc.cd",
  "https://www.kurosns.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd",
  "https://kurogame.cc.cd",
  "https://www.kurogame.cc.cd",
  "https://kurogamesmaker.github.io",
]);
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
const KURO_ID_PATTERN = /^KURO-[A-Z0-9]{16}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GENERIC_LOGIN_ERROR = "ユーザーネームまたはパスワードが正しくありません。";
const KUROGAME_API_URL = "https://api.kurogame.cc.cd";
const KUROLAB_GATE_URL = "https://kurolab.cc.cd";
const KUROLAB_GATE_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd",
]);

function cors(origin: string | null) {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
function reply(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function norm(value: unknown) {
  return String(value || "").trim().toLowerCase();
}
function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, character => "\\" + character);
}
function validIdentity(value: string, action: string) {
  return USERNAME_PATTERN.test(value) || (action === "login" && (KURO_ID_PATTERN.test(value) || (value.length <= 254 && EMAIL_PATTERN.test(value))));
}
async function createKuroIdGateIdentity(value: string) {
  const normalized = String(value).toUpperCase();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("kuro-auth-kuro-id:" + normalized));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return "kuroid_" + hash.slice(0, 16);
}
async function consumeGate(action: string, identity: string, gateToken: string, origin: string | null, clientApp = "") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  const isKuroLabRequest = clientApp === "kuro-lab" || KUROLAB_GATE_ORIGINS.has(origin || "");
  const gateUrl = clientApp === "kuro-sns"
    ? "https://api.kurosns.cc.cd/api/auth-gate"
    : isKuroLabRequest
      ? KUROLAB_GATE_URL + "/api/kuro-auth/gate"
      : KUROGAME_API_URL + "/api/kuro-auth/gate";
  const response = await fetch(gateUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ operation: "consume", authAction: action, identity, token: gateToken }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json().catch(() => null);
  return { response, result };
}
async function findAuthUser(admin: any, identity: string) {
  if (USERNAME_PATTERN.test(identity) || KURO_ID_PATTERN.test(identity)) {
    const isKuroId = KURO_ID_PATTERN.test(identity);
    const query = admin.from("profiles").select("id,username");
    const { data, error } = isKuroId
      ? await query.eq("kuro_id", identity.toUpperCase()).maybeSingle()
      : await query.ilike("username", escapeLike(identity)).maybeSingle();
    if (error) throw error;
    if (!data?.id) return null;
    const lookup = await admin.auth.admin.getUserById(data.id);
    if (lookup.error || !lookup.data?.user) return null;
    return { user: lookup.data.user, username: String(data.username || "") };
  }

  for (let page = 1; page <= 10; page++) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (listed.error) throw listed.error;
    const users = Array.isArray(listed.data?.users) ? listed.data.users : [];
    const user = users.find((candidate: any) => norm(candidate.email) === identity);
    if (user) {
      const profile = await admin.from("profiles").select("username").eq("id", user.id).maybeSingle();
      if (profile.error) throw profile.error;
      return { user, username: String(profile.data?.username || user.user_metadata?.username || "") };
    }
    if (users.length < 1000) break;
  }
  return null;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply({ error: "Origin not allowed" }, 403, origin);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return reply({ error: "認証サーバーの設定が不足しています。" }, 503, origin);

  const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
  const anonClient = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });

  try {
    const body = await req.json();
    const action = String(body?.action || "");
    const identity = norm(body?.identity || body?.username);
    const password = String(body?.password || "");
    const gateToken = String(body?.gateToken || "");
    const registrationEmail = norm(body?.email);
    const clientApp = String(body?.clientApp || "");
    if (clientApp && clientApp !== "kuro-sns" && clientApp !== "kuro-lab") return reply({ error: "不正な認証リクエストです。" }, 400, origin);
    if (clientApp === "kuro-sns" && origin !== "https://kurosns.cc.cd" && origin !== "https://www.kurosns.cc.cd" && origin !== "https://kurolab.cc.cd") return reply({ error: "Origin not allowed" }, 403, origin);

    if (action === "change_username") {
      const username = String(body?.username || "").trim();
      if (!USERNAME_PATTERN.test(username)) return reply({ error: "ユーザーネームは半角英数字と_の3〜24文字で入力してください。" }, 400, origin);
      const bearer = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim() || "";
      if (!bearer) return reply({ error: "ログインしてください。" }, 401, origin);
      const { data: verified, error: verifyError } = await admin.auth.getUser(bearer);
      if (verifyError || !verified.user) return reply({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401, origin);
      const previous = await admin.from("profiles").select("username").eq("id", verified.user.id).maybeSingle();
      if (previous.error) throw previous.error;
      const existing = await admin.from("profiles").select("id").ilike("username", escapeLike(username)).maybeSingle();
      if (existing.error) throw existing.error;
      if (existing.data && existing.data.id !== verified.user.id) return reply({ error: "このユーザーネームは既に使用されています。" }, 409, origin);
      const updated = await admin.from("profiles").update({ username }).eq("id", verified.user.id).select("id,username").maybeSingle();
      if (updated.error) return reply({ error: /unique|duplicate/i.test(updated.error.message || "") ? "このユーザーネームは既に使用されています。" : "プロフィールを更新できませんでした。" }, 409, origin);
      const metaUpdate = await admin.auth.admin.updateUserById(verified.user.id, {
        user_metadata: { ...(verified.user.user_metadata || {}), username, handle: username }
      });
      if (metaUpdate.error) {
        if (previous.data?.username) await admin.from("profiles").update({ username: previous.data.username }).eq("id", verified.user.id);
        throw metaUpdate.error;
      }
      return reply({ success: true, username: updated.data?.username || username, source: "supabase" }, 200, origin);
    }

    if (action !== "register" && action !== "login") return reply({ error: "不正なリクエストです。" }, 400, origin);
    if (!validIdentity(identity, action)) {
      return reply({ error: action === "register" ? "ユーザーネームは半角英数字と_の3〜24文字で入力してください。" : GENERIC_LOGIN_ERROR }, 400, origin);
    }
    if (password.length < 8 || password.length > 72 || new TextEncoder().encode(password).byteLength > 256) {
      return reply({ error: action === "register" ? "パスワードは8〜72文字で入力してください。" : GENERIC_LOGIN_ERROR }, 400, origin);
    }
    if (!/^[a-f0-9]{64}$/i.test(gateToken)) return reply({ error: "認証情報がありません。再読み込みしてもう一度お試しください。" }, 403, origin);

    const gateIdentity = action === "login" && KURO_ID_PATTERN.test(identity)
      ? await createKuroIdGateIdentity(identity)
      : identity;
    const gate = await consumeGate(action, gateIdentity, gateToken, origin, clientApp);
    if (!gate.response.ok || gate.result?.success !== true) {
      return reply({ error: gate.result?.message || "認証情報の有効期限が切れました。もう一度お試しください。" }, gate.response.status === 429 ? 429 : gate.response.status >= 500 ? 503 : 403, origin);
    }

    if (action === "register") {
      const username = identity;
      if (!registrationEmail || registrationEmail.length > 254 || !EMAIL_PATTERN.test(registrationEmail)) {
        return reply({ error: "有効なメールアドレスを入力してください。" }, 400, origin);
      }
      const duplicate = await admin.from("profiles").select("id").ilike("username", escapeLike(username)).maybeSingle();
      if (duplicate.error) throw duplicate.error;
      if (duplicate.data) return reply({ error: "このユーザーネームは既に使用されています。" }, 409, origin);

      const authEmail = registrationEmail;
      const created = await admin.auth.admin.createUser({
        email: authEmail,
        password,
        email_confirm: true,
        user_metadata: {
          username,
          handle: username,
          kuro_username_login: true,
          kuro_password_configured: true,
          ...(registrationEmail ? { contact_email: registrationEmail } : {}),
        },
      });
      if (created.error || !created.data?.user) {
        const detail = String(created.error?.message || "");
        console.error("KURO account creation failed in Supabase Auth", {
          code: created.error?.code || null,
          message: detail.slice(0, 240),
        });
        if (/email.*(already|registered|exists)|already.*email/i.test(detail) || /user already registered/i.test(detail)) {
          return reply({ error: "このメールアドレスは既に使用されています。" }, 409, origin);
        }
        if (/already registered|user already exists|duplicate key value|unique constraint/i.test(detail)) {
          return reply({ error: "このユーザーネームは既に使用されています。" }, 409, origin);
        }
        return reply({ error: "アカウントを作成できませんでした。時間をおいて再度お試しください。" }, 500, origin);
      }
      const user = created.data.user;
      try {
        // The Auth trigger normally creates this row. Keep registration reliable even
        // when that trigger is absent or has not been applied in the target project.
        let profile = await admin.from("profiles").select("id,username").eq("id", user.id).maybeSingle();
        if (profile.error) throw profile.error;
        if (!profile.data) {
          const inserted = await admin.from("profiles").upsert({
            id: user.id,
            username,
            display_name: username,
            bio: "",
          }, { onConflict: "id", ignoreDuplicates: true }).select("id,username").maybeSingle();
          if (inserted.error) throw inserted.error;
          profile = inserted.data
            ? inserted
            : await admin.from("profiles").select("id,username").eq("id", user.id).maybeSingle();
        }
        if (profile.error || !profile.data || norm(profile.data.username) !== username.toLowerCase()) {
          throw profile.error || new Error("共通プロフィールを作成できませんでした。");
        }
        const signedIn = await anonClient.auth.signInWithPassword({ email: authEmail, password });
        if (signedIn.error || !signedIn.data?.session) throw signedIn.error || new Error("セッションを作成できませんでした。");
        return reply({ session: signedIn.data.session, user: signedIn.data.user, source: "supabase" }, 200, origin);
      } catch (error) {
        try { await admin.auth.admin.deleteUser(user.id); } catch (_) {}
        throw error;
      }
    }

    const found = await findAuthUser(admin, identity);
    if (!found?.user?.email || !found.username) return reply({ error: GENERIC_LOGIN_ERROR }, 401, origin);
    const signedIn = await anonClient.auth.signInWithPassword({ email: found.user.email, password });
    if (signedIn.error || !signedIn.data?.session) return reply({ error: GENERIC_LOGIN_ERROR }, 401, origin);
    return reply({ session: signedIn.data.session, user: signedIn.data.user, source: "supabase" }, 200, origin);
  } catch (error) {
    console.error("username-auth error", error);
    return reply({ error: "認証処理でエラーが発生しました。時間をおいて再度お試しください。" }, 500, origin);
  }
});
