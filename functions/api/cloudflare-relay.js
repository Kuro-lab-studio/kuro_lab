const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const ALLOWED_PREFIXES = ["/rest/v1/","/auth/v1/","/storage/v1/"];
const ALLOWED_FUNCTIONS = new Set(["/functions/v1/kuro-security-gate","/functions/v1/admin-console","/functions/v1/send-chat-push","/functions/v1/kurogames-online","/functions/v1/kuro-market-points","/functions/v1/kurogames-secret","/functions/v1/username-auth","/functions/v1/kurogames-activity","/functions/v1/change-password"]);
const ALLOWED_METHODS = new Set(["GET","POST","PUT","PATCH","DELETE","HEAD"]);
function json(value,status=200) {
  return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
function validatePath(value) {
  const path=String(value||"");
  if(!path.startsWith("/")||path.includes("..")||path.includes("://"))throw new Error("Invalid Supabase path");
  const pathname=path.split("?")[0];
  if(!ALLOWED_PREFIXES.some(prefix=>pathname.startsWith(prefix))&&!ALLOWED_FUNCTIONS.has(pathname))throw new Error("Supabase service is not allowed");
  const target=new URL(path,SUPABASE_URL);
  if(target.origin!==SUPABASE_URL)throw new Error("Invalid Supabase origin");
  return target;
}
function decodeBase64(value) {
  const binary=atob(String(value||""));const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  return bytes;
}
function encodeBase64(bytes) {
  let binary="";for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+0x8000,bytes.length)));
  return btoa(binary);
}
function safeHeaders(input) {
  const allowed=new Set(["authorization","apikey","content-type","accept","prefer","range","if-match","if-none-match","cache-control","accept-profile","content-profile","x-client-info","x-client-version","x-upsert","x-storage-api-version"]);
  const h=new Headers();for(const [k,v] of Object.entries(input||{}))if(allowed.has(k.toLowerCase())&&v!=null)h.set(k,String(v));
  if(!h.has("apikey"))h.set("apikey",SUPABASE_KEY);if(!h.has("authorization"))h.set("authorization","Bearer "+SUPABASE_KEY);
  return h;
}
const PROTECTED_CLIENT_TOOLS = new Map([
  ["admin-console", "admin"],
  ["shop-studio", "shop-studio"],
  ["kuro-security-monitor", "security-monitor"]
]);
const suspensionStatusCache = new Map();

async function checkActiveSuspension(headers) {
  const authorization=headers.get("authorization")||"";
  const bearer=authorization.match(/^Bearer\s+(.+)$/i);
  if(!bearer)return null;
  let claims;
  try{
    const part=bearer[1].split(".")[1];
    if(!part)return null;
    const base64=part.replace(/-/g,"+").replace(/_/g,"/");
    claims=JSON.parse(atob(base64+"=".repeat((4-base64.length%4)%4)));
  }catch(_){return null;}
  const userId=typeof claims?.sub==="string"?claims.sub:"";
  if(!userId||claims?.is_anonymous)return null;
  const cachedStatus=suspensionStatusCache.get(userId);
  if(cachedStatus&&cachedStatus.expiresAt>Date.now())return cachedStatus.value;
  const authHeaders=new Headers({apikey:headers.get("apikey")||SUPABASE_KEY,authorization});
  const now=new Date().toISOString();
  const query=new URLSearchParams({
    select:"id,ends_at",user_id:"eq."+userId,revoked_at:"is.null",
    starts_at:"lte."+now,ends_at:"gt."+now,limit:"1"
  });
  const statusResponse=await fetch(SUPABASE_URL+"/rest/v1/account_suspensions?"+query.toString(),{headers:authHeaders});
  if(statusResponse.status===401)return null;
  if(!statusResponse.ok)throw Object.assign(new Error("アカウントの利用状態を確認できません。時間をおいて再度お試しください。"),{status:503});
  const rows=await statusResponse.json().catch(()=>[]);
  const suspension=Array.isArray(rows)&&rows.length?rows[0]:null;
  if(suspensionStatusCache.size>500)suspensionStatusCache.clear();
  suspensionStatusCache.set(userId,{value:suspension,expiresAt:Date.now()+4000});
  return suspension;
}
function isSuspensionAllowedRequest(pathname,method) {
  if(pathname==="/rest/v1/account_suspensions"&&["GET","HEAD"].includes(method))return true;
  if(pathname==="/rest/v1/account_suspension_appeals"&&["GET","HEAD","POST"].includes(method))return true;
  if(pathname==="/rest/v1/account_suspension_appeal_messages"&&["GET","HEAD","POST"].includes(method))return true;
  if(pathname==="/rest/v1/admin_message_reads"&&["POST","PATCH","DELETE"].includes(method))return true;
  if(pathname==="/rest/v1/usage_events"&&method==="POST")return true;
  if(pathname==="/functions/v1/change-password"&&method==="POST")return true;
  return false;
}
async function proxy(payload, clientRequest) {
  const target=validatePath(payload.path),method=String(payload.method||"GET").toUpperCase();
  if(!ALLOWED_METHODS.has(method))throw Object.assign(new Error("Method not allowed"),{status:405});
  const headers=safeHeaders(payload.headers);
  const clientId=String(payload.clientId||"");
  const protectedTool=PROTECTED_CLIENT_TOOLS.get(clientId);
  // Username login and registration must work before a session exists.
  // The Edge Function validates the password and one-time gate token itself.
  const publicAuthFunction=target.pathname==="/functions/v1/username-auth";
  const guardedPath=target.pathname.startsWith("/rest/v1/")||
    target.pathname.startsWith("/storage/v1/")||
    (target.pathname.startsWith("/functions/v1/")&&
      target.pathname!=="/functions/v1/kuro-security-gate"&&
      !publicAuthFunction);
  if(protectedTool&&guardedPath) {
    const authorization=headers.get("authorization")||"";
    if(!authorization.startsWith("Bearer ")) {
      return {status:401,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
        isBinary:false,bodyBase64:"",bodyText:JSON.stringify({error:"KURO Security Gateにはログインが必要です。"}),service:"KURO Security Gate"};
    }
    const gateHeaders=new Headers({
      "authorization":authorization,
      "apikey":headers.get("apikey")||SUPABASE_KEY,
      "content-type":"application/json",
      "origin":"https://kurolab.cc.cd"
    });
    const clientIp=clientRequest?.headers.get("cf-connecting-ip")||"";
    const userAgent=clientRequest?.headers.get("user-agent")||"";
    const platform=clientRequest?.headers.get("sec-ch-ua-platform")||"";
    const language=clientRequest?.headers.get("accept-language")||"";
    if(clientIp)gateHeaders.set("x-real-ip",clientIp);
    if(userAgent)gateHeaders.set("user-agent",userAgent);
    if(platform)gateHeaders.set("sec-ch-ua-platform",platform);
    if(language)gateHeaders.set("accept-language",language);
    const gateResponse=await fetch(SUPABASE_URL+"/functions/v1/kuro-security-gate",{
      method:"POST",headers:gateHeaders,
      body:JSON.stringify({action:"check",tool:protectedTool})
    });
    const gateResult=await gateResponse.json().catch(()=>({}));
    if(!gateResponse.ok||gateResult?.allowed!==true) {
      const status=gateResponse.status>=500?503:(gateResponse.status===401?401:403);
      return {status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
        isBinary:false,bodyBase64:"",bodyText:JSON.stringify({error:gateResult?.message||"KURO Security Gateでアクセスが拒否されました。"}),service:"KURO Security Gate"};
    }
  }
  if((target.pathname.startsWith("/rest/v1/")||target.pathname.startsWith("/functions/v1/"))&&
     !isSuspensionAllowedRequest(target.pathname,method)) {
    const suspension=await checkActiveSuspension(headers);
    if(suspension) {
      return {status:403,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},
        isBinary:false,bodyBase64:"",bodyText:JSON.stringify({code:"ACCOUNT_TEMPORARILY_SUSPENDED",error:"このアカウントは一時停止中です。解除予定："+suspension.ends_at+"。問い合わせは一時停止画面から行えます。",ends_at:suspension.ends_at}),service:"KURO account suspension guard"};
    }
  }
  const body=!["GET","HEAD"].includes(method)&&payload.bodyBase64?decodeBase64(payload.bodyBase64):undefined;
  const upstream=await fetch(target.href,{method,headers,body,redirect:"manual"});
  const responseHeaders={};for(const k of ["content-type","cache-control","etag","content-range","accept-ranges","last-modified","location","x-request-id","preference-applied"]){const v=upstream.headers.get(k);if(v)responseHeaders[k]=v;}
  const bytes=new Uint8Array(await upstream.arrayBuffer()),type=String(upstream.headers.get("content-type")||"application/octet-stream");
  const isBinary=!/(json|text|xml|javascript|form|csv)/i.test(type);
  return {status:upstream.status,headers:responseHeaders,isBinary,bodyBase64:isBinary?encodeBase64(bytes):"",bodyText:isBinary?"":new TextDecoder().decode(bytes),service:"KURO Cloudflare Supabase Proxy"};
}
export async function onRequest(context) {
  const {request}=context;try {
    const url=new URL(request.url);
    if(request.method==="GET"&&url.searchParams.get("health")==="1")return json({ready:true,service:"KURO Cloudflare Supabase Proxy",transport:"cloudflare-worker",realtimeProxy:true});
    if(request.method==="GET") {
      const target=validatePath(url.searchParams.get("resource"));
      const isPublicObject=target.pathname.startsWith("/storage/v1/object/public/");
      const isSignedPrivateMedia=target.pathname.startsWith("/storage/v1/object/sign/kuro-sns-private-media/")&&Boolean(target.searchParams.get("token"));
      if(!isPublicObject&&!isSignedPrivateMedia)return json({error:"Only public objects or token-signed KURO SNS private media may be fetched here"},403);
      const upstream=await fetch(target.href,{headers:isPublicObject?safeHeaders({}):new Headers({apikey:SUPABASE_KEY})});
      return new Response(await upstream.arrayBuffer(),{status:upstream.status,headers:{
        "Content-Type":upstream.headers.get("content-type")||"application/octet-stream",
        "Cache-Control":isPublicObject?"public, max-age=300, stale-while-revalidate=600":"private, no-store"
      }});
    }
    if(request.method!=="POST")return json({error:"Method not allowed"},405);
    return json(await proxy(await request.json(),request));
  }catch(error){return json({ok:false,error:error&&error.message||"KURO Cloudflare proxy failed"},Number(error&&error.status)||502);}
}
