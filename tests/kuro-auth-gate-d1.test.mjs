import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { handleKuroAuthGate } from "../kuro-auth-gate-d1.js";

const ORIGIN="https://kurolab.cc.cd";
const USERNAME="KuroUser";
function fakeDb() {
  let attempts=0;
  const tokens=new Map();
  const statements=[];
  return {
    statements,tokens,
    prepare(sql) {
      let values=[];
      return {
        bind(...args){values=args;return this;},
        async run(){
          statements.push({sql,values});
          if(sql.includes("INSERT INTO kuro_auth_gate_tokens")) {
            tokens.set(values[0],{usernameHash:values[1],action:values[2],expiresAt:values[5],consumedAt:null});
          }
          return {meta:{changes:1}};
        },
        async first(){
          statements.push({sql,values});
          if(sql.includes("INSERT INTO kuro_auth_gate_attempts")) return {attempts:++attempts};
          if(sql.includes("UPDATE kuro_auth_gate_tokens SET consumed_at")) {
            const [consumedAt,tokenHash,usernameHash,action,now]=values;
            const row=tokens.get(tokenHash);
            if(!row||row.usernameHash!==usernameHash||row.action!==action||row.consumedAt||row.expiresAt<=now) return null;
            row.consumedAt=consumedAt;
            return {token_hash:tokenHash};
          }
          return null;
        }
      };
    }
  };
}
function makeRequest(body,{origin=ORIGIN,ip="203.0.113.10"}={}) {
  const headers={"Content-Type":"application/json","CF-Connecting-IP":ip};
  if(origin) headers.Origin=origin;
  return new Request("https://kurolab.cc.cd/api/kuro-auth/gate",{method:"POST",headers,body:JSON.stringify(body)});
}
async function issue(db,action="login",username=USERNAME,ip="203.0.113.10",origin=ORIGIN) {
  return handleKuroAuthGate(makeRequest({operation:"issue",authAction:action,username},{origin,ip}),{KURO_BACKEND_DB:db});
}
async function consume(db,token,action="login",username=USERNAME) {
  return handleKuroAuthGate(makeRequest({operation:"consume",authAction:action,username,token},{origin:""}),{KURO_BACKEND_DB:db});
}

test("D1 issues a hashed, short-lived one-time proof and accepts it only once",async()=>{
  const db=fakeDb();
  const issued=await issue(db);
  const payload=await issued.json();
  assert.equal(issued.status,200);
  assert.equal(payload.success,true);
  assert.match(payload.token,/^[a-f0-9]{64}$/);
  assert.equal(payload.source,"cloudflare-d1");
  assert.equal(db.tokens.size,1);
  assert.notEqual(Array.from(db.tokens.keys())[0],payload.token);
  assert.equal((await consume(db,payload.token)).status,200);
  assert.equal((await consume(db,payload.token)).status,403);
});

test("D1 limits each Cloudflare-observed IP to eight username auth preflights per window",async()=>{
  const db=fakeDb();
  for(let i=0;i<8;i++) assert.equal((await issue(db,"login",USERNAME,"198.51.100.8")).status,200);
  const blocked=await issue(db,"register",USERNAME,"198.51.100.8");
  assert.equal(blocked.status,429);
  assert.equal((await blocked.json()).error,"rate_limited");
});

test("KURO GAMES apex and www origins can issue login proofs",async()=>{
  const db=fakeDb();
  for (const origin of ["https://kurogame.cc.cd","https://www.kurogame.cc.cd"]) {
    const response=await issue(db,"login",USERNAME,"203.0.113.21",origin);
    assert.equal(response.status,200,origin);
    assert.equal((await response.json()).success,true);
  }
});

test("proof cannot be consumed for another username or authentication action",async()=>{
  const db=fakeDb();
  const token=(await (await issue(db,"register")).json()).token;
  assert.equal((await consume(db,token,"login")).status,403);
  assert.equal((await consume(db,token,"register","DifferentUser")).status,403);
  assert.equal((await consume(db,token,"register")).status,200);
});

test("issue requires a recognized origin and Cloudflare connection IP",async()=>{
  const db=fakeDb();
  assert.equal((await issue(db,"login",USERNAME,"203.0.113.99","https://attacker.example")).status,403);
  const noIp=await handleKuroAuthGate(new Request("https://kurolab.cc.cd/api/kuro-auth/gate",{
    method:"POST",headers:{"Content-Type":"application/json","Origin":ORIGIN},
    body:JSON.stringify({operation:"issue",authAction:"login",username:USERNAME})
  }),{KURO_BACKEND_DB:db});
  assert.equal(noIp.status,503);
});

test("username-auth consumes the Cloudflare anti-abuse gate then delegates passwords to Supabase Auth",()=>{
  const source=fs.readFileSync(new URL("../supabase/functions/username-auth/index.ts",import.meta.url),"utf8");
  assert.ok(source.includes('const KUROGAME_API_URL = "https://api.kurogame.cc.cd"'));
  assert.ok(source.includes('const KUROLAB_GATE_URL = "https://kurolab.cc.cd"'));
  assert.ok(source.includes('clientApp === "kuro-lab"'));
  assert.ok(source.includes('KUROLAB_GATE_URL + "/api/kuro-auth/gate"'));
  assert.ok(source.includes('KUROGAME_API_URL + "/api/kuro-auth/gate"'));
  assert.ok(source.includes('"https://kurogame.cc.cd"'));
  assert.ok(source.includes('"https://www.kurogame.cc.cd"'));
  assert.ok(source.includes("async function consumeGate"));
  assert.ok(source.includes('operation: "consume"'));
  assert.ok(source.includes("gateToken"));
  assert.ok(source.includes("anonClient.auth.signInWithPassword"));
  assert.ok(source.includes("admin.auth.admin.createUser"));
  assert.ok(source.includes('upsert({'));
  assert.ok(source.includes('ignoreDuplicates: true'));
  assert.ok(source.includes('display_name: username'));
  assert.equal(source.includes("/api/kuro-auth/credentials"), false);
  assert.equal(source.includes("kuro_auth_credentials"), false);
  assert.equal(source.includes("callD1"), false);
  const registerLogin=source.slice(source.indexOf('if (action !== "register"'));
  assert.doesNotMatch(registerLogin,/kuro_username_auth_rate_limit/);
});

test("KURO ID login identities pass the D1 gate without persisting the raw ID", async () => {
  const db=fakeDb();
  const kuroId="KURO-0123456789ABCDEF";
  const issued=await issue(db,"login",kuroId);
  assert.equal(issued.status,200);
  const payload=await issued.json();
  assert.equal(payload.success,true);
  assert.equal((await consume(db,payload.token,"login",kuroId)).status,200);
  assert.equal(db.statements.some(statement=>statement.values.includes(kuroId)),false);
  const register=await handleKuroAuthGate(makeRequest({operation:"issue",authAction:"register",identity:kuroId}),{KURO_BACKEND_DB:db});
  assert.equal(register.status,400);
});

test("email login identities pass the D1 rate-limit gate", async () => {
  const db = fakeDb();
  const email = "existing.user@example.com";
  const issued = await handleKuroAuthGate(makeRequest({
    operation: "issue", authAction: "login", identity: email
  }), { KURO_BACKEND_DB: db });
  assert.equal(issued.status, 200);
  const payload = await issued.json();
  assert.equal(payload.success, true);
  assert.equal(db.tokens.size, 1);
});

test("KURO GAMES Supabase and Storage relays stay on the active site origin",()=>{
  const source=fs.readFileSync(new URL("../games/index.html",import.meta.url),"utf8");
  assert.ok(source.includes('const KURO_CLOUDFLARE_PROXY_URL=window.location.origin+"/api/cloudflare-relay"'));
  assert.ok(source.includes('window.location.origin+"/api/kuro-storage-relay":KURO_CLOUDFLARE_PROXY_URL'));
  assert.equal(source.includes('https://kurolab.cc.cd/api/cloudflare-relay'),false);
});

test("malformed email identities are rejected by the D1 gate", async () => {
  const db = fakeDb();
  const issued = await handleKuroAuthGate(makeRequest({
    operation: "issue", authAction: "login", identity: "not-an-email"
  }), { KURO_BACKEND_DB: db });
  assert.equal(issued.status, 400);
});
