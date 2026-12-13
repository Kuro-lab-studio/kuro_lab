(function(){function unlock(){var tone=window.Tone;if(!tone||typeof tone.start!=="function")return;try{var promise=tone.start();if(promise&&typeof promise.then==="function")promise.then(function(){document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}).catch(function(){});else{document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}}catch(_){}}document.addEventListener("pointerdown",unlock,true);document.addEventListener("keydown",unlock,true);})();

(function(){function unlock(){var tone=window.Tone;if(!tone||typeof tone.start!=="function")return;try{var promise=tone.start();if(promise&&typeof promise.then==="function")promise.then(function(){document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}).catch(function(){});else{document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}}catch(_){}}document.addEventListener("pointerdown",unlock,true);document.addEventListener("keydown",unlock,true);})();

(function(){function unlock(){var tone=window.Tone;if(!tone||typeof tone.start!=="function")return;try{var promise=tone.start();if(promise&&typeof promise.then==="function")promise.then(function(){document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}).catch(function(){});else{document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}}catch(_){}}document.addEventListener("pointerdown",unlock,true);document.addEventListener("keydown",unlock,true);})();

(function(){
'use strict';
var SUITS=[
  {sym:'♠',name:'スペード',red:false},
  {sym:'♥',name:'ハート',red:true},
  {sym:'♦',name:'ダイヤ',red:true},
  {sym:'♣',name:'クラブ',red:false}
];
var RANKS=['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
var NAMES=['あなた','ハル','ミナ','ソウ'];
var CPU_POOL=['ハル','ミナ','ソウ','ユイ','レオ','ココ','ダイ','ミオ','リク','アン','ナナ','タクト','モモ','カズ','サクラ','ルカ','ヒナ','ケン','ノア','マル','テン','ポポ','コタ','ピノ','ツムギ','ヨル','ハナ','ジン'];
var CPU_COLS=['#ff8fb1','#4fd8c4','#ffb347','#a78bfa','#7dd3fc','#86efac','#fda4af','#fde047'];
var AVATAR=[null,{ch:'ハ',bg:'#ff8fb1'},{ch:'ミ',bg:'#4fd8c4'},{ch:'ソ',bg:'#ffb347'}];
var LEVELS={
  easy:{name:'かんたん',desc:'のんびり相手。ほぼランダムに出してきます。'},
  normal:{name:'ふつう',desc:'そこそこ手ごわい。つながる札を狙ってきます。'},
  hard:{name:'むずかしい',desc:'容赦なし。出したあとの手札まで読んできます。'}
};
var MAX_PASS=3;
var FLY_FULL=360,FLY_SIMPLE=240;
var FLY_MS=RM_INIT();
function RM_INIT(){try{return window.matchMedia('(prefers-reduced-motion: reduce)').matches?FLY_SIMPLE:FLY_FULL;}catch(e){return FLY_FULL;}}
var RM=false;
try{RM=window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){}
var G=null,token=0,timer=null,level='normal',pendingFly=null,soundOn=true,fast=false;
var stats={easy:{g:0,w:0},normal:{g:0,w:0},hard:{g:0,w:0}};
var streak={cur:0,best:0};

try{
  var sv=localStorage.getItem('nanarabe-level');
  if(sv&&LEVELS[sv])level=sv;
  if(localStorage.getItem('nanarabe-sound')==='off')soundOn=false;
  if(localStorage.getItem('nanarabe-speed')==='fast')fast=true;
  var rs=JSON.parse(localStorage.getItem('nanarabe-streak')||'null');
  if(rs&&typeof rs.cur==='number'&&typeof rs.best==='number')streak=rs;
  var raw=localStorage.getItem('nanarabe-stats');
  if(raw){
    var o=JSON.parse(raw);
    ['easy','normal','hard'].forEach(function(k){
      if(o&&o[k]&&typeof o[k].g==='number'&&typeof o[k].w==='number')stats[k]=o[k];
    });
  }
}catch(e){}

function $(id){return document.getElementById(id);}
var fx=$('fx');
function cmp(a,b){return a.s-b.s||a.r-b.r;}
function label(c){return SUITS[c.s].sym+RANKS[c.r-1];}
function who(pi){return pi===0?'':NAMES[pi]+' ';}
function pick(a){return a[Math.floor(Math.random()*a.length)];}
function shuffle(a){
  for(var i=a.length-1;i>0;i--){
    var j=Math.floor(Math.random()*(i+1));
    var t=a[i];a[i]=a[j];a[j]=t;
  }
  return a;
}
function saveStats(){try{localStorage.setItem('nanarabe-stats',JSON.stringify(stats));}catch(e){}}
function syncRec(){
  var s=stats[level];
  $('rec').textContent=s.g?LEVELS[level].name+'の せんせき：'+s.g+'戦 '+s.w+'勝':'';
}

/* ---------- sound ---------- */
var AC=null;
function audio(){
  if(!soundOn)return null;
  try{
    if(!AC){
      var C=window.AudioContext||window.webkitAudioContext;
      if(!C)return null;
      AC=new C();
    }
    if(AC.state==='suspended')AC.resume();
    return AC;
  }catch(e){return null;}
}
function beep(f,t,d,type,v,slide){
  var a=audio();
  if(!a)return;
  try{
    var o=a.createOscillator(),g=a.createGain();
    var t0=a.currentTime+t;
    o.type=type||'square';
    o.frequency.setValueAtTime(f,t0);
    if(slide)o.frequency.exponentialRampToValueAtTime(slide,t0+d);
    g.gain.setValueAtTime(0.0001,t0);
    g.gain.exponentialRampToValueAtTime(v||0.1,t0+0.01);
    g.gain.exponentialRampToValueAtTime(0.0001,t0+d);
    o.connect(g);g.connect(a.destination);
    o.start(t0);o.stop(t0+d+0.03);
  }catch(e){}
}
function seq(freqs,step,dur,type,v,o){
  freqs.forEach(function(f,i){beep(f,(o||0)+i*step,dur,type,v);});
}
var SFX={
  /* marimba-like plucks: soft sine body + short bright overtone */
  tick:function(o){beep(880,o,.07,'sine',.07);beep(1760,o,.04,'sine',.03);},
  whoosh:function(o){beep(500,o,.2,'sine',.035,1800);beep(900,o+.02,.16,'triangle',.02,2400);},
  place:function(o){beep(262,o,.22,'sine',.14,230);beep(784,o,.14,'triangle',.07);beep(1568,o+.01,.08,'sine',.04);},
  cpu:function(o){beep(392,o,.18,'sine',.1,350);beep(988,o,.1,'triangle',.05);},
  turn:function(o){beep(1047,o,.12,'sine',.07);beep(1319,o+.1,.18,'sine',.07);},
  nope:function(o){beep(196,o,.09,'triangle',.08,150);beep(185,o+.07,.12,'triangle',.08,130);},
  pass:function(o){beep(330,o,.2,'triangle',.07,260);beep(247,o+.14,.26,'triangle',.07,190);},
  bust:function(o){beep(311,o,.18,'triangle',.1,200);beep(233,o+.16,.2,'triangle',.1,150);beep(165,o+.34,.5,'sine',.12,90);},
  done:function(o){seq([659,880,1047,1319],.07,.18,'sine',.09,o);seq([1319],.07,.18,'triangle',.03,o+.21);},
  win:function(o){seq([523,659,784,1047,784,1047,1319,1568],.1,.26,'sine',.09,o);seq([262,330,392,523],.2,.4,'triangle',.05,o);},
  lose:function(o){seq([440,392,330,294],.18,.3,'sine',.1,o);},
  start:function(o){seq([523,659,784],.06,.16,'sine',.09,o);beep(1047,o+.2,.3,'sine',.07);}
};
function sfx(n,o){if(SFX[n])SFX[n](o||0);}
function syncSpeed(){$('spd').textContent=(G&&G.online)?'オンライン':'CPU '+(fast?'はやい':'ふつう');}
function syncSound(){
  var bs=document.querySelectorAll('.snd');
  for(var i=0;i<bs.length;i++)bs[i].textContent=soundOn?'音 ON':'音 OFF';
}

/* ---------- effects ---------- */
function removeLater(el,ms){setTimeout(function(){el.remove();},ms);}

function callout(text,kind,ms){
  var old=fx.querySelectorAll('.callout');
  for(var i=0;i<old.length;i++)old[i].remove();
  var d=document.createElement('div');
  d.className='callout k-'+(kind||'info');
  d.textContent=text;
  fx.appendChild(d);
  var T=ms||1100;
  if(!d.animate){removeLater(d,T);return;}
  var frames;
  if(RM){
    frames=[{opacity:0},{opacity:1,offset:.2},{opacity:1,offset:.8},{opacity:0}];
  }else{
    frames=[
      {transform:'translate(-50%,-50%) scale(2.6) rotate(-12deg)',opacity:0},
      {transform:'translate(-50%,-50%) scale(.92) rotate(-4deg)',opacity:1,offset:.16},
      {transform:'translate(-50%,-50%) scale(1) rotate(-4deg)',opacity:1,offset:.24},
      {transform:'translate(-50%,-50%) scale(1) rotate(-4deg)',opacity:1,offset:.78},
      {transform:'translate(-50%,-72%) scale(1) rotate(-4deg)',opacity:0}
    ];
  }
  var a=d.animate(frames,{duration:T,easing:'ease-out',fill:'forwards'});
  a.onfinish=function(){d.remove();};
}

function confetti(n,xs){
  if(RM)return;
  var W=window.innerWidth,H=window.innerHeight;
  var cv=document.createElement('canvas');
  cv.width=W;cv.height=H;
  cv.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%';
  fx.appendChild(cv);
  var ctx=cv.getContext('2d');
  var cols=['#ffcc33','#e2371f','#3ddc97','#fff6e0','#ff8fb1','#4fd8c4'];
  var ps=[];
  xs.forEach(function(xf){
    for(var i=0;i<n;i++){
      var ang=-Math.PI/2+(Math.random()-.5)*1.6;
      var sp=9+Math.random()*10;
      ps.push({
        x:W*xf,y:H*.55,vx:Math.cos(ang)*sp,vy:Math.sin(ang)*sp,
        w:6+Math.random()*6,h:4+Math.random()*7,r:Math.random()*6.28,vr:(Math.random()-.5)*.45,
        c:cols[Math.floor(Math.random()*cols.length)]
      });
    }
  });
  var t0=performance.now();
  function step(t){
    ctx.clearRect(0,0,W,H);
    var alive=false;
    ps.forEach(function(p){
      p.vy+=.35;p.vx*=.99;p.x+=p.vx;p.y+=p.vy;p.r+=p.vr;
      if(p.y<H+20)alive=true;
      ctx.save();
      ctx.translate(p.x,p.y);ctx.rotate(p.r);
      ctx.fillStyle=p.c;ctx.fillRect(-p.w/2,-p.h/2,p.w,p.h);
      ctx.restore();
    });
    if(alive&&t-t0<4500)requestAnimationFrame(step);
    else cv.remove();
  }
  requestAnimationFrame(step);
}

function kick(el,cls,ms){
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(function(){el.classList.remove(cls);},ms);
}
function shake(){kick($('board'),'shake',500);}

function sparks(cx,cy,n){
  var cols=['#ffcc33','#fff6e0','#e2371f','#3ddc97'];
  for(var i=0;i<n;i++){
    (function(i){
      var d=document.createElement('div');
      d.className='spark';
      d.style.background=cols[i%cols.length];
      d.style.left=cx+'px';d.style.top=cy+'px';
      fx.appendChild(d);
      var ang=Math.random()*6.283,dist=28+Math.random()*46;
      var dx=Math.cos(ang)*dist,dy=Math.sin(ang)*dist;
      var dur=450+Math.random()*250;
      if(!d.animate){removeLater(d,dur);return;}
      var a=d.animate([
        {transform:'translate(-50%,-50%) rotate(0deg) scale(1)',opacity:1},
        {transform:'translate(calc(-50% + '+dx+'px),calc(-50% + '+dy+'px)) rotate('+Math.round(Math.random()*360)+'deg) scale(.3)',opacity:0}
      ],{duration:dur,easing:'ease-out',fill:'forwards'});
      a.onfinish=function(){d.remove();};
    })(i);
  }
}

function shock(cx,cy){
  var d=document.createElement('div');
  d.className='shock';
  d.style.left=cx+'px';d.style.top=cy+'px';
  fx.appendChild(d);
  if(!d.animate){removeLater(d,480);return;}
  var a=d.animate([
    {transform:'translate(-50%,-50%) scale(.4)',opacity:.9},
    {transform:'translate(-50%,-50%) scale(4.5)',opacity:0}
  ],{duration:480,easing:'ease-out',fill:'forwards'});
  a.onfinish=function(){d.remove();};
}

function floatText(x,y,text){
  var d=document.createElement('div');
  d.className='ftext';
  d.textContent=text;
  d.style.left=x+'px';d.style.top=y+'px';
  fx.appendChild(d);
  if(!d.animate){removeLater(d,1100);return;}
  var a=d.animate([
    {transform:'translate(-50%,-50%) scale(.4)',opacity:0},
    {transform:'translate(-50%,-80%) scale(1.2)',opacity:1,offset:.2},
    {transform:'translate(-50%,-130%) scale(1)',opacity:1,offset:.7},
    {transform:'translate(-50%,-190%) scale(1)',opacity:0}
  ],{duration:1100,easing:'ease-out',fill:'forwards'});
  a.onfinish=function(){d.remove();};
}

function trail(tf,bw,bh){
  var d=document.createElement('div');
  d.className='gtrail';
  d.style.width=bw+'px';d.style.height=bh+'px';
  d.style.transform=tf;
  fx.appendChild(d);
  if(!d.animate){removeLater(d,320);return;}
  var a=d.animate([{opacity:.5},{opacity:0}],{duration:320,fill:'forwards'});
  a.onfinish=function(){d.remove();};
}

function land(fc,texts,human){
  var cell=document.querySelector('[data-cell="'+fc.s+'-'+fc.r+'"]');
  if(!cell)return;
  var r=cell.getBoundingClientRect();
  var cx=r.left+r.width/2,cy=r.top+r.height/2;
  cell.style.opacity='';
  if(!RM){
    shock(cx,cy);
    sparks(cx,cy,12);
    kick($('board'),'thump',260);
  }
  texts.forEach(function(t,i){floatText(cx,cy-16-i*24,t);});
  try{if(human&&navigator.vibrate)navigator.vibrate(12);}catch(e){}
}

function runFly(){
  var f=pendingFly;
  pendingFly=null;
  var texts=G.landTexts||[];
  G.landTexts=[];
  var fc=G.fresh;
  if(!fc||!f||!f.from)return;
  var cell=document.querySelector('[data-cell="'+fc.s+'-'+fc.r+'"]');
  if(!cell)return;
  var to=cell.getBoundingClientRect(),fr=f.from;
  var S=SUITS[fc.s],rk=RANKS[fc.r-1];
  var bw=f.cpu?46:fr.width,bh=f.cpu?64:fr.height;
  var g=document.createElement('div');
  g.className='gcard'+(S.red?' red':'');
  g.style.width=bw+'px';g.style.height=bh+'px';
  g.innerHTML='<span class="rk">'+rk+'</span><span class="st">'+S.sym+'</span><span class="big">'+S.sym+'</span>';
  fx.appendChild(g);
  var sx=fr.left+fr.width/2,sy=fr.top+fr.height/2;
  var ex=to.left+to.width/2,ey=to.top+to.height/2;
  var dist=Math.hypot(ex-sx,ey-sy);
  var cx=(sx+ex)/2+(sx<ex?-24:24),cy=Math.min(sy,ey)-70-dist*.12;
  var endS=(to.width/bw)*1.15;
  var spin=RM?0:(f.cpu?-540:-16);
  var t0=performance.now(),last=0;
  function step(now){
    var t=Math.min(1,(now-t0)/FLY_MS);
    var e=t*t*(3-2*t);
    var u=1-e;
    var x=u*u*sx+2*u*e*cx+e*e*ex;
    var y=u*u*sy+2*u*e*cy+e*e*ey;
    var s=1+(endS-1)*e+(RM?.12:.35)*Math.sin(Math.PI*t);
    var rot=spin*(1-e);
    var tf='translate('+x.toFixed(1)+'px,'+y.toFixed(1)+'px) translate(-50%,-50%) scale('+s.toFixed(3)+') rotate('+rot.toFixed(1)+'deg)';
    g.style.transform=tf;
    if(!RM&&t<1&&now-last>32){last=now;trail(tf,bw,bh);}
    if(t<1){requestAnimationFrame(step);}
    else{g.remove();land(fc,texts,!!f.human);}
  }
  requestAnimationFrame(step);
}


/* ---------- online hub (appearance only) ----------
   Online.* is the seam for a real backend: replace the bodies with fetch/WebSocket calls
   and keep the return shapes. Everything here currently returns sample data. */
var NET_NAMES=['ことり','タクミ','ユウ','リン','ハヤト','ソラ','ミオ','カイ','ナナ','レン','アオイ','ダイチ'];
var NET_COLS=['#ff8fb1','#4fd8c4','#ffb347','#a78bfa','#7dd3fc','#86efac'];

var SEVENS_GAME_ID='4ccccb72-d5db-4098-a7d4-1c28a0755e7b';
var SEVENS_API_URL='https://cprvpphlfpmiegjiutjn.supabase.co';
var SEVENS_API_KEY='sb_publishable_BYPUfB0lrh26Jv8_6ZQnpQ_wfAKOVyn';
var SEVENS_REQUEST_SEQ=0,SEVENS_USER_ID=null,SEVENS_LAST_SESSION=null,SEVENS_EXIT_CLEANUP_SENT=false;
var SEVENS_ROOM=null,SEVENS_ROOM_MODE='',SEVENS_ROOM_MEMBERS=[],SEVENS_ROOM_VOTES=[];
var SEVENS_ROOM_TIMER=null,SEVENS_GAME_TIMER=null,SEVENS_QUEUE_TIMER=null;
var SEVENS_ROOM_BUSY=false,SEVENS_GAME_BUSY=false,SEVENS_QUEUE_BUSY=false,SEVENS_ROOM_VOTE_BUSY=false;
var SEVENS_ROOM_AFTER_ID=null;

function sevensParentSession(){
  if(window.parent===window)return Promise.reject(new Error('KUROGAMESのゲーム画面から起動してください。'));
  var requestId='kuro-online-'+Date.now().toString(36)+'-'+(++SEVENS_REQUEST_SEQ);
  return new Promise(function(resolve,reject){
    var settled=false;
    var timer=setTimeout(function(){
      if(settled)return;settled=true;window.removeEventListener('message',onMessage);
      reject(new Error('KUROアカウントの認証応答がタイムアウトしました。'));
    },12000);
    function onMessage(event){
      if(event.source!==window.parent||!event.data||event.data.requestId!==requestId)return;
      if(event.data.type==='kuro-online-auth-error'){
        if(settled)return;settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);
        reject(new Error(event.data.message||'KUROGAMES認証に失敗しました。'));return;
      }
      if(event.data.type!=='kuro-online-auth')return;
      if(settled)return;settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);
      resolve({
        accessToken:event.data.access_token||null,
        user:event.data.user||null,
        useCloudflareProxy:event.data.useCloudflareProxy===true
      });
    }
    window.addEventListener('message',onMessage);
    window.parent.postMessage({type:'kuro-online-auth-request',requestId:requestId,gameId:SEVENS_GAME_ID},'*');
  });
}
function sevensEncodeBase64(value){
  var bytes=new TextEncoder().encode(value),binary='';
  for(var i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
  return btoa(binary);
}
function sevensDecodeBase64(value){
  var binary=atob(value),bytes=new Uint8Array(binary.length);
  for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function sevensCloudflareRequest(path,headers,bodyText){
  var requestId='kuro-online-proxy-'+Date.now().toString(36)+'-'+(++SEVENS_REQUEST_SEQ);
  return new Promise(function(resolve,reject){
    var done=false;
    var timer=setTimeout(function(){
      if(done)return;done=true;window.removeEventListener('message',onMessage);
      reject(new Error('KUROGAMES Cloudflare中継がタイムアウトしました。'));
    },30000);
    function onMessage(event){
      if(event.source!==window.parent||!event.data||event.data.requestId!==requestId||event.data.type!=='kuro-online-proxy-response')return;
      if(done)return;done=true;clearTimeout(timer);window.removeEventListener('message',onMessage);
      if(event.data.error){reject(new Error(event.data.error));return;}
      var response=event.data.response||{};
      var text='';
      try{text=response.bodyBase64?sevensDecodeBase64(response.bodyBase64):'';}
      catch(error){reject(new Error('KUROGAMES中継応答を読み取れませんでした。'));return;}
      resolve({status:Number(response.status)||502,text:text});
    }
    window.addEventListener('message',onMessage);
    window.parent.postMessage({
      type:'kuro-online-proxy-request',requestId:requestId,
      path:path,method:'POST',headers:headers,bodyBase64:sevensEncodeBase64(bodyText)
    },'*');
  });
}
async function sevensRequest(action,params){
  var session=await sevensParentSession();
  SEVENS_LAST_SESSION=session;
  if(!session.accessToken){
    try{window.parent.postMessage({type:'kuro-online-login-required',gameId:SEVENS_GAME_ID,action:action},'*');}catch(_){}
    throw new Error('オンライン対戦にはKUROアカウントへのログインが必要です。');
  }
  SEVENS_USER_ID=session.user&&session.user.id||null;
  if(!SEVENS_USER_ID)throw new Error('KUROアカウントのユーザー情報を取得できませんでした。');
  var path='/functions/v1/kurogames-online';
  var headers={
    'Content-Type':'application/json',
    'apikey':SEVENS_API_KEY,
    'Authorization':'Bearer '+session.accessToken
  };
  var body=JSON.stringify(Object.assign({action:action,gameId:SEVENS_GAME_ID},params||{}));
  var response;
  if(session.useCloudflareProxy){
    response=await sevensCloudflareRequest(path,headers,body);
  }else{
    var fetched=await fetch(SEVENS_API_URL+path,{method:'POST',headers:headers,body:body});
    response={status:fetched.status,text:await fetched.text()};
  }
  var data;
  try{data=JSON.parse(response.text);}
  catch(_){throw new Error('KUROGAMES ONLINEから正しい応答を受け取れませんでした。');}
  if(response.status<200||response.status>=300||data.error)throw new Error(data.error||'オンライン通信に失敗しました。');
  return data;
}
function sevensCleanupRoomOnPageHide(event){
  if(event&&event.persisted)return;
  if(SEVENS_EXIT_CLEANUP_SENT)return;
  var activeRoom=SEVENS_ROOM,session=SEVENS_LAST_SESSION;
  if(!activeRoom||!activeRoom.id||!session||!session.accessToken||!SEVENS_USER_ID)return;
  SEVENS_EXIT_CLEANUP_SENT=true;
  var path='/functions/v1/kurogames-online';
  var headers={'Content-Type':'application/json','apikey':SEVENS_API_KEY,'Authorization':'Bearer '+session.accessToken};
  var body=JSON.stringify({action:'room_leave',gameId:SEVENS_GAME_ID,roomId:activeRoom.id});
  if(session.useCloudflareProxy){
    try{
      window.parent.postMessage({
        type:'kuro-online-proxy-request',
        requestId:'kuro-online-exit-'+Date.now().toString(36)+'-'+(++SEVENS_REQUEST_SEQ),
        path:path,method:'POST',headers:headers,bodyBase64:sevensEncodeBase64(body)
      },'*');
    }catch(e){}
  }else{
    try{
      fetch(SEVENS_API_URL+path,{method:'POST',headers:headers,body:body,keepalive:true}).catch(function(){});
    }catch(e){}
  }
}
window.addEventListener('pagehide',sevensCleanupRoomOnPageHide);

function sevensStopRoomPolling(){
  if(SEVENS_ROOM_TIMER){clearInterval(SEVENS_ROOM_TIMER);SEVENS_ROOM_TIMER=null;}
  SEVENS_ROOM_BUSY=false;
}
function sevensStopGamePolling(){
  if(SEVENS_GAME_TIMER){clearInterval(SEVENS_GAME_TIMER);SEVENS_GAME_TIMER=null;}
  SEVENS_GAME_BUSY=false;
}
function sevensEscapeHtml(value){
  return String(value==null?'':value).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function sevensMyRoomVote(){
  return SEVENS_ROOM_VOTES.find(function(v){return v.userId===SEVENS_USER_ID;})||{ready:false,start:false};
}
function sevensUpdateRoomMembers(members,votes){
  SEVENS_ROOM_MEMBERS=(members||[]).slice();
  if(Array.isArray(votes))SEVENS_ROOM_VOTES=votes.slice();
  var names=['あなた',null,null,null];
  SEVENS_ROOM_MEMBERS.forEach(function(member){
    var isMe=member.userId===SEVENS_USER_ID;
    var name=isMe?'あなた':(member.user&&(member.user.display_name||member.user.username))||'プレイヤー';
    if(isMe)names[0]='あなた';
    else{
      var slot=1;
      while(slot<4&&names[slot])slot++;
      if(slot<4)names[slot]=sevensEscapeHtml(name);
    }
  });
  var count=SEVENS_ROOM_MEMBERS.length;
  var myVote=sevensMyRoomVote();
  var readyCount=SEVENS_ROOM_VOTES.filter(function(v){return v.ready===true;}).length;
  var startCount=SEVENS_ROOM_VOTES.filter(function(v){return v.start===true;}).length;
  var progress='準備OK '+readyCount+'/'+count+'人・開始 '+startCount+'/'+count+'人';

  if(SEVENS_ROOM_MODE==='match'&&typeof M!=='undefined'){
    M.names=names;
    M.isHost=!!(SEVENS_ROOM&&SEVENS_ROOM.host_user_id===SEVENS_USER_ID);
    if(M.state==='found')renderMatch();
  }
  if(SEVENS_ROOM_MODE==='friend'&&$('rmade')&&!$('rmade').hidden){
    $('rslots').innerHTML=slotsHtml(SEVENS_ROOM_MEMBERS,SEVENS_ROOM_VOTES);
    $('rmsg').textContent=count+'/4人が参加中。'+(count<2?'準備OKを押して、他のプレイヤーを待てます。':progress+'。全員が両方押すと開始します。');
    $('rready').hidden=count<1;
    $('rready').disabled=count<1||myVote.ready||SEVENS_ROOM_VOTE_BUSY;
    $('rready').textContent=myVote.ready?'準備OK済み':'準備OK';
    $('rgo').hidden=count<2;
    $('rgo').disabled=count<2||!myVote.ready||myVote.start||SEVENS_ROOM_VOTE_BUSY;
    $('rgo').textContent=myVote.start?'開始済み':'開始';
    $('rleave').hidden=false;
  }
}
function sevensSetRoom(room,members,mode){
  SEVENS_ROOM=room;SEVENS_ROOM_MODE=mode||'friend';SEVENS_ROOM_AFTER_ID=null;SEVENS_ROOM_VOTES=[];
  sevensStopRoomPolling();
  sevensUpdateRoomMembers(members||[],[]);
  sevensPollRoom();
  SEVENS_ROOM_TIMER=setInterval(sevensPollRoom,2800);
}
async function sevensPollRoom(){
  if(!SEVENS_ROOM||SEVENS_ROOM_BUSY||SEVENS_ROOM_VOTE_BUSY||G&&G.online)return;
  SEVENS_ROOM_BUSY=true;
  try{
    var result=await sevensRequest('room_poll',{roomId:SEVENS_ROOM.id,afterId:SEVENS_ROOM_AFTER_ID});
    if(SEVENS_ROOM_AFTER_ID===null&&result.cursor!==undefined)SEVENS_ROOM_AFTER_ID=Number(result.cursor)||0;
    (result.messages||[]).forEach(function(message){
      var id=Number(message.id);if(Number.isSafeInteger(id))SEVENS_ROOM_AFTER_ID=Math.max(SEVENS_ROOM_AFTER_ID||0,id);
    });
    sevensUpdateRoomMembers(result.members||[],result.votes||[]);
    if(result.roomStatus==='playing'&&!(G&&G.online)){
      var activeRoom=SEVENS_ROOM;
      try{
        var snapshot=await sevensRequest('sevens_game_state',{roomId:activeRoom.id});
        sevensEnterGame(snapshot,activeRoom);
      }catch(error){
        if(String(error.message||'').indexOf('まだ開始')<0&&String(error.message||'').indexOf('GAME_NOT_STARTED')<0)console.warn('七並べ開始状態の取得失敗:',error);
      }
    }else if(result.roomStatus==='closed'&&!(G&&G.online)){
      sevensStopRoomPolling();
      if(SEVENS_ROOM_MODE==='friend'){
        $('rmsg').textContent='このルームは終了しました。新しいルームを作成するか、コードで参加してください。';
        $('rmade').hidden=true;
      }else if(M.state==='found'){
        M.state='idle';M.room=null;M.names=['あなた',null,null,null];M.isHost=false;M.sec=0;
        SEVENS_ROOM=null;SEVENS_ROOM_MEMBERS=[];SEVENS_ROOM_VOTES=[];
        renderMatch();
        $('mstat').textContent='相手が退出したためマッチングを終了しました。「相手をさがす」から再マッチできます。';
      }
    }
  }catch(error){console.warn('七並べルーム同期:',error);}
  finally{SEVENS_ROOM_BUSY=false;}
}
function sevensApplySnapshot(snapshot){
  var pub=snapshot.publicState||{};
  var source=(pub.players||[]).slice();
  var self=SEVENS_USER_ID;
  var ordered=source.filter(function(p){return p.userId===self;}).concat(source.filter(function(p){return p.userId!==self;}));
  var indexes={};
  ordered.forEach(function(p,i){indexes[p.userId]=i;});
  var players=ordered.map(function(p,i){
    var count=Math.max(0,Number(p.cardCount)||0);
    var hand=p.userId===self?(snapshot.hand||[]).map(function(c){return {s:Number(c.s),r:Number(c.r)};}):
      Array.from({length:count},function(_,k){return {s:9,r:k};});
    return {
      userId:p.userId,name:p.userId===self?'あなた':(p.displayName||'プレイヤー'),
      hand:hand,passes:Number(p.passes)||0,status:p.status||'playing',
      streak:Number(p.streak)||0,played:Number(p.played)||0
    };
  });
  function mapIds(ids){return (ids||[]).map(function(id){return indexes[id];}).filter(function(i){return Number.isInteger(i);});}
  var board=(pub.board||[]).map(function(row){return (row||[]).map(function(cell){return cell===true;});});
  var previous=G&&G.online?G:null;
  G={
    players:players,board:board,
    current:Object.prototype.hasOwnProperty.call(indexes,pub.currentUserId)?indexes[pub.currentUserId]:0,
    finish:mapIds(pub.finishUserIds),bust:mapIds(pub.bustUserIds),
    ranking:mapIds(pub.rankingUserIds),
    over:pub.over===true||pub.phase==='finished',
    last:pub.last||null,fresh:pub.fresh||null,
    bump:Object.prototype.hasOwnProperty.call(indexes,pub.bump)?indexes[pub.bump]:null,
    react:null,landTexts:[],counted:true,intro:false,dealing:false,
    msg:pub.msg||'オンライン対戦中',online:true,syncing:false,
    onlineVersion:Number(snapshot.version)||0,
    onlineResultShown:!!(previous&&previous.onlineResultShown),
    roomId:SEVENS_ROOM&&SEVENS_ROOM.id||null
  };
  $('lvchip').textContent='オンライン';
  $('newgame').textContent='退出する';
  syncSpeed();
}
function sevensApplyDelta(packet){
  if(!G||!G.online||!packet||!packet.delta)return false;
  var delta=packet.delta;
  var nextVersion=Number(packet.version||delta.version)||0;
  var oldVersion=Number(G.onlineVersion)||0;
  if(nextVersion!==oldVersion+1)return false;
  var indexes={};
  G.players.forEach(function(p,i){indexes[p.userId]=i;});
  var playerIndex=indexes[delta.actorUserId];
  if(!Number.isInteger(playerIndex))return false;

  (delta.boardChanges||[]).forEach(function(change){
    var s=Number(change.s),r=Number(change.r);
    if(G.board[s]&&r>=0&&r<G.board[s].length)G.board[s][r]=change.value===true;
  });

  var source=delta.player||{};
  var player=G.players[playerIndex];
  player.passes=Number(source.passes)||0;
  player.streak=Number(source.streak)||0;
  player.played=Number(source.played)||0;
  player.status=source.status||player.status;
  var cardCount=Math.max(0,Number(source.cardCount)||0);
  if(playerIndex===0){
    if(delta.clearHand)player.hand=[];
    else if(delta.action==='play'&&delta.card){
      player.hand=player.hand.filter(function(c){
        return !(c.s===Number(delta.card.s)&&c.r===Number(delta.card.r));
      });
    }
  }else{
    player.hand=Array.from({length:cardCount},function(_,i){return {s:9,r:i};});
  }

  function mapIds(ids){
    return (ids||[]).map(function(id){return indexes[id];}).filter(function(i){return Number.isInteger(i);});
  }
  G.finish=mapIds(delta.finishUserIds);
  G.bust=mapIds(delta.bustUserIds);
  G.ranking=mapIds(delta.rankingUserIds);
  if(delta.currentUserId&&Object.prototype.hasOwnProperty.call(indexes,delta.currentUserId)){
    G.current=indexes[delta.currentUserId];
  }
  G.bump=delta.bump&&Object.prototype.hasOwnProperty.call(indexes,delta.bump)?indexes[delta.bump]:null;
  G.last=delta.last||null;
  G.fresh=delta.fresh||null;
  G.over=delta.over===true||delta.phase==='finished';
  G.msg=delta.msg||'オンライン対戦中';
  G.onlineVersion=nextVersion;
  G.syncing=false;
  return true;
}

async function sevensPollGame(){
  if(!G||!G.online||G.syncing||SEVENS_GAME_BUSY||!SEVENS_ROOM)return;
  SEVENS_GAME_BUSY=true;
  try{
    var snapshot=await sevensRequest('sevens_game_state',{
      roomId:SEVENS_ROOM.id,sinceVersion:Number(G.onlineVersion)||0
    });
    var oldVersion=Number(G.onlineVersion)||0,wasOver=G.over;
    if(snapshot.unchanged===true)return;
    if(Number(snapshot.version)>oldVersion){
      if(snapshot.delta){
        if(!sevensApplyDelta(snapshot)){
          var full=await sevensRequest('sevens_game_state',{roomId:SEVENS_ROOM.id});
          if(full.publicState)sevensApplySnapshot(full);
        }
      }else if(snapshot.publicState){
        sevensApplySnapshot(snapshot);
      }
      render();
      if(!wasOver&&G.over)onOver();
    }
  }catch(error){console.warn('七並べ対戦同期:',error);}
  finally{SEVENS_GAME_BUSY=false;}
}
function sevensEnterGame(snapshot,room){
  sevensStopRoomPolling();sevensStopGamePolling();
  SEVENS_ROOM=room||SEVENS_ROOM;
  if(!SEVENS_ROOM)return;
  token++;clearTimeout(timer);
  clearMatch();
  M.state='idle';M.names=['あなた',null,null,null];M.isHost=false;
  $('hub').hidden=true;$('home').hidden=true;$('game').hidden=false;
  $('home').classList.remove('leave');
  pendingFly=null;
  sevensApplySnapshot(snapshot);
  render();
  callout('オンライン対戦スタート!','done',1200);
  sfx('start');
  SEVENS_GAME_TIMER=setInterval(sevensPollGame,2300);
}
function sevensOptimisticAction(action,card){
  if(!G||G.current!==0)return false;
  var player=G.players[0];
  if(!player||player.status!=='playing')return false;

  if(action==='play'){
    if(!card||!canPlay(Number(card.s),Number(card.r))||
       !player.hand.some(function(c){return c.s===Number(card.s)&&c.r===Number(card.r);}))return false;
    player.hand=player.hand.filter(function(c){return !(c.s===Number(card.s)&&c.r===Number(card.r));});
    G.board[card.s][card.r]=true;
    G.last={s:Number(card.s),r:Number(card.r)};
    G.fresh={s:Number(card.s),r:Number(card.r)};
    G.bump=0;
    player.played++;
    player.streak++;
    G.msg='あなたが'+label(card)+'を出しました';
    if(player.hand.length===0){
      player.status='done';
      if(G.finish.indexOf(0)<0)G.finish.push(0);
    }
  }else if(action==='pass'){
    if(player.hand.some(function(c){return canPlay(c.s,c.r);}))return false;
    player.passes++;
    player.streak=0;
    G.fresh=null;
    G.bump=0;
    if(player.passes>MAX_PASS){
      player.hand.forEach(function(c){G.board[c.s][c.r]=true;});
      player.hand=[];
      player.status='bust';
      if(G.bust.indexOf(0)<0)G.bust.push(0);
      G.last=null;
      G.msg='あなたは4回目のパスで失格。手札が場に置かれました';
    }else{
      G.msg='あなたがパスしました（'+player.passes+'回目）';
    }
  }else return false;

  var active=[];
  G.players.forEach(function(p,i){if(p.status==='playing')active.push(i);});
  if(active.length<=1){
    G.over=true;
    G.ranking=G.finish.concat(active,G.bust.slice().reverse());
  }else{
    var next=G.current;
    do{next=(next+1)%G.players.length;}while(G.players[next].status!=='playing');
    G.current=next;
  }
  G.syncing=true;
  return true;
}

async function sevensSubmitAction(action,card){
  if(!G||!G.online||G.syncing||!SEVENS_ROOM)return;
  var rollback=JSON.parse(JSON.stringify(G));
  if(!sevensOptimisticAction(action,card)){
    callout('その操作はできません。','pass',1000);
    return;
  }
  render();
  try{
    var packet=await sevensRequest('sevens_game_action',{
      roomId:SEVENS_ROOM.id,gameAction:action,
      suit:action==='play'?Number(card.s):null,
      rank:action==='play'?Number(card.r):null
    });
    var wasOver=rollback.over;
    if(!sevensApplyDelta(packet)){
      var full=await sevensRequest('sevens_game_state',{roomId:SEVENS_ROOM.id});
      if(!full.publicState)throw new Error('差分を同期できませんでした。');
      sevensApplySnapshot(full);
    }
    render();
    if(!wasOver&&G.over)onOver();
  }catch(error){
    if(G&&G.online){
      G=rollback;
      G.syncing=false;
      G.msg=error.message||'操作を反映できませんでした。';
      render();
    }
    callout(error.message||'操作を反映できませんでした。','bust',1800);
    setTimeout(sevensPollGame,450);
  }
}
async function sevensSubmitRoomVote(vote){
  if(!SEVENS_ROOM||SEVENS_ROOM_VOTE_BUSY)return;
  var myVote=sevensMyRoomVote();
  if(vote==='start'&&!myVote.ready){
    callout('先に「準備OK」を押してください。','pass',1300);
    return;
  }
  var roomBefore=SEVENS_ROOM_VOTES.slice();
  var optimistic=Object.assign({},myVote);
  optimistic.userId=SEVENS_USER_ID;
  optimistic[vote]=true;
  SEVENS_ROOM_VOTES=roomBefore.filter(function(v){return v.userId!==SEVENS_USER_ID;});
  SEVENS_ROOM_VOTES.push(optimistic);
  sevensUpdateRoomMembers(SEVENS_ROOM_MEMBERS,SEVENS_ROOM_VOTES);
  callout(vote==='ready'?'準備OK！':'開始リクエスト送信中…','done',850);
  SEVENS_ROOM_VOTE_BUSY=true;
  var button=SEVENS_ROOM_MODE==='match'?(vote==='ready'?$('mready'):$('mgo')):(vote==='ready'?$('rready'):$('rgo'));
  if(button)button.disabled=true;
  try{
    var result=await sevensRequest('sevens_room_vote',{roomId:SEVENS_ROOM.id,vote:vote});
    if(result.started){
      var activeRoom=SEVENS_ROOM;
      var snapshot=await sevensRequest('sevens_game_state',{roomId:activeRoom.id});
      sevensEnterGame(snapshot,activeRoom);
    }else{
      callout(vote==='ready'?'準備OKを同期しました。':'開始を同期しました。全員の操作を待っています。','done',1100);
      sevensPollRoom();
    }
  }catch(error){
    SEVENS_ROOM_VOTES=roomBefore;
    sevensUpdateRoomMembers(SEVENS_ROOM_MEMBERS,roomBefore);
    if(button)button.disabled=false;
    callout(error.message||'通信失敗。状態を元に戻しました。','bust',1800);
  }finally{
    SEVENS_ROOM_VOTE_BUSY=false;
    if(SEVENS_ROOM&&!(G&&G.online))sevensUpdateRoomMembers(SEVENS_ROOM_MEMBERS,SEVENS_ROOM_VOTES);
  }
}
async function sevensStartRoomGame(){
  return sevensSubmitRoomVote('start');
}
async function sevensAcceptMatch(result){
  if(!result||result.status!=='matched'||!result.room)return;
  clearMatch();
  SEVENS_AI_MATCH_STARTED_AT=0;SEVENS_AI_MATCH_FALLBACK_PENDING=false;SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;
  M.state='found';M.room=result.room;M.isHost=result.room.host_user_id===SEVENS_USER_ID;
  M.sec=0;M.names=['あなた',null,null,null];
  sevensSetRoom(result.room,result.members||[],'match');
  renderMatch();
  sevensRequest('sevens_matchmaking_ack',{roomId:result.room.id}).catch(function(error){console.warn('七並べマッチング確認:',error);});
  callout(result.autoAi?'人間の相手が見つからなかったため、KURO AIとマッチしました!':(result.members||[]).length+'人の対戦相手がそろいました!','done',1500);
}
function sevensRequestAiOpponent(roomCode){
  var requestId='sevens-ai-auto-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,9);
  return new Promise(function(resolve,reject){
    var settled=false;
    var timer=setTimeout(function(){
      if(settled)return;settled=true;window.removeEventListener('message',onMessage);
      var error=new Error('KURO AI追加の応答がタイムアウトしました。');error.code='ai_request_timeout';reject(error);
    },18000);
    function onMessage(event){
      if(settled||event.source!==window.parent||!event.data||event.data.type!=='kuro-ai-opponent-response'||event.data.requestId!==requestId)return;
      settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);
      if(event.data.ok===true&&event.data.result&&event.data.result.ok===true){resolve(event.data);return;}
      var message=String(event.data.error||event.data.result&&event.data.result.error||'ai_join_failed');
      var error=new Error(message);error.code=message;reject(error);
    }
    window.addEventListener('message',onMessage);
    window.parent.postMessage({
      type:'kuro-ai-opponent-request',requestId:requestId,
      gameId:SEVENS_GAME_ID,roomCode:String(roomCode||'').toUpperCase(),difficulty:'normal'
    },'*');
  });
}
function sevensPreserveHumanReservation(){
  var requestId='sevens-matchmaking-preserve-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,9);
  return new Promise(function(resolve,reject){
    var settled=false;
    var timer=setTimeout(function(){
      if(settled)return;settled=true;window.removeEventListener('message',onMessage);
      var error=new Error('人間マッチの予約状態を確認できませんでした。');error.code='matchmaking_preserve_timeout';reject(error);
    },12000);
    function onMessage(event){
      if(settled||event.source!==window.parent||!event.data||event.data.type!=='kuro-sevens-matchmaking-cancel-response'||event.data.requestId!==requestId)return;
      settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);
      if(event.data.ok===true&&event.data.result){resolve(event.data.result);return;}
      var message=String(event.data.error||event.data.result&&event.data.result.error||'matchmaking_preserve_failed');
      var error=new Error(message);error.code=message;reject(error);
    }
    window.addEventListener('message',onMessage);
    window.parent.postMessage({
      type:'kuro-sevens-matchmaking-cancel-request',
      requestId:requestId,
      gameId:SEVENS_GAME_ID,
      preserveMatched:true
    },'*');
  });
}
async function sevensTryAiFallback(){
  // AI fallback matchmaking is disabled; leave the human matchmaking queue untouched.
  SEVENS_AI_MATCH_FALLBACK_BLOCKED=true;
  return;
  if(M.state!=='search'||SEVENS_AI_MATCH_FALLBACK_PENDING||SEVENS_AI_MATCH_FALLBACK_BLOCKED)return;
  if(!SEVENS_AI_MATCH_STARTED_AT)SEVENS_AI_MATCH_STARTED_AT=Date.now();
  if(Date.now()-SEVENS_AI_MATCH_STARTED_AT<SEVENS_AI_MATCH_WAIT_MS)return;
  SEVENS_AI_MATCH_FALLBACK_PENDING=true;
  var created=null;
  try{
    // Preserve a human reservation if another player matched at the timeout boundary.
    var cancelled=await sevensPreserveHumanReservation();
    if(cancelled&&cancelled.status==='matched'){
      var human=await sevensRequest('sevens_matchmaking_status');
      if(human&&human.status==='matched'){await sevensAcceptMatch(human);return;}
    }
    created=await sevensRequest('room_create',{maxPlayers:4});
    if(!created||!created.room||!created.room.id||!created.room.room_code)throw new Error('AI対戦ルームを作成できませんでした。');
    var aiReply=await sevensRequestAiOpponent(created.room.room_code);
    var aiResult=aiReply&&aiReply.result||{};
    var members=Array.isArray(aiResult.members)?aiResult.members:(Array.isArray(created.members)?created.members:[]);
    var aiId='00000000-0000-4000-8000-0000000000a1';
    if(!members.some(function(member){return member&&member.userId===aiId;})){
      members.push({userId:aiId,joinedAt:new Date().toISOString(),user:{kuroId:null,username:'KURO AI',display_name:'KURO AI',avatar_url:null,cosmetics:{},isGuest:false}});
    }
    await sevensAcceptMatch({status:'matched',room:aiResult.room||created.room,members:members,autoAi:true});
  }catch(error){
    console.warn('七並べの自動AIマッチング:',error);
    if(created&&created.room&&created.room.id){
      try{await sevensRequest('room_disband',{roomId:created.room.id});}
      catch(cleanupError){console.warn('七並べAIルームの後片付け:',cleanupError);}
    }
    // Continue human matchmaking when the production AI gate is off or the AI service is unavailable.
    SEVENS_AI_MATCH_FALLBACK_BLOCKED=true;
    try{
      var requeued=await sevensRequest('sevens_matchmaking_join');
      if(requeued&&requeued.status==='matched'){await sevensAcceptMatch(requeued);return;}
      $('mstat').textContent='AIとの自動マッチングは利用できないため、人間の対戦相手を引き続き探しています。';
    }catch(queueError){console.warn('七並べ人間マッチング再開:',queueError);}
  }finally{SEVENS_AI_MATCH_FALLBACK_PENDING=false;}
}
async function sevensPollMatch(){
  if(M.state!=='search'||SEVENS_QUEUE_BUSY)return;
  SEVENS_QUEUE_BUSY=true;
  try{
    var result=await sevensRequest('sevens_matchmaking_status');
    if(result.status==='matched')await sevensAcceptMatch(result);
    else if(result.status==='cancelled'){
      clearMatch();M.state='idle';M.names=['あなた',null,null,null];renderMatch();
      SEVENS_AI_MATCH_STARTED_AT=0;SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;
      $('mstat').textContent='マッチングが終了しました。もう一度お試しください。';
    }else if(result.status==='waiting'&&!SEVENS_AI_MATCH_FALLBACK_BLOCKED){
      await sevensTryAiFallback();
    }
  }catch(error){console.warn('七並べマッチング状態:',error);}
  finally{SEVENS_QUEUE_BUSY=false;}
}
function sevensExitRoom(){
  sevensStopRoomPolling();sevensStopGamePolling();
  if(SEVENS_QUEUE_TIMER){clearInterval(SEVENS_QUEUE_TIMER);SEVENS_QUEUE_TIMER=null;}
  var jobs=[];
  if(typeof M!=='undefined'&&M.state==='search'){
    jobs.push(sevensRequest('sevens_matchmaking_cancel').catch(function(){}));
  }
  SEVENS_AI_MATCH_STARTED_AT=0;SEVENS_AI_MATCH_FALLBACK_PENDING=false;SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;
  var oldRoom=SEVENS_ROOM;
  SEVENS_ROOM=null;SEVENS_ROOM_MODE='';SEVENS_ROOM_MEMBERS=[];SEVENS_ROOM_AFTER_ID=null;
  if(typeof M!=='undefined'&&M.state==='found'){
    M.state='idle';M.names=['あなた',null,null,null];M.isHost=false;M.room=null;
  }
  SEVENS_ROOM_VOTES=[];
  if(oldRoom&&oldRoom.id){
    jobs.push(sevensRequest('room_leave',{roomId:oldRoom.id}).catch(function(error){console.warn('七並べルーム退出:',error);}));
  }
  return Promise.all(jobs);
}


var Online={
  ranking:function(){return sevensRequest('sevens_leaderboard',{period:'all'});},
  roomCode:function(){
    var chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',out='';
    for(var i=0;i<6;i++)out+=chars.charAt(Math.floor(Math.random()*chars.length));
    return out;
  },
  findMatch:function(){return sevensRequest('sevens_matchmaking_join');},
  matchStatus:function(){return sevensRequest('sevens_matchmaking_status');},
  cancelMatch:function(){return sevensRequest('sevens_matchmaking_cancel');},
  createRoom:function(){return sevensRequest('room_create',{maxPlayers:4});},
  joinRoom:function(code){return sevensRequest('room_join',{roomCode:code});}
};

function netAv(name,i){
  return '<span class="av" style="background:'+NET_COLS[i%NET_COLS.length]+'" aria-hidden="true">'+name.charAt(0)+'</span>';
}
function slotsHtml(members,votes){
  members=Array.isArray(members)?members:SEVENS_ROOM_MEMBERS;
  votes=Array.isArray(votes)?votes:SEVENS_ROOM_VOTES;
  var voteFor=function(id){return votes.find(function(v){return v.userId===id;})||{ready:false,start:false};};
  var esc=sevensEscapeHtml;
  var cards=members.slice(0,4).map(function(member,i){
    var user=member.user||{},name=member.userId===SEVENS_USER_ID?'あなた':String(user.display_name||user.username||'プレイヤー');
    var vote=voteFor(member.userId),avatar=typeof user.avatar_url==='string'&&/^https:\/\//i.test(user.avatar_url)?user.avatar_url:'';
    var icon=avatar?'<img class="room-avatar-img" src="'+esc(avatar)+'" alt="" loading="lazy">':'<span class="room-avatar-fallback">'+esc(name.slice(0,1).toUpperCase())+'</span>';
    return '<div class="slot on room-player"><div class="room-avatar">'+icon+'</div><span class="room-player-name">'+esc(name)+'</span><div class="room-statuses"><span class="room-status '+(vote.ready?'is-ready':'')+'">'+(vote.ready?'✓ 準備OK':'準備待ち')+'</span><span class="room-status '+(vote.start?'is-started':'')+'">'+(vote.start?'▶ 開始済み':'開始待ち')+'</span></div></div>';
  });
  while(cards.length<4)cards.push('<div class="slot room-player room-empty"><div class="room-avatar room-empty-avatar">＋</div><span class="wait">参加者募集中</span></div>');
  return cards.join('');
}
var hubTab='match',rankRequest=0,M={state:'idle',names:[],timers:[],iv:null,sec:0,isHost:false,room:null},rcode=null;
var SEVENS_AI_MATCH_WAIT_MS=30000,SEVENS_AI_MATCH_STARTED_AT=0,SEVENS_AI_MATCH_FALLBACK_PENDING=false,SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;

function renderRank(){
  var list=$('rkl');
  list.innerHTML='<li class="gap" style="--k:0">よみこみ中…</li>';
  var request=++rankRequest;
  Online.ranking().then(function(result){
    if(request!==rankRequest||hubTab!=='rank')return;
    var rows=(result&&Array.isArray(result.rows))?result.rows:[];
    var userId=result&&result.myUserId||SEVENS_USER_ID;
    var all=rows.map(function(row){
      return {
        name:String(row.name||'プレイヤー'),
        userId:row.userId||'',
        wins:Math.max(0,Number(row.wins)||0),
        me:!!(userId&&row.userId===userId)
      };
    }).sort(function(a,b){return b.wins-a.wins||a.name.localeCompare(b.name);});

    if(!all.length){
      list.innerHTML='<li class="gap" style="--k:0">まだオンライン対戦の記録がありません。</li>';
      $('rkme').textContent='対戦が終了すると、ここに勝利回数ランキングが表示されます。';
      return;
    }

    var lastWins=null,rank=0;
    all.forEach(function(row,index){
      if(index===0||row.wins!==lastWins)rank=index+1;
      row.rank=rank;
      lastWins=row.wins;
    });

    var output='';
    all.slice(0,10).forEach(function(row,k){
      var safe=sevensEscapeHtml(row.name);
      output+='<li class="'+(row.me?'me':'')+'" style="--k:'+k+'"><span class="pl">'+row.rank+'位</span>'+
        '<span class="nm2">'+safe+'</span><span class="pt">'+row.wins+'勝</span></li>';
    });
    list.innerHTML=output;

    var meIndex=all.findIndex(function(row){return row.me;});
    $('rkme').textContent=meIndex<0?'あなたの対戦記録はまだありません。':
      'あなたは '+all[meIndex].rank+'位です（'+all[meIndex].wins+'勝）';
  }).catch(function(error){
    if(request!==rankRequest||hubTab!=='rank')return;
    list.innerHTML='<li class="gap" style="--k:0">ランキングを取得できませんでした。</li>';
    $('rkme').textContent=error.message||'KUROアカウントでログインしてください。';
  });
}
function clearMatch(){
  M.timers.forEach(clearTimeout);M.timers=[];
  clearInterval(M.iv);M.iv=null;
  if(SEVENS_QUEUE_TIMER){clearInterval(SEVENS_QUEUE_TIMER);SEVENS_QUEUE_TIMER=null;}
  SEVENS_QUEUE_BUSY=false;
}
function renderMatch(){
  $('mslots').innerHTML=slotsHtml(SEVENS_ROOM_MEMBERS,SEVENS_ROOM_VOTES);
  var st=$('mstat');
  if(M.state==='idle')st.textContent='「相手をさがす」を押してください';
  else if(M.state==='search')st.innerHTML='さがし中… '+M.sec+'秒（2〜4人のオンライン参加者を検索中）<span class="think" aria-hidden="true"><i></i><i></i><i></i></span>';
  else if(M.state==='found'){
    var count=SEVENS_ROOM_MEMBERS.length;
    var myVote=sevensMyRoomVote();
    var readyCount=SEVENS_ROOM_VOTES.filter(function(v){return v.ready===true;}).length;
    var startCount=SEVENS_ROOM_VOTES.filter(function(v){return v.start===true;}).length;
    st.textContent=count+'人で対戦準備中。準備OK '+readyCount+'/'+count+'人・開始 '+startCount+'/'+count+'人。全員が両方押すと開始します。';
  }
  $('mfind').hidden=M.state!=='idle';
  $('mcancel').hidden=M.state!=='search';
  $('mready').hidden=!(M.state==='found'&&SEVENS_ROOM_MEMBERS.length>=2);
  $('mready').disabled=!(M.state==='found'&&SEVENS_ROOM_MEMBERS.length>=2)||sevensMyRoomVote().ready||SEVENS_ROOM_VOTE_BUSY;
  $('mready').textContent=sevensMyRoomVote().ready?'準備OK済み':'準備OK';
  $('mgo').hidden=!(M.state==='found'&&SEVENS_ROOM_MEMBERS.length>=2);
  $('mgo').disabled=!(M.state==='found'&&SEVENS_ROOM_MEMBERS.length>=2)||!sevensMyRoomVote().ready||sevensMyRoomVote().start||SEVENS_ROOM_VOTE_BUSY;
  $('mgo').textContent=sevensMyRoomVote().start?'開始済み':'開始';
  $('mleave').hidden=M.state!=='found';
}
function resetMatch(){
  if(M.state==='search')Online.cancelMatch().catch(function(){});
  clearMatch();
  SEVENS_AI_MATCH_STARTED_AT=0;SEVENS_AI_MATCH_FALLBACK_PENDING=false;SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;
  M.state='idle';M.names=['あなた',null,null,null];M.sec=0;M.isHost=false;M.room=null;
  renderMatch();
}
async function startMatch(){
  if(M.state!=='idle')return;
  audio();
  clearMatch();
  M.state='search';M.sec=0;M.names=['あなた',null,null,null];M.isHost=false;M.room=null;
  SEVENS_AI_MATCH_STARTED_AT=Date.now();SEVENS_AI_MATCH_FALLBACK_PENDING=false;SEVENS_AI_MATCH_FALLBACK_BLOCKED=false;
  renderMatch();sfx('whoosh');
  M.iv=setInterval(function(){M.sec++;if(M.state==='search')renderMatch();},1000);
  try{
    var result=await Online.findMatch();
    if(result.status==='matched')await sevensAcceptMatch(result);
    else{
      SEVENS_QUEUE_TIMER=setInterval(sevensPollMatch,2400);
      $('mstat').textContent='オンラインの対戦相手を探しています… 2人以上でマッチします';
    }
  }catch(error){
    clearMatch();M.state='idle';M.names=['あなた',null,null,null];renderMatch();
    $('mstat').textContent=error.message||'マッチングを開始できませんでした。';
  }
}

function setTab(t){
  if(hubTab==='match'&&t!=='match'&&M.state==='search')resetMatch();
  hubTab=t;
  ['match','room','rank'].forEach(function(k){
    $('tab-'+k).setAttribute('aria-selected',k===t?'true':'false');
    $('pane-'+k).hidden=k!==t;
  });
  if(t==='rank')renderRank();
  if(t==='match'&&M.state==='idle')renderMatch();
}
function showHub(t){
  token++;
  clearTimeout(timer);
  $('home').hidden=true;
  $('game').hidden=true;
  $('hub').hidden=false;
  if(M.state!=='found')resetMatch();
  setTab(t||'match');
}

/* ---------- screens ---------- */
function syncLevelUI(){
  var inputs=document.querySelectorAll('input[name="level"]');
  for(var i=0;i<inputs.length;i++)inputs[i].checked=(inputs[i].value===level);
  $('lvdesc').textContent=LEVELS[level].desc;
  syncRec();
}

function showHome(){
  token++;
  clearTimeout(timer);
  sevensExitRoom();
  clearMatch();M.state='idle';
  $('hub').hidden=true;
  $('game').hidden=true;
  $('home').classList.remove('leave');
  $('home').hidden=false;
  syncLevelUI();
}

function showGame(){
  clearMatch();M.state='idle';
  $('hub').hidden=true;
  $('home').hidden=true;
  $('home').classList.remove('leave');
  $('game').hidden=false;
  newGame();
}

/* ---------- game logic ---------- */
function newGame(){
  token++;
  clearTimeout(timer);
  $('newgame').textContent='最初から';
  syncSpeed();
  var cpuNames=shuffle(CPU_POOL.slice()).slice(0,3),cpuCols=shuffle(CPU_COLS.slice());
  for(var ci=0;ci<3;ci++){
    NAMES[ci+1]=cpuNames[ci];
    AVATAR[ci+1]={ch:Array.from(cpuNames[ci])[0],bg:cpuCols[ci]};
  }
  var deck=[];
  for(var s=0;s<4;s++){for(var r=1;r<=13;r++){if(r!==7)deck.push({s:s,r:r});}}
  shuffle(deck);
  var players=NAMES.map(function(name,i){
    return {name:name,hand:deck.slice(i*12,i*12+12).sort(cmp),passes:0,status:'playing',streak:0,played:0};
  });
  var board=[0,1,2,3].map(function(){var row=[];for(var i=0;i<15;i++)row.push(false);row[7]=true;return row;});
  G={players:players,board:board,current:0,finish:[],bust:[],over:false,last:null,fresh:null,bump:null,react:null,
     landTexts:[],counted:false,intro:true,dealing:true,msg:'7はすべて場に出ています。あなたから始めます。',ranking:null,online:false,syncing:false,onlineResultShown:false};
  syncSpeed();
  pendingFly=null;
  $('lvchip').textContent=LEVELS[level].name;
  render();
  callout('スタート!','info',900);
  sfx('start');
  schedule();
}

function canPlay(s,r){
  if(r===7||G.board[s][r])return false;
  return r<7?G.board[s][r+1]:G.board[s][r-1];
}

function doPlay(pi,card){
  if(G&&G.online){if(pi===0)sevensSubmitAction('play',card);return;}
  var p=G.players[pi];
  var flying=!!(pendingFly&&pendingFly.from);
  p.hand=p.hand.filter(function(c){return !(c.s===card.s&&c.r===card.r);});
  G.board[card.s][card.r]=true;
  G.last={s:card.s,r:card.r};
  G.fresh={s:card.s,r:card.r};
  G.bump=pi;
  var m=p.name+'が'+label(card)+'を出しました';
  var texts=[];
  sfx('whoosh');
  sfx(pi===0?'place':'cpu',flying?FLY_MS/1000:0);
  if(pi===0){
    p.streak++;
    p.played++;
    if(p.streak>=2)texts.push(p.streak+'連続!');
  }
  if(card.r===1||card.r===13)texts.push('はしっこ!');
  if(p.hand.length===1){
    if(pi===0)texts.push('リーチ!');
  }
  G.landTexts=texts;
  if(pi!==0){
    G.react={i:pi,text:p.hand.length===1?'あと1枚!':pick(['ぽん!','えいっ','どう?','これ!'])};
  }
  if(!p.hand.length){
    p.status='done';
    G.finish.push(pi);
    m+='。あがりです';
    callout(who(pi)+'あがり!','done',1300);
    sfx('done',flying?FLY_MS/1000:0);
    if(pi!==0)G.react={i:pi,text:'やった!'};
    if(pi===0)confetti(60,[.5]);
  }
  G.msg=m;
  advance();
}

function doPass(pi){
  if(G&&G.online){if(pi===0)sevensSubmitAction('pass',null);return;}
  var p=G.players[pi];
  p.passes++;
  if(pi===0)p.streak=0;
  if(p.passes>MAX_PASS){
    p.hand.forEach(function(c){G.board[c.s][c.r]=true;});
    p.hand=[];
    p.status='bust';
    G.bust.push(pi);
    G.last=null;
    G.msg=p.name+'は4回目のパスで失格。手札がすべて場に置かれました';
    if(pi!==0)G.react={i:pi,text:'がーん…'};
    callout(who(pi)+'失格…','bust',1500);
    sfx('bust');
    shake();
    try{if(navigator.vibrate)navigator.vibrate(80);}catch(e){}
  }else{
    G.msg=p.name+'がパスしました（'+p.passes+'回目）';
    if(pi!==0)G.react={i:pi,text:pick(['うーん…','ない…','パス…'])};
    callout(who(pi)+'パス','pass',700);
    sfx('pass');
  }
  advance();
}

function advance(){
  var active=[];
  G.players.forEach(function(p,i){if(p.status==='playing')active.push(i);});
  if(active.length<=1){
    G.over=true;
    G.ranking=G.finish.concat(active,G.bust.slice().reverse());
    render();
    onOver();
    return;
  }
  var n=G.current;
  do{n=(n+1)%4;}while(G.players[n].status!=='playing');
  G.current=n;
  if(n===0)sfx('turn',.62);
  render();
  schedule();
}

function onOver(){
  var t=token;
  var rank=G.ranking.indexOf(0)+1;
  if(G.online){
    if(G.onlineResultShown)return;
    G.onlineResultShown=true;
    G.counted=true;
  }else if(!G.counted){
    G.counted=true;
    stats[level].g++;
    if(rank===1)stats[level].w++;
    saveStats();
    streak.cur=rank===1?streak.cur+1:0;
    if(streak.cur>streak.best)streak.best=streak.cur;
    try{localStorage.setItem('nanarabe-streak',JSON.stringify(streak));}catch(e){}
    $('rstat').textContent+=' ・ '+(streak.cur>=2?streak.cur+'連勝中！':'連勝なし')+'（最高'+streak.best+'）';
  }
  setTimeout(function(){
    if(t!==token)return;
    if(rank===1){
      callout('1位!','win',2000);
      confetti(90,[.15,.85]);
      sfx('win');
    }else if(rank===G.ranking.length){
      callout('最下位…','bust',1600);
      sfx('lose');
    }else{
      callout(rank+'位','info',1400);
      sfx(rank===2?'done':'lose');
    }
  },900);
}

function schedule(){
  clearTimeout(timer);
  if(G.over||G.online)return;
  var pi=G.current;
  if(pi===0&&G.players[0].status==='playing')return;
  var t=token;
  var delay=G.players[0].status==='playing'?(fast?480:900):(fast?260:650);
  timer=setTimeout(function(){
    if(t!==token||G.over||G.current!==pi)return;
    cpuTurn(pi);
  },delay);
}

function holds(hand,s,r){
  return hand.some(function(h){return h.s===s&&h.r===r;});
}
function chainLen(hand,c){
  var dir=c.r<7?-1:1;
  var r=c.r+dir,n=0;
  while(r>=1&&r<=13&&holds(hand,c.s,r)){n++;r+=dir;}
  return n;
}
function mobilityAfter(hand,c){
  G.board[c.s][c.r]=true;
  var n=0;
  hand.forEach(function(h){
    if(!(h.s===c.s&&h.r===c.r)&&canPlay(h.s,h.r))n++;
  });
  G.board[c.s][c.r]=false;
  return n;
}

function cpuTurn(pi){
  var hand=G.players[pi].hand;
  var opts=hand.filter(function(c){return canPlay(c.s,c.r);});
  if(!opts.length){doPass(pi);return;}
  var best=null,bs=-1e9;

  if(level==='easy'){
    best=opts[Math.floor(Math.random()*opts.length)];
  }else{
    opts.forEach(function(c){
      var dir=c.r<7?-1:1;
      var next=c.r+dir;
      var edge=(next<1||next>13);
      var ownsNext=!edge&&holds(hand,c.s,next);
      var sc;
      if(level==='normal'){
        sc=Math.random()*0.8+chainLen(hand,c)*1.5;
        if(edge)sc+=2;
        else if(!ownsNext)sc-=0.8;
      }else{
        sc=Math.random()*0.1+chainLen(hand,c)*2;
        if(edge)sc+=3;
        else if(G.board[c.s][next])sc+=1.5;
        else if(!ownsNext)sc-=2.5;
        sc+=mobilityAfter(hand,c)*0.6;
      }
      if(sc>bs){bs=sc;best=c;}
    });
  }
  var oe=document.querySelector('.opp[data-i="'+pi+'"]');
  pendingFly={from:oe?oe.getBoundingClientRect():null,cpu:true};
  doPlay(pi,best);
}

/* ---------- render ---------- */
function render(){
  var human=G.players[0];
  var yourTurn=!G.over&&G.current===0&&human.status==='playing';
  var keys={},hasPlay=false;
  if(yourTurn){
    human.hand.forEach(function(c){
      if(canPlay(c.s,c.r)){hasPlay=true;keys[c.s+'-'+c.r]=true;}
    });
  }
  var flying=!!(pendingFly&&pendingFly.from);

  $('opps').innerHTML=G.players.slice(1).map(function(p,k){
    var i=k+1;
    var turn=!G.over&&G.current===i;
    var A=AVATAR[i];
    var row2;
    if(G.react&&G.react.i===i){
      row2='<span class="say">'+G.react.text+'</span>';
    }else if(p.status==='done'){
      row2='<span class="tag">'+(G.finish.indexOf(i)+1)+'位</span>';
    }else if(p.status==='bust'){
      row2='<span class="tag">失格</span>';
    }else if(turn){
      row2='<span class="think" role="img" aria-label="考え中"><i></i><i></i><i></i></span>';
    }else{
      var dots='';
      for(var d=0;d<MAX_PASS;d++)dots+='<i class="'+(d<p.passes?'used':'')+'"></i>';
      row2='<span>パス</span><span class="dots" role="img" aria-label="パス '+p.passes+'回">'+dots+'</span>';
    }
    return '<div class="opp'+(turn?' turn':'')+(p.status!=='playing'?' out':'')+'" data-i="'+i+'">'+
      '<span class="av" style="background:'+A.bg+'" aria-hidden="true">'+Array.from(p.name)[0]+'</span>'+
      '<span class="nm">'+sevensEscapeHtml(p.name)+'</span>'+
      '<span class="cnt"><b class="'+(G.bump===i?'bump':'')+'">'+p.hand.length+'</b>枚</span>'+
      '<div class="o2">'+row2+'</div></div>';
  }).join('');

  var b='';
  for(var s=0;s<4;s++){
    var S=SUITS[s];
    b+='<div class="row"><span class="sl'+(S.red?' red':'')+'" aria-hidden="true">'+S.sym+'</span>';
    for(var r=1;r<=13;r++){
      var on=G.board[s][r];
      var cls='cell '+(on?'on':'empty')+(S.red?' red':'')+(r===7?' seven':'');
      var st='';
      if(!on&&keys[s+'-'+r])cls+=' open';
      if(on&&G.last&&G.last.s===s&&G.last.r===r)cls+=' last';
      if(on&&G.fresh&&G.fresh.s===s&&G.fresh.r===r){
        cls+=' fresh';
        st=' style="--d:'+(flying?(FLY_MS/1000).toFixed(2)+'s':'0s')+(RM&&flying?';opacity:0':'')+'"';
      }else if(on&&r===7&&G.intro){
        cls+=' intro';
        st=' style="--d:'+(0.15+s*0.12).toFixed(2)+'s"';
      }
      b+='<div class="'+cls+'" data-cell="'+s+'-'+r+'"'+st+' role="img" aria-label="'+S.name+'の'+RANKS[r-1]+(on?'（出ている）':'')+'">'+RANKS[r-1]+'</div>';
    }
    b+='</div>';
  }
  $('board').innerHTML=b;

  var prompt;
  if(G.over){prompt='ゲーム終了';}
  else if(yourTurn){
    prompt=hasPlay?'あなたの番！ 光っているカードを出そう'
      :(human.passes>=MAX_PASS?'出せる札なし。パスすると失格です':'出せる札がありません。パスしよう');
  }else if(human.status==='playing'){
    prompt=G.players[G.current].name+'が考え中…';
  }else{
    prompt='あなたは'+(human.status==='done'?'あがりました':'失格です')+'。残りの対戦を進めています…';
  }
  $('prompt').textContent=prompt;
  $('last').textContent=G.msg;
  $('status').className='status'+(yourTurn?' go':'');

  $('hand').innerHTML=human.hand.length?human.hand.map(function(c,idx){
    var S=SUITS[c.s];
    var ok=yourTurn&&canPlay(c.s,c.r);
    var cls='card'+(S.red?' red':'')+(ok?' go':(yourTurn?' dim':''))+(G.dealing?' deal':'');
    return '<button type="button" class="'+cls+'" style="--i:'+idx+'" data-s="'+c.s+'" data-r="'+c.r+'" tabindex="'+(ok?0:-1)+'" aria-disabled="'+(ok?'false':'true')+'" aria-label="'+S.name+'の'+RANKS[c.r-1]+'">'+
      '<span class="rk">'+RANKS[c.r-1]+'</span><span class="st">'+S.sym+'</span><span class="big" aria-hidden="true">'+S.sym+'</span></button>';
  }).join(''):'<p class="none">手札はありません</p>';

  var canPass=yourTurn&&!hasPlay;
  var pb=$('pass');
  pb.disabled=!canPass;
  pb.className='btn sm pass'+(canPass?' primary':'');
  pb.textContent=(canPass&&human.passes>=MAX_PASS)?'パスして失格になる':'パスする';
  $('passleft').textContent=human.status==='playing'?'パスは残り'+Math.max(0,MAX_PASS-human.passes)+'回':'';

  var wasHidden=$('result').hidden;
  $('result').hidden=!G.over;
  $('game').classList.toggle('has-result',!!G.over);
  if(G.over){
    var rank=G.ranking.indexOf(0)+1;
    $('result').setAttribute('data-rank',rank);
    $('rnum').textContent=rank;
    var titles=['','優勝！おめでとう！','おしい！2位！','3位でした'];
    var total=G.ranking.length;
    $('rtitle').textContent=rank===1?'優勝！おめでとう！':(rank===total?'最下位…次こそ！':rank+'位でした！');
    $('rlist').innerHTML=G.ranking.map(function(i,k){
      var p=G.players[i];
      var note=p.status==='bust'?'失格':(p.status==='done'?'あがり':'最後まで残った');
      return '<li class="'+(i===0?'me':'')+'" style="--k:'+k+'"><span class="pl">'+(k+1)+'位</span><span>'+sevensEscapeHtml(p.name)+'</span><span class="nt">'+note+'</span></li>';
    }).join('');
    $('rstat').textContent='あなたのパス '+human.passes+'回 ・ 出した札 '+human.played+'枚';
    if(wasHidden){try{$('again').focus({preventScroll:true});}catch(e){}}
  }

  runFly();
  G.fresh=null;G.bump=null;G.react=null;G.intro=false;G.dealing=false;
}

/* ---------- events ---------- */
$('hand').addEventListener('click',function(e){
  var btn=e.target.closest('button.card');
  if(!btn||!G||G.over||G.syncing||G.current!==0||G.players[0].status!=='playing')return;
  var s=+btn.getAttribute('data-s'),r=+btn.getAttribute('data-r');
  if(!canPlay(s,r)){
    var nx=r<7?r+1:r-1,br=btn.getBoundingClientRect();
    kick(btn,'wig',400);
    sfx('nope');
    floatText(br.left+br.width/2,br.top-4,SUITS[s].sym+RANKS[nx-1]+'が先!');
    try{if(navigator.vibrate)navigator.vibrate(25);}catch(e){}
    return;
  }
  pendingFly={from:btn.getBoundingClientRect(),human:true};
  doPlay(0,{s:s,r:r});
});
$('pass').addEventListener('click',function(){
  if(!G||G.over||G.syncing||G.current!==0||G.players[0].status!=='playing')return;
  var has=G.players[0].hand.some(function(c){return canPlay(c.s,c.r);});
  if(has)return;
  doPass(0);
});
document.querySelectorAll('input[name="level"]').forEach(function(inp){
  inp.addEventListener('change',function(){
    if(!inp.checked)return;
    level=inp.value;
    try{localStorage.setItem('nanarabe-level',level);}catch(e){}
    $('lvdesc').textContent=LEVELS[level].desc;
    syncRec();
    sfx('tick');
  });
});
document.querySelectorAll('.snd').forEach(function(b){
  b.addEventListener('click',function(){
    soundOn=!soundOn;
    try{localStorage.setItem('nanarabe-sound',soundOn?'on':'off');}catch(e){}
    syncSound();
    if(soundOn)sfx('tick');
  });
});
$('start').addEventListener('click',function(){
  audio();
  if(RM){showGame();return;}
  $('home').classList.add('leave');
  sfx('whoosh');
  setTimeout(showGame,320);
});
function tgt(e,on){
  var b=e.target.closest&&e.target.closest('button.card.go');
  if(!b)return;
  var c=document.querySelector('[data-cell="'+b.getAttribute('data-s')+'-'+b.getAttribute('data-r')+'"]');
  if(c)c.classList.toggle('tgt',on);
}
$('hand').addEventListener('mouseover',function(e){tgt(e,true);});
$('hand').addEventListener('mouseout',function(e){tgt(e,false);});
$('hand').addEventListener('focusin',function(e){tgt(e,true);});
$('hand').addEventListener('focusout',function(e){tgt(e,false);});
$('spd').addEventListener('click',function(){
  fast=!fast;
  try{localStorage.setItem('nanarabe-speed',fast?'fast':'normal');}catch(e){}
  syncSpeed();
  sfx('tick');
});

document.querySelectorAll('[data-hub]').forEach(function(b){
  b.addEventListener('click',function(){audio();sfx('tick');showHub(b.getAttribute('data-hub'));});
});
document.querySelectorAll('.tab').forEach(function(b){
  b.addEventListener('click',function(){sfx('tick');setTab(b.getAttribute('data-tab'));});
});
$('hubhome').addEventListener('click',showHome);
$('mfind').addEventListener('click',startMatch);
$('mcancel').addEventListener('click',function(){sfx('pass');resetMatch();});
$('mgo').addEventListener('click',sevensStartRoomGame);
$('mready').addEventListener('click',function(){sevensSubmitRoomVote('ready');});
$('rready').addEventListener('click',function(){sevensSubmitRoomVote('ready');});
$('mleave').addEventListener('click',async function(){
  $('mleave').disabled=true;
  await sevensExitRoom();
  renderMatch();
  $('mstat').textContent='ルームから退出しました。もう一度マッチングできます。';
});
$('rleave').addEventListener('click',async function(){
  $('rleave').disabled=true;
  await sevensExitRoom();
  $('rmade').hidden=true;
  $('rmsg').textContent='ルームから退出しました。';
});
$('rmake').addEventListener('click',async function(){
  $('rmsg').textContent='ルームを作成しています…';
  try{
    if(SEVENS_ROOM)await sevensExitRoom();
    var result=await Online.createRoom();
    rcode=result.room.room_code;
    $('rcode').textContent=rcode;
    $('rmade').hidden=false;
    $('rmsg').textContent='ルームを作成しました。2〜4人で参加できます。';
    $('rgo').hidden=true;
    $('rgo').disabled=true;
    sevensSetRoom(result.room,result.members||[],'friend');
    sfx('done');
  }catch(error){$('rmsg').textContent=error.message||'ルームを作成できませんでした。';}
});
async function sevensCopyRoomCode(){
  var button=$('rcopy');
  var code=String(rcode||$('rcode').textContent||'').trim().toUpperCase();
  if(!code){
    $('rmsg').textContent='先にルームを作成してください。';
    return;
  }

  var copied=false;
  // Clipboard API is preferred, but embedded pages may not be granted clipboard permission.
  if(navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){
    try{
      await navigator.clipboard.writeText(code);
      copied=true;
    }catch(error){
      copied=false;
    }
  }

  // Fallback for browsers / iframes where navigator.clipboard is unavailable or denied.
  if(!copied){
    var field=document.createElement('textarea');
    field.value=code;
    field.setAttribute('readonly','');
    field.setAttribute('aria-hidden','true');
    field.style.position='fixed';
    field.style.left='-10000px';
    field.style.top='0';
    field.style.width='1px';
    field.style.height='1px';
    field.style.opacity='0';
    document.body.appendChild(field);
    field.focus();
    field.select();
    field.setSelectionRange(0,field.value.length);
    try{copied=document.execCommand('copy')===true;}catch(error){copied=false;}
    field.remove();
  }

  if(copied){
    button.classList.add('is-copied');
    button.innerHTML='<span class="room-copy-icon" aria-hidden="true">✓</span><span>コピー済み</span>';
    $('rmsg').textContent='ルームコードをコピーしました。友達に共有してね！';
    sfx('done');
  }else{
    // Last resort: select the visible code so Ctrl+C works immediately.
    try{
      var range=document.createRange();
      range.selectNodeContents($('rcode'));
      var selection=window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }catch(error){}
    button.innerHTML='<span class="room-copy-icon" aria-hidden="true">⌁</span><span>選択中</span>';
    $('rmsg').textContent='自動コピーできませんでした。選択されたコードを Ctrl+C でコピーしてください。';
  }

  if(window.SEVENS_COPY_FEEDBACK_TIMER)clearTimeout(window.SEVENS_COPY_FEEDBACK_TIMER);
  window.SEVENS_COPY_FEEDBACK_TIMER=setTimeout(function(){
    button.classList.remove('is-copied');
    button.innerHTML='<span class="room-copy-icon" aria-hidden="true">⧉</span><span>コピー</span>';
  },1800);
}
$('rcopy').addEventListener('click',function(){sevensCopyRoomCode();});
$('rgo').addEventListener('click',sevensStartRoomGame);
$('rjbtn').addEventListener('click',async function(){
  var value=$('rjoin').value.trim().toUpperCase();
  $('rjoin').value=value;
  if(!/^[A-Z0-9]{6}$/.test(value)){$('rmsg').textContent='ルームコードは6文字で入力してください。';sfx('nope');return;}
  $('rmsg').textContent='ルームに参加しています…';
  try{
    if(SEVENS_ROOM)await sevensExitRoom();
    var result=await Online.joinRoom(value);
    rcode=result.room.room_code;
    $('rcode').textContent=rcode;
    $('rmade').hidden=false;
    $('rmsg').textContent='ルームに参加しました。ほかのプレイヤーを待っています。';
    $('rgo').hidden=true;$('rgo').disabled=true;
    sevensSetRoom(result.room,result.members||[],'friend');
    sfx('done');
  }catch(error){$('rmsg').textContent=error.message||'ルームに参加できませんでした。';sfx('nope');}
});
document.addEventListener('keydown',function(e){
  if(e.ctrlKey||e.metaKey||e.altKey||(e.key!=='p'&&e.key!=='P'))return;
  var t=e.target&&e.target.tagName;
  if(t==='INPUT'||t==='TEXTAREA')return;
  var pb=$('pass');
  if(!$('game').hidden&&$('result').hidden&&pb&&!pb.disabled){e.preventDefault();pb.click();}
});
$('rjoin').addEventListener('keydown',function(e){if(e.key==='Enter')$('rjbtn').click();});

$('newgame').addEventListener('click',function(){if(G&&G.online){showHome();}else newGame();});
$('again').addEventListener('click',function(){if(G&&G.online){showHome();showHub('match');}else newGame();});
$('tohome').addEventListener('click',showHome);
$('changelv').addEventListener('click',showHome);

syncSound();
syncSpeed();
showHome();
})();