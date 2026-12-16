const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd",
  "https://kurogame.cc.cd",
  "https://www.kurogame.cc.cd"
]);
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
const KURO_ID_PATTERN = /^KURO-[A-Z0-9]{16}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const AUTH_ACTIONS = new Set(["login","register"]);
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const TOKEN_TTL_MS = 2 * 60 * 1000;

function json(data,status=200,origin="") {
  const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Vary":"Origin"};
  if(origin&&ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"]=origin;
  return new Response(JSON.stringify(data),{status,headers});
}
function corsHeaders(origin) {
  const headers=new Headers({"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"content-type","Access-Control-Max-Age":"600","Vary":"Origin"});
  if(origin&&ALLOWED_ORIGINS.has(origin)) headers.set("Access-Control-Allow-Origin",origin);
  return headers;
}
async function sha256(value) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,"0")).join("");
}
async function readJson(request) {
  const declaredLength=Number(request.headers.get("content-length")||0);
  if(Number.isFinite(declaredLength)&&declaredLength>4096) return {error:"request_too_large"};
  const raw=await request.text();
  if(new TextEncoder().encode(raw).byteLength>4096) return {error:"request_too_large"};
  try {
    const value=JSON.parse(raw||"{}");
    return value&&typeof value==="object"&&!Array.isArray(value)?{value}:{error:"invalid_json"};
  } catch(_) { return {error:"invalid_json"}; }
}

/**
 * Cloudflare D1-backed preflight gate for username/password registration and login.
 * Only hashes of the username, client IP and one-time token are persisted.
 * Passwords and Supabase session data are never accepted by this endpoint.
 */
export async function handleKuroAuthGate(request,env) {
  const origin=request.headers.get("Origin")||"";
  if(request.method==="OPTIONS") {
    if(!ALLOWED_ORIGINS.has(origin)) return new Response(null,{status:403});
    return new Response(null,{status:204,headers:corsHeaders(origin)});
  }
  if(request.method!=="POST") return json({success:false,error:"method_not_allowed"},405,origin);
  const bodyResult=await readJson(request);
  if(bodyResult.error) return json({success:false,error:bodyResult.error},400,origin);
  const body=bodyResult.value;
  const operation=String(body.operation||"");
  const authAction=String(body.authAction||"");
  const identity=String(body.identity||body.username||"").trim();
  const validUsername=USERNAME_PATTERN.test(identity);
  const validEmail=EMAIL_PATTERN.test(identity)&&identity.length<=254;
  const validKuroId=authAction==="login"&&KURO_ID_PATTERN.test(identity);
  if(!AUTH_ACTIONS.has(authAction)||!(validUsername||(authAction==="login"&&validEmail)||validKuroId)) {
    return json({success:false,error:"invalid_auth_gate_request"},400,origin);
  }
  const database=env?.KURO_BACKEND_DB;
  if(!database) return json({success:false,error:"auth_gate_unavailable"},503,origin);

  try {
    const normalizedIdentity=validKuroId
      ?"kuroid_"+(await sha256("kuro-auth-kuro-id:"+identity.toUpperCase())).slice(0,16)
      :identity.toLowerCase();
    const usernameHash=await sha256("kuro-auth-username:"+normalizedIdentity);
    if(operation==="issue") {
      if(!ALLOWED_ORIGINS.has(origin)) return json({success:false,error:"origin_not_allowed"},403,origin);
      // CF-Connecting-IP is set by Cloudflare. Never trust client-supplied forwarding headers.
      const ip=String(request.headers.get("CF-Connecting-IP")||"").trim();
      if(!ip||ip.length>64) return json({success:false,error:"client_ip_unavailable"},503,origin);
      const nowMs=Date.now();
      const now=new Date(nowMs).toISOString();
      const cutoff=new Date(nowMs-WINDOW_MS).toISOString();
      const ipHash=await sha256("kuro-auth-ip:"+ip);
      const rate=await database.prepare(
        "INSERT INTO kuro_auth_gate_attempts(ip_hash,window_started_at,attempts,updated_at) VALUES(?,?,1,?) " +
        "ON CONFLICT(ip_hash) DO UPDATE SET " +
        "attempts=CASE WHEN kuro_auth_gate_attempts.window_started_at<=? THEN 1 ELSE kuro_auth_gate_attempts.attempts+1 END, " +
        "window_started_at=CASE WHEN kuro_auth_gate_attempts.window_started_at<=? THEN excluded.window_started_at ELSE kuro_auth_gate_attempts.window_started_at END, " +
        "updated_at=excluded.updated_at RETURNING attempts"
      ).bind(ipHash,now,now,cutoff,cutoff).first();
      const attempts=Number(rate?.attempts);
      if(!Number.isSafeInteger(attempts)||attempts<1) return json({success:false,error:"auth_gate_unavailable"},503,origin);
      if(attempts>MAX_ATTEMPTS) return json({success:false,error:"rate_limited",
        message:"試行回数が多すぎます。10分ほど待ってから再度お試しください。"},429,origin);

      const token=randomToken();
      const tokenHash=await sha256("kuro-auth-token:"+token);
      const expiresAt=new Date(nowMs+TOKEN_TTL_MS).toISOString();
      await database.prepare(
        "DELETE FROM kuro_auth_gate_tokens WHERE expires_at<=? OR (consumed_at IS NOT NULL AND consumed_at<=?)"
      ).bind(now,cutoff).run();
      await database.prepare("DELETE FROM kuro_auth_gate_attempts WHERE updated_at<=?")
        .bind(new Date(nowMs-24*60*60*1000).toISOString()).run();
      await database.prepare(
        "INSERT INTO kuro_auth_gate_tokens(token_hash,username_hash,auth_action,ip_hash,created_at,expires_at,consumed_at) VALUES(?,?,?,?,?,?,NULL)"
      ).bind(tokenHash,usernameHash,authAction,ipHash,now,expiresAt).run();
      return json({success:true,token,expiresAt,source:"cloudflare-d1"},200,origin);
    }

    if(operation==="consume") {
      const token=String(body.token||"");
      if(!/^[a-f0-9]{64}$/i.test(token)) return json({success:false,error:"auth_gate_token_invalid"},403,origin);
      const tokenHash=await sha256("kuro-auth-token:"+token.toLowerCase());
      const now=new Date().toISOString();
      const consumed=await database.prepare(
        "UPDATE kuro_auth_gate_tokens SET consumed_at=? WHERE token_hash=? AND username_hash=? " +
        "AND auth_action=? AND consumed_at IS NULL AND expires_at>? RETURNING token_hash"
      ).bind(now,tokenHash,usernameHash,authAction,now).first();
      if(!consumed) return json({success:false,error:"auth_gate_token_invalid",
        message:"認証の有効期限が切れたか、確認情報が無効です。もう一度お試しください。"},403,origin);
      return json({success:true,source:"cloudflare-d1"},200,origin);
    }
    return json({success:false,error:"unsupported_operation"},400,origin);
  } catch(error) {
    console.error("KURO D1 auth gate failed",error?.message||error);
    return json({success:false,error:"auth_gate_unavailable"},503,origin);
  }
}
