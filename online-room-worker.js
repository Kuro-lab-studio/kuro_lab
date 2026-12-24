const encoder = new TextEncoder();
const SUPABASE_FUNCTION = "kurogames-online";
import { adaptUnoSnapshot, chooseUnoAction, createSeededRandom } from "./kuro-ai/index.mjs";
import { KURO_AI_PLAYER_ID } from "./kuro-ai/d1-runner.mjs";
import { readKuroAiRuntimeSettings, getKuroAiGameSettings, reserveKuroAiRoom, setKuroAiRoomStatus, releaseKuroAiRoom } from "./kuro-ai/runtime-config.mjs";
import { recordKuroAiRuntimeMetric, isKuroAiCircuitOpen } from "./kuro-ai/metrics.mjs";

const UNON_GAME_ID = "faa155cb-2143-4361-9a96-dc759d334e46";
const FPS_GAME_ID = "804a2b62-28e5-4e4a-a60e-f6c0386e819b";
const FPS_WEAPONS = {
  0: { cooldownMs: 95, maxDamage: 102, range: 200, pelletDamage: 34, pellets: 1, headMultiplier: 3, falloffStart: 28, minFalloff: 0.65 },
  1: { cooldownMs: 200, maxDamage: 135, range: 200, pelletDamage: 45, pellets: 1, headMultiplier: 3, falloffStart: 28, minFalloff: 0.65 },
  2: { cooldownMs: 850, maxDamage: 270, range: 120, pelletDamage: 15, pellets: 9, headMultiplier: 2, falloffStart: 10, minFalloff: 0.35 },
  3: { cooldownMs: 1200, maxDamage: 420, range: 200, pelletDamage: 140, pellets: 1, headMultiplier: 3, falloffStart: 0, minFalloff: 1 },
};


function fpsCreateSeededRandom(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Rebuilds the exact static collision boxes used by the Block FPS client.
 * The gameplay map is deterministic (seeds 20261127 and 9090); no client
 * supplied collision data is trusted by the server.
 */
export function buildFpsMapSolids() {
  const solids = [];
  const placed = [];
  const R = fpsCreateSeededRandom(20261127);
  const RB = fpsCreateSeededRandom(9090);
  const ARENA = 48;
  function reg(cx, cz, w, h, d) {
    solids.push({
      minx: cx - w / 2, maxx: cx + w / 2,
      minz: cz - d / 2, maxz: cz + d / 2,
      miny: 0, maxy: h,
    });
  }
  function free(cx, cz, hw, hd, margin) {
    if (Math.abs(cx) > ARENA - 6 - hw || Math.abs(cz) > ARENA - 6 - hd) return false;
    if (Math.hypot(cx, cz) - Math.max(hw, hd) < 12) return false;
    for (const p of placed) {
      if (Math.abs(cx - p.cx) < hw + p.hw + margin &&
          Math.abs(cz - p.cz) < hd + p.hd + margin) return false;
    }
    return true;
  }
  function claim(cx, cz, hw, hd) { placed.push({ cx, cz, hw, hd }); }
  function addContainer(cx, cz, alongX, stack) {
    const w = alongX ? 6 : 2.4, d = alongX ? 2.4 : 6;
    reg(cx, cz, w, stack ? 5.2 : 2.6, d);
    claim(cx, cz, w / 2, d / 2);
  }
  function addCrate(cx, cz, stack) {
    reg(cx, cz, 1.2, stack ? 2.4 : 1.2, 1.2);
    claim(cx, cz, 0.6, 0.6);
  }
  function addBarrier(cx, cz, alongX) {
    const w = alongX ? 3 : 0.8, d = alongX ? 0.8 : 3;
    reg(cx, cz, w, 1, d);
    claim(cx, cz, w / 2, d / 2);
  }
  function addBarrel(cx, cz) { reg(cx, cz, 0.84, 1.1, 0.84); }
  function addTree(cx, cz) {
    // The client collision proxy intentionally uses this fixed trunk-sized box.
    reg(cx, cz, 0.6, 3.2, 0.6);
    claim(cx, cz, 0.5, 0.5);
  }
  function addLamp(cx, cz) {
    reg(cx, cz, 0.5, 9, 0.5);
    claim(cx, cz, 0.5, 0.5);
  }
  function addBuilding(cx, cz, w, d, h) {
    const vi = Math.floor(RB() * 10);
    const t = 0.5, doorwayW = 3.2, doorwayH = 3.2, wallTop = h - 0.4;
    function sol(x, z, width, depth, miny, maxy) {
      solids.push({
        minx: x - width / 2, maxx: x + width / 2,
        minz: z - depth / 2, maxz: z + depth / 2,
        miny, maxy,
      });
    }
    claim(cx, cz, w / 2, d / 2);
    const backZ = cz - d / 2 + t / 2;
    const frontZ = cz + d / 2 - t / 2;
    const frontWidth = (w - doorwayW) / 2;
    function run(axis, start, length, perpendicular, windows) {
      function piece(a0, a1, y0, y1) {
        if (a1 - a0 < 0.05 || y1 - y0 < 0.05) return;
        const middle = start + (a0 + a1) / 2;
        const span = a1 - a0;
        if (axis === "x") sol(middle, perpendicular, span, t, y0, y1);
        else sol(perpendicular, middle, t, span, y0, y1);
      }
      const count = windows ? Math.floor(length / 4.5) : 0;
      const windowWidth = 1.8;
      let previous = 0;
      for (let i = 0; i < count; i++) {
        const middle = (i + 0.5) * length / count;
        piece(previous, middle - windowWidth / 2, 0, wallTop);
        piece(middle - windowWidth / 2, middle + windowWidth / 2, 0, 1);
        piece(middle - windowWidth / 2, middle + windowWidth / 2, 2.6, wallTop);
        previous = middle + windowWidth / 2;
      }
      piece(previous, length, 0, wallTop);
    }
    run("x", cx - w / 2, w, backZ, true);
    run("z", cz - d / 2 + t, d - 2 * t, cx - w / 2 + t / 2, true);
    run("z", cz - d / 2 + t, d - 2 * t, cx + w / 2 - t / 2, true);
    run("x", cx - w / 2, frontWidth, frontZ, false);
    run("x", cx + doorwayW / 2, frontWidth, frontZ, false);
    sol(cx, frontZ, doorwayW, t, doorwayH, wallTop);
    sol(cx, cz, w, d, h - 0.4, h);
    addCrate(cx - w / 2 + 1.8, cz - d / 2 + 1.8, false);
    if (vi % 2 === 0) sol(cx - w / 4, cz - d / 4, 3, 3, h, h + 2.6);
    sol(cx + w / 2 - 1.2, cz + d / 2 - 1.2, 1.2, 1.2, h, h + 1.2);
  }

  // Perimeter walls and fixed spawn-yard props, matching shared.js.
  reg(0, -ARENA - 1, ARENA * 2 + 4, 6, 2);
  reg(0, ARENA + 1, ARENA * 2 + 4, 6, 2);
  reg(-ARENA - 1, 0, 2, 6, ARENA * 2);
  reg(ARENA + 1, 0, 2, 6, ARENA * 2);
  addLamp(26, 26); addLamp(-26, 26); addLamp(26, -26); addLamp(-26, -26);
  addBarrier(0, -6, true); addBarrier(0, 6, true);
  addBarrier(-6, 0, false); addBarrier(6, 0, false);
  addCrate(4.2, -4.2, true); addCrate(5.4, -4.2, false);
  addCrate(-4.2, 4.2, true); addCrate(-4.2, -4.2, false);
  addCrate(4.2, 4.6, false);
  addContainer(-10, -8, true, false); addContainer(10, 8, true, true);
  addContainer(9, -9, false, false); addContainer(-9, 9, false, false);
  addBarrel(-8, -2); addBarrel(-7.1, -1.9); addBarrel(-7.6, -1.15);
  claim(-8, -2, 1.2, 1.2);
  addBarrel(8, 2.5); addBarrel(8.9, 2.6); addBarrel(8.4, 3.35);
  claim(8, 2.5, 1.2, 1.2);

  const plan = [
    ["building", 8], ["container", 4], ["stack", 3], ["crate", 10],
    ["barrier", 7], ["barrels", 5], ["tree", 7],
  ];
  for (const [kind, count] of plan) {
    let placedCount = 0, tries = 0;
    while (placedCount < count && tries < 300) {
      tries++;
      const cx = (R() * 2 - 1) * (ARENA - 8);
      const cz = (R() * 2 - 1) * (ARENA - 8);
      const alongX = R() < 0.5;
      if (kind === "building") {
        const w = 8 + Math.floor(R() * 5);
        const d = 8 + Math.floor(R() * 5);
        const h = 3 * (2 + Math.floor(R() * 2));
        if (!free(cx, cz, w / 2, d / 2, 4)) continue;
        addBuilding(cx, cz, w, d, h);
      } else if (kind === "container" || kind === "stack") {
        if (!free(cx, cz, alongX ? 3 : 1.2, alongX ? 1.2 : 3, 3.5)) continue;
        R(); // Consume the client map's seeded container-colour draw.
        addContainer(cx, cz, alongX, kind === "stack");
      } else if (kind === "crate") {
        if (!free(cx, cz, 0.8, 0.8, 2.5)) continue;
        addCrate(cx, cz, R() < 0.3);
        if (R() < 0.6 && free(cx + 1.4, cz, 0.6, 0.6, 0.2)) addCrate(cx + 1.4, cz, false);
      } else if (kind === "barrier") {
        if (!free(cx, cz, alongX ? 1.6 : 0.6, alongX ? 0.6 : 1.6, 3)) continue;
        addBarrier(cx, cz, alongX);
      } else if (kind === "barrels") {
        if (!free(cx, cz, 1.2, 1.2, 3)) continue;
        R(); R(); R(); // Consume the three seeded barrel-colour draws.
        addBarrel(cx, cz); addBarrel(cx + 0.9, cz + 0.1); addBarrel(cx + 0.4, cz + 0.85);
        claim(cx, cz, 1.2, 1.2);
      } else if (kind === "tree") {
        if (!free(cx, cz, 0.6, 0.6, 3)) continue;
        R(); // Consume the client map's seeded tree-scale draw.
        addTree(cx, cz);
      }
      placedCount++;
    }
  }
  return solids;
}
const FPS_MAP_SOLIDS = buildFpsMapSolids();

function fpsRayBoxDistance(origin, direction, box, maxDistance) {
  const isBounds = Number.isFinite(Number(box.minx)) && Number.isFinite(Number(box.maxx));
  const min = isBounds
    ? [Number(box.minx), Number(box.miny), Number(box.minz)]
    : [Number(box.x) - 0.44, Number(box.y) + 0.08, Number(box.z) - 0.44];
  const max = isBounds
    ? [Number(box.maxx), Number(box.maxy), Number(box.maxz)]
    : [Number(box.x) + 0.44, Number(box.y) + 2.0, Number(box.z) + 0.44];
  let near = 0, far = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis], d = direction[axis];
    if (Math.abs(d) < 1e-8) {
      if (o < min[axis] || o > max[axis]) return null;
      continue;
    }
    let a = (min[axis] - o) / d, b = (max[axis] - o) / d;
    if (a > b) { const swap = a; a = b; b = swap; }
    near = Math.max(near, a);
    far = Math.min(far, b);
    if (near > far) return null;
  }
  if (far < 0 || near > maxDistance) return null;
  const distance = near >= 0 ? near : far;
  return Number.isFinite(distance) && distance <= maxDistance ? distance : null;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_BYTES = 32 * 1024;
const MAX_PLAYERS = 35;
const ROOM_IDLE_TTL_MS = 15 * 60 * 1000;

const UNON_RULES=(()=>{
const COLORS=["red","blue","yellow","green"],ACTIONS=["SKIP","REV","D2"];
const plus=c=>!!c&&["D2","W4"].includes(c.value);
function secureRng(){const b=new Uint32Array(1);globalThis.crypto.getRandomValues(b);return b[0]/4294967296}
function makeDeck(){const d=[];let n=0;const add=(color,value)=>d.push({id:"c"+n++,color,value});for(const c of COLORS){add(c,"0");for(let v=1;v<=9;v++){add(c,String(v));add(c,String(v))}for(const v of ACTIONS){add(c,v);add(c,v)}}for(let k=0;k<4;k++){add("wild","W");add("wild","W4")}return d}
function shuffle(a,rng){for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
function smooth(a,rng){shuffle(a,rng);for(let i=2;i<a.length;i++){const c=a[i].color;if(c!=="wild"&&a[i-1].color===c&&a[i-2].color===c){let j=i+1;while(j<a.length&&a[j].color===c)j++;if(j<a.length)[a[i],a[j]]=[a[j],a[i]]}}return a}
const points=c=>/^\d$/.test(c.value)?+c.value:c.color==="wild"?50:20,clone=o=>JSON.parse(JSON.stringify(o));
function createGame({players,rng=secureRng,scoreMultiplier=2,ruleMode="official"}){if(!Array.isArray(players)||players.length<2||players.length>4)throw new Error("players must be 2-4");if(new Set(players.map(p=>p.userId)).size!==players.length)throw new Error("duplicate userId");
 let deck,hands,tries=0;do{deck=smooth(makeDeck(),rng);hands=players.map(()=>[]);for(let r=0;r<7;r++)hands.forEach(h=>h.push(deck.pop()));tries++}while(tries<300&&!hands.every(h=>{const c={};h.forEach(x=>{if(x.color!=="wild")c[x.color]=(c[x.color]||0)+1});const v=Object.values(c);return v.length>=3&&Math.max(...v)<=4}));
 let opening,blocked=["SKIP","REV","D2","W","W4"],guard=0;do{opening=deck.pop();if(blocked.includes(opening.value))deck.unshift(opening);guard++}while(blocked.includes(opening.value)&&guard<deck.length);
 return{ver:1,version:0,phase:"playing",scoreMultiplier,ruleMode:ruleMode==="local"?"local":"official",players:players.map((p,i)=>({userId:p.userId,name:String(p.name||"プレイヤー").slice(0,8),hand:hands[i]})),deck,pile:[opening],turn:0,direction:1,activeColor:opening.color,pendingDraw:0,drawn:null,unoPending:null}}
function take(s,rng){if(!s.deck.length&&s.pile.length>1){const top=s.pile.pop();s.deck=smooth(s.pile,rng);s.pile=[top]}return s.deck.pop()||null}
function give(s,idx,n,rng,ev){let k=0;for(;k<n;k++){const c=take(s,rng);if(!c)break;s.players[idx].hand.push(c)}if(k)ev.push({type:"draw",to:s.players[idx].userId,count:k});return k}
function advance(s,skip){const n=s.players.length;s.turn=(((s.turn+s.direction*(1+skip))%n)+n)%n;s.drawn=null}
function finish(s,wi,reason){s.phase="finished";let pts=0;s.players.forEach((p,i)=>{if(i!==wi)p.hand.forEach(c=>pts+=points(c))});const scores={};s.players.forEach(p=>scores[p.userId]=0);scores[s.players[wi].userId]=reason==="forfeit"?0:Math.round((pts+50)*s.scoreMultiplier);s.result={winnerId:s.players[wi].userId,scores,reason}}
function applyAction(state,actor,action,ctx={}){const rng=ctx.rng||secureRng,fail=(code,error)=>({ok:false,code,error});if(!action||typeof action!=="object")return fail("BAD_ACTION","不正な操作です");if(state.phase!=="playing")return fail("GAME_OVER","ゲームは終了しています");const s=clone(state),idx=s.players.findIndex(p=>p.userId===actor);if(idx<0)return fail("NOT_PLAYER","参加者ではありません");const ev=[];
 if(s.unoPending&&action.type!=="uno"&&action.type!=="uno_timeout")return fail("UNO_WINDOW","UNO宣言の判定中です。3秒後に続行できます");
 if(action.type==="uno"||action.type==="uno_timeout"){if(s.unoPending!==actor)return fail("NO_UNO_PENDING","UNO宣言の対象ではありません");s.unoPending=null;if(action.type==="uno")ev.push({type:"uno",who:actor});else{give(s,idx,2,rng,ev);ev.push({type:"uno-penalty",who:actor})}s.version++;return{ok:true,state:s,events:ev,result:s.result||null}}
 if(idx!==s.turn)return fail("NOT_YOUR_TURN","あなたの番ではありません");const me=s.players[idx],n=s.players.length,top=()=>s.pile[s.pile.length-1],can=c=>s.ruleMode==="local"&&s.pendingDraw>0?plus(c):(c.color==="wild"||c.color===s.activeColor||c.value===top().value);
 if(action.type==="draw"){if(s.drawn)return fail("ALREADY_DRAWN","すでにカードを引いています");if(s.ruleMode==="local"&&s.pendingDraw>0){const count=s.pendingDraw;s.pendingDraw=0;give(s,idx,count,rng,ev);ev.push({type:"stack-draw",to:actor,count})}else if(s.ruleMode==="local"){let c=null,count=0;while(count<108){c=take(s,rng);if(!c)break;me.hand.push(c);count++;if(can(c))break}if(count)ev.push({type:"draw",to:actor,count});if(c&&can(c))s.drawn=c.id;else advance(s,0)}else{const c=take(s,rng);if(c){me.hand.push(c);ev.push({type:"draw",to:actor,count:1})}if(c&&can(c))s.drawn=c.id;else advance(s,0)}}
 else if(action.type==="pass"){if(s.ruleMode==="local")return fail("LOCAL_NO_PASS","ローカルルールではパスできません");if(!s.drawn)return fail("NOT_DRAWN","カードを引いてからターンを終了できます");advance(s,0)}
 else if(action.type==="play"){const ids=action.cardIds;if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)return fail("BAD_CARDS","カード指定が不正です");if(s.ruleMode!=="local"&&ids.length!==1)return fail("ONE_CARD_ONLY","公式ルールは1枚ずつ出してください");const cards=ids.map(id=>me.hand.find(c=>c.id===id));if(cards.some(c=>!c))return fail("NO_SUCH_CARD","持っていないカードです");if(!can(cards[0]))return fail("CANNOT_PLAY","そのカードは出せません");const same=cards.every(c=>c.value===cards[0].value),stack=s.ruleMode==="local"&&s.pendingDraw>0&&cards.every(plus);if(!same&&!stack)return fail("SAME_VALUE","同じ数字・記号か、重ね出しできる＋カードを選んでください");if(s.drawn){const drawn=me.hand.find(c=>c.id===s.drawn);if(!ids.includes(s.drawn)&&!(s.ruleMode==="local"&&drawn&&cards.every(c=>c.value===drawn.value)))return fail("ONLY_DRAWN","引いたカード、または同じ数字のカードを出してください")}if(cards.some(c=>c.color==="wild")&&!COLORS.includes(action.color))return fail("NEED_COLOR","色を選んでください");
 me.hand=me.hand.filter(c=>!ids.includes(c.id));let skip=0,extra=0;for(const c of cards){s.pile.push(c);s.activeColor=c.color==="wild"?action.color:c.color;if(c.value==="SKIP")skip++;else if(c.value==="REV"){s.direction*=-1;if(n===2)skip++}else if(c.value==="D2"){extra+=2;skip=1}else if(c.value==="W4"){extra+=4;skip=1}}ev.push({type:"play",by:actor,cards:cards.map(({id,color,value})=>({id,color,value})),color:s.activeColor});s.drawn=null;
 if(me.hand.length===0){const actionCard=cards.some(c=>["SKIP","REV","D2","W4","W"].includes(c.value));if(s.ruleMode==="local"&&actionCard){give(s,idx,2,rng,ev);ev.push({type:"action-finish-penalty",who:actor})}else{finish(s,idx,"win");ev.push({type:"win",by:actor})}}
 if(s.phase!=="finished"){if(extra&&s.ruleMode==="local"){s.pendingDraw+=extra;skip=0}else if(extra){const target=(((idx+s.direction)%n)+n)%n;give(s,target,extra,rng,ev)}if(me.hand.length===1){s.unoPending=actor;ev.push({type:"uno-pending",who:actor})}advance(s,skip)}}
 else return fail("UNKNOWN_ACTION","未対応の操作です");s.version++;return{ok:true,state:s,events:ev,result:s.result||null}}
function onLeave(state,userId,ctx={}){const rng=ctx.rng||secureRng;if(state.phase!=="playing")return{ok:true,state,events:[],result:state.result||null};const s=clone(state),idx=s.players.findIndex(p=>p.userId===userId);if(idx<0)return{ok:false,code:"NOT_PLAYER",error:"参加者ではありません"};const[left]=s.players.splice(idx,1),ev=[{type:"leave",who:userId}];s.deck=smooth(s.deck.concat(left.hand),rng);if(s.unoPending===userId)s.unoPending=null;if(idx<s.turn)s.turn--;else if(idx===s.turn){s.drawn=null;const n=s.players.length;s.turn=s.direction===1?idx%n:(idx-1+n)%n}if(s.players.length===1){finish(s,0,"forfeit");ev.push({type:"win",by:s.players[0].userId})}else if(s.turn>=s.players.length)s.turn=0;s.version++;return{ok:true,state:s,events:ev,result:s.result||null}}
function split(s){return{public:{ver:s.ver,version:s.version,phase:s.phase,ruleMode:s.ruleMode,players:s.players.map(p=>({userId:p.userId,name:p.name,handCount:p.hand.length})),turn:s.players[s.turn]?.userId||null,direction:s.direction,activeColor:s.activeColor,top:s.pile[s.pile.length-1],pileCount:s.pile.length,deckCount:s.deck.length,pendingDraw:s.pendingDraw,drawnPending:!!s.drawn,unoPending:s.unoPending||null,result:s.result||null},private:Object.fromEntries(s.players.map(p=>[p.userId,{hand:p.hand,drawn:s.drawn&&p.hand.some(c=>c.id===s.drawn)?s.drawn:null}])),server:{deck:s.deck,pile:s.pile.slice(0,-1)}}}
return{COLORS,createGame,applyAction,onLeave,split,points}})();

export { UNON_RULES };

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}
function originAllowed(request, env) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  // The separately hosted KURO Games Pages site uses the same authenticated
  // online services. Keep this exact-origin allowlist in code as well as Wrangler
  // so code-only deployments do not require rewriting secret Worker bindings.
  const additionalAllowedOrigins = new Set([
    "https://kurogame.cc.cd",
    "https://www.kurogame.cc.cd"
  ]);
  return allowed.includes(origin) || additionalAllowedOrigins.has(origin);
}
function corsHeaders(request, env) {
  const origin = request.headers.get("origin");
  return {
    "access-control-allow-origin": origin && originAllowed(request, env) ? origin : "null",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    "vary": "origin",
  };
}
function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromB64url(text) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - text.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
async function hmacKey(secret, usages) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, usages);
}
async function issueTicket(claims, secret) {
  const payload = b64url(encoder.encode(JSON.stringify(claims)));
  const key = await hmacKey(secret, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
  return payload + "." + b64url(signature);
}
async function verifyTicket(ticket, secret) {
  if (typeof ticket !== "string" || ticket.length > 4096) return null;
  const parts = ticket.split(".");
  if (parts.length !== 2) return null;
  try {
    const key = await hmacKey(secret, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, fromB64url(parts[1]), encoder.encode(parts[0]));
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    if (!claims || typeof claims.sub !== "string" || !claims.sub ||
        typeof claims.room !== "string" || typeof claims.game !== "string" ||
        !Number.isInteger(claims.exp) || claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch (_) { return null; }
}
function validId(value, max = 128) {
  return typeof value === "string" && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}
async function getSupabaseUser(env, accessToken) {
  const response = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/user", {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: "Bearer " + accessToken },
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user && typeof user.id === "string" && user.is_anonymous !== true ? user : null;
}
async function verifyRoomMembership(env, accessToken, gameId, roomId, userId) {
  const nativeGames = new Set([
    "faa155cb-2143-4361-9a96-dc759d334e46",
    "903a4c45-37bb-4a4b-a259-a5a8245de998",
    "2eb37847-1b7e-43e4-ad98-901d5b830ac4",
    "4ccccb72-d5db-4098-a7d4-1c28a0755e7b"
  ]);

  if (!nativeGames.has(gameId)) {
    try {
      const d1Response = await fetch("https://kurolab.cc.cd/api/kuro-d1/online-room", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + accessToken,
        },
        body: JSON.stringify({ action: "member_check", gameId, roomId }),
        signal: AbortSignal.timeout(8000),
      });
      if (d1Response.ok) {
        const d1Data = await d1Response.json();
        if (d1Data && d1Data.useLegacy !== true) {
          if (d1Data.roomStatus === "closed" || !Array.isArray(d1Data.members) ||
              typeof d1Data.hostUserId !== "string" || !d1Data.hostUserId) return null;
          const d1Member = d1Data.members.find(member =>
            member && String(member.userId || member.user_id || "") === userId
          );
          return d1Member
            ? { ...d1Member, isHost: d1Data.hostUserId === userId, hostUserId: d1Data.hostUserId }
            : null;
        }
      } else if (d1Response.status === 401 || d1Response.status === 403) {
        return null;
      }
    } catch (_) {
      // A D1 outage falls back to the existing membership authority for older rooms.
    }
  }

  const response = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/functions/v1/" + SUPABASE_FUNCTION, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      apikey: env.SUPABASE_ANON_KEY,
      authorization: "Bearer " + accessToken,
    },
    body: JSON.stringify({ action: "room_poll", gameId, roomId, afterId: null }),
  });
  if (!response.ok) return false;
  const data = await response.json();
  if (!data || data.error || data.roomStatus === "closed" || !Array.isArray(data.members) ||
      typeof data.hostUserId !== "string" || !data.hostUserId) return null;
  const member = data.members.find(member => member && String(member.userId || member.user_id || "") === userId);
  return member ? { ...member, isHost: data.hostUserId === userId, hostUserId: data.hostUserId } : null;
}async function createTicket(request, env) {
  const headers = corsHeaders(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!originAllowed(request, env)) return json({ error: "origin_not_allowed" }, 403, headers);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, headers);
  if (!env.TICKET_SECRET || env.TICKET_SECRET.length < 32) return json({ error: "service_not_configured" }, 503, headers);
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || token.length > 8192) return json({ error: "unauthorized" }, 401, headers);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: "request_too_large" }, 413, headers);
    body = JSON.parse(raw);
  } catch (_) { return json({ error: "invalid_json" }, 400, headers); }
  const { roomId, gameId } = body || {};
  if (!validId(roomId) || !/^[0-9a-f-]{36}$/i.test(String(gameId || ""))) {
    return json({ error: "invalid_room_or_game" }, 400, headers);
  }
  let user = null;
  try { user = await getSupabaseUser(env, token); } catch (_) { user = null; }
  if (!user) return json({ error: "unauthorized" }, 401, headers);
  let member;
  try { member = await verifyRoomMembership(env, token, gameId, roomId, user.id); } catch (_) { member = null; }
  if (!member) return json({ error: "room_membership_required" }, 403, headers);
  const meta = user.user_metadata || {};
  const name = String(member.user && member.user.username || meta.username || meta.handle || "プレイヤー").slice(0, 24);
  const now = Math.floor(Date.now() / 1000);
  const ticket = await issueTicket({ typ: "kuro_account", sub: user.id, name, room: roomId, game: gameId, host: member.isHost === true, iat: now, exp: now + 60 }, env.TICKET_SECRET);
  return json({ ticket, expiresAt: (now + 60) * 1000 }, 200, headers);
}

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Map();
    this.tail = Promise.resolve();
    this.lifecycleTail = Promise.resolve();
    this.loaded = false;
    this.data = { state: null, updatedAt: null, unonGame: null, unonCrypto: null, unonActionIds: [], unoDeadline: null, idleDeadline: null, disconnectDeadlines: [], fpsGame: null, fpsDeadline: null };
    this.unonPrivateKey = null;
    this.unonCryptoPromise = null;
  }
  withLifecycleLock(task) {
    const run = this.lifecycleTail.then(task, task);
    this.lifecycleTail = run.catch(error => {
      console.error("[kuro-online-room] lifecycle task failed:", error);
    });
    return run;
  }
  async load() {
    if (this.loaded) return;
    const saved = await this.state.storage.get("room-state");
    if (saved && typeof saved === "object") this.data = { unonGame: null, unonCrypto: null, unonActionIds: [], unoDeadline: null, idleDeadline: null, disconnectDeadlines: [], fpsGame: null, fpsDeadline: null, ...saved };
    this.loaded = true;
  }
  async save() {
    await this.state.storage.put("room-state", this.data);
  }

  async scheduleAlarm() {
    const departures = Array.isArray(this.data.disconnectDeadlines) ? this.data.disconnectDeadlines.map(item => item && item.deadline) : [];
    const deadlines = [this.data.unoDeadline, this.data.idleDeadline, this.data.fpsDeadline, ...departures].filter(value => Number.isFinite(value) && value > 0);
    if (deadlines.length) await this.state.storage.setAlarm(Math.min(...deadlines));
    else await this.state.storage.deleteAlarm();
  }
  async ensureUnonCrypto() {
    if (!this.data.unonCrypto) {
      if (!this.unonCryptoPromise) {
        this.unonCryptoPromise = (async () => {
          const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
          this.data.unonCrypto = {
            publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
            privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
          };
          await this.save();
        })().finally(() => { this.unonCryptoPromise = null; });
      }
      await this.unonCryptoPromise;
    }
    if (!this.unonPrivateKey) {
      this.unonPrivateKey = await crypto.subtle.importKey("jwk", this.data.unonCrypto.privateKey,
        { name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]);
    }
    return this.data.unonCrypto.publicKey;
  }
  async sealUnonPrivate(userId, value) {
    const roster = this.data.state && Array.isArray(this.data.state.players) ? this.data.state.players : [];
    const member = roster.find(item => item && item.id === userId);
    const pub = member && member.pub;
    if (!pub || pub.kty !== "EC" || pub.crv !== "P-256" || typeof pub.x !== "string" || typeof pub.y !== "string") {
      throw new Error("player_public_key_missing");
    }
    const epk = await this.ensureUnonCrypto();
    const remote = await crypto.subtle.importKey("jwk", pub, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const key = await crypto.subtle.deriveKey({ name: "ECDH", public: remote }, this.unonPrivateKey,
      { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
      encoder.encode(JSON.stringify(value))));
    const toBase64 = bytes => {
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    };
    return { epk, iv: toBase64(iv), ct: toBase64(ciphertext) };
  }
  syncUnonRoomMetadata(game) {
    if (!game || !this.data.state || typeof this.data.state !== "object") return;
    this.data.state = {
      ...this.data.state,
      phase: game.phase === "finished" ? "finished" : "playing",
      matchId: game.matchId,
      game: null,
    };
  }
  async makeUnonPatch(userId, previousGame, nextGame, events, removeId, forceFull = false) {
    const nextSplit = UNON_RULES.split(nextGame);
    const previousSplit = previousGame ? UNON_RULES.split(previousGame) : null;
    const previousPublic = previousSplit && previousSplit.public;
    const nextPublic = nextSplit.public;
    const delta = {};
    if (!forceFull && previousPublic) {
      for (const key of Object.keys(nextPublic)) {
        if (!Object.prototype.hasOwnProperty.call(previousPublic, key) ||
            JSON.stringify(previousPublic[key]) !== JSON.stringify(nextPublic[key])) delta[key] = nextPublic[key];
      }
      for (const key of Object.keys(previousPublic)) {
        if (!Object.prototype.hasOwnProperty.call(nextPublic, key)) delta[key] = null;
      }
    }
    const previousPrivate = previousSplit && previousSplit.private[userId];
    const nextPrivate = nextSplit.private[userId];
    let privateEnvelope = null;
    if (nextPrivate && (!previousSplit || JSON.stringify(previousPrivate) !== JSON.stringify(nextPrivate))) {
      privateEnvelope = await this.sealUnonPrivate(userId, nextPrivate);
    }
    let winProof = null;
    let lossProof = null;
    const proofPeer = Array.from(this.sockets.values()).find(peer => peer.id === userId);
    const proofGameId = (proofPeer && proofPeer.gameId) || this.gameId || "";
    const proofRoomId = (proofPeer && proofPeer.roomId) || this.roomId || "";
    if (nextGame.phase === "finished" && nextGame.result &&
        nextGame.result.reason === "win" && nextGame.result.winnerId === userId) {
      if (proofGameId === UNON_GAME_ID &&
          UUID_RE.test(String(nextGame.matchId || "")) && validId(proofRoomId) &&
          typeof this.env.TICKET_SECRET === "string" && this.env.TICKET_SECRET.length > 0) {
        const now = Math.floor(Date.now() / 1000);
        winProof = await issueTicket({
          typ: "unon_win",
          sub: userId,
          room: proofRoomId,
          game: proofGameId,
          match: nextGame.matchId,
          iat: now,
          exp: now + 600,
        }, this.env.TICKET_SECRET);
        console.info("[kuro-online-room] UNON online win proof issued", {
          matchId: nextGame.matchId, userId, roomId: proofRoomId,
        });
      } else {
        console.error("[kuro-online-room] UNON online win proof context missing", {
          matchId: nextGame.matchId, userId, gameId: proofGameId,
          hasRoomId: !!proofRoomId, hasTicketSecret: !!this.env.TICKET_SECRET,
        });
      }
    }
    if (nextGame.phase === "finished" && nextGame.result &&
        nextGame.result.reason === "win" && nextGame.result.winnerId !== userId &&
        Array.isArray(nextGame.players) && nextGame.players.some(player => player && player.userId === userId)) {
      if (proofGameId === UNON_GAME_ID &&
          UUID_RE.test(String(nextGame.matchId || "")) && validId(proofRoomId) &&
          typeof this.env.TICKET_SECRET === "string" && this.env.TICKET_SECRET.length > 0) {
        const now = Math.floor(Date.now() / 1000);
        lossProof = await issueTicket({
          typ: "unon_loss",
          sub: userId,
          room: proofRoomId,
          game: proofGameId,
          match: nextGame.matchId,
          iat: now,
          exp: now + 600,
        }, this.env.TICKET_SECRET);
        console.info("[kuro-online-room] UNON online loss proof issued", {
          matchId: nextGame.matchId, userId, roomId: proofRoomId,
        });
      }
    }
    return {
      phase: nextGame.phase === "finished" ? "finished" : "playing",
      matchId: nextGame.matchId,
      version: nextGame.version,
      ...(forceFull || !previousPublic ? { public: nextPublic } : { publicDelta: delta }),
      events: Array.isArray(events) ? events.slice(0, 24) : [],
      removeId: removeId || null,
      privateEnvelope,
      winProof,
      lossProof,
    };
  }
  async broadcastUnonPatch(previousGame, nextGame, events, removeId, sourceSocket) {
    const recipients = [];
    for (const [socket, peer] of this.sockets) {
      if (socket === sourceSocket || !nextGame.players.some(item => item.userId === peer.id)) continue;
      recipients.push({ socket, peer });
    }
    await Promise.all(recipients.map(async ({ socket, peer }) => {
      const data = await this.makeUnonPatch(peer.id, previousGame, nextGame, events, removeId, !previousGame);
      this.send(socket, { type: "message", message: {
        id: crypto.randomUUID(), from: "", type: "unon-patch", data, at: this.data.updatedAt,
      } });
    }));
  }
  unonFailure(ws, requestId, error, code = "UNON_ERROR") {
    this.send(ws, { type: "unon-result", requestId, result: { ok: false, code, error } });
  }
  async addUnonAiOpponent(ws, player, message) {
    const requestId = String(message.requestId || "");
    if (this.gameId !== UNON_GAME_ID || !player.isHost) {
      return this.unonFailure(ws, requestId, "ホストだけがAI対戦相手を追加できます。", "FORBIDDEN");
    }
    let runtimeSettings;
    try { runtimeSettings = await readKuroAiRuntimeSettings(this.env?.KURO_GAME_ONLINE_DB, this.env); }
    catch (error) {
      console.error("[kuro-online-room] AI settings unavailable", error?.message || error);
      return this.unonFailure(ws, requestId, "AIの運用設定を取得できませんでした。", "AI_SETTINGS_UNAVAILABLE");
    }
    const gameSettings = getKuroAiGameSettings(runtimeSettings, UNON_GAME_ID);
    if (gameSettings.enabled !== true) {
      return this.unonFailure(ws, requestId, "AI対戦は現在無効です。", "AI_DISABLED");
    }
    const roomState = this.data.state;
    const roster = roomState && Array.isArray(roomState.players) ? roomState.players : [];
    if (!roomState || roomState.phase !== "lobby") {
      return this.unonFailure(ws, requestId, "ゲーム開始前のロビーでのみAIを追加できます。", "UNON_LOBBY_NOT_AVAILABLE");
    }
    if (!roster.some(item => item && item.id === player.id)) {
      return this.unonFailure(ws, requestId, "プレイヤーの接続準備が完了していません。", "UNON_PLAYER_NOT_READY");
    }
    if (roster.some(item => item && item.id === KURO_AI_PLAYER_ID)) {
      const current = roomState.aiOpponent || {};
      this.send(ws, { type: "unon-result", requestId, result: {
        ok: true,
        alreadyAdded: true,
        aiOpponent: {
          userId: KURO_AI_PLAYER_ID,
          displayName: "KURO AI",
          difficulty: ["easy", "normal", "hard", "expert"].includes(current.difficulty) ? current.difficulty : gameSettings.difficulty,
        },
        roomState,
      } });
      return;
    }
    if (roster.length < 1 || roster.length >= 4) {
      return this.unonFailure(ws, requestId, "このルームにはAIを追加できません。", "ROOM_FULL");
    }
    let reservation;
    try {
      reservation = await reserveKuroAiRoom(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, this.roomId, runtimeSettings);
    } catch (error) {
      console.error("[kuro-online-room] AI capacity reservation failed", error?.message || error);
      return this.unonFailure(ws, requestId, "AIの稼働枠を確保できませんでした。", "AI_CAPACITY_UNAVAILABLE");
    }
    if (!reservation.ok) {
      return this.unonFailure(ws, requestId, "現在、AIの稼働上限に達しています。", "AI_LIMIT_REACHED");
    }
    const difficulty = gameSettings.difficulty;
    let publicKey;
    try {
      publicKey = await this.ensureUnonCrypto();
    } catch (error) {
      await releaseKuroAiRoom(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, this.roomId).catch(() => {});
      return this.unonFailure(ws, requestId, "AIの暗号鍵を準備できませんでした。", "AI_KEY_SETUP_FAILED");
    }
    const aiPlayer = {
      id: KURO_AI_PLAYER_ID,
      name: "KURO AI",
      ready: true,
      start: true,
      pub: publicKey,
      isAi: true,
    };
    const nextState = {
      ...roomState,
      phase: "lobby",
      players: roster.concat([aiPlayer]),
      aiOpponent: { aiId: "kuro-ai-main", difficulty },
    };
    this.data.state = nextState;
    this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
    try {
      await this.save();
    } catch (error) {
      await releaseKuroAiRoom(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, this.roomId).catch(() => {});
      throw error;
    }
    this.broadcast({ type: "state", state: nextState, updatedAt: this.data.updatedAt, from: player.id }, player.id);
    this.send(ws, { type: "unon-result", requestId, result: {
      ok: true,
      alreadyAdded: false,
      aiOpponent: { userId: KURO_AI_PLAYER_ID, displayName: "KURO AI", difficulty },
      roomState: nextState,
      updatedAt: this.data.updatedAt,
    } });
  }

  async runUnonAiTurns() {
    const startedAt = Date.now();
    let metricStatus = "ok";
    let metricErrorCode = null;
    let actionCount = 0;
    try {
      const database = this.env?.KURO_GAME_ONLINE_DB;
      if (await isKuroAiCircuitOpen(database, UNON_GAME_ID)) {
        metricStatus = "skipped";
        return;
      }
      let runtimeSettings;
      try {
        runtimeSettings = await readKuroAiRuntimeSettings(database, this.env);
        if (runtimeSettings.emergencyStop === true) {
          metricStatus = "skipped";
          return;
        }
      } catch (error) {
        metricStatus = "error";
        metricErrorCode = "AI_SETTINGS_UNAVAILABLE";
        console.warn("[kuro-online-room] AI turn skipped because runtime settings are unavailable", error?.message || error);
        return;
      }

      for (let step = 0; step < 6; step++) {
        const game = this.data.unonGame;
        if (game?.phase === "finished") {
          await releaseKuroAiRoom(database, UNON_GAME_ID, this.roomId).catch(error => {
            console.warn("[kuro-online-room] AI slot release failed", error?.message || error);
          });
          return;
        }
        if (!game || game.phase !== "playing" ||
            !Array.isArray(game.players) ||
            !game.players.some(item => item && item.userId === KURO_AI_PLAYER_ID)) return;
        const currentPlayer = game.players[game.turn];
        if (!currentPlayer || currentPlayer.userId !== KURO_AI_PLAYER_ID) return;

        const split = UNON_RULES.split(game);
        const aiPrivate = split.private && split.private[KURO_AI_PLAYER_ID];
        if (!aiPrivate || !Array.isArray(aiPrivate.hand)) {
          metricStatus = "error";
          metricErrorCode = "AI_PRIVATE_HAND_MISSING";
          console.error("[kuro-online-room] KURO AI private hand missing");
          return;
        }
        const aiOpponent = this.data.state && this.data.state.aiOpponent || {};
        const difficulty = ["easy", "normal", "hard", "expert"].includes(aiOpponent.difficulty)
          ? aiOpponent.difficulty : "normal";
        const snapshot = {
          public: split.public,
          private: { [KURO_AI_PLAYER_ID]: aiPrivate },
          version: Number(game.version) || 0,
        };
        const state = adaptUnoSnapshot(snapshot, KURO_AI_PLAYER_ID);
        const random = createSeededRandom(String(game.matchId || this.roomId) + ":" + state.version + ":" + step);
        const decision = chooseUnoAction(state, { difficulty, random });
        if (!decision || !decision.action || ["wait", "none"].includes(decision.action.type)) return;

        const previousGame = game;
        const applied = UNON_RULES.applyAction(game, KURO_AI_PLAYER_ID, decision.action);
        if (!applied || applied.ok !== true) {
          metricStatus = "error";
          metricErrorCode = applied && applied.code || "AI_ACTION_REJECTED";
          console.error("[kuro-online-room] KURO AI UNON action rejected", {
            code: applied && applied.code || "AI_ACTION_REJECTED",
            reason: decision.reason || null,
          });
          return;
        }
        this.data.unonGame = applied.state;
        this.syncUnonRoomMetadata(applied.state);
        this.data.unonActionIds = (Array.isArray(this.data.unonActionIds) ? this.data.unonActionIds : [])
          .concat([KURO_AI_PLAYER_ID + ":ai:" + String(previousGame.version || 0)]).slice(-128);
        this.data.unoDeadline = applied.state.unoPending ? Date.now() + 3000 : null;
        this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
        await this.save();
        actionCount++;
        await this.scheduleAlarm();
        await this.broadcastUnonPatch(previousGame, applied.state, applied.events, null, null);
        if (applied.state.phase !== "playing") {
          await releaseKuroAiRoom(database, UNON_GAME_ID, this.roomId).catch(error => {
            console.warn("[kuro-online-room] AI slot release failed", error?.message || error);
          });
          return;
        }
      }
    } catch (error) {
      metricStatus = "error";
      metricErrorCode = error?.code || "AI_RUNNER_ERROR";
      console.error("[kuro-online-room] KURO AI UNON turn failed", {
        code: String(metricErrorCode).slice(0, 64),
        message: String(error?.message || error).slice(0, 160),
      });
      throw error;
    } finally {
      await recordKuroAiRuntimeMetric(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, {
        status: metricStatus, errorCode: metricErrorCode, actionCount,
        durationMs: Date.now() - startedAt
      });
    }
  }

  async startUnonGame(ws, player, message, serverConsensus = false) {
    const requestId = String(message.requestId || "");
    if (!player.isHost && serverConsensus !== true) return this.unonFailure(ws, requestId, "ホストだけがゲームを開始できます。", "FORBIDDEN");
    if (this.data.unonGame && this.data.unonGame.phase === "playing") {
      return this.unonFailure(ws, requestId, "ゲームはすでに進行中です。", "ALREADY_STARTED");
    }
    const roomState = this.data.state;
    const roster = roomState && Array.isArray(roomState.players) ? roomState.players : [];
    if (!roomState || roomState.phase !== "lobby" || roster.length < 2 || roster.length > 4 ||
        !roster.every(item => item && item.ready === true && item.start === true)) {
      return this.unonFailure(ws, requestId, "2〜4人が参加し、全員が準備OKになると開始できます。", "NOT_READY");
    }
    for (const item of roster) {
      if (!item.pub || item.pub.kty !== "EC" || item.pub.crv !== "P-256" ||
          typeof item.pub.x !== "string" || typeof item.pub.y !== "string") {
        return this.unonFailure(ws, requestId, "プレイヤーの暗号鍵を確認できません。再入室してください。", "KEY_MISSING");
      }
    }
    const ruleMode = message.ruleMode === "local" ? "local" : "official";
    let game;
    try {
      game = UNON_RULES.createGame({ players: roster.map(item => ({ userId: item.id, name: item.name })), ruleMode });
      game.matchId = crypto.randomUUID();
    } catch (error) {
      return this.unonFailure(ws, requestId, error && error.message || "ゲームを開始できません。");
    }
    const nextState = { ...roomState, phase: "playing", ruleMode, matchId: game.matchId, game: null };
    this.data = { ...this.data, state: nextState, unonGame: game, unonActionIds: [], unoDeadline: null,
      updatedAt: Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1) };
    await this.save();
    await setKuroAiRoomStatus(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, this.roomId, "playing").catch(error => {
      console.warn("[kuro-online-room] AI slot status update failed", error?.message || error);
    });
    await this.scheduleAlarm();
    this.broadcast({ type: "state", state: nextState, updatedAt: this.data.updatedAt, from: player.id });
    const patch = await this.makeUnonPatch(player.id, null, game, [], null, true);
    this.send(ws, { type: "unon-result", requestId, result: { ok: true, patch, roomState: nextState, updatedAt: this.data.updatedAt } });
    await this.broadcastUnonPatch(null, game, [], null, null);
    await this.runUnonAiTurns();
  }
  async getUnonSnapshot(ws, player, message) {
    const requestId = String(message.requestId || "");
    const game = this.data.unonGame;
    if (!game || !game.players.some(item => item.userId === player.id)) {
      return this.send(ws, { type: "unon-result", requestId, result: { ok: false, inactive: true } });
    }
    const patch = await this.makeUnonPatch(player.id, null, game, [], null, true);
    this.send(ws, { type: "unon-result", requestId, result: { ok: true, active: true, patch, roomState: this.data.state } });
  }
  async submitUnonAction(ws, player, message) {
    const requestId = String(message.requestId || "");
    const actionId = message.actionId;
    const action = message.action;
    if (typeof actionId !== "string" || actionId.length < 1 || actionId.length > 80 ||
        !action || typeof action !== "object" || Array.isArray(action) ||
        !["play", "draw", "pass", "uno"].includes(action.type) ||
        (action.type === "play" && (!Array.isArray(action.cardIds) || action.cardIds.length < 1 || action.cardIds.length > 12 ||
          action.cardIds.some(id => typeof id !== "string" || id.length > 40) ||
          (action.color !== undefined && !UNON_RULES.COLORS.includes(action.color))))) {
      return this.unonFailure(ws, requestId, "操作データが正しくありません。", "BAD_ACTION");
    }
    const game = this.data.unonGame;
    if (!game || game.phase !== "playing") return this.unonFailure(ws, requestId, "ゲームは終了しています。", "GAME_OVER");
    if (!game.players.some(item => item.userId === player.id)) return this.unonFailure(ws, requestId, "参加者ではありません。", "NOT_PLAYER");
    const actionKey = player.id + ":" + actionId;
    const seen = Array.isArray(this.data.unonActionIds) ? this.data.unonActionIds : [];
    if (seen.includes(actionKey)) {
      const patch = await this.makeUnonPatch(player.id, null, game, [], null, true);
      return this.send(ws, { type: "unon-result", requestId, result: { ok: true, duplicate: true, patch, updatedAt: this.data.updatedAt } });
    }
    const applied = UNON_RULES.applyAction(game, player.id, action);
    if (!applied.ok) return this.send(ws, { type: "unon-result", requestId, result: applied });
    this.data.unonGame = applied.state;
    this.syncUnonRoomMetadata(applied.state);
    this.data.unonActionIds = seen.concat(actionKey).slice(-128);
    this.data.unoDeadline = applied.state.unoPending ? Date.now() + 3000 : null;
    this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
    await this.save();
    await this.scheduleAlarm();
    const patch = await this.makeUnonPatch(player.id, game, applied.state, applied.events, null, false);
    this.send(ws, { type: "unon-result", requestId, result: { ok: true, patch, updatedAt: this.data.updatedAt } });
    await this.broadcastUnonPatch(game, applied.state, applied.events, null, ws);
    await this.runUnonAiTurns();
  }
  async removeUnonPlayer(ws, player, message) {
    const requestId = String(message.requestId || "");
    const targetId = message.userId;
    if (!player.isHost) return this.unonFailure(ws, requestId, "ホストだけが退出処理できます。", "FORBIDDEN");
    if (typeof targetId !== "string" || !targetId || targetId === player.id) return this.unonFailure(ws, requestId, "退出対象が正しくありません。", "BAD_PLAYER");
    const game = this.data.unonGame;
    const roomState = this.data.state || {};
    const roster = Array.isArray(roomState.players) ? roomState.players.filter(item => item.id !== targetId) : [];
    if (game && game.phase === "playing" && game.players.some(item => item.userId === targetId)) {
      const applied = UNON_RULES.onLeave(game, targetId);
      if (!applied.ok) return this.unonFailure(ws, requestId, applied.error, applied.code);
      this.data.unonGame = applied.state;
      this.data.state = { ...roomState, players: roster, phase: applied.state.phase, matchId: applied.state.matchId };
      this.data.unoDeadline = applied.state.unoPending ? Date.now() + 3000 : null;
      this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
      await this.save();
      await this.scheduleAlarm();
      this.broadcast({ type: "state", state: this.data.state, updatedAt: this.data.updatedAt, from: player.id });
      const patch = await this.makeUnonPatch(player.id, game, applied.state, applied.events, targetId, false);
      this.send(ws, { type: "unon-result", requestId, result: { ok: true, patch, roomState: this.data.state, updatedAt: this.data.updatedAt } });
      await this.broadcastUnonPatch(game, applied.state, applied.events, targetId, ws);
    } else {
      this.data.state = { ...roomState, players: roster };
      this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
      await this.save();
      this.broadcast({ type: "state", state: this.data.state, updatedAt: this.data.updatedAt, from: player.id });
      this.send(ws, { type: "unon-result", requestId, result: { ok: true, roomState: this.data.state, updatedAt: this.data.updatedAt } });
    }
  }
  async handleUnonDepartures() {
    const entries = Array.isArray(this.data.disconnectDeadlines) ? this.data.disconnectDeadlines.slice() : [];
    const now = Date.now();
    const due = entries.filter(item => item && Number(item.deadline) <= now);
    if (!due.length) return;
    this.data.disconnectDeadlines = entries.filter(item => !item || Number(item.deadline) > now);
    await this.save();

    for (const departure of due) {
      const userId = departure.userId;
      if (typeof userId !== "string" || !userId) continue;
      if (Array.from(this.sockets.values()).some(item => item.id === userId)) continue;

      const roomState = this.data.state && typeof this.data.state === "object" ? this.data.state : {};
      const roster = Array.isArray(roomState.players) ? roomState.players : [];
      if (!roster.some(item => item && item.id === userId)) continue;

      const game = this.data.unonGame;
      const activeGame = game && game.phase === "playing" && game.players.some(item => item.userId === userId);
      const survivors = activeGame
        ? game.players.filter(item => item.userId !== userId).map(item => item.userId)
        : roster.filter(item => item && item.id !== userId).map(item => item.id);
      const survivorConnected = survivors.some(id => Array.from(this.sockets.values()).some(item => item.id === id));

      // Never award a forfeit win to a disconnected player.
      if (survivors.length > 0 && !survivorConnected) {
        this.data.disconnectDeadlines.push({ userId, deadline: Date.now() + 5000 });
        await this.save();
        await this.scheduleAlarm();
        continue;
      }

      const nextRoster = roster.filter(item => item && item.id !== userId);
      if (activeGame) {
        const applied = UNON_RULES.onLeave(game, userId);
        if (!applied.ok) continue;
        this.data.unonGame = applied.state;
        this.data.state = { ...roomState, players: nextRoster };
        this.syncUnonRoomMetadata(applied.state);
        this.data.unoDeadline = applied.state.unoPending ? Date.now() + 3000 : null;
        this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
        await this.save();
        await this.scheduleAlarm();
        this.broadcast({ type: "state", state: this.data.state, updatedAt: this.data.updatedAt, from: userId });
        await this.broadcastUnonPatch(game, applied.state, applied.events, userId, null);
        console.info("[kuro-online-room] finalized disconnected UNON player", { userId, roomId: this.roomId });
      } else {
        const nextState = { ...roomState, players: nextRoster, phase: nextRoster.length ? roomState.phase || "lobby" : "abandoned" };
        this.data.state = nextState;
        this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
        await this.save();
        await this.scheduleAlarm();
        this.broadcast({ type: "state", state: nextState, updatedAt: this.data.updatedAt, from: userId });
        console.info("[kuro-online-room] removed disconnected UNON lobby player", { userId, roomId: this.roomId });
      }
    }
  }
  async handleUnonAlarm() {
    const game = this.data.unonGame;
    if (!game || !game.unoPending || !this.data.unoDeadline || this.data.unoDeadline > Date.now()) return;
    const applied = UNON_RULES.applyAction(game, game.unoPending, { type: "uno_timeout" });
    this.data.unoDeadline = null;
    if (!applied.ok) return;
    this.data.unonGame = applied.state;
    this.syncUnonRoomMetadata(applied.state);
    this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
    await this.save();
    await this.scheduleAlarm();
    await this.broadcastUnonPatch(game, applied.state, applied.events, null, null);
  }
  players() {
    const unique = new Map();
    for (const player of this.sockets.values()) unique.set(player.id, player);
    return Array.from(unique.values());
  }
  send(ws, payload) {
    try { ws.send(JSON.stringify(payload)); return true; }
    catch (_) {
      const player = this.sockets.get(ws);
      this.removeSocket(ws, player && player.id || "");
      return false;
    }
  }
  broadcast(payload, exceptUserId = null) {
    const encoded = JSON.stringify(payload);
    for (const [ws, player] of this.sockets) {
      if (exceptUserId && player.id === exceptUserId) continue;
      try { ws.send(encoded); }
      catch (_) { this.removeSocket(ws, player.id); }
    }
  }
  async fetch(request) {
    const userId = request.headers.get("x-kuro-user-id") || "";
    const gameId = request.headers.get("x-kuro-game-id") || "";
    this.gameId = gameId;
    this.roomId = request.headers.get("x-kuro-room-id") || "";
    const userName = (request.headers.get("x-kuro-user-name") || "プレイヤー").slice(0, 40);
    const isHost = request.headers.get("x-kuro-user-host") === "1";
    if (!userId || !gameId) return json({ error: "trusted_identity_required" }, 401);
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "websocket_required" }, 426);

    // Serialize new connections against the idle-cleanup alarm. A reconnect
    // cancels the pending cleanup before loading room state.
    return this.withLifecycleLock(async () => {
      await this.load();
      this.data.idleDeadline = null;
      this.data.disconnectDeadlines = (Array.isArray(this.data.disconnectDeadlines) ? this.data.disconnectDeadlines : []).filter(item => item && item.userId !== userId);
      await this.save();
      await this.scheduleAlarm();

      const distinct = new Set(Array.from(this.sockets.values(), p => p.id));
      const roomLimit = gameId === UNON_GAME_ID ? 4 : MAX_PLAYERS;
      if (!distinct.has(userId) && distinct.size >= roomLimit) {
        return json({ error: "room_full" }, 409);
      }
      const pair = new WebSocketPair();
      const client = pair[0], server = pair[1];
      server.accept();
      const player = { id: userId, name: userName, gameId, roomId: this.roomId, isHost, joinedAt: Date.now() };
      this.sockets.set(server, player);
      server.addEventListener("close", () => this.removeSocket(server, userId));
      server.addEventListener("error", () => this.removeSocket(server, userId));
      server.addEventListener("message", event => {
        this.tail = this.tail.then(() => this.onMessage(server, player, event.data)).catch(() => {
          this.send(server, { type: "error", error: "internal_error" });
        });
      });
      this.send(server, {
        type: "welcome",
        room: this.state.id.toString(),
        players: this.players(),
        state: this.data.state,
        updatedAt: this.data.updatedAt,
      });
      this.broadcast({ type: "players", players: this.players() }, userId);
      if (gameId === UNON_GAME_ID) {
        const resumeAi = this.tail.then(() => this.runUnonAiTurns()).catch(error => {
          console.error("[kuro-online-room] AI turn resume failed", error?.message || error);
        });
        this.tail = resumeAi;
        this.state.waitUntil(resumeAi);
      }
      return new Response(null, { status: 101, webSocket: client });
    });
  }
  removeSocket(ws, userId) {
    const cleanup = this.withLifecycleLock(async () => {
      const removed = this.sockets.delete(ws);
      if (!removed) return;

      const stillConnected = Array.from(this.sockets.values()).some(p => p.id === userId);
      if (!stillConnected) {
        this.broadcast({ type: "players", players: this.players() });
        const roster = this.data.state && Array.isArray(this.data.state.players) ? this.data.state.players : [];
        if (this.gameId === UNON_GAME_ID && roster.some(item => item && item.id === userId)) {
          const departures = Array.isArray(this.data.disconnectDeadlines) ? this.data.disconnectDeadlines.slice() : [];
          if (!departures.some(item => item && item.userId === userId)) {
            departures.push({ userId, deadline: Date.now() + 45000 });
            this.data.disconnectDeadlines = departures;
          }
        }
      }
      if (this.sockets.size === 0) this.data.idleDeadline = Date.now() + ROOM_IDLE_TTL_MS;
      await this.save();
      await this.scheduleAlarm();
    });
    // WebSocket event listeners are not request handlers; keep the alarm write alive.
    this.state.waitUntil(cleanup);
  }
  async alarm() {
    await this.withLifecycleLock(async () => {
      await this.load();
      await this.handleUnonDepartures();
      if (this.data.unoDeadline && this.data.unoDeadline <= Date.now()) await this.handleUnonAlarm();
      if (this.data.fpsDeadline && this.data.fpsDeadline <= Date.now()) await this.handleFpsAlarm();
      if (this.sockets.size === 0 && this.data.idleDeadline && this.data.idleDeadline <= Date.now()) {
        await releaseKuroAiRoom(this.env?.KURO_GAME_ONLINE_DB, UNON_GAME_ID, this.roomId).catch(error => {
          console.warn("[kuro-online-room] AI slot idle cleanup failed", error?.message || error);
        });
        await this.state.storage.deleteAll();
        this.loaded = false;
        this.unonPrivateKey = null;
        this.unonCryptoPromise = null;
        this.data = { state: null, updatedAt: null, unonGame: null, unonCrypto: null, unonActionIds: [], unoDeadline: null, idleDeadline: null, disconnectDeadlines: [], fpsGame: null, fpsDeadline: null };
        console.info("[kuro-online-room] cleared storage after idle timeout");
        return;
      }
      await this.scheduleAlarm();
    });
  }

  async updateFpsScoreboard() {
    const match = this.data.fpsGame;
    if (!match || !this.data.state) return;
    const roster = Array.isArray(this.data.state.players) ? this.data.state.players : [];
    const stats = roster.map(item => {
      const entry = match.players && match.players[item.id] || {};
      return {
        id: String(item.id),
        name: String(item.name || "プレイヤー").slice(0, 24),
        k: Math.max(0, Number(entry.kills) || 0),
        d: Math.max(0, Number(entry.deaths) || 0),
      };
    });
    this.data.state = { ...this.data.state, fpsStats: stats };
    this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
    await this.save();
    this.broadcast({
      type: "message",
      message: {
        id: crypto.randomUUID(),
        from: "server",
        type: "fps-scoreboard",
        data: { players: stats, matchId: match.matchId },
        at: this.data.updatedAt,
      },
    });
  }


  async finishFpsMatch(reason) {
    const state = this.data.state;
    const match = this.data.fpsGame;
    if (!state || state.phase !== "playing" || !match || match.matchId !== state.matchId) return false;
    const roster = Array.isArray(state.players) ? state.players : [];
    const rows = roster.map(item => {
      const entry = match.players && match.players[item.id] || {};
      return {
        id: String(item.id),
        name: String(item.name || "プレイヤー").slice(0, 24),
        k: Math.max(0, Number(entry.kills) || 0),
        d: Math.max(0, Number(entry.deaths) || 0),
      };
    }).sort((a, b) => b.k - a.k || a.d - b.d);
    const top = rows[0] || null;
    const tie = !!top && rows.filter(row => row.k === top.k).length > 1;
    const nextState = {
      ...state,
      phase: "finished",
      finishedAt: Date.now(),
      finishReason: reason || "host",
      winnerId: top && !tie ? top.id : null,
      winnerName: top && !tie ? top.name : null,
      fpsStats: rows,
    };
    this.data.state = nextState;
    this.data.fpsDeadline = null;
    this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
    await this.save();
    await this.scheduleAlarm();
    this.broadcast({ type: "state", state: nextState, updatedAt: this.data.updatedAt, from: "server" });
    return true;
  }

  async handleFpsAlarm() {
    const state = this.data.state;
    if (!state || state.phase !== "playing" || !this.data.fpsDeadline || this.data.fpsDeadline > Date.now()) return;
    const rules = state.rules && typeof state.rules === "object" ? state.rules : {};
    if (rules.mode === "time") await this.finishFpsMatch("time");
    else {
      this.data.fpsDeadline = null;
      await this.save();
    }
  }

  async handleFpsMessage(ws, player, eventType, payload) {
    const fail = error => this.send(ws, { type: "error", error });
    if (this.gameId !== FPS_GAME_ID) { fail("fps_game_not_enabled"); return true; }
    const state = this.data.state && typeof this.data.state === "object" ? this.data.state : null;
    const match = this.data.fpsGame;
    if (!state || state.phase !== "playing" || !match || match.matchId !== state.matchId) {
      fail("fps_match_not_active"); return true;
    }
    const own = match.players && match.players[player.id];
    if (!own) { fail("fps_player_not_in_match"); return true; }
    payload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};

    if (eventType === "fps-state") {
      const values = [payload.x, payload.y, payload.z, payload.yaw, payload.pitch].map(Number);
      if (!values.every(Number.isFinite)) { fail("fps_invalid_position"); return true; }
      const [x, y, z, yaw, pitch] = values;
      if (Math.abs(x) > 47.5 || Math.abs(z) > 47.5 || y < -1 || y > 60 ||
          Math.abs(yaw) > 100000 || Math.abs(pitch) > 1.6) {
        fail("fps_position_out_of_bounds"); return true;
      }
      const now = Date.now();
      if (own.stateAt && !own.awaitingRespawn) {
        const elapsed = Math.max(0.05, Math.min(1, (now - own.stateAt) / 1000));
        const horizontal = Math.hypot(x - own.x, z - own.z);
        const vertical = Math.abs(y - own.y);
        if (horizontal > 52 * elapsed + 5 || vertical > 55 * elapsed + 6) {
          fail("fps_movement_rejected"); return true;
        }
      }
      own.x = x; own.y = y; own.z = z; own.yaw = yaw; own.pitch = pitch; own.stateAt = now;
      this.broadcast({
        type: "message",
        message: { id: crypto.randomUUID(), from: player.id, type: "fps-state",
          data: { x, y, z, yaw, pitch }, at: now },
      }, player.id);
      return true;
    }

    if (eventType === "fps-hit") {
      const targetId = String(payload.targetId || "");
      const target = match.players[targetId];
      const weapon = FPS_WEAPONS[Number(payload.weapon)];
      const shotId = String(payload.shotId || "");
      const origin = Array.isArray(payload.origin) ? payload.origin.map(Number) : [];
      const rays = Array.isArray(payload.rays) ? payload.rays : [];
      if (!targetId || targetId === player.id || !target || !weapon ||
          !/^[A-Za-z0-9_-]{1,80}$/.test(shotId) ||
          origin.length !== 3 || !origin.every(Number.isFinite) ||
          !rays.length || rays.length > weapon.pellets || rays.length > 9) {
        fail("fps_invalid_hit"); return true;
      }
      const now = Date.now();
      if (!own.stateAt || !target.stateAt || now - own.stateAt > 3000 || now - target.stateAt > 3000 ||
          own.awaitingRespawn || target.awaitingRespawn) {
        fail("fps_player_not_ready"); return true;
      }
      // Camera origin must remain attached to the sender's server-accepted body position.
      if (Math.hypot(origin[0] - own.x, origin[2] - own.z) > 0.8 ||
          origin[1] < own.y + 0.85 || origin[1] > own.y + 2.25) {
        fail("fps_invalid_ray_origin"); return true;
      }
      const cp = Math.cos(own.pitch);
      const forward = [-Math.sin(own.yaw) * cp, Math.sin(own.pitch), -Math.cos(own.yaw) * cp];
      const rayHits = [];
      for (const rawRay of rays) {
        if (!Array.isArray(rawRay) || rawRay.length !== 3) {
          fail("fps_invalid_ray"); return true;
        }
        const vector = rawRay.map(Number);
        if (!vector.every(Number.isFinite)) { fail("fps_invalid_ray"); return true; }
        const length = Math.hypot(vector[0], vector[1], vector[2]);
        if (length < 0.98 || length > 1.02) { fail("fps_invalid_ray"); return true; }
        const direction = vector.map(value => value / length);
        // Account for configured weapon spread and small network/input sampling drift.
        const aimDot = direction[0] * forward[0] + direction[1] * forward[1] + direction[2] * forward[2];
        if (aimDot < Math.cos(0.16)) {
          fail("fps_hit_outside_aim_cone"); return true;
        }
        let nearestId = null, nearestDistance = Infinity;
        for (const [candidateId, candidate] of Object.entries(match.players)) {
          if (candidateId === player.id || !candidate || candidate.awaitingRespawn ||
              !candidate.stateAt || now - candidate.stateAt > 3000 ||
              ![candidate.x, candidate.y, candidate.z].every(Number.isFinite)) continue;
          const hitDistance = fpsRayBoxDistance(origin, direction, candidate, weapon.range);
          if (hitDistance !== null && hitDistance < nearestDistance) {
            nearestDistance = hitDistance;
            nearestId = candidateId;
          }
        }
        if (nearestId !== targetId) {
          fail(nearestId ? "fps_hit_occluded_by_player" : "fps_hit_ray_missed");
          return true;
        }
        // A verified player ray must also be clear against the server-owned
        // deterministic map collision data. Client geometry is never accepted.
        let nearestObstacle = Infinity;
        for (const obstacle of FPS_MAP_SOLIDS) {
          const obstacleDistance = fpsRayBoxDistance(origin, direction, obstacle, nearestDistance);
          if (obstacleDistance !== null && obstacleDistance < nearestObstacle) {
            nearestObstacle = obstacleDistance;
          }
        }
        if (nearestObstacle < nearestDistance - 0.04) {
          fail("fps_hit_blocked_by_map");
          return true;
        }
        const hitY = origin[1] + direction[1] * nearestDistance;
        const headshot = hitY >= Number(target.y) + 1.45;
        const falloff = weapon.falloffStart > 0
          ? Math.max(weapon.minFalloff, Math.min(1, 1 - (nearestDistance - weapon.falloffStart) / 50))
          : 1;
        rayHits.push({ headshot, falloff });
      }
      if (own.lastShotId !== shotId) {
        if (now - (Number(own.lastShotAt) || 0) < weapon.cooldownMs * 0.9) {
          fail("fps_fire_rate_rejected"); return true;
        }
        own.lastShotId = shotId;
        own.lastShotAt = now;
        own.lastShotTargets = [];
      } else if (now - (Number(own.lastShotAt) || 0) > 250) {
        fail("fps_shot_expired"); return true;
      }
      if (Array.isArray(own.lastShotTargets) && own.lastShotTargets.includes(targetId)) {
        fail("fps_duplicate_hit"); return true;
      }
      own.lastShotTargets = (Array.isArray(own.lastShotTargets) ? own.lastShotTargets : []).concat(targetId).slice(0, 8);
      // Ignore client damage claims; derive damage from verified pellet intersections.
      const damage = Math.min(weapon.maxDamage, Math.max(1, Math.round(rayHits.reduce(
        (sum, hit) => sum + weapon.pelletDamage * hit.falloff * (hit.headshot ? weapon.headMultiplier : 1), 0
      ))));
      target.hp = Math.max(0, (Number.isFinite(target.hp) ? target.hp : 100) - damage);
      this.broadcast({
        type: "message",
        message: {
          id: crypto.randomUUID(),
          from: player.id,
          type: "fps-hit",
          data: { targetId, damage, sourceX: own.x, sourceZ: own.z, remainingHp: target.hp },
          at: now,
        },
      });
      if (target.hp <= 0 && !target.awaitingRespawn) {
        target.awaitingRespawn = true;
        target.deaths = (Number(target.deaths) || 0) + 1;
        own.kills = (Number(own.kills) || 0) + 1;
        this.broadcast({
          type: "message",
          message: {
            id: crypto.randomUUID(),
            from: targetId,
            type: "fps-died",
            data: { killerId: player.id },
            at: now,
          },
        });
        await this.updateFpsScoreboard();
        const rules = state.rules && typeof state.rules === "object" ? state.rules : {};
        if (rules.mode === "frag") {
          const reached = Object.values(match.players).some(item =>
            (Number(item && item.kills) || 0) >= Number(rules.limit || 20)
          );
          if (reached) await this.finishFpsMatch("frag");
        }
      }
      return true;
    }

    if (eventType === "fps-finish") {
      if (!player.isHost) { fail("fps_host_required"); return true; }
      const rules = state.rules && typeof state.rules === "object" ? state.rules : { mode: "free", limit: 0 };
      if (rules.mode === "frag") {
        const reached = Object.values(match.players).some(item =>
          (Number(item && item.kills) || 0) >= Number(rules.limit || 20)
        );
        if (!reached) { fail("fps_frag_limit_not_reached"); return true; }
      }
      if (rules.mode === "time" && (!this.data.fpsDeadline || Date.now() < this.data.fpsDeadline)) {
        fail("fps_time_limit_not_reached"); return true;
      }
      await this.finishFpsMatch(rules.mode || "host");
      return true;
    }

    if (eventType === "fps-respawn") {
      if (!own.awaitingRespawn) { fail("fps_respawn_not_allowed"); return true; }
      own.awaitingRespawn = false;
      own.hp = 100;
      own.x = own.y = own.z = null;
      own.stateAt = 0;
      own.lastShotAt = 0;
      own.lastShotId = "";
      own.lastShotTargets = [];
      return true;
    }

    if (eventType === "fps-shot") {
      const validVector = value => Array.isArray(value) && value.length === 3 &&
        value.every(v => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 260);
      if (!validVector(payload.a) || !validVector(payload.b)) { fail("fps_invalid_shot_visual"); return true; }
      const ax = Number(payload.a[0]), ay = Number(payload.a[1]), az = Number(payload.a[2]);
      const bx = Number(payload.b[0]), by = Number(payload.b[1]), bz = Number(payload.b[2]);
      if (Math.hypot(bx - ax, by - ay, bz - az) > 205) { fail("fps_shot_visual_out_of_range"); return true; }
      this.broadcast({
        type: "message",
        message: { id: crypto.randomUUID(), from: player.id, type: "fps-shot",
          data: { a: [ax, ay, az], b: [bx, by, bz] }, at: Date.now() },
      }, player.id);
      return true;
    }

    if (eventType === "fps-died") {
      fail("fps_death_is_server_managed"); return true;
    }
    fail("fps_event_not_supported");
    return true;
  }

  async onMessage(ws, player, raw) {
    if (!this.sockets.has(ws)) return;
    if (typeof raw !== "string" || encoder.encode(raw).byteLength > MAX_MESSAGE_BYTES) {
      this.send(ws, { type: "error", error: "message_too_large_or_invalid" });
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch (_) {
      this.send(ws, { type: "error", error: "invalid_json" });
      return;
    }
    if (!message || typeof message.type !== "string") {
      this.send(ws, { type: "error", error: "invalid_message" });
      return;
    }
    if (message.type === "ping") {
      this.send(ws, { type: "pong", at: Date.now() });
      return;
    }
    if (message.type === "leave") {
      if (this.gameId === UNON_GAME_ID) {
        const roster = this.data.state && Array.isArray(this.data.state.players) ? this.data.state.players : [];
        if (roster.some(item => item && item.id === player.id)) {
          const departures = Array.isArray(this.data.disconnectDeadlines) ? this.data.disconnectDeadlines.filter(item => item && item.userId !== player.id) : [];
          departures.push({ userId: player.id, deadline: Date.now() + 250 });
          this.data.disconnectDeadlines = departures;
          await this.save();
          await this.scheduleAlarm();
        }
      }
      try { ws.close(1000, "left"); } catch (_) {}
      return;
    }
    if (message.type === "get-state") {
      this.send(ws, { type: "state-result", requestId: String(message.requestId || ""), result: { state: this.data.state, updatedAt: this.data.updatedAt, roomStatus: "waiting" } });
      return;
    }
    if (message.type === "refresh-role") {
      const requestId = String(message.requestId || "");
      const accessToken = typeof message.accessToken === "string" ? message.accessToken : "";
      if (!accessToken || accessToken.length > 8192) {
        this.send(ws, { type: "state-result", requestId, result: { ok: false, forbidden: true } });
        return;
      }
      try {
        const authUser = await getSupabaseUser(this.env, accessToken);
        if (!authUser || authUser.id !== player.id) {
          this.send(ws, { type: "state-result", requestId, result: { ok: false, forbidden: true } });
          return;
        }
        const membership = await verifyRoomMembership(this.env, accessToken, player.gameId, player.roomId, player.id);
        if (!membership) {
          this.send(ws, { type: "state-result", requestId, result: { ok: false, forbidden: true } });
          return;
        }
        // The membership is re-read from Supabase; clients cannot grant themselves host.
        player.isHost = membership.isHost === true;
        this.send(ws, {
          type: "state-result",
          requestId,
          result: { ok: true, isHost: player.isHost, hostUserId: membership.hostUserId },
        });
      } catch (error) {
        console.error("[kuro-online-room] host role refresh failed:", error);
        this.send(ws, { type: "state-result", requestId, result: { ok: false, error: "role_refresh_failed" } });
      }
      return;
    }
    if (message.type === "unon-ai-join") return this.addUnonAiOpponent(ws, player, message);
    if (message.type === "unon-start") return this.startUnonGame(ws, player, message);
    if (message.type === "unon-get") return this.getUnonSnapshot(ws, player, message);
    if (message.type === "unon-action") return this.submitUnonAction(ws, player, message);
    if (message.type === "unon-remove-player") return this.removeUnonPlayer(ws, player, message);
    if (message.type === "host-state-update") {
      const requestId = String(message.requestId || "");
      if (!player.isHost) {
        this.send(ws, { type: "state-result", requestId, result: { state: this.data.state, updatedAt: this.data.updatedAt, conflict: false, forbidden: true } });
        return;
      }
      if (!message.state || typeof message.state !== "object" || Array.isArray(message.state)) {
        this.send(ws, { type: "state-result", requestId, result: { state: this.data.state, updatedAt: this.data.updatedAt, conflict: false, invalid: true } });
        return;
      }
      const expected = message.expectedUpdatedAt || null;
      const current = this.data.updatedAt || null;
      // A host may migrate a pre-existing Supabase room snapshot into a new DO once.
      const legacySeed = player.isHost && current === null && expected !== null;
      if (expected !== current && !legacySeed) {
        this.send(ws, { type: "state-result", requestId, result: { state: this.data.state, updatedAt: this.data.updatedAt, conflict: true } });
        return;
      }
      let nextState = message.state;
      const currentState = this.data.state;
      if (this.gameId === FPS_GAME_ID && currentState && currentState.phase === "playing") {
        this.send(ws, { type: "state-result", requestId,
          result: { state: currentState, updatedAt: this.data.updatedAt, conflict: false, forbidden: true } });
        return;
      }
      if (this.gameId === FPS_GAME_ID && nextState.phase === "playing") {
        const matchId = typeof nextState.matchId === "string" ? nextState.matchId.trim() : "";
        const suppliedRoster = Array.isArray(nextState.players) ? nextState.players : [];
        const connectedById = new Map();
        for (const connectedPlayer of this.sockets.values()) {
          const connectedId = connectedPlayer && typeof connectedPlayer.id === "string"
            ? connectedPlayer.id
            : "";
          if (connectedId && connectedId.length <= 128 && !connectedById.has(connectedId)) {
            connectedById.set(connectedId, connectedPlayer);
          }
        }
        const suppliedById = new Map();
        let rosterValid = suppliedRoster.length >= 2;
        for (const item of suppliedRoster) {
          if (!item || typeof item.id !== "string" || !item.id || item.id.length > 128 ||
              suppliedById.has(item.id) || !connectedById.has(item.id)) {
            rosterValid = false;
            break;
          }
          suppliedById.set(item.id, item);
        }
        if (!matchId || matchId.length > 100 || !rosterValid || connectedById.size < 2 ||
            suppliedById.size !== connectedById.size ||
            Array.from(connectedById.keys()).some(id => !suppliedById.has(id)) ||
            !connectedById.has(player.id)) {
          this.send(ws, { type: "state-result", requestId, result: {
            state: currentState, updatedAt: this.data.updatedAt, conflict: false,
            invalid: true, error: "fps_start_requires_two_connected_players",
          } });
          return;
        }
        const roster = Array.from(connectedById.entries()).map(([id, member]) => {
          const supplied = suppliedById.get(id);
          const name = String(supplied && supplied.name || member.name || member.displayName || "プレイヤー")
            .trim().slice(0, 24) || "プレイヤー";
          return { id, name };
        });
        const fpsPlayers = Object.create(null);
        roster.forEach(item => {
          fpsPlayers[item.id] = {
            x: null, y: null, z: null, yaw: 0, pitch: 0, stateAt: 0,
            hp: 100, kills: 0, deaths: 0, awaitingRespawn: false,
            lastShotAt: 0, lastShotId: "", lastShotTargets: [],
          };
        });
        const suppliedRules = nextState.rules && typeof nextState.rules === "object" ? nextState.rules : {};
        const mode = ["free", "frag", "time"].includes(suppliedRules.mode) ? suppliedRules.mode : "free";
        const limit = mode === "frag"
          ? Math.max(5, Math.min(100, Math.floor(Number(suppliedRules.limit) || 20)))
          : mode === "time"
            ? Math.max(60, Math.min(1800, Math.floor(Number(suppliedRules.limit) || 300)))
            : 0;
        this.data.fpsGame = { matchId, players: fpsPlayers };
        const startedAt = Date.now();
        this.data.fpsDeadline = mode === "time" ? startedAt + limit * 1000 : null;
        nextState = {
          ...nextState,
          matchId,
          startedAt,
          rules: { mode, limit },
          players: roster,
          fpsStats: roster.map(item => ({ id: item.id, name: item.name, k: 0, d: 0 })),
        };
      }
      // A host roster refresh must not erase votes already accepted by the server.
      // New members have no previous entry, so they still start with false votes.
      if (currentState && currentState.phase === "lobby" && nextState.phase === "lobby" &&
          Array.isArray(currentState.players) && Array.isArray(nextState.players)) {
        const previousById = new Map(currentState.players.filter(item => item && typeof item.id === "string").map(item => [item.id, item]));
        nextState = {
          ...nextState,
          players: nextState.players.map(item => {
            if (!item || typeof item.id !== "string") return item;
            const previous = previousById.get(item.id);
            if (!previous) return { ...item, ready: item.ready === true, start: item.start === true };
            return {
              ...item,
              ready: item.ready === true || previous.ready === true,
              start: item.start === true || previous.start === true,
              pub: item.pub || previous.pub || null,
            };
          }),
        };
      }
      this.data = { ...this.data, state: nextState, updatedAt: Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1) };
      await this.save();
      await this.scheduleAlarm();
      this.loaded = true;
      const result = { state: this.data.state, updatedAt: this.data.updatedAt, conflict: false, roomStatus: "waiting" };
      this.send(ws, { type: "state-result", requestId, result });
      this.broadcast({ type: "state", state: this.data.state, updatedAt: this.data.updatedAt, from: player.id }, player.id);
      return;
    }
    if (message.type === "host-game-patch") {
      const requestId = String(message.requestId || "");
      const patch = message.patch;
      const fail = (result) => this.send(ws, { type: "game-patch-result", requestId, result });
      if (!player.isHost) {
        fail({ forbidden: true });
        return;
      }
      if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
          !["playing", "finished"].includes(patch.phase) ||
          typeof patch.matchId !== "string" || patch.matchId.length < 1 || patch.matchId.length > 100 ||
          !Number.isSafeInteger(patch.version) || patch.version < 0 ||
          !patch.public || typeof patch.public !== "object" || Array.isArray(patch.public) ||
          !Array.isArray(patch.public.players) ||
          !Array.isArray(patch.events) || patch.events.length > 24 ||
          !patch.privateUpdates || typeof patch.privateUpdates !== "object" || Array.isArray(patch.privateUpdates)) {
        fail({ invalid: true });
        return;
      }
      const publicIds = new Set(patch.public.players.map(item =>
        item && typeof item.userId === "string" ? item.userId : ""
      ).filter(Boolean));
      const updates = patch.privateUpdates;
      const updateIds = Object.keys(updates);
      if (updateIds.some(id => !publicIds.has(id))) {
        fail({ invalid: true });
        return;
      }
      for (const id of updateIds) {
        const envelope = updates[id];
        if (!envelope || typeof envelope !== "object" ||
            typeof envelope.iv !== "string" || envelope.iv.length > 128 ||
            typeof envelope.ct !== "string" || envelope.ct.length > 12000 ||
            !envelope.epk || typeof envelope.epk !== "object") {
          fail({ invalid: true });
          return;
        }
      }
      const removeId = typeof patch.removeId === "string" && patch.removeId.length <= 128
        ? patch.removeId
        : null;
      const currentState = this.data.state && typeof this.data.state === "object"
        ? this.data.state
        : {};
      const sameMatch = currentState.matchId === patch.matchId;
      const currentVersion = Number(currentState.game && currentState.game.version);
      if (sameMatch && Number.isSafeInteger(currentVersion) && patch.version <= currentVersion) {
        fail({ conflict: true, version: currentVersion });
        return;
      }

      // Persist the complete reconnect snapshot, but send only the public delta
      // and each recipient's own changed private-hand envelope over the socket.
      const privateState = sameMatch && currentState.game && currentState.game.priv &&
        typeof currentState.game.priv === "object"
        ? { ...currentState.game.priv }
        : {};
      for (const [id, envelope] of Object.entries(updates)) privateState[id] = envelope;
      if (removeId) delete privateState[removeId];
      const roster = Array.isArray(currentState.players)
        ? currentState.players.filter(item => !removeId || item.id !== removeId)
        : [];
      const nextState = {
        ...currentState,
        phase: patch.phase,
        matchId: patch.matchId,
        ...(removeId ? { players: roster } : {}),
        game: {
          version: patch.version,
          public: patch.public,
          priv: privateState,
          last: { events: patch.events },
        },
      };
      this.data = { ...this.data, state: nextState, updatedAt: Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1) };
      await this.save();
      this.loaded = true;
      this.send(ws, {
        type: "game-patch-result",
        requestId,
        result: { ok: true, updatedAt: this.data.updatedAt, version: patch.version },
      });
      const common = {
        phase: patch.phase,
        matchId: patch.matchId,
        version: patch.version,
        public: patch.public,
        events: patch.events,
        removeId,
      };
      for (const [peerSocket, peer] of this.sockets) {
        if (peer.id === player.id) continue;
        this.send(peerSocket, {
          type: "message",
          message: {
            id: requestId,
            from: player.id,
            type: "unon-patch",
            data: {
              ...common,
              privateEnvelope: Object.prototype.hasOwnProperty.call(updates, peer.id)
                ? updates[peer.id]
                : null,
            },
            at: this.data.updatedAt,
          },
        });
      }
      return;
    }
    if (message.type === "message") {
      const eventType = String(message.messageType || "data");
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(eventType)) {
        this.send(ws, { type: "error", error: "invalid_event_type" });
        return;
      }
      if (eventType.indexOf("fps-") === 0) {
        await this.handleFpsMessage(ws, player, eventType, message.data);
        return;
      }
      if (eventType === "kuro-ai-opponent-added" && player.isHost !== true) {
        this.send(ws, { type: "error", error: "host_required" });
        return;
      }
      if (eventType === "unon-key") {
        const pub = message.data && message.data.pub;
        if (!pub || pub.kty !== "EC" || pub.crv !== "P-256" ||
            typeof pub.x !== "string" || typeof pub.y !== "string" ||
            pub.x.length > 128 || pub.y.length > 128) {
          this.send(ws, { type: "error", error: "invalid_unon_public_key" });
          return;
        }
        const current = this.data.state && typeof this.data.state === "object"
          ? this.data.state
          : { phase: "lobby", ruleMode: message.data && message.data.ruleMode === "local" ? "local" : "official", players: [] };
        if (current.phase !== "lobby") return;
        const roster = Array.isArray(current.players) ? current.players.slice() : [];
        for (const connected of this.players()) {
          if (!roster.some(item => item && item.id === connected.id)) {
            roster.push({ id: connected.id, name: connected.name || "プレイヤー", ready: false, start: false, pub: null });
          }
        }
        const index = roster.findIndex(item => item && item.id === player.id);
        if (index < 0) {
          if (roster.length >= 4) {
            this.send(ws, { type: "error", error: "unon_room_full" });
            return;
          }
          roster.push({ id: player.id, name: player.name || "プレイヤー", ready: false, start: false, pub });
        } else {
          roster[index] = { ...roster[index], name: roster[index].name || player.name || "プレイヤー", pub };
        }
        this.data.state = { ...current, phase: "lobby", players: roster };
        this.data.updatedAt = Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1);
        await this.save();
        this.broadcast({ type: "state", state: this.data.state, updatedAt: this.data.updatedAt, from: player.id });
        // Start only through the host SDK after it locks the Supabase lobby.
        // Otherwise a started Durable Object can remain "waiting" in Postgres and
        // the matchmaking RPC may attach a late third/fourth player to a live game.
        return;
      }
      if (eventType === "unon-vote") {
        const vote = message.data && message.data.vote;
        if (vote !== "ready" && vote !== "start") {
          this.send(ws, { type: "error", error: "invalid_unon_vote" });
          return;
        }
        const roomState = this.data.state;
        const roster = roomState && Array.isArray(roomState.players) ? roomState.players : [];
        if (!roomState || roomState.phase !== "lobby") {
          this.send(ws, { type: "error", error: "unon_lobby_not_available" });
          return;
        }
        if (!roster.some(item => item && item.id === player.id)) {
          this.send(ws, { type: "error", error: "unon_room_membership_required" });
          return;
        }
        const nextPlayers = roster.map(item => item && item.id === player.id
          ? { ...item, ready: true, start: item.start === true || vote === "start" }
          : item);
        this.data = {
          ...this.data,
          state: { ...roomState, players: nextPlayers },
          updatedAt: Math.max(Date.now(), (Number(this.data.updatedAt) || 0) + 1),
        };
        await this.save();
        const nextState = this.data.state;
        this.broadcast({
          type: "state",
          state: nextState,
          updatedAt: this.data.updatedAt,
          from: player.id,
        }, player.id);
        // The host client observes this state broadcast and starts via
        // startUnoGame(), which locks the matchmaking room before the DO start.
        return;
      }
      const item = {
        id: crypto.randomUUID(),
        from: player.id,
        type: eventType,
        data: message.data === undefined ? null : message.data,
        at: Date.now(),
      };
      this.broadcast({ type: "message", message: item }, player.id);
      return;
    }
    this.send(ws, { type: "error", error: "unsupported_type" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      let aiEnabled = false;
      try {
        const settings = await readKuroAiRuntimeSettings(env?.KURO_GAME_ONLINE_DB, env);
        aiEnabled = settings.enabled === true && settings.emergencyStop !== true && settings.games.some(game => game.gameId === UNON_GAME_ID && game.enabled === true);
      } catch (error) {
        console.warn("[kuro-online-room] AI health settings unavailable", error?.message || error);
      }
      return json({ ok: true, service: "kuro-online-room", transport: "cloudflare-durable-objects", auth: "signed-in-kurolab-account-only", aiEnabled });
    }
    if (url.pathname === "/guest-token" || url.pathname === "/guest/verify") {
      const headers = corsHeaders(request, env);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      return json({ error: "account_required", message: "オンライン対戦にはKUROアカウントへのログインが必要です。" }, 410, headers);
    }
    if (url.pathname === "/ticket") return createTicket(request, env);
    if (url.pathname === "/verify-unon-win" && request.method === "POST") {
      let body;
      try {
        const raw = await request.text();
        if (raw.length > 8192) return json({ error: "proof_too_large" }, 413);
        body = JSON.parse(raw);
      } catch (_) {
        return json({ error: "invalid_json" }, 400);
      }
      const claims = await verifyTicket(body && body.proof, env.TICKET_SECRET || "");
      if (!claims || !["unon_win", "unon_loss"].includes(claims.typ) || claims.game !== UNON_GAME_ID ||
          !UUID_RE.test(String(claims.sub || "")) ||
          !UUID_RE.test(String(claims.match || "")) ||
          !validId(claims.room)) {
        return json({ error: "invalid_or_expired_unon_win_proof" }, 403, { "cache-control": "no-store" });
      }
      return json({
        ok: true,
        claims: {
          typ: claims.typ,
          sub: claims.sub,
          room: claims.room,
          game: claims.game,
          match: claims.match,
          exp: claims.exp,
        },
      }, 200, { "cache-control": "no-store" });
    }
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{1,128})$/);
    if (match) {
      if (request.headers.get("Upgrade") !== "websocket") return json({ error: "websocket_required" }, 426);
      const roomId = match[1];
      const claims = await verifyTicket(url.searchParams.get("ticket"), env.TICKET_SECRET || "");
      if (!claims || claims.typ !== "kuro_account" || claims.room !== roomId) return json({ error: "invalid_or_expired_ticket" }, 401);
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      headers.delete("cookie");
      headers.set("x-kuro-user-id", claims.sub);
      headers.set("x-kuro-user-name", claims.name || "プレイヤー");
      headers.set("x-kuro-user-host", claims.host === true ? "1" : "0");
      headers.set("x-kuro-game-id", claims.game);
      headers.set("x-kuro-room-id", roomId);
      const forwarded = new Request(request, { headers });
      const roomKey = claims.game + ":" + roomId;
      return env.ROOMS.get(env.ROOMS.idFromName(roomKey)).fetch(forwarded);
    }
    return json({ error: "not_found" }, 404);
  },
};
