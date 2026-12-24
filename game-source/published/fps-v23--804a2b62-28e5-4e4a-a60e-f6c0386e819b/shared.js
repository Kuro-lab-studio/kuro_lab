(function(){const sendError=function(e){try{parent.postMessage({type:"kuro-studio-error",message:e&&e.message||"Script error",filename:e&&e.filename||"",line:e&&e.lineno||0,column:e&&e.colno||0,stack:e&&e.error&&e.error.stack||""},"*")}catch(_){}};window.addEventListener("error",sendError,true);const sendConsole=(level,args)=>{try{parent.postMessage({type:"kuro-studio-console",level:level,values:Array.from(args).map(v=>{try{return typeof v==="string"?v:JSON.stringify(v)}catch(_){return String(v)}})},"*")}catch(_){}};["log","info","warn","error"].forEach(level=>{const base=console[level].bind(console);console[level]=(...args)=>{base(...args);sendConsole(level,args)}});window.addEventListener("unhandledrejection",function(e){const reason=e&&e.reason;try{parent.postMessage({type:"kuro-studio-error",message:"Unhandled promise rejection: "+(reason&&reason.message||String(reason||"unknown error")),filename:location.href,stack:reason&&reason.stack||""},"*")}catch(_){}});})();
(function(){const isKuroAuthCreation=function(u){try{const parsed=new URL(typeof u==="string"?u:(u&&u.url)||"",location.href);const path=parsed.pathname.toLowerCase();return path==="/auth/v1/signup"||(path==="/auth/v1/token"&&parsed.searchParams.get("grant_type")==="anonymous");}catch(_){return false;}};const notify=function(){try{parent.postMessage({type:"kuro-online-login-required",action:"signup"},"*");}catch(_){}};const nativeFetch=window.fetch.bind(window);window.fetch=function(input,init){const url=typeof input==="string"?input:(input&&input.url)||"";if(isKuroAuthCreation(url)){notify();return Promise.resolve(new Response(JSON.stringify({error:"ゲーム内で匿名KUROアカウントは作成できません。共通アカウント画面からログインしてください。"}),{status:403,headers:{"Content-Type":"application/json"}}));}return nativeFetch(input,init);};})();
(function(){function unlock(){var tone=window.Tone;if(!tone||typeof tone.start!=="function")return;try{var promise=tone.start();if(promise&&typeof promise.then==="function")promise.then(function(){document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}).catch(function(){});else{document.removeEventListener("pointerdown",unlock,true);document.removeEventListener("keydown",unlock,true);}}catch(_){}}document.addEventListener("pointerdown",unlock,true);document.addEventListener("keydown",unlock,true);})();
window.KURO_GAMES_PLATFORM="pc";
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  var gameEl = $('game'), canvas = $('c'), overlay = $('overlay'), hud = $('hud');

  function fail(msg) {
    $('ovTitle').textContent = '起動できませんでした';
    $('ovText').textContent = msg;
    $('go').hidden = true;
  }
  if (typeof THREE === 'undefined') { fail('3Dライブラリを読み込めませんでした。ページを再読み込みしてください。'); return; }
  var renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  } catch (err) { fail('このブラウザでは3D表示(WebGL)が使えません。'); return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  var TAU = Math.PI * 2;
  var ARENA = 48, EYE = 1.7, S = 0.85;
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function lerpAngle(a, b, t) { var d = b - a; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return a + d * t; }
  function rng(seed) {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------- scene, light, sky ---------- */
  var FOG = 0xcfe3f0;
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG);
  scene.fog = new THREE.Fog(FOG, 55, 210);
  var camera = new THREE.PerspectiveCamera(75, 1, 0.05, 450);
  camera.rotation.order = 'YXZ';
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xdfeeff, 0x8d8a7a, 0.82));
  var sun = new THREE.DirectionalLight(0xfff1d6, 0.75);
  sun.position.set(30, 60, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -75; sun.shadow.camera.right = 75; sun.shadow.camera.top = 75; sun.shadow.camera.bottom = -75;
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 200;
  sun.shadow.bias = -0.0006;
  scene.add(sun);
  var flashLight = new THREE.PointLight(0xffc880, 0, 10);
  flashLight.position.set(0.2, -0.1, -1);
  camera.add(flashLight);

  /* ---------- procedural textures ---------- */
  function canvasTex(w, h, draw) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
    return t;
  }
  function speckle(g, w, h, n, colors, max) {
    for (var i = 0; i < n; i++) {
      g.fillStyle = colors[Math.floor(Math.random() * colors.length)];
      g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * max, 1 + Math.random() * max);
    }
  }
  var asphaltTex = canvasTex(256, 256, function (g, w, h) {
    g.fillStyle = '#43464b'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, 5500, ['rgba(255,255,255,0.07)', 'rgba(0,0,0,0.12)', 'rgba(200,200,215,0.05)'], 2);
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1;
    for (var k = 0; k < 4; k++) {
      var x = Math.random() * w, y = Math.random() * h;
      g.beginPath(); g.moveTo(x, y);
      for (var j = 0; j < 6; j++) { x += (Math.random() - 0.5) * 40; y += (Math.random() - 0.2) * 30; g.lineTo(x, y); }
      g.stroke();
    }
  });
  asphaltTex.repeat.set(ARENA * 2 / 6, ARENA * 2 / 6);
  var grassTex = canvasTex(128, 128, function (g, w, h) {
    g.fillStyle = '#5c9552'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, 1800, ['rgba(30,70,30,0.35)', 'rgba(150,200,110,0.30)', 'rgba(70,110,50,0.3)'], 2);
  });
  grassTex.repeat.set(120, 120);
  var concreteTex = canvasTex(256, 256, function (g, w, h) {
    g.fillStyle = '#a3a6a8'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, 3500, ['rgba(255,255,255,0.10)', 'rgba(0,0,0,0.10)'], 2);
    for (var i = 0; i < 6; i++) {
      var gr = g.createRadialGradient(Math.random() * w, Math.random() * h, 2, Math.random() * w, Math.random() * h, 50);
      gr.addColorStop(0, 'rgba(60,55,45,0.18)'); gr.addColorStop(1, 'rgba(60,55,45,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    }
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, 0, w, 3); g.fillRect(0, 0, 3, h);
    g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(0, 3, w, 2); g.fillRect(3, 0, 2, h);
  });
  function containerTex(color) {
    return canvasTex(256, 256, function (g, w, h) {
      g.fillStyle = color; g.fillRect(0, 0, w, h);
      for (var x = 0; x < w; x += 16) {
        g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x, 0, 5, h);
        g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x + 5, 0, 3, h);
      }
      g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(0, 0, w, 12); g.fillRect(0, h - 12, w, 12);
      speckle(g, w, h, 1400, ['rgba(120,60,20,0.30)', 'rgba(0,0,0,0.18)', 'rgba(255,255,255,0.08)'], 3);
      for (var i = 0; i < 7; i++) {
        var gx = Math.random() * w, gr = g.createLinearGradient(0, 0, 0, h);
        gr.addColorStop(0, 'rgba(30,20,10,0.30)'); gr.addColorStop(1, 'rgba(30,20,10,0)');
        g.fillStyle = gr; g.fillRect(gx, 0, 3 + Math.random() * 5, h);
      }
    });
  }
  var crateTex = canvasTex(128, 128, function (g, w, h) {
    g.fillStyle = '#b8864b'; g.fillRect(0, 0, w, h);
    for (var y = 0; y < h; y += 32) {
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y, w, 3);
      g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(0, y + 3, w, 2);
    }
    g.strokeStyle = 'rgba(70,40,15,0.30)'; g.lineWidth = 1;
    for (var i = 0; i < 40; i++) { var yy = Math.random() * h, xx = Math.random() * w; g.beginPath(); g.moveTo(xx, yy); g.lineTo(xx + 20 + Math.random() * 30, yy + (Math.random() - 0.5) * 3); g.stroke(); }
    g.fillStyle = '#8d6232'; g.fillRect(0, 0, w, 12); g.fillRect(0, h - 12, w, 12); g.fillRect(0, 0, 12, h); g.fillRect(w - 12, 0, 12, h);
    g.strokeStyle = '#8d6232'; g.lineWidth = 12; g.beginPath(); g.moveTo(6, 6); g.lineTo(w - 6, h - 6); g.stroke();
    g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2);
  });
  function barrelTex(color) {
    return canvasTex(128, 64, function (g, w, h) {
      g.fillStyle = color; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 10, w, 4); g.fillRect(0, h - 14, w, 4);
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(w * 0.2, 0, 8, h);
      speckle(g, w, h, 300, ['rgba(0,0,0,0.2)', 'rgba(120,60,20,0.25)'], 2);
    });
  }
  var buildingTex = canvasTex(256, 256, function (g, w, h) {
    g.fillStyle = '#6f7d8b'; g.fillRect(0, 0, w, h);
    for (var y = 12; y < h; y += 32) for (var x = 12; x < w; x += 32) {
      g.fillStyle = Math.random() < 0.28 ? '#f6e3a1' : '#2e3a47'; g.fillRect(x, y, 18, 22);
    }
  });
  /* apartment facades: 10 colour/design variants (tile = 6 world units = 2 floors x 4 bays) */
  var FACADES = [
    { name: 'ピンク×バルコニー', style: 'balcony', wall: '#f2d4cf', trim: '#ffffff', rail: '#8a8f98', accent: '#d9798c' },
    { name: 'ベージュ×バルコニー', style: 'balcony', wall: '#e9e2cf', trim: '#c9b99a', rail: '#5d6670', accent: '#8c6b3f' },
    { name: '白×青リボン窓', style: 'ribbon', wall: '#f4f4f0', glass: '#3f78b5', accent: '#2f7de1' },
    { name: 'レンガ', style: 'brick', wall: '#a5543a', trim: '#e8e1d4', accent: '#3b3b3b' },
    { name: 'ミント×バルコニー', style: 'balcony', wall: '#bfe5d3', trim: '#ffffff', rail: '#3d6b5a', accent: '#2f8a6a' },
    { name: 'ガラスカーテンウォール', style: 'curtain', wall: '#1f3b4d', glass: '#2d5b78', accent: '#14181f' },
    { name: 'イエロー×ストライプ', style: 'stripe', wall: '#f3c969', trim: '#d9822b', accent: '#b85a1c' },
    { name: 'グレータイル', style: 'tile', wall: '#9aa5b1', trim: '#6b7580', accent: '#4a5560' },
    { name: 'スカイブルー×バルコニー', style: 'balcony', wall: '#c9d7f0', trim: '#ffffff', rail: '#475a85', accent: '#3d5aa8' },
    { name: 'サンド×リボン窓', style: 'ribbon', wall: '#d9d2c3', glass: '#2c3e50', accent: '#7a6a4f' }
  ];
  function facadeTex(o, seed) {
    return canvasTex(256, 256, function (g, w, h) {
      var rr = rng(seed * 131 + 7), x, y, r, c, k, lit, glass;
      g.fillStyle = o.wall; g.fillRect(0, 0, w, h);
      speckle(g, w, h, 240, ['rgba(0,0,0,0.05)', 'rgba(255,255,255,0.07)'], 3);
      if (o.style === 'brick') { for (y = 0; y < h; y += 8) { g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(0, y, w, 1); for (x = (y / 8) % 2 ? 0 : 8; x < w; x += 16) g.fillRect(x, y, 1, 8); } }
      if (o.style === 'tile') { g.fillStyle = 'rgba(0,0,0,0.10)'; for (x = 0; x < w; x += 16) g.fillRect(x, 0, 1, h); for (y = 0; y < h; y += 16) g.fillRect(0, y, w, 1); }
      if (o.style === 'curtain') {
        g.fillStyle = o.glass; g.fillRect(0, 0, w, h);
        for (y = 0; y < h; y += 32) for (x = 0; x < w; x += 32) { g.fillStyle = rr() < 0.2 ? '#f6e3a1' : (rr() < 0.5 ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'); g.fillRect(x + 1, y + 1, 30, 30); }
        g.fillStyle = o.wall; for (x = 0; x < w; x += 64) g.fillRect(x, 0, 2, h); for (y = 0; y < h; y += 128) g.fillRect(0, y + 125, w, 3);
        return;
      }
      for (r = 0; r < 2; r++) {
        y = r * 128;
        if (o.style === 'ribbon') {
          g.fillStyle = o.glass; g.fillRect(0, y + 30, w, 66);
          for (c = 0; c < 4; c++) { if (rr() < 0.25) { g.fillStyle = '#f6e3a1'; g.fillRect(c * 64 + 4, y + 34, 56, 58); } }
          g.fillStyle = o.wall; for (c = 0; c < 4; c++) g.fillRect(c * 64 - 1, y + 30, 3, 66);
          g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, y + 28, w, 2);
        } else {
          for (c = 0; c < 4; c++) {
            x = c * 64; lit = rr() < 0.25; glass = lit ? '#f6e3a1' : '#34475a';
            if (o.style === 'balcony') {
              g.fillStyle = o.trim; g.fillRect(x + 12, y + 18, 40, 74); g.fillStyle = glass; g.fillRect(x + 15, y + 21, 34, 68);
              g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(x + 15, y + 21, 34, 10);
              g.fillStyle = o.trim; g.fillRect(x + 2, y + 120, 60, 6);
              g.fillStyle = o.rail; g.fillRect(x + 2, y + 100, 60, 3); for (k = 0; k < 9; k++) g.fillRect(x + 4 + k * 7, y + 103, 2, 17);
            } else if (o.style === 'brick') {
              g.fillStyle = o.trim; g.fillRect(x + 10, y + 24, 44, 4); g.fillRect(x + 10, y + 84, 44, 6);
              g.fillStyle = glass; g.fillRect(x + 14, y + 28, 36, 56); g.fillStyle = o.trim; g.fillRect(x + 31, y + 28, 2, 56);
            } else if (o.style === 'stripe') {
              g.fillStyle = o.trim; g.fillRect(x, 0, 8, h); g.fillRect(x, y + 118, 64, 8);
              g.fillStyle = glass; g.fillRect(x + 16, y + 20, 34, 72); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + 16, y + 56, 34, 2);
            } else {
              g.fillStyle = o.trim; g.fillRect(x + 14, y + 32, 36, 48); g.fillStyle = glass; g.fillRect(x + 17, y + 35, 30, 42);
            }
          }
        }
        g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, y + 126, w, 2);
      }
    });
  }
  var BLD_TEX = FACADES.map(function (f, i) { return facadeTex(f, i + 1); });
  var BLD_ROOF = [0x5a5f66, 0x6b5a4a, 0x4b5563, 0x7a4b3a, 0x56645a];
  var RB = rng(9090);
  function bldMesh(w, h, d, vi, tile) {
    var side = new THREE.MeshLambertMaterial({ map: BLD_TEX[vi] }), roof = new THREE.MeshLambertMaterial({ color: BLD_ROOF[vi % BLD_ROOF.length] });
    return new THREE.Mesh(boxUV(new THREE.BoxGeometry(w, h, d), w, h, d, tile), [side, side, roof, roof, side, side]);
  }
  var barkTex = canvasTex(64, 64, function (g, w, h) {
    g.fillStyle = '#6b4a2b'; g.fillRect(0, 0, w, h);
    for (var x = 0; x < w; x += 8) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x, 0, 2, h); }
  });
  var leafTex = canvasTex(64, 64, function (g, w, h) {
    g.fillStyle = '#3f8a3c'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, 500, ['rgba(20,70,20,0.45)', 'rgba(140,210,100,0.35)'], 3);
  });
  var skyTex = canvasTex(1024, 512, function (g, w, h) {
    var gr = g.createLinearGradient(0, 0, 0, h * 0.5);
    gr.addColorStop(0, '#3d7fcf'); gr.addColorStop(0.55, '#86bff0'); gr.addColorStop(1, '#d5e8f2');
    g.fillStyle = gr; g.fillRect(0, 0, w, h * 0.5);
    g.fillStyle = '#cfe3f0'; g.fillRect(0, h * 0.5, w, h * 0.5);
    var sx = 0.405 * w, sy = 0.17 * h, sg = g.createRadialGradient(sx, sy, 2, sx, sy, 140);
    sg.addColorStop(0, 'rgba(255,255,240,1)'); sg.addColorStop(0.12, 'rgba(255,248,210,0.9)'); sg.addColorStop(1, 'rgba(255,240,200,0)');
    g.fillStyle = sg; g.fillRect(0, 0, w, h * 0.5);
  });
  skyTex.wrapS = THREE.ClampToEdgeWrapping; skyTex.wrapT = THREE.ClampToEdgeWrapping;
  var skyDome = new THREE.Mesh(new THREE.SphereGeometry(380, 28, 16), new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }));
  skyDome.renderOrder = -1;
  scene.add(skyDome);

  function boxUV(geo, w, h, d, s) {
    var uv = geo.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (var f = 0; f < 6; f++) for (var v = 0; v < 4; v++) {
      var i = f * 4 + v; uv.setXY(i, uv.getX(i) * dims[f][0] / s, uv.getY(i) * dims[f][1] / s);
    }
    uv.needsUpdate = true; return geo;
  }

  /* ---------- ground ---------- */
  var ground = new THREE.Mesh(new THREE.PlaneGeometry(ARENA * 2, ARENA * 2), new THREE.MeshLambertMaterial({ map: asphaltTex }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
  scene.add(ground);
  var outer = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshLambertMaterial({ map: grassTex }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.05; outer.receiveShadow = true;
  scene.add(outer);
  (function paintMarkings() {
    var px = 1024 / (ARENA * 2);
    var tex = canvasTex(1024, 1024, function (g, w, h) {
      g.clearRect(0, 0, w, h);
      for (var i = 0; i < 14; i++) {
        var x = Math.random() * w, y = Math.random() * h, r = 22 + Math.random() * 50, gr = g.createRadialGradient(x, y, 2, x, y, r);
        gr.addColorStop(0, 'rgba(10,10,12,0.30)'); gr.addColorStop(1, 'rgba(10,10,12,0)');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
      }
      g.strokeStyle = 'rgba(15,15,18,0.16)'; g.lineWidth = 9; g.lineCap = 'round';
      for (var s = 0; s < 6; s++) {
        var sx = Math.random() * w, sy = Math.random() * h, a = Math.random() * TAU;
        g.beginPath(); g.moveTo(sx, sy); g.quadraticCurveTo(sx + Math.cos(a) * 160, sy + Math.sin(a) * 160, sx + Math.cos(a + 0.6) * 320, sy + Math.sin(a + 0.6) * 320); g.stroke();
      }
      g.strokeStyle = 'rgba(245,215,80,0.85)'; g.lineWidth = 6; g.setLineDash([]);
      g.strokeRect(2.2 * px, 2.2 * px, w - 4.4 * px, h - 4.4 * px);
      g.strokeStyle = 'rgba(245,245,240,0.8)'; g.lineWidth = 5; g.setLineDash([34, 26]);
      g.beginPath(); g.moveTo(w / 2, 4 * px); g.lineTo(w / 2, h - 4 * px); g.moveTo(4 * px, h / 2); g.lineTo(w - 4 * px, h / 2); g.stroke();
      g.setLineDash([]); g.strokeStyle = 'rgba(245,215,80,0.9)'; g.lineWidth = 8;
      g.beginPath(); g.arc(w / 2, h / 2, 9.5 * px, 0, TAU); g.stroke();
      g.strokeStyle = 'rgba(245,245,240,0.7)'; g.lineWidth = 4; g.beginPath(); g.arc(w / 2, h / 2, 8.4 * px, 0, TAU); g.stroke();
    });
    tex.repeat.set(1, 1); tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    var m = new THREE.Mesh(new THREE.PlaneGeometry(ARENA * 2, ARENA * 2), new THREE.MeshLambertMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.02; m.receiveShadow = true;
    scene.add(m);
  })();

  /* ---------- solids & props ---------- */
  var solids = [], placed = [];
  function reg(cx, cz, w, h, d) {
    solids.push({ minx: cx - w / 2, maxx: cx + w / 2, minz: cz - d / 2, maxz: cz + d / 2, miny: 0, maxy: h });
  }
  function shadowed(m, cast, receive) { m.castShadow = cast !== false; m.receiveShadow = receive !== false; return m; }
  function texBox(w, h, d, tex, tile, x, y, z) {
    var m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(w, h, d), w, h, d, tile), new THREE.MeshLambertMaterial({ map: tex }));
    m.position.set(x, y, z); shadowed(m); scene.add(m); return m;
  }
  function free(cx, cz, hw, hd, margin) {
    if (Math.abs(cx) > ARENA - 6 - hw || Math.abs(cz) > ARENA - 6 - hd) return false;
    if (Math.hypot(cx, cz) - Math.max(hw, hd) < 12) return false;
    for (var i = 0; i < placed.length; i++) {
      var p = placed[i];
      if (Math.abs(cx - p.cx) < hw + p.hw + margin && Math.abs(cz - p.cz) < hd + p.hd + margin) return false;
    }
    return true;
  }
  function claim(cx, cz, hw, hd) { placed.push({ cx: cx, cz: cz, hw: hw, hd: hd }); }

  // perimeter walls
  var wallH = 6;
  function wall(cx, cz, w, d) { texBox(w, wallH, d, concreteTex, 4, cx, wallH / 2, cz); reg(cx, cz, w, wallH, d); }
  wall(0, -ARENA - 1, ARENA * 2 + 4, 2); wall(0, ARENA + 1, ARENA * 2 + 4, 2);
  wall(-ARENA - 1, 0, 2, ARENA * 2); wall(ARENA + 1, 0, 2, ARENA * 2);

  var containerColors = ['#b0382e', '#2f5f9e', '#3d7a4a', '#c9822b', '#6b6f77'];
  var containerTexes = containerColors.map(containerTex);
  function addContainer(cx, cz, alongX, ci, stack) {
    var w = alongX ? 6 : 2.4, d = alongX ? 2.4 : 6, h = 2.6;
    texBox(w, h, d, containerTexes[ci], 2.6, cx, h / 2, cz);
    if (stack) texBox(w, h, d, containerTexes[(ci + 2) % containerTexes.length], 2.6, cx + (Math.random() - 0.5) * 0.3, h * 1.5 + 0.01, cz);
    reg(cx, cz, w, stack ? h * 2 : h, d);
    claim(cx, cz, w / 2, d / 2);
  }
  function addCrate(cx, cz, stack) {
    var s = 1.2;
    texBox(s, s, s, crateTex, s, cx, s / 2, cz);
    if (stack) texBox(s, s, s, crateTex, s, cx + 0.05, s * 1.5, cz - 0.04);
    reg(cx, cz, s, stack ? s * 2 : s, s);
    claim(cx, cz, 0.6, 0.6);
  }
  function addBarrier(cx, cz, alongX) {
    var w = alongX ? 3 : 0.8, d = alongX ? 0.8 : 3, h = 1;
    texBox(w, h, d, concreteTex, 3, cx, h / 2, cz);
    reg(cx, cz, w, h, d);
    claim(cx, cz, w / 2, d / 2);
  }
  var barrelMats = ['#c0392b', '#2f6fb3', '#6b7078'].map(function (c) { return new THREE.MeshLambertMaterial({ map: barrelTex(c) }); });
  function addBarrel(cx, cz, mi) {
    var m = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 14), barrelMats[mi % barrelMats.length]);
    m.position.set(cx, 0.55, cz); shadowed(m); scene.add(m);
    reg(cx, cz, 0.84, 1.1, 0.84);
  }
  var barkMat = new THREE.MeshLambertMaterial({ map: barkTex }), leafMat = new THREE.MeshLambertMaterial({ map: leafTex });
  function addTree(x, z, sc, collide) {
    var g = new THREE.Group();
    var t = new THREE.Mesh(new THREE.BoxGeometry(0.5, 3.2, 0.5), barkMat); t.position.y = 1.6; g.add(t); if (collide) shadowed(t);
    var layers = [[4, 1.6, 2.4], [3.2, 1.5, 3.7], [2.2, 1.4, 4.9]];
    for (var i = 0; i < layers.length; i++) {
      var l = new THREE.Mesh(new THREE.BoxGeometry(layers[i][0], layers[i][1], layers[i][0]), leafMat);
      l.position.y = layers[i][2]; l.rotation.y = i * 0.5; g.add(l); if (collide) shadowed(l);
    }
    g.position.set(x, 0, z); g.scale.setScalar(sc); scene.add(g);
    if (collide) { reg(x, z, 0.6, 3.2, 0.6); claim(x, z, 0.5, 0.5); }
  }
  function addLamp(x, z) {
    var pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 9, 8), new THREE.MeshLambertMaterial({ color: 0x59616c }));
    pole.position.set(x, 4.5, z); shadowed(pole); scene.add(pole);
    var arm = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.15, 0.2), new THREE.MeshLambertMaterial({ color: 0x59616c }));
    arm.position.set(x + (x > 0 ? -0.6 : 0.6), 9, z); scene.add(arm);
    var lamp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.15, 0.35), new THREE.MeshBasicMaterial({ color: 0xfff2c0 }));
    lamp.position.set(x + (x > 0 ? -1.2 : 1.2), 8.9, z); scene.add(lamp);
    reg(x, z, 0.5, 9, 0.5); claim(x, z, 0.5, 0.5);
  }

  function addBuilding(cx, cz, w, d, h) {
    var vi = Math.floor(RB() * BLD_TEX.length), fa = FACADES[vi], t = 0.5, dw = 3.2, dh = 3.2, hh = h - 0.4;
    function wall(w2, h2, d2, x, y, z) {
      var m = bldMesh(w2, h2, d2, vi, 6); m.material.forEach(function (q) { q.side = THREE.DoubleSide; });
      m.position.set(x, y, z); shadowed(m); scene.add(m); return m;
    }
    function sol(x, z, w2, d2, y0, y1) { solids.push({ minx: x - w2 / 2, maxx: x + w2 / 2, minz: z - d2 / 2, maxz: z + d2 / 2, miny: y0, maxy: y1 }); }
    claim(cx, cz, w / 2, d / 2);
    var zb = cz - d / 2 + t / 2, zf = cz + d / 2 - t / 2, fw = (w - dw) / 2;
    function run(axis, start, len, perp, win) {   // 窓つきの壁(窓は高さ1.0〜2.6)
      function piece(a0, a1, y0, y1) {
        if (a1 - a0 < 0.05 || y1 - y0 < 0.05) return;
        var m = start + (a0 + a1) / 2, l = a1 - a0, y = (y0 + y1) / 2;
        if (axis === 'x') { wall(l, y1 - y0, t, m, y, perp); sol(m, perp, l, t, y0, y1); }
        else { wall(t, y1 - y0, l, perp, y, m); sol(perp, m, t, l, y0, y1); }
      }
      var n = win ? Math.floor(len / 4.5) : 0, ww = 1.8, prev = 0, i, m;
      for (i = 0; i < n; i++) {
        m = (i + 0.5) * len / n;
        piece(prev, m - ww / 2, 0, hh); piece(m - ww / 2, m + ww / 2, 0, 1.0); piece(m - ww / 2, m + ww / 2, 2.6, hh); prev = m + ww / 2;
      }
      piece(prev, len, 0, hh);
    }
    run('x', cx - w / 2, w, zb, true);                                   // 奥の壁
    run('z', cz - d / 2 + t, d - 2 * t, cx - w / 2 + t / 2, true);       // 左
    run('z', cz - d / 2 + t, d - 2 * t, cx + w / 2 - t / 2, true);       // 右
    run('x', cx - w / 2, fw, zf, false);                                 // 入口の左
    run('x', cx + dw / 2, fw, zf, false);                                // 入口の右
    wall(dw, hh - dh, t, cx, dh + (hh - dh) / 2, zf); sol(cx, zf, dw, t, dh, hh);                                // 入口の上
    wall(w, 0.4, d, cx, h - 0.2, cz); sol(cx, cz, w, d, h - 0.4, h);                                             // 屋根(上に乗れる)
    var fl = new THREE.Mesh(new THREE.BoxGeometry(w - 2 * t, 0.06, d - 2 * t), new THREE.MeshLambertMaterial({ color: 0x6b6f78 })); fl.position.set(cx, 0.03, cz); fl.receiveShadow = true; scene.add(fl);
    var awn = new THREE.Mesh(new THREE.BoxGeometry(dw + 0.6, 0.25, 1.8), new THREE.MeshLambertMaterial({ color: fa.accent })); awn.position.set(cx, dh + 0.1, cz + d / 2 + 0.9); scene.add(awn);
    addCrate(cx - w / 2 + 1.8, cz - d / 2 + 1.8, false);
    if (vi % 2 === 0) {   // 屋上の階段小屋
      var px = cx - w / 4, pz = cz - d / 4;
      var ph = new THREE.Mesh(new THREE.BoxGeometry(3, 2.6, 3), new THREE.MeshLambertMaterial({ color: fa.accent })); ph.position.set(px, h + 1.3, pz); shadowed(ph); scene.add(ph);
      sol(px, pz, 3, 3, h, h + 2.6);
    }
    var rx = cx + w / 2 - 1.2, rz = cz + d / 2 - 1.2;
    texBox(1.2, 1.2, 1.2, crateTex, 1.2, rx, h + 0.6, rz);
    sol(rx, rz, 1.2, 1.2, h, h + 1.2);
  }
  (function buildYard() {
    var R = rng(20261127), i, tries, cx, cz, alongX;
    addLamp(26, 26); addLamp(-26, 26); addLamp(26, -26); addLamp(-26, -26);
    // spawn cover: low barriers, crate stacks, containers and barrels around the start point
    addBarrier(0, -6, true); addBarrier(0, 6, true); addBarrier(-6, 0, false); addBarrier(6, 0, false);
    addCrate(4.2, -4.2, true); addCrate(5.4, -4.2, false); addCrate(-4.2, 4.2, true); addCrate(-4.2, -4.2, false); addCrate(4.2, 4.6, false);
    addContainer(-10, -8, true, 0, false); addContainer(10, 8, true, 1, true);
    addContainer(9, -9, false, 2, false); addContainer(-9, 9, false, 3, false);
    addBarrel(-8, -2, 0); addBarrel(-7.1, -1.9, 1); addBarrel(-7.6, -1.15, 2); claim(-8, -2, 1.2, 1.2);
    addBarrel(8, 2.5, 1); addBarrel(8.9, 2.6, 0); addBarrel(8.4, 3.35, 2); claim(8, 2.5, 1.2, 1.2);
    var plan = [['building', 8], ['container', 4], ['stack', 3], ['crate', 10], ['barrier', 7], ['barrels', 5], ['tree', 7]];
    for (var p = 0; p < plan.length; p++) {
      var kind = plan[p][0], count = plan[p][1], n = 0;
      tries = 0;
      while (n < count && tries < 300) {
        tries++;
        cx = (R() * 2 - 1) * (ARENA - 8); cz = (R() * 2 - 1) * (ARENA - 8); alongX = R() < 0.5;
        if (kind === 'building') {
          var bw = 8 + Math.floor(R() * 5), bd = 8 + Math.floor(R() * 5), bh = 3 * (2 + Math.floor(R() * 2));
          if (!free(cx, cz, bw / 2, bd / 2, 4)) continue;
          addBuilding(cx, cz, bw, bd, bh);
        } else if (kind === 'container' || kind === 'stack') {
          if (!free(cx, cz, alongX ? 3 : 1.2, alongX ? 1.2 : 3, 3.5)) continue;
          addContainer(cx, cz, alongX, Math.floor(R() * containerColors.length), kind === 'stack');
        } else if (kind === 'crate') {
          if (!free(cx, cz, 0.8, 0.8, 2.5)) continue;
          addCrate(cx, cz, R() < 0.3);
          if (R() < 0.6 && free(cx + 1.4, cz, 0.6, 0.6, 0.2)) addCrate(cx + 1.4, cz, false);
        } else if (kind === 'barrier') {
          if (!free(cx, cz, alongX ? 1.6 : 0.6, alongX ? 0.6 : 1.6, 3)) continue;
          addBarrier(cx, cz, alongX);
        } else if (kind === 'barrels') {
          if (!free(cx, cz, 1.2, 1.2, 3)) continue;
          addBarrel(cx, cz, Math.floor(R() * 3)); addBarrel(cx + 0.9, cz + 0.1, Math.floor(R() * 3)); addBarrel(cx + 0.4, cz + 0.85, Math.floor(R() * 3));
          claim(cx, cz, 1.2, 1.2);
        } else if (kind === 'tree') {
          if (!free(cx, cz, 0.6, 0.6, 3)) continue;
          addTree(cx, cz, 1.3 + R() * 0.5, true);
        }
        n++;
      }
    }
    // skyline: trees outside the walls and distant buildings
    for (i = 0; i < 40; i++) {
      var ang = R() * TAU, rad = ARENA + 6 + R() * 50;
      addTree(Math.cos(ang) * rad, Math.sin(ang) * rad, 2.2 + R() * 1.6, false);
    }
    for (i = 0; i < 10; i++) {
      var a3 = (i / 10) * TAU + R() * 0.4, r3 = 64 + R() * 18;
      var cw = 10 + R() * 8, chh = 3 * Math.round((12 + R() * 14) / 3), cd = 10 + R() * 8;
      var cb = bldMesh(cw, chh, cd, Math.floor(RB() * BLD_TEX.length), 6);
      cb.position.set(Math.cos(a3) * r3, chh / 2, Math.sin(a3) * r3); cb.castShadow = true; scene.add(cb);
    }
    for (i = 0; i < 30; i++) {
      var a2 = (i / 30) * TAU + R() * 0.3, r2 = 100 + R() * 55;
      var bw = 14 + R() * 18, bh = 9 * Math.round((22 + R() * 34) / 9), bd = 14 + R() * 18;
      var b = bldMesh(bw, bh, bd, Math.floor(RB() * BLD_TEX.length), 9);
      b.position.set(Math.cos(a2) * r2, bh / 2, Math.sin(a2) * r2); scene.add(b);
    }
  })();

  var clouds = [];
  (function buildClouds() {
    var R = rng(77), mat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, transparent: true, opacity: 0.9 });
    for (var i = 0; i < 14; i++) {
      var m = new THREE.Mesh(new THREE.BoxGeometry(14 + R() * 18, 3, 7 + R() * 9), mat);
      m.position.set((R() * 2 - 1) * 200, 52 + R() * 16, (R() * 2 - 1) * 200);
      scene.add(m); clouds.push(m);
    }
  })();

  /* ---------- blocky characters ---------- */
  var faceCache = {};
  function faceTex(kind) {
    if (faceCache[kind]) return faceCache[kind];
    var c = document.createElement('canvas'); c.width = c.height = 64;
    var g = c.getContext('2d');
    g.fillStyle = '#f2c23c'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#14181f'; g.strokeStyle = '#14181f'; g.lineCap = 'round';
    if (kind === 'angry') {
      g.fillRect(17, 26, 9, 10); g.fillRect(38, 26, 9, 10);
      g.lineWidth = 5; g.beginPath(); g.moveTo(12, 18); g.lineTo(28, 25); g.moveTo(52, 18); g.lineTo(36, 25); g.stroke();
      g.lineWidth = 4; g.beginPath(); g.arc(32, 54, 10, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    } else {
      g.fillRect(18, 20, 8, 12); g.fillRect(38, 20, 8, 12);
      g.lineWidth = 5; g.beginPath(); g.arc(32, 34, 17, Math.PI * 0.15, Math.PI * 0.85); g.stroke();
    }
    var t = new THREE.CanvasTexture(c);
    t.magFilter = THREE.NearestFilter;
    faceCache[kind] = t;
    return t;
  }

  function makeBlocky(o) {
    var mats = [], meshes = [];
    function M(c) { var m = new THREE.MeshLambertMaterial({ color: c }); mats.push(m); return m; }
    function box(w, h, d, m, part) {
      var me = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      me.userData.part = part; me.castShadow = true; meshes.push(me); return me;
    }
    var skin = 0xf2c23c;
    var legH = 0.8 * S, legW = 0.38 * S, torsoH = 0.9 * S, torsoW = 0.8 * S, torsoD = 0.42 * S;
    var armW = 0.34 * S, armH = 0.9 * S, headS = 0.56 * S;
    var g = new THREE.Group();
    var hips = new THREE.Group(); hips.position.y = legH; g.add(hips);       // 腰(全身の上下動)
    var upper = new THREE.Group(); hips.add(upper);                          // 上半身(前傾・ひねり)

    var torso = box(torsoW, torsoH, torsoD, M(o.shirt), 'body');
    torso.position.y = torsoH / 2; upper.add(torso);
    var vest = box(torsoW + 0.05, torsoH * 0.62, torsoD + 0.05, M(o.vest), 'body');
    vest.position.y = torsoH * 0.6; upper.add(vest);
    var belt = box(torsoW + 0.05, 0.09 * S, torsoD + 0.05, M(0x3b2f24), 'body');
    belt.position.y = 0.07 * S; upper.add(belt);

    var neck = new THREE.Group(); neck.position.y = torsoH + 0.02; upper.add(neck);
    var sm = M(skin);
    var fm = new THREE.MeshLambertMaterial({ map: faceTex(o.face) }); mats.push(fm);
    var head = box(headS, headS, headS, [sm, sm, sm, sm, fm, sm], 'head');
    head.position.y = headS / 2; neck.add(head);
    if (o.helmet !== undefined) {
      var cap = box(headS * 1.1, headS * 0.3, headS * 1.1, M(o.helmet), 'head');
      cap.position.y = headS - headS * 0.11; neck.add(cap);
      if (o.brim) { var br = box(headS * 1.1, headS * 0.06, headS * 0.35, M(o.helmet), 'head'); br.position.set(0, cap.position.y - headS * 0.12, headS * 0.62); neck.add(br); }
    }

    // 2関節の手足(付け根 + ひじ/ひざ)
    function limb(parent, x, y, w, len, split, colorA, colorB) {
      var top = new THREE.Group(); top.position.set(x, y, 0); parent.add(top);
      var l1 = len * split, l2 = len - l1;
      var a = box(w, l1 + 0.03, w, M(colorA), 'body'); a.position.y = -l1 / 2; top.add(a);
      var low = new THREE.Group(); low.position.y = -l1; top.add(low);
      var b = box(w * 0.94, l2, w * 0.94, M(colorB), 'body'); b.position.y = -l2 / 2; low.add(b);
      return { top: top, low: low, len2: l2 };
    }
    var lL = limb(hips, -(legW / 2 + 0.01), 0, legW, legH, 0.5, o.pants, o.pants);
    var lR = limb(hips, (legW / 2 + 0.01), 0, legW, legH, 0.5, o.pants, o.pants);
    var sy = torsoH - 0.04;
    var aL = limb(upper, -(torsoW / 2 + armW / 2 + 0.01), sy, armW, armH, 0.5, o.shirt, skin);
    var aR = limb(upper, (torsoW / 2 + armW / 2 + 0.01), sy, armW, armH, 0.5, o.shirt, skin);

    var gun = new THREE.Group();
    var gb = new THREE.Mesh(new THREE.BoxGeometry(0.12 * S, 0.62 * S, 0.14 * S), new THREE.MeshLambertMaterial({ color: 0x2a2f3a }));
    gb.castShadow = true; gun.add(gb);
    var gm = new THREE.Mesh(new THREE.BoxGeometry(0.1 * S, 0.12 * S, 0.1 * S), new THREE.MeshLambertMaterial({ color: 0xf2c23c }));
    gm.position.set(0, 0.05 * S, 0.12 * S); gun.add(gm);
    gun.position.set(0, -aR.len2 - 0.12 * S, 0);
    aR.low.add(gun);

    return { group: g, hips: hips, upper: upper, neck: neck, head: head, torso: torso, legH: legH,
      legL: lL.top, legR: lR.top, kneeL: lL.low, kneeR: lR.low, armL: aL.top, armR: aR.top, elbowL: aL.low, elbowR: aR.low,
      mats: mats, meshes: meshes,
      an: { px: null, pz: 0, py: 0, vf: 0, vs: 0, vy: 0, ph: Math.random() * 6, aim: 0, el: 0, crouch: 0, air: 0, recoil: 0, flinch: 0, swing: 0, t: Math.random() * 9 } };
  }
  function setEmissive(ch, hex) { for (var i = 0; i < ch.mats.length; i++) ch.mats[i].emissive.setHex(hex); }

  /* 実際の移動量から歩き方を決める。o = { aim: 仰角(構えないならnull), crouch, air, lean } */
  function animateChar(ch, dt, o) {
    var a = ch.an, g = ch.group, p = g.position, sc = g.scale.y || 1;
    if (a.px === null || Math.hypot(p.x - a.px, p.z - a.pz) > 3) { a.px = p.x; a.pz = p.z; a.py = p.y; }
    var idt = 1 / Math.max(dt, 0.001), vx = (p.x - a.px) * idt, vz = (p.z - a.pz) * idt, vy = (p.y - a.py) * idt;
    a.px = p.x; a.pz = p.z; a.py = p.y;
    var sn = Math.sin(g.rotation.y), cs = Math.cos(g.rotation.y), k = Math.min(1, dt * 9);
    a.vf += (vx * sn + vz * cs - a.vf) * k;   // 前後
    a.vs += (vx * cs - vz * sn - a.vs) * k;   // 左右
    a.vy = vy;
    var sp = Math.hypot(a.vf, a.vs), amp = Math.min(1, sp / 5), run = clamp((sp - 4) / 4, 0, 1);
    var f = sp > 0.05 ? a.vf / sp : 0, side = sp > 0.05 ? a.vs / sp : 0;
    a.ph += sp * dt * TAU / ((1.7 + run * 1.1) * sc); a.t += dt;
    a.aim += ((o.aim === null ? 0 : 1) - a.aim) * Math.min(1, dt * 8);
    if (o.aim !== null) a.el += (o.aim - a.el) * Math.min(1, dt * 12);
    a.crouch += ((o.crouch ? 1 : 0) - a.crouch) * Math.min(1, dt * 8);
    a.air += ((o.air ? 1 : 0) - a.air) * Math.min(1, dt * 10);
    a.recoil = Math.max(0, a.recoil - dt * 8); a.flinch = Math.max(0, a.flinch - dt * 4.5); a.swing = Math.max(0, a.swing - dt * 3.2);
    var ground = 1 - a.air, ext = [], sw = f < -0.3 ? -1 : 1;
    [[ch.legL, ch.kneeL, 0, -1], [ch.legR, ch.kneeR, Math.PI, 1]].forEach(function (L) {
      var ph = a.ph + L[2];
      var hip = -Math.sin(ph) * (0.6 + 0.3 * run) * amp * f;
      var knee = amp * (0.12 + (0.8 + 0.9 * run) * Math.max(0, Math.cos(ph) * sw));
      hip = hip * ground - a.crouch * (L[3] < 0 ? 1.25 : 0.35) - a.air * (L[3] < 0 ? 0.8 : 0.2);
      knee = knee * ground + a.crouch * (L[3] < 0 ? 1.45 : 1.75) + a.air * (L[3] < 0 ? 1.3 : 0.7) + 0.04;
      L[0].rotation.x = hip; L[0].rotation.z = Math.sin(ph) * 0.28 * amp * side * ground + L[3] * 0.03;
      L[1].rotation.x = knee;
      var half = ch.legH / 2;
      ext.push(half * Math.cos(hip) + half * Math.max(0, Math.cos(hip + knee)));
    });
    // 低い方の足が地面に着くように腰を上下させる
    var breath = Math.sin(a.t * 2.2) * (1 - amp);
    ch.hips.position.y = lerp(Math.max(ext[0], ext[1]), ch.legH, a.air) + breath * 0.008;
    var lean = a.vf * 0.028 + a.crouch * 0.12 + (o.lean || 0) * amp - a.flinch * 0.3 - a.recoil * 0.05 + breath * 0.012;
    var twist = Math.sin(a.ph) * 0.1 * amp * (1 - a.aim * 0.7);
    ch.upper.rotation.x = lean; ch.upper.rotation.y = twist; ch.upper.rotation.z = -a.vs * 0.02 + Math.sin(a.ph) * 0.03 * amp;
    var el = a.el;
    ch.neck.rotation.x = -el * 0.6 * a.aim - lean * 0.7 - a.flinch * 0.35;
    ch.neck.rotation.y = -twist + Math.sin(a.t * 0.7) * 0.25 * (1 - a.aim) * (1 - amp);
    // 腕: 下ろして振る姿勢と、両手で構える姿勢を混ぜる
    var swing = Math.sin(a.ph) * (0.55 + 0.5 * run) * amp * (f < -0.3 ? -1 : 1), bend = -0.25 - run * 1.0;
    var t = a.aim;
    ch.armR.rotation.x = lerp(-swing - 0.15, -1.3 - el - lean - a.recoil * 0.22, t);
    ch.armR.rotation.y = 0; ch.armR.rotation.z = lerp(0.06, -0.08, t);
    ch.elbowR.rotation.x = lerp(bend, -0.27 - a.recoil * 0.25, t);
    ch.armL.rotation.x = lerp(swing, -1.15 - el - lean - a.recoil * 0.15, t);
    ch.armL.rotation.y = 0; ch.armL.rotation.z = lerp(-0.06, 0.62, t);
    ch.elbowL.rotation.x = lerp(bend, -0.45, t);
    if (a.swing > 0) { // 近接攻撃: 振りかぶって叩きつける
      var q = 1 - a.swing, x = q < 0.3 ? lerp(-0.5, -2.9, q / 0.3) : lerp(-2.9, -0.4, Math.min(1, (q - 0.3) / 0.3));
      ch.armR.rotation.x = x; ch.elbowR.rotation.x = -0.4; ch.upper.rotation.x = lean + (q < 0.3 ? -0.15 : 0.3);
    }
  }

  /* 倒れる動き */
  var corpses = [], blasting = false;
  function addCorpse(ch, head, scale) {
    setEmissive(ch, 0x000000);
    ch.group.rotation.order = 'YXZ';
    var dir = (head || Math.random() < 0.7) ? -1 : 1;  // -1: あおむけ / 1: うつぶせ
    function r(m) { return (Math.random() - 0.5) * m; }
    corpses.push({ ch: ch, t: 0, dir: dir, w: head ? 1.6 : 0.3, y: ch.group.position.y, roll: r(0.35), scale: scale,
      pose: [[ch.upper, dir * 0.15, r(0.5)], [ch.neck, dir * 0.45, r(0.9)], [ch.armL, r(1.8) - 0.5, -0.5 - Math.random()], [ch.armR, r(1.8) - 0.5, 0.5 + Math.random()],
        [ch.elbowL, -Math.random(), 0], [ch.elbowR, -Math.random(), 0], [ch.legL, r(0.6), -Math.random() * 0.25], [ch.legR, r(0.6), Math.random() * 0.25],
        [ch.kneeL, Math.random() * 0.7, 0], [ch.kneeR, Math.random() * 0.7, 0]] });
    while (corpses.length > 12) scene.remove(corpses.shift().ch.group);
  }
  function updateCorpses(dt) {
    for (var i = corpses.length - 1; i >= 0; i--) {
      var c = corpses[i], g = c.ch.group; c.t += dt;
      var ang = g.rotation.x;
      if (!c.done) {
        c.w += (1.5 + 9 * Math.abs(Math.sin(ang))) * dt; ang += c.dir * c.w * dt;
        if (Math.abs(ang) >= 1.52) {
          ang = c.dir * 1.52;
          if (c.w > 2) c.w *= -0.22; else c.done = true;   // 地面で小さくはずむ
        }
        g.rotation.x = ang;
      }
      var k = Math.min(1, dt * 7);
      for (var j = 0; j < c.pose.length; j++) { var q = c.pose[j]; q[0].rotation.x += (q[1] - q[0].rotation.x) * k; q[0].rotation.z += (q[2] - q[0].rotation.z) * k; }
      c.ch.hips.position.y += (c.ch.legH - c.ch.hips.position.y) * k;
      g.rotation.z += (c.roll - g.rotation.z) * k;
      var down = Math.abs(Math.sin(ang));
      g.position.y = c.y * (1 - down) + 0.2 * c.scale * down - Math.max(0, c.t - 3) * 0.5;
      if (c.t > 4) { scene.remove(g); corpses.splice(i, 1); }
    }
  }

  var avatar = makeBlocky({ shirt: 0x2f7de1, pants: 0x3a3f4b, face: 'smile', vest: 0xd9dde3, helmet: 0x1d4f94, brim: true });
  avatar.group.visible = false;
  scene.add(avatar.group);

  /* ---------- weapons ---------- */
  var WEAPONS = [
    { id: 'rifle', name: 'ブロックライフル', short: 'ライフル', mag: 30, reserve: 150, rate: 0.095, auto: true, dmg: 34, head: 3, pellets: 1, spread: 0.006, reload: 1.5,
      kick: 0.5, kickUp: 0.004, adsFov: 56, pickup: 40, hip: [0.3, -0.28, -0.55], ads: [0, -0.125, -0.45] },
    { id: 'pistol', name: 'ピストル', short: 'ピストル', mag: 12, reserve: Infinity, rate: 0.2, auto: false, dmg: 45, head: 3, pellets: 1, spread: 0.003, reload: 1.1,
      kick: 0.7, kickUp: 0.011, adsFov: 62, pickup: 0, hip: [0.26, -0.24, -0.5], ads: [0, -0.1, -0.42] },
    { id: 'shotgun', name: 'ショットガン', short: 'ショットガン', mag: 6, reserve: 36, rate: 0.85, auto: false, dmg: 15, head: 2, pellets: 9, spread: 0.05, reload: 2.1,
      kick: 1.3, kickUp: 0.028, adsFov: 64, pickup: 12, hip: [0.3, -0.28, -0.55], ads: [0, -0.12, -0.5] },
    { id: 'sniper', name: 'スナイパー', short: 'スナイパー', mag: 5, reserve: 25, rate: 1.2, auto: false, dmg: 140, head: 3, pellets: 1, spread: 0.0015, reload: 2.4,
      kick: 1.4, kickUp: 0.045, adsFov: 16, pickup: 5, scope: true, hip: [0.3, -0.28, -0.55], ads: [0, -0.15, -0.5] },
    { id: 'rocket', name: 'ロケットランチャー', short: 'ロケット', mag: 1, reserve: 9, rate: 1.0, auto: false, dmg: 0, head: 1, pellets: 1, spread: 0.0, reload: 2.2, rocket: true,
      kick: 1.6, kickUp: 0.05, adsFov: 62, pickup: 2, hip: [0.28, -0.24, -0.5], ads: [0.0, -0.15, -0.5] }
  ];

  var view = new THREE.Group();
  camera.add(view);
  var viewModels = [];
  (function buildViewModels() {
    var skin = 0xf2c23c, sleeve = 0x2f7de1;
    function make() { var g = new THREE.Group(); g.visible = false; view.add(g); return g; }
    function vb(g, w, h, d, c, x, y, z, rx, ry) {
      var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: c }));
      m.position.set(x, y, z); if (rx) m.rotation.x = rx; if (ry) m.rotation.y = ry; g.add(m); return m;
    }
    function vc(g, r, len, c, x, y, z) {
      var m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 14), new THREE.MeshLambertMaterial({ color: c }));
      m.rotation.x = Math.PI / 2; m.position.set(x, y, z); g.add(m); return m;
    }
    function hands(g, rx, ry, rz, lx, ly, lz) {
      vb(g, 0.13, 0.13, 0.5, sleeve, rx + 0.03, ry - 0.04, rz + 0.27, 0.2);
      vb(g, 0.12, 0.12, 0.12, skin, rx, ry, rz);
      vb(g, 0.12, 0.12, 0.5, sleeve, lx - 0.12, ly - 0.05, lz + 0.28, 0.1, 0.5);
      vb(g, 0.12, 0.12, 0.12, skin, lx, ly, lz);
    }
    function finish(g, mx, my, mz, size) {
      var mz2 = new THREE.Object3D(); mz2.position.set(mx, my, mz); g.add(mz2); g.muzzle = mz2;
      var fl = new THREE.Mesh(new THREE.BoxGeometry(size, size, 0.05), new THREE.MeshBasicMaterial({ color: 0xffe27a }));
      fl.position.set(mx, my, mz - 0.03); fl.visible = false; g.add(fl); g.flash = fl;
      viewModels.push(g);
    }
    var g;
    // rifle
    g = make();
    vb(g, 0.09, 0.13, 0.5, 0x2a2f3a, 0, 0, 0);
    vb(g, 0.05, 0.03, 0.42, 0x3a404d, 0, 0.08, -0.02);
    vb(g, 0.1, 0.1, 0.28, 0x3a404d, 0, -0.005, -0.28);
    vb(g, 0.04, 0.04, 0.2, 0x555c6b, 0, 0.02, -0.5);
    vb(g, 0.03, 0.05, 0.04, 0x14161b, 0, 0.12, -0.2);
    vb(g, 0.03, 0.05, 0.04, 0x14161b, 0, 0.12, 0.12);
    vb(g, 0.07, 0.2, 0.1, 0xd48a2c, 0, -0.15, 0.04, 0.15);
    vb(g, 0.07, 0.14, 0.3, 0x2a2f3a, 0, -0.02, 0.38);
    vb(g, 0.07, 0.14, 0.07, 0x2a2f3a, 0, -0.12, 0.2, 0.25);
    hands(g, 0.02, -0.09, 0.2, 0.0, -0.09, -0.3);
    finish(g, 0, 0.02, -0.62, 0.16);
    // pistol
    g = make();
    vb(g, 0.065, 0.08, 0.3, 0x555c6b, 0, 0.03, -0.05);
    vb(g, 0.06, 0.06, 0.28, 0x2a2f3a, 0, -0.03, -0.04);
    vb(g, 0.06, 0.16, 0.08, 0x2a2f3a, 0, -0.12, 0.08, 0.25);
    vb(g, 0.035, 0.035, 0.06, 0x111318, 0, 0.03, -0.22);
    vb(g, 0.02, 0.025, 0.02, 0x111318, 0, 0.085, -0.17);
    vb(g, 0.02, 0.025, 0.02, 0x111318, 0, 0.085, 0.08);
    hands(g, 0.0, -0.13, 0.09, 0.04, -0.14, 0.1);
    finish(g, 0, 0.03, -0.25, 0.11);
    // shotgun
    g = make();
    vc(g, 0.03, 0.8, 0x2a2f3a, 0, 0.03, -0.35);
    vc(g, 0.028, 0.6, 0x3a404d, 0, -0.025, -0.25);
    vb(g, 0.08, 0.12, 0.25, 0x2a2f3a, 0, 0, 0.12);
    vb(g, 0.09, 0.08, 0.22, 0x7a4a24, 0, -0.03, -0.32);
    vb(g, 0.07, 0.14, 0.35, 0x7a4a24, 0, -0.04, 0.4);
    vb(g, 0.02, 0.03, 0.02, 0xf2c23c, 0, 0.07, -0.74);
    hands(g, 0.0, -0.1, 0.2, 0.0, -0.06, -0.32);
    finish(g, 0, 0.03, -0.78, 0.22);
    // sniper
    g = make();
    vb(g, 0.07, 0.11, 0.8, 0x23272f, 0, 0, 0);
    vc(g, 0.022, 0.5, 0x2a2f3a, 0, 0.02, -0.62);
    vb(g, 0.05, 0.05, 0.08, 0x14161b, 0, 0.02, -0.9);
    vc(g, 0.04, 0.32, 0x15171c, 0, 0.13, -0.05);
    vc(g, 0.05, 0.04, 0x15171c, 0, 0.13, -0.22);
    vb(g, 0.02, 0.05, 0.04, 0x15171c, 0, 0.09, -0.12);
    vb(g, 0.02, 0.05, 0.04, 0x15171c, 0, 0.09, 0.06);
    vb(g, 0.03, 0.03, 0.08, 0xb8bcc4, 0.06, 0.03, 0.12);
    vb(g, 0.07, 0.15, 0.4, 0x3b4a3a, 0, -0.03, 0.5);
    vb(g, 0.06, 0.12, 0.1, 0x14161b, 0, -0.1, 0.05);
    hands(g, 0.0, -0.1, 0.26, 0.0, -0.07, -0.2);
    finish(g, 0, 0.02, -0.95, 0.2);
    // rocket launcher
    g = make();
    vc(g, 0.09, 0.9, 0x4b5a3a, 0, 0.02, -0.2);
    vb(g, 0.2, 0.2, 0.1, 0x2a2f3a, 0, 0.02, -0.68);
    vb(g, 0.16, 0.16, 0.08, 0x2a2f3a, 0, 0.02, 0.28);
    vb(g, 0.03, 0.08, 0.05, 0x14161b, 0, 0.14, -0.2);
    vb(g, 0.05, 0.14, 0.05, 0x2a2f3a, 0, -0.1, -0.15);
    vb(g, 0.05, 0.14, 0.05, 0x2a2f3a, 0, -0.1, 0.1);
    g.warhead = vb(g, 0.12, 0.12, 0.16, 0xff8a3d, 0, 0.02, -0.82);
    hands(g, 0.0, -0.17, 0.1, 0.0, -0.17, -0.15);
    finish(g, 0, 0.02, -0.92, 0.3);
  })();

  /* ---------- state ---------- */
  var state = 'menu', ovMode = 'menu', lockGranted = false, muted = false, thirdPerson = false;
  var keys = {}, mouse = { down: false, right: false };
  var P = {}, G = {}, ws = [];
  var enemies = [], pickups = [], debris = [], tracers = [], rockets = [], explosions = [];
  var score = 0, best = 0, vigA = 0, hitT = 0, bannerT = 0, flashT = 0, orbitA = 0, time = 0, last = performance.now(), shake = 0, stepAcc = 0, sprintNow = false;
  try { best = parseInt(localStorage.getItem('blockfps-best') || '0', 10) || 0; } catch (e) {}

  var DIFFS = { easy: { dmg: 0.6, acc: 0.75, hp: 0.85, react: 0.7, score: 0.7, name: 'やさしい' },
    normal: { dmg: 1, acc: 1, hp: 1, react: 0.45, score: 1, name: 'ふつう' },
    hard: { dmg: 1.4, acc: 1.2, hp: 1.2, react: 0.28, score: 1.5, name: 'むずかしい' } };
  var DF = DIFFS.normal, M = {}, ST = {}, nades = [], dirMarks = [];
  try { var sd = localStorage.getItem('blockfps-diff'); if (DIFFS[sd]) $('diff').value = sd; } catch (e) {}
  function resetMods() { M = { dmg: 1, head: 1, reload: 1, mag: 1, speed: 1, maxHp: 100, leech: 0, blast: 1 }; }
  resetMods();
  var OWN = null, ATT = [{}, {}, {}, {}, {}], BAG = {}, loot = [], heli = null, chute = null;   // OWN = null なら全武器を所持
  function owns(i) { return !OWN || !!OWN[i]; }
  function magOf(i) { return Math.round(WEAPONS[i].mag * (WEAPONS[i].rocket ? 1 : M.mag) * (ATT[i].mag === 'ext' || ATT[i].mag === 'extq' ? 1.4 : 1)); }
  function reloadTime(i) { return WEAPONS[i].reload * M.reload * (ATT[i].mag === 'quick' ? 0.65 : (ATT[i].mag === 'extq' ? 0.75 : 1)); }
  function fovOf(m) { return 2 * Math.atan(Math.tan(37.5 * Math.PI / 180) / m) * 180 / Math.PI; }
  function wstat(i) {
    var a = ATT[i], w = WEAPONS[i];
    if (!a.sight && !a.muzzle && !a.grip && !a.stock && !a.mag && !a.side) return w;
    var o = {}; for (var k in w) o[k] = w[k];
    var mg = a.sight ? sightMag(i) : 0;
    if (a.sight) {
      if (mg >= 2) { o.adsFov = fovOf(mg); o.scope = mg >= 4; }
      else { o.scope = false; if (w.scope) o.adsFov = 42; o.spread *= 0.85; }
    } else if (a.side && SIDEON[i] && w.scope) { o.scope = false; o.adsFov = 46; }
    if (a.muzzle === 'comp') { o.kick *= 0.65; o.kickUp *= 0.6; }
    if (a.muzzle === 'flash') { o.kick *= 0.9; o.kickUp *= 0.85; o.noFlash = true; }
    if (a.muzzle === 'supp') { o.quiet = true; o.noFlash = true; o.spread *= 0.95; }
    if (a.muzzle === 'brake') { o.kick *= 0.75; o.kickUp *= 0.75; }
    if (a.grip === 'vert') { o.kickUp *= 0.72; }
    if (a.grip === 'angled') { o.yawKick = 0.45; o.kick *= 0.9; }
    if (a.grip === 'thumb') { o.adsSpd = 1.7; }
    if (a.grip === 'light') { o.spread *= (w.auto ? 0.9 : 0.7); }
    if (a.stock === 'tac') { o.kick *= 0.9; o.kickUp *= 0.9; o.adsSpd = (o.adsSpd || 1) * 1.2; }
    if (a.stock === 'cheek') { o.kickUp *= 0.8; o.spread *= 0.85; }
    return o;
  }
  function resetWeapons() {
    ws = WEAPONS.map(function (w, i) { return { mag: magOf(i), reserve: w.reserve }; });
  }
  function resetGame() {
    var i;
    for (i = 0; i < enemies.length; i++) scene.remove(enemies[i].ch.group);
    for (i = 0; i < pickups.length; i++) scene.remove(pickups[i].g);
    for (i = 0; i < debris.length; i++) scene.remove(debris[i].m);
    for (i = 0; i < tracers.length; i++) scene.remove(tracers[i].m);
    for (i = 0; i < rockets.length; i++) scene.remove(rockets[i].m);
    for (i = 0; i < explosions.length; i++) scene.remove(explosions[i].m);
    for (i = 0; i < nades.length; i++) scene.remove(nades[i].m);
    for (i = 0; i < corpses.length; i++) scene.remove(corpses[i].ch.group);
    corpses.length = 0; blasting = false;
    for (i = 0; i < enemies.length; i++) if (enemies[i].laser) scene.remove(enemies[i].laser);
    enemies = []; pickups = []; debris = []; tracers = []; rockets = []; explosions = []; nades = [];
    resetMods();
    DF = (NET && NET.on) ? DIFFS.normal : (DIFFS[$('diff').value] || DIFFS.normal);
    ST = { kills: 0, heads: 0, shots: 0, hits: 0, combo: 0, comboT: 0, best: 0, t: 0, hurtT: 0 };
    $('feed').textContent = ''; $('combo').textContent = ''; $('dirs').textContent = ''; $('boss').hidden = true; $('upg').hidden = true; dirMarks = [];
    resetWeapons();
    P = { x: 0, z: 0, y: 0, vx: 0, vz: 0, vy: 0, yaw: 0, pitch: 0, hp: 100, cool: 0, reload: 0, w: 0, swap: 0, ads: 0, fireLatch: false,
      onGround: true, heat: 0, bob: 0, walk: 0, mv: 0, speed: 0, recoil: 0, gas: 100, hook: null, hookCool: 0, hookLatch: false, nades: 3, nadeCool: 0, eye: EYE, crouch: false, slide: 0, boost: 0, use: null, thSel: 0 };
    G = { wave: 0, toSpawn: 0, queue: [], spawnT: 0, nextWaveT: 1.2, waveActive: false };
    score = 0; vigA = 0; hitT = 0; bannerT = 0; shake = 0;
  }
  resetGame();

  /* ---------- collision & rays ---------- */

  function pushOut(o, r, feet) {
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i];
      if (feet >= b.maxy - 0.1 || feet + 1.7 <= b.miny) continue;
      var cx = Math.max(b.minx, Math.min(o.x, b.maxx)), cz = Math.max(b.minz, Math.min(o.z, b.maxz));
      var dx = o.x - cx, dz = o.z - cz, d2 = dx * dx + dz * dz;
      if (d2 < r * r) {
        if (d2 > 1e-8) {
          var d = Math.sqrt(d2); o.x += dx / d * (r - d); o.z += dz / d * (r - d);
        } else {
          var l = o.x - b.minx, rr = b.maxx - o.x, t = o.z - b.minz, bt = b.maxz - o.z, m = Math.min(l, rr, t, bt);
          if (m === l) o.x = b.minx - r; else if (m === rr) o.x = b.maxx + r; else if (m === t) o.z = b.minz - r; else o.z = b.maxz + r;
        }
      }
    }
  }
  function groundAt(x, z, y) {
    var h = 0;
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i];
      if (x > b.minx - 0.1 && x < b.maxx + 0.1 && z > b.minz - 0.1 && z < b.maxz + 0.1 && b.maxy <= y + 0.15 && b.maxy > h) h = b.maxy;
    }
    return h;
  }
  function rayBoxes(ox, oy, oz, dx, dy, dz, maxT) {
    var best = maxT;
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i], tmin = 0, tmax = best, t1, t2, s;
      if (Math.abs(dx) < 1e-9) { if (ox < b.minx || ox > b.maxx) continue; }
      else { t1 = (b.minx - ox) / dx; t2 = (b.maxx - ox) / dx; if (t1 > t2) { s = t1; t1 = t2; t2 = s; } if (t1 > tmin) tmin = t1; if (t2 < tmax) tmax = t2; if (tmin > tmax) continue; }
      if (Math.abs(dy) < 1e-9) { if (oy < b.miny || oy > b.maxy) continue; }
      else { t1 = (b.miny - oy) / dy; t2 = (b.maxy - oy) / dy; if (t1 > t2) { s = t1; t1 = t2; t2 = s; } if (t1 > tmin) tmin = t1; if (t2 < tmax) tmax = t2; if (tmin > tmax) continue; }
      if (Math.abs(dz) < 1e-9) { if (oz < b.minz || oz > b.maxz) continue; }
      else { t1 = (b.minz - oz) / dz; t2 = (b.maxz - oz) / dz; if (t1 > t2) { s = t1; t1 = t2; t2 = s; } if (t1 > tmin) tmin = t1; if (t2 < tmax) tmax = t2; if (tmin > tmax) continue; }
      if (tmin < best) best = tmin;
    }
    return best;
  }

  /* ---------- audio ---------- */
  var AC = null, noiseBuf = null, OUT = null;
  function initAudio() {
    if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
    try {
      AC = new (window.AudioContext || window.webkitAudioContext)();
      OUT = AC.createDynamicsCompressor(); OUT.threshold.value = -14; OUT.ratio.value = 6; OUT.connect(AC.destination);
      noiseBuf = AC.createBuffer(1, AC.sampleRate * 0.25, AC.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
    } catch (e) { AC = null; }
  }
  function tone(f0, f1, dur, type, vol) {
    if (!AC || muted) return;
    try {
      var t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(OUT); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) {}
  }
  function noise(vol, cutoff) {
    if (!AC || muted || !noiseBuf) return;
    try {
      var s = AC.createBufferSource(), g = AC.createGain(), f = AC.createBiquadFilter();
      s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.value = cutoff || 2400; g.gain.value = vol;
      s.connect(f); f.connect(g); g.connect(OUT); s.start();
    } catch (e) {}
  }
  function sfxWeapon(id, quiet) {
    if (quiet) { noise(0.05, 1600); tone(150, 60, 0.05, 'square', 0.02); return; }
    if (id === 'rifle') { noise(0.22); tone(190, 50, 0.07, 'square', 0.07); }
    else if (id === 'pistol') { noise(0.18, 3200); tone(260, 70, 0.06, 'square', 0.06); }
    else if (id === 'shotgun') { noise(0.5, 1800); tone(120, 40, 0.22, 'sawtooth', 0.14); }
    else if (id === 'sniper') { noise(0.42, 3600); tone(120, 30, 0.38, 'sawtooth', 0.18); tone(2200, 500, 0.05, 'square', 0.04); }
    else { tone(170, 60, 0.45, 'sawtooth', 0.14); noise(0.3, 900); }
  }
  function sfxEnemyShot(dist, x, z) {
    if (!AC || muted || !noiseBuf) return;
    var v = Math.max(0.03, 0.22 * (1 - dist / 55)), pan = 0;
    if (x !== undefined) pan = clamp(((x - P.x) * Math.cos(P.yaw) - (z - P.z) * Math.sin(P.yaw)) / (dist || 1), -1, 1);
    try {
      var s = AC.createBufferSource(), g = AC.createGain(), f = AC.createBiquadFilter();
      s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.value = Math.max(500, 3000 - dist * 55); g.gain.value = v;
      s.connect(f); f.connect(g);
      if (AC.createStereoPanner) { var p = AC.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(OUT); } else g.connect(OUT);
      s.start();
    } catch (e) {}
  }
  function sfxHead() { tone(1700, 1100, 0.09, 'triangle', 0.12); }
  var lastHitSfx = 0;
  function sfxHit() { if (time - lastHitSfx < 0.04) return; lastHitSfx = time; tone(900, 600, 0.04, 'square', 0.05); }
  function sfxKill() { tone(430, 130, 0.3, 'square', 0.11); }
  function sfxHurt() { tone(130, 60, 0.16, 'sawtooth', 0.18); }
  function sfxPickup() { tone(600, 1200, 0.14, 'triangle', 0.1); }
  function sfxReload() { tone(300, 200, 0.05, 'square', 0.05); setTimeout(function () { tone(240, 360, 0.06, 'square', 0.05); }, 700); }
  function sfxExplosion(vol) { noise(vol, 700); tone(90, 28, 0.55, 'sawtooth', vol * 0.9); }
  function sfxStep() { noise(0.03, 500); tone(95, 55, 0.05, 'sine', 0.04); }

  /* ---------- effects ---------- */
  var tracerGeo = new THREE.BoxGeometry(1, 1, 1), tracerMats = {};
  function addTracer(a, b, color) {
    var mat = tracerMats[color] || (tracerMats[color] = new THREE.MeshBasicMaterial({ color: color }));
    var len = a.distanceTo(b); if (len < 0.01) return;
    var m = new THREE.Mesh(tracerGeo, mat);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.lookAt(b); m.scale.set(0.03, 0.03, len);
    scene.add(m); tracers.push({ m: m, t: 0.06 });
  }
  var debGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2), debMats = {};
  function debMat(hex) { return debMats[hex] || (debMats[hex] = new THREE.MeshLambertMaterial({ color: hex })); }
  var sparkGeo = new THREE.BoxGeometry(0.06, 0.06, 0.06), sparkMat = new THREE.MeshBasicMaterial({ color: 0xffd35a });
  var fireMat = new THREE.MeshBasicMaterial({ color: 0xff9a2e }), smokeMat = new THREE.MeshLambertMaterial({ color: 0x777b82 });
  var casGeo = new THREE.BoxGeometry(0.06, 0.025, 0.025), casMat = new THREE.MeshLambertMaterial({ color: 0xd4a93a });
  function pushDebris(m, vx, vy, vz, life, floor, grav) {
    scene.add(m);
    debris.push({ m: m, vx: vx, vy: vy, vz: vz, rx: (Math.random() - 0.5) * 12, ry: (Math.random() - 0.5) * 12, life: life, floor: floor, grav: grav });
  }
  function burst(ch) {
    ch.group.updateMatrixWorld(true);
    var v = new THREE.Vector3();
    for (var k = 0; k < ch.meshes.length; k++) {
      var me = ch.meshes[k], mm = Array.isArray(me.material) ? me.material[0] : me.material, hex = mm.color.getHex();
      me.getWorldPosition(v);
      for (var i = 0; i < 2; i++) {
        var d = new THREE.Mesh(debGeo, debMat(hex)); d.castShadow = true;
        d.position.set(v.x + (Math.random() - 0.5) * 0.3, v.y + (Math.random() - 0.5) * 0.3, v.z + (Math.random() - 0.5) * 0.3);
        pushDebris(d, (Math.random() - 0.5) * 7, 2 + Math.random() * 5, (Math.random() - 0.5) * 7, 1.2, 0.1, 18);
      }
    }
  }
  function impact(p) {
    for (var i = 0; i < 5; i++) {
      var s = new THREE.Mesh(sparkGeo, sparkMat);
      s.position.copy(p);
      pushDebris(s, (Math.random() - 0.5) * 5, 1 + Math.random() * 4, (Math.random() - 0.5) * 5, 0.35, 0.02, 14);
    }
  }
  function ejectCasing() {
    var m = new THREE.Mesh(casGeo, casMat), v = new THREE.Vector3(0.08, 0.04, -0.05);
    viewModels[P.w].localToWorld(v); m.position.copy(v);
    var dir = new THREE.Vector3(1.8 + Math.random(), 1.6 + Math.random(), 0.4).applyQuaternion(camera.quaternion);
    pushDebris(m, dir.x, dir.y, dir.z, 1.6, 0.02, 16);
  }
  function updateFx(dt) {
    var i, t;
    for (i = tracers.length - 1; i >= 0; i--) {
      tracers[i].t -= dt;
      if (tracers[i].t <= 0) { scene.remove(tracers[i].m); tracers.splice(i, 1); }
    }
    for (i = debris.length - 1; i >= 0; i--) {
      t = debris[i];
      t.vy -= t.grav * dt; t.m.position.x += t.vx * dt; t.m.position.y += t.vy * dt; t.m.position.z += t.vz * dt;
      t.m.rotation.x += t.rx * dt; t.m.rotation.y += t.ry * dt;
      if (t.m.position.y < t.floor) { t.m.position.y = t.floor; t.vy *= -0.35; t.vx *= 0.7; t.vz *= 0.7; }
      t.life -= dt;
      if (t.life < 0.3) t.m.scale.setScalar(Math.max(0.01, t.life / 0.3));
      if (t.life <= 0) { scene.remove(t.m); debris.splice(i, 1); }
    }
    for (i = explosions.length - 1; i >= 0; i--) {
      t = explosions[i]; t.t += dt;
      var k = t.t / 0.4;
      t.m.scale.setScalar(0.6 + k * 3.6); t.m.material.opacity = Math.max(0, 0.95 * (1 - k));
      if (k >= 1) { scene.remove(t.m); t.m.material.dispose(); explosions.splice(i, 1); }
    }
    shake = Math.max(0, shake - dt * 2.4);
  }

  /* ---------- rockets & explosions ---------- */
  var rocketGeo = new THREE.BoxGeometry(0.14, 0.14, 0.5), flameGeo = new THREE.BoxGeometry(0.1, 0.1, 0.2), expGeo = new THREE.SphereGeometry(1, 14, 10);
  var rocketMat = new THREE.MeshLambertMaterial({ color: 0x2a2f3a });
  function fireRocket(origin, dir) {
    var target = origin.clone().add(dir.clone().multiplyScalar(40));
    var start = new THREE.Vector3(); viewModels[P.w].muzzle.getWorldPosition(start);
    if (thirdPerson) start.set(P.x, P.y + 1.4, P.z).add(dir.clone().multiplyScalar(0.8));
    var d = target.sub(start).normalize();
    var g = new THREE.Group();
    g.add(new THREE.Mesh(rocketGeo, rocketMat));
    var fl = new THREE.Mesh(flameGeo, fireMat); fl.position.z = 0.34; g.add(fl);
    g.position.copy(start); g.lookAt(start.clone().add(d)); scene.add(g);
    rockets.push({ m: g, p: start.clone(), d: d, life: 3, smokeT: 0 });
  }
  function explode(x, y, z, src) {
    var m = new THREE.Mesh(expGeo, new THREE.MeshBasicMaterial({ color: 0xffa42e, transparent: true, opacity: 0.95, fog: false }));
    m.position.set(x, y, z); scene.add(m); explosions.push({ m: m, t: 0 });
    for (var i = 0; i < 22; i++) {
      var s = new THREE.Mesh(sparkGeo, i % 3 === 0 ? sparkMat : fireMat); s.scale.setScalar(2.2); s.position.set(x, y, z);
      pushDebris(s, (Math.random() - 0.5) * 16, 2 + Math.random() * 9, (Math.random() - 0.5) * 16, 0.8, 0.05, 16);
    }
    for (var j = 0; j < 8; j++) {
      var sm = new THREE.Mesh(debGeo, smokeMat); sm.position.set(x + (Math.random() - 0.5), y + Math.random(), z + (Math.random() - 0.5));
      pushDebris(sm, (Math.random() - 0.5) * 2, 1 + Math.random() * 2, (Math.random() - 0.5) * 2, 1.0, 0.2, -1.5);
    }
    var list = enemies.slice(), R = 6.5 * M.blast;
    blasting = true; killSrc = src || 'rocket';
    for (var k = 0; k < list.length; k++) {
      var e = list[k], d = Math.sqrt((e.x - x) * (e.x - x) + (1 - y) * (1 - y) + (e.z - z) * (e.z - z));
      if (d < R) damageEnemy(e, (200 * (1 - d / R) + 20) * M.dmg, false, new THREE.Vector3(e.x, 1.6 * e.scale, e.z));
    }
    blasting = false;
    var pd = Math.sqrt((P.x - x) * (P.x - x) + (P.y + 1 - y) * (P.y + 1 - y) + (P.z - z) * (P.z - z));
    if (pd < 5) { if (src !== 'strike') damagePlayer(Math.round(55 * (1 - pd / 5)) + 5, x, z, 'blast'); }
    shake = Math.max(shake, clamp(1.2 - pd / 40, 0.15, 1.2));
    sfxExplosion(clamp(0.7 - pd / 90, 0.15, 0.7));
  }
  function updateRockets(dt) {
    for (var i = rockets.length - 1; i >= 0; i--) {
      var r = rockets[i], hitAt = null, sub = 3, stepLen = 48 * dt / sub;
      r.life -= dt;
      for (var s = 0; s < sub && !hitAt; s++) {
        var t = rayBoxes(r.p.x, r.p.y, r.p.z, r.d.x, r.d.y, r.d.z, stepLen);
        if (t < stepLen) { hitAt = r.p.clone().addScaledVector(r.d, Math.max(0, t - 0.05)); break; }
        r.p.addScaledVector(r.d, stepLen);
        if (r.p.y <= 0.1) { hitAt = r.p.clone(); hitAt.y = 0.1; break; }
        for (var e = 0; e < enemies.length; e++) {
          var en = enemies[e];
          if (Math.abs(en.x - r.p.x) < 0.7 * en.scale && Math.abs(en.z - r.p.z) < 0.7 * en.scale && r.p.y > 0 && r.p.y < 2.1 * en.scale) { hitAt = r.p.clone(); break; }
        }
      }
      if (!hitAt && r.life <= 0) hitAt = r.p.clone();
      r.m.position.copy(r.p);
      r.smokeT -= dt;
      if (r.smokeT <= 0 && !hitAt) {
        r.smokeT = 0.03;
        var sm = new THREE.Mesh(debGeo, smokeMat); sm.scale.setScalar(0.7); sm.position.copy(r.p).addScaledVector(r.d, -0.4);
        pushDebris(sm, (Math.random() - 0.5) * 0.6, 0.3, (Math.random() - 0.5) * 0.6, 0.6, 0.1, -1);
      }
      if (hitAt) { scene.remove(r.m); rockets.splice(i, 1); explode(hitAt.x, hitAt.y, hitAt.z); }
    }
  }

  /* ---------- HUD ---------- */
  var el = { wave: $('wave'), left: $('left'), score: $('score'), ammo: $('ammo'), reserve: $('reserve'), wname: $('wname'), reload: $('reloadtxt'),
    hpfill: $('hpfill'), gasfill: $('gasfill'), hpnum: $('hpnum'), vig: $('vig'), hitm: $('hitm'), banner: $('banner'), pops: $('pops'), cross: $('cross'), scope: $('scope'), hint: $('lockhint') };
  (function buildWeaponBar() {
    var wb = $('wb');
    WEAPONS.forEach(function (w, i) {
      var d = document.createElement('div'); d.className = 'slot'; d.innerHTML = '<b>' + (i + 1) + '</b><span>' + w.short + '</span>';
      wb.appendChild(d); w.slot = d;
    });
  })();
  function setT(node, v) { if (node._v !== v) { node._v = v; node.textContent = v; } }
  var rctx = $('radar').getContext('2d');
  function drawRadar() {
    var w = 120, c = 60, scale = 56 / 45;
    rctx.clearRect(0, 0, w, w);
    rctx.fillStyle = 'rgba(20,24,31,0.82)'; rctx.fillRect(0, 0, w, w);
    rctx.strokeStyle = 'rgba(246,244,238,0.22)'; rctx.lineWidth = 1;
    rctx.beginPath(); rctx.arc(c, c, 28, 0, TAU); rctx.stroke();
    rctx.beginPath(); rctx.moveTo(c, 0); rctx.lineTo(c, w); rctx.moveTo(0, c); rctx.lineTo(w, c); rctx.stroke();
    var sy = Math.sin(P.yaw), cy = Math.cos(P.yaw), i, dx, dz, rx, ry, px, py, m;
    function dot(list, color, size) {
      for (i = 0; i < list.length; i++) {
        dx = list[i].x - P.x; dz = list[i].z - P.z;
        rx = dx * cy - dz * sy; ry = -dx * sy - dz * cy;
        px = rx * scale; py = -ry * scale; m = Math.hypot(px, py);
        if (m > 54) { px = px / m * 54; py = py / m * 54; }
        rctx.fillStyle = color; rctx.fillRect(c + px - size / 2, c + py - size / 2, size, size);
      }
    }
    dot(pickups.filter(function (p) { return p.type === 'health'; }), '#4fb35c', 5);
    dot(pickups.filter(function (p) { return p.type === 'ammo'; }), '#f2c23c', 5);
    var near = loot.filter(function (p) { return Math.abs(p.x - P.x) < 32 && Math.abs(p.z - P.z) < 32; });
    dot(near.filter(function (p) { return p.type === 'part'; }), '#59c8ff', 3);
    dot(near.filter(function (p) { return p.type === 'weapon'; }), '#ffffff', 4);
    dot(near.filter(function (p) { return p.type === 'helmet' || p.type === 'vest' || p.type === 'bag'; }), '#b069ff', 4);
    dot(supplies, '#ff5a4a', 8);
    dot(enemies, '#e8453c', 6);
    rctx.fillStyle = '#f2c23c'; rctx.fillRect(c - 3, c - 3, 6, 6);
    rctx.fillStyle = '#f6f4ee'; rctx.fillRect(c - 1, c - 10, 2, 6);
  }
  function showBanner(text) {
    el.banner.textContent = text; el.banner.classList.remove('on'); void el.banner.offsetWidth;
    el.banner.classList.add('on'); bannerT = 2.3;
  }
  var lastPop = 0;
  function addPop(text, pos, cls) {
    camera.updateMatrixWorld(true);
    var v = pos.clone().project(camera);
    if (v.z > 1) return;
    var d = document.createElement('div');
    d.className = 'pop ' + (cls || ''); d.textContent = text;
    d.style.left = ((v.x * 0.5 + 0.5) * gameEl.clientWidth) + 'px';
    d.style.top = ((-v.y * 0.5 + 0.5) * gameEl.clientHeight) + 'px';
    el.pops.appendChild(d);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 900);
  }
  var shownW = -1;
  function updateHud(dt) {
    pubgHud();
    var w = WEAPONS[P.w], s = ws[P.w];
    setT(el.wave, String(Math.max(1, G.wave)));
    setT(el.left, '敵 ' + (G.toSpawn + enemies.length));
    updateExtraHud(dt);
    setT(el.score, String(score));
    setT(el.wname, w.name + (OWN ? gunTag(P.w) : ''));
    setT(el.ammo, String(s.mag));
    setT(el.reserve, s.reserve === Infinity ? '∞' : String(s.reserve));
    setT(el.reload, P.reload > 0 ? 'リロード中' : (s.mag <= 0 && s.reserve <= 0 ? '弾切れ' : ''));
    if (!owns(P.w)) { setT(el.wname, '素手'); setT(el.ammo, '-'); setT(el.reserve, '-'); setT(el.reload, ''); }
    for (var oi = 0; oi < WEAPONS.length; oi++) WEAPONS[oi].slot.classList.toggle('none', !owns(oi));
    if (shownW !== P.w) { shownW = P.w; WEAPONS.forEach(function (x, i) { x.slot.className = 'slot' + (i === P.w ? ' on' : ''); }); }
    if (NET && NET.on) {
      WEAPONS[4].slot.classList.add('none');
      WEAPONS[4].slot.title = 'オンライン対戦では未対応';
    } else WEAPONS[4].slot.title = '';
    var hp = Math.max(0, Math.round(P.hp));
    setT(el.hpnum, String(hp));
    el.hpfill.style.width = Math.min(100, hp / M.maxHp * 100) + '%';
    el.gasfill.style.width = Math.round(P.gas) + '%';
    el.hpfill.className = hp <= 30 ? 'low' : '';
    vigA = Math.max(0, vigA - dt * 1.6); el.vig.style.opacity = vigA;
    if (hitT > 0) { hitT -= dt; if (hitT <= 0) el.hitm.className = ''; }
    if (bannerT > 0) { bannerT -= dt; if (bannerT <= 0) el.banner.classList.remove('on'); }
    el.cross.style.opacity = String(1 - P.ads);
    el.cross.style.transform = 'scale(' + (1 + Math.min(P.heat, 1) * 0.9 + Math.min(1, P.speed / 10) * 0.35 + (P.onGround ? 0 : 0.5) + w.spread * 8 - (P.crouch ? 0.2 : 0)).toFixed(2) + ')';
    el.scope.hidden = !(wstat(P.w).scope && P.ads > 0.85 && !thirdPerson);
    el.hint.hidden = document.pointerLockElement === canvas || CTRL === 'touch';
    drawRadar();
  }

  /* ---------- enemies ---------- */
  var shirts = [0xe8453c, 0xff8a3d, 0xd94f8a, 0x9b59d6, 0xc0392b];
  var pantsCol = [0x2b2f3a, 0x3a3f4b, 0x40372f];
  var vestCol = [0x2d3340, 0x3a4a35, 0x4a3f33];
  var helmetCol = [0x4a5240, 0x2d3340, 0x5a5f66];
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  var TYPES = {
    grunt:  { hp: 100, speed: 3.2, scale: 1,    score: 100,  far: 16, near: 7,  burst: 3, gap: 0.13, cd: 1.7, dmg: 5 },
    runner: { hp: 70,  speed: 6.4, scale: 0.88, score: 130,  far: 0,  near: 0,  burst: 0, gap: 0,    cd: 0.9, dmg: 14, shirt: 0xff8a3d },
    heavy:  { hp: 340, speed: 2.1, scale: 1.25, score: 300,  far: 13, near: 6,  burst: 8, gap: 0.09, cd: 2.6, dmg: 4,  shirt: 0x40485a, vest: 0x1c2028, helmet: 0x23272f },
    sniper: { hp: 80,  speed: 2.8, scale: 1,    score: 250,  far: 34, near: 18, burst: 1, gap: 0,    cd: 3.0, dmg: 28, shirt: 0x3f6b4a, vest: 0x27402e, helmet: 0x27402e },
    boss:   { hp: 1800, speed: 2.4, scale: 1.75, score: 2000, far: 15, near: 6, burst: 12, gap: 0.08, cd: 2.0, dmg: 5, shirt: 0x8e1f1a, vest: 0xf2c23c, helmet: 0x14181f }
  };
  var laserGeo = new THREE.BoxGeometry(1, 1, 1), laserMat = new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.75 });
  function makeEnemy(x, z, kind) {
    var T = TYPES[kind || 'grunt'], w = Math.min(G.wave, 15);
    var opts = { shirt: T.shirt !== undefined ? T.shirt : pick(shirts), pants: pick(pantsCol), face: 'angry', vest: T.vest !== undefined ? T.vest : pick(vestCol) };
    if (T.helmet !== undefined) opts.helmet = T.helmet; else if (kind === 'grunt' && Math.random() < 0.6) opts.helmet = pick(helmetCol);
    var ch = makeBlocky(opts);
    ch.group.position.set(x, 0, z); ch.group.scale.setScalar(0.3 * T.scale);
    scene.add(ch.group);
    var hp = Math.round((T.hp * (1 + w * 0.06)) * DF.hp);
    var e = { kind: kind, T: T, scale: T.scale, ch: ch, x: x, z: z, rot: Math.random() * TAU, hp: hp, maxHp: hp, cool: 0.6 + Math.random(), strafeDir: 1, strafeT: 1,
      walk: Math.random() * 6, mv: 0, flash: 0, stuckT: 0, lx: x, lz: z, detour: 0, detourDir: 1, born: 0,
      vx: 0, vz: 0, seenT: 0, burstN: 0, burstT: 0, aim: 0, laser: null, mem: 0,
      speed: T.speed + w * 0.12 + Math.random() * 0.4 };
    for (var i = 0; i < ch.meshes.length; i++) ch.meshes[i].userData.enemy = e;
    ch.group.updateMatrixWorld(true);
    enemies.push(e);
    if (kind === 'boss') G.boss = e;
  }
  function spawnEnemy(kind) {
    var r = 0.55 * TYPES[kind].scale + 0.3;
    for (var k = 0; k < 40; k++) {
      var x = (Math.random() * 2 - 1) * (ARENA - 4), z = (Math.random() * 2 - 1) * (ARENA - 4);
      if (Math.hypot(x - P.x, z - P.z) < 24) continue;
      var o = { x: x, z: z };
      pushOut(o, r, 0);
      if (Math.abs(o.x - x) + Math.abs(o.z - z) > 0.01) continue;
      makeEnemy(x, z, kind); return true;
    }
    return false;
  }
  function waveQueue(n) {
    var q = [], count = 5 + n * 2, i;
    for (i = 0; i < count; i++) q.push('grunt');
    var put = function (kind, num) { for (var j = 0; j < num && j < count; j++) { var at; do { at = Math.floor(Math.random() * count); } while (q[at] !== 'grunt'); q[at] = kind; } };
    if (n >= 2) put('runner', Math.min(1 + Math.floor(n / 2), 6));
    if (n >= 3) put('sniper', Math.min(Math.floor(n / 3), 3));
    if (n >= 4) put('heavy', Math.min(Math.floor((n - 2) / 2), 4));
    if (n % 5 === 0) q.unshift('boss');
    return q;
  }
  function muzzleOf(e) { return new THREE.Vector3(e.x + Math.sin(e.rot) * 0.9 * e.scale, (1.32 - 0.3 * e.ch.an.crouch) * e.scale, e.z + Math.cos(e.rot) * 0.9 * e.scale); }
  function enemyShoot(e, dist, eyeY) {
    var sniper = e.kind === 'sniper';
    var acc = sniper ? 0.92 : clamp(0.55 - dist * 0.009, 0.15, 0.55);
    acc *= DF.acc * (P.speed > 8 ? 0.55 : (P.speed > 4 ? 0.75 : 1)) * (P.onGround ? 1 : 0.7) * (P.crouch ? (OWN && GEAR.bag === 3 ? 0.92 : 0.75) : 1);
    var hit = Math.random() < acc;
    var ex = P.x, ey = eyeY - 0.3, ez = P.z;
    if (!hit) { ex += (Math.random() - 0.5) * 3; ey += (Math.random() - 0.5) * 1.6; ez += (Math.random() - 0.5) * 3; }
    e.ch.an.recoil = 1;
    addTracer(muzzleOf(e), new THREE.Vector3(ex, ey, ez), sniper ? 0xffffff : 0xff6a5e);
    sfxEnemyShot(dist, e.x, e.z);
    if (sniper) tone(1400, 200, 0.18, 'sawtooth', 0.07);
    if (hit) damagePlayer(Math.max(1, Math.round((e.T.dmg + Math.min(G.wave, 10) * 0.35) * DF.dmg)), e.x, e.z, sniper ? 'sniper' : 'bullet');
  }
  function dropLaser(e) { if (e.laser) { scene.remove(e.laser); e.laser = null; } e.aim = 0; }
  function updateEnemy(e, dt) {
    var g = e.ch.group, T = e.T;
    if (e.stun > 0) { e.stun -= dt; dropLaser(e); e.vx = 0; e.vz = 0; e.cool = Math.max(e.cool, 0.4); animateChar(e.ch, dt, { aim: null, crouch: false, air: false }); return; }
    if (e.born < 1) { e.born = Math.min(1, e.born + dt * 3); g.scale.setScalar((0.3 + 0.7 * e.born) * e.scale); }
    var eyeY = P.y + P.eye, hy = 1.4 * e.scale;
    var dx = P.x - e.x, dz = P.z - e.z, dist = Math.hypot(dx, dz) || 0.001;
    var sees = false;
    if (dist < enemyView()) {
      var ty = eyeY - hy, len = Math.sqrt(dx * dx + ty * ty + dz * dz) || 0.001;
      sees = rayBoxes(e.x, hy, e.z, dx / len, ty / len, dz / len, len) >= len - 0.01;
    }
    if (sees && smokes.length && smokeBlocks(e.x, e.z, P.x, P.z)) sees = false;
    if (sees) { e.seenT += dt; e.mem = 2; } else { e.seenT = 0; e.mem -= dt; }
    var nx = dx / dist, nz = dz / dist, mx = 0, mz = 0, sp = 0;
    if (e.detour > 0) { e.detour -= dt; mx = -nz * e.detourDir; mz = nx * e.detourDir; sp = e.speed; }
    else if (e.kind === 'runner') {
      if (dist > 1.7) { var zig = dist > 6 ? Math.sin(e.walk * 0.45) * 0.6 : 0; mx = nx - nz * zig; mz = nz + nx * zig; var ml = Math.hypot(mx, mz); mx /= ml; mz /= ml; sp = e.speed; }
    }
    else if (sees) {
      var hurt = e.hp < e.maxHp * 0.4 && e.kind === 'grunt';
      if (dist > T.far) { mx = nx; mz = nz; sp = e.speed; }
      else if (dist < T.near || hurt) { mx = -nx; mz = -nz; sp = e.speed * 0.7; }
      else {
        e.strafeT -= dt;
        if (e.strafeT <= 0) { e.strafeDir = Math.random() < 0.5 ? -1 : 1; e.strafeT = 0.6 + Math.random() * 1.6; }
        mx = -nz * e.strafeDir; mz = nx * e.strafeDir; sp = e.speed * 0.65;
      }
    } else { mx = nx; mz = nz; sp = e.speed; }
    if (e.aim > 0) sp = 0;
    var rad = 0.55 * e.scale;
    var acc = Math.min(1, dt * (e.kind === 'heavy' || e.kind === 'boss' ? 4.5 : 8));
    e.vx += (mx * sp - e.vx) * acc; e.vz += (mz * sp - e.vz) * acc;
    e.x += e.vx * dt; e.z += e.vz * dt;
    pushOut(e, rad, 0); pushOut(e, rad, 0);
    e.x = clamp(e.x, -ARENA + 1, ARENA - 1); e.z = clamp(e.z, -ARENA + 1, ARENA - 1);
    e.stuckT += dt;
    if (e.stuckT >= 0.6) {
      var moved = Math.hypot(e.x - e.lx, e.z - e.lz);
      if (sp > 0 && e.detour <= 0 && moved < sp * e.stuckT * 0.3) { e.detour = 1 + Math.random() * 1.2; e.detourDir = Math.random() < 0.5 ? -1 : 1; }
      e.lx = e.x; e.lz = e.z; e.stuckT = 0;
    }
    var want = (sees || e.mem > 0) ? Math.atan2(dx, dz) : (sp > 0 ? Math.atan2(mx, mz) : e.rot);
    e.rot = lerpAngle(e.rot, want, Math.min(1, dt * 9));
    g.position.set(e.x, 0, e.z); g.rotation.y = e.rot;
    var elev = Math.atan2(eyeY - 0.3 - 1.3 * e.scale, dist);
    animateChar(e.ch, dt, {
      aim: e.kind !== 'runner' && (sees || e.mem > 0) ? (sees ? elev : 0) : null,
      crouch: e.kind === 'sniper' && e.aim > 0, air: false, lean: e.kind === 'runner' ? 0.28 : 0 });
    e.cool -= dt;
    var ready = e.born >= 1 && sees && e.seenT >= DF.react;
    if (e.kind === 'runner') {
      if (e.born >= 1 && dist < 2.1 && P.y < 1.5 && e.cool <= 0) { e.cool = T.cd; e.ch.an.swing = 1; tone(220, 90, 0.12, 'sawtooth', 0.1); damagePlayer(Math.round(T.dmg * DF.dmg), e.x, e.z, 'melee'); }
    } else if (e.kind === 'sniper') {
      if (e.aim > 0) {
        if (!sees) { dropLaser(e); e.cool = 1; }
        else {
          e.aim -= dt;
          var a = muzzleOf(e), b = new THREE.Vector3(P.x, eyeY - 0.45, P.z);
          e.laser.position.copy(a).add(b).multiplyScalar(0.5); e.laser.lookAt(b);
          var th = e.aim < 0.4 ? 0.05 : 0.018; e.laser.scale.set(th, th, a.distanceTo(b));
          if (e.aim <= 0) { dropLaser(e); e.cool = T.cd + Math.random(); enemyShoot(e, dist, eyeY); }
        }
      } else if (ready && dist < 55 && e.cool <= 0) {
        e.aim = 1.4; e.laser = new THREE.Mesh(laserGeo, laserMat); e.laser.scale.set(0.018, 0.018, 0.01); scene.add(e.laser); tone(700, 1500, 0.35, 'sine', 0.06);
      }
    } else {
      if (e.burstN > 0) {
        e.burstT -= dt;
        if (!sees) e.burstN = 0;
        else if (e.burstT <= 0) { e.burstN--; e.burstT = T.gap; enemyShoot(e, dist, eyeY); }
      } else if (ready && dist < 44 && e.cool <= 0) {
        e.cool = Math.max(0.8, T.cd - G.wave * 0.05) + Math.random() * 0.9; e.burstN = T.burst; e.burstT = 0;
      }
    }
    if (e.flash > 0) { e.flash -= dt; if (e.flash <= 0) setEmissive(e.ch, 0x000000); }
    g.updateMatrixWorld(true);
  }
  function separateEnemies() {
    for (var i = 0; i < enemies.length; i++) {
      for (var j = i + 1; j < enemies.length; j++) {
        var a = enemies[i], b = enemies[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), min = 0.45 * (a.scale + b.scale);
        if (d < min && d > 0.001) { var p = (min - d) / 2; a.x -= dx / d * p; a.z -= dz / d * p; b.x += dx / d * p; b.z += dz / d * p; }
      }
    }
  }
  var dmgAcc = {};
  function damageEnemy(e, dmg, head, point) {
    if (e.hp <= 0 || enemies.indexOf(e) < 0) return;
    e.hp -= dmg; e.ch.an.flinch = Math.min(1, e.ch.an.flinch + (head ? 1 : 0.45) / e.scale); e.flash = 0.09; setEmissive(e.ch, 0x992222);
    if (head) sfxHead(); else sfxHit();
    el.hitm.className = 'on' + (e.hp <= 0 ? ' kill' : ''); hitT = 0.14;
    if (e.hp <= 0) killEnemy(e, head, point);
    else {
      e.mem = 2;
      if (time - lastPop > 0.07) { lastPop = time; addPop(String(Math.round(dmg)), point, head ? 'head' : ''); }
    }
  }
  function killEnemy(e, head, point) {
    var idx = enemies.indexOf(e);
    if (idx >= 0) enemies.splice(idx, 1);
    dropLaser(e);
    ST.kills++; if (head) ST.heads++;
    ST.combo++; ST.comboT = 4; ST.best = Math.max(ST.best, ST.combo);
    var mult = 1 + Math.min(ST.combo - 1, 8) * 0.25;
    var gain = Math.round((e.T.score + (head ? 50 : 0)) * mult * DF.score);
    score += gain;
    addPop((head ? 'ヘッドショット ' : '') + '+' + gain, point, head ? 'head' : 'kill');
    var names = { grunt: '兵士', runner: '突撃兵', heavy: '重装兵', sniper: '狙撃兵', boss: '鋼鉄ブロック将軍' };
    addFeed((head ? '◎ ' : '× ') + names[e.kind] + ' を撃破');
    if (M.leech) P.hp = Math.min(M.maxHp, P.hp + M.leech);
    onKill(e, head);
    if (blasting || e.kind === 'boss') { burst(e.ch); scene.remove(e.ch.group); }   // 爆発とボスは飛び散る
    else addCorpse(e.ch, head, e.scale);
    sfxKill();
    if (ST.combo >= 2) tone(500 + Math.min(ST.combo, 10) * 90, 900 + Math.min(ST.combo, 10) * 90, 0.12, 'triangle', 0.08);
    if (e.kind === 'boss') {
      G.boss = null; showBanner('ボス撃破!'); shake = 1; sfxExplosion(0.5);
      if (OWN) enemyLoot(e); else { dropPickup(e.x - 1, e.z, 'health'); dropPickup(e.x + 1, e.z, 'ammo'); } return;
    }
    if (e.kind === 'heavy') { if (OWN) enemyLoot(e); else dropPickup(e.x, e.z, Math.random() < 0.5 ? 'health' : 'ammo'); return; }
    if (OWN) { enemyLoot(e); return; }
    var r = Math.random();
    if (r < 0.18) dropPickup(e.x, e.z, 'health'); else if (r < 0.46) dropPickup(e.x, e.z, 'ammo');
  }

  /* ---------- grenades, feed, extra HUD, upgrades ---------- */
  /* (投擲物は下の降下作戦ブロックで定義) */
  function inSolid(x, y, z) {
    for (var i = 0; i < solids.length; i++) { var b = solids[i]; if (x > b.minx && x < b.maxx && y > b.miny && y < b.maxy && z > b.minz && z < b.maxz) return true; }
    return false;
  }
  function updateNades(dt) {
    for (var i = nades.length - 1; i >= 0; i--) {
      var n = nades[i], p = n.m.position;
      n.t -= dt;
      for (var s = 0; s < 3; s++) {
        var h = dt / 3, k;
        n.vy -= 18 * h;
        k = p.x + n.vx * h; if (inSolid(k, p.y, p.z) || Math.abs(k) > ARENA) n.vx *= -0.45; else p.x = k;
        k = p.z + n.vz * h; if (inSolid(p.x, p.y, k) || Math.abs(k) > ARENA) n.vz *= -0.45; else p.z = k;
        k = p.y + n.vy * h;
        if (k < 0.13 || inSolid(p.x, k, p.z)) { n.vy *= -0.4; n.vx *= 0.8; n.vz *= 0.8; } else p.y = k;
      }
      n.m.rotation.x += dt * 9; n.m.rotation.z += dt * 6;
      if (n.t <= 0) { scene.remove(n.m); nades.splice(i, 1); detonate(n.kind || 'frag', p.x, p.y, p.z); }
    }
  }
  function addFeed(text) {
    var f = $('feed'), d = document.createElement('div'); d.textContent = text; f.appendChild(d);
    while (f.children.length > 4) f.removeChild(f.firstChild);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 3500);
  }
  function updateExtraHud(dt) {
    setT($('combo'), ST.combo >= 2 ? ST.combo + ' 連続キル  ×' + (1 + Math.min(ST.combo - 1, 8) * 0.25).toFixed(2) : '');
    var tk = selThrow(), tc = tk ? cnt(tk) : 0; setT($('nade'), (tk ? ITEMS[tk].name : '手榴弾') + ' ' + tc + (CTRL === 'pc' ? (OWN ? ' [G投擲/T切替]' : ' [G]') : '')); $('tNade').setAttribute('data-n', tc);
    var b = enemies.filter(function (x) { return x.kind === 'boss'; })[0] || null;
    $('boss').hidden = !b;
    if (b) $('bossfill').style.width = Math.max(0, b.hp / b.maxHp * 100) + '%';
    for (var i = dirMarks.length - 1; i >= 0; i--) {
      var d = dirMarks[i]; d.t -= dt;
      if (d.t <= 0) { d.n.parentNode.removeChild(d.n); dirMarks.splice(i, 1); continue; }
      var rx = (d.x - P.x) * Math.cos(P.yaw) - (d.z - P.z) * Math.sin(P.yaw);
      var fw = -(d.x - P.x) * Math.sin(P.yaw) - (d.z - P.z) * Math.cos(P.yaw);
      d.n.style.transform = 'rotate(' + Math.atan2(rx, fw) + 'rad)';
      d.n.style.opacity = Math.min(1, d.t * 2);
    }
  }
  var UPGRADES = [
    { name: '火力強化', text: '与えるダメージ +15%', apply: function () { M.dmg *= 1.15; } },
    { name: '急所狙い', text: 'ヘッドショット威力 +25%', apply: function () { M.head *= 1.25; } },
    { name: '早業', text: 'リロード時間 -20%', apply: function () { M.reload *= 0.8; } },
    { name: '大容量マガジン', text: '装弾数 +30%(ロケット以外)', apply: function () { M.mag *= 1.3; } },
    { name: '俊足', text: '移動速度 +10%', apply: function () { M.speed *= 1.1; } },
    { name: '頑丈な体', text: '最大体力 +25、全回復', apply: function () { M.maxHp += 25; P.hp = M.maxHp; } },
    { name: '吸収', text: '敵を倒すと体力 +4', apply: function () { M.leech += 4; } },
    { name: '爆破の達人', text: '爆風の範囲 +20%、手榴弾 +2', apply: function () { M.blast *= 1.2; P.nades += 2; } }
  ];
  var choices = [], upgReadyAt = 0;
  function openUpgrade() {
    var pool = UPGRADES.slice(); choices = [];
    while (choices.length < 3) choices.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    var box = $('upgList'); box.textContent = '';
    choices.forEach(function (u, i) {
      var b = el2('button'); b.type = 'button';
      b.appendChild(el2('b', '', (i + 1) + '. ' + u.name)); b.appendChild(el2('span', '', u.text));
      b.addEventListener('click', function () { chooseUpgrade(i); });
      box.appendChild(b);
    });
    RUN.credits += 100 + G.wave * 20;
    if (OWN) restock();
    state = 'upgrade'; drawShop(); upgReadyAt = Date.now() + 500; mouse.down = false; mouse.right = false; keys = {};
    if (P.hook) releaseHook(false);
    $('upg').hidden = false;
  }
  function chooseUpgrade(i) {
    if (state !== 'upgrade' || Date.now() < upgReadyAt || !choices[i]) return;
    choices[i].apply(); addFeed('強化: ' + choices[i].name); sfxPickup();
    for (var k = 0; k < WEAPONS.length; k++) ws[k].mag = magOf(k);
    P.reload = 0; $('upg').hidden = true; state = 'playing'; last = performance.now(); lockPointer();
  }

  /* ---------- progression: mode, level, missions, support, shop, achievements ---------- */
  var MODE = 'survival', RUN = null, killSrc = '', drone = null, strikes = [], medalT = 0;
  var PROF = { v10: 0, xp: 0, ach: {}, kills: 0, heads: 0, perk: 'none', skin: 'std', mode: 'survival', bests: {} };
  try { var pj = JSON.parse(localStorage.getItem('blockfps-prof') || '{}'); for (var pk in PROF) if (pj && typeof pj[pk] === typeof PROF[pk] && pj[pk] !== null) PROF[pk] = pj[pk]; } catch (e) {}
  var cloudProfileReady = false, cloudProfileTimer = null, cloudProfileBusy = false;
  function cloudProfileSnapshot() {
    return { version: 1, xp: PROF.xp, kills: PROF.kills, heads: PROF.heads,
      ach: PROF.ach, bests: PROF.bests, skin: PROF.skin, mode: PROF.mode, perk: PROF.perk };
  }
  function queueCloudProfileSave() {
    if (!cloudProfileReady || !window.KuroGames || !window.KuroGames.save) return;
    if (cloudProfileTimer) clearTimeout(cloudProfileTimer);
    cloudProfileTimer = setTimeout(function () {
      cloudProfileTimer = null;
      if (cloudProfileBusy) return;
      cloudProfileBusy = true;
      window.KuroGames.save.set('blockfps-profile-v1', cloudProfileSnapshot())
        .catch(function (error) { console.warn('ブロックFPSのクラウド保存に失敗しました:', error && error.message || error); })
        .finally(function () { cloudProfileBusy = false; });
    }, 1200);
  }
  async function loadCloudProfile() {
    if (!window.KuroGames || !window.KuroGames.save || cloudProfileReady) return;
    try {
      var saved = await window.KuroGames.save.get('blockfps-profile-v1');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        PROF.xp = Math.max(PROF.xp, Number(saved.xp) || 0);
        PROF.kills = Math.max(PROF.kills, Number(saved.kills) || 0);
        PROF.heads = Math.max(PROF.heads, Number(saved.heads) || 0);
        PROF.ach = Object.assign({}, saved.ach && typeof saved.ach === 'object' ? saved.ach : {}, PROF.ach);
        var cloudBests = saved.bests && typeof saved.bests === 'object' ? saved.bests : {};
        Object.keys(cloudBests).forEach(function (key) {
          PROF.bests[key] = Math.max(Number(PROF.bests[key]) || 0, Number(cloudBests[key]) || 0);
        });
        var unlocked = SKINS.filter(function (item) { return item[0] === saved.skin && item[2] <= levelInfo(PROF.xp).lv; })[0];
        if (unlocked) PROF.skin = unlocked[0];
        if (['drop', 'survival', 'time', 'rush'].indexOf(saved.mode) >= 0) PROF.mode = saved.mode;
        if (PERKS.some(function (item) { return item[0] === saved.perk && item[2] <= levelInfo(PROF.xp).lv; })) PROF.perk = saved.perk;
      }
      cloudProfileReady = true;
      saveProf();
      drawMenu();
      applySkin();
    } catch (error) {
      console.warn('ブロックFPSのクラウドプロフィールを読み込めませんでした:', error && error.message || error);
    }
  }
  function saveProf() {
    try { localStorage.setItem('blockfps-prof', JSON.stringify(PROF)); } catch (e) {}
    queueCloudProfileSave();
  }
  if (!PROF.v10) { PROF.v10 = 1; PROF.mode = 'drop'; }
  function levelInfo(xp) { var lv = 1, need = 300; while (xp >= need && lv < 50) { xp -= need; lv++; need += 150; } return { lv: lv, cur: xp, need: need }; }
  function titleOf(lv) { return lv >= 20 ? '伝説の傭兵' : lv >= 12 ? '隊長' : lv >= 7 ? '熟練兵' : lv >= 3 ? '兵士' : '新兵'; }
  var PERKS = [['none', 'なし', 1], ['nade', '手榴弾 +2', 2], ['armor', 'アーマー50で開始', 4], ['ammo', '予備弾 +50%', 6], ['support', '支援ゲージ50%で開始', 8]];
  var SKINS = [['std', '標準', 1, null], ['sand', 'サンド', 3, 0xb99a62], ['blue', 'コバルト', 5, 0x2f5fb8], ['red', 'クリムゾン', 9, 0xa8322c], ['gold', 'ゴールド', 15, 0xd9a928]];
  var ACH = [['first', '初撃破'], ['k100', '通算100撃破'], ['k1000', '通算1000撃破'], ['h50', '通算ヘッドショット50'], ['boss', 'ボス撃破'], ['w5', 'ウェーブ5到達'], ['w10', 'ウェーブ10到達'],
    ['c10', '10連続キル'], ['long', '30m超ヘッドショット'], ['strike', '空爆1回で3体撃破'], ['t20k', 'タイムアタック2万点'], ['m10', '1戦でミッション5個達成']];
  var MISSIONS = [
    { key: 'head', text: 'ヘッドショットで倒す', n: 6 }, { key: 'rifle', text: 'ライフルで倒す', n: 8 }, { key: 'shotgun', text: 'ショットガンで倒す', n: 5 },
    { key: 'pistol', text: 'ピストルで倒す', n: 4 }, { key: 'sniper', text: 'スナイパーで倒す', n: 4 }, { key: 'boom', text: '爆発(手榴弾・ロケット)で倒す', n: 4 },
    { key: 'runner', text: '突撃兵を倒す', n: 4 }, { key: 'heavy', text: '重装兵を倒す', n: 2 }, { key: 'combo', text: '連続キルを達成', n: 5 }, { key: 'air', text: '空中から倒す', n: 3 }
  ];
  function solo() { return !(NET && NET.on); }
  function unlock(id) {
    if (!solo() || PROF.ach[id]) return;
    PROF.ach[id] = 1; saveProf();
    var a = ACH.filter(function (x) { return x[0] === id; })[0];
    addFeed('★実績解除: ' + a[1]); tone(660, 1320, 0.3, 'triangle', 0.1);
  }
  function medal(text) { $('medal').textContent = text; medalT = 1.6; }
  function newMission() {
    var used = RUN.missions.map(function (m) { return m.key; });
    var pool = MISSIONS.filter(function (m) { return used.indexOf(m.key) < 0; });
    if (!solo() || !pool.length) return null;
    var m = pick(pool);
    return { key: m.key, text: m.text, n: m.n, v: 0, reward: 100 + m.n * 10 };
  }
  function drawMissions() {
    var box = $('missions'); box.textContent = '';
    RUN.missions.forEach(function (m) { box.appendChild(el2('div', '', m.text + ' ' + m.v + '/' + m.n + '  +' + m.reward + 'C')); });
  }
  function progress(key, value) {
    var changed = false;
    for (var i = 0; i < RUN.missions.length; i++) {
      var m = RUN.missions[i]; if (m.key !== key) continue;
      m.v = value === undefined ? m.v + 1 : Math.max(m.v, Math.min(value, m.n)); changed = true;
      if (m.v >= m.n) {
        RUN.credits += m.reward; RUN.bonusXp += m.reward; RUN.done++;
        medal('ミッション達成 +' + m.reward + 'C'); tone(520, 1040, 0.25, 'square', 0.07);
        var nm = newMission(); if (nm) RUN.missions[i] = nm; else RUN.missions.splice(i, 1);
        if (RUN.done >= 5) unlock('m10');
      }
    }
    if (changed) drawMissions();
  }
  function onKill(e, head) {
    if (!solo()) return;
    var dist = Math.hypot(e.x - P.x, e.z - P.z), src = killSrc;
    RUN.credits += Math.round(e.T.score / 5);
    PROF.kills++; if (head) PROF.heads++;
    if (src !== 'drone' && src !== 'strike') RUN.gauge = Math.min(100, RUN.gauge + (e.kind === 'boss' ? 50 : e.kind === 'heavy' ? 12 : 6));
    if (src === 'strike') { RUN.strikeKills++; if (RUN.strikeKills >= 3) unlock('strike'); }
    var now = ST.t; RUN.multi = now - RUN.lastKill < 1.2 ? RUN.multi + 1 : 1; RUN.lastKill = now;
    if (RUN.multi >= 2) medal(['', '', 'ダブルキル', 'トリプルキル', 'クアッドキル'][RUN.multi] || '大量撃破!');
    else if (head && dist > 30) { medal('ロングショット +100'); score += 100; }
    else if (P.hp <= 20) { medal('起死回生 +100'); score += 100; }
    if (head && dist > 30) unlock('long');
    unlock('first'); if (PROF.kills >= 100) unlock('k100'); if (PROF.kills >= 1000) unlock('k1000'); if (PROF.heads >= 50) unlock('h50');
    if (e.kind === 'boss') unlock('boss');
    if (ST.combo >= 10) unlock('c10');
    if (head) progress('head');
    progress(src === 'nade' || src === 'rocket' ? 'boom' : src);
    progress(e.kind); progress('combo', ST.combo);
    if (!P.onGround && src !== 'drone' && src !== 'strike') progress('air');
  }
  var droneMat = new THREE.MeshLambertMaterial({ color: 0x2f7de1 }), droneEye = new THREE.MeshBasicMaterial({ color: 0xf2c23c });
  function useSupport() {
    if (state !== 'playing' || !solo() || P.drop) return;
    if (RUN.gauge >= 100) {
      camera.updateMatrixWorld(true);
      var d = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      var h = Math.hypot(d.x, d.z) || 1, fx = d.x / h, fz = d.z / h;
      var near = enemies.slice().sort(function (a, b) { return Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z); });
      for (var i = 0; i < 8; i++) {
        var t = near[i] && i < 5 ? near[i] : null;
        strikes.push({ t: 0.9 + i * 0.22, e: t, x: t ? t.x : clamp(P.x + fx * (10 + i * 3), -ARENA, ARENA), z: t ? t.z : clamp(P.z + fz * (10 + i * 3), -ARENA, ARENA) });
      }
      RUN.gauge = 0; RUN.strikeKills = 0; showBanner('空爆要請!'); tone(900, 300, 0.9, 'sawtooth', 0.09);
    } else if (RUN.gauge >= 50 && !drone) {
      var g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.5), droneMat));
      var eye = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.14), droneEye); eye.position.y = -0.14; g.add(eye);
      g.position.set(P.x, P.y + 3, P.z); scene.add(g);
      drone = { g: g, life: 20, cool: 0.6, a: 0 };
      RUN.gauge -= 50; showBanner('支援ドローン出撃'); tone(300, 900, 0.4, 'square', 0.07);
    } else tone(160, 120, 0.1, 'square', 0.05);
  }
  function updateSupport(dt) {
    if (drone) {
      var g = drone.g; drone.life -= dt; drone.a += dt * 1.6; drone.cool -= dt;
      var k = Math.min(1, dt * 4);
      g.position.x += (P.x + Math.cos(drone.a) * 2.2 - g.position.x) * k; g.position.z += (P.z + Math.sin(drone.a) * 2.2 - g.position.z) * k;
      g.position.y += (P.y + 3.1 - g.position.y) * k; g.rotation.y += dt * 4;
      if (drone.cool <= 0) {
        var best = null, bd = 30, from = g.position;
        for (var i = 0; i < enemies.length; i++) {
          var e = enemies[i], dx = e.x - from.x, dy = 1.2 * e.scale - from.y, dz = e.z - from.z, l = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (l < bd && rayBoxes(from.x, from.y, from.z, dx / l, dy / l, dz / l, l) >= l - 0.01) { bd = l; best = e; }
        }
        if (best) {
          drone.cool = 0.28; var to = new THREE.Vector3(best.x, 1.2 * best.scale, best.z);
          addTracer(from.clone(), to, 0x6fd0ff); sfxEnemyShot(Math.hypot(best.x - P.x, best.z - P.z), best.x, best.z);
          killSrc = 'drone'; damageEnemy(best, 22, false, to);
        } else drone.cool = 0.2;
      }
      if (drone.life <= 0) { scene.remove(g); drone = null; }
    }
    for (var j = strikes.length - 1; j >= 0; j--) {
      var s = strikes[j]; s.t -= dt;
      if (s.t <= 0) {
        strikes.splice(j, 1);
        if (s.e && enemies.indexOf(s.e) >= 0) { s.x = s.e.x; s.z = s.e.z; }
        addTracer(new THREE.Vector3(s.x - 4, 40, s.z - 4), new THREE.Vector3(s.x, 0.3, s.z), 0xffa42e);
        explode(s.x, 0.4, s.z, 'strike');
      }
    }
  }
  var SHOP = [
    { name: '弾薬補給', cost: 150, ok: function () { return !OWN || freeW() > 3; }, buy: function () { if (OWN) { for (var q = 0; q < WEAPONS.length; q++) if (OWN[q]) giveAmmo(q, AMMO_PICK[q] * 2); return; } for (var k = 0; k < WEAPONS.length; k++) if (WEAPONS[k].reserve !== Infinity) ws[k].reserve = Math.max(ws[k].reserve, Math.round(WEAPONS[k].reserve * 1.5)); } },
    { name: '体力全回復', cost: 200, ok: function () { return P.hp < M.maxHp; }, buy: function () { P.hp = M.maxHp; } },
    { name: 'アーマー +50', cost: 300, ok: function () { return OWN ? (GEAR.vest > 0 && GEAR.vestDur < VEST.dur[GEAR.vest - 1]) : RUN.armor < 100; }, buy: function () { if (OWN) GEAR.vestDur = Math.min(VEST.dur[GEAR.vest - 1], GEAR.vestDur + 50); else RUN.armor = Math.min(100, RUN.armor + 50); } },
    { name: '手榴弾 +2', cost: 180, ok: function () { return OWN ? freeW() >= ITEMS.frag.w : P.nades < 6; }, buy: function () { if (OWN) giveItem('frag', 2); else P.nades = Math.min(6, P.nades + 2); } }
  ];
  function drawShop() {
    var box = $('shop'); box.textContent = '';
    box.appendChild(el2('div', 'big2', '所持 ' + RUN.credits + 'C'));
    SHOP.forEach(function (it, i) {
      var b = el2('button', '', (i + 4) + '. ' + it.name + '  ' + it.cost + 'C'); b.type = 'button';
      b.disabled = RUN.credits < it.cost || !it.ok();
      b.addEventListener('click', function () { buyItem(i); });
      box.appendChild(b);
    });
  }
  function buyItem(i) {
    var it = SHOP[i];
    if (state !== 'upgrade' || !it || RUN.credits < it.cost || !it.ok()) return;
    RUN.credits -= it.cost; it.buy(); sfxPickup(); drawShop();
  }
  function applySkin() {
    var sk = SKINS.filter(function (x) { return x[0] === PROF.skin && x[2] <= levelInfo(PROF.xp).lv; })[0] || SKINS[0];
    var dark = [0x2a2f3a, 0x3a404d, 0x23272f, 0x4b5a3a, 0x555c6b];
    viewModels.forEach(function (vm) {
      vm.children.forEach(function (m) {
        if (!m.material || !m.material.color) return;
        if (m.userData.base === undefined) m.userData.base = m.material.color.getHex();
        if (dark.indexOf(m.userData.base) >= 0) m.material.color.setHex(sk[3] === null ? m.userData.base : sk[3]);
      });
    });
  }
  function startRun() {
    if (drone) scene.remove(drone.g);
    drone = null; strikes = []; medalT = 0; killSrc = '';
    clearDrop();
    MODE = solo() ? $('mode').value : 'survival';
    RUN = { credits: 0, gauge: 0, armor: 0, missions: [], done: 0, bonusXp: 0, multi: 0, lastKill: -9, strikeKills: 0, left: 180, timeUp: false, ended: false };
    if (!solo()) { drawMissions(); return; }
    var lv = levelInfo(PROF.xp).lv, perk = PERKS.filter(function (item) { return item[0] === PROF.perk && item[2] <= lv; })[0] || PERKS[0];
    if (perk) {
      if (perk[0] === 'nade') P.nades += 2;
      else if (perk[0] === 'armor') RUN.armor = 50;
      else if (perk[0] === 'ammo') ws.forEach(function (w) { if (w.reserve !== Infinity) w.reserve = Math.round(w.reserve * 1.5); });
      else if (perk[0] === 'support') RUN.gauge = 50;
    }
    for (var i = 0; i < 3; i++) RUN.missions.push(newMission());
    drawMissions(); applySkin(); $('medal').textContent = '';
    if (MODE === 'drop') setupDropRun();
  }
  function updateMetaHud(dt) {
    var s = solo();
    $('missions').hidden = !s; $('support').hidden = !s;
    if (medalT > 0) { medalT -= dt; if (medalT <= 0) $('medal').textContent = ''; }
    setT($('credits'), s ? RUN.credits + 'C' : '');
    setT($('armorText'), OWN ? gearText() : (RUN.armor > 0 ? 'アーマー ' + Math.ceil(RUN.armor) : '')); updateGearHud(dt);
    setT($('timer'), s && MODE === 'time' ? '残り ' + Math.floor(RUN.left / 60) + ':' + ('0' + Math.floor(RUN.left % 60)).slice(-2) : '');
    var key = CTRL === 'pc' ? '[Q] ' : '';
    setT($('supText'), RUN.gauge >= 100 ? key + '空爆 準備完了' : (drone ? 'ドローン稼働中 ' + Math.ceil(drone.life) + '秒' : (RUN.gauge >= 50 ? key + 'ドローン使用可' : '支援ゲージ')));
    $('supFill').style.width = RUN.gauge + '%';
  }
  function updateModeDescription() {
    var descriptions = {
      drop: 'ヘリから降下し、装備を集めながら生き残る。',
      survival: '敵のウェーブを次々に突破し、自己ベストを更新する。',
      time: '3分以内にできるだけ多くの敵を倒してスコアを稼ぐ。',
      rush: '強力なボスが次々に登場する高難度モード。'
    };
    $('modeDesc').textContent = descriptions[$('mode').value] || descriptions.drop;
  }
  function drawMenu() {
    var li = levelInfo(PROF.xp);
    $('lvText').textContent = 'Lv.' + li.lv + ' ' + titleOf(li.lv) + '  (次まで ' + (li.need - li.cur) + ' XP)';
    $('xpFill').style.width = (li.cur / li.need * 100) + '%';
    [['skin', SKINS], ['perk', PERKS]].forEach(function (pair) {
      var sel = $(pair[0]); if (!sel) return; sel.textContent = '';
      pair[1].forEach(function (x) {
        var o = el2('option', '', x[2] > li.lv ? '🔒 Lv.' + x[2] + ' ' + x[1] : x[1]); o.value = x[0]; o.disabled = x[2] > li.lv; sel.appendChild(o);
      });
      sel.value = PROF[pair[0]]; if (!sel.value) sel.value = pair[1][0][0];
    });
    $('mode').value = PROF.mode; if (!$('mode').value) $('mode').value = 'drop'; updateModeDescription();
    var got = 0, box = $('achList'); box.textContent = '';
    ACH.forEach(function (a) { var g = !!PROF.ach[a[0]]; if (g) got++; box.appendChild(el2('div', g ? 'got' : '', (g ? '★ ' : '☆ ') + a[1])); });
    $('achSum').textContent = '実績 ' + got + ' / ' + ACH.length + '  ・  通算撃破 ' + PROF.kills;
  }
  function endRun() {
    if (RUN.ended || !solo()) return '';
    RUN.ended = true;
    var before = levelInfo(PROF.xp).lv, gain = Math.round(score / 20) + RUN.bonusXp;
    PROF.xp += gain;
    var prev = PROF.bests[MODE] || 0; if (score > prev) PROF.bests[MODE] = score;
    saveProf();
    var after = levelInfo(PROF.xp).lv;
    drawMenu();
    return ' / +' + gain + ' XP' + (after > before ? '・レベルアップ! Lv.' + after : '') + '・ミッション ' + RUN.done + '個';
  }

  /* ---------- 降下作戦: ヘリ・パラシュート・拾得・カスタム ---------- */
  /* ---------- 降下作戦: 重量制バックパック・防具・パーツ ---------- */
  var PARTS = {
    // サイト / スコープ
    dot:    { slot: 'sight', name: 'レッドドット',     desc: '等倍・近距離向け',          w: 3, fits: [0, 1, 2, 3], lens: 0xff4a4a, mag: 1 },
    holo:   { slot: 'sight', name: 'ホロサイト',       desc: '等倍・視界が広い',          w: 3, fits: [0, 1, 2, 3], lens: 0xffc04a, mag: 1 },
    x2:     { slot: 'sight', name: '2倍スコープ',      desc: '近〜中距離',                w: 4, fits: [0, 2], lens: 0x59c8ff, mag: 2 },
    x3:     { slot: 'sight', name: '3倍スコープ',      desc: '中距離',                    w: 4, fits: [0], lens: 0x59c8ff, mag: 3 },
    x4:     { slot: 'sight', name: '4倍スコープ',      desc: '中〜遠距離',                w: 5, fits: [0], lens: 0x59c8ff, mag: 4 },
    x6:     { slot: 'sight', name: '6倍スコープ',      desc: '遠距離・倍率3/4/6を調整',    w: 6, fits: [0, 3], lens: 0x59c8ff, zoom: [3, 4, 6] },
    x8:     { slot: 'sight', name: '8倍スコープ',      desc: '超遠距離・倍率4/6/8を調整',  w: 7, fits: [0, 3], lens: 0x59c8ff, zoom: [4, 6, 8] },
    x15:    { slot: 'sight', name: '15倍スコープ',     desc: '補給物資限定・超遠距離',     w: 8, fits: [3], lens: 0xb069ff, mag: 15, supply: true },
    // マズル
    comp:   { slot: 'muzzle', name: 'コンペンセイター',   desc: '反動を大きく軽減',          w: 3, fits: [0, 1, 3] },
    flash:  { slot: 'muzzle', name: 'フラッシュハイダー', desc: '発砲の光を消し反動も少し軽減', w: 3, fits: [0, 1, 3] },
    supp:   { slot: 'muzzle', name: 'サプレッサー',       desc: '消音・発砲光なし',          w: 4, fits: [0, 1, 3] },
    brake:  { slot: 'muzzle', name: 'マズルブレーキ',     desc: '画面揺れと反動を抑える',     w: 3, fits: [0, 3] },
    // グリップ
    vert:   { slot: 'grip', name: 'バーティカルグリップ', desc: '縦反動に強い',              w: 3, fits: [0, 2] },
    angled: { slot: 'grip', name: 'アングルドグリップ',   desc: '横反動に強い',              w: 3, fits: [0, 2] },
    thumb:  { slot: 'grip', name: 'サムグリップ',         desc: '構えるのが速い',            w: 3, fits: [0] },
    light:  { slot: 'grip', name: '軽量グリップ',         desc: '単発撃ちが安定',            w: 3, fits: [0] },
    // マガジン
    ext:    { slot: 'mag', name: '拡張マガジン',         desc: '装弾数+40%',                w: 4, fits: [0, 1, 2, 3] },
    quick:  { slot: 'mag', name: 'クイックドロー',       desc: 'リロード高速',              w: 4, fits: [0, 1, 2, 3] },
    extq:   { slot: 'mag', name: '拡張クイックドロー',   desc: '装弾数+40%・リロード高速',  w: 5, fits: [0, 1, 2, 3] },
    // ストック / パッド
    tac:    { slot: 'stock', name: 'タクティカルストック', desc: '反動・構え速度を改善',     w: 4, fits: [0] },
    cheek:  { slot: 'stock', name: 'チークパッド',         desc: '揺れと反動を軽減',          w: 3, fits: [3] },
    // 特殊
    canted: { slot: 'side', name: 'キャンテッドサイト',   desc: '[X]で等倍サイトに瞬時切替', w: 4, fits: [0, 3] }
  };
  var SLOTS = [['sight', 'サイト'], ['muzzle', '銃口'], ['grip', 'グリップ'], ['mag', 'マガジン'], ['stock', 'ストック'], ['side', '斜めサイト']];
  // 銃ごとの取り付け位置 [照準y, 照準z, 銃口z, 銃口y, グリップ[y,z], マガジン[y,z], ストック[y,z], 斜めサイト[x,y,z]]
  var MOUNT = [
    [0.125, -0.05, -0.64, 0.02, [-0.12, -0.3], [-0.27, 0.02], [0.0, 0.34], [0.045, 0.135, -0.05]],
    [0.1, -0.02, -0.26, 0.03, null, [-0.22, 0.1], null, null],
    [0.12, 0.05, 0, 0, [-0.12, -0.32], [-0.1, 0.1], null, null],
    [0, 0, -0.98, 0.02, null, [-0.19, 0.05], [0.02, 0.42], [0.05, 0.15, 0.0]],
    null];

  var ITEMS = {
    bandage:    { name: '包帯',                 w: 2,  kind: 'heal',  t: 3, heal: 15,  cap: 75,  key: '6' },
    firstaid:   { name: '応急処置キット',       w: 6,  kind: 'heal',  t: 6, heal: 60,  cap: 75,  key: '7' },
    medkit:     { name: '医療用キット',         w: 10, kind: 'heal',  t: 8, heal: 999, cap: 100, key: '8' },
    energy:     { name: 'エナジードリンク',     w: 4,  kind: 'boost', t: 4, boost: 40,  key: '9' },
    painkiller: { name: '鎮痛剤',               w: 6,  kind: 'boost', t: 6, boost: 60,  key: '0' },
    adrenaline: { name: 'アドレナリン注射器',   w: 8,  kind: 'boost', t: 3, boost: 100, key: '-' },
    frag:       { name: '手榴弾',               w: 6,  kind: 'throw' },
    smoke:      { name: 'スモークグレネード',   w: 5,  kind: 'throw' },
    stun:       { name: 'スタングレネード',     w: 5,  kind: 'throw' },
    molo:       { name: '火炎瓶',               w: 6,  kind: 'throw' },
    flare:      { name: 'フレアガン(1発)',     w: 12, kind: 'flare' }
  };
  var ITEM_ORDER = Object.keys(ITEMS), THROWS = ['frag', 'smoke', 'stun', 'molo'];
  var AMMO_W = [0.3, 0.25, 1.2, 1.0, 6], AMMO_PICK = [30, 24, 6, 5, 1];
  var AMMO_NAME = ['ライフル弾', 'ピストル弾', '散弾', 'スナイパー弾', 'ロケット弾'], AMMO_COL = [0x556b2f, 0x7a6a3a, 0x9b3b2e, 0x3b4a6a, 0x6b6b6b];
  var CAPS = [40, 100, 160, 220], VEST_CAP = [10, 15, 20];     // バッグ Lv0〜3 の容量 / ベストによる増加量
  var HELM = { red: [0.30, 0.40, 0.55], dur: [80, 100, 130] }, VEST = { red: [0.30, 0.40, 0.55], dur: [100, 130, 170] };
  var LV_COL = [0xf6f4ee, 0x59a8ff, 0xb069ff], LV_BODY = [0x5a6b3f, 0x3f5a8a, 0x2b2f38], PACK_COL = [0x6a7a4a, 0x8a6a3a, 0x2b3a2f];
  var GEAR = { bag: 0, helmet: 0, helmetDur: 0, vest: 0, vestDur: 0, pan: false }, INV = {}, ZI = [], SIDEON = [];

  function cnt(id) { return id === 'frag' ? (P.nades || 0) : (INV[id] || 0); }
  function addCnt(id, n) { if (id === 'frag') P.nades = Math.max(0, (P.nades || 0) + n); else INV[id] = Math.max(0, (INV[id] || 0) + n); }
  function usedW() {
    var t = 0, i, k;
    for (i = 0; i < WEAPONS.length; i++) if (ws[i] && ws[i].reserve !== Infinity) t += ws[i].reserve * AMMO_W[i];
    for (k in BAG) if (BAG[k] > 0) t += BAG[k] * PARTS[k].w;
    for (k in ITEMS) t += cnt(k) * ITEMS[k].w;
    return t;
  }
  function capW() { return CAPS[GEAR.bag] + (GEAR.vest ? VEST_CAP[GEAR.vest - 1] : 0); }
  function freeW() { return capW() - usedW(); }
  function fmtW(x) { return String(Math.round(x * 10) / 10); }
  function giveAmmo(i, n) {
    if (ws[i].reserve === Infinity) return n;
    var can = Math.min(n, Math.floor((freeW() + 1e-6) / AMMO_W[i]));
    if (can <= 0) return 0;
    ws[i].reserve += can; return can;
  }
  function giveItem(id, n) {
    var can = Math.min(n, Math.floor((freeW() + 1e-6) / ITEMS[id].w));
    if (can <= 0) return 0;
    addCnt(id, can); return can;
  }
  function fullFail() {
    if (time - fullT > 1.5) { fullT = time; addFeed('重量オーバー!荷物を捨てるか大きいバッグを探そう'); }
    return false;
  }

  /* --- パーツの見た目 --- */
  var matCache = {};
  function blk(g, w, h, d, c, x, y, z) {
    var mt = matCache[c] || (matCache[c] = new THREE.MeshLambertMaterial({ color: c }));
    var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mt);
    m.position.set(x || 0, y || 0, z || 0); g.add(m); return m;
  }
  function rebuildAttach(i) {
    var vm = viewModels[i], mt = MOUNT[i], a = ATT[i];
    if (vm.att) { vm.remove(vm.att); vm.att = null; }
    if (!mt) return;
    var g = new THREE.Group(); vm.add(g); vm.att = g;
    if (a.sight && mt[0] !== 0) {
      var sp = PARTS[a.sight], y = mt[0], z = mt[1], sc = !!(sp.zoom || sp.mag > 1);
      var len = sc ? (sp.zoom ? 0.26 : (sp.mag >= 4 ? 0.2 : 0.12)) : 0.03, h = sc ? 0.075 : 0.065;
      blk(g, 0.012, h, len, 0x15171c, -h / 2, y, z); blk(g, 0.012, h, len, 0x15171c, h / 2, y, z);
      blk(g, h + 0.012, 0.012, len, 0x15171c, 0, y + h / 2, z); blk(g, h + 0.012, 0.012, len, 0x15171c, 0, y - h / 2, z);
      if (sc) blk(g, h - 0.014, h - 0.014, 0.006, sp.lens, 0, y, z - len / 2);
      else { var d = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.006, 0.002), new THREE.MeshBasicMaterial({ color: sp.lens })); d.position.set(0, y, z); g.add(d); }
    }
    if (a.muzzle) {
      var cf = { comp: [0.06, 0.045, 0.09, 0x8a909c, 0], flash: [0.055, 0.055, 0.13, 0x3a404d, 0], supp: [0.065, 0.065, 0.24, 0x1b1e25, -0.08], brake: [0.08, 0.05, 0.07, 0x6b7280, 0] }[a.muzzle];
      blk(g, cf[0], cf[1], cf[2], cf[3], 0, mt[3], mt[2] + cf[4]);
    }
    if (a.grip && mt[4]) {
      var gm;
      if (a.grip === 'vert') gm = blk(g, 0.04, 0.14, 0.045, 0x1b1e25, 0, mt[4][0], mt[4][1]);
      else if (a.grip === 'angled') { gm = blk(g, 0.04, 0.12, 0.05, 0x1b1e25, 0, mt[4][0] + 0.01, mt[4][1] - 0.03); gm.rotation.x = -0.7; }
      else if (a.grip === 'thumb') gm = blk(g, 0.045, 0.07, 0.1, 0x2b2f38, 0, mt[4][0] + 0.03, mt[4][1]);
      else gm = blk(g, 0.03, 0.1, 0.04, 0x555c6b, 0, mt[4][0] + 0.01, mt[4][1]);
    }
    if (a.mag) {
      var ex = a.mag === 'ext' || a.mag === 'extq';
      blk(g, 0.078, ex ? 0.12 : 0.04, 0.11, ex ? 0xd48a2c : 0x2f7de1, 0, mt[5][0], mt[5][1]);
      if (a.mag === 'extq') blk(g, 0.082, 0.03, 0.115, 0x2f7de1, 0, mt[5][0] - 0.05, mt[5][1]);
    }
    if (a.stock && mt[6]) {
      if (a.stock === 'tac') blk(g, 0.07, 0.1, 0.14, 0x2b2f38, 0, mt[6][0], mt[6][1]);
      else blk(g, 0.07, 0.035, 0.2, 0x3a404d, 0, mt[6][0] + 0.07, mt[6][1]);
    }
    if (a.side && mt[7]) {
      blk(g, 0.04, 0.04, 0.09, 0x15171c, mt[7][0], mt[7][1], mt[7][2]).rotation.z = 0.785;
      blk(g, 0.012, 0.012, 0.004, 0x59c8ff, mt[7][0], mt[7][1], mt[7][2] - 0.046).rotation.z = 0.785;
    }
  }
  function findSlot(id) {
    var p = PARTS[id], order = [P.w, 0, 3, 2, 1];
    for (var k = 0; k < order.length; k++) {
      var i = order[k];
      if (owns(i) && MOUNT[i] && p.fits.indexOf(i) >= 0 && !ATT[i][p.slot]) return i;
    }
    return -1;
  }
  function dropAtFeet(type, id, n) {
    var a = Math.random() * TAU;
    addLoot(type, id, P.x + Math.cos(a) * 1.1, P.z + Math.sin(a) * 1.1, false, n);
  }
  function equip(i, slot, id) {
    var old = ATT[i][slot];
    if (id) BAG[id]--;
    if (old) { if (OWN && freeW() < PARTS[old].w) dropAtFeet('part', old); else BAG[old] = (BAG[old] || 0) + 1; }
    if (id) ATT[i][slot] = id; else delete ATT[i][slot];
    ZI[i] = undefined;
    var over = ws[i].mag - magOf(i);
    if (over > 0) { ws[i].mag -= over; if (ws[i].reserve !== Infinity) ws[i].reserve += over; }
    rebuildAttach(i);
  }
  function autoEquip() {
    Object.keys(BAG).forEach(function (id) {
      var i;
      while (BAG[id] > 0 && (i = findSlot(id)) >= 0) {
        BAG[id]--; ATT[i][PARTS[id].slot] = id; ZI[i] = undefined; rebuildAttach(i);
        addFeed(WEAPONS[i].short + 'に' + PARTS[id].name + 'を装着');
      }
    });
  }

  /* --- 地面に落ちている物 --- */
  function lootModel(type, id) {
    var g = new THREE.Group(), dark = 0x23272f, i = type === 'weapon' ? id : -1, col = 0xf6f4ee, tall = false;
    if (i === 0) { blk(g, 0.14, 0.1, 0.8, dark, 0, 0.08, 0); blk(g, 0.05, 0.05, 0.35, 0x555c6b, 0, 0.08, -0.55); blk(g, 0.3, 0.07, 0.12, 0xd48a2c, 0.18, 0.07, 0); blk(g, 0.12, 0.09, 0.35, 0x3a404d, 0, 0.08, 0.52); col = 0xf2c23c; }
    else if (i === 1) { blk(g, 0.1, 0.09, 0.42, 0x555c6b, 0, 0.07, 0); blk(g, 0.24, 0.07, 0.1, dark, 0.12, 0.07, 0.14); col = 0xf2c23c; }
    else if (i === 2) { blk(g, 0.09, 0.07, 1.0, dark, 0, 0.08, -0.15); blk(g, 0.13, 0.1, 0.25, 0x7a4a24, 0, 0.08, -0.35); blk(g, 0.13, 0.1, 0.45, 0x7a4a24, 0, 0.08, 0.5); col = 0xf2c23c; }
    else if (i === 3) { blk(g, 0.11, 0.1, 0.9, 0x3b4a3a, 0, 0.08, 0.1); blk(g, 0.05, 0.05, 0.7, dark, 0, 0.08, -0.68); blk(g, 0.12, 0.14, 0.45, 0x15171c, -0.02, 0.18, 0); blk(g, 0.09, 0.1, 0.02, 0x59c8ff, -0.02, 0.18, -0.235); col = 0xf2c23c; }
    else if (i === 4) { blk(g, 0.26, 0.24, 1.1, 0x4b5a3a, 0, 0.14, 0); blk(g, 0.2, 0.2, 0.22, 0xff8a3d, 0, 0.14, -0.66); col = 0xf2c23c; }
    else if (type === 'part') {
      var p = PARTS[id], sc = !!(p.zoom || p.mag > 1);
      if (p.slot === 'sight') { blk(g, 0.22, 0.2, sc ? (p.zoom || p.mag >= 4 ? 0.5 : 0.3) : 0.16, 0x15171c, 0, 0.12, 0); blk(g, 0.16, 0.14, 0.02, p.lens, 0, 0.12, sc ? -0.26 : -0.09); }
      else if (p.slot === 'muzzle') blk(g, 0.14, 0.14, id === 'supp' ? 0.55 : 0.26, id === 'supp' ? 0x1b1e25 : (id === 'brake' ? 0x6b7280 : 0x8a909c), 0, 0.09, 0);
      else if (p.slot === 'grip') { blk(g, 0.34, 0.09, 0.1, 0x1b1e25, 0, 0.07, 0); blk(g, 0.07, 0.1, 0.26, 0x555c6b, -0.17, 0.07, 0); }
      else if (p.slot === 'mag') { var ex = id !== 'quick'; blk(g, 0.18, 0.1, ex ? 0.46 : 0.28, ex ? 0xd48a2c : 0x2f7de1, 0, 0.08, 0); if (id === 'extq') blk(g, 0.19, 0.04, 0.2, 0x2f7de1, 0, 0.14, 0); }
      else if (p.slot === 'stock') { blk(g, 0.16, 0.12, 0.34, 0x2b2f38, 0, 0.09, 0); blk(g, 0.12, 0.03, 0.2, 0x555c6b, 0, 0.17, 0.04); }
      else { blk(g, 0.2, 0.14, 0.2, 0x15171c, 0, 0.1, 0); blk(g, 0.07, 0.07, 0.07, 0x59c8ff, 0.08, 0.2, 0); }
      col = p.supply ? 0xf2c23c : 0x59c8ff; tall = !!p.supply;
    }
    else if (type === 'ammo') { blk(g, 0.36, 0.2, 0.26, AMMO_COL[id], 0, 0.11, 0); blk(g, 0.37, 0.05, 0.27, 0xf2c23c, 0, 0.17, 0); col = 0xf2c23c; }
    else if (type === 'helmet') { blk(g, 0.34, 0.2, 0.34, LV_BODY[id - 1], 0, 0.14, 0); blk(g, 0.38, 0.05, 0.38, dark, 0, 0.05, 0); col = LV_COL[id - 1]; tall = id === 3; }
    else if (type === 'vest') { blk(g, 0.5, 0.14, 0.6, LV_BODY[id - 1], 0, 0.08, 0); blk(g, 0.2, 0.02, 0.2, 0xd9dde3, 0, 0.16, 0); col = LV_COL[id - 1]; tall = id === 3; }
    else if (type === 'bag') { var bs = [0.34, 0.44, 0.56][id - 1]; blk(g, bs, bs * 1.1, bs * 0.7, PACK_COL[id - 1], 0, bs * 0.55, 0); blk(g, bs * 0.7, bs * 0.4, bs * 0.2, dark, 0, bs * 0.35, bs * 0.4); col = LV_COL[id - 1]; tall = id === 3; }
    else if (type === 'pan') { blk(g, 0.42, 0.05, 0.42, 0x2b2f38, 0, 0.06, -0.08); blk(g, 0.08, 0.04, 0.38, 0x555c6b, 0, 0.06, 0.3); col = 0xe8943c; }
    else {
      var m = { bandage: [0.2, 0.12, 0.2, 0xf6f4ee, 0xe8453c], firstaid: [0.32, 0.2, 0.24, 0xf6f4ee, 0xe8453c], medkit: [0.42, 0.24, 0.3, 0xe8453c, 0xf6f4ee],
        energy: [0.14, 0.28, 0.14, 0x59c8ff, 0xf2c23c], painkiller: [0.16, 0.18, 0.16, 0xf6f4ee, 0x2f7de1], adrenaline: [0.1, 0.34, 0.1, 0xf2c23c, 0x23272f],
        frag: [0.22, 0.22, 0.22, 0x4f6b35, 0x8a909c], smoke: [0.2, 0.3, 0.2, 0x9aa1ab, 0x14181f], stun: [0.2, 0.3, 0.2, 0x2f4a6b, 0xf6f4ee],
        molo: [0.16, 0.3, 0.16, 0x7a4a24, 0xe8943c], flare: [0.14, 0.14, 0.5, 0xc23a2e, 0x23272f] }[id];
      blk(g, m[0], m[1], m[2], m[3], 0, m[1] / 2 + 0.02, 0); blk(g, m[0] * 1.03, m[1] * 0.25, m[2] * 1.03, m[4], 0, m[1] * 0.78 + 0.02, 0);
      var kd = ITEMS[id].kind; col = kd === 'heal' ? 0x4fb35c : kd === 'boost' ? 0xf2c23c : kd === 'flare' ? 0xff5a4a : 0xe8943c;
    }
    var mark = new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 1), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.28 }));
    mark.position.y = 0.012; g.add(mark);
    if (tall) { var beam = new THREE.Mesh(new THREE.BoxGeometry(0.1, 7, 0.1), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.3, fog: false })); beam.position.y = 3.5; g.add(beam); }
    return g;
  }
  function addLoot(type, id, x, z, armed, n) {
    if (x === undefined) {
      for (var k = 0; k < 40; k++) {
        x = (Math.random() * 2 - 1) * (ARENA - 4); z = (Math.random() * 2 - 1) * (ARENA - 4);
        var o = { x: x, z: z }; pushOut(o, 0.7, 0);
        if (Math.abs(o.x - x) + Math.abs(o.z - z) < 0.01) break;
      }
    }
    var g = lootModel(type, id); g.position.set(x, 0, z); g.rotation.y = Math.random() * TAU; scene.add(g);
    loot.push({ type: type, id: id, x: x, z: z, g: g, armed: armed !== false, n: n });
  }
  function scatterLoot() {
    var ids = Object.keys(PARTS).filter(function (k) { return !PARTS[k].supply; }), n, j;
    [5, 5, 4, 3, 1].forEach(function (num, w) { for (j = 0; j < num; j++) addLoot('weapon', w); });
    for (n = 0; n < 2; n++) ids.forEach(function (id) { addLoot('part', id); });
    [9, 6, 5, 4, 2].forEach(function (num, w) { for (j = 0; j < num; j++) addLoot('ammo', w); });
    [['bandage', 14], ['firstaid', 6], ['medkit', 3], ['energy', 7], ['painkiller', 5], ['adrenaline', 2],
      ['frag', 5], ['smoke', 5], ['stun', 4], ['molo', 3], ['flare', 2]].forEach(function (p) { for (j = 0; j < p[1]; j++) addLoot('item', p[0]); });
    [5, 3, 1].forEach(function (num, lv) { for (j = 0; j < num; j++) { addLoot('helmet', lv + 1); addLoot('vest', lv + 1); addLoot('bag', lv + 1); } });
    for (j = 0; j < 2; j++) addLoot('pan');
  }
  function restock() {
    var ids = Object.keys(PARTS).filter(function (k) { return !PARTS[k].supply; }), i;
    addLoot('weapon', Math.floor(Math.random() * 4));
    for (i = 0; i < 3; i++) addLoot('part', pick(ids));
    for (i = 0; i < 6; i++) addLoot('ammo', Math.floor(Math.random() * 4));
    for (i = 0; i < 3; i++) addLoot('item', pick(['bandage', 'bandage', 'firstaid', 'energy', 'painkiller', 'frag', 'smoke']));
    if (Math.random() < 0.5) addLoot(pick(['helmet', 'vest', 'bag']), Math.random() < 0.3 ? 2 : 1);
  }
  function takeLoot(it, manual) {
    var t = it.type, id = it.id, i, s, n, want;
    if (t === 'weapon') {
      i = id; s = ws[i];
      if (!OWN[i] && i !== 1) {
        var ps = priSlots(), nk = ps.indexOf(null);
        if (nk < 0) {
          if (!manual) return false;
          var hk = ps.indexOf(P.w); if (hk < 0) hk = 0;
          dropGun(ps[hk]); SLOTP[hk] = i;
        } else SLOTP[nk] = i;
      }
      if (!OWN[i]) {
        var unarmed = !owns(P.w);
        OWN[i] = true; s.mag = magOf(i);
        giveAmmo(i, WEAPONS[i].mag);
        if (unarmed) { P.w = i; P.swap = 0.35; P.cool = 0.25; P.reload = 0; }
        addFeed(WEAPONS[i].name + 'を拾った'); autoEquip();
      } else {
        n = giveAmmo(i, Math.max(2, AMMO_PICK[i]));
        if (n <= 0) return fullFail();
        addFeed(WEAPONS[i].short + 'の弾を回収');
      }
    }
    else if (t === 'part') {
      var si = findSlot(id);
      if (si >= 0) { ATT[si][PARTS[id].slot] = id; ZI[si] = undefined; rebuildAttach(si); addFeed(WEAPONS[si].short + 'に' + PARTS[id].name + 'を装着'); }
      else if (freeW() >= PARTS[id].w) { BAG[id] = (BAG[id] || 0) + 1; addFeed(PARTS[id].name + 'を拾った'); }
      else return fullFail();
    }
    else if (t === 'ammo') {
      want = it.n || AMMO_PICK[id];
      n = giveAmmo(id, want);
      if (n <= 0) return fullFail();
      addFeed(AMMO_NAME[id] + ' +' + n);
      if (n < want) { it.n = want - n; sfxPickup(); return false; }
    }
    else if (t === 'helmet') {
      if (GEAR.helmet > id || (GEAR.helmet === id && GEAR.helmetDur > HELM.dur[id - 1] * 0.3)) return false;
      if (GEAR.helmet > 0 && GEAR.helmetDur > 0) dropAtFeet('helmet', GEAR.helmet);
      GEAR.helmet = id; GEAR.helmetDur = HELM.dur[id - 1]; addFeed('ヘルメット Lv.' + id + ' を装備');
    }
    else if (t === 'vest') {
      if (GEAR.vest > id || (GEAR.vest === id && GEAR.vestDur > VEST.dur[id - 1] * 0.3)) return false;
      if (GEAR.vest > 0 && GEAR.vestDur > 0) dropAtFeet('vest', GEAR.vest);
      GEAR.vest = id; GEAR.vestDur = VEST.dur[id - 1]; addFeed('防弾ベスト Lv.' + id + ' を装備(容量 +' + VEST_CAP[id - 1] + ')');
    }
    else if (t === 'bag') {
      if (GEAR.bag >= id) return false;
      if (GEAR.bag > 0) dropAtFeet('bag', GEAR.bag);
      GEAR.bag = id; addFeed('バックパック Lv.' + id + ' を背負った(容量 ' + capW() + ')'); updateAvatarGear();
    }
    else if (t === 'pan') {
      if (GEAR.pan) return false;
      GEAR.pan = true; addFeed('フライパンを背負った(背後からの弾を防ぐ)');
    }
    else {
      if (freeW() < ITEMS[id].w) return fullFail();
      addCnt(id, 1); addFeed(ITEMS[id].name + 'を拾った');
    }
    sfxPickup(); return true;
  }
  function updateLoot() {
    if (!OWN || P.drop || P.y > 1.2) return;
    for (var i = loot.length - 1; i >= 0; i--) {
      var it = loot[i], near = Math.abs(it.x - P.x) < 1.2 && Math.abs(it.z - P.z) < 1.2;
      if (it.armed === false) { if (!near) it.armed = true; continue; }
      if (near && AUTOPICK && takeLoot(it)) { scene.remove(it.g); loot.splice(i, 1); }
    }
  }
  function punch() {
    if (P.cool > 0) return false;
    P.cool = GEAR.pan ? 0.6 : 0.5; tone(180, 80, 0.1, 'square', 0.07);
    var fx = -Math.sin(P.yaw), fz = -Math.cos(P.yaw);
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i], dx = e.x - P.x, dz = e.z - P.z, d = Math.hypot(dx, dz) || 0.001;
      if (d < 1.8 + e.scale * 0.5 && (dx * fx + dz * fz) / d > 0.6) { killSrc = 'punch'; damageEnemy(e, (GEAR.pan ? 60 : 35) * M.dmg, false, new THREE.Vector3(e.x, 1.4, e.z)); break; }
    }
    return true;
  }

  /* --- ヘリとパラシュート --- */
  function makeHeli() {
    var g = new THREE.Group(), body = 0x4b5a3a;
    blk(g, 5, 2, 2.4, body, 0, 0, 0); blk(g, 1.2, 1.4, 2, 0x8fb4e0, 3, -0.1, 0); blk(g, 4.5, 0.6, 0.6, body, -4.4, 0.4, 0); blk(g, 0.3, 1.8, 0.9, body, -6.6, 1, 0);
    blk(g, 0.4, 0.8, 0.4, 0x23272f, 0, 1.3, 0); blk(g, 4.5, 0.12, 0.18, 0x23272f, 0, -1.6, 1.1); blk(g, 4.5, 0.12, 0.18, 0x23272f, 0, -1.6, -1.1);
    var rotor = new THREE.Group(); rotor.position.y = 1.75; g.add(rotor);
    blk(rotor, 11, 0.08, 0.4, 0x14161b); blk(rotor, 0.4, 0.08, 11, 0x14161b);
    g.rotor = rotor; scene.add(g); return g;
  }
  function makeChute() {
    var g = new THREE.Group();
    for (var i = -2; i <= 2; i++) blk(g, 0.95, 0.14, 2.2, i % 2 ? 0xf6f4ee : 0xe8453c, i * 0.92, 4.2 - i * i * 0.17, 0).rotation.z = -i * 0.2;
    [-1.8, 1.8].forEach(function (x) { blk(g, 0.04, 2.4, 0.04, 0x23272f, x * 0.55, 2.55, 0).rotation.z = -x * 0.28; });
    g.visible = false; scene.add(g); return g;
  }
  function startDrop() {
    var z = (Math.random() - 0.5) * 30;
    heli = makeHeli(); heli.position.set(-ARENA + 4, 46, z); heli.t = 0;
    chute = makeChute();
    P.drop = { phase: 'heli', latch: true, vy: 0, tp: thirdPerson, snd: 0 };
    thirdPerson = true; P.x = heli.position.x; P.z = z; P.y = 44; P.yaw = -Math.PI / 2; P.pitch = -0.5; P.onGround = false;
    showBanner('降下作戦開始');
  }
  function floorAt(x, z, y) {
    var h = 0;
    for (var i = 0; i < solids.length; i++) { var b = solids[i]; if (x > b.minx && x < b.maxx && z > b.minz && z < b.maxz && b.maxy <= y + 1 && b.maxy > h) h = b.maxy; }
    return h;
  }
  function updateDrop(dt) {
    var d = P.drop, jump = !!keys.Space, pressed = jump && !d.latch; d.latch = jump;
    var key = CTRL === 'pc' ? '[Space]' : '跳ぶボタン';
    if (d.phase === 'heli') {
      P.x = heli.position.x; P.z = heli.position.z; P.y = heli.position.y - 2.6; P.vx = P.vz = 0;
      setT($('dropHint'), key + 'で飛び降りる');
      if (pressed || heli.position.x > ARENA - 8) { d.phase = 'fall'; d.latch = true; noise(0.4, 900); }
    } else {
      var f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
      if (TOUCH.moving) { f = -TOUCH.my; s = TOUCH.mx; }
      var open = d.phase === 'chute', sp = open ? 10 : 14, sy = Math.sin(P.yaw), cy = Math.cos(P.yaw), k = Math.min(1, dt * 3);
      P.vx += ((-sy * f + cy * s) * sp - P.vx) * k; P.vz += ((-cy * f - sy * s) * sp - P.vz) * k;
      d.vy += ((open ? -6.5 : -20) - d.vy) * Math.min(1, dt * (open ? 4 : 1.4));
      P.x = clamp(P.x + P.vx * dt, -ARENA + 3, ARENA - 3); P.z = clamp(P.z + P.vz * dt, -ARENA + 3, ARENA - 3); P.y += d.vy * dt;
      setT($('dropHint'), (open ? 'パラシュート降下中 ・ 移動で向きを調整' : key + 'でパラシュートを開く') + '  高度 ' + Math.max(0, Math.round(P.y)) + 'm');
      if (!open && (pressed || P.y < 17)) { d.phase = 'chute'; chute.visible = true; noise(0.25, 500); }
      var floor = floorAt(P.x, P.z, P.y);
      if (P.y <= floor) {
        P.y = floor; P.vy = 0; P.vx *= 0.3; P.vz *= 0.3; P.onGround = true; P.pitch = 0;
        thirdPerson = d.tp; P.drop = null; keys.Space = false; scene.remove(chute); chute = null;
        $('dropHint').textContent = ''; shake = 0.4; noise(0.2, 300);
        G.nextWaveT = 18; showBanner('武器を拾え! 敵襲まで18秒');
        addFeed(CTRL === 'pc' ? '[Tab]でバックパック・武器カスタム' : 'リュックのボタンでバックパック'); supplyT = 45;
        return;
      }
    }
    if (chute) { chute.position.set(P.x, P.y, P.z); chute.rotation.y = P.yaw; }
    P.speed = 0; P.onGround = false;
  }
  function updateHeli(dt) {
    if (!heli) return;
    heli.t += dt; heli.position.x += 12 * dt; heli.rotor.rotation.y += dt * 25;
    if (heli.t % 0.13 < dt) { var far = Math.hypot(heli.position.x - P.x, heli.position.y - P.y); noise(0.07, 220 - Math.min(120, far)); }
    if (heli.position.x > ARENA + 50) { scene.remove(heli); heli = null; }
  }

  /* --- 状態 --- */
  var smokes = [], fires = [], supplies = [], supplyT = 0, whiteT = 0, fullT = -9, panT = -9, packMesh = null;
  var QKEYS = ['bandage', 'firstaid', 'medkit', 'energy', 'painkiller', 'adrenaline'], qrows = {};
  (function buildQbar() {
    var q = $('qbar');
    QKEYS.concat(['flare']).forEach(function (id) { var d = el2('div', 'qr'); q.appendChild(d); qrows[id] = d; });
  })();

  /* --- スコープ倍率・斜めサイト --- */
  function sightMag(i) {
    var a = ATT[i], sp = a.sight && PARTS[a.sight];
    if (!sp) return 0;
    if (a.side && SIDEON[i]) return 1;
    return sp.zoom ? sp.zoom[ZI[i] === undefined ? sp.zoom.length - 1 : ZI[i]] : (sp.mag || 1);
  }
  function zoomSteps(i) { var a = ATT[i], p = a && a.sight && PARTS[a.sight]; return p && p.zoom ? p.zoom : null; }
  function hasZoom(i) { return !!zoomSteps(i); }
  function cycleZoom(i, dir) {
    var z = zoomSteps(i); if (!z) return;
    var c = ZI[i] === undefined ? z.length - 1 : ZI[i];
    ZI[i] = clamp(c + dir, 0, z.length - 1);
    tone(900, 1100, 0.03, 'square', 0.03);
  }
  function toggleSide() {
    var i = P.w;
    if (!owns(i) || !ATT[i].side) return;
    SIDEON[i] = !SIDEON[i];
    addFeed(SIDEON[i] ? '斜めサイトに切替(等倍)' : '通常のサイトに切替'); tone(700, 900, 0.04, 'square', 0.04);
  }
  function gunTag(i) {
    var a = ATT[i], m = a.sight ? sightMag(i) : 0;
    return (m ? ' ' + m + 'x' : '') + (a.side ? (SIDEON[i] ? ' ◇' : ' ◆') : '');
  }

  /* --- 回復・ブースト --- */
  function startUse(id) {
    if (!OWN || state !== 'playing' || P.drop) return;
    var d = ITEMS[id];
    if (P.use) { var same = P.use.id === id; cancelUse(); if (same) return; }
    if (cnt(id) <= 0) { addFeed(d.name + 'を持っていません'); return; }
    if (d.kind === 'heal') {
      if (P.hp >= M.maxHp) { addFeed('体力は満タンです'); return; }
      if (id !== 'medkit' && P.hp >= M.maxHp * d.cap / 100) { addFeed(d.name + 'は体力' + d.cap + '%までしか回復できません'); return; }
    }
    if (d.kind === 'boost' && P.boost >= 100) { addFeed('ブーストは満タンです'); return; }
    P.use = { id: id, t: 0, dur: d.t }; P.reload = 0;
    tone(500, 520, 0.08, 'sine', 0.04);
  }
  function cancelUse() { P.use = null; }
  function finishUse() {
    var id = P.use.id, d = ITEMS[id]; P.use = null;
    if (cnt(id) <= 0) return;
    addCnt(id, -1);
    if (d.kind === 'heal') { var lim = M.maxHp * d.cap / 100; if (P.hp < lim) P.hp = Math.min(lim, P.hp + d.heal); }
    else P.boost = Math.min(100, P.boost + d.boost);
    sfxPickup(); addFeed(d.name + 'を使った');
  }
  function boostTick(dt) {
    if (P.boost > 0) {
      var b = P.boost;
      P.boost = Math.max(0, P.boost - dt * 1.0);
      if (P.hp > 0 && P.hp < M.maxHp) P.hp = Math.min(M.maxHp, P.hp + (0.5 + b * 0.012) * dt);
    }
  }

  /* --- 投擲物: 手榴弾 / スモーク / スタン / 火炎瓶 --- */
  var nadeGeo = new THREE.BoxGeometry(0.2, 0.26, 0.2);
  var nadeMats = { frag: new THREE.MeshLambertMaterial({ color: 0x4f6b35 }), smoke: new THREE.MeshLambertMaterial({ color: 0x9aa1ab }),
    stun: new THREE.MeshLambertMaterial({ color: 0x4a6a9a }), molo: new THREE.MeshLambertMaterial({ color: 0x7a4a24 }) };
  function selThrow() {
    var cur = THROWS[P.thSel || 0];
    if (cnt(cur) > 0) return cur;
    for (var k = 1; k <= THROWS.length; k++) { var j = ((P.thSel || 0) + k) % THROWS.length; if (cnt(THROWS[j]) > 0) { P.thSel = j; return THROWS[j]; } }
    return null;
  }
  function cycleThrow() {
    for (var k = 1; k <= THROWS.length; k++) {
      var j = ((P.thSel || 0) + k) % THROWS.length;
      if (cnt(THROWS[j]) > 0) { P.thSel = j; addFeed(ITEMS[THROWS[j]].name + 'に切り替え'); tone(600, 700, 0.04, 'square', 0.04); return; }
    }
  }
  function throwNade() {
    if (state !== 'playing' || NET.on || P.drop || P.nadeCool > 0) return;
    var kind = selThrow(); if (!kind) return;
    addCnt(kind, -1); P.nadeCool = 0.8;
    camera.updateMatrixWorld(true);
    var d = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    var m = new THREE.Mesh(nadeGeo, nadeMats[kind]); m.position.set(P.x, P.y + P.eye - 0.15, P.z); m.castShadow = true; scene.add(m);
    nades.push({ m: m, kind: kind, vx: d.x * 19 + P.vx * 0.5, vy: d.y * 19 + 3.5, vz: d.z * 19 + P.vz * 0.5, t: kind === 'frag' ? 1.8 : 1.4 });
    tone(420, 220, 0.12, 'triangle', 0.08);
  }
  function detonate(kind, x, y, z) {
    if (kind === 'smoke') addSmoke(x, z);
    else if (kind === 'stun') stunBurst(x, y, z);
    else if (kind === 'molo') addFire(x, z);
    else explode(x, y, z, 'nade');
  }
  var smokeBox = new THREE.BoxGeometry(1, 1, 1);
  function addSmoke(x, z) {
    var g = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: 0xe4e8ee, transparent: true, opacity: 0, depthWrite: false }), i;
    g.position.set(x, 0, z);
    for (i = 0; i < 28; i++) {
      var m = new THREE.Mesh(smokeBox, mat), a = Math.random() * TAU, r = Math.sqrt(Math.random()) * 4.2, s = 2.4 + Math.random() * 1.8;
      m.position.set(Math.cos(a) * r, 0.8 + Math.random() * 3.2, Math.sin(a) * r); m.scale.set(s, s, s);
      m.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3); g.add(m);
    }
    scene.add(g); smokes.push({ x: x, z: z, r: 5.2, t: 18, T: 18, g: g, mat: mat });
    noise(0.25, 700);
  }
  function smokeBlocks(ax, az, bx, bz) {
    for (var i = 0; i < smokes.length; i++) {
      var s = smokes[i]; if (s.T - s.t < 0.6) continue;
      var dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = clamp(((s.x - ax) * dx + (s.z - az) * dz) / l2, 0, 1);
      var px = ax + dx * t - s.x, pz = az + dz * t - s.z;
      if (px * px + pz * pz < s.r * s.r * 0.8) return true;
    }
    return false;
  }
  function updateSmokes(dt) {
    for (var i = smokes.length - 1; i >= 0; i--) {
      var s = smokes[i]; s.t -= dt;
      s.mat.opacity = Math.max(0, Math.min(0.62, (s.T - s.t) * 0.9, s.t * 0.25));
      s.g.rotation.y += dt * 0.08;
      if (s.t <= 0) { scene.remove(s.g); s.mat.dispose(); smokes.splice(i, 1); }
    }
  }
  var fireMatA = new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.85 });
  var fireMatB = new THREE.MeshBasicMaterial({ color: 0xffd34a, transparent: true, opacity: 0.85 });
  function addFire(x, z) {
    var g = new THREE.Group(), fl = [], i; g.position.set(x, 0, z);
    for (i = 0; i < 16; i++) {
      var m = new THREE.Mesh(smokeBox, i % 3 === 0 ? fireMatB : fireMatA), a = Math.random() * TAU, r = Math.sqrt(Math.random()) * 3;
      m.position.set(Math.cos(a) * r, 0.3, Math.sin(a) * r); m.scale.set(0.5, 0.6, 0.5); g.add(m); fl.push(m);
    }
    scene.add(g); fires.push({ x: x, z: z, r: 3.2, t: 9, g: g, fl: fl, tick: 0 });
    tone(300, 120, 0.3, 'sawtooth', 0.06); noise(0.2, 500);
  }
  function updateFires(dt) {
    for (var i = fires.length - 1; i >= 0; i--) {
      var f = fires[i], j; f.t -= dt; f.tick -= dt;
      for (j = 0; j < f.fl.length; j++) { var h = 0.5 + Math.abs(Math.sin(time * 9 + j * 1.7)) * 1.1; f.fl[j].scale.y = h; f.fl[j].position.y = h / 2; }
      if (f.tick <= 0) {
        f.tick = 0.25; killSrc = 'molo';
        enemies.slice().forEach(function (e) {
          if (Math.hypot(e.x - f.x, e.z - f.z) < f.r + 0.4 * e.scale) damageEnemy(e, 7 * M.dmg, false, new THREE.Vector3(e.x, 1.2 * e.scale, e.z));
        });
        if (Math.hypot(P.x - f.x, P.z - f.z) < f.r && P.y < 1.2) damagePlayer(4, undefined, undefined, 'fire');
      }
      if (f.t <= 0) { scene.remove(f.g); fires.splice(i, 1); }
    }
  }
  function stunBurst(x, y, z) {
    var m = new THREE.Mesh(expGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, fog: false }));
    m.position.set(x, y, z); scene.add(m); explosions.push({ m: m, t: 0 });
    noise(0.6, 4200); tone(2600, 900, 0.5, 'sine', 0.05);
    enemies.forEach(function (e) {
      var d = Math.hypot(e.x - x, e.z - z);
      if (d < 14) { e.stun = (e.kind === 'boss' ? 1.5 : e.kind === 'heavy' ? 2.5 : 4) * (1 - d / 28); dropLaser(e); }
    });
    var pd = Math.hypot(P.x - x, P.z - z);
    if (pd < 14) {
      camera.updateMatrixWorld(true); camera.getWorldDirection(tmpD);
      var tx = x - P.x, tz = z - P.z, tl = Math.hypot(tx, tz) || 1, facing = (tmpD.x * tx + tmpD.z * tz) / tl;
      whiteT = Math.max(whiteT, (1 - pd / 14) * (facing > -0.2 ? 4.2 : 1.2));
    }
  }

  /* --- 補給物資・フレアガン --- */
  function freeSpot(cx, cz, spread) {
    var x = cx, z = cz;
    for (var k = 0; k < 30; k++) {
      x = clamp(cx + (Math.random() - 0.5) * spread, -ARENA + 4, ARENA - 4); z = clamp(cz + (Math.random() - 0.5) * spread, -ARENA + 4, ARENA - 4);
      var o = { x: x, z: z }; pushOut(o, 1.2, 0);
      if (Math.abs(o.x - x) + Math.abs(o.z - z) < 0.01) break;
    }
    return { x: x, z: z };
  }
  function callSupply(cx, cz) {
    var p = freeSpot(cx, cz, 6), g = new THREE.Group(), ch = makeChute();
    blk(g, 1.3, 1.0, 1.3, 0xc23a2e, 0, 0.5, 0); blk(g, 1.36, 0.14, 1.36, 0xf6f4ee, 0, 0.62, 0); blk(g, 0.22, 1.02, 1.36, 0xf6f4ee, 0, 0.5, 0);
    var col = new THREE.Mesh(new THREE.BoxGeometry(0.5, 40, 0.5), new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.4, fog: false }));
    col.position.y = 20; g.add(col);
    ch.visible = true; ch.scale.setScalar(1.5); g.add(ch);
    g.position.set(p.x, 70, p.z); scene.add(g);
    supplies.push({ x: p.x, z: p.z, g: g, ch: ch, y: 70, t: 0, landed: false });
    showBanner('補給物資が投下された!'); addFeed('補給物資が降下中(レーダーの赤い点)'); noise(0.3, 800);
  }
  function updateSupplies(dt) {
    for (var i = supplies.length - 1; i >= 0; i--) {
      var s = supplies[i];
      if (!s.landed) {
        var gy = floorAt(s.x, s.z, 99);
        s.y = Math.max(gy, s.y - (s.y > gy + 10 ? 9 : 4.5) * dt);
        s.g.position.y = s.y;
        if (s.y <= gy + 0.001) {
          s.landed = true; s.t = 0; s.g.remove(s.ch);
          [['helmet', 3], ['vest', 3], ['bag', 3], ['item', 'medkit'], ['item', 'adrenaline'], ['part', 'x15'], ['part', 'x8'], ['part', 'extq'],
            ['weapon', 3], ['ammo', 3], ['ammo', 0], ['ammo', 0], ['item', 'frag'], ['item', 'smoke']].forEach(function (it) {
            var q = freeSpot(s.x, s.z, 5); addLoot(it[0], it[1], q.x, q.z, true);
          });
          showBanner('補給物資が着地!'); shake = Math.max(shake, 0.2);
        }
      } else { s.t += dt; if (s.t > 75) { scene.remove(s.g); supplies.splice(i, 1); } }
    }
  }
  function useFlare() {
    if (!OWN || state !== 'playing' || P.drop) return;
    if (cnt('flare') <= 0) { addFeed('フレアガンを持っていません'); return; }
    addCnt('flare', -1);
    var a = Math.random() * TAU, d = 14 + Math.random() * 10;
    addTracer(new THREE.Vector3(P.x, P.y + 1.5, P.z), new THREE.Vector3(P.x, P.y + 45, P.z), 0xff3b30);
    tone(900, 300, 0.4, 'sawtooth', 0.08);
    callSupply(clamp(P.x + Math.cos(a) * d, -ARENA + 6, ARENA - 6), clamp(P.z + Math.sin(a) * d, -ARENA + 6, ARENA - 6));
  }
  function autoSupply() { callSupply((Math.random() * 2 - 1) * (ARENA - 12), (Math.random() * 2 - 1) * (ARENA - 12)); }

  /* --- 防具・ダメージ計算 --- */
  function armorHit(d, fx, fz, src) {
    var gun = src === 'bullet' || src === 'sniper';
    if (gun && GEAR.pan && owns(P.w) && fx !== undefined) {      // フライパン: 背後からの弾を弾く
      var dx = fx - P.x, dz = fz - P.z, dl = Math.hypot(dx, dz) || 1;
      if ((-Math.sin(P.yaw) * dx - Math.cos(P.yaw) * dz) / dl < -0.45) {
        tone(1200, 400, 0.08, 'square', 0.08);
        if (time - panT > 1.5) { panT = time; addFeed('フライパンが背後の弾を防いだ!'); }
        return 0;
      }
    }
    if (src === 'fire') return d;
    var head = gun && Math.random() < (src === 'sniper' ? 0.4 : 0.12), out = d;
    if (head) d = Math.round(d * (src === 'sniper' ? 2.4 : 1.7));
    out = d;
    if (head) {
      var hl = GEAR.helmet;
      if (hl > 0 && GEAR.helmetDur > 0) {
        var before = GEAR.helmetDur, ab = Math.min(before, d * HELM.red[hl - 1]);
        out = d - ab; GEAR.helmetDur = before - ab;
        if (hl === 3 && src === 'sniper' && P.hp - out <= 0) {   // Lv.3ヘルメットは耐久が残っていれば狙撃の一撃を耐える
          out = Math.max(0, P.hp - Math.max(1, Math.round(P.hp * 0.25))); GEAR.helmetDur = 0;
          addFeed('Lv.3ヘルメットが狙撃の一撃を耐えた!');
        } else if (GEAR.helmetDur <= 0 && before > 0) addFeed('ヘルメットが壊れた');
      }
    } else if (GEAR.vest > 0 && GEAR.vestDur > 0) {
      var vb = GEAR.vestDur, va = Math.min(vb, d * VEST.red[GEAR.vest - 1]);
      out = d - va; GEAR.vestDur = vb - va;
      if (GEAR.vestDur <= 0) addFeed('防弾ベストが壊れた');
    }
    return Math.max(0, Math.round(out));
  }
  function enemyView() {
    var v = 55;
    if (OWN) v *= P.crouch ? (GEAR.bag === 3 ? 0.95 : 0.8) : (GEAR.bag === 3 ? 1.06 : 1);   // Lv.3バッグは目立つ
    return v;
  }
  function gearText() {
    return 'ヘルメット ' + (GEAR.helmet ? 'Lv' + GEAR.helmet + '(' + Math.ceil(GEAR.helmetDur) + ')' : 'なし') +
      ' / ベスト ' + (GEAR.vest ? 'Lv' + GEAR.vest + '(' + Math.ceil(GEAR.vestDur) + ')' : 'なし') +
      ' / バッグ ' + (GEAR.bag ? 'Lv' + GEAR.bag : 'なし') + (GEAR.pan ? ' / 🍳' : '');
  }

  /* --- 敵のドロップ(降下作戦) --- */
  function enemyLoot(e) {
    var k = e.kind, r = Math.random(), list = [], ids = Object.keys(PARTS).filter(function (q) { return !PARTS[q].supply; });
    function ammo() { list.push(['ammo', owns(P.w) && P.w !== 4 ? P.w : 0]); }
    if (k === 'boss') { list.push(['helmet', 3], ['vest', 3], ['bag', 3], ['item', 'medkit'], ['item', 'adrenaline'], ['part', pick(ids)]); ammo(); ammo(); }
    else if (k === 'heavy') { ammo(); list.push(r < 0.5 ? ['item', 'firstaid'] : ['part', pick(ids)]); if (Math.random() < 0.5) list.push([pick(['helmet', 'vest']), 2]); }
    else if (k === 'sniper') { list.push(['ammo', 3]); if (r < 0.5) list.push(['part', pick(['x6', 'x4', 'cheek', 'supp', 'comp'])]); if (r > 0.7) list.push(['item', 'energy']); }
    else if (k === 'runner') { if (r < 0.3) list.push(['item', 'bandage']); if (r > 0.85) list.push(['item', 'energy']); }
    else {
      if (r < 0.3) ammo(); else if (r < 0.45) list.push(['item', 'bandage']); else if (r < 0.52) list.push(['item', 'energy']);
      else if (r < 0.57) list.push(['item', pick(['frag', 'smoke', 'stun'])]); else if (r < 0.63) list.push(['part', pick(ids)]);
      else if (r < 0.67) list.push([pick(['helmet', 'vest']), 1]);
    }
    list.forEach(function (it) { addLoot(it[0], it[1], e.x + (Math.random() - 0.5) * 2.4, e.z + (Math.random() - 0.5) * 2.4, true); });
  }

  /* --- アバターの背負いバッグ(Lv.3ほど大きい) --- */
  function updateAvatarGear() {
    if (packMesh) { avatar.upper.remove(packMesh); packMesh = null; }
    var lv = OWN ? GEAR.bag : 0; if (!lv) return;
    var dm = [[0.46, 0.5, 0.22], [0.56, 0.68, 0.28], [0.66, 0.9, 0.34]][lv - 1];
    var m = new THREE.Mesh(new THREE.BoxGeometry(dm[0] * S, dm[1] * S, dm[2] * S), new THREE.MeshLambertMaterial({ color: PACK_COL[lv - 1] }));
    m.position.set(0, 0.5 * S, -(0.21 * S + dm[2] * S / 2)); m.castShadow = true;
    avatar.upper.add(m); packMesh = m;
  }

  /* --- HUD --- */
  function updateGearHud(dt) {
    var on = !!OWN;
    $('wtText').hidden = !on; $('boostRow').hidden = !on; $('qbar').hidden = !on;
    if (whiteT > 0) whiteT = Math.max(0, whiteT - dt);
    $('fw').style.opacity = whiteT > 0 ? Math.min(1, whiteT * 0.8) : 0;
    if (!on) { $('useBar').hidden = true; return; }
    setT($('wtText'), '重量 ' + fmtW(usedW()) + ' / ' + capW() + (CTRL === 'pc' ? '  [Tab]' : ''));
    $('boostfill').style.width = Math.round(P.boost) + '%';
    QKEYS.forEach(function (id) { var n = cnt(id); setT(qrows[id], '[' + ITEMS[id].key + '] ' + ITEMS[id].name + ' ×' + n); qrows[id].className = 'qr' + (n ? '' : ' dim'); });
    setT(qrows.flare, '[B] フレア ×' + cnt('flare')); qrows.flare.className = 'qr' + (cnt('flare') ? '' : ' dim');
    if (P.use) {
      $('useBar').hidden = false; setT($('useTxt'), ITEMS[P.use.id].name + 'を使用中…');
      $('useFill').style.width = Math.min(100, P.use.t / P.use.dur * 100) + '%';
    } else $('useBar').hidden = true;
  }
  function updateGearFx(dt) {
    updateSmokes(dt); updateFires(dt); updateSupplies(dt);
    if (OWN && !P.drop) {
      if (P.use) { P.use.t += dt; if (P.use.t >= P.use.dur) finishUse(); }
      boostTick(dt);
      supplyT -= dt; if (supplyT <= 0) { supplyT = 110; autoSupply(); }
    }
  }

  /* --- バックパック画面(重量・装備・捨てる・使う) --- */
  function mkBtn(text, fn, cls) { var b = el2('button', cls || '', text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  var SEL = null, DRAG = null, AUTOPICK = true;
  var LVC = ['#f6f4ee', '#59a8ff', '#b069ff'];
  function lootInfo(it) {
    var t = it.type, id = it.id, o = { from: 'near', type: t, id: id, ref: it, w: 0 }, n;
    if (t === 'weapon') { o.nm = WEAPONS[id].name; o.c = '#f2c23c'; o.ds = '銃。拾うと装備(持っていれば弾を回収)'; }
    else if (t === 'part') { o.nm = PARTS[id].name; o.c = '#59c8ff'; o.w = PARTS[id].w; o.ds = PARTS[id].desc; }
    else if (t === 'ammo') { n = it.n || AMMO_PICK[id]; o.nm = AMMO_NAME[id]; o.c = '#8a9a5b'; o.n = n; o.w = n * AMMO_W[id]; }
    else if (t === 'helmet' || t === 'vest' || t === 'bag') { o.nm = (t === 'helmet' ? 'ヘルメット' : t === 'vest' ? 'ベスト' : 'バッグ') + ' Lv.' + id; o.c = LVC[id - 1]; o.ds = '拾うと今の装備と交換'; }
    else if (t === 'pan') { o.nm = 'フライパン'; o.c = '#e8943c'; o.ds = '背中の弾を防ぐ'; }
    else { o.nm = ITEMS[id].name; o.c = ITEMS[id].kind === 'throw' ? '#e8453c' : '#4cd07d'; o.w = ITEMS[id].w; }
    return o;
  }
  function nearLoot() { return loot.filter(function (it) { return Math.hypot(it.x - P.x, it.z - P.z) < 4; }); }
  function takeNear(it) {
    if (takeLoot(it, true)) { scene.remove(it.g); var k = loot.indexOf(it); if (k >= 0) loot.splice(k, 1); }
    else if (/^(helmet|vest|bag|pan)$/.test(it.type)) addFeed('今の装備のほうが良い、または持っています');
  }
  function doDrop(e, all) {
    var id = e.id, q;
    if (e.type === 'ammo') { q = all ? ws[id].reserve : Math.min(10, ws[id].reserve); ws[id].reserve -= q; dropAtFeet('ammo', id, q); }
    else if (e.type === 'part') { BAG[id]--; dropAtFeet('part', id); }
    else if (e.type === 'item') { addCnt(id, -1); dropAtFeet('item', id); }
    else if (e.type === 'helmet') { dropAtFeet('helmet', GEAR.helmet); GEAR.helmet = 0; GEAR.helmetDur = 0; }
    else if (e.type === 'vest') { dropAtFeet('vest', GEAR.vest); GEAR.vest = 0; GEAR.vestDur = 0; }
    else if (e.type === 'bag') { dropAtFeet('bag', GEAR.bag); GEAR.bag = 0; updateAvatarGear(); }
    else if (e.type === 'pan') { GEAR.pan = false; dropAtFeet('pan'); }
    else if (e.type === 'gun') dropGun(id);
    SEL = null; drawBag();
  }
  function attachTo(i, id, fromLoot) {
    var p = PARTS[id];
    if (p.fits.indexOf(i) < 0 || !MOUNT[i]) return;
    if (fromLoot) { scene.remove(fromLoot.g); var k = loot.indexOf(fromLoot); if (k >= 0) loot.splice(k, 1); BAG[id] = (BAG[id] || 0) + 1; }
    equip(i, p.slot, id); tone(700, 900, 0.05, 'square', 0.05); SEL = null; drawBag();
  }
  function doUse(e) {
    if (e.from === 'near') return takeNear(e.ref), SEL = null, drawBag();
    if (e.type === 'part') { var si = findSlot(e.id); if (si >= 0) attachTo(si, e.id); }
    else if (e.type === 'item') {
      var d = ITEMS[e.id];
      if (d.kind === 'heal' || d.kind === 'boost') { closeBag(); startUse(e.id); }
      else if (d.kind === 'flare') { closeBag(); useFlare(); }
      else { P.thSel = THROWS.indexOf(e.id); drawBag(); }
    }
  }
  function tileEl(e, sel) {
    var t = el2('div', 'tile'), key = e.from + e.type + e.id;
    t.appendChild(el2('i')).style.background = e.c; t.appendChild(el2('b', '', e.nm));
    if (e.n > 1) t.appendChild(el2('em', '', '×' + e.n)); if (e.w) t.appendChild(el2('u', '', 'W ' + fmtW(e.w)));
    if (e.dur !== undefined) { var d = el2('div', 'dur'), f = el2('s'); f.style.width = e.dur + '%'; d.appendChild(f); t.appendChild(d); }
    if (e.on) t.classList.add('on');
    if (SEL && SEL.key === key) t.classList.add('sel'); e.key = key;
    t.title = e.ds || '';
    t.draggable = true;
    t.addEventListener('dragstart', function (ev) { DRAG = e; SEL = e; ev.dataTransfer.setData('text', key); });
    t.addEventListener('dragend', function () { DRAG = null; });
    t.addEventListener('click', function () { SEL = e; drawBag(); });
    t.addEventListener('dblclick', function () { if (e.from === 'gear') return; doUse(e); });
    return t;
  }
  function zone(el, fn) {
    el.ondragover = function (ev) { if (DRAG) { ev.preventDefault(); el.classList.add('over'); } };
    el.ondragleave = function () { el.classList.remove('over'); };
    el.ondrop = function (ev) { ev.preventDefault(); ev.stopPropagation(); el.classList.remove('over'); if (DRAG) fn(DRAG, ev); DRAG = null; };
  }
  function drawBag() {
    var used = usedW(), cap = capW(), ratio = used / cap, k;
    $('pgW').textContent = '重量 ' + fmtW(used) + ' / ' + cap + (used > cap + 0.01 ? '  (超過!拾えません)' : '');
    var wt = $('wbarT'); wt.textContent = '';
    var bar = el2('div', 'wbar'), fill = el2('i'); fill.style.width = Math.min(100, ratio * 100) + '%'; if (ratio > 0.85) fill.className = 'hi'; bar.appendChild(fill); wt.appendChild(bar);
    wt.appendChild(el2('div', 'note', 'バッグ ' + (GEAR.bag ? 'Lv.' + GEAR.bag : 'なし(基本' + CAPS[0] + ')') + (GEAR.vest ? ' ・ベスト+' + VEST_CAP[GEAR.vest - 1] : '') + ' ／ 装備中の物は重さ0'));
    $('autoP').checked = AUTOPICK;

    // 周辺(地面)
    var nl = $('nearL'); nl.textContent = '';
    var nr = nearLoot();
    nr.forEach(function (it) { nl.appendChild(tileEl(lootInfo(it))); });
    if (!nr.length) nl.appendChild(el2('div', 'note', '近くに落ちている物はありません'));

    // 装備
    var eq = $('eqL'); eq.textContent = '';
    var gr = el2('div', 'gear');
    [['helmet', 'ヘルメット', HELM.dur], ['vest', 'ベスト', VEST.dur]].forEach(function (g) {
      var lv = GEAR[g[0]], e = { from: 'gear', type: g[0], id: lv, nm: g[1] + (lv ? ' Lv.' + lv : ''), c: lv ? LVC[lv - 1] : '#444', dur: lv ? GEAR[g[0] + 'Dur'] / g[2][lv - 1] * 100 : undefined, ds: '耐久 ' + Math.ceil(GEAR[g[0] + 'Dur']) };
      var t = lv ? tileEl(e) : el2('div', 'tile empty'); if (!lv) t.appendChild(el2('b', '', g[1] + ' なし')); gr.appendChild(t);
    });
    var eb = GEAR.bag ? tileEl({ from: 'gear', type: 'bag', id: GEAR.bag, nm: 'バッグ Lv.' + GEAR.bag, c: LVC[GEAR.bag - 1], ds: '容量 ' + CAPS[GEAR.bag] }) : el2('div', 'tile empty');
    if (!GEAR.bag) eb.appendChild(el2('b', '', 'バッグ なし')); gr.appendChild(eb);
    var ep = GEAR.pan ? tileEl({ from: 'gear', type: 'pan', id: 0, nm: 'フライパン', c: '#e8943c', ds: '背中の弾を防ぐ' }) : el2('div', 'tile empty');
    if (!GEAR.pan) ep.appendChild(el2('b', '', 'フライパン なし')); gr.appendChild(ep);
    eq.appendChild(gr);
    var ps2 = priSlots();
    [[ps2[0], '1', '武器スロット'], [ps2[1], '2', '武器スロット'], [1, '3', 'ピストル']].forEach(function (d) {
      var i = d[0], gc = el2('div', 'gunc'), hd = el2('div');
      if (i == null || !owns(i)) {
        hd.appendChild(el2('span', '', d[1] + '  ' + d[2] + '  — 空き')); gc.appendChild(hd); gc.style.opacity = 0.55;
        zone(gc, function (e) { if (e.from === 'near' && e.type === 'weapon') takeNear(e.ref); }); eq.appendChild(gc); return;
      }
      var w = WEAPONS[i], ge = { from: 'gear', type: 'gun', id: i, nm: w.name, c: '#f2c23c', ds: 'ドラッグで地面へすてる(付いたパーツはバッグへ)' };
      hd.appendChild(el2('span', '', d[1] + '  ' + w.name + (i === P.w ? ' ★' : ''))); hd.appendChild(el2('span', '', ws[i].mag + ' / ' + (ws[i].reserve === Infinity ? '∞' : ws[i].reserve)));
      hd.style.cursor = 'pointer'; hd.draggable = true;
      hd.addEventListener('dragstart', function (ev) { DRAG = ge; SEL = ge; ev.dataTransfer.setData('text', 'g'); });
      hd.addEventListener('click', function () { SEL = ge; drawBag(); });
      gc.appendChild(hd);
      if (MOUNT[i]) {
        var sl = el2('div', 'sl');
        SLOTS.forEach(function (S) {
          var opts = Object.keys(PARTS).filter(function (id) { var p = PARTS[id]; return p.slot === S[0] && p.fits.indexOf(i) >= 0; });
          if (!opts.length || (S[0] === 'sight' && MOUNT[i][0] === 0)) return;
          var cur = ATT[i][S[0]], avail = opts.filter(function (id) { return id === cur || BAG[id] > 0; });
          var b = el2('div', 'sb' + (cur ? ' set' : avail.length ? '' : ' no')); b.appendChild(el2('small', '', S[1])); b.appendChild(el2('span', '', cur ? PARTS[cur].name : (avail.length ? '＋' : '—')));
          if (cur) b.title = PARTS[cur].desc;
          b.addEventListener('click', function () {
            if (cur) equip(i, S[0], null); else if (avail.length) equip(i, S[0], avail[0]); else return;
            tone(700, 900, 0.05, 'square', 0.05); drawBag();
          });
          sl.appendChild(b);
        });
        gc.appendChild(sl);
      }
      zone(gc, function (e) { if (e.type === 'part') attachTo(i, e.id, e.from === 'near' ? e.ref : null); else if (e.from === 'near' && e.type === 'weapon') takeNear(e.ref); });
      eq.appendChild(gc);
    });

    // バックパック
    var bl = $('bagL'); bl.textContent = ''; var n = 0;
    function add(e) { bl.appendChild(tileEl(e)); n++; }
    WEAPONS.forEach(function (w, i) {
      if (ws[i].reserve === Infinity || ws[i].reserve <= 0) return;
      add({ from: 'bag', type: 'ammo', id: i, nm: AMMO_NAME[i], c: '#8a9a5b', n: ws[i].reserve, w: ws[i].reserve * AMMO_W[i], ds: 'ドラッグで10発すてる(Shiftで全部)' });
    });
    Object.keys(BAG).forEach(function (id) { if (BAG[id] > 0) add({ from: 'bag', type: 'part', id: id, nm: PARTS[id].name, c: '#59c8ff', n: BAG[id], w: BAG[id] * PARTS[id].w, ds: PARTS[id].desc + '(銃にドラッグで装着)' }); });
    ITEM_ORDER.forEach(function (id) {
      var c = cnt(id), d = ITEMS[id]; if (c <= 0) return;
      add({ from: 'bag', type: 'item', id: id, nm: d.name, c: d.kind === 'throw' ? '#e8453c' : '#4cd07d', n: c, w: c * d.w, on: d.kind === 'throw' && THROWS[P.thSel || 0] === id,
        ds: d.kind === 'heal' ? d.t + '秒・体力' + d.cap + '%まで' : d.kind === 'boost' ? d.t + '秒・ブースト+' + d.boost : d.kind === 'throw' ? '投げ物(★=選択中)' : '' });
    });
    if (!n) bl.appendChild(el2('div', 'note', '何も持っていません。周辺の物をドラッグ、またはダブルクリックで拾おう'));

    // ドロップ先
    zone($('zBag'), function (e) { if (e.from === 'near') { takeNear(e.ref); SEL = null; drawBag(); } });
    zone($('zNear'), function (e, ev) { if (e.from !== 'near') doDrop(e, ev.shiftKey); });

    // 操作バー
    var ab = $('pgAct'); ab.textContent = '';
    if (!SEL) { ab.appendChild(el2('span', '', 'タップで選択 / ダブルクリックで 使う・拾う・装着 / ドラッグで 拾う・すてる・銃に装着')); return; }
    var e = SEL; ab.appendChild(el2('span', '', e.nm + (e.n > 1 ? ' ×' + e.n : '') + (e.ds ? '  — ' + e.ds : '')));
    if (e.from === 'near') ab.appendChild(mkBtn('拾う', function () { doUse(e); }));
    else {
      if (e.type === 'part') { var si = findSlot(e.id); var bt = mkBtn('つける', function () { doUse(e); }); bt.disabled = si < 0; ab.appendChild(bt); }
      if (e.type === 'item') { var dk = ITEMS[e.id].kind; ab.appendChild(mkBtn(dk === 'heal' || dk === 'boost' ? '使う' : dk === 'flare' ? 'うつ' : '選択', function () { doUse(e); })); }
      ab.appendChild(mkBtn(e.type === 'ammo' ? '10すてる' : 'すてる', function () { doDrop(e, false); }));
      if (e.type === 'ammo') ab.appendChild(mkBtn('全部すてる', function () { doDrop(e, true); }));
    }
  }
  $('autoP').addEventListener('change', function () { AUTOPICK = this.checked; });
  function pickNearest() {
    if (!OWN || P.drop || state !== 'playing') return;
    var best = null, bd = 3; loot.forEach(function (it) { var d = Math.hypot(it.x - P.x, it.z - P.z); if (d < bd) { bd = d; best = it; } });
    if (best) takeNear(best);
  }
  var SLOTP = [null, null], PWC = [], PWH = {};
  function priSlots() {
    if (!OWN) return [0, 2];
    for (var k = 0; k < 2; k++) if (SLOTP[k] !== null && !OWN[SLOTP[k]]) SLOTP[k] = null;
    [0, 2, 3, 4].forEach(function (i) { if (OWN[i] && SLOTP.indexOf(i) < 0) { var n = SLOTP.indexOf(null); if (n >= 0) SLOTP[n] = i; } });
    return SLOTP;
  }
  function dropGun(j) {
    if (j == null || !OWN || !OWN[j]) return;
    OWN[j] = false;
    if (ws[j].reserve !== Infinity) ws[j].reserve += ws[j].mag; ws[j].mag = 0;
    Object.keys(ATT[j]).forEach(function (sl) { var id = ATT[j][sl]; BAG[id] = (BAG[id] || 0) + 1; });
    ATT[j] = {}; ZI[j] = undefined; SIDEON[j] = false; rebuildAttach(j);
    dropAtFeet('weapon', j); addFeed(WEAPONS[j].short + 'を捨てた');
  }
  function slotPress(k) {
    if (!OWN) return switchWeapon(k);
    var ps = priSlots();
    if (k < 2) { if (ps[k] != null) switchWeapon(ps[k]); }
    else if (k === 2) { if (OWN[1]) switchWeapon(1); }
    else if (k === 3) { for (var f = 0; f < WEAPONS.length; f++) if (!OWN[f]) { if (f !== P.w) { if (P.use) cancelUse(); P.w = f; P.reload = 0; P.swap = 0.35; P.cool = 0.2; } break; } }
    else cycleThrow();
  }
  (function () {
    var wb = $('wb'), pw = el2('div'); pw.id = 'pw'; pw.hidden = true; wb.appendChild(pw);
    ['1', '2', '3', '4', '5'].forEach(function (d, k) {
      var c = el2('div', 'gc'); c.innerHTML = '<span class="k">' + d + '</span><div class="gn"></div><div class="ga"></div>';
      c.addEventListener('pointerdown', function (ev) { ev.preventDefault(); ev.stopPropagation(); slotPress(k); }); pw.appendChild(c); PWC.push(c);
    });
    var hl = el2('div'); hl.id = 'hl'; pw.appendChild(hl);
    QKEYS.forEach(function (id) { var c = el2('div', 'hc'); c.innerHTML = '<b>' + ITEMS[id].key + '</b><span></span><em></em>'; c.addEventListener('pointerdown', function (ev) { ev.preventDefault(); ev.stopPropagation(); startUse(id); }); hl.appendChild(c); PWH[id] = c; });
  })();
  (function () {
    var ph = el2('div'); ph.id = 'pickHint'; ph.hidden = true; ph.innerHTML = '<b>H</b><span></span>'; $('hud').appendChild(ph);
    ph.addEventListener('pointerdown', function (ev) { ev.preventDefault(); ev.stopPropagation(); pickNearest(); });
  })();
  function pickHintUpdate() {
    var ph = $('pickHint'), best = null, bd = 3;
    if (OWN && !P.drop && state === 'playing') loot.forEach(function (it) { var d = Math.hypot(it.x - P.x, it.z - P.z); if (d < bd) { bd = d; best = it; } });
    var show = !!best && (!AUTOPICK || (best.type === 'weapon' && best.id !== 1 && !OWN[best.id] && priSlots().indexOf(null) < 0));
    ph.hidden = !show; if (show) setT(ph.children[1], lootInfo(best).nm + ' を拾う');
  }
  function pubgHud() {
    pickHintUpdate();
    var on = !!OWN, pw = $('pw'); $('wb').classList.toggle('pubg', on); pw.hidden = !on; if (!on) return;
    var ps = priSlots(), c;
    [ps[0], ps[1], 1].forEach(function (i, k) {
      c = PWC[k]; var has = i != null && owns(i);
      setT(c.children[1], has ? WEAPONS[i].short + gunTag(i) : '空き');
      setT(c.children[2], has ? ws[i].mag + ' / ' + (ws[i].reserve === Infinity ? '∞' : ws[i].reserve) : '');
      c.className = 'gc' + (k < 2 ? ' big' : '') + (has && P.w === i ? ' on' : '') + (has ? '' : ' none');
    });
    c = PWC[3]; setT(c.children[1], '素手'); c.className = 'gc' + (!owns(P.w) ? ' on' : '');
    var tid = THROWS[P.thSel || 0]; c = PWC[4]; setT(c.children[1], ITEMS[tid].name); setT(c.children[2], '×' + cnt(tid)); c.className = 'gc' + (cnt(tid) ? '' : ' none');
    QKEYS.forEach(function (id) { var n = cnt(id), h = PWH[id]; setT(h.children[1], ITEMS[id].name); setT(h.children[2], '×' + n); h.className = 'hc' + (n ? '' : ' dim'); });
  }
  function openBag() {
    if (state !== 'playing' || !OWN || P.drop) return;
    state = 'bag'; mouse.down = false; mouse.right = false; keys = {}; P.reload = 0;
    if (P.hook) releaseHook(false);
    SEL = null; drawBag(); $('bag').hidden = false;
    if (document.exitPointerLock) document.exitPointerLock();
  }
  function closeBag() {
    if (state !== 'bag') return;
    $('bag').hidden = true; state = 'playing'; last = performance.now(); lockPointer();
  }
  function clearDrop() {
    loot.forEach(function (it) { scene.remove(it.g); }); loot = [];
    if (heli) scene.remove(heli); if (chute) scene.remove(chute); heli = chute = null;
    smokes.forEach(function (s) { scene.remove(s.g); }); smokes = [];
    fires.forEach(function (f) { scene.remove(f.g); }); fires = [];
    supplies.forEach(function (s) { scene.remove(s.g); }); supplies = [];
    OWN = null; SLOTP = [null, null]; ATT = [{}, {}, {}, {}, {}]; BAG = {}; INV = {}; ZI = []; SIDEON = [];
    GEAR = { bag: 0, helmet: 0, helmetDur: 0, vest: 0, vestDur: 0, pan: false };
    supplyT = 0; whiteT = 0;
    if (P) { P.use = null; P.boost = 0; }
    for (var i = 0; i < viewModels.length; i++) rebuildAttach(i);
    updateAvatarGear();
    $('dropHint').textContent = ''; $('bag').hidden = true; $('tBag').hidden = true;
  }
  function setupDropRun() {
    OWN = [false, false, false, false, false]; SLOTP = [null, null];
    ws.forEach(function (x) { x.mag = 0; x.reserve = 0; });
    P.w = 0; P.nades = Math.max(0, P.nades - 3);
    if (RUN.armor > 0) { GEAR.vest = 1; GEAR.vestDur = VEST.dur[0]; RUN.armor = 0; }
    scatterLoot(); $('tBag').hidden = false; startDrop(); updateAvatarGear();
  }

  /* ---------- pickups ---------- */
  var whiteMat = new THREE.MeshLambertMaterial({ color: 0xf6f4ee }), redMat = new THREE.MeshLambertMaterial({ color: 0xe8453c });
  var oliveMat = new THREE.MeshLambertMaterial({ color: 0x5a6b3f }), yellowMat = new THREE.MeshLambertMaterial({ color: 0xf2c23c });
  function dropPickup(x, z, type) {
    var g = new THREE.Group();
    if (type === 'health') {
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), whiteMat));
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.14, 0.54), redMat));
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.54, 0.54), redMat));
    } else {
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.4, 0.42), oliveMat));
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.1, 0.44), yellowMat));
    }
    g.position.set(x, 0.6, z); scene.add(g);
    pickups.push({ g: g, x: x, z: z, t: Math.random() * 6, life: 25, type: type });
  }
  function updatePickups(dt) {
    for (var i = pickups.length - 1; i >= 0; i--) {
      var p = pickups[i];
      p.t += dt; p.life -= dt; p.g.rotation.y += dt * 2; p.g.position.y = 0.6 + Math.sin(p.t * 3) * 0.12;
      if (Math.hypot(P.x - p.x, P.z - p.z) < 1.4 && P.y < 1.6) {
        if (p.type === 'health') { P.hp = Math.min(M.maxHp, P.hp + 30); addPop('+30', new THREE.Vector3(p.x, 1.2, p.z), 'head'); }
        else {
          for (var k = 0; k < WEAPONS.length; k++) {
            if (WEAPONS[k].reserve !== Infinity) ws[k].reserve = Math.min(Math.round(WEAPONS[k].reserve * 1.5), ws[k].reserve + WEAPONS[k].pickup);
          }
          P.nades = Math.min(5, P.nades + 1);
          addPop('弾薬', new THREE.Vector3(p.x, 1.2, p.z), 'head');
        }
        sfxPickup();
        scene.remove(p.g); pickups.splice(i, 1);
      } else if (p.life <= 0) { scene.remove(p.g); pickups.splice(i, 1); }
    }
  }

  /* ---------- player ---------- */
  function damagePlayer(d, fromX, fromZ, src) {
    if (state !== 'playing') return;
    ST.hurtT = 0;
    if (fromX !== undefined) {
      if (dirMarks.length >= 5) { var old = dirMarks.shift(); old.n.parentNode.removeChild(old.n); }
      var n = document.createElement('i'); $('dirs').appendChild(n); dirMarks.push({ n: n, x: fromX, z: fromZ, t: 1.1 });
    }
    if (OWN) { d = armorHit(d, fromX, fromZ, src); if (d <= 0) return; }
    else if (RUN && RUN.armor > 0) { var soak = Math.min(Math.ceil(RUN.armor), Math.round(d * 0.6)); RUN.armor -= soak; d -= soak; }
    P.hp -= d; vigA = 1; sfxHurt(); shake = Math.max(shake, 0.25);
    if (P.hp <= 0) { P.hp = 0; if (NET.on) netRespawn(); else gameOver(); }
  }
  function startReload() {
    var w = WEAPONS[P.w], s = ws[P.w];
    if (!owns(P.w) || P.use || P.reload > 0 || s.mag >= magOf(P.w) || s.reserve <= 0) return;
    P.reload = reloadTime(P.w); sfxReload();
  }
  function switchWeapon(i) {
    var dir = i < P.w ? -1 : 1, stepping = Math.abs(i - P.w) === 1;
    i = (i + WEAPONS.length) % WEAPONS.length;
    if (NET && NET.on && i === 4) return;
    if (OWN && !OWN[i]) {
      if (!stepping) return;
      for (var n = 0; n < WEAPONS.length && !OWN[i]; n++) i = (i + dir + WEAPONS.length) % WEAPONS.length;
    }
    if (i === P.w || !owns(i)) return;
    if (P.use) cancelUse();
    P.w = i; P.reload = 0; P.swap = 0.35; P.cool = 0.2; P.fireLatch = true;
    tone(500, 700, 0.05, 'square', 0.04);
  }
  var raycaster = new THREE.Raycaster(); raycaster.far = 200;
  var tmpD = new THREE.Vector3(), tmpO = new THREE.Vector3();
  function playerShoot() {
    if (P.drop || (NET && NET.on && P.w === 4)) return false;
    if (P.use) cancelUse();
    if (!owns(P.w)) return punch();
    var w = wstat(P.w), s = ws[P.w];
    if (P.reload > 0 || P.cool > 0 || P.swap > 0.15) return false;
    if (s.mag <= 0) { startReload(); return false; }
    s.mag--; P.cool = w.rate; P.recoil = w.kick; ST.shots++;
    var landed = false;
    camera.updateMatrixWorld(true);
    camera.getWorldPosition(tmpO);
    var origin = tmpO.clone();
    var spread = w.spread * (1 - 0.55 * P.ads) + (w.pellets === 1 ? Math.min(P.heat, 1) * 0.03 * (1 - 0.6 * P.ads) : 0) + (P.onGround ? 0 : 0.02) + (P.speed > 6 ? 0.008 : 0);
    if (P.crouch) spread *= 0.65;
    P.heat = Math.min(1.2, P.heat + (w.auto ? 0.18 : 0.3));
    P.pitch = clamp(P.pitch + w.kickUp * (0.7 + Math.random() * 0.6) * (1 - 0.4 * P.ads), -1.5, 1.5);
    P.yaw += (Math.random() - 0.5) * w.kickUp * 0.6 * (w.yawKick || 1);
    if (NET && NET.on) { camera.rotation.set(P.pitch, P.yaw, 0); camera.updateMatrixWorld(true); }
    var start = new THREE.Vector3();
    if (thirdPerson) start.set(P.x, P.y + 1.4, P.z);
    else { viewModels[P.w].muzzle.getWorldPosition(start); if (!w.noFlash) { viewModels[P.w].flash.visible = true; flashT = 0.045; flashLight.intensity = 2; } }
    if (w.rocket) {
      tmpD.set(0, 0, -1).applyQuaternion(camera.quaternion);
      fireRocket(origin, tmpD.clone());
      if (viewModels[P.w].warhead) viewModels[P.w].warhead.visible = false;
    } else {
      var list = [];
      for (var i = 0; i < enemies.length; i++) for (var j = 0; j < enemies[i].ch.meshes.length; j++) list.push(enemies[i].ch.meshes[j]);
      netMeshes(list);
      var remoteDamage = Object.create(null);
      var remoteRays = Object.create(null);
      var onlineShotId = window.crypto && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID() : ('shot-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9));
      for (var p = 0; p < w.pellets; p++) {
        tmpD.set((Math.random() * 2 - 1) * spread, (Math.random() * 2 - 1) * spread, -1).normalize().applyQuaternion(camera.quaternion);
        raycaster.set(origin, tmpD);
        var hits = raycaster.intersectObjects(list, false);
        var tWall = rayBoxes(origin.x, origin.y, origin.z, tmpD.x, tmpD.y, tmpD.z, 200);
        var end = tmpD.clone().multiplyScalar(Math.min(tWall, 200)).add(origin);
        if (hits.length && hits[0].distance < tWall) {
          var h = hits[0], isHead = h.object.userData.part === 'head';
          end.copy(h.point);
          landed = true;
          // 遠距離では威力が落ちる(スナイパー以外)
          var fall = w.scope ? 1 : clamp(1 - (h.distance - (w.id === 'shotgun' ? 10 : 28)) / 50, w.id === 'shotgun' ? 0.35 : 0.65, 1);
          var dmg = w.dmg * fall * M.dmg * (isHead ? w.head * M.head : 1);
          if (h.object.userData.remote) {
            var remoteId = String(h.object.userData.remote);
            remoteDamage[remoteId] = (remoteDamage[remoteId] || 0) + dmg;
            if (!remoteRays[remoteId]) remoteRays[remoteId] = [];
            remoteRays[remoteId].push([tmpD.x, tmpD.y, tmpD.z]);
            sfxHit(); el.hitm.className = 'on'; hitT = 0.14;
          } else { killSrc = w.id; damageEnemy(h.object.userData.enemy, dmg, isHead, h.point.clone()); }
        } else if (tWall < 200) {
          impact(end);
        }
        addTracer(start, end, 0xffe27a); netShot(start, end);
      }
      Object.keys(remoteDamage).forEach(function (remoteId) {
        netHit(
          remoteId, remoteDamage[remoteId], P.w, onlineShotId,
          [origin.x, origin.y, origin.z], remoteRays[remoteId] || []
        );
      });
      if (landed) ST.hits++;
      if (!thirdPerson && w.id !== 'shotgun') ejectCasing();
    }
    sfxWeapon(w.id, w.quiet);
    return true;
  }
  function updatePlayer(dt) {
    if (P.drop) { updateDrop(dt); return; }
    updateHook(dt);
    var f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (TOUCH.moving) { f = -TOUCH.my; s = TOUCH.mx; }
    var sprint = (keys.ShiftLeft || keys.ShiftRight || TOUCH.sprint) && P.ads < 0.3;
    if (NET.on) { P.crouch = false; P.slide = 0; }
    P.slide = Math.max(0, P.slide - dt);
    if (sprint && P.slide <= 0) P.crouch = false;
    var sp = (P.crouch ? 3.6 : (sprint ? 10.5 : (P.ads > 0.5 ? 4.5 : 7))) * M.speed * (1 + Math.min(0.1, (P.boost || 0) * 0.001)) * (P.use ? 0.6 : 1), len = Math.hypot(f, s);
    P.eye += ((P.crouch || P.slide > 0 ? 1.05 : EYE) - P.eye) * Math.min(1, dt * 12);
    if (len > 1 || (len > 0 && !TOUCH.moving)) { f /= len; s /= len; }
    var sy = Math.sin(P.yaw), cy = Math.cos(P.yaw);
    var tx = (-sy * f + cy * s) * sp, tz = (-cy * f - sy * s) * sp;
    var k = Math.min(1, dt * (P.hook ? 0.6 : (P.slide > 0 ? 1.2 : (P.onGround ? 12 : 3))));
    P.vx += (tx - P.vx) * k; P.vz += (tz - P.vz) * k;
    P.x += P.vx * dt; P.z += P.vz * dt;
    pushOut(P, 0.4, P.y); pushOut(P, 0.4, P.y);
    P.x = clamp(P.x, -ARENA + 0.6, ARENA - 0.6); P.z = clamp(P.z, -ARENA + 0.6, ARENA - 0.6);
    P.speed = Math.hypot(P.vx, P.vz);
    if (keys.Space && P.onGround) { P.vy = 7.8; P.onGround = false; P.crouch = false; P.slide = 0; }
    if (!P.hook) P.vy -= 22 * dt;
    var prevY = P.y;
    P.y += P.vy * dt;
    var gh = groundAt(P.x, P.z, prevY);
    if (P.y <= gh) { if (!P.onGround && P.vy < -6) { tone(80, 40, 0.1, 'sine', 0.08); } P.y = gh; P.vy = 0; P.onGround = true; } else P.onGround = false;
    if (P.onGround) {
      P.bob += dt * P.speed * 1.4;
      stepAcc += P.speed * dt;
      if (stepAcc > (sprint ? 3.2 : 2.4)) { stepAcc = 0; sfxStep(); }
    }
    P.walk += dt * P.speed * 0.9;
    P.mv += (Math.min(1, P.speed / 6) - P.mv) * Math.min(1, dt * 8);
    sprintNow = !!sprint && P.speed > 6;
  }
  function placeCamera(dt) {
    var w = wstat(P.w), s = ws[P.w];
    var adsTarget = (mouse.right && owns(P.w) && !thirdPerson && !P.use && P.reload <= 0 && P.swap <= 0.1) ? 1 : 0;
    P.ads += (adsTarget - P.ads) * Math.min(1, dt * 11 * (w.adsSpd || 1));
    var bob = Math.sin(P.bob) * 0.035 * Math.min(1, P.speed / 7) * (1 - 0.8 * P.ads);
    camera.rotation.set(P.pitch, P.yaw, 0);
    camera.position.set(P.x, P.y + P.eye + (thirdPerson ? 0 : bob), P.z);
    if (thirdPerson) {
      var hx = P.x, hy = P.y + P.eye, hz = P.z;
      camera.translateZ(3.8); camera.translateX(0.8); camera.translateY(0.25);
      var dx = camera.position.x - hx, dy = camera.position.y - hy, dz = camera.position.z - hz, l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      var t = rayBoxes(hx, hy, hz, dx / l, dy / l, dz / l, l);
      if (t < l) { var c = Math.max(0.4, t - 0.25); camera.position.set(hx + dx / l * c, hy + dy / l * c, hz + dz / l * c); }
    }
    if (shake > 0) {
      camera.rotation.x += (Math.random() - 0.5) * shake * 0.05; camera.rotation.y += (Math.random() - 0.5) * shake * 0.05;
      camera.position.x += (Math.random() - 0.5) * shake * 0.08; camera.position.y += (Math.random() - 0.5) * shake * 0.08;
    }
    var tf = lerp(75 + (sprintNow ? 6 : 0), w.adsFov, P.ads);
    if (Math.abs(camera.fov - tf) > 0.05) { camera.fov += (tf - camera.fov) * Math.min(1, dt * 14); camera.updateProjectionMatrix(); }
    // view models
    for (var i = 0; i < viewModels.length; i++) viewModels[i].visible = (i === P.w) && owns(i) && !thirdPerson && !(w.scope && P.ads > 0.85);
    avatar.group.visible = thirdPerson;
    if (viewModels[4].warhead) viewModels[4].warhead.visible = ws[4].mag > 0;
    P.recoil = Math.max(0, P.recoil - dt * 9);
    P.swap = Math.max(0, P.swap - dt);
    var prog = P.reload > 0 ? 1 - P.reload / reloadTime(P.w) : 0, rl = P.reload > 0 ? Math.sin(Math.PI * prog) : 0;
    var vm = viewModels[P.w], hip = w.hip, ads = w.ads, a = P.ads;
    vm.parent.position.set(0, 0, 0);
    view.position.set(lerp(hip[0], ads[0], a) + Math.cos(P.bob * 0.5) * 0.012 * Math.min(1, P.speed / 7) * (1 - a),
      lerp(hip[1], ads[1], a) + bob * 0.8 - rl * 0.2 - P.swap * 0.5, lerp(hip[2], ads[2], a) + P.recoil * 0.06 * (1 - 0.5 * a));
    view.rotation.set(P.recoil * 0.07 + rl * 0.6 + P.swap * 0.8, 0, rl * -0.25);
    if (flashT > 0) { flashT -= dt; if (flashT <= 0) { for (var j = 0; j < viewModels.length; j++) viewModels[j].flash.visible = false; flashLight.intensity = 0; } }
    // avatar
    var av = avatar;
    av.group.position.set(P.x, P.y, P.z); av.group.rotation.y = P.yaw + Math.PI;
    animateChar(av, Math.max(dt || 0, 0.001), { aim: P.pitch, crouch: P.crouch, air: !P.onGround });
    if (P.recoil > 0.3) av.an.recoil = Math.min(1, P.recoil);
    updateHookVisual();
  }

  /* ---------- odm gear (grapple) & mouse steering ---------- */
  var mpos = { x: 0, y: 0 }, mouseIn = false, steerArmed = false;
  var hookG = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 1), new THREE.MeshBasicMaterial({ color: 0x1b2028 }));
  var anchorM = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), new THREE.MeshBasicMaterial({ color: 0xf2c23c }));
  hookG.visible = false; anchorM.visible = false; scene.add(hookG); scene.add(anchorM);
  var HOOK = { range: 55, speed: 26, gasUse: 20 };
  function fireHook() {
    if (P.hook || P.hookCool > 0 || P.gas < 10) return;
    camera.updateMatrixWorld(true);
    camera.getWorldPosition(tmpO); tmpD.set(0, 0, -1).applyQuaternion(camera.quaternion);
    var t = rayBoxes(tmpO.x, tmpO.y, tmpO.z, tmpD.x, tmpD.y, tmpD.z, HOOK.range);
    if (tmpD.y < -1e-4) { var tg = -tmpO.y / tmpD.y; if (tg > 0 && tg < t) t = tg; }
    if (t >= HOOK.range - 0.01) { P.hookCool = 0.4; tone(300, 150, 0.08, 'square', 0.04); return; }
    t = Math.max(0.1, t - 0.05);
    P.hook = { x: tmpO.x + tmpD.x * t, y: tmpO.y + tmpD.y * t, z: tmpO.z + tmpD.z * t };
    P.hookCool = 0.3; tone(900, 300, 0.1, 'square', 0.06);
  }
  function releaseHook(boost) {
    P.hook = null;
    if (boost) { P.vy = Math.max(P.vy, 6.5); P.onGround = false; }
  }
  function updateHook(dt) {
    P.hookCool = Math.max(0, P.hookCool - dt);
    if (!keys.KeyE) { P.hookLatch = false; if (P.hook) releaseHook(false); }
    else if (!P.hook && !P.hookLatch) { P.hookLatch = true; fireHook(); }
    if (P.hook) {
      var dx = P.hook.x - P.x, dy = P.hook.y - (P.y + 1.0), dz = P.hook.z - P.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 2 || P.gas <= 0) { releaseHook(false); return; }
      var k = Math.min(1, dt * 5);
      P.vx += (dx / d * HOOK.speed - P.vx) * k; P.vz += (dz / d * HOOK.speed - P.vz) * k; P.vy += (dy / d * HOOK.speed - P.vy) * k;
      P.gas = Math.max(0, P.gas - HOOK.gasUse * dt);
      if (P.vy > 0.5) P.onGround = false;
    } else P.gas = Math.min(100, P.gas + (P.onGround ? 25 : 8) * dt);
  }
  var hookS = new THREE.Vector3(), hookE = new THREE.Vector3();
  function updateHookVisual() {
    if (!P.hook) { hookG.visible = false; anchorM.visible = false; return; }
    camera.updateMatrixWorld(true);
    if (thirdPerson) hookS.set(P.x, P.y + 1.3, P.z); else hookS.set(0.35, -0.3, -0.6).applyMatrix4(camera.matrixWorld);
    hookE.set(P.hook.x, P.hook.y, P.hook.z);
    var len = Math.max(0.01, hookS.distanceTo(hookE));
    hookG.position.copy(hookS).add(hookE).multiplyScalar(0.5);
    hookG.scale.set(1, 1, len); hookG.lookAt(hookE); hookG.visible = true;
    anchorM.position.copy(hookE); anchorM.visible = true;
  }
  function toggleCrouch() {
    if (state !== 'playing' || NET.on || P.drop) return;
    if (P.crouch) { P.crouch = false; P.slide = 0; return; }
    P.crouch = true;
    if (P.onGround && P.speed > 8) { P.slide = 0.6; P.vx *= 1.35; P.vz *= 1.35; noise(0.14, 700); }
  }
  function steerAxis(v) { var a = Math.abs(v); if (a < 0.8) return 0; a = (a - 0.8) / 0.2; return (v < 0 ? -1 : 1) * a; }
  function mouseSteer(dt) {
    return;
    var r = gameEl.getBoundingClientRect(), nx = (mpos.x - r.left - r.width / 2) / (r.width / 2), ny = (mpos.y - r.top - r.height / 2) / (r.height / 2);
    P.yaw -= steerAxis(nx) * 2.4 * dt; P.pitch = clamp(P.pitch - steerAxis(ny) * 1.6 * dt, -1.5, 1.5);
  }

  /* ---------- control schemes: PC (keyboard+mouse) / touch ---------- */
  var CTRL = 'pc', TOUCH = { moving: false, mx: 0, my: 0, sprint: false };
  function setCtrl(c) {
    CTRL = c; try { localStorage.setItem('blockfps-ctrl', c); } catch (e) {}
    [].forEach.call(document.querySelectorAll('.ctrl'), function (b) { b.classList.toggle('sel', b.getAttribute('data-c') === c); });
    $('keysPc').hidden = c !== 'pc'; $('keysTouch').hidden = c !== 'touch'; document.body.classList.toggle('touch', c === 'touch');
  }
  [].forEach.call(document.querySelectorAll('.ctrl'), function (b) { b.addEventListener('click', function () { setCtrl(b.getAttribute('data-c')); }); });
  (function () {
    var s = null; try { s = localStorage.getItem('blockfps-ctrl'); } catch (e) {}
    if (s !== 'pc' && s !== 'touch') s = (window.matchMedia && matchMedia('(pointer: coarse)').matches) ? 'touch' : 'pc';
    setCtrl(s);
  })();
  var tpad = $('tpad'), joyEl = $('joy'), knob = $('joyKnob'), ghost = $('joyGhost'), jid = null, jx0 = 0, jy0 = 0, lid = null, lx = 0, ly = 0, JR = 56;
  function setTouchAds(active) {
    mouse.right = !!active;
    var button = $('tAds');
    button.classList.toggle('on', mouse.right);
    button.setAttribute('aria-pressed', mouse.right ? 'true' : 'false');
    button.setAttribute('aria-label', mouse.right ? '構え解除' : '構え');
  }
  function resetTouch() {
    jid = null; lid = null; joyEl.hidden = true; ghost.hidden = false; TOUCH.moving = false; TOUCH.mx = TOUCH.my = 0; TOUCH.sprint = false;
    mouse.down = false; setTouchAds(false); keys.Space = false; keys.KeyE = false;
    ['tSprint', 'tFire', 'tFire2', 'tHook', 'tJump'].forEach(function (id) { $(id).classList.remove('on'); });
  }
  tpad.addEventListener('pointerdown', function (e) {
    e.preventDefault(); if (state !== 'playing') return;
    var r = gameEl.getBoundingClientRect();
    if (e.clientX - r.left < r.width * 0.45 && jid === null) {
      jid = e.pointerId; jx0 = e.clientX; jy0 = e.clientY; joyEl.hidden = false; ghost.hidden = true;
      joyEl.style.left = (jx0 - r.left - 64) + 'px'; joyEl.style.top = (jy0 - r.top - 64) + 'px'; knob.style.transform = 'translate(0,0)';
    } else if (lid === null) { lid = e.pointerId; lx = e.clientX; ly = e.clientY; }
    try { tpad.setPointerCapture(e.pointerId); } catch (er) {}
  });
  tpad.addEventListener('pointermove', function (e) {
    if (state !== 'playing') return;
    if (e.pointerId === jid) {
      var dx = e.clientX - jx0, dy = e.clientY - jy0, len = Math.hypot(dx, dy) || 1, m = Math.min(len, JR);
      var ux = dx / len * m, uy = dy / len * m;
      knob.style.transform = 'translate(' + ux + 'px,' + uy + 'px)';
      TOUCH.mx = ux / JR; TOUCH.my = uy / JR; TOUCH.moving = Math.hypot(TOUCH.mx, TOUCH.my) > 0.12;
    } else if (e.pointerId === lid) {
      var sens = 0.0042 * (camera.fov / 75);
      P.yaw -= (e.clientX - lx) * sens; P.pitch = clamp(P.pitch - (e.clientY - ly) * sens, -1.5, 1.5);
      lx = e.clientX; ly = e.clientY;
    }
  });
  function endPad(e) {
    if (e.pointerId === jid) { jid = null; joyEl.hidden = true; ghost.hidden = false; TOUCH.moving = false; TOUCH.mx = TOUCH.my = 0; }
    if (e.pointerId === lid) lid = null;
  }
  tpad.addEventListener('pointerup', endPad); tpad.addEventListener('pointercancel', endPad);
  $('touch').addEventListener('contextmenu', function (e) { e.preventDefault(); });
  function buzz() { try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) {} }
  function holdBtn(id, on, off) {
    var b = $(id);
    b.addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); buzz(); b.classList.add('on'); on(); try { b.setPointerCapture(e.pointerId); } catch (er) {} });
    ['pointerup', 'pointercancel'].forEach(function (n) { b.addEventListener(n, function () { b.classList.remove('on'); if (off) off(); }); });
  }
  function tapBtn(id, fn) { $(id).addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); buzz(); fn($(id)); }); }
  function fireUp() { mouse.down = $('tFire').classList.contains('on') || $('tFire2').classList.contains('on'); }
  holdBtn('tFire', function () { mouse.down = true; }, fireUp);
  holdBtn('tFire2', function () { mouse.down = true; }, fireUp);
  holdBtn('tJump', function () { keys.Space = true; if (P.hook) releaseHook(true); }, function () { keys.Space = false; });
  holdBtn('tHook', function () { keys.KeyE = true; }, function () { keys.KeyE = false; });
  holdBtn('tSb', function () { $('sb').hidden = false; }, function () { $('sb').hidden = true; });
  tapBtn('tReload', function () { startReload(); });
  tapBtn('tWeapon', function () { switchWeapon(P.w + 1); });
  tapBtn('tAds', function () { setTouchAds(!mouse.right); });
  tapBtn('tSprint', function (b) { TOUCH.sprint = !TOUCH.sprint; b.classList.toggle('on', TOUCH.sprint); });
  tapBtn('tPause', function () { pauseGame(); });
  tapBtn('tNade', function () { throwNade(); });
  tapBtn('tSupport', function () { useSupport(); });
  tapBtn('tCrouch', function () { toggleCrouch(); });
  tapBtn('tBag', function () { openBag(); });
  $('bagClose').addEventListener('click', closeBag);
  // 撃つボタンを押したまま指をずらすと視点も動く(大手スマホFPS風)
  var fid = null, fx = 0, fy = 0, tf = $('tFire');
  tf.addEventListener('pointerdown', function (e) { fid = e.pointerId; fx = e.clientX; fy = e.clientY; });
  tf.addEventListener('pointermove', function (e) {
    if (e.pointerId !== fid || state !== 'playing') return;
    var sn = 0.0042 * (camera.fov / 75);
    P.yaw -= (e.clientX - fx) * sn; P.pitch = clamp(P.pitch - (e.clientY - fy) * sn, -1.5, 1.5); fx = e.clientX; fy = e.clientY;
  });
  ['pointerup', 'pointercancel'].forEach(function (n) { tf.addEventListener(n, function () { fid = null; }); });
  // 画面下の武器スロットを直接タップして切替
  $('wb').addEventListener('pointerdown', function (e) {
    if (CTRL !== 'touch' || state !== 'playing') return;
    var s = e.target.closest ? e.target.closest('.slot') : null; if (!s) return;
    var i = [].indexOf.call($('wb').children, s); if (i >= 0) { e.preventDefault(); switchWeapon(i); }
  });
  function updateTouchUI() {
    var vis = state === 'playing' && CTRL === 'touch', cur = !$('touch').hidden;
    if (vis !== cur) { $('touch').hidden = !vis; resetTouch(); }
    if (vis) $('tSb').hidden = !NET.on;
  }

  /* ---------- online: lobby / rooms / matchmaking / sync ---------- */
  // マップは固定シードなので全員同じ。サーバーは部屋管理と位置・射撃・被弾の中継(ダメージ・死亡はクライアント申告)。
  var NET = {
    on: false, ws: null, id: null, name: '', room: null, remotes: {},
    sendT: 0, lastBy: null, cdEnd: 0, connection: null, stats: Object.create(null),
    playersOff: null, messageOff: null, closedOff: null, rooms: [], match: null,
    matchEndPending: false, lastHudSecond: -1
  };
  var FPS_GAME_ID = '804a2b62-28e5-4e4a-a60e-f6c0386e819b';
  var MENU_TEXT = $('ovText').textContent, SCRS = ['scrMain', 'scrRoom'];
  function setMsg(id, t) { $(id).textContent = t || ''; }
  var lobbyActionBusy = false;
  function runLobbyAction(action, trigger) {
    if (lobbyActionBusy) return Promise.resolve(false);
    lobbyActionBusy = true;
    var controls = ['btnQuick', 'btnJoin', 'btnCreate', 'crOk', 'btnRefresh', 'rmStart', 'rmLeave'].map($);
    if (trigger && controls.indexOf(trigger) < 0) controls.push(trigger);
    var previousDisabled = controls.map(function (button) { return button ? button.disabled : false; });
    controls.forEach(function (button) { if (button) button.disabled = true; });
    return Promise.resolve().then(action).then(function () { return true; }).catch(function (error) {
      setMsg('mainMsg', error && error.message || '操作を完了できませんでした。');
      return false;
    }).finally(function () {
      lobbyActionBusy = false;
      controls.forEach(function (button, index) {
        if (button) button.disabled = previousDisabled[index];
      });
    });
  }
  function setLobbyConnected(connected) {
    connected = !!connected;
    $('connectBadge').className = connected ? 'tag' : 'tag play';
    $('connectBadge').textContent = connected ? '接続済み' : '未接続';
    $('connectText').textContent = connected
      ? 'KUROアカウントでログイン中です。ルームを選んで対戦できます。'
      : 'KUROアカウントでログインすると、ルーム作成やオンライン対戦が利用できます。';
    $('mainName').textContent = connected ? NET.name : 'KUROアカウント未接続';
    $('lbConnect').textContent = connected ? 'アカウントを再確認' : 'アカウントを接続';
    $('onlineActions').hidden = !connected;
  }
  function lobbyScr(n) {
    var screen = SCRS.indexOf(n) >= 0 ? n : 'scrMain';
    for (var i = 0; i < SCRS.length; i++) $(SCRS[i]).hidden = SCRS[i] !== screen;
  }
  function showLobby(scr) {
    overlay.hidden = true; $('lobby').hidden = false; hud.hidden = true; state = 'menu';
    $('upg').hidden = true; $('bag').hidden = true; $('touch').hidden = true;
    unlockPointer(); mouse.down = false; mouse.right = false;
    lobbyScr(scr || 'scrMain');
    if (!scr || scr !== 'scrRoom') setLobbyConnected(!!NET.id);
  }
  async function backToMenu() {
    $('lobby').hidden = true;
    await netLeaveRoom();
    hud.hidden = true; state = 'menu';
    showOverlay('menu', 'ブロックFPS', MENU_TEXT, best > 0 ? 'ハイスコア ' + best : '', 'ソロで遊ぶ');
  }
  async function returnToTitle() {
    await netLeaveRoom();
    keys = {}; mouse.down = false; mouse.right = false;
    resetTouch(); unlockPointer();
    $('bag').hidden = true; $('upg').hidden = true; $('sb').hidden = true;
    $('touch').hidden = true; $('lobby').hidden = true; $('hud').hidden = true;
    $('scope').hidden = true;
    state = 'menu';
    showOverlay('menu', 'ブロックFPS', MENU_TEXT, best > 0 ? 'ハイスコア ' + best : '', 'ソロで遊ぶ');
  }
  function netSafeSend(type, data) {
    if (!NET.connection || typeof NET.connection.send !== 'function') return;
    try {
      var pending = NET.connection.send(type, data);
      if (pending && typeof pending.catch === 'function') pending.catch(function (error) {
        if (NET.connection) console.warn('KURO FPS online send failed:', error && error.message || error);
      });
    } catch (error) { console.warn('KURO FPS online send failed:', error && error.message || error); }
  }
  function netSend(o) {
    if (!NET.connection || !o) return;
    if (o.t === 'st') {
      netSafeSend('fps-state', { x: P.x, y: P.y, z: P.z, yaw: P.yaw, pitch: P.pitch });
    } else if (o.t === 'hit') {
      netSafeSend('fps-state', { x: P.x, y: P.y, z: P.z, yaw: P.yaw, pitch: P.pitch });
      netSafeSend('fps-hit', {
        targetId: String(o.id || ''),
        damage: Math.max(1, Math.round(Number(o.d) || 1)),
        weapon: Math.max(0, Math.min(3, Math.floor(Number(o.weapon) || 0))),
        shotId: String(o.shotId || ''),
        origin: Array.isArray(o.origin) ? o.origin.map(Number) : [],
        rays: Array.isArray(o.rays) ? o.rays.map(ray => Array.isArray(ray) ? ray.map(Number) : ray) : []
      });
    } else if (o.t === 'respawn') {
      netSafeSend('fps-respawn', {});
    } else if (o.t === 'shot') {
      netSafeSend('fps-shot', {
        a: [Number(o.a[0]), Number(o.a[1]), Number(o.a[2])],
        b: [Number(o.b[0]), Number(o.b[1]), Number(o.b[2])]
      });
    }
  }
  function el2(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function netStat(id) {
    id = String(id || '');
    if (!NET.stats[id]) NET.stats[id] = { k: 0, d: 0 };
    return NET.stats[id];
  }
  function netPlayerRows(players) {
    return (players || []).map(function (p) {
      var id = String(p.userId || p.id || '');
      var stat = netStat(id);
      return { id: id, name: String(p.displayName || p.name || 'プレイヤー'), k: stat.k, d: stat.d };
    }).filter(function (p) { return !!p.id; });
  }
  function netRefreshRoom(players) {
    if (!NET.connection) return;
    var raw = NET.connection.room || {};
    var roster = netPlayerRows(players || (NET.connection.getPlayers ? NET.connection.getPlayers() : []));
    NET.room = {
      id: String(raw.id || ''),
      code: String(raw.room_code || raw.roomCode || ''),
      name: 'ブロックFPS対戦',
      max: Math.max(2, Number(raw.max_players || raw.maxPlayers || 8)),
      host: String(raw.host_user_id || raw.hostUserId || ''),
      players: roster,
      quick: false
    };
    syncRemotes();
    renderRoom();
    updateNetHud();
  }
  function netAddRemote(id, name) {
    id = String(id || '');
    if (!id || NET.remotes[id] || id === NET.id) return;
    var ch = makeBlocky({ shirt: 0xd9482f, pants: 0x3a3f4b, face: 'angry', vest: 0x2d3340, helmet: 0x5a5f66 });
    for (var i = 0; i < ch.meshes.length; i++) ch.meshes[i].userData.remote = id;
    scene.add(ch.group);
    NET.remotes[id] = { ch: ch, name: name || 'プレイヤー', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, walk: 0, mv: 0, init: false };
  }
  function netRemoveRemote(id) { var r = NET.remotes[String(id)]; if (r) { scene.remove(r.ch.group); delete NET.remotes[String(id)]; } }
  function netClear() { Object.keys(NET.remotes).forEach(netRemoveRemote); }
  function syncRemotes() {
    var ps = NET.room ? NET.room.players : [], keep = {}, i;
    for (i = 0; i < ps.length; i++) { keep[String(ps[i].id)] = 1; netAddRemote(ps[i].id, ps[i].name); }
    Object.keys(NET.remotes).forEach(function (id) { if (!keep[id]) netRemoveRemote(id); });
  }
  function netUpdateKda() {
    if (!NET.room) return;
    NET.room.players.forEach(function (p) {
      var stat = netStat(p.id); p.k = stat.k; p.d = stat.d;
    });
    updateNetHud();
  }
  function netApplyScoreboard(players) {
    if (!Array.isArray(players)) return;
    players.forEach(function (row) {
      var id = String(row && row.id || '');
      if (!id) return;
      NET.stats[id] = { k: Math.max(0, Number(row.k) || 0), d: Math.max(0, Number(row.d) || 0) };
    });
    netUpdateKda();
  }
  function netStart(matchState) {
    if (matchState && typeof matchState === 'object') NET.match = matchState;
    if (NET.on) {
      if (NET.match && NET.match.fpsStats) netApplyScoreboard(NET.match.fpsStats);
      updateNetHud();
      return;
    }
    NET.on = true;
    NET.matchEndPending = false;
    NET.stats = Object.create(null);
    if (NET.room) NET.room.players.forEach(function (p) { NET.stats[p.id] = { k: 0, d: 0 }; });
    if (NET.match && NET.match.fpsStats) netApplyScoreboard(NET.match.fpsStats);
    $('lobby').hidden = true;
    document.body.classList.add('online');
    netClear();
    syncRemotes();
    initAudio();
    startGame();
    netSpawn();
    updateNetHud();
  }
  function netFinishMatch(matchState) {
    if (matchState && typeof matchState === 'object') NET.match = matchState;
    if (NET.match && NET.match.fpsStats) netApplyScoreboard(NET.match.fpsStats);
    NET.on = false;
    NET.matchEndPending = true;
    document.body.classList.remove('online');
    state = 'over';
    mouse.down = false; mouse.right = false;
    hud.hidden = true; $('touch').hidden = true; $('netHud').hidden = true;
    unlockPointer();
    var rows = NET.room ? NET.room.players.slice().sort(function (a, b) { return b.k - a.k || a.d - b.d; }) : [];
    var top = rows.length ? rows[0] : null;
    var tied = rows.filter(function (p) { return top && p.k === top.k; });
    var result = top ? (tied.length > 1 ? '引き分け: ' + tied.map(function (p) { return p.name; }).join(' / ') : '勝者: ' + top.name) : '試合が終了しました。';
    var detail = rows.map(function (p, i) { return (i + 1) + '位 ' + p.name + '  K ' + p.k + ' / D ' + p.d; }).join('　　');
    showOverlay('over', '対戦終了', result, detail, 'ロビーへ戻る');
    $('go').textContent = 'ロビーへ戻る';
    $('returnTitle').hidden = true;
    $('goNet').hidden = true;
  }
  async function netTryFinishMatch() {
    if (!NET.on || !NET.match || NET.match.phase !== 'playing' || !NET.connection ||
        !NET.room || NET.room.host !== NET.id || NET.matchEndPending) return;
    var rules = NET.match.rules || { mode: 'free', limit: 0 };
    var rows = NET.room.players.slice().sort(function (a, b) { return b.k - a.k || a.d - b.d; });
    var finished = false;
    if (rules.mode === 'frag' && rows.some(function (p) { return p.k >= Number(rules.limit || 20); })) finished = true;
    if (rules.mode === 'time' && Date.now() >= Number(NET.match.startedAt || Date.now()) + Number(rules.limit || 300) * 1000) finished = true;
    if (!finished) return;
    NET.matchEndPending = true;
    try {
      await NET.connection.send('fps-finish', { reason: rules.mode });
    } catch (error) {
      NET.matchEndPending = false;
      console.warn('KURO FPS match finish failed:', error && error.message || error);
    }
  }
  function netHandleMessage(message) {
    if (!message || !NET.connection) return;
    var data = message.data || {}, from = String(message.from || '');
    if (message.type === 'room-state-updated') {
      var nextState = data && data.state;
      if (nextState && nextState.phase === 'playing') netStart(nextState);
      else if (nextState && nextState.phase === 'finished') netFinishMatch(nextState);
      return;
    }
    if (message.type === 'fps-state') {
      if (!from || from === NET.id || ![data.x, data.y, data.z, data.yaw, data.pitch].every(function (v) { return Number.isFinite(Number(v)); })) return;
      var remotePlayer = (NET.room && NET.room.players.find(function (p) { return p.id === from; })) || null;
      netAddRemote(from, remotePlayer && remotePlayer.name || 'プレイヤー');
      var r = NET.remotes[from];
      if (!r) return;
      if (!r.init) { r.x = Number(data.x); r.y = Number(data.y); r.z = Number(data.z); r.init = true; }
      r.tx = Number(data.x); r.ty = Number(data.y); r.tz = Number(data.z);
      r.yaw = Number(data.yaw); r.pitch = Number(data.pitch);
      return;
    }
    if (message.type === 'fps-shot') {
      if (Array.isArray(data.a) && Array.isArray(data.b) && data.a.length === 3 && data.b.length === 3) {
        addTracer(new THREE.Vector3(Number(data.a[0]), Number(data.a[1]), Number(data.a[2])), new THREE.Vector3(Number(data.b[0]), Number(data.b[1]), Number(data.b[2])), 0xffb27a);
      }
      return;
    }
    if (message.type === 'fps-hit') {
      if (String(data.targetId || '') === NET.id && from && from !== NET.id) {
        NET.lastBy = from;
        damagePlayer(Math.max(1, Math.min(420, Number(data.damage) || 1)), Number(data.sourceX), Number(data.sourceZ), 'player');
      }
      return;
    }
    if (message.type === 'fps-scoreboard') {
      if (NET.match && data.matchId && data.matchId === NET.match.matchId) netApplyScoreboard(data.players);
      return;
    }
    if (message.type === 'fps-died') {
      var deadStat = netStat(from);
      if (from) deadStat.d++;
      var killerId = String(data.killerId || '');
      if (killerId) netStat(killerId).k++;
      if (killerId === NET.id) showBanner('撃破!');
      netUpdateKda();
      return;
    }
  }
  function netAttachRoom(connection) {
    if (!connection || typeof connection.getPlayers !== 'function') throw new Error('対戦ルームを初期化できませんでした。');
    NET.connection = connection;
    NET.match = null;
    NET.matchEndPending = false;
    NET.room = null;
    netRefreshRoom(connection.getPlayers());
    NET.playersOff = connection.onPlayersChange(function (players) { netRefreshRoom(players); });
    NET.messageOff = connection.onMessage(function (message) { netHandleMessage(message); });
    NET.closedOff = connection.onRoomClosed(function () {
      if (NET.connection !== connection) return;
      NET.connection = null;
      NET.room = null;
      NET.on = false;
      netClear();
      document.body.classList.remove('online');
      $('netHud').hidden = true;
      $('sb').hidden = true;
      if (state === 'playing' || state === 'paused') {
        state = 'over'; hud.hidden = true; unlockPointer();
        showOverlay('over', 'ルームが終了しました', '対戦ルームが閉じられました。', '', 'もういちど');
      } else if (!$('lobby').hidden) {
        lobbyScr('scrMain');
        setMsg('mainMsg', 'ルームが終了しました。');
      }
    });
    NET.room.host = String((connection.room && connection.room.host_user_id) || NET.room.host || '');
    NET.room.players = netPlayerRows(connection.getPlayers());
    renderRoom();
    updateNetHud();
    if (connection.getDurableState) {
      connection.getDurableState().then(function (snapshot) {
        if (NET.connection !== connection) return;
        if (snapshot && snapshot.state && snapshot.state.phase === 'playing') netStart(snapshot.state);
        else if (snapshot && snapshot.state && snapshot.state.phase === 'finished') netFinishMatch(snapshot.state);
      }).catch(function (error) { console.warn('KURO FPS room snapshot unavailable:', error); });
    }
  }
  async function netLeaveRoom() {
    var connection = NET.connection;
    NET.connection = null;
    if (NET.playersOff) { try { NET.playersOff(); } catch (e) {} NET.playersOff = null; }
    if (NET.messageOff) { try { NET.messageOff(); } catch (e) {} NET.messageOff = null; }
    if (NET.closedOff) { try { NET.closedOff(); } catch (e) {} NET.closedOff = null; }
    NET.on = false;
    NET.room = null;
    NET.sendT = 0;
    netClear();
    document.body.classList.remove('online');
    $('netHud').hidden = true;
    $('sb').hidden = true;
    $('upg').hidden = true;
    if (connection && typeof connection.leave === 'function') {
      try { await connection.leave(); } catch (error) { console.warn('KURO FPS room leave failed:', error); }
    }
  }
  function netUpdateStatus() {
    var r = NET.room;
    if (!r || $('scrRoom').hidden) return;
    if (r.host === NET.id) setMsg('rmStatus', r.players.length >= 2 ? '準備完了。ゲーム開始できます。' : '参加者を待っています。2人以上で開始できます。');
    else setMsg('rmStatus', 'ホストがゲームを開始するのを待っています。');
  }
  function renderRooms(list) {
    var box = $('roomList'); box.textContent = '';
    if (!list.length) { box.appendChild(el2('div', 'note', '参加できる対戦ルームはありません。「部屋を作る」かクイックマッチを使ってください。')); return; }
    list.forEach(function (r) {
      var code = String(r.room_code || r.roomCode || '').toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) return;
      var row = el2('div', 'rm');
      row.appendChild(el2('b', '', 'ブロックFPS対戦'));
      row.appendChild(el2('span', '', String(r.player_count || r.n || 0) + ' / ' + String(r.max_players || r.max || 0)));
      row.appendChild(el2('span', 'tag', code));
      var b = el2('button', 'btn sub2', '参加'); b.type = 'button'; b.style.padding = '5px 14px';
      b.addEventListener('click', function () { void runLobbyAction(function () { return netJoinRoom(code); }, b); });
      row.appendChild(b); box.appendChild(row);
    });
    if (!box.children.length) box.appendChild(el2('div', 'note', '現在参加できるルームはありません。'));
  }
  function renderRoom() {
    var r = NET.room; if (!r) return;
    $('rmName').textContent = r.name;
    $('rmCode').textContent = r.code;
    $('rmCount').textContent = r.players.length + ' / ' + r.max + '人';
    var ul = $('rmPlayers'); ul.textContent = '';
    r.players.forEach(function (p) {
      var li = el2('li', 'rm');
      li.appendChild(el2('b', '', p.name + (p.id === NET.id ? ' (あなた)' : '')));
      if (p.id === r.host) li.appendChild(el2('span', 'tag host', 'ホスト'));
      li.appendChild(el2('span', '', 'K ' + p.k + ' / D ' + p.d));
      ul.appendChild(li);
    });
    $('rmStart').hidden = r.host !== NET.id;
    $('rmStart').disabled = r.players.length < 2;
    if ($('fpsRuleField')) $('fpsRuleField').hidden = r.host !== NET.id;
    $('rmStart').textContent = 'ゲーム開始';
    netUpdateStatus();
  }
  function updateNetHud() {
    var r = NET.room; if (!r) return;
    $('netHud').hidden = false;
    $('nhRoom').textContent = 'ROOM ' + r.code + '  ' + r.players.length + '/' + r.max;
    var me = null; r.players.forEach(function (p) { if (p.id === NET.id) me = p; });
    $('nhKd').textContent = me ? 'K ' + me.k + '  D ' + me.d : '';
    var rules = NET.match && NET.match.rules || { mode: 'free', limit: 0 };
    var timeText = 'フリー対戦';
    if (rules.mode === 'frag') timeText = '目標 ' + Number(rules.limit || 20) + ' キル';
    else if (rules.mode === 'time') {
      var left = Math.max(0, Math.ceil((Number(NET.match.startedAt || Date.now()) + Number(rules.limit || 300) * 1000 - Date.now()) / 1000));
      timeText = '残り ' + Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2);
    }
    if ($('nhTime')) $('nhTime').textContent = timeText;
    var rows = r.players.slice().sort(function (a, b) { return b.k - a.k || a.d - b.d; }), box = $('sbBody'); box.textContent = '';
    rows.forEach(function (p) {
      var row = el2('div', 'rm');
      row.appendChild(el2('b', '', p.name + (p.id === NET.id ? ' (あなた)' : '')));
      row.appendChild(el2('span', '', 'K ' + p.k));
      row.appendChild(el2('span', '', 'D ' + p.d));
      box.appendChild(row);
    });
  }
  document.addEventListener('keydown', function (e) { if (e.code === 'Tab' && state === 'playing') { e.preventDefault(); if (NET.on) $('sb').hidden = false; } });
  document.addEventListener('keyup', function (e) { if (e.code === 'Tab') $('sb').hidden = true; });

  async function netRefreshRooms() {
    setMsg('mainMsg', 'ルームを読み込み中…');
    try {
      var rooms = await window.KuroGames.multiplayer.listRooms();
      NET.rooms = Array.isArray(rooms) ? rooms : [];
      renderRooms(NET.rooms);
      setMsg('mainMsg', NET.rooms.length ? '' : 'ルームが見つかりません。新しく作成できます。');
    } catch (error) {
      setMsg('mainMsg', error && error.message || 'ルーム一覧を取得できませんでした。');
    }
  }
  async function netJoinRoom(code) {
    setMsg('mainMsg', 'ルームに参加しています…');
    try {
      var connection = await window.KuroGames.multiplayer.joinRoom(String(code || '').trim().toUpperCase());
      netAttachRoom(connection);
      lobbyScr('scrRoom');
    } catch (error) {
      var joinErrorText = error && error.message || 'ルームに参加できませんでした。';
      await netRefreshRooms();
      lobbyScr('scrMain');
      setMsg('mainMsg', joinErrorText);
    }
  }
  async function netCreateRoom(maxPlayers) {
    setMsg('mainMsg', 'ルームを作成しています…');
    try {
      var connection = await window.KuroGames.multiplayer.createRoom({ maxPlayers: maxPlayers || 8 });
      $('crPanel').hidden = true;
      $('btnCreate').setAttribute('aria-expanded', 'false');
      netAttachRoom(connection);
      lobbyScr('scrRoom');
    } catch (error) {
      setMsg('mainMsg', error && error.message || 'ルームを作成できませんでした。');
    }
  }
  async function netQuickMatch() {
    setMsg('mainMsg', '参加できるルームを探しています…');
    try {
      var rooms = await window.KuroGames.multiplayer.listRooms();
      var target = (Array.isArray(rooms) ? rooms : []).find(function (room) {
        return Number(room.player_count || 0) < Number(room.max_players || 0);
      });
      if (target && target.room_code) {
        try {
          await netJoinRoom(target.room_code);
          if (NET.connection) return;
        } catch (joinError) { console.info('KURO FPS quick-match retry:', joinError); }
      }
      await netCreateRoom(8);
    } catch (error) {
      setMsg('mainMsg', error && error.message || 'クイックマッチに接続できませんでした。');
    }
  }
  async function netConnect() {
    if (!window.KuroGames || !window.KuroGames.multiplayer) {
      setMsg('lbMsg', 'オンライン機能を読み込めませんでした。ページを再読み込みしてください。');
      return;
    }
    $('lbConnect').disabled = true;
    setMsg('lbMsg', 'KUROアカウントを確認しています…');
    try {
      try {
        await window.KuroGames.init({ gameId: FPS_GAME_ID });
      } catch (configError) {
        // Room CRUD is authorized directly by the D1 Worker; a stale config endpoint
        // must not prevent a signed-in player from using the multiplayer service.
        console.warn('KURO FPS get_config unavailable; continuing with D1 room authorization:', configError);
      }
      var user = await window.KuroGames.auth.getUser();
      if (!user || !user.id) {
        NET.id = null;
        setLobbyConnected(false);
        window.parent.postMessage({ type: 'kuro-online-login-required', action: 'login' }, '*');
        setMsg('lbMsg', 'オンライン対戦にはKUROアカウントへのログインが必要です。');
        return;
      }
      NET.id = String(user.id);
      NET.name = String(user.user_metadata && (user.user_metadata.display_name || user.user_metadata.username) || user.email || 'プレイヤー').slice(0, 24);
      // The authenticated D1 room Worker is the source of truth for multiplayer access.
      // Do not block here on a stale client-side get_config cache.
      $('mainName').textContent = NET.name;
      try { localStorage.setItem('bfps-net', JSON.stringify({ n: NET.name })); } catch (e) {}
      setLobbyConnected(true);
      if (window.KuroGames.config && window.KuroGames.config.features &&
          window.KuroGames.config.features.cloudSave === true) void loadCloudProfile();
      setMsg('lbMsg', 'KUROアカウントに接続しました。');
      showLobby('scrMain');
      await netRefreshRooms();
    } catch (error) {
      setMsg('lbMsg', error && error.message || 'KUROオンラインに接続できませんでした。');
    } finally {
      $('lbConnect').disabled = false;
    }
  }
  async function netHostStartGame() {
    if (!NET.connection || !NET.room || NET.room.host !== NET.id) return;
    if (NET.room.players.length < 2) { setMsg('rmStatus', '対戦には2人以上必要です。'); return; }
    try {
      var snapshot = await NET.connection.getDurableState();
      var current = snapshot && snapshot.state || null;
      if (current && current.phase === 'playing') { netStart(); return; }
      var selectedRule = $('fpsRule') ? $('fpsRule').value : 'free';
      var rules = selectedRule === 'frag' ? { mode: 'frag', limit: 20 }
        : selectedRule === 'time' ? { mode: 'time', limit: 300 }
        : { mode: 'free', limit: 0 };
      var next = {
        phase: 'playing',
        matchId: window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('fps-' + Date.now()),
        startedAt: Date.now(),
        rules: rules,
        players: NET.room.players.map(function (p) { return { id: p.id, name: p.name }; })
      };
      var result = await NET.connection.updateHostState(next, snapshot && snapshot.updatedAt || null);
      if (result && result.forbidden) throw new Error('ゲームを開始できるのはホストだけです。');
      if (result && result.conflict) throw new Error('対戦状態が更新されました。もう一度開始してください。');
      netStart(result && result.state || next);
    } catch (error) {
      setMsg('rmStatus', error && error.message || 'ゲームを開始できませんでした。');
    }
  }
  function netSpawn() {
    var i; resetWeapons(); P.hp = 100; P.vx = P.vz = P.vy = 0; P.y = 0; P.gas = 100; if (P.hook) releaseHook(false);
    P.x = (Math.random() * 2 - 1) * (ARENA - 8); P.z = (Math.random() * 2 - 1) * (ARENA - 8);
    for (i = 0; i < 3; i++) pushOut(P, 0.4, 0);
    P.yaw = Math.random() * TAU; P.pitch = 0;
  }
  function netRespawn() {
    netSpawn();
    netSend({ t: 'respawn' });
    showBanner('やられた! リスポーン');
  }
  function netMeshes(list) { Object.keys(NET.remotes).forEach(function (id) { var ms = NET.remotes[id].ch.meshes; for (var i = 0; i < ms.length; i++) list.push(ms[i]); }); }
  function netHit(id, dmg, weapon, shotId, origin, rays) {
    netSend({
      t: 'hit', id: id, d: Math.round(dmg), weapon: weapon, shotId: shotId,
      origin: origin, rays: rays
    });
  }
  function netShot(a, b) { if (NET.on) netSend({ t: 'shot', a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] }); }
  function netTick(dt) {
    if (!NET.on) return;
    NET.sendT += dt;
    if (NET.sendT > 0.066) { NET.sendT = 0; netSend({ t: 'st' }); }
    var second = Math.floor(Date.now() / 1000);
    if (NET.lastHudSecond !== second) { NET.lastHudSecond = second; updateNetHud(); }
    var k = Math.min(1, dt * 12);
    Object.keys(NET.remotes).forEach(function (id) {
      var r = NET.remotes[id]; if (r.tx === undefined) return;
      r.x += (r.tx - r.x) * k; r.y += (r.ty - r.y) * k; r.z += (r.tz - r.z) * k;
      r.ch.group.position.set(r.x, r.y, r.z); r.ch.group.rotation.y = r.yaw + Math.PI;
      animateChar(r.ch, dt, { aim: r.pitch, air: Math.abs(r.ch.an.vy) > 2, crouch: false });
    });
  }

  // --- Unified online lobby controls ---
  $('goNet').addEventListener('click', function () {
    initAudio();
    showLobby('scrMain');
    if (NET.id) void netRefreshRooms();
  });
  try { var savedNet = JSON.parse(localStorage.getItem('bfps-net') || '{}'); if (savedNet.n) NET.name = savedNet.n; } catch (e) {}
  $('lbConnect').addEventListener('click', function () { void netConnect(); });
  $('btnDisc').addEventListener('click', backToMenu);
  $('btnQuick').addEventListener('click', function () { void runLobbyAction(function () { return netQuickMatch(); }, $('btnQuick')); });
  $('btnCreate').addEventListener('click', function () {
    var panel = $('crPanel');
    panel.hidden = !panel.hidden;
    $('btnCreate').setAttribute('aria-expanded', String(!panel.hidden));
    setMsg('mainMsg', '');
    if (!panel.hidden) $('crMax').focus();
  });
  $('crBack').addEventListener('click', function () {
    $('crPanel').hidden = true;
    $('btnCreate').setAttribute('aria-expanded', 'false');
  });
  $('crOk').addEventListener('click', function () { void runLobbyAction(function () { return netCreateRoom(+$('crMax').value); }, $('crOk')); });
  $('btnJoin').addEventListener('click', function () {
    var code = $('jcCode').value.trim().toUpperCase();
    if (code) void runLobbyAction(function () { return netJoinRoom(code); }, $('btnJoin'));
    else { $('jcCode').focus(); setMsg('mainMsg', '6文字のルームコードを入力してください。'); }
  });
  $('jcCode').addEventListener('input', function () {
    $('jcCode').value = $('jcCode').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('jcCode').addEventListener('keydown', function (event) {
    if (event.key === 'Enter') { event.preventDefault(); $('btnJoin').click(); }
  });
  $('btnRefresh').addEventListener('click', function () { void netRefreshRooms(); });
  $('rmStart').addEventListener('click', function () {
    void runLobbyAction(function () { return netHostStartGame(); }, $('rmStart'));
  });
  $('rmLeave').addEventListener('click', function () {
    void runLobbyAction(function () {
      return netLeaveRoom().then(function () { lobbyScr('scrMain'); setLobbyConnected(!!NET.id); void netRefreshRooms(); });
    }, $('rmLeave'));
  });
  $('leaveNet').addEventListener('click', function () {
    void netLeaveRoom().then(function () { showLobby('scrMain'); void netRefreshRooms(); });
  });

  /* ---------- waves & loop ---------- */
  function waves(dt) {
    if (!G.waveActive) {
      G.nextWaveT -= dt;
      if (G.nextWaveT <= 0) { G.wave++; G.queue = waveQueue(G.wave);
        if (solo() && MODE === 'rush') { G.queue = []; for (var bi = 0; bi < Math.min(3, Math.ceil(G.wave / 2)); bi++) G.queue.push('boss'); for (var gi = 0; gi < 2 + G.wave; gi++) G.queue.push(gi % 3 === 2 ? 'runner' : 'grunt'); }
        if (solo()) { if (G.wave >= 5) unlock('w5'); if (G.wave >= 10) unlock('w10'); } G.toSpawn = G.queue.length; G.waveActive = true; G.spawnT = 0; showBanner(G.queue.indexOf('boss') >= 0 ? '警告! ボス出現' : 'ウェーブ ' + G.wave); if (G.wave % 5 === 0) { tone(220, 110, 0.9, 'sawtooth', 0.14); } }
      return;
    }
    G.spawnT -= dt;
    var cap = Math.min(4 + G.wave, 10);
    if (G.toSpawn > 0 && enemies.length < cap && G.spawnT <= 0) {
      if (spawnEnemy(G.queue[0])) { G.queue.shift(); G.toSpawn--; G.spawnT = 0.7; } else G.spawnT = 0.2;
    }
    if (G.toSpawn === 0 && enemies.length === 0) {
      G.waveActive = false; G.nextWaveT = 3.2;
      score += Math.round(100 * G.wave * DF.score); P.hp = Math.min(M.maxHp, P.hp + 15); if (!OWN) { P.nades = Math.min(5, P.nades + 1); for (var k = 0; k < WEAPONS.length; k++) if (WEAPONS[k].reserve !== Infinity) ws[k].reserve = Math.min(Math.round(WEAPONS[k].reserve * 1.5), ws[k].reserve + Math.ceil(WEAPONS[k].pickup / 2)); }
      showBanner('ウェーブクリア!');
      openUpgrade();
    }
  }
  function step(dt) {
    var lk = (keys.ArrowLeft ? 1 : 0) - (keys.ArrowRight ? 1 : 0), pk = (keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0);
    P.yaw += lk * 2.2 * dt; P.pitch = clamp(P.pitch + pk * 1.6 * dt, -1.5, 1.5);
    mouseSteer(dt);
    updatePlayer(dt);
    placeCamera(dt);
    P.cool = Math.max(0, P.cool - dt); P.heat = Math.max(0, P.heat - dt * 1.8);
    if (P.reload > 0) {
      P.reload -= dt;
      if (P.reload <= 0) {
        P.reload = 0;
        var s = ws[P.w], take = Math.min(magOf(P.w) - s.mag, s.reserve);
        s.mag += take; if (s.reserve !== Infinity) s.reserve -= take;
      }
    }
    var wantFire = mouse.down || keys.KeyF || keys.Enter;
    if (wantFire) { if (WEAPONS[P.w].auto || !P.fireLatch) { if (playerShoot()) P.fireLatch = true; } }
    else P.fireLatch = false;
    if (ws[P.w].mag <= 0 && P.reload <= 0) startReload();
    if (state !== 'playing') return;
    ST.t += dt; ST.hurtT += dt; P.nadeCool = Math.max(0, P.nadeCool - dt);
    if (ST.comboT > 0) { ST.comboT -= dt; if (ST.comboT <= 0) ST.combo = 0; }
    if (!NET.on && !OWN && ST.hurtT > 5 && P.hp < 50) P.hp = Math.min(50, P.hp + 8 * dt);
    if (!NET.on && !P.drop) waves(dt);
    if (state !== 'playing') return;
    updateNades(dt);
    updateGearFx(dt);
    updateCorpses(dt);
    updateSupport(dt);
    updateMetaHud(dt);
    updateHeli(dt);
    updateLoot();
    if (!NET.on && MODE === 'time') {
      RUN.left -= dt;
      if (RUN.left <= 0) { RUN.left = 0; RUN.timeUp = true; if (score >= 20000) unlock('t20k'); gameOver(); return; }
    }
    netTick(dt);
    for (var i = 0; i < enemies.length; i++) updateEnemy(enemies[i], dt);
    separateEnemies();
    updateRockets(dt);
    updatePickups(dt);
    updateFx(dt);
    updateHud(dt);
  }
  function orbit(dt) {
    hookG.visible = false; anchorM.visible = false;
    orbitA += dt * 0.25;
    camera.position.set(Math.sin(orbitA) * 9, 3.4, Math.cos(orbitA) * 9);
    camera.lookAt(0, 1.2, 0);
    for (var i = 0; i < viewModels.length; i++) viewModels[i].visible = false;
    avatar.group.visible = true;
    avatar.group.position.set(0, 0, 0); avatar.group.rotation.y = orbitA * 0.6 + 0.5;
    avatar.an.px = null; avatar.an.vf = 0; avatar.an.vs = 0;
    animateChar(avatar, dt, { aim: null });
    updateCorpses(dt);
    updateFx(dt);
  }
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
    for (var i = 0; i < clouds.length; i++) { clouds[i].position.x += dt * 1.2; if (clouds[i].position.x > 220) clouds[i].position.x = -220; }
    if (state === 'playing') step(dt);
    else if (state === 'menu' || state === 'over') orbit(dt);
    $('lockGate').hidden = !(state === 'playing' && CTRL === 'pc' && document.pointerLockElement !== canvas);
    updateTouchUI();
    skyDome.position.copy(camera.position);
    renderer.render(scene, camera);
  }

  /* ---------- flow ---------- */
  function lockPointer() {
    if (CTRL === 'touch') return;
    try {
      var r = canvas.requestPointerLock({ unadjustedMovement: true });
      if (r && r.catch) r.catch(function () { try { canvas.requestPointerLock(); } catch (e2) {} });
    } catch (e) { try { canvas.requestPointerLock(); } catch (e3) {} }
  }
  function unlockPointer() { try { if (document.exitPointerLock) document.exitPointerLock(); } catch (e) {} }
  function showOverlay(mode, title, text, stats, btn) {
    ovMode = mode;
    $('diffWrap').style.display = mode === 'paused' ? 'none' : '';
    $('meta').hidden = mode === 'paused';
    $('soloSettings').hidden = mode === 'paused';
    $('soloModePanel').hidden = mode === 'paused';
    $('leaveNet').hidden = !(NET.on && mode === 'paused'); $('goNet').hidden = (mode === 'paused');
    $('returnTitle').hidden = !((mode === 'paused' && !NET.on) || mode === 'over');
    $('ovTitle').textContent = title; $('ovText').textContent = text; $('ovStats').textContent = stats; $('go').textContent = btn;
    overlay.hidden = false; overlay.scrollTop = 0; overlay.querySelector('.card').scrollTop = 0;
  }
  function startGame() {
    initAudio(); resetGame();
    $('lobby').hidden = true;
    state = 'playing'; overlay.hidden = true; hud.hidden = false;
    steerArmed = false; thirdPerson = false; camera.fov = 75; camera.updateProjectionMatrix(); shownW = -1;
    startRun(); lockPointer(); last = performance.now();
  }
  function pauseGame() {
    if (state !== 'playing') return;
    state = 'paused'; mouse.down = false; mouse.right = false; if (P.hook) releaseHook(false); P.hookLatch = false;
    showOverlay('paused', 'ポーズ中', '準備ができたらボタンを押して再開。', '', 'つづける');
    unlockPointer();
  }
  function resumeGame() {
    state = 'playing'; overlay.hidden = true; steerArmed = false; lockPointer(); last = performance.now();
  }
  function submitSoloRanking() {
    try {
      var cfg = window.KuroGames && window.KuroGames.config;
      if (!cfg || !cfg.features || cfg.features.ranking !== true ||
          !window.KuroGames.ranking || NET.on) return;
      window.KuroGames.ranking.submit(Math.max(0, Math.round(score)), {
        mode: 'blockfps-' + MODE,
        metadata: { kills: ST.kills, heads: ST.heads, waves: G.wave, accuracy: ST.shots ? Math.round(ST.hits / ST.shots * 100) : 0 }
      }).catch(function (error) { console.warn('ブロックFPSのランキング送信に失敗しました:', error && error.message || error); });
    } catch (_) {}
  }
  function gameOver() {
    if (NET.on) return netFinishMatch(NET.match);
    state = 'over'; mouse.down = false; mouse.right = false; hud.hidden = true;
    flashLight.intensity = 0;
    var modeBest = MODE === 'survival' ? best : (PROF.bests[MODE] || 0);
    var record = score > modeBest;
    if (record) modeBest = score;
    if (MODE === 'survival' && score > best) { best = score; try { localStorage.setItem('blockfps-best', String(best)); } catch (e) {} }
    var xpText = endRun();
    submitSoloRanking();
    unlockPointer();
    showOverlay('over', RUN.timeUp ? 'タイムアップ' : 'ゲームオーバー', 'ウェーブ ' + Math.max(1, G.wave) + ' までたどり着いた。もう一回いける?', (record ? '★新記録! ' : '') + 'スコア ' + score + '  ハイスコア ' + modeBest, 'もういちど');
    var acc = ST.shots ? Math.round(ST.hits / ST.shots * 100) : 0, sec = Math.floor(ST.t);
    $('ovText').textContent += xpText;
    var rank = G.wave >= 15 ? 'S' : G.wave >= 10 ? 'A' : G.wave >= 7 ? 'B' : G.wave >= 4 ? 'C' : 'D';
    $('ovText').textContent += ' / ' + (MODE === 'survival' ? 'ランク ' + rank : (MODE === 'time' ? 'タイムアタック' : MODE === 'drop' ? '降下作戦' : 'ボスラッシュ')) + '(' + DF.name + ')・撃破 ' + ST.kills + '・ヘッドショット ' + ST.heads + '・命中率 ' + acc + '%(銃弾)・最大連続 ' + ST.best + '・生存 ' + Math.floor(sec / 60) + '分' + (sec % 60) + '秒';
  }
  $('ovStats').textContent = best > 0 ? 'ハイスコア ' + best : '';
  var GATE_TXT = 'クリックしてマウスを固定';
  $('lockGate').addEventListener('click', function () { lockPointer(); });
  document.addEventListener('pointerlockerror', function () { $('lockGateText').textContent = 'マウスを固定できません。ブラウザでこのファイルを直接開いてください(クリックで再試行)'; });
  document.addEventListener('pointerlockchange', function () { if (document.pointerLockElement === canvas) $('lockGateText').textContent = GATE_TXT; });
  ['mode', 'skin', 'perk'].forEach(function (id) { if (!$(id)) return; $(id).addEventListener('change', function () { PROF[id] = this.value; saveProf(); if (id === 'skin') applySkin(); if (id === 'mode') updateModeDescription(); }); });
  drawMenu(); applySkin();
  if (window.KuroGames && typeof window.KuroGames.init === 'function') {
    window.KuroGames.init({ gameId: FPS_GAME_ID }).then(function (config) {
      var features = config && config.features || {};
      if (features.cloudSave === true) void loadCloudProfile();
    }).catch(function (error) {
      console.info('ブロックFPSのアカウント連携は未接続です:', error && error.message || error);
    });
  }
  $('diff').addEventListener('change', function () { try { localStorage.setItem('blockfps-diff', this.value); } catch (e) {} });
  $('go').addEventListener('click', async function () {
    if (this.disabled) return;
    this.disabled = true;
    try {
      if (ovMode === 'paused') resumeGame();
      else if (NET.room && !NET.on && ovMode === 'over') showLobby('scrRoom');
      else { await netLeaveRoom(); startGame(); }
    } finally { this.disabled = false; }
  });
  $('returnTitle').addEventListener('click', function () { void returnToTitle(); });

  document.addEventListener('pointerlockchange', function () {
    if (document.pointerLockElement === canvas) { lockGranted = true; if (state === 'paused') resumeGame(); }
    else { if (lockGranted && state === 'playing') pauseGame(); lockGranted = false; }
  });
  document.addEventListener('keydown', function (e) {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.code === 'KeyM') { muted = !muted; return; }
    if (state === 'bag') { if (e.code === 'Tab' || e.code === 'KeyI' || e.code === 'Escape') { e.preventDefault(); closeBag(); } return; }
    if (e.code === 'KeyH' && !e.repeat) { pickNearest(); }
    if (state === 'playing' && OWN && (e.code === 'Tab' || e.code === 'KeyI')) { e.preventDefault(); openBag(); return; }
    if (e.code === 'KeyV' && P && P.drop) return;
    if (state === 'upgrade') { var u = /^(?:Digit|Numpad)([1-7])$/.exec(e.code); if (u && !e.repeat) { if (+u[1] <= 3) chooseUpgrade(+u[1] - 1); else buyItem(+u[1] - 4); } return; }
    if (state !== 'playing') return;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) e.preventDefault();
    keys[e.code] = true;
    if (document.pointerLockElement !== canvas && Date.now() - (window._lockTry || 0) > 1200) { window._lockTry = Date.now(); lockPointer(); }
    if (e.code === 'Space' && P.hook) releaseHook(true);
    if (e.code === 'KeyR') startReload();
    if (e.code === 'KeyG' && !e.repeat) throwNade();
    if (e.code === 'KeyQ' && !e.repeat) useSupport();
    if (e.code === 'KeyC' && !e.repeat) toggleCrouch();
    if (e.code === 'KeyV') thirdPerson = !thirdPerson;
    if (e.code === 'KeyP') pauseGame();
    if (e.code === 'KeyT' && !e.repeat) cycleThrow();
    if (OWN && !e.repeat) {
      var qk = { Digit6: 'bandage', Digit7: 'firstaid', Digit8: 'medkit', Digit9: 'energy', Digit0: 'painkiller', Minus: 'adrenaline' }[e.code];
      if (qk) startUse(qk);
      if (e.code === 'KeyB') useFlare();
      if (e.code === 'KeyX') toggleSide();
      if (e.code === 'KeyZ') cycleZoom(P.w, 1);
    }
    var m = /^Digit([1-5])$/.exec(e.code);
    if (m && state === 'playing') { if (OWN) { if (!e.repeat) slotPress(parseInt(m[1], 10) - 1); } else switchWeapon(parseInt(m[1], 10) - 1); }
  });
  document.addEventListener('mouseleave', function () { mouseIn = false; });
  document.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { keys = {}; mouse.down = false; mouse.right = false; pauseGame(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) pauseGame(); });
  document.addEventListener('mousemove', function (e) {
    mpos.x = e.clientX; mpos.y = e.clientY; mouseIn = true;
    if (state !== 'playing' || document.pointerLockElement !== canvas) return;
    var sens = 0.0022 * (camera.fov / 75);
    P.yaw -= (e.movementX || 0) * sens;
    P.pitch = clamp(P.pitch - (e.movementY || 0) * sens, -1.5, 1.5);
  });
  canvas.addEventListener('mousedown', function (e) {
    if (state !== 'playing') return;
    e.preventDefault();
    if (document.pointerLockElement !== canvas) lockPointer();
    if (e.button === 0) mouse.down = true;
    if (e.button === 2) mouse.right = true;
  });
  window.addEventListener('mouseup', function (e) { if (e.button === 0) mouse.down = false; if (e.button === 2) mouse.right = false; });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  canvas.addEventListener('wheel', function (e) {
    if (state !== 'playing') return;
    e.preventDefault();
    if (OWN && P.ads > 0.5 && hasZoom(P.w)) { cycleZoom(P.w, e.deltaY < 0 ? 1 : -1); return; }
    if (e.deltaY > 0) switchWeapon(P.w + 1); else if (e.deltaY < 0) switchWeapon(P.w - 1);
  }, { passive: false });

  function resize() {
    var w = gameEl.clientWidth, h = gameEl.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe(gameEl);
  resize();
  requestAnimationFrame(frame);
})();
//# sourceURL=KURO_GAME_PREVIEW.js

(function(){try{document.documentElement.style.overflowX='auto';document.body.style.overflowX='auto';document.querySelectorAll('img,video,svg,iframe').forEach(function(el){el.style.maxWidth='100%';});}catch(e){console.warn('KURO responsive fit',e);}})();