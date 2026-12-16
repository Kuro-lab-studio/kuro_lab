(function(){
"use strict";
const STYLE_ID="kuro-security-gate-style";
function ensureStyle(){
 if(document.getElementById(STYLE_ID))return;
 const style=document.createElement("style");style.id=STYLE_ID;
 style.textContent=`
 #kuroSecurityGateOverlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 50% 20%,#172a48 0%,#080d18 64%);color:#eef6ff;font:14px/1.6 Inter,"Noto Sans JP",system-ui,sans-serif}
 #kuroSecurityGateOverlay .ksg-card{width:min(440px,100%);padding:28px;border:1px solid #344a68;border-radius:22px;background:linear-gradient(145deg,#121e30,#0c1421);box-shadow:0 28px 90px #0009;text-align:center}
 #kuroSecurityGateOverlay .ksg-icon{width:68px;height:68px;margin:0 auto 18px;display:grid;place-items:center;border:1px solid #3978a5;border-radius:20px;background:#102a42;color:#73d2ff;font-size:32px}
 #kuroSecurityGateOverlay h2{margin:0;font-size:20px;letter-spacing:.04em}
 #kuroSecurityGateOverlay .ksg-sub{margin:5px 0 19px;color:#8fa8c5;font-size:10px;letter-spacing:.18em}
 #kuroSecurityGateOverlay .ksg-message{min-height:44px;color:#d3dfef;font-size:12px}
 #kuroSecurityGateOverlay .ksg-human{margin:14px auto 0;display:flex;justify-content:center;min-height:65px}
 #kuroSecurityGateOverlay .ksg-retry{min-height:40px;margin:12px auto 0;padding:0 18px;border:1px solid #3985b7;border-radius:10px;background:linear-gradient(110deg,#1c547b,#24578a);color:#f3faff;font:800 12px/1 system-ui,sans-serif;cursor:pointer}
 #kuroSecurityGateOverlay .ksg-retry:disabled{opacity:.6;cursor:wait}
 #kuroSecurityGateOverlay .ksg-retry[hidden]{display:none!important}
 #kuroSecurityGateOverlay .ksg-line{height:5px;margin:20px 0 12px;overflow:hidden;border-radius:99px;background:#22344b}
 #kuroSecurityGateOverlay .ksg-line:after{content:"";display:block;width:38%;height:100%;border-radius:99px;background:linear-gradient(90deg,#3887b8,#78e0ff);animation:ksg-scan 1.15s ease-in-out infinite}
 #kuroSecurityGateOverlay .ksg-state{color:#79d4ff;font-size:10px;font-weight:900;letter-spacing:.12em}
 #kuroSecurityGateOverlay[data-state="deny"] .ksg-icon{border-color:#87495a;background:#361a29;color:#ff9ba9}
 #kuroSecurityGateOverlay[data-state="deny"] .ksg-state{color:#ff9ba9}
 #kuroSecurityGateOverlay[data-state="ok"] .ksg-icon{border-color:#3b8d72;background:#12352e;color:#7be2bd}
 #kuroSecurityGateOverlay[data-state="ok"] .ksg-state{color:#7be2bd}
 @keyframes ksg-scan{0%{transform:translateX(-120%)}100%{transform:translateX(360%)}}
 `;
 document.head.appendChild(style);
}
function show(message,state){
 ensureStyle();
 let el=document.getElementById("kuroSecurityGateOverlay");
 if(!el){
  el=document.createElement("div");el.id="kuroSecurityGateOverlay";el.setAttribute("role","status");el.setAttribute("aria-live","polite");
  el.innerHTML='<div class="ksg-card"><div class="ksg-icon" id="ksgIcon">◈</div><h2>KURO SECURITY GATE</h2><div class="ksg-sub">INTELLIGENT ACCESS VERIFICATION</div><div class="ksg-message" id="ksgMessage"></div><div class="ksg-human" id="ksgHuman"></div><button class="ksg-retry" id="ksgRetry" type="button" hidden>もう一度試す</button><div class="ksg-line"></div><div class="ksg-state" id="ksgState">VERIFYING ACCESS</div></div>';
  document.body.appendChild(el);
 }
 el.dataset.state=state||"checking";
 const m=document.getElementById("ksgMessage"),s=document.getElementById("ksgState"),i=document.getElementById("ksgIcon");
 if(m)m.textContent=message||"アカウント、管理権限、セッション、接続環境を確認しています。";
 if(s)s.textContent=state==="deny"?"ACCESS BLOCKED":state==="ok"?"VERIFIED":"VERIFYING ACCESS";
 if(i)i.textContent=state==="deny"?"!":state==="ok"?"✓":"◈";
 const retry=document.getElementById("ksgRetry");
 if(retry&&state!=="retry"){retry.hidden=true;retry.disabled=false;retry.textContent="もう一度試す";}
 return el;
}
function removeTurnstileWidget(){
 const api=turnstileState.api||window.turnstile;
 const widgetId=turnstileState.widgetId;
 turnstileState.widgetId=null;
 turnstileState.api=null;
 turnstileState.humanPromise=null;
 if(api&&widgetId!==null&&widgetId!==undefined){
  try{api.remove(widgetId);}catch(error){console.warn("KURO Turnstile widget cleanup failed",error?.message||error);}
 }
}
function hide(){
 removeTurnstileWidget();
 const el=document.getElementById("kuroSecurityGateOverlay");
 if(el)el.remove();
}
function showHumanRetry(message){
 const el=document.getElementById("kuroSecurityGateOverlay");
 if(el)el.dataset.state="retry";
 const m=document.getElementById("ksgMessage");
 const s=document.getElementById("ksgState");
 const i=document.getElementById("ksgIcon");
 const retry=document.getElementById("ksgRetry");
 if(m)m.textContent=message||"人間確認を完了できませんでした。再試行してください。";
 if(s)s.textContent="RETRY REQUIRED";
 if(i)i.textContent="↻";
 if(retry){
  retry.hidden=false;
  retry.disabled=false;
  retry.textContent="もう一度試す";
  retry.onclick=()=>{
   if(retry.disabled)return;
   const api=turnstileState.api||window.turnstile;
   const widgetId=turnstileState.widgetId;
   if(!api||widgetId===null||widgetId===undefined){
    if(m)m.textContent="確認画面を再起動できません。ページを再読み込みしてください。";
    return;
   }
   retry.disabled=true;
   retry.textContent="再確認中…";
   if(m)m.textContent="人間確認を再試行しています。";
   if(s)s.textContent="RETRYING VERIFICATION";
   if(i)i.textContent="◈";
   if(el)el.dataset.state="checking";
   try{
    api.reset(widgetId);
    setTimeout(()=>{
     if(retry.isConnected&&!retry.hidden&&retry.disabled){
      retry.disabled=false;
      retry.textContent="もう一度試す";
     }
    },8000);
   }catch(error){
    console.warn("KURO Turnstile retry failed",error?.message||error);
    retry.disabled=false;
    retry.textContent="もう一度試す";
    if(m)m.textContent="再試行を開始できませんでした。ページを再読み込みしてください。";
    if(s)s.textContent="RETRY UNAVAILABLE";
   }
  };
 }
}
const TURNSTILE_SITEKEY="0x4AAAAAAGWa4Op6C-Ci52dN";
let turnstileLoadPromise=null;
const turnstileState={widgetId:null,api:null,humanPromise:null,verifyPromise:null};
function loadTurnstile(){
 if(window.turnstile)return Promise.resolve(window.turnstile);
 if(turnstileLoadPromise)return turnstileLoadPromise;
 turnstileLoadPromise=new Promise((resolve,reject)=>{
  const script=document.createElement("script");
  script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async=true;script.defer=true;
  script.onload=()=>{if(window.turnstile)resolve(window.turnstile);else{turnstileLoadPromise=null;script.remove();reject(new Error("人間確認を読み込めませんでした。"));}};
  script.onerror=()=>{turnstileLoadPromise=null;script.remove();reject(new Error("人間確認サービスに接続できません。"));};
  document.head.appendChild(script);
 });
 return turnstileLoadPromise;
}
function humanCheck(){
 if(turnstileState.humanPromise)return turnstileState.humanPromise;
 const slot=document.getElementById("ksgHuman");
 if(!slot)return Promise.reject(new Error("人間確認画面を表示できません。"));
 let resolveCheck,rejectCheck,settled=false,tokenPending=false;
 const pending=new Promise((resolve,reject)=>{resolveCheck=resolve;rejectCheck=reject;});
 turnstileState.humanPromise=pending;
 const settle=(error,value)=>{
  if(settled)return;
  settled=true;
  if(turnstileState.humanPromise===pending)turnstileState.humanPromise=null;
  if(error)rejectCheck(error);else resolveCheck(value);
 };
 loadTurnstile().then(api=>{
  if(settled)return;
  if(!slot.isConnected)throw new Error("人間確認画面が閉じられました。");
  turnstileState.api=api;
  const widgetId=api.render(slot,{
   sitekey:TURNSTILE_SITEKEY,
   action:"kuro_admin_gate",
   theme:"dark",
   retry:"never",
   callback:async token=>{
    if(settled||tokenPending)return;
    tokenPending=true;
    const retryButton=document.getElementById("ksgRetry");
    if(retryButton){retryButton.hidden=true;retryButton.disabled=false;}
    const messageNode=document.getElementById("ksgMessage");
    if(messageNode)messageNode.textContent="人間確認を検証しています。";
    try{
     const response=await fetch("/api/turnstile/verify",{
      method:"POST",
      headers:{"Content-Type":"application/json"},
      cache:"no-store",
      credentials:"same-origin",
      body:JSON.stringify({token})
     });
     const result=await response.json().catch(()=>null);
     if(!response.ok||result?.success!==true){
      const codes=Array.isArray(result?.errorCodes)?result.errorCodes.filter(Boolean):[];
      const code=[result?.code,...codes].filter(Boolean).join(":");
      const message=result?.message||"人間確認に失敗しました。";
      tokenPending=false;
      showHumanRetry(code?message+"（"+code+"）":message);
      return;
     }
     settle(null,result);
    }catch(error){
     tokenPending=false;
     showHumanRetry(error instanceof Error?error.message:"人間確認に失敗しました。接続を確認して再試行してください。");
    }
   },
   "expired-callback":()=>showHumanRetry("確認期限が切れました。再試行してください。"),
   "error-callback":code=>{
    showHumanRetry("Cloudflareの人間確認に失敗しました。再試行してください。"+(code?" ("+code+")":""));
    return true;
   }
  });
  turnstileState.widgetId=widgetId;
 }).catch(error=>settle(error instanceof Error?error:new Error("人間確認を開始できませんでした。")));
 return pending;
}
function verify(client,tool,options){
 if(turnstileState.verifyPromise)return turnstileState.verifyPromise;
 const current=runVerification(client,tool,options);
 turnstileState.verifyPromise=current.finally(()=>{turnstileState.verifyPromise=null;});
 return turnstileState.verifyPromise;
}
async function runVerification(client,tool,options){
 if(!client||!client.auth||typeof client.auth.getSession!=="function")throw new Error("セキュリティ検証を開始できません。");
 show("人間確認を完了してからアクセス権を検証します。","checking");
 try{
  await humanCheck();
  const {data:sessionData,error:sessionError}=await client.auth.getSession();
  if(sessionError)throw sessionError;
  const accessToken=sessionData.session?.access_token;
  if(!accessToken)throw new Error("ログイン状態を確認できません。再ログインしてください。");
  const response=await fetch("https://api.kurogame.cc.cd/api/kuro-d1/security-gate",{
   method:"POST",
   headers:{"Authorization":"Bearer "+accessToken,"Content-Type":"application/json","Accept":"application/json"},
   credentials:"same-origin",
   cache:"no-store",
   body:JSON.stringify({action:"check",tool:tool})
  });
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(data?.message||data?.error||"Cloudflare Security Gateとの通信に失敗しました。");
  if(!data||data.allowed!==true){
   const message=data?.message||"安全性を確認できないため、アクセスを拒否しました。";
   {show(message,"deny");await new Promise(resolve=>setTimeout(resolve,900));hide();}
   throw new Error(message);
  }
  {show(data.message||"セキュリティ検証に合格しました。","ok");await new Promise(resolve=>setTimeout(resolve,280));hide();}
  return data;
 }catch(error){
  if(document.getElementById("kuroSecurityGateOverlay"))hide();
  throw error;
 }
}
window.KuroSecurityGate=Object.freeze({verify:verify});
})();