const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const now=()=>Date.now(), id=()=>crypto.randomUUID();
const STICKER_CLOUDINARY_ROOT="https://res.cloudinary.com/obh7ipic/image/upload/";
function stickerAssetUrl(value){
 let parsed;
 try{parsed=new URL(String(value||""))}catch{return ""}
 if(parsed.origin!=="https://res.cloudinary.com"||
    !parsed.pathname.startsWith("/obh7ipic/image/upload/")||
    !parsed.pathname.includes("/kurosns/stickers/")||
    !/\.(?:png|gif|webp|jpe?g)$/i.test(parsed.pathname))return "";
 return parsed.href;
}
function normalizeStoredSticker(value){
 if(!value||typeof value!=="object"||String(value.id||"")!=="custom")return value||null;
 const imageUrl=stickerAssetUrl(value.imageUrl);
 return imageUrl?{...value,imageUrl}:null;
}
const KURO_STICKER_IDS=new Set(["joy","love","sad","surprise","angry","sleep","ok","clap","heart","sorry","fire","party"]);
async function normalizeSticker(env,value){
 const stickerId=typeof value==="string"?value:(value&&typeof value==="object"?String(value.id||""):"");
 if(KURO_STICKER_IDS.has(stickerId))return{id:stickerId};
 if(!value||typeof value!=="object"||stickerId!=="custom")return null;
 const packId=String(value.packId||""),customStickerId=String(value.stickerId||"");
 const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
 if(!uuidPattern.test(packId)||!uuidPattern.test(customStickerId))return null;
 const row=await first(stmt(env.DB_SOCIAL,"SELECT stickers_json FROM kuro_sns_sticker_packs WHERE id=? AND is_published=1 LIMIT 1",packId));
 if(!row)return null;
 let stickers=[];
 try{stickers=JSON.parse(row.stickers_json||"[]")}catch{return null}
 const sticker=Array.isArray(stickers)?stickers.find(item=>String(item?.id||"")===customStickerId):null;
 const imageUrl=stickerAssetUrl(sticker?.imageUrl);
 if(!sticker||!imageUrl)return null;
 return{id:"custom",packId,stickerId:customStickerId,name:String(sticker.name||"スタンプ").slice(0,30),imageUrl};
}
const clientMessageId=value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value||""))?String(value):id();
const parse=async r=>{try{return await r.json()}catch{return{}}};
function normalizeHashtag(value){
 const raw=String(value||"").trim().replace(/^#/,"").normalize("NFC");
 if(!/^[\p{L}\p{N}_-]{1,64}$/u.test(raw))return "";
 return raw.toLowerCase();
}
function extractHashtags(value){
 const tags=new Set();
 for(const match of String(value||"").normalize("NFC").matchAll(/#([\p{L}\p{N}_-]{1,64})(?![\p{L}\p{N}_-])/gu)){
  const tag=normalizeHashtag(match[1]);
  if(tag)tags.add(tag);
 }
 return [...tags];
}
const payload=row=>({...row,...(row.payload?JSON.parse(row.payload):{})});
const MAX_POST_MEDIA_ITEMS=4;
const VIDEO_POST_MIME_TYPES=new Set(["video/mp4","video/webm","video/quicktime"]);
function normalizePostMedia(value){
 const rows=Array.isArray(value)?value:[];
 if(rows.length>MAX_POST_MEDIA_ITEMS)throw new Error("投稿に添付できるメディアは最大4件です");
 return rows.map(item=>{
  const source=typeof item==="string"?{url:item,type:"image"}:(item&&typeof item==="object"&&!Array.isArray(item)?item:null);
  if(!source)throw new Error("添付メディアの形式が正しくありません");
  const url=String(source.url||"").trim();
  if(!url||url.length>2000)throw new Error("添付メディアのURLが正しくありません");
  let parsed;
  try{parsed=new URL(url)}catch{throw new Error("添付メディアのURLが正しくありません")}
  if(parsed.protocol!=="https:"||parsed.username||parsed.password)throw new Error("添付メディアにはHTTPSのURLを指定してください");
  const hint=String(source.type||source.resourceType||source.resource_type||"").toLowerCase();
  const mime=String(source.mime||source.content_type||"").toLowerCase();
  if(hint&&!["image","video"].includes(hint))throw new Error("投稿には画像または動画のみ添付できます");
  const video=hint==="video"||mime.startsWith("video/")||/\.(mp4|webm|mov)$/i.test(parsed.pathname);
  if(video&&mime&&!VIDEO_POST_MIME_TYPES.has(mime))throw new Error("対応していない動画形式です");
  return{url,type:video?"video":"image"};
 });
}
function readPostMedia(value){
 let rows=value;
 if(typeof rows==="string"){try{rows=JSON.parse(rows)}catch{return[]}}
 if(!Array.isArray(rows))return[];
 try{return normalizePostMedia(rows)}catch{return[]}
}
function normalizeChatMedia(body){
 const values=Array.isArray(body?.media)?body.media:(body?.img?[{url:body.img,type:"image"}]:[]);
 return values.slice(0,6).map(item=>{
  const source=typeof item==="string"?{url:item,type:"image"}:(item&&typeof item==="object"?item:{});
  const url=String(source.url||"").trim().slice(0,2000);
  try{const parsed=new URL(url);if(!["https:","http:"].includes(parsed.protocol))return null;}catch{return null;}
  const candidate=String(source.type||"").toLowerCase();
  const type=["image","video","audio","file"].includes(candidate)?candidate:"image";
  return{url,type,name:String(source.name||"").replace(/[\r\n]/g," ").slice(0,120),mime:String(source.mime||"").slice(0,120)};
 }).filter(Boolean);
}
function mediaUrl(item){return typeof item==="string"?item:String(item?.url||"");}
function mediaPreview(media){
 const items=Array.isArray(media)?media.filter(Boolean):[];
 if(!items.length)return "";
 const types=items.map(item=>String(item&&typeof item==="object"?item.type||"image":"image").toLowerCase());
 const labels={image:"写真",video:"動画",audio:"音声",file:"ファイル"};
 if(types.every(type=>type===types[0])){
  const label=labels[types[0]]||"添付ファイル";
  return items.length>1?`${label}（${items.length}件）`:label;
 }
 return `添付ファイル（${items.length}件）`;
}
async function appendGroupSystemEvent(env,groupId,actorId,event){
 const ts=now(),messageId=id(),systemEvent={
  type:String(event.type||"group_update").slice(0,40),
  actorId:String(actorId),
  actorName:String(event.actorName||"ユーザー").slice(0,60)
 };
 if(event.targetId)systemEvent.targetId=String(event.targetId);
 if(event.targetName)systemEvent.targetName=String(event.targetName).slice(0,60);
 if(event.oldName!==undefined)systemEvent.oldName=String(event.oldName).slice(0,40);
 if(event.newName!==undefined)systemEvent.newName=String(event.newName).slice(0,40);
 const messageText=String(event.text||"グループ情報が更新されました").slice(0,500);
 await run(stmt(env.DB_GROUP,"INSERT INTO group_messages(id,group_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,groupId,actorId,messageText,"[]",null,JSON.stringify({systemEvent}),ts));
 await run(stmt(env.DB_GROUP,"UPDATE group_conversations SET updated_at=? WHERE id=?",ts,groupId));
 const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",groupId));
 const message={id:messageId,text:messageText,ts,senderId:actorId,systemEvent};
 for(const recipientId of [...new Set(recipients.map(row=>String(row.user_id))) ]){
  await broadcast(env,recipientId,{type:"message",conversationId:groupId,group:true,message});
  await broadcast(env,recipientId,{type:"group_membership",groupId});
 }
 return message;
}
async function appendCommunitySystemEvent(env,communityId,actorId,event){
 const channel=event.channelId
  ?await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_channels WHERE id=? AND community_id=?",event.channelId,communityId))
  :await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_channels WHERE community_id=? ORDER BY position ASC,created_at ASC LIMIT 1",communityId));
 if(!channel)return null;
 const ts=now(),messageId=id(),systemEvent={
  type:String(event.type||"community_update").slice(0,40),
  actorId:String(actorId),
  actorName:String(event.actorName||"ユーザー").slice(0,60)
 };
 if(event.targetId)systemEvent.targetId=String(event.targetId);
 if(event.targetName)systemEvent.targetName=String(event.targetName).slice(0,60);
 if(event.oldName!==undefined)systemEvent.oldName=String(event.oldName).slice(0,60);
 if(event.newName!==undefined)systemEvent.newName=String(event.newName).slice(0,60);
 const messageText=String(event.text||"コミュニティ情報が更新されました").slice(0,500);
 await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_messages(id,channel_id,author_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,channel.id,actorId,messageText,"[]",null,JSON.stringify({systemEvent}),ts));
 const recipients=await all(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=?",communityId));
 const message={id:messageId,text:messageText,ts,senderId:actorId,systemEvent};
 for(const recipientId of [...new Set(recipients.map(row=>String(row.user_id)))])
  await broadcast(env,recipientId,{type:"community_message",communityId,channelId:channel.id,message});
 return message;
}
async function appendCommunityWelcomeMessage(env,communityId,joinedUserId){
 const community=await first(stmt(env.DB_COMMUNITY,"SELECT owner_id,settings_json FROM communities WHERE id=?",communityId));
 let settings={};try{settings=JSON.parse(community?.settings_json||"{}")}catch{}
 const welcome=String(settings.welcomeMessage||"").trim().slice(0,500);
 if(!welcome)return null;
 return appendCommunitySystemEvent(env,communityId,community?.owner_id||joinedUserId,{type:"welcome_message",actorName:"コミュニティからのお知らせ",targetId:joinedUserId,text:welcome});
}
const CORS_METHODS="GET,POST,PATCH,PUT,DELETE,OPTIONS";
const CORS_HEADERS="authorization,content-type,apikey,x-client-info,x-supabase-api-version,accept-profile,content-profile,prefer,range";
function normalizeOrigin(value){
 try{
  const parsed=new URL(String(value||""));
  if(!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password)return "";
  return parsed.origin.toLowerCase();
 }catch{return "";}
}
function corsHeaders(request,env){
 const origin=normalizeOrigin(request.headers.get("Origin"));
 const headers=new Headers({
  "access-control-allow-methods":CORS_METHODS,
  "access-control-allow-headers":CORS_HEADERS,
  "access-control-max-age":"86400",
  "access-control-expose-headers":"cf-ray",
  "vary":"Origin"
 });
 if(origin&&allowedOrigins(env).has(origin))headers.set("access-control-allow-origin",origin);
 return headers;
}
function cors(response,request,env){
 const headers=new Headers(response.headers);
 for(const [name,value] of corsHeaders(request,env))headers.set(name,value);
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
function corsPreflight(request,env){
 const origin=normalizeOrigin(request.headers.get("Origin"));
 if(!origin||!allowedOrigins(env).has(origin))return new Response("Origin not allowed",{status:403});
 return new Response(null,{status:204,headers:corsHeaders(request,env)});
}
function allowedOrigins(env){
 return new Set([...String(env.ALLOWED_ORIGIN||"").split(","),"https://kurosns.cc.cd","https://www.kurosns.cc.cd","https://kurolab.cc.cd"].map(normalizeOrigin).filter(Boolean));
}
const PROFILE_COLUMNS="id,username,display_name,bio,avatar_url,website,social_links,kuro_id,updated_at";
const PROFILE_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function profileFromRow(row){
 const socials=row&&row.social_links&&typeof row.social_links==="object"&&!Array.isArray(row.social_links)?row.social_links:{};
 return{id:String(row.id),name:String(row.display_name||row.username||"ユーザー"),handle:String(row.username||""),avatar:String(row.avatar_url||""),bio:String(row.bio||""),link:String(row.website||""),socials,kuroId:String(row.kuro_id||"")};
}
function cleanPublicUrl(value,fallback=""){
 const raw=String(value===undefined?fallback:value||"").trim().slice(0,2048);
 if(!raw)return "";
 try{const parsed=new URL(raw);return ["https:","http:"].includes(parsed.protocol)?raw:"";}catch{return "";}
}
function cleanSocialLinks(value,fallback={}){
 const source=value&&typeof value==="object"&&!Array.isArray(value)?value:fallback;
 const result={};
 for(const key of ["x","instagram","discord","line"]){
  const item=cleanPublicUrl(source[key]).slice(0,500);
  if(item)result[key]=item;
 }
 return result;
}
const COMMUNITY_ROLE_PERMISSION_KEYS=["manageChannels","manageMembers","manageInvites","moderateMessages","sendMessages","attachFiles"];
function normalizeCommunityRolePermissions(value){const source=value&&typeof value==="object"&&!Array.isArray(value)?value:{};const result={};for(const key of COMMUNITY_ROLE_PERMISSION_KEYS)if(typeof source[key]==="boolean")result[key]=source[key];return result;}
function parseCommunitySettings(value){try{const settings=JSON.parse(value||"{}");return settings&&typeof settings==="object"&&!Array.isArray(settings)?settings:{}}catch{return{}}}
function communityRoleAllows(role,permission){
 const permissions=parseCommunitySettings(role?.permissions_json);
 return permissions.all===true||permissions[permission]===true;
}
async function supabaseRest(env,token,resource,options={}){
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)throw Object.assign(new Error("Supabase環境変数が未設定です"),{status:503});
 const headers={apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+token,accept:"application/json"};
 const init={method:options.method||"GET",headers};
 if(options.body!==undefined){headers["content-type"]="application/json";init.body=JSON.stringify(options.body);}
 if(options.prefer)headers.Prefer=options.prefer;
 const response=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/"+resource,init);
 if(!response.ok)throw Object.assign(new Error("Supabaseプロフィールの読み書きに失敗しました"),{status:response.status===401?401:response.status===403?403:502});
 if(response.status===204)return null;
 return await parse(response);
}
async function getSupabaseProfile(env,token,userId){
 if(!PROFILE_UUID.test(String(userId||"")))return null;
 const query=new URLSearchParams({select:PROFILE_COLUMNS,id:"eq."+userId,limit:"1"});
 const rows=await supabaseRest(env,token,"profiles?"+query.toString());
 return Array.isArray(rows)?rows[0]||null:null;
}
async function getSupabaseProfiles(env,token,userIds){
 const ids=[...new Set((userIds||[]).map(String).filter(value=>PROFILE_UUID.test(value)))];
 const profiles=new Map();
 for(let index=0;index<ids.length;index+=100){
  const chunk=ids.slice(index,index+100);
  const query=new URLSearchParams({select:PROFILE_COLUMNS,id:"in.("+chunk.join(",")+")"});
  const rows=await supabaseRest(env,token,"profiles?"+query.toString());
  for(const row of Array.isArray(rows)?rows:[])profiles.set(String(row.id),row);
 }
 return profiles;
}
async function getSupabaseProfileByUsername(env,token,username){
 const value=String(username||"").trim();
 if(!/^[A-Za-z0-9_]{3,24}$/.test(value))return null;
 const query=new URLSearchParams({select:PROFILE_COLUMNS,username:"ilike."+value,limit:"1"});
 const rows=await supabaseRest(env,token,"profiles?"+query.toString());
 return Array.isArray(rows)?rows[0]||null:null;
}
async function getSupabaseFollowingIds(env,token,userId){
 const query=new URLSearchParams({select:"following_id",follower_id:"eq."+String(userId||"")});
 const rows=await supabaseRest(env,token,"follows?"+query.toString());
 return new Set((Array.isArray(rows)?rows:[]).map(row=>String(row.following_id||"")).filter(value=>PROFILE_UUID.test(value)));
}
async function auth(request,env){
 const authorization=request.headers.get("authorization")||"";
 const protocolToken=(request.headers.get("sec-websocket-protocol")||"").split(",").map(v=>v.trim()).find(v=>v.startsWith("bearer."));
 const token=authorization.replace(/^Bearer\s+/i,"")||(protocolToken?protocolToken.slice(7):"");
 if(!token)throw Object.assign(new Error("認証が必要です"),{status:401});
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)throw Object.assign(new Error("Supabase環境変数が未設定です"),{status:503});
 const response=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+token}});
 if(!response.ok)throw Object.assign(new Error("Supabase認証に失敗しました"),{status:401});
 const authUser=await response.json();
 if(!authUser.id)throw Object.assign(new Error("ユーザー情報を確認できません"),{status:401});
 const userId=String(authUser.id),row=await getSupabaseProfile(env,token,userId);
 if(!row)throw Object.assign(new Error("Supabaseプロフィールが見つかりません"),{status:404});
 return{id:userId,_accessToken:token,email:authUser.email||"",...profileFromRow(row)};
}
const stmt=(db,sql,...args)=>{if(!db||typeof db.prepare!=="function")throw new Error("D1 binding is unavailable for query: "+String(sql||"").slice(0,120));return db.prepare(sql).bind(...args)};
const all=async s=>(await s.all()).results||[];
const first=async s=>await s.first();
const run=async s=>await s.run();


// Cloudinary media is tracked separately so DB content can be removed first
// while the original media remains queued for its own 30-day expiry.
const CLOUDINARY_MEDIA_RETENTION_MS=30*86400000;
const CLOUDINARY_MEDIA_BATCH=100;
const CLOUDINARY_MEDIA_RESOURCE_TYPES=new Set(["image","video","raw"]);
function cloudinaryMediaFromUrl(value,cloudName){
 let parsed;
 try{parsed=new URL(String(value||""))}catch{return null}
 if(parsed.protocol!=="https:"||parsed.hostname!=="res.cloudinary.com")return null;
 const cloud=String(cloudName||"").trim();
 if(!cloud)return null;
 const prefix="/"+cloud+"/";
 if(!parsed.pathname.startsWith(prefix))return null;
 const match=parsed.pathname.slice(prefix.length).match(/^(image|video|raw)\/upload\/(.+)$/);
 if(!match)return null;
 const resourceType=match[1];
 let path=match[2];
 const versionMatch=path.match(/(?:^|\/)v[0-9]+\/(.+)$/);
 if(versionMatch)path=versionMatch[1];
 else if(path.split("/").some((segment,index,segments)=>index<segments.length-1&&/^(?:a|ar|b|bo|c|co|dpr|e|fl|f|g|h|ki|l|o|q|r|so|sp|t|u|w|x|y|z)_[A-Za-z0-9]/.test(segment)))return null;
 path=path.replace(/^\/+/, "");
 if(!path||path.includes("/../")||path.includes("\\"))return null;
 let publicId;
 try{publicId=decodeURIComponent(path)}catch{return null}
 if(resourceType!=="raw"){
  const slash=publicId.lastIndexOf("/");
  const dot=publicId.lastIndexOf(".");
  if(dot>slash)publicId=publicId.slice(0,dot);
 }
 if(!publicId||publicId.length>1000)return null;
 // Sticker packs are shared catalogue assets, not user-uploaded message media.
 if(publicId.startsWith("kurosns/stickers/"))return null;
 return{publicId,resourceType};
}

async function enqueueCloudinaryMediaAsset(env,asset,dueAt,source="content"){
 if(!env.DB_SOCIAL||!asset?.publicId||!CLOUDINARY_MEDIA_RESOURCE_TYPES.has(asset.resourceType))return false;
 const publicId=String(asset.publicId).slice(0,1000);
 const resourceType=String(asset.resourceType);
 const assetKey=resourceType+":"+publicId;
 const createdAt=Number(asset.createdAt)||Date.now();
 const expiry=Math.max(0,Number(dueAt)||createdAt+CLOUDINARY_MEDIA_RETENTION_MS);
 await run(stmt(env.DB_SOCIAL,
  "INSERT INTO kurosns_media_retention_queue(asset_key,public_id,resource_type,created_at,due_at,source,attempts,last_error) VALUES(?,?,?,?,?,?,0,NULL) "+
  "ON CONFLICT(asset_key) DO UPDATE SET due_at=MIN(kurosns_media_retention_queue.due_at,excluded.due_at),source=excluded.source",
  assetKey,publicId,resourceType,createdAt,expiry,String(source).slice(0,32)
 ));
 return true;
}
async function enqueueCloudinaryMediaValue(env,value,dueAt,source="content"){
 let items=value;
 if(typeof items==="string"){
  try{items=JSON.parse(items)}catch{items=[items]}
 }
 if(!Array.isArray(items))items=items&&typeof items==="object"?[items]:[];
 let queued=0;
 for(const item of items){
  const url=typeof item==="string"?item:String(item?.url||item?.secure_url||"");
  const asset=cloudinaryMediaFromUrl(url,env.CLOUDINARY_CLOUD_NAME);
  if(asset&&await enqueueCloudinaryMediaAsset(env,{...asset,createdAt:dueAt-CLOUDINARY_MEDIA_RETENTION_MS},dueAt,source))queued++;
 }
 return queued;
}
async function enqueueCloudinaryUpload(env,data,uploadedAt){
 const asset={
  publicId:String(data?.public_id||""),
  resourceType:String(data?.resource_type||""),
  createdAt:uploadedAt
 };
 return await enqueueCloudinaryMediaAsset(env,asset,uploadedAt+CLOUDINARY_MEDIA_RETENTION_MS,"upload");
}
async function deleteExpiredCloudinaryMedia(env,currentTime){
 if(!env.DB_SOCIAL)return{deleted:0,pending:0,disabled:true};
 const rows=await all(stmt(env.DB_SOCIAL,
  "SELECT asset_key,public_id,resource_type FROM kurosns_media_retention_queue WHERE due_at<=? ORDER BY due_at ASC LIMIT ?",
  currentTime,CLOUDINARY_MEDIA_BATCH
 ));
 if(!rows.length)return{deleted:0,pending:0,disabled:false};
 const apiKey=String(env.CLOUDINARY_API_KEY||"").trim();
 const apiSecret=String(env.CLOUDINARY_API_SECRET||"").trim();
 const cloudName=String(env.CLOUDINARY_CLOUD_NAME||"").trim();
 if(!apiKey||!apiSecret||!cloudName){
  console.warn("[kuro-sns-retention] Cloudinary deletion is queued; CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are not configured");
  return{deleted:0,pending:rows.length,disabled:true};
 }
 let deleted=0;
 for(const resourceType of CLOUDINARY_MEDIA_RESOURCE_TYPES){
  const batch=rows.filter(row=>row.resource_type===resourceType);
  for(let offset=0;offset<batch.length;offset+=CLOUDINARY_MEDIA_BATCH){
   const chunk=batch.slice(offset,offset+CLOUDINARY_MEDIA_BATCH);
   if(!chunk.length)continue;
   const endpoint="https://api.cloudinary.com/v1_1/"+encodeURIComponent(cloudName)+"/resources/"+resourceType+"/upload";
   const form=new URLSearchParams();
   for(const row of chunk)form.append("public_ids[]",String(row.public_id));
   form.set("invalidate","true");
   try{
    const response=await fetch(endpoint,{
     method:"DELETE",
     headers:{authorization:"Basic "+btoa(apiKey+":"+apiSecret),accept:"application/json","content-type":"application/x-www-form-urlencoded"},
     body:form.toString()
    });
    const result=await parse(response);
    if(!response.ok)throw new Error("Cloudinary Admin API HTTP "+response.status+": "+String(result?.error?.message||"delete failed"));
    const outcomes=result?.deleted&&typeof result.deleted==="object"?result.deleted:{};
    for(const row of chunk){
     const outcome=String(outcomes[String(row.public_id)]||"");
     if(outcome==="deleted"||outcome==="not_found"){
      await run(stmt(env.DB_SOCIAL,"DELETE FROM kurosns_media_retention_queue WHERE asset_key=?",row.asset_key));
      deleted++;
     }else{
      await run(stmt(env.DB_SOCIAL,
       "UPDATE kurosns_media_retention_queue SET attempts=attempts+1,last_error=? WHERE asset_key=?",
       ("Cloudinary did not confirm deletion: "+outcome).slice(0,1000),row.asset_key
      ));
     }
    }
   }catch(error){
    const message=String(error?.message||error).slice(0,1000);
    for(const row of chunk){
     await run(stmt(env.DB_SOCIAL,
      "UPDATE kurosns_media_retention_queue SET attempts=attempts+1,last_error=? WHERE asset_key=?",
      message,row.asset_key
     ));
    }
    console.error("[kuro-sns-retention] Cloudinary asset batch deletion failed",{resourceType,count:chunk.length,error:message});
   }
  }
 }
 const remaining=await first(stmt(env.DB_SOCIAL,"SELECT COUNT(*) AS total FROM kurosns_media_retention_queue WHERE due_at<=?",currentTime));
 return{deleted,pending:Number(remaining?.total||0),disabled:false};
}


// All user content is retained for 30 days. Threads, pins and bookmarks do not extend retention.
const RETENTION_DAY_MS=86400000;
const RETENTION_POST_DAYS=30;
const RETENTION_CHAT_DAYS=30;
const RETENTION_DELETED_CHAT_DAYS=30;
const RETENTION_POST_SCAN_LIMIT=100;
const RETENTION_POST_ROOT_LIMIT=20;
const RETENTION_MESSAGE_BATCH=200;
const RETENTION_ID_BATCH=80;
function retentionChunks(values,size=RETENTION_ID_BATCH){
 const result=[];
 for(let i=0;i<values.length;i+=size)result.push(values.slice(i,i+size));
 return result;
}
async function deleteRetentionRows(db,table,column,values){
 if(!db||!Array.isArray(values)||!values.length)return;
 const ids=[...new Set(values.map(value=>String(value||"")).filter(Boolean))];
 for(const chunk of retentionChunks(ids)){
  const placeholders=chunk.map(()=>"?").join(",");
  await run(stmt(db,"DELETE FROM "+table+" WHERE "+column+" IN ("+placeholders+")",...chunk));
 }
}
async function selectRetentionIds(db,table,filterColumn,values){
 if(!db||!Array.isArray(values)||!values.length)return [];
 const found=[];
 for(const chunk of retentionChunks([...new Set(values.map(value=>String(value||"")).filter(Boolean))])){
  const placeholders=chunk.map(()=>"?").join(",");
  const rows=await all(stmt(db,"SELECT id FROM "+table+" WHERE "+filterColumn+" IN ("+placeholders+")",...chunk));
  for(const row of rows)if(row?.id)found.push(String(row.id));
 }
 return [...new Set(found)];
}
async function cleanupExpiredPostRoots(env,cutoff,currentTime){
 if(!env.DB_POSTS)return 0;
 const candidates=await all(stmt(env.DB_POSTS,
  "SELECT id FROM posts WHERE parent_id IS NULL AND created_at<? ORDER BY created_at ASC LIMIT ?",
  cutoff,RETENTION_POST_SCAN_LIMIT
 ));
 let deletedRoots=0;
 for(const candidate of candidates){
  if(deletedRoots>=RETENTION_POST_ROOT_LIMIT)break;
  const rootId=String(candidate?.id||"");
  if(!rootId)continue;
  const threadRows=await all(stmt(env.DB_POSTS,
   "WITH RECURSIVE post_tree(id,depth,created_at) AS ("+
   "SELECT id,0,created_at FROM posts WHERE id=? UNION ALL "+
   "SELECT p.id,post_tree.depth+1,p.created_at FROM posts p JOIN post_tree ON p.parent_id=post_tree.id"+
   ") SELECT id,depth,created_at,media_json FROM post_tree JOIN posts USING(id) ORDER BY depth DESC,id ASC",
   rootId
  ));
  if(!threadRows.length)continue;
  const postIds=[...new Set(threadRows.map(row=>String(row.id||"")).filter(Boolean))];
  if(!postIds.includes(rootId))continue;
  for(const row of threadRows)await enqueueCloudinaryMediaValue(env,row.media_json,Number(row.created_at||0)+CLOUDINARY_MEDIA_RETENTION_MS,"post");

  // The root post is the thread's retention anchor. Once it reaches 30 days,
  // the complete reply/comment/poll thread is removed, including saved items.
  const commentIds=await selectRetentionIds(env.DB_COMMENTS,"comments","post_id",postIds);
  const pollIds=await selectRetentionIds(env.DB_SOCIAL,"polls","post_id",postIds);

  // Remove cross-database references before deleting the source posts.
  await deleteRetentionRows(env.DB_LIKES,"post_reactions","post_id",postIds);
  await deleteRetentionRows(env.DB_LIKES,"comment_reactions","comment_id",commentIds);
  await deleteRetentionRows(env.DB_SOCIAL,"poll_votes","poll_id",pollIds);
  await deleteRetentionRows(env.DB_SOCIAL,"polls","id",pollIds);
  await deleteRetentionRows(env.DB_COMMENTS,"comment_edits","comment_id",commentIds);
  await deleteRetentionRows(env.DB_COMMENTS,"comment_reports","comment_id",commentIds);
  await deleteRetentionRows(env.DB_COMMENTS,"comments","id",commentIds);
  await deleteRetentionRows(env.DB_POSTS,"post_edits","post_id",postIds);
  await deleteRetentionRows(env.DB_POSTS,"post_reposts","post_id",postIds);
  await deleteRetentionRows(env.DB_POSTS,"post_bookmarks","post_id",postIds);

  // Delete descendants deepest-first and the root last. If a batch fails,
  // the root remains discoverable and the next Cron run can safely retry.
  const childIds=threadRows
   .filter(row=>String(row.id)!==rootId)
   .sort((a,b)=>Number(b.depth||0)-Number(a.depth||0))
   .map(row=>String(row.id));
  await deleteRetentionRows(env.DB_POSTS,"posts","id",childIds);
  await deleteRetentionRows(env.DB_POSTS,"posts","id",[rootId]);
  deletedRoots++;
 }
 return deletedRoots;
}
async function cleanupOldMessageRows(env,db,table,retentionCutoff,deletedCutoff,relatedTables=[],crossDatabaseDeletes=[]){
 if(!db)return 0;
 const rows=await all(stmt(db,
  "SELECT m.id,m.media_json,m.created_at FROM "+table+" m WHERE "+
  "(m.deleted_at IS NOT NULL AND m.deleted_at<?) OR "+
  "(m.deleted_at IS NULL AND m.created_at<?) "+
  "ORDER BY CASE WHEN m.deleted_at IS NOT NULL THEN m.deleted_at ELSE m.created_at END ASC,m.id ASC LIMIT ?",
  deletedCutoff,retentionCutoff,RETENTION_MESSAGE_BATCH
 ));
 const ids=[...new Set(rows.map(row=>String(row?.id||"")).filter(Boolean))];
 for(const row of rows)await enqueueCloudinaryMediaValue({DB_SOCIAL:env?.DB_SOCIAL||db,CLOUDINARY_CLOUD_NAME:env?.CLOUDINARY_CLOUD_NAME},row.media_json,Number(row.created_at||0)+CLOUDINARY_MEDIA_RETENTION_MS,"chat");
 if(!ids.length)return 0;
 for(const [otherDb,otherTable,otherColumn] of crossDatabaseDeletes){
  await deleteRetentionRows(otherDb,otherTable,otherColumn,ids);
 }
 for(const [relatedTable,relatedColumn] of relatedTables){
  await deleteRetentionRows(db,relatedTable,relatedColumn,ids);
 }
 await deleteRetentionRows(db,table,"id",ids);
 return ids.length;
}
async function cleanupRetentionData(env,currentTime){
 const postCutoff=currentTime-RETENTION_POST_DAYS*RETENTION_DAY_MS;
 const chatCutoff=currentTime-RETENTION_CHAT_DAYS*RETENTION_DAY_MS;
 const deletedChatCutoff=currentTime-RETENTION_DELETED_CHAT_DAYS*RETENTION_DAY_MS;
 const counts={
  posts:await cleanupExpiredPostRoots(env,postCutoff,currentTime),
  directMessages:await cleanupOldMessageRows(env,env.DB_DM,"direct_messages",chatCutoff,deletedChatCutoff,[
   ["direct_read_receipts","message_id"],["direct_reactions","message_id"],["direct_pins","message_id"]
  ]),
  groupMessages:await cleanupOldMessageRows(env,env.DB_GROUP,"group_messages",chatCutoff,deletedChatCutoff,[
   ["group_read_receipts","message_id"],["group_reactions","message_id"],["group_pins","message_id"]
  ]),
  communityMessages:await cleanupOldMessageRows(env,env.DB_COMMUNITY,"community_messages",chatCutoff,deletedChatCutoff,[
   ["community_message_reads","message_id"],["community_pins","message_id"]
  ],[
   [env.DB_LIKES,"community_message_reactions","message_id"]
  ])
 };
 return counts;
}

const bad=(m,s=400)=>json({error:m},s);
const body=async r=>{const b=await parse(r);return b&&typeof b==="object"?b:{}};
const KURO_ID_PATTERN=/^KURO-[A-Z0-9]{16}$/i;
async function createKuroIdGateIdentity(value){
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("kuro-auth-kuro-id:"+String(value).toUpperCase()));
 const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
 return "kuroid_"+hash.slice(0,16);
}
async function sha256Hex(value){
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(value)));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
function randomHex(bytes=24){
 return Array.from(crypto.getRandomValues(new Uint8Array(bytes)),byte=>byte.toString(16).padStart(2,"0")).join("");
}
async function handleSupabaseProxy(request,env){
 const url=new URL(request.url);
 const path=url.pathname.replace(/^\/api\/supabase-proxy(?=\/)/,"");
 const method=request.method.toUpperCase();
 const origin=normalizeOrigin(request.headers.get("origin"));
 const hasOriginHeader=Boolean(request.headers.get("origin"));
 const avatarUuid="[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
 const avatarUploadFilename="avatar-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:jpg|jpeg|png|webp)";
 const avatarUploadRoute=new RegExp("^/storage/v1/object/avatars/"+avatarUuid+"/"+avatarUploadFilename+"$","i").test(path)&&method==="POST";
 const avatarPublicReadRoute=new RegExp("^/storage/v1/object/public/avatars/"+avatarUuid+"/[A-Za-z0-9_-]{1,120}\\.(?:jpg|jpeg|png|webp)$","i").test(path)&&method==="GET";
 if((!origin||!allowedOrigins(env).has(origin))&&!(avatarPublicReadRoute&&!hasOriginHeader))return bad("Origin not allowed",403);
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)return bad("Supabase環境変数が未設定です",503);
 const authRoute=/^\/auth\/v1\/[A-Za-z0-9/_-]+$/.test(path);
 const profileRoute=path==="/rest/v1/profiles"&&["GET","POST","PATCH"].includes(method);
 const usernameAuthRoute=path==="/functions/v1/username-auth"&&method==="POST";
 if(!(authRoute&&["GET","POST","PUT","PATCH","DELETE"].includes(method))&&!profileRoute&&!usernameAuthRoute&&!avatarUploadRoute&&!avatarPublicReadRoute)return bad("Supabase proxy route is not allowed",404);
 const headers=new Headers();
 for(const name of ["accept","content-type","prefer","range","x-client-info","x-supabase-api-version","accept-profile","content-profile","cache-control","x-upsert","x-file-size","x-metadata"]){
  const value=request.headers.get(name);if(value)headers.set(name,value);
 }
 // The Worker validates this origin before proxying; forward it so Supabase Edge Functions
 // can apply their own clientApp-specific origin policy. Public avatar GETs may be no-CORS
 // image requests, so they do not require or synthesize an Origin header.
 if(origin)headers.set("origin",origin);
 const authorization=request.headers.get("authorization");
 if(authorization&&!/^Bearer\s+kuro-sns-cloudflare-proxy$/i.test(authorization))headers.set("authorization",authorization);
 headers.set("apikey",env.SUPABASE_ANON_KEY);
 let requestBody;
 if(!["GET","HEAD"].includes(method)){
  const maxBodyBytes=avatarUploadRoute?5*1024*1024:1024*1024;
  const declared=Number(request.headers.get("content-length")||0);
  if(declared>maxBodyBytes)return bad("Request body is too large",413);
  requestBody=await request.arrayBuffer();
  if(requestBody.byteLength>maxBodyBytes)return bad("Request body is too large",413);
 }
 const target=env.SUPABASE_URL.replace(/\/$/,"")+path+url.search;
 const upstream=await fetch(target,{method,headers,body:requestBody,redirect:"manual"});
 const responseHeaders=new Headers();
 for(const name of ["content-type","cache-control","content-range","content-length","etag","last-modified","accept-ranges","content-disposition","preference-applied","content-location","location","retry-after","x-total-count"]){
  const value=upstream.headers.get(name);if(value)responseHeaders.set(name,value);
 }
 return new Response(upstream.body,{status:upstream.status,statusText:upstream.statusText,headers:responseHeaders});
}
async function handleAuthGate(request,env){
 if(request.method!=="POST")return bad("Method not allowed",405);
 const b=await body(request),operation=String(b.operation||""),authAction=String(b.authAction||"");
 const identity=String(b.identity||b.username||"").trim();
 if(!["login","register"].includes(authAction)||!identity||identity.length>254)return bad("不正な認証リクエストです",400);
 let gateIdentity=identity.toLowerCase();
 if(KURO_ID_PATTERN.test(identity))gateIdentity=await createKuroIdGateIdentity(identity);
 const identityHash=await sha256Hex("kuro-auth-identity:"+gateIdentity);
 if(operation==="issue"){
  const origin=normalizeOrigin(request.headers.get("origin"));
  if(!origin||!allowedOrigins(env).has(origin))return bad("Origin not allowed",403);
  const validUsername=/^[A-Za-z0-9_]{3,24}$/.test(identity);
  const validEmail=/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(identity)&&identity.length<=254;
  if(!(validUsername||validEmail||KURO_ID_PATTERN.test(identity)))return bad("ログインIDを確認してください",400);
  const ip=String(request.headers.get("CF-Connecting-IP")||"").trim();
  if(!ip||ip.length>64)return bad("認証保護サービスを利用できません",503);
  const ipHash=await sha256Hex("kuro-auth-ip:"+ip),shard=ipHash.slice(0,16);
  const token=shard+randomHex(24);
  const stub=env.REALTIME.get(env.REALTIME.idFromName("auth-gate:"+shard));
  const response=await stub.fetch("https://auth-gate.internal/issue",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({identityHash,authAction,token})
  });
  return json(await parse(response),response.status);
 }
 if(operation==="consume"){
  const token=String(b.token||"").toLowerCase();
  if(!/^[a-f0-9]{64}$/.test(token))return bad("認証情報の有効期限が切れたか無効です",403);
  const shard=token.slice(0,16);
  const stub=env.REALTIME.get(env.REALTIME.idFromName("auth-gate:"+shard));
  const response=await stub.fetch("https://auth-gate.internal/consume",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({identityHash,authAction,token})
  });
  return json(await parse(response),response.status);
 }
 return bad("Unsupported auth gate operation",400);
}
function profile(u){return{id:u.id,name:u.name,handle:u.handle,avatar:u.avatar,bio:u.bio,link:u.link,socials:u.socials||{},kuroId:u.kuroId||""};}
function realtimeSenderFields(user){
 return{senderId:user.id,senderName:user.name||"ユーザー",senderHandle:user.handle||"",senderAvatar:user.avatar||"",name:user.name||"ユーザー",handle:user.handle||"",avatar:user.avatar||""};
}
async function resolveUserId(env,value,token){
 const raw=String(value||"").trim();
 if(PROFILE_UUID.test(raw)){const row=await getSupabaseProfile(env,token,raw);return row?String(row.id):null;}
 const row=await getSupabaseProfileByUsername(env,token,raw);
 return row?String(row.id):null;
}
async function broadcast(env,userId,event){
 if(!env.REALTIME||!userId||!event||typeof event!=="object")return;
 try{
  const packet={...event,eventId:String(event.eventId||id())};
  const stub=env.REALTIME.get(env.REALTIME.idFromName("user:"+userId));
  await stub.fetch("https://realtime.internal/publish",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(packet)});
 }catch(error){console.warn("[kuro-sns-worker] realtime publish failed",{userId,error:String(error&&error.message||error)});}
}
async function blocked(env,a,b){
 if(!a||!b||a===b)return false;
 return !!await first(stmt(env.DB_SOCIAL,"SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) LIMIT 1",a,b,b,a));
}
const DEFAULT_NOTIFICATION_PREFS=Object.freeze({follow:true,mention:true,reply:true,like:true,quote:true,dm:true,community:true});
function cleanNotificationSettings(preferences,mutedWords){
 const source=preferences&&typeof preferences==="object"&&!Array.isArray(preferences)?preferences:{};
 const notificationPrefs={...DEFAULT_NOTIFICATION_PREFS};
 for(const key of Object.keys(DEFAULT_NOTIFICATION_PREFS))if(typeof source[key]==="boolean")notificationPrefs[key]=source[key];
 const words=[...new Set((Array.isArray(mutedWords)?mutedWords:[]).map(value=>String(value||"").trim().toLowerCase().slice(0,100)).filter(Boolean))].slice(0,50);
 return{notificationPrefs,mutedWords:words};
}
async function getNotificationSettings(env,userId){
 const row=await first(stmt(env.DB_SOCIAL,"SELECT preferences_json,muted_words_json FROM notification_preferences WHERE user_id=? LIMIT 1",userId));
 let preferences={},mutedWords=[];
 try{preferences=JSON.parse(row&&row.preferences_json||"{}")}catch{}
 try{mutedWords=JSON.parse(row&&row.muted_words_json||"[]")}catch{}
 return cleanNotificationSettings(preferences,mutedWords);
}
async function notificationAllowed(env,userId,kind,text,extra={}){
 const settings=await getNotificationSettings(env,userId);
 if(settings.notificationPrefs[kind]===false)return false;
 const normalized=(String(text||"")+" "+String(extra.snippet||"")).toLowerCase();
 return !settings.mutedWords.some(word=>normalized.includes(word));
}
async function saveNotificationSettings(env,userId,value){
 const settings=cleanNotificationSettings(value&&value.notificationPrefs,value&&value.mutedWords);
 await run(stmt(env.DB_SOCIAL,"INSERT INTO notification_preferences(user_id,preferences_json,muted_words_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET preferences_json=excluded.preferences_json,muted_words_json=excluded.muted_words_json,updated_at=excluded.updated_at",userId,JSON.stringify(settings.notificationPrefs),JSON.stringify(settings.mutedWords),now()));
 return settings;
}
const KURO_LAB_NOTIFICATION_URL="https://kurolab.cc.cd/api/kuro-sns-notifications";
async function hmacSha256Hex(secret,value){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signature=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(value)));
 return Array.from(signature,byte=>byte.toString(16).padStart(2,"0")).join("");
}
function safeHexEqual(left,right){
 if(typeof left!=="string"||typeof right!=="string"||left.length!==right.length)return false;
 let diff=0;for(let i=0;i<left.length;i++)diff|=left.charCodeAt(i)^right.charCodeAt(i);
 return diff===0;
}
async function postKuroLabNotificationBridge(env, raw, timestamp) {
 const secrets=[...new Set([env?.KURO_SNS_NOTIFICATION_SECRET,env?.KURO_MARKET_NEWS_SECRET].map(value=>String(value||"").trim()).filter(Boolean))];
 if(!secrets.length)return {ok:false,error:new Error("Notification bridge secret is not configured")};
 let lastError=null;
 for(const secret of secrets){
  for(let attempt=0;attempt<2;attempt++){
   try{
    const signature=await hmacSha256Hex(secret,timestamp+"."+raw);
    const response=await fetch(KURO_LAB_NOTIFICATION_URL,{method:"POST",headers:{"content-type":"application/json","x-kuro-sns-timestamp":timestamp,"x-kuro-sns-signature":signature},body:raw,signal:AbortSignal.timeout(3500)});
    if(response.ok)return {ok:true};
    lastError=new Error("HTTP "+response.status);
    if(response.status===401)break;
    if(response.status>=400&&response.status<500)return {ok:false,error:lastError};
   }catch(error){lastError=error;}
  }
 }
 return {ok:false,error:lastError||new Error("Notification bridge failed")};
}
async function syncNotificationToKuroLab(env,notification,extra={}){
 const secretConfigured=!!(String(env.KURO_SNS_NOTIFICATION_SECRET||"").trim()||String(env.KURO_MARKET_NEWS_SECRET||"").trim());
 if(!secretConfigured){console.warn("[kuro-sns-worker] KURO LAB notification bridge secret is not configured");return false;}
 const type=notification.kind==="dm"?"message":notification.kind;
 if(!["follow","like","reply","quote","message","mention","community"].includes(type))return false;
 const details={};
 const fields={post_id:extra.postId||extra.post_id,comment_id:extra.commentId||extra.comment_id,parent_reply_id:extra.parentReplyId||extra.parent_reply_id,conversation_id:extra.conversationId||extra.conversation_id,story_id:extra.storyId||extra.story_id,channel_id:extra.channelId||extra.channel_id,community_id:extra.communityId||extra.community_id};
 for(const [key,value] of Object.entries(fields))if(PROFILE_UUID.test(String(value||"")))details[key]=String(value);
 const conversationId=PROFILE_UUID.test(String(extra.conversationId||""))?String(extra.conversationId):"";
 const groupId=PROFILE_UUID.test(String(extra.groupId||""))?String(extra.groupId):(extra.group&&conversationId?conversationId:null);
 const messageId=PROFILE_UUID.test(String(extra.messageId||""))?String(extra.messageId):null;
 const payload={action:"notification",notification:{id:notification.id,recipient_id:notification.user_id,actor_id:notification.actor_id,type,created_at:new Date(notification.created_at||Date.now()).toISOString(),group_id:groupId,message_id:messageId,notification_details:details}};
 const raw=JSON.stringify(payload),timestamp=String(Date.now());
 const delivery=await postKuroLabNotificationBridge(env,raw,timestamp);
 if(delivery.ok)return true;
 console.warn("[kuro-sns-worker] KURO LAB notification bridge failed",{notificationId:notification.id,error:String(delivery.error&&delivery.error.message||delivery.error)});
 return false;
}
async function syncKuroLabNotificationReads(env,userId,notificationIds=[]){
 const hasBridgeSecret=!!(String(env.KURO_SNS_NOTIFICATION_SECRET||"").trim()||String(env.KURO_MARKET_NEWS_SECRET||"").trim());
 if(!hasBridgeSecret)return false;
 const ids=[...new Set((notificationIds||[]).map(value=>String(value||"")).filter(value=>PROFILE_UUID.test(value)))];
 if(!PROFILE_UUID.test(String(userId||""))||!ids.length)return true;
 let complete=true;
 for(let offset=0;offset<ids.length;offset+=90){
  const batch=ids.slice(offset,offset+90),raw=JSON.stringify({action:"read",user_id:String(userId),ids:batch}),timestamp=String(Date.now());
  const delivery=await postKuroLabNotificationBridge(env,raw,timestamp);
  if(!delivery.ok){
   complete=false;
   console.warn("[kuro-sns-worker] KURO LAB notification read sync failed",{userId,notificationCount:batch.length,error:String(delivery.error&&delivery.error.message||delivery.error)});
  }
 }
 return complete;
}
async function handleKuroLabReadSync(request,env){
 if(request.method!=="POST")return bad("POST required",405);
 const secrets=[...new Set([env.KURO_SNS_NOTIFICATION_SECRET,env.KURO_MARKET_NEWS_SECRET].map(value=>String(value||"").trim()).filter(Boolean))];
 if(!secrets.length)return bad("Notification bridge is not configured",503);
 const raw=await request.text();
 if(new TextEncoder().encode(raw).byteLength>16384)return bad("Request too large",413);
 const timestamp=String(request.headers.get("x-kuro-sns-timestamp")||"");
 const signature=String(request.headers.get("x-kuro-sns-signature")||"").toLowerCase();
 const timestampNumber=Number(timestamp);
 if(!/^[0-9]{10,16}$/.test(timestamp)||!Number.isFinite(timestampNumber)||Math.abs(Date.now()-timestampNumber)>300000)return bad("Invalid bridge timestamp",401);
 let signatureValid=false;
 if(/^[a-f0-9]{64}$/.test(signature)){
  for(const secret of secrets){
   const expected=await hmacSha256Hex(secret,timestamp+"."+raw);
   if(safeHexEqual(signature,expected)){signatureValid=true;break;}
  }
 }
 if(!signatureValid)return bad("Invalid bridge signature",401);
 let input;
 try{input=raw?JSON.parse(raw):{};}catch{return bad("Invalid JSON body",400);}
 if(!input||typeof input!=="object"||Array.isArray(input))return bad("Invalid JSON body",400);
 const db=env.DB_SOCIAL;
 if(!db||typeof db.prepare!=="function")return bad("Notification database unavailable",503);
 const userId=String(input.user_id||"");
 if(!PROFILE_UUID.test(userId))return bad("Invalid notification user",400);
 const action=String(input.action||"");
 if(action==="read"){
  const ids=Array.isArray(input.ids)?[...new Set(input.ids.filter(value=>PROFILE_UUID.test(String(value||""))).map(String))]:[];
  if(!ids.length||ids.length>200)return bad("Invalid notification IDs",400);
  const readAt=now();
  for(let offset=0;offset<ids.length;offset+=90){
   const batch=ids.slice(offset,offset+90),placeholders=batch.map(()=>"?").join(",");
   await run(stmt(db,"UPDATE notifications SET read_at=? WHERE user_id=? AND id IN ("+placeholders+")",readAt,userId,...batch));
  }
  return json({ok:true});
 }
 if(action==="read_all"){
  await run(stmt(db,"UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL",now(),userId));
  return json({ok:true});
 }
 return bad("Unsupported bridge action",400);
}
async function notify(env,userId,actorId,kind,text,extra={}){
 if(!userId||!actorId||userId===actorId)return null;
 if(await blocked(env,actorId,userId))return null;
 if(!await notificationAllowed(env,userId,kind,text,extra))return null;
 const notification={id:id(),user_id:userId,actor_id:actorId,kind,body:text,payload:JSON.stringify(extra),created_at:now()};
 await run(stmt(env.DB_SOCIAL,"INSERT INTO notifications(id,user_id,actor_id,kind,body,payload,created_at) VALUES(?,?,?,?,?,?,?)",notification.id,userId,actorId,kind,text,notification.payload,notification.created_at));
 await broadcast(env,userId,{type:"notification",notification:{id:notification.id,kind,text,ts:notification.created_at,...extra}});
 await syncNotificationToKuroLab(env,notification,extra);
 return notification;
}
async function notifyMentions(env,actor,text,extra={},skipIds=[],allowIds=null){
 const value=String(text||"");
 const matches=value.matchAll(/@([A-Za-z0-9_]{3,24})/g);
 const handles=[...new Set([...matches].map(match=>match[1].toLowerCase()))];
 const skipped=new Set([String(actor.id),...(skipIds||[]).map(String)]);
 const allowed=allowIds===null?null:new Set((allowIds||[]).map(String));
 if(!extra.direct&&/(^|\s)@everyone(?=\s|$)/i.test(value)&&allowed){
  for(const targetId of allowed){
   if(skipped.has(String(targetId)))continue;
   await notify(env,targetId,actor.id,"mention",String(actor.name||"ユーザー")+"さんが全員にメンションしました",{...extra,all:true,handle:actor.handle||"",snippet:value.slice(0,180)});
  }
 }
 for(const handle of handles){
  if(handle==="everyone"||handle===String(actor.handle||"").toLowerCase())continue;
  const target=await resolveUserId(env,handle,actor._accessToken);
  if(!target||skipped.has(String(target))||(allowed&&!allowed.has(String(target))))continue;
  await notify(env,target,actor.id,"mention",String(actor.name||"ユーザー")+"さんがあなたをメンションしました",{...extra,handle:actor.handle||"",snippet:value.slice(0,180)});
 }
}

const OFFICIAL_COMMUNITY_ID="kuro-sns-official-v1";
const OFFICIAL_COMMUNITY_ADMIN_HANDLE="kuro_admin";
const OFFICIAL_COMMUNITY_MEMBER_ROLE_ID="kuro-sns-official-member-role";
const OFFICIAL_COMMUNITY_ADMIN_ROLE_ID="kuro-sns-official-admin-role";
const OFFICIAL_COMMUNITY_CHANNEL_ID="kuro-sns-official-general";
async function resolveOfficialCommunityAdminId(env,token){
 const query=new URLSearchParams({select:"id,username",username:"eq."+OFFICIAL_COMMUNITY_ADMIN_HANDLE,limit:"1"});
 const rows=await supabaseRest(env,token,"profiles?"+query.toString());
 const admin=Array.isArray(rows)?rows.find(row=>String(row.username||"").toLowerCase()===OFFICIAL_COMMUNITY_ADMIN_HANDLE):null;
 const adminId=String(admin&&admin.id||"");
 if(!PROFILE_UUID.test(adminId))throw Object.assign(new Error("公式コミュニティ管理者 kuro_admin のプロフィールを確認できません"),{status:503});
 return adminId;
}
async function ensureOfficialCommunity(env,token,userId){
 const db=env.DB_COMMUNITY;
 if(!db)throw Object.assign(new Error("コミュニティデータベースに接続できません"),{status:503});
 const adminId=await resolveOfficialCommunityAdminId(env,token);
 const ts=now();
 await run(stmt(db,"INSERT OR IGNORE INTO communities(id,name,description,owner_id,invite_code,settings_json,created_at,updated_at) VALUES(?,?,?,?,NULL,?,?,?)",
  OFFICIAL_COMMUNITY_ID,"KURO SNS 公式コミュニティ","KURO SNSの公式コミュニティです。お知らせや交流に利用できます。",adminId,JSON.stringify({official:true}),ts,ts));
 await run(stmt(db,"UPDATE communities SET owner_id=?,updated_at=? WHERE id=?",adminId,ts,OFFICIAL_COMMUNITY_ID));
 await run(stmt(db,"INSERT OR IGNORE INTO community_roles(id,community_id,name,color,permissions_json,position,is_default) VALUES(?,?,?,?,?,?,?)",
  OFFICIAL_COMMUNITY_ADMIN_ROLE_ID,OFFICIAL_COMMUNITY_ID,"admin","#635BFF",JSON.stringify({all:true}),100,0));
 await run(stmt(db,"INSERT OR IGNORE INTO community_roles(id,community_id,name,color,permissions_json,position,is_default) VALUES(?,?,?,?,?,?,?)",
  OFFICIAL_COMMUNITY_MEMBER_ROLE_ID,OFFICIAL_COMMUNITY_ID,"member","#777777",JSON.stringify({sendMessages:true,attachFiles:true}),0,1));
 await run(stmt(db,"INSERT OR IGNORE INTO community_channels(id,community_id,name,topic,channel_type,position,created_at) VALUES(?,?,?,?,?,?,?)",
  OFFICIAL_COMMUNITY_CHANNEL_ID,OFFICIAL_COMMUNITY_ID,"雑談","KURO SNSの利用者同士で交流しましょう。","text",0,ts));
 const bootstrapped=await first(stmt(db,"SELECT 1 FROM community_system_state WHERE key=?","official_community_members_v1"));
 if(!bootstrapped){
  let offset=0,complete=false;
  try{
   while(offset<50000){
    const query=new URLSearchParams({select:"id",order:"id.asc",limit:"1000",offset:String(offset)});
    const rows=await supabaseRest(env,token,"profiles?"+query.toString());
    if(!Array.isArray(rows))throw new Error("プロフィール一覧を取得できません");
    for(const row of rows){
     const memberId=String(row&&row.id||"");
     if(!PROFILE_UUID.test(memberId))continue;
     const roleId=memberId===adminId?OFFICIAL_COMMUNITY_ADMIN_ROLE_ID:OFFICIAL_COMMUNITY_MEMBER_ROLE_ID;
     await run(stmt(db,"INSERT OR IGNORE INTO community_members(community_id,user_id,role_id,joined_at) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM community_opt_outs WHERE community_id=? AND user_id=?)",
      OFFICIAL_COMMUNITY_ID,memberId,roleId,ts,OFFICIAL_COMMUNITY_ID,memberId));
    }
    if(rows.length<1000){complete=true;break;}
    offset+=rows.length;
   }
   if(complete)await run(stmt(db,"INSERT OR REPLACE INTO community_system_state(key,value,updated_at) VALUES(?,?,?)","official_community_members_v1","profiles_backfilled",now()));
  }catch(error){
   console.warn("[kuro-sns-worker] official community profile backfill will retry",String(error&&error.message||error));
  }
 }
 const currentRole=String(userId)===adminId?OFFICIAL_COMMUNITY_ADMIN_ROLE_ID:OFFICIAL_COMMUNITY_MEMBER_ROLE_ID;
 await run(stmt(db,"INSERT OR IGNORE INTO community_members(community_id,user_id,role_id,joined_at) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM community_opt_outs WHERE community_id=? AND user_id=?)",
  OFFICIAL_COMMUNITY_ID,String(userId),currentRole,now(),OFFICIAL_COMMUNITY_ID,String(userId)));
 await run(stmt(db,"UPDATE community_members SET role_id=? WHERE community_id=? AND role_id=? AND user_id<>?",OFFICIAL_COMMUNITY_MEMBER_ROLE_ID,OFFICIAL_COMMUNITY_ID,OFFICIAL_COMMUNITY_ADMIN_ROLE_ID,adminId));
 await run(stmt(db,"DELETE FROM community_opt_outs WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,adminId));
 await run(stmt(db,"INSERT OR IGNORE INTO community_members(community_id,user_id,role_id,joined_at) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM community_opt_outs WHERE community_id=? AND user_id=?)",OFFICIAL_COMMUNITY_ID,adminId,OFFICIAL_COMMUNITY_ADMIN_ROLE_ID,ts,OFFICIAL_COMMUNITY_ID,adminId));
 await run(stmt(db,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ADMIN_ROLE_ID,OFFICIAL_COMMUNITY_ID,adminId));
 return adminId;
}

const AGORA_APP_ID="18a40acb90be4881b4134a71782c7c26";
const AGORA_TOKEN_TTL=3600;
const agoraEncoder=new TextEncoder();
function agoraConcat(parts){
 const length=parts.reduce((sum,part)=>sum+part.length,0),out=new Uint8Array(length);
 let offset=0;for(const part of parts){out.set(part,offset);offset+=part.length;}return out;
}
function agoraU16(value){const out=new Uint8Array(2);new DataView(out.buffer).setUint16(0,value,true);return out;}
function agoraU32(value){const out=new Uint8Array(4);new DataView(out.buffer).setUint32(0,value>>>0,true);return out;}
function agoraPackBytes(value){return agoraConcat([agoraU16(value.length),value]);}
function agoraPackString(value){return agoraPackBytes(agoraEncoder.encode(String(value)));}
async function agoraHmac(keyBytes,messageBytes){
 const key=await crypto.subtle.importKey("raw",keyBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",key,messageBytes));
}
function agoraBase64(bytes){
 let binary="";for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+0x8000,bytes.length)));
 return btoa(binary);
}
async function buildAgoraRtcToken(channel,uid,certificate){
 const issueTs=Math.floor(Date.now()/1000),ttl=AGORA_TOKEN_TTL;
 const saltBytes=crypto.getRandomValues(new Uint8Array(4));
 const salt=(new DataView(saltBytes.buffer).getUint32(0,true)%99999999)+1;
 // Match Agora AccessToken2 exactly: HMAC key is the little-endian timestamp/salt,
 // and the message is the App Certificate / previous signing value.
 let signing=await agoraHmac(agoraU32(issueTs),agoraEncoder.encode(certificate));
 signing=await agoraHmac(agoraU32(salt),signing);
 const privilegeMap=agoraConcat([
  agoraU16(3),agoraU16(1),agoraU32(ttl),agoraU16(2),agoraU32(ttl),agoraU16(3),agoraU32(ttl)
 ]);
 const rtcService=agoraConcat([agoraU16(1),privilegeMap,agoraPackString(channel),agoraPackString(String(uid))]);
 const signingInfo=agoraConcat([
  agoraPackString(AGORA_APP_ID),agoraU32(issueTs),agoraU32(ttl),agoraU32(salt),agoraU16(1),rtcService
 ]);
 const signature=await agoraHmac(signing,signingInfo);
 const content=agoraConcat([agoraPackBytes(signature),signingInfo]);
 const compressed=await new Response(new Blob([content]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
 return "007"+agoraBase64(new Uint8Array(compressed));
}
async function getCallParticipants(env,kind,conversationId,userId){
 if(!PROFILE_UUID.test(String(conversationId||"")))throw Object.assign(new Error("会話IDが正しくありません"),{status:400});
 let rows=[];
 if(kind==="dm"){
  if(!env.DB_DM)throw Object.assign(new Error("個別チャットDBに接続できません"),{status:503});
  rows=await all(stmt(env.DB_DM,"SELECT user_id FROM direct_participants WHERE conversation_id=?",conversationId));
 }else if(kind==="group"){
  if(!env.DB_GROUP)throw Object.assign(new Error("グループチャットDBに接続できません"),{status:503});
  rows=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",conversationId));
 }else{
  throw Object.assign(new Error("通話の種類が正しくありません"),{status:400});
 }
 const members=[...new Set(rows.map(row=>String(row.user_id||"")).filter(value=>PROFILE_UUID.test(value)))];
 if(!members.includes(String(userId)))throw Object.assign(new Error("このトークに参加していないため通話できません"),{status:403});
 if(members.length<2)throw Object.assign(new Error("通話相手がいません"),{status:409});
 return members;
}
async function persistAgoraCallHistory(env,conversationType,conversationId,callId,actor,signalType,mode){
 const db=conversationType==="dm"?env.DB_DM:env.DB_GROUP;
 const table=conversationType==="dm"?"direct_messages":"group_messages";
 const keyColumn=conversationType==="dm"?"conversation_id":"group_id";
 const conversationTable=conversationType==="dm"?"direct_conversations":"group_conversations";
 const ts=now(),participants=await getCallParticipants(env,conversationType,conversationId,actor.id);
 const existing=await first(stmt(db,"SELECT id,payload,created_at FROM "+table+" WHERE "+keyColumn+"=? AND json_extract(payload,'$.callHistory.callId')=? LIMIT 1",conversationId,callId));
 if(!existing&&signalType==="invite"){
  const history={callId,mode,status:"ringing",callerId:String(actor.id),callerName:String(actor.name||actor.handle||"ユーザー"),participants,startedAt:ts,connectedAt:null,endedAt:null,durationSeconds:0};
  const messageId=id(),bodyText=mode==="video"?"ビデオ通話を発信しました":"音声通話を発信しました",payload=JSON.stringify({callHistory:history});
  if(conversationType==="dm")await run(stmt(db,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,conversationId,actor.id,bodyText,"[]",null,payload,ts));
  else await run(stmt(db,"INSERT INTO group_messages(id,group_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,conversationId,actor.id,bodyText,"[]",null,payload,ts));
  await run(stmt(db,"UPDATE "+conversationTable+" SET updated_at=? WHERE id=?",ts,conversationId));
  const message={id:messageId,senderId:String(actor.id),text:bodyText,media:[],ts,callHistory:history};
  await Promise.all(participants.map(memberId=>broadcast(env,memberId,{type:"message",conversationId,group:conversationType==="group",message})));
  return history;
 }
 if(!existing)return null;
 let history={};try{history=JSON.parse(existing.payload||"{}").callHistory||{}}catch{}
 if(String(history.callId||"")!==callId)return null;
 if(["completed","missed","declined","busy","cancelled"].includes(String(history.status||"")))return history;
 if(signalType==="accept"&&history.status==="ringing")history={...history,status:"connected",connectedAt:ts,acceptedBy:String(actor.id)};
 else if((signalType==="reject"||signalType==="busy")&&conversationType==="group"&&history.status==="ringing"){
  const responses=history.responses&&typeof history.responses==="object"?history.responses:{};
  history={...history,responses:{...responses,[String(actor.id)]:signalType==="reject"?"declined":"busy"}};
 }else if(signalType==="reject"&&conversationType==="dm"&&history.status==="ringing")history={...history,status:"declined",endedAt:ts,durationSeconds:0};
 else if(signalType==="busy"&&conversationType==="dm"&&history.status==="ringing")history={...history,status:"busy",endedAt:ts,durationSeconds:0};
 else if(signalType==="end"){
  const connectedAt=Number(history.connectedAt||0),callerEnded=String(actor.id)===String(history.callerId||"");
  history={...history,status:connectedAt?"completed":callerEnded?"cancelled":"missed",endedAt:ts,durationSeconds:connectedAt?Math.max(0,Math.floor((ts-connectedAt)/1000)):0};
 }
 const duration=Number(history.durationSeconds||0);
 const bodyText=history.status==="completed"?(history.mode==="video"?"ビデオ通話":"音声通話")+"・"+Math.floor(duration/60)+"分"+(duration%60)+"秒":history.status==="missed"?"不在着信":history.status==="declined"?"応答なし":history.status==="busy"?"相手は通話中です":history.status==="cancelled"?"発信をキャンセルしました":history.mode==="video"?"ビデオ通話":"音声通話";
 await run(stmt(db,"UPDATE "+table+" SET body=?,payload=? WHERE id=? AND "+keyColumn+"=?",bodyText,JSON.stringify({callHistory:history}),existing.id,conversationId));
 await run(stmt(db,"UPDATE "+conversationTable+" SET updated_at=? WHERE id=?",ts,conversationId));
 const message={id:existing.id,senderId:String(history.callerId||actor.id),text:bodyText,media:[],ts:Number(existing.created_at||ts),callHistory:history,delivery:"sent"};
 await Promise.all(participants.map(memberId=>broadcast(env,memberId,{type:"message",conversationId,group:conversationType==="group",message})));
 return history;
}
async function handleAgoraCallRoute(request,env,user,kind,ctx){
 const input=await body(request);
 const conversationType=String(input.conversationType||"");
 const conversationId=String(input.conversationId||"");
 const callId=String(input.callId||"");
 if(!PROFILE_UUID.test(callId))return bad("通話IDが正しくありません",400);
 const members=await getCallParticipants(env,conversationType,conversationId,user.id);
 const digest=await sha256Hex("kuro-agora-uid:"+user.id);
 const uid=(Number.parseInt(digest.slice(0,8),16)>>>0)||1;
 if(kind==="token"){
  const channel="kuro_"+(await sha256Hex("kuro-agora-call:"+conversationType+":"+conversationId+":"+callId)).slice(0,48);
  const certificate=String(env.AGORA_APP_CERTIFICATE||"").trim();
  if(/^[0-9a-f]{32}$/i.test(certificate)){
   const token=await buildAgoraRtcToken(channel,uid,certificate);
   return json({appId:AGORA_APP_ID,channel,uid,token,tokenRequired:true,expiresAt:Date.now()+AGORA_TOKEN_TTL*1000});
  }
  // Explicit opt-in only: App-ID-only testing requires App Certificate authentication
  // to be disabled for this Agora project. Never enable this for production.
  if(String(env.AGORA_TEST_MODE||"").trim().toLowerCase()==="true"){
   return json({appId:AGORA_APP_ID,channel,uid,token:"",tokenRequired:false,testMode:true});
  }
  return bad("AgoraのApp Certificateが未設定です。テスト接続を使う場合はCloudflareでAGORA_TEST_MODE=trueを明示してください",503);
 }
 const signalType=String(input.signalType||"");
 const mode=input.mode==="video"?"video":"audio";
 if(!["invite","accept","reject","end","busy"].includes(signalType))return bad("通話イベントが正しくありません",400);
 if(!env.REALTIME)return bad("通話通知用Realtimeが利用できません",503);
 await persistAgoraCallHistory(env,conversationType,conversationId,callId,user,signalType,mode);
 const event={
  type:"call_signal",signalType,callId,conversationType,conversationId,
  fromUserId:String(user.id),fromName:String(user.name||user.handle||"ユーザー"),
  fromHandle:String(user.handle||""),fromAvatar:String(user.avatar||""),fromAgoraUid:uid,mode,at:Date.now()
 };
 const recipients=members.filter(memberId=>memberId!==String(user.id));
 await Promise.all(recipients.map(async memberId=>{
  const stub=env.REALTIME.get(env.REALTIME.idFromName("user:"+memberId));
  await stub.fetch("https://internal/publish",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(event)});
 }));
 // Send the participant list already verified by the primary call API.
 // The shared HMAC bridge prevents clients from choosing arbitrary push recipients.
 let pushResult={ok:false,skipped:"not_attempted"};
 try{
  const secret=String(env.KURO_SNS_NOTIFICATION_SECRET||"");
  if(!secret)throw new Error("CALL_PUSH_BRIDGE_SECRET_MISSING");
  const pushBody={action:"send",event:{
   type:signalType==="invite"?"call_invite":"call_clear",
   callId,conversationType,conversationId,
   senderId:String(user.id),
   recipientIds:recipients,
   fromName:String(user.name||user.handle||"ユーザー"),
   fromAvatar:String(user.avatar||""),
   fromAgoraUid:uid,
   mode
  }};
  const raw=JSON.stringify(pushBody),timestamp=String(Date.now());
  const signature=await hmacSha256Hex(secret,timestamp+"."+raw);
  const response=await fetch("https://kurolab.cc.cd/api/kuro-d1/push",{
   method:"POST",
   headers:{
    "authorization":"Bearer "+String(user._accessToken||""),
    "content-type":"application/json",
    "accept":"application/json",
    "x-kuro-sns-timestamp":timestamp,
    "x-kuro-sns-signature":signature
   },
   body:raw,
   signal:AbortSignal.timeout(8000)
  });
  const result=await response.json().catch(()=>({}));
  pushResult={
   ok:response.ok&&result?.success!==false&&result?.ok!==false,
   status:response.status,
   sent:Number(result?.sent)||0,
   registered:Number(result?.registered)||0,
   skipped:result?.skipped||null,
   failures:Array.isArray(result?.failures)?result.failures.length:0,
   error:result?.error?.code||result?.error?.message||null
  };
  if(!pushResult.ok)console.warn("[kuro-sns-call] push delivery was not accepted",pushResult);
 }catch(error){
  pushResult={ok:false,error:String(error?.message||error).slice(0,160)};
  console.warn("[kuro-sns-call] push delivery failed",pushResult);
 }
 return json({ok:true,notified:recipients.length,push:pushResult});
}

async function route(request,env,u,ctx){
 const url=new URL(request.url),p=url.pathname.replace(/^\/api/,"").replace(/\/$/,"")||"/",m=request.method;
 if(p==="/calls/token"&&m==="POST")return handleAgoraCallRoute(request,env,u,"token");
 if(p==="/calls/signal"&&m==="POST")return handleAgoraCallRoute(request,env,u,"signal",ctx);
 if(p==="/health")return json({app:"kuro-sns",status:"ok",backend:"cloudflare-d1",auth:"supabase"});
 if(p==="/stickers"&&m==="GET"){
  const rows=await all(stmt(env.DB_SOCIAL,"SELECT id,name,description,stickers_json,sort_order FROM kuro_sns_sticker_packs WHERE is_published=1 ORDER BY sort_order ASC,updated_at DESC"));
  const packs=rows.map(row=>{
   let stickers=[];try{stickers=JSON.parse(row.stickers_json||"[]")}catch{}
   return{id:String(row.id),name:String(row.name||""),description:String(row.description||""),stickers:(Array.isArray(stickers)?stickers:[]).map(sticker=>{
    const imageUrl=stickerAssetUrl(sticker?.imageUrl);
    return imageUrl?{id:String(sticker.id||""),name:String(sticker.name||""),imageUrl}:null;
   }).filter(Boolean)};
  }).filter(pack=>pack.id&&pack.name&&pack.stickers.length);
  return json({packs,source:"kurosns-d1"});
 }
 if(p==="/me"&&m==="GET"){await ensureOfficialCommunity(env,u._accessToken,u.id);return json(profile(u));}
 if(p==="/me"&&m==="PATCH"){
  const b=await body(request);
  const values={
   display_name:String(b.name!==undefined?b.name:u.name).trim().slice(0,60)||u.name,
   bio:String(b.bio!==undefined?b.bio:u.bio).slice(0,160),
   website:cleanPublicUrl(b.link,u.link).slice(0,500),
   avatar_url:cleanPublicUrl(b.avatar,u.avatar)||null,
   social_links:cleanSocialLinks(b.socials,u.socials),
   updated_at:new Date().toISOString()
  };
  const query=new URLSearchParams({id:"eq."+u.id,select:PROFILE_COLUMNS});
  const rows=await supabaseRest(env,u._accessToken,"profiles?"+query.toString(),{method:"PATCH",body:values,prefer:"return=representation"});
  if(!Array.isArray(rows)||!rows[0])return bad("Supabaseプロフィールが見つからないか、更新権限がありません",404);
  Object.assign(u,profileFromRow(rows[0]));
  return json(profile(u));
 }
 if(p==="/posts"&&m==="GET"){
  const limit=Math.min(50,Math.max(1,Number(url.searchParams.get("limit")||20))),cursor=Math.max(0,Number(url.searchParams.get("cursor")||0)),author=url.searchParams.get("author"),q=String(url.searchParams.get("q")||"").trim(),rawTag=String(url.searchParams.get("tag")||"").trim(),tag=rawTag?normalizeHashtag(rawTag):"",tab=String(url.searchParams.get("tab")||""),afterRaw=url.searchParams.has("after")?String(url.searchParams.get("after")):null,afterId=String(url.searchParams.get("afterId")||"");
  if(rawTag&&!tag)return bad("ハッシュタグの形式が正しくありません",400);
  let followingIds=[];
  if(tab==="following"){
   const followed=await getSupabaseFollowingIds(env,u._accessToken,u.id);
   for(const target of followed){
    if(target===u.id||await blocked(env,u.id,target))continue;
    followingIds.push(target);
   }
   if(!followingIds.length)return json({items:[],next:null,followingIds:[]});
  }
  const followingFilter=followingIds.length?" AND author_id IN ("+followingIds.map(value=>"'"+value+"'").join(",")+")":"";
  let visibleRows=[],next=null;
  if(tab==="saved"){
   const rows=await all(stmt(env.DB_POSTS,
    "SELECT p.* FROM posts p INNER JOIN post_bookmarks b ON b.post_id=p.id WHERE b.user_id=? AND p.parent_id IS NULL AND (?='' OR p.author_id=?) AND (?='' OR p.body LIKE ?) ORDER BY b.created_at DESC LIMIT ? OFFSET ?",
    u.id,author||"",author||"",q,q?"%"+q+"%":"%",limit+1,cursor));
   next=rows.length>limit?String(cursor+limit):null;
   for(const row of rows.slice(0,limit)){
    if(tag&&!extractHashtags(row.body).includes(tag))continue;
    if(await blocked(env,u.id,row.author_id))continue;
    visibleRows.push(row);
   }
  }else if(afterRaw!==null&&tab!=="popular"&&!tag){
   const after=Number(afterRaw);
   if(!Number.isFinite(after)||after<0)return bad("投稿差分カーソルが正しくありません",400);
   const rows=await all(stmt(env.DB_POSTS,
    "SELECT * FROM posts WHERE parent_id IS NULL AND (?='' OR author_id=?) AND (?='' OR body LIKE ?) AND (created_at>? OR (created_at=? AND id>?))"+followingFilter+" ORDER BY created_at ASC,id ASC LIMIT ?",
    author||"",author||"",q,"%"+q+"%",after,after,afterId,limit+1
   ));
   const page=rows.slice(0,limit),last=page[page.length-1];
   next=rows.length>limit&&last?{after:last.created_at,afterId:last.id}:null;
   for(const row of page)if(!await blocked(env,u.id,row.author_id))visibleRows.push(row);
  }else if(tag){
   const batchSize=200;let scanOffset=cursor,exhausted=false;const matches=[];
   while(matches.length<=limit&&!exhausted){
    const candidates=await all(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE parent_id IS NULL AND (?='' OR author_id=?) AND body LIKE ?"+followingFilter+" ORDER BY created_at DESC LIMIT ? OFFSET ?",author||"",author||"","%#"+tag+"%",batchSize,scanOffset));
    for(let i=0;i<candidates.length;i++){
     const row=candidates[i];
     if(!extractHashtags(row.body).includes(tag))continue;
     if(q&&!String(row.body||"").toLowerCase().includes(q.toLowerCase()))continue;
     if(await blocked(env,u.id,row.author_id))continue;
     if(matches.length===limit){next=String(scanOffset+i);break;}
     matches.push(row);
    }
    if(next!==null)break;
    scanOffset+=candidates.length;
    if(candidates.length<batchSize)exhausted=true;
   }
   visibleRows=matches;
  }else{
   const rows=await all(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE parent_id IS NULL AND (?='' OR author_id=?) AND (?='' OR body LIKE ?)"+followingFilter+" ORDER BY created_at DESC LIMIT ? OFFSET ?",author||"",author||"",q,"%"+q+"%",limit+1,cursor));
   next=rows.length>limit?String(cursor+limit):null;
   for(const row of rows.slice(0,limit))if(!await blocked(env,u.id,row.author_id))visibleRows.push(row);
  }
  const quoteIds=[...new Set(visibleRows.map(row=>String(row.quote_post_id||"")).filter(Boolean))];
  const quoteRows=quoteIds.length?await all(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE id IN ("+quoteIds.map(()=>"?").join(",")+")",...quoteIds)):[];
  const visibleQuoteRows=[];
  for(const quoteRow of quoteRows)if(!await blocked(env,u.id,quoteRow.author_id))visibleQuoteRows.push(quoteRow);
  const quoteById=new Map(visibleQuoteRows.map(row=>[String(row.id),row]));
  const profileIds=[...visibleRows.map(row=>row.author_id),...visibleQuoteRows.map(row=>row.author_id)];
  const profiles=await getSupabaseProfiles(env,u._accessToken,[...new Set(profileIds.map(String))]);
  const quoteCountIds=[...new Set([...visibleRows.map(row=>String(row.id)),...quoteIds])];
  const quoteCounts=quoteCountIds.length?await all(stmt(env.DB_POSTS,"SELECT quote_post_id,COUNT(*) AS n FROM posts WHERE quote_post_id IN ("+quoteCountIds.map(()=>"?").join(",")+") GROUP BY quote_post_id",...quoteCountIds)):[];
  const quoteCountById=new Map(quoteCounts.map(row=>[String(row.quote_post_id),Number(row.n||0)]));
  const items=[];
  for(const row of visibleRows){
   const person=profiles.get(String(row.author_id)),authorProfile=person?profileFromRow(person):null;
   const quotedRow=quoteById.get(String(row.quote_post_id||""))||null;
   const quotedPerson=quotedRow&&profiles.get(String(quotedRow.author_id)),quotedProfile=quotedPerson?profileFromRow(quotedPerson):null;
    const quotedMedia=quotedRow?readPostMedia(quotedRow.media_json):[];
    const quotedPost=quotedRow?{id:quotedRow.id,uid:quotedRow.author_id,name:quotedProfile?.name||(quotedRow.author_id===u.id?u.name:"ユーザー"),handle:quotedProfile?.handle||"",avatar:quotedProfile?.avatar||"",text:quotedRow.body,media:quotedMedia,img:quotedMedia[0]?.url||"",ts:quotedRow.created_at}:null;
   const reactions=await first(stmt(env.DB_LIKES,"SELECT COUNT(*) AS n FROM post_reactions WHERE post_id=? AND reaction='like'",row.id));
   const saved=!!await first(stmt(env.DB_POSTS,"SELECT 1 FROM post_bookmarks WHERE user_id=? AND post_id=?",u.id,row.id));
   const repostCount=await first(stmt(env.DB_POSTS,"SELECT COUNT(*) AS n FROM post_reposts WHERE post_id=?",row.id));
   const replyCount=await first(stmt(env.DB_POSTS,"SELECT COUNT(*) AS n FROM posts WHERE parent_id=?",row.id));
    const media=readPostMedia(row.media_json);
    items.push({id:row.id,uid:row.author_id,name:authorProfile?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:authorProfile?.handle||"",avatar:authorProfile?.avatar||"",bio:authorProfile?.bio||"",text:row.body,media,img:media[0]?.url||"",ts:row.created_at,likes:reactions?.n||0,reposts:Number(repostCount?.n||0),liked:!!await first(stmt(env.DB_LIKES,"SELECT 1 FROM post_reactions WHERE user_id=? AND post_id=? AND reaction='like'",u.id,row.id)),reposted:!!await first(stmt(env.DB_POSTS,"SELECT 1 FROM post_reposts WHERE user_id=? AND post_id=?",u.id,row.id)),saved,mine:row.author_id===u.id,replies:Number(replyCount?.n||0),quoteCount:quoteCountById.get(String(row.id))||0,quotedPost,quoteUnavailable:!!row.quote_post_id&&!quotedPost});
  }
  return json({items,next,...(tab==="following"?{followingIds}:{})});
 }
 if(p==="/posts"&&m==="POST"){
  const b=await body(request),postId=id(),ts=now(),text=String(b.text||"").slice(0,10000),quotePostId=String(b.quotePostId||"").trim().slice(0,128);
  const submittedMedia=Array.isArray(b.media)?b.media.slice():[];
  if(!submittedMedia.length&&b.img)submittedMedia.push(b.img);
  let media=[];
  try{media=normalizePostMedia(submittedMedia)}catch(error){return bad(error.message||"添付メディアが正しくありません",400)}
  let quotedRow=null;
  if(quotePostId){
   quotedRow=await first(stmt(env.DB_POSTS,"SELECT id,author_id,parent_id,body,media_json,created_at FROM posts WHERE id=?",quotePostId));
   if(!quotedRow)return bad("引用元の投稿が見つかりません",404);
   if(await blocked(env,u.id,quotedRow.author_id))return bad("この投稿は引用できません",404);
  }
  if(!text&&!media.length&&!quotePostId)return bad("文章またはメディアを追加してください");
  await run(stmt(env.DB_POSTS,"INSERT INTO posts(id,author_id,parent_id,quote_post_id,body,media_json,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",postId,u.id,b.parent||null,quotePostId||null,text,JSON.stringify(media),"{}",ts,ts));
  if(b.parent){
   const parentPost=await first(stmt(env.DB_POSTS,"SELECT author_id FROM posts WHERE id=?",String(b.parent)));
   if(parentPost){
    await notify(env,parentPost.author_id,u.id,"reply",u.name+"さんがあなたの投稿に返信しました",{postId:String(b.parent),replyPostId:postId,handle:u.handle,snippet:text.slice(0,180)});
    if(String(parentPost.author_id)!==String(u.id))await broadcast(env,String(parentPost.author_id),{type:"post_reply",postId:String(b.parent),replyId:postId,eventId:id()});
   }
  }else{
   // 投稿イベントは作者のフォロワーにだけ配信する。ブロック関係は配信前に除外する。
   const followers=await all(stmt(env.DB_SOCIAL,
    "SELECT f.follower_id AS user_id FROM follows f WHERE f.followed_id=? AND f.follower_id<>? " +
    "AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=f.follower_id AND b.blocked_id=?) OR (b.blocker_id=? AND b.blocked_id=f.follower_id)) " +
    "ORDER BY f.created_at DESC LIMIT 1000",
    u.id,u.id,u.id,u.id
   ));
   const postEvent={type:"post",eventId:id(),post:{id:postId,uid:u.id,name:u.name,handle:u.handle,avatar:u.avatar||"",bio:u.bio||"",text,media,img:media[0]?.url||"",ts,likes:0,reposts:0,liked:false,reposted:false,mine:false,replies:0,quotePostId:quotePostId||null}};
   const fanout=Promise.allSettled(followers.map(row=>broadcast(env,String(row.user_id),postEvent)));
   if(ctx&&typeof ctx.waitUntil==="function")ctx.waitUntil(fanout);else await fanout;
  }
  await notifyMentions(env,u,text,{postId});
  let quotedPost=null;
  if(quotedRow){
   const quotedProfiles=await getSupabaseProfiles(env,u._accessToken,[quotedRow.author_id]),quotedPerson=quotedProfiles.get(String(quotedRow.author_id)),quotedProfile=quotedPerson?profileFromRow(quotedPerson):null;
    const quotedMedia=readPostMedia(quotedRow.media_json);
    quotedPost={id:quotedRow.id,uid:quotedRow.author_id,name:quotedProfile?.name||(quotedRow.author_id===u.id?u.name:"ユーザー"),handle:quotedProfile?.handle||"",avatar:quotedProfile?.avatar||"",text:quotedRow.body,media:quotedMedia,img:quotedMedia[0]?.url||"",ts:quotedRow.created_at};
   await notify(env,quotedRow.author_id,u.id,"quote",u.name+"さんがあなたの投稿を引用しました",{postId,quotedPostId:quotePostId,handle:u.handle});
  }
  return json({id:postId,uid:u.id,name:u.name,handle:u.handle,avatar:u.avatar,text,media,img:media[0]?.url||"",ts,likes:0,reposts:0,liked:false,reposted:false,mine:true,quotePostId:quotePostId||null,quoteCount:0,quotedPost},201);
 }
 let x=p.match(/^\/posts\/([^/]+)$/);
 if(x&&m==="GET"){
  const row=await first(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE id=?",x[1]));
  if(!row)return bad("投稿が見つかりません",404);
  const quotedRow=row.quote_post_id?await first(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE id=?",String(row.quote_post_id))):null;
  const quoteVisible=!!(quotedRow&&!await blocked(env,u.id,quotedRow.author_id));
  // Replies are stored as posts with parent_id; include legacy comments during migration.
  const childPosts=await all(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE parent_id=? ORDER BY created_at ASC LIMIT 100",x[1]));
  const legacyComments=await all(stmt(env.DB_COMMENTS,"SELECT * FROM comments WHERE post_id=? ORDER BY created_at ASC LIMIT 100",x[1]));
  const profileIds=[row.author_id,...childPosts.map(item=>item.author_id),...legacyComments.map(item=>item.author_id),...(quoteVisible?[quotedRow.author_id]:[])];
  const profiles=await getSupabaseProfiles(env,u._accessToken,[...new Set(profileIds.map(String))]);
  const author=profiles.get(String(row.author_id)),authorProfile=author?profileFromRow(author):null;
  const quotedPerson=quoteVisible&&profiles.get(String(quotedRow.author_id)),quotedProfile=quotedPerson?profileFromRow(quotedPerson):null;
  const quotedMedia=quoteVisible?readPostMedia(quotedRow.media_json):[];
  const quotedPost=quoteVisible?{id:quotedRow.id,uid:quotedRow.author_id,name:quotedProfile?.name||(quotedRow.author_id===u.id?u.name:"ユーザー"),handle:quotedProfile?.handle||"",avatar:quotedProfile?.avatar||"",text:quotedRow.body,media:quotedMedia,img:quotedMedia[0]?.url||"",ts:quotedRow.created_at}:null;
  const quoteCount=await first(stmt(env.DB_POSTS,"SELECT COUNT(*) AS n FROM posts WHERE quote_post_id=?",row.id));
  const mapReply=item=>{const person=profiles.get(String(item.author_id));const authorData=person?profileFromRow(person):null;const media=readPostMedia(item.media_json);return{id:item.id,postId:item.parent_id||item.post_id,parent:item.parent_id||null,uid:item.author_id,name:authorData?.name||(item.author_id===u.id?u.name:"ユーザー"),handle:authorData?.handle||"",avatar:authorData?.avatar||"",bio:authorData?.bio||"",text:item.body,media,img:media[0]?.url||"",ts:item.created_at,mine:item.author_id===u.id,replies:0};};
  const replies=[...childPosts.map(mapReply),...legacyComments.map(mapReply)].sort((a,b)=>String(a.ts).localeCompare(String(b.ts))).slice(0,100);
  return json({
   post:{id:row.id,uid:row.author_id,name:authorProfile?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:authorProfile?.handle||"",avatar:authorProfile?.avatar||"",bio:authorProfile?.bio||"",text:row.body,media:readPostMedia(row.media_json),img:readPostMedia(row.media_json)[0]?.url||"",ts:row.created_at,mine:row.author_id===u.id,quoteCount:Number(quoteCount?.n||0),quotedPost,quoteUnavailable:!!row.quote_post_id&&!quotedPost},
   replies
  });
 }
 if(x&&m==="DELETE"){const r=await first(stmt(env.DB_POSTS,"SELECT author_id FROM posts WHERE id=?",x[1]));if(!r)return bad("投稿が見つかりません",404);if(r.author_id!==u.id)return bad("削除権限がありません",403);await run(stmt(env.DB_POSTS,"DELETE FROM posts WHERE id=?",x[1]));await run(stmt(env.DB_COMMENTS,"DELETE FROM comments WHERE post_id=?",x[1]));return json({ok:true});}
 if(x&&m==="PATCH"){const b=await body(request),r=await first(stmt(env.DB_POSTS,"SELECT * FROM posts WHERE id=?",x[1]));if(!r)return bad("投稿が見つかりません",404);if(r.author_id!==u.id)return bad("編集権限がありません",403);await run(stmt(env.DB_POSTS,"INSERT INTO post_edits(id,post_id,editor_id,body,edited_at) VALUES(?,?,?,?,?)",id(),x[1],u.id,r.body,now()));await run(stmt(env.DB_POSTS,"UPDATE posts SET body=?,updated_at=? WHERE id=?",String(b.text||"").slice(0,10000),now(),x[1]));return json({ok:true});}
 x=p.match(/^\/posts\/([^/]+)\/(like|repost|save)$/);
 if(x&&(m==="PUT"||m==="DELETE")){
  const [postId,kind]=x.slice(1);
  if(kind==="like"){
   const post=await first(stmt(env.DB_POSTS,"SELECT author_id FROM posts WHERE id=?",postId));
   if(!post)return bad("投稿が見つかりません",404);
   if(await blocked(env,u.id,post.author_id))return bad("この投稿は操作できません",404);
   if(m==="PUT"){
    const inserted=await first(stmt(env.DB_LIKES,"INSERT OR IGNORE INTO post_reactions(user_id,post_id,reaction,created_at) VALUES(?,?,?,?) RETURNING user_id",u.id,postId,"like",now()));
    if(inserted)await notify(env,post.author_id,u.id,"like",u.name+"さんがあなたの投稿にいいねしました",{postId,handle:u.handle});
   }else await run(stmt(env.DB_LIKES,"DELETE FROM post_reactions WHERE user_id=? AND post_id=? AND reaction='like'",u.id,postId));
   const [existing,count]=await Promise.all([
    first(stmt(env.DB_LIKES,"SELECT 1 AS liked FROM post_reactions WHERE user_id=? AND post_id=? AND reaction='like' LIMIT 1",u.id,postId)),
    first(stmt(env.DB_LIKES,"SELECT COUNT(*) AS n FROM post_reactions WHERE post_id=? AND reaction='like'",postId))
   ]);
   const likes=Number(count?.n||0);
   await broadcast(env,String(post.author_id),{type:"post_reaction",postId,likes,eventId:id()});
   return json({ok:true,liked:!!existing,likes});
  }else if(kind==="repost"){
   const post=await first(stmt(env.DB_POSTS,"SELECT author_id FROM posts WHERE id=?",postId));
   if(!post)return bad("投稿が見つかりません",404);
   if(await blocked(env,u.id,post.author_id))return bad("この投稿は操作できません",404);
   if(m==="PUT")await run(stmt(env.DB_POSTS,"INSERT OR IGNORE INTO post_reposts(user_id,post_id,created_at) VALUES(?,?,?)",u.id,postId,now()));
   else await run(stmt(env.DB_POSTS,"DELETE FROM post_reposts WHERE user_id=? AND post_id=?",u.id,postId));
   const [existing,count]=await Promise.all([
    first(stmt(env.DB_POSTS,"SELECT 1 AS reposted FROM post_reposts WHERE user_id=? AND post_id=? LIMIT 1",u.id,postId)),
    first(stmt(env.DB_POSTS,"SELECT COUNT(*) AS n FROM post_reposts WHERE post_id=?",postId))
   ]);
   return json({ok:true,reposted:!!existing,reposts:Number(count?.n||0)});
  }else{
   if(m==="PUT")await run(stmt(env.DB_POSTS,"INSERT OR IGNORE INTO post_bookmarks(user_id,post_id,created_at) VALUES(?,?,?)",u.id,postId,now()));
   else await run(stmt(env.DB_POSTS,"DELETE FROM post_bookmarks WHERE user_id=? AND post_id=?",u.id,postId));
  }
  return json({ok:true});
 }
 x=p.match(/^\/posts\/([^/]+)\/comments$/);
 if(x&&m==="GET"){
  const rows=await all(stmt(env.DB_COMMENTS,"SELECT * FROM comments WHERE post_id=? ORDER BY created_at ASC LIMIT 100",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.author_id));
  return json({items:rows.map(row=>{const person=profiles.get(String(row.author_id));const author=person?profileFromRow(person):null;return{id:row.id,postId:row.post_id,parent:row.parent_id,uid:row.author_id,name:author?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:author?.handle||"",avatar:author?.avatar||"",bio:author?.bio||"",text:row.body,ts:row.created_at,mine:row.author_id===u.id};})});
 }
 if(x&&m==="POST"){
  const b=await body(request),cid=id(),ts=now(),commentText=String(b.text||"").slice(0,5000);
  const post=await first(stmt(env.DB_POSTS,"SELECT author_id FROM posts WHERE id=?",x[1]));
  if(!post)return bad("投稿が見つかりません",404);
  await run(stmt(env.DB_COMMENTS,"INSERT INTO comments(id,post_id,parent_id,author_id,body,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",cid,x[1],b.parent||null,u.id,commentText,"{}",ts,ts));
  const recipients=new Set([String(post.author_id)]);
  if(b.parent){
   const parentComment=await first(stmt(env.DB_COMMENTS,"SELECT author_id FROM comments WHERE id=? AND post_id=?",String(b.parent),x[1]));
   if(parentComment)recipients.add(String(parentComment.author_id));
  }
  for(const recipientId of recipients){
   await notify(env,recipientId,u.id,"reply",u.name+"さんがあなたの投稿に返信しました",{postId:x[1],commentId:cid,handle:u.handle,snippet:commentText.slice(0,180)});
   if(String(recipientId)!==String(u.id))await broadcast(env,recipientId,{type:"post_comment",postId:String(x[1]),commentId:cid,eventId:id()});
  }
  await notifyMentions(env,u,commentText,{postId:x[1],commentId:cid});
  return json({id:cid,postId:x[1],uid:u.id,text:commentText,ts,mine:true},201);
 }
 x=p.match(/^\/comments\/([^/]+)$/);
 if(x&&m==="DELETE"){const c=await first(stmt(env.DB_COMMENTS,"SELECT author_id FROM comments WHERE id=?",x[1]));if(!c)return bad("コメントが見つかりません",404);if(c.author_id!==u.id)return bad("削除権限がありません",403);await run(stmt(env.DB_COMMENTS,"DELETE FROM comments WHERE id=?",x[1]));return json({ok:true});}
 x=p.match(/^\/comments\/([^/]+)\/like$/);
 if(x&&(m==="PUT"||m==="DELETE")){
  const comment=await first(stmt(env.DB_COMMENTS,"SELECT author_id,post_id FROM comments WHERE id=?",x[1]));
  if(!comment)return bad("コメントが見つかりません",404);
  if(m==="PUT"){
   const inserted=await first(stmt(env.DB_LIKES,"INSERT OR IGNORE INTO comment_reactions(user_id,comment_id,reaction,created_at) VALUES(?,?,?,?) RETURNING user_id",u.id,x[1],"like",now()));
   if(inserted)await notify(env,comment.author_id,u.id,"like",u.name+"さんがあなたの返信にいいねしました",{postId:comment.post_id,commentId:x[1],handle:u.handle});
  }else await run(stmt(env.DB_LIKES,"DELETE FROM comment_reactions WHERE user_id=? AND comment_id=? AND reaction='like'",u.id,x[1]));
  await broadcast(env,String(comment.author_id),{type:"comment_reaction",postId:String(comment.post_id),commentId:String(x[1]),eventId:id()});
  return json({ok:true});
 }
 if(p==="/stories"&&m==="GET"){
  const storyCutoff=now()-30*86400000;
   const rows=await all(stmt(env.DB_SOCIAL,"SELECT * FROM stories WHERE created_at>? ORDER BY created_at DESC LIMIT 100",storyCutoff));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.author_id));
  const storyIds=rows.map(row=>String(row.id)).filter(Boolean);
  const reactionRows=storyIds.length
   ? await all(stmt(env.DB_LIKES,"SELECT story_id,user_id,reaction FROM story_reactions WHERE story_id IN ("+storyIds.map(()=>"?").join(",")+")",...storyIds))
   : [];
  const reactionsByStory=new Map();
  for(const reaction of reactionRows){
   const storyId=String(reaction.story_id),emoji=String(reaction.reaction||"❤️");
   if(!reactionsByStory.has(storyId))reactionsByStory.set(storyId,{});
   const grouped=reactionsByStory.get(storyId);
   if(!Array.isArray(grouped[emoji]))grouped[emoji]=[];
   grouped[emoji].push(String(reaction.user_id));
  }
  return json({items:rows.map(row=>{
   const extra=JSON.parse(row.payload||"{}"),person=profiles.get(String(row.author_id)),author=person?profileFromRow(person):null;
   return{...extra,id:row.id,uid:row.author_id,name:author?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:author?.handle||(row.author_id===u.id?u.handle:""),avatar:author?.avatar||(row.author_id===u.id?u.avatar:""),bio:author?.bio||"",text:row.body,img:JSON.parse(row.media_json||"[]")[0]||"",ts:Number(row.created_at)||0,expiresAt:Number(row.expires_at)||0,mine:row.author_id===u.id,reactions:reactionsByStory.get(String(row.id))||{}};
  })});
 }
 if(p==="/stories"&&m==="POST"){const b=await body(request),sid=id(),ts=now();await run(stmt(env.DB_SOCIAL,"INSERT INTO stories(id,author_id,body,media_json,expires_at,created_at,payload) VALUES(?,?,?,?,?,?,?)",sid,u.id,String(b.text||"").slice(0,2000),JSON.stringify(b.img?[b.img]:[]),ts+30*86400000,ts,"{}"));return json({id:sid,uid:u.id,text:b.text||"",img:b.img||"",ts,expiresAt:ts+30*86400000,mine:true},201);}
 x=p.match(/^\/stories\/([^/]+)$/);
 if(x&&m==="DELETE"){
  const story=await first(stmt(env.DB_SOCIAL,"SELECT author_id FROM stories WHERE id=?",x[1]));
  if(!story)return bad("ストーリーが見つかりません",404);
  if(story.author_id!==u.id)return bad("削除権限がありません",403);
  await run(stmt(env.DB_LIKES,"DELETE FROM story_reactions WHERE story_id=?",x[1]));
  await run(stmt(env.DB_SOCIAL,"DELETE FROM stories WHERE id=?",x[1]));
  return json({ok:true});
 }
 x=p.match(/^\/stories\/([^/]+)\/react$/);
 if(x&&m==="PUT"){
  const b=await body(request),emoji=String(b.emoji||"❤️");
  const choices=new Set(["❤️","😂","😮","🔥","👏"]);
  if(!choices.has(emoji))return bad("このリアクションは利用できません",400);
  const storyCutoff=now()-30*86400000;
   const story=await first(stmt(env.DB_SOCIAL,"SELECT author_id FROM stories WHERE id=? AND created_at>?",x[1],storyCutoff));
  if(!story)return bad("ストーリーが見つかりません",404);
  if(String(story.author_id)===String(u.id))return bad("自分のストーリーにはリアクションできません",403);
  const existing=await first(stmt(env.DB_LIKES,"SELECT reaction FROM story_reactions WHERE user_id=? AND story_id=?",u.id,x[1]));
  if(existing&&String(existing.reaction)===emoji){
   await run(stmt(env.DB_LIKES,"DELETE FROM story_reactions WHERE user_id=? AND story_id=?",u.id,x[1]));
  }else{
   await run(stmt(env.DB_LIKES,"INSERT INTO story_reactions(user_id,story_id,reaction,created_at) VALUES(?,?,?,?) ON CONFLICT(user_id,story_id) DO UPDATE SET reaction=excluded.reaction,created_at=excluded.created_at",u.id,x[1],emoji,now()));
   if(!existing)await notify(env,story.author_id,u.id,"like",u.name+"さんがあなたのストーリーにリアクションしました",{storyId:x[1],handle:u.handle});
  }
  const rows=await all(stmt(env.DB_LIKES,"SELECT user_id,reaction FROM story_reactions WHERE story_id=?",x[1]));
  const reactions={};
  for(const row of rows){
   const key=String(row.reaction||"❤️");
   if(!Array.isArray(reactions[key]))reactions[key]=[];
   reactions[key].push(String(row.user_id));
  }
  return json({ok:true,reactions});
 }
 if(p==="/conversations"&&m==="GET"){
  const direct=await all(stmt(env.DB_DM,"SELECT c.*, (SELECT dm.body FROM direct_messages dm WHERE dm.conversation_id=c.id AND dm.deleted_at IS NULL ORDER BY dm.created_at DESC,dm.id DESC LIMIT 1) AS last_message_body, (SELECT dm.media_json FROM direct_messages dm WHERE dm.conversation_id=c.id AND dm.deleted_at IS NULL ORDER BY dm.created_at DESC,dm.id DESC LIMIT 1) AS last_message_media_json, (SELECT COUNT(*) FROM direct_messages dm WHERE dm.conversation_id=c.id AND dm.sender_id<>? AND dm.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM direct_read_receipts rr WHERE rr.message_id=dm.id AND rr.user_id=p.user_id)) AS unread_count,p.last_read_at AS last_read_at FROM direct_conversations c JOIN direct_participants p ON p.conversation_id=c.id WHERE p.user_id=? ORDER BY c.updated_at DESC,c.id DESC",u.id,u.id));
  const groups=await all(stmt(env.DB_GROUP,"SELECT g.*,(SELECT gm.body FROM group_messages gm WHERE gm.group_id=g.id AND gm.deleted_at IS NULL ORDER BY gm.created_at DESC,gm.id DESC LIMIT 1) AS last_message_body,(SELECT gm.media_json FROM group_messages gm WHERE gm.group_id=g.id AND gm.deleted_at IS NULL ORDER BY gm.created_at DESC,gm.id DESC LIMIT 1) AS last_message_media_json,(SELECT COUNT(*) FROM group_messages gm WHERE gm.group_id=g.id AND gm.sender_id<>? AND gm.deleted_at IS NULL AND json_extract(gm.payload,'$.systemEvent') IS NULL AND NOT EXISTS(SELECT 1 FROM group_read_receipts rr WHERE rr.message_id=gm.id AND rr.user_id=m.user_id)) AS unread_count,m.last_read_at AS last_read_at,COALESCE((SELECT muted FROM group_member_settings ms WHERE ms.group_id=g.id AND ms.user_id=m.user_id),0) AS muted FROM group_conversations g JOIN group_members m ON m.group_id=g.id WHERE m.user_id=? AND m.left_at IS NULL ORDER BY g.updated_at DESC",u.id,u.id));
  let peers=[];
  if(direct.length){
   const marks=direct.map(()=>"?").join(",");
   peers=await all(stmt(env.DB_DM,"SELECT conversation_id,user_id FROM direct_participants WHERE conversation_id IN ("+marks+") AND user_id<>?",...direct.map(row=>row.id),u.id));
  }
  const peerByConversation=new Map(peers.map(row=>[String(row.conversation_id),String(row.user_id)]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,peers.map(row=>row.user_id));
  const directItems=direct.map(row=>{
   const peerId=peerByConversation.get(String(row.id)),profileRow=peerId?profiles.get(peerId):null,person=profileRow?profileFromRow(profileRow):null;
   let media=[];try{media=JSON.parse(row.last_message_media_json||"[]")}catch{}
   const last=String(row.last_message_body||"").trim()||mediaPreview(media);
   return{id:row.id,name:person?.name||"チャット",handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||"",last,unread:Number(row.unread_count||0),lastReadAt:Number(row.last_read_at||0),group:false,ts:row.updated_at};
  });
  const groupItems=groups.map(row=>{
   let media=[],settings={};try{media=JSON.parse(row.last_message_media_json||"[]")}catch{}try{settings=JSON.parse(row.settings_json||"{}")}catch{}
   const last=String(row.last_message_body||"").trim()||mediaPreview(media);
   return{id:row.id,name:row.title,group:true,avatar:row.avatar_url||"",description:String(settings.description||""),last,unread:Number(row.unread_count||0),lastReadAt:Number(row.last_read_at||0),muted:Number(row.muted)===1,ts:row.updated_at};
  });
  return json([...directItems,...groupItems].sort((a,b)=>(b.ts||0)-(a.ts||0)));
 }
 x=p.match(/^\/groups\/([^/]+)$/);
 if(x&&m==="GET"){
  const group=await first(stmt(env.DB_GROUP,"SELECT g.*,m.role AS viewer_role,COALESCE(ms.muted,0) AS muted FROM group_conversations g JOIN group_members m ON m.group_id=g.id LEFT JOIN group_member_settings ms ON ms.group_id=g.id AND ms.user_id=m.user_id WHERE g.id=? AND m.user_id=? AND m.left_at IS NULL",x[1],u.id));
  if(!group)return bad("グループに参加していません",403);
  const members=await all(stmt(env.DB_GROUP,"SELECT user_id,role,joined_at FROM group_members WHERE group_id=? AND left_at IS NULL ORDER BY joined_at ASC,user_id ASC",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,members.map(row=>row.user_id));
  let settings={};try{settings=JSON.parse(group.settings_json||"{}")}catch{}
  return json({id:group.id,name:group.title,description:String(settings.description||""),avatar:group.avatar_url||"",muted:Number(group.muted)===1,group:true,createdBy:group.created_by,role:String(group.viewer_role||"member"),participants:members.map(row=>row.user_id),members:members.map(row=>{const profile=profiles.get(String(row.user_id)),person=profile?profileFromRow(profile):null;return{id:row.user_id,name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",role:String(row.role||"member"),joinedAt:row.joined_at||null};})});
 }
 if(p==="/conversations/group"&&m==="POST"){
  const b=await body(request),handles=Array.isArray(b.handles)?b.handles:[],memberIds=[];
  for(const handle of handles){const resolved=await resolveUserId(env,handle,u._accessToken);if(resolved&&resolved!==u.id&&!memberIds.includes(resolved))memberIds.push(resolved);}
  if(!memberIds.length)return bad("グループに追加するメンバーを選んでください");
  const avatar=String(b.avatarUrl||"").trim().slice(0,1000);
  if(avatar){try{if(new URL(avatar).protocol!=="https:")return bad("グループ画像はHTTPS URLを指定してください");}catch{return bad("グループ画像URLが正しくありません");}}
  const gid=id(),ts=now(),title=String(b.name||"グループ").trim().slice(0,40)||"グループ";
  await run(stmt(env.DB_GROUP,"INSERT INTO group_conversations(id,title,created_by,avatar_url,created_at,updated_at) VALUES(?,?,?,?,?,?)",gid,title,u.id,avatar,ts,ts));
  await run(stmt(env.DB_GROUP,"INSERT INTO group_members(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",gid,u.id,"member",ts));
  for(const member of memberIds)await run(stmt(env.DB_GROUP,"INSERT OR IGNORE INTO group_members(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",gid,member,"member",ts));
  await appendGroupSystemEvent(env,gid,u.id,{type:"group_created",actorName:u.name,text:u.name+"さんがグループを作成しました"});
  const profiles=await getSupabaseProfiles(env,u._accessToken,memberIds);
  for(const member of memberIds){const row=profiles.get(String(member)),person=row?profileFromRow(row):null,name=person?.name||"ユーザー";await appendGroupSystemEvent(env,gid,member,{type:"member_joined",actorName:name,targetId:member,targetName:name,text:name+"さんがグループに参加しました"});}
  return json({id:gid,name:title,avatar,group:true,participants:[u.id,...memberIds]},201);
 }
 x=p.match(/^\/groups\/([^/]+)\/members$/);
 if(x&&m==="POST"){
  const groupId=x[1];
  const actor=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,u.id));
  if(!actor)return bad("グループに参加していません",403);
  const b=await body(request),identifiers=[...(Array.isArray(b.userIds)?b.userIds:[]),...(Array.isArray(b.handles)?b.handles:[])].slice(0,50),memberIds=[];
  for(const identifier of identifiers){
   const target=await resolveUserId(env,identifier,u._accessToken);
   if(!target||target===u.id||memberIds.includes(target))continue;
   if(env.DB_SOCIAL&&(await blocked(env,u.id,target)||await blocked(env,target,u.id)))continue;
   memberIds.push(target);
  }
  if(!memberIds.length)return bad("追加できるユーザーを選んでください");
  const added=[];
  for(const target of memberIds){
   const active=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,target));
   if(active)continue;
   await run(stmt(env.DB_GROUP,"INSERT INTO group_members(group_id,user_id,role,joined_at,left_at) VALUES(?,?,?,?,NULL) ON CONFLICT(group_id,user_id) DO UPDATE SET role='member',joined_at=excluded.joined_at,left_at=NULL",groupId,target,"member",now()));
   added.push(target);
  }
  const profiles=await getSupabaseProfiles(env,u._accessToken,added);
  for(const target of added){
   const row=profiles.get(String(target)),person=row?profileFromRow(row):null,name=person?.name||"ユーザー";
   await appendGroupSystemEvent(env,groupId,u.id,{
    type:"member_added",actorName:u.name,targetId:target,targetName:name,
    text:u.name+"さんが"+name+"さんをグループに追加しました"
   });
  }
  if(!added.length){const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",groupId));for(const row of recipients)await broadcast(env,row.user_id,{type:"group_membership",groupId});}
  return json({ok:true,added,alreadyMember:memberIds.filter(target=>!added.includes(target))},201);
 }
 x=p.match(/^\/groups\/([^/]+)\/members\/([^/]+)$/);
 if(x&&m==="DELETE"){
  const groupId=x[1],targetId=decodeURIComponent(x[2]);
  if(targetId===u.id)return bad("自分が退出する場合はグループから退出を選んでください",400);
  const actor=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,u.id));
  if(!actor)return bad("グループに参加していません",403);
  const target=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,targetId));
  if(!target)return bad("このユーザーはグループに参加していません",404);
  const targetProfiles=await getSupabaseProfiles(env,u._accessToken,[targetId]),targetRow=targetProfiles.get(String(targetId)),targetProfile=targetRow?profileFromRow(targetRow):null,targetName=targetProfile?.name||"ユーザー";
  await run(stmt(env.DB_GROUP,"UPDATE group_members SET left_at=? WHERE group_id=? AND user_id=? AND left_at IS NULL",now(),groupId,targetId));
  await appendGroupSystemEvent(env,groupId,u.id,{type:"member_removed",actorName:u.name,targetId,targetName,text:u.name+"さんが"+targetName+"さんをグループから削除しました"});
  await broadcast(env,targetId,{type:"group_removed",groupId,removedBy:u.id});
  return json({ok:true,removed:targetId});
 }
 x=p.match(/^\/groups\/([^/]+)\/settings$/);
 if(x&&m==="PATCH"){
  const member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  const b=await body(request),muted=b.muted===true||b.muted===1;
  await run(stmt(env.DB_GROUP,"INSERT INTO group_member_settings(group_id,user_id,muted,updated_at) VALUES(?,?,?,?) ON CONFLICT(group_id,user_id) DO UPDATE SET muted=excluded.muted,updated_at=excluded.updated_at",x[1],u.id,muted?1:0,now()));
  return json({ok:true,muted});
 }
 x=p.match(/^\/groups\/([^/]+)\/pins$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  const rows=await all(stmt(env.DB_GROUP,"SELECT p.message_id,p.pinned_by,p.created_at,m.sender_id,m.body,m.media_json,m.created_at AS message_created_at FROM group_pins p JOIN group_messages m ON m.id=p.message_id WHERE p.group_id=? AND m.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT 50",x[1]));
  const ids=[...new Set(rows.flatMap(row=>[row.sender_id,row.pinned_by]))];
  const profiles=await getSupabaseProfiles(env,u._accessToken,ids);
  return json({items:rows.map(row=>{const sender=profiles.get(String(row.sender_id)),person=sender?profileFromRow(sender):null;let media=[];try{media=JSON.parse(row.media_json||"[]")}catch{}return{id:row.message_id,text:row.body,media,img:mediaUrl(media[0])||"",senderId:row.sender_id,name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",pinnedBy:row.pinned_by,createdAt:row.created_at,messageCreatedAt:row.message_created_at};})});
 }
 if(x&&m==="POST"){
  const member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  const b=await body(request),messageId=String(b.messageId||"");
  if(!messageId)return bad("固定するメッセージを指定してください");
  const message=await first(stmt(env.DB_GROUP,"SELECT id FROM group_messages WHERE id=? AND group_id=? AND deleted_at IS NULL",messageId,x[1]));
  if(!message)return bad("メッセージが見つかりません",404);
  await run(stmt(env.DB_GROUP,"INSERT INTO group_pins(group_id,message_id,pinned_by,created_at) VALUES(?,?,?,?) ON CONFLICT(group_id,message_id) DO NOTHING",x[1],messageId,u.id,now()));
  const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",x[1]));
  for(const row of recipients)await broadcast(env,row.user_id,{type:"group_pins",groupId:x[1]});
  return json({ok:true});
 }
 x=p.match(/^\/groups\/([^/]+)\/pins\/([^/]+)$/);
 if(x&&m==="DELETE"){
  const member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  await run(stmt(env.DB_GROUP,"DELETE FROM group_pins WHERE group_id=? AND message_id=?",x[1],x[2]));
  return json({ok:true});
 }
 x=p.match(/^\/groups\/([^/]+)\/search$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  const query=String(url.searchParams.get("q")||"").trim().slice(0,100);
  if(!query)return bad("検索語を入力してください");
  const rows=await all(stmt(env.DB_GROUP,"SELECT m.*,(SELECT MAX(rr.read_at) FROM group_read_receipts rr WHERE rr.message_id=m.id AND rr.user_id<>?) AS read_at,EXISTS(SELECT 1 FROM group_pins gp WHERE gp.group_id=m.group_id AND gp.message_id=m.id) AS pinned FROM group_messages m WHERE m.group_id=? AND m.deleted_at IS NULL AND m.body LIKE ? ORDER BY m.created_at DESC,m.id DESC LIMIT 50",u.id,x[1],"%"+query+"%"));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.sender_id));
  const items=rows.reverse().map(row=>{const profile=profiles.get(String(row.sender_id)),person=profile?profileFromRow(profile):null;let media=[];try{media=JSON.parse(row.media_json||"[]")}catch{}return{id:row.id,uid:row.sender_id,mine:row.sender_id===u.id,name:person?.name||(row.sender_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",text:row.body,media,img:mediaUrl(media[0])||"",ts:row.created_at,edited:!!row.edited_at,readAt:row.read_at||null,pinned:!!row.pinned};});
  return json({items,next:null});
 }
 x=p.match(/^\/groups\/([^/]+)\/invites$/);
 if(x&&m==="POST"){
  const groupId=x[1];
  if(!env.DB_GROUP||!env.DB_DM||!env.DB_SOCIAL)return bad("グループ招待サービスに接続できません。",503);
  const actor=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,u.id));
  if(!actor)return bad("グループに参加していません",403);
  const b=await body(request),handles=Array.isArray(b.handles)?b.handles.slice(0,50):[],targets=[];
  const note=String(b.message||"").trim().slice(0,300)||"一緒に話しませんか？グループに招待します。";
  for(const handle of handles){const target=await resolveUserId(env,handle,u._accessToken);if(target&&target!==u.id&&!targets.includes(target)&&!(await blocked(env,u.id,target)||await blocked(env,target,u.id)))targets.push(target);}
  if(!targets.length)return bad("招待するユーザーを選んでください");
  const group=await first(stmt(env.DB_GROUP,"SELECT title,avatar_url FROM group_conversations WHERE id=?",groupId));
  if(!group)return bad("グループが見つかりません",404);
  const invited=[],alreadyMember=[],alreadyInvited=[],notFollowing=[];
  const followingIds=await getSupabaseFollowingIds(env,u._accessToken,u.id);
  for(const target of targets){
   if(!followingIds.has(String(target))){notFollowing.push(target);continue;}
   const active=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,target));
   if(active){alreadyMember.push(target);continue;}

   // Reuse an earlier pending record when delivery was interrupted after the invite row was saved.
   let pending=await first(stmt(env.DB_GROUP,"SELECT id,created_at,conversation_id,message_id FROM group_invites WHERE group_id=? AND invitee_id=? AND status='pending' LIMIT 1",groupId,target));
   let inviteId=String(pending?.id||id()),conversationId=String(pending?.conversation_id||""),messageId="";
   if(pending?.message_id&&pending?.conversation_id){
    const delivered=await first(stmt(env.DB_DM,"SELECT id FROM direct_messages WHERE id=? AND conversation_id=?",pending.message_id,pending.conversation_id));
    if(delivered){alreadyInvited.push(target);continue;}
   }
   let stage="invite_record";
   try{
    if(!pending){
     const inserted=await first(stmt(env.DB_GROUP,"INSERT INTO group_invites(id,group_id,inviter_id,invitee_id,status,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(group_id,invitee_id) WHERE status='pending' DO NOTHING RETURNING id",inviteId,groupId,u.id,target,"pending",now()));
     if(inserted){
      pending={id:inserted.id,created_at:now(),conversation_id:null,message_id:null};
      inviteId=String(inserted.id);
     }else{
      pending=await first(stmt(env.DB_GROUP,"SELECT id,created_at,conversation_id,message_id FROM group_invites WHERE group_id=? AND invitee_id=? AND status='pending' LIMIT 1",groupId,target));
      if(!pending)throw new Error("招待レコードを確認できませんでした");
      inviteId=String(pending.id);
      if(pending.message_id&&pending.conversation_id){
       const delivered=await first(stmt(env.DB_DM,"SELECT id FROM direct_messages WHERE id=? AND conversation_id=?",pending.message_id,pending.conversation_id));
       if(delivered){alreadyInvited.push(target);continue;}
      }
      conversationId=String(pending.conversation_id||"");
     }
    }

    stage="conversation_lookup";
    if(conversationId){
     const valid=await first(stmt(env.DB_DM,"SELECT c.id FROM direct_conversations c JOIN direct_participants me ON me.conversation_id=c.id JOIN direct_participants peer ON peer.conversation_id=c.id WHERE c.id=? AND me.user_id=? AND peer.user_id=? AND c.kind='direct' LIMIT 1",conversationId,u.id,target));
     if(!valid)conversationId="";
    }
    if(!conversationId){
     const existing=await first(stmt(env.DB_DM,"SELECT c.id FROM direct_conversations c JOIN direct_participants me ON me.conversation_id=c.id JOIN direct_participants peer ON peer.conversation_id=c.id WHERE me.user_id=? AND peer.user_id=? AND c.kind='direct' ORDER BY c.updated_at DESC,c.created_at DESC LIMIT 1",u.id,target));
     conversationId=String(existing?.id||"");
    }
    if(!conversationId){
     conversationId=id();
     await run(stmt(env.DB_DM,"INSERT INTO direct_conversations(id,kind,title,created_by,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",conversationId,"direct",null,u.id,now(),now(),"{}"));
    }

    stage="participants";
    await run(stmt(env.DB_DM,"INSERT OR IGNORE INTO direct_participants(conversation_id,user_id,joined_at) VALUES(?,?,?)",conversationId,u.id,now()));
    await run(stmt(env.DB_DM,"INSERT OR IGNORE INTO direct_participants(conversation_id,user_id,joined_at) VALUES(?,?,?)",conversationId,target,now()));

    stage="message";
    messageId=id();
    const createdAt=now();
    const groupInvite={id:inviteId,groupId,groupName:String(group.title||"グループ"),groupAvatar:String(group.avatar_url||""),inviterId:u.id,inviterName:u.name,inviterHandle:u.handle,inviterAvatar:u.avatar||"",message:note,status:"pending",createdAt};
    await run(stmt(env.DB_DM,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,conversationId,u.id,note,"[]",null,JSON.stringify({groupInvite}),createdAt));

    stage="conversation_update";
    await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",createdAt,conversationId));
    stage="invite_link";
    const linked=await run(stmt(env.DB_GROUP,"UPDATE group_invites SET conversation_id=?,message_id=? WHERE id=? AND status='pending'",conversationId,messageId,inviteId));
    if(linked?.meta&&Number(linked.meta.changes)===0)throw new Error("招待DMを招待レコードに紐付けできませんでした");
   }catch(error){
    console.error("[group-invite] DM delivery failed",{stage,groupId,inviteId,error:String(error?.message||error)});
    return bad("招待DMを保存できませんでした。未配達の招待は再送できます。",503);
   }

   invited.push(target);
   try{
    await notify(env,target,u.id,"dm",u.name+"さんから「"+String(group.title||"グループ")+"」への招待がDMで届きました",{conversationId,group:true,groupId,groupInviteId:inviteId,handle:u.handle});
   }catch(error){
    console.error("[group-invite] notification failed after DM delivery",{groupId,inviteId,error:String(error?.message||error)});
   }
   try{
    await broadcast(env,target,{type:"message",conversationId,message:{id:messageId,text:note,ts:now(),senderId:u.id,name:u.name,handle:u.handle,avatar:u.avatar||"",groupInvite:{id:inviteId,groupId,groupName:String(group.title||"グループ"),groupAvatar:String(group.avatar_url||""),inviterId:u.id,inviterName:u.name,message:note,status:"pending"}}});
    await broadcast(env,target,{type:"group_invite",inviteId,groupId,conversationId});
   }catch(error){
    console.error("[group-invite] realtime broadcast failed after DM delivery",{groupId,inviteId,error:String(error?.message||error)});
   }
  }
  return json({ok:true,invited,alreadyMember,alreadyInvited,notFollowing},201);
 }
 if(p==="/group-invites"&&m==="GET"){
  const rows=await all(stmt(env.DB_GROUP,"SELECT i.id,i.group_id,i.inviter_id,i.created_at,g.title AS group_name,g.avatar_url FROM group_invites i JOIN group_conversations g ON g.id=i.group_id WHERE i.invitee_id=? AND i.status='pending' ORDER BY i.created_at DESC LIMIT 50",u.id));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.inviter_id));
  return json({items:rows.map(row=>{const profile=profiles.get(String(row.inviter_id)),person=profile?profileFromRow(profile):null;return{id:row.id,groupId:row.group_id,groupName:row.group_name,groupAvatar:row.avatar_url||"",inviterId:row.inviter_id,inviterName:person?.name||"ユーザー",inviterHandle:person?.handle||"",inviterAvatar:person?.avatar||"",createdAt:row.created_at};})});
 }
 x=p.match(/^\/group-invites\/([^/]+)$/);
 if(x&&m==="POST"){
  const invite=env.DB_DM
   ?await first(stmt(env.DB_GROUP,"SELECT i.id,i.group_id,i.inviter_id,i.invitee_id,i.status,i.conversation_id,g.title AS group_name FROM group_invites i JOIN group_conversations g ON g.id=i.group_id WHERE i.id=? AND i.invitee_id=?",x[1],u.id))
   :await first(stmt(env.DB_GROUP,"SELECT id,group_id,status FROM group_invites WHERE id=? AND invitee_id=?",x[1],u.id));
  if(!invite||invite.status!=="pending")return bad("この招待は見つからないか、すでに処理されています",404);
  const b=await body(request),action=String(b.action||"");
  if(!["accept","decline"].includes(action))return bad("招待への操作が正しくありません");
  const ts=now(),nextStatus=action==="accept"?"accepted":"declined";
  if(env.DB_DM){
   const changed=await first(stmt(env.DB_GROUP,"UPDATE group_invites SET status=?,responded_at=? WHERE id=? AND invitee_id=? AND status='pending' RETURNING id",nextStatus,ts,x[1],u.id));
   if(!changed)return bad("この招待はすでに処理されています",409);
  }else{
   await run(stmt(env.DB_GROUP,"UPDATE group_invites SET status=?,responded_at=? WHERE id=? AND invitee_id=? AND status='pending'",nextStatus,ts,x[1],u.id));
  }
  if(action==="accept"){
   await run(stmt(env.DB_GROUP,"INSERT INTO group_members(group_id,user_id,role,joined_at,left_at) VALUES(?,?, 'member',?,NULL) ON CONFLICT(group_id,user_id) DO UPDATE SET role='member',joined_at=excluded.joined_at,left_at=NULL",invite.group_id,u.id,ts));
   await appendGroupSystemEvent(env,invite.group_id,u.id,{type:"member_joined",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがグループに参加しました"});
  }else{
   const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",invite.group_id));
   for(const row of recipients)await broadcast(env,row.user_id,{type:"group_membership",groupId:invite.group_id});
  }
  if(env.DB_DM&&invite.conversation_id){
   const responseId=id(),responseText=action==="accept"?"「"+String(invite.group_name||"グループ")+"」への招待を承認しました。":"「"+String(invite.group_name||"グループ")+"」への招待を辞退しました。";
   const groupInviteResponse={id:invite.id,groupId:invite.group_id,groupName:String(invite.group_name||"グループ"),action,status:nextStatus};
   await run(stmt(env.DB_DM,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",responseId,invite.conversation_id,u.id,responseText,"[]",null,JSON.stringify({groupInviteResponse}),ts));
   await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",ts,invite.conversation_id));
   await notify(env,invite.inviter_id,u.id,"dm",u.name+"さんが「"+String(invite.group_name||"グループ")+"」への招待を"+(action==="accept"?"承認しました":"辞退しました"),{conversationId:invite.conversation_id,group:true,groupId:invite.group_id,groupInviteId:invite.id,handle:u.handle});
   await broadcast(env,invite.inviter_id,{type:"message",conversationId:invite.conversation_id,message:{id:responseId,text:responseText,ts,senderId:u.id,name:u.name,handle:u.handle,avatar:u.avatar||"",groupInviteResponse}});
  }
  return json({ok:true,accepted:action==="accept",status:nextStatus,groupId:invite.group_id});
 }
 x=p.match(/^\/community-invites\/([^/]+)$/);
 if(x&&m==="POST"){
  const invite=await first(stmt(env.DB_COMMUNITY,"SELECT i.id,i.community_id,i.inviter_id,i.invitee_id,i.status,i.conversation_id,c.name AS community_name FROM community_member_invites i JOIN communities c ON c.id=i.community_id WHERE i.id=? AND i.invitee_id=?",x[1],u.id));
  if(!invite||invite.status!=="pending")return bad("この招待は見つからないか、すでに処理されています",404);
  const b=await body(request),action=String(b.action||"");
  if(!["accept","decline"].includes(action))return bad("招待への操作が正しくありません");
  const ts=now();
  if(action==="accept"){
   if(await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_bans WHERE community_id=? AND user_id=?",invite.community_id,u.id)))return bad("このコミュニティには参加できません",403);
   const currentMember=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",invite.community_id,u.id));
   const defaultRole=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND is_default=1",invite.community_id));
   const changed=await first(stmt(env.DB_COMMUNITY,"UPDATE community_member_invites SET status='accepted',responded_at=? WHERE id=? AND invitee_id=? AND status='pending' RETURNING id",ts,x[1],u.id));
   if(!changed)return bad("この招待はすでに処理されています",409);
   if(!currentMember){
    await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_members(community_id,user_id,role_id,joined_at) VALUES(?,?,?,?)",invite.community_id,u.id,defaultRole?.id||null,ts));
    await appendCommunitySystemEvent(env,invite.community_id,u.id,{type:"member_joined",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがコミュニティに参加しました"});
    await appendCommunityWelcomeMessage(env,invite.community_id,u.id);
   }
  }else{
   const changed=await first(stmt(env.DB_COMMUNITY,"UPDATE community_member_invites SET status='declined',responded_at=? WHERE id=? AND invitee_id=? AND status='pending' RETURNING id",ts,x[1],u.id));
   if(!changed)return bad("この招待はすでに処理されています",409);
  }
  const nextStatus=action==="accept"?"accepted":"declined",responseId=id(),responseText=action==="accept"?"「"+String(invite.community_name||"コミュニティ")+"」への招待を承認しました。":"「"+String(invite.community_name||"コミュニティ")+"」への招待を辞退しました。";
  if(env.DB_DM&&invite.conversation_id){
   const communityInviteResponse={id:invite.id,communityId:invite.community_id,communityName:String(invite.community_name||"コミュニティ"),action,status:nextStatus};
   await run(stmt(env.DB_DM,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",responseId,invite.conversation_id,u.id,responseText,"[]",null,JSON.stringify({communityInviteResponse}),ts));
   await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",ts,invite.conversation_id));
   await notify(env,invite.inviter_id,u.id,"dm",u.name+"さんが「"+String(invite.community_name||"コミュニティ")+"」への招待を"+(action==="accept"?"承認しました":"辞退しました"),{conversationId:invite.conversation_id,community:true,communityId:invite.community_id,communityInviteId:invite.id,handle:u.handle});
   await broadcast(env,invite.inviter_id,{type:"message",conversationId:invite.conversation_id,message:{id:responseId,text:responseText,ts,senderId:u.id,name:u.name,handle:u.handle,avatar:u.avatar||"",communityInviteResponse}});
  }
  return json({ok:true,accepted:action==="accept",status:nextStatus,communityId:invite.community_id});
 }
 x=p.match(/^\/groups\/([^/]+)$/);
 if(x&&m==="PATCH"){
  const b=await body(request),member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
  if(!member)return bad("グループに参加していません",403);
  const current=await first(stmt(env.DB_GROUP,"SELECT title,avatar_url,settings_json FROM group_conversations WHERE id=?",x[1]));
  if(!current)return bad("グループが見つかりません",404);
  const title=b.name!==undefined?String(b.name||"").trim().slice(0,40):current.title;
  if(!title)return bad("グループ名を入力してください");
  let avatar=current.avatar_url||"";
  if(b.avatarUrl!==undefined){
   const value=String(b.avatarUrl||"").trim().slice(0,1000);
   if(value){try{const parsed=new URL(value);if(parsed.protocol!=="https:")return bad("グループ画像はHTTPS URLを指定してください");}catch{return bad("グループ画像URLが正しくありません");}}
   avatar=value;
  }
  let settings={};try{settings=JSON.parse(current.settings_json||"{}")}catch{}
  if(b.description!==undefined)settings.description=String(b.description||"").trim().slice(0,160);
  const oldTitle=String(current.title||""),oldAvatar=String(current.avatar_url||"");
  await run(stmt(env.DB_GROUP,"UPDATE group_conversations SET title=?,avatar_url=?,settings_json=?,updated_at=? WHERE id=?",title,avatar,JSON.stringify(settings),now(),x[1]));
  if(title!==oldTitle)await appendGroupSystemEvent(env,x[1],u.id,{type:"group_renamed",actorName:u.name,oldName:oldTitle,newName:title,text:u.name+"さんがグループ名を「"+oldTitle+"」から「"+title+"」に変更しました"});
  if(avatar!==oldAvatar)await appendGroupSystemEvent(env,x[1],u.id,{type:"group_avatar_changed",actorName:u.name,text:u.name+"さんがグループ画像を変更しました"});
  if(title===oldTitle&&avatar===oldAvatar){const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",x[1]));for(const row of recipients)await broadcast(env,row.user_id,{type:"group_membership",groupId:x[1]});}
  return json({ok:true,id:x[1],name:title,avatar,description:String(settings.description||"")});
 }
 if(x&&m==="DELETE"){
  const groupId=x[1],member=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",groupId,u.id));
  if(!member)return bad("グループに参加していません",403);
  await run(stmt(env.DB_GROUP,"UPDATE group_members SET left_at=? WHERE group_id=? AND user_id=? AND left_at IS NULL",now(),groupId,u.id));
  await appendGroupSystemEvent(env,groupId,u.id,{type:"member_left",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがグループから退出しました"});
  await broadcast(env,u.id,{type:"group_membership",groupId});
  return json({ok:true});
 }
 if(p==="/conversations"&&m==="POST"){
  const b=await body(request),other=await resolveUserId(env,b.userId||b.handle||"",u._accessToken);
  if(!other)return bad("相手ユーザーが見つかりません");
  if(other===u.id)return bad("自分自身とのDMは作成できません");
  const otherProfileRow=await getSupabaseProfile(env,u._accessToken,other);
  if(!otherProfileRow)return bad("相手ユーザーのプロフィールが見つかりません",404);
  const otherProfile=profileFromRow(otherProfileRow);
  const existing=await first(stmt(env.DB_DM,"SELECT c.id FROM direct_conversations c JOIN direct_participants me ON me.conversation_id=c.id JOIN direct_participants peer ON peer.conversation_id=c.id WHERE me.user_id=? AND peer.user_id=? AND c.kind='direct' ORDER BY c.updated_at DESC,c.created_at DESC LIMIT 1",u.id,other));
  if(existing)return json({id:existing.id,name:otherProfile.name,handle:otherProfile.handle,avatar:otherProfile.avatar,group:false,existing:true},200);
  const cid=id(),ts=now();
  await run(stmt(env.DB_DM,"INSERT INTO direct_conversations(id,kind,title,created_by,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",cid,"direct",null,u.id,ts,ts,"{}"));
  await run(stmt(env.DB_DM,"INSERT INTO direct_participants(conversation_id,user_id,joined_at) VALUES(?,?,?),(?,?,?)",cid,u.id,ts,cid,other,ts));
  return json({id:cid,name:otherProfile.name,handle:otherProfile.handle,avatar:otherProfile.avatar,group:false},201);
 }
 x=p.match(/^\/conversations\/([^/]+)\/messages$/);
 if(x&&m==="GET"){
  const direct=await first(stmt(env.DB_DM,"SELECT 1 FROM direct_participants WHERE conversation_id=? AND user_id=?",x[1],u.id));
  const limit=Math.min(60,Math.max(1,Number(url.searchParams.get("limit")||40)));
  const before=String(url.searchParams.get("before")||"");
  const beforeId=String(url.searchParams.get("beforeId")||"");
  const after=String(url.searchParams.get("after")||"");
  const afterId=String(url.searchParams.get("afterId")||"");
  let rows,db,table,receiptTable;
  if(direct){db=env.DB_DM;table="direct_messages";receiptTable="direct_read_receipts";}
  else{
   const group=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
   if(!group)return bad("会話に参加していません",403);
   db=env.DB_GROUP;table="group_messages";receiptTable="group_read_receipts";
  }
  const pinnedSelect=direct?"0 AS pinned":"EXISTS(SELECT 1 FROM group_pins gp WHERE gp.group_id=m.group_id AND gp.message_id=m.id) AS pinned";
  const cursorFilter=after?"AND (m.created_at>? OR (m.created_at=? AND m.id>?)) ":before?"AND (m.created_at<? OR (m.created_at=? AND m.id<?)) ":"";
  const direction=after?"ASC":"DESC";
  const sql="SELECT m.*, "+pinnedSelect+",(SELECT MAX(rr.read_at) FROM "+receiptTable+" rr WHERE rr.message_id=m.id AND rr.user_id<>?) AS read_at FROM "+table+" m WHERE m."+(direct?"conversation_id":"group_id")+"=? AND m.deleted_at IS NULL "+cursorFilter+"ORDER BY m.created_at "+direction+",m.id "+direction+" LIMIT ?";
  rows=after?await all(stmt(db,sql,u.id,x[1],after,after,afterId,limit+1)):before?await all(stmt(db,sql,u.id,x[1],before,before,beforeId,limit+1)):await all(stmt(db,sql,u.id,x[1],limit+1));
  const hasMore=rows.length>limit,page=rows.slice(0,limit),last=page[page.length-1];
  const next=hasMore&&last?(after?{after:last.created_at,afterId:last.id}:before?{before:last.created_at,beforeId:last.id}:null):null;
  if(!after)page.reverse();
  const profiles=await getSupabaseProfiles(env,u._accessToken,page.map(row=>row.sender_id));
  let readByMap=new Map(),readTotalMembers=[];
  if(!direct&&page.length){
   readTotalMembers=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL",x[1]));
   const marks=page.map(()=>"?").join(",");
   const receipts=await all(stmt(env.DB_GROUP,"SELECT rr.message_id,rr.user_id,rr.read_at FROM group_read_receipts rr JOIN group_members gm ON gm.group_id=? AND gm.user_id=rr.user_id AND gm.left_at IS NULL WHERE rr.message_id IN ("+marks+")",x[1],...page.map(row=>row.id)));
   const readerProfiles=await getSupabaseProfiles(env,u._accessToken,receipts.map(row=>row.user_id));
   for(const receipt of receipts){
    const profile=readerProfiles.get(String(receipt.user_id)),person=profile?profileFromRow(profile):null;
    if(!readByMap.has(String(receipt.message_id)))readByMap.set(String(receipt.message_id),[]);
    readByMap.get(String(receipt.message_id)).push({id:receipt.user_id,name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",readAt:receipt.read_at});
   }
  }
  const inviteIds=[...new Set(page.flatMap(row=>{try{const inviteId=JSON.parse(row.payload||"{}").groupInvite?.id;return inviteId?[String(inviteId)]:[]}catch{return[]}}))];
  const inviteStatuses=new Map();
  if(inviteIds.length){
   const marks=inviteIds.map(()=>"?").join(",");
   const statuses=await all(stmt(env.DB_GROUP,"SELECT id,status FROM group_invites WHERE id IN ("+marks+")",...inviteIds));
   for(const status of statuses)inviteStatuses.set(String(status.id),String(status.status||"pending"));
  }
  const communityInviteIds=[...new Set(page.flatMap(row=>{try{const inviteId=JSON.parse(row.payload||"{}").communityInvite?.id;return inviteId?[String(inviteId)]:[]}catch{return[]}}))];
  const communityInviteStatuses=new Map();
  if(communityInviteIds.length){
   const marks=communityInviteIds.map(()=>"?").join(",");
   const statuses=await all(stmt(env.DB_COMMUNITY,"SELECT id,status FROM community_member_invites WHERE id IN ("+marks+")",...communityInviteIds));
   for(const status of statuses)communityInviteStatuses.set(String(status.id),String(status.status||"pending"));
  }
  const items=page.map(row=>{
   const extras=JSON.parse(row.payload||"{}");
   if(extras.sticker)extras.sticker=normalizeStoredSticker(extras.sticker);
   if(extras.groupInvite&&inviteStatuses.has(String(extras.groupInvite.id)))extras.groupInvite={...extras.groupInvite,status:inviteStatuses.get(String(extras.groupInvite.id))};
   if(extras.communityInvite&&communityInviteStatuses.has(String(extras.communityInvite.id)))extras.communityInvite={...extras.communityInvite,status:communityInviteStatuses.get(String(extras.communityInvite.id))};
   const profileRow=profiles.get(String(row.sender_id)),person=profileRow?profileFromRow(profileRow):null;
   const readBy=readByMap.get(String(row.id))||[];
   const readTotal=direct?0:Math.max(0,readTotalMembers.filter(member=>String(member.user_id)!==String(row.sender_id)).length);
   const media=JSON.parse(row.media_json||"[]");return{...extras,id:row.id,uid:row.sender_id,mine:row.sender_id===u.id,name:person?.name||(row.sender_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||"",text:row.body,media,img:mediaUrl(media[0])||"",ts:row.created_at,edited:!!row.edited_at,readAt:row.read_at||null,readBy,readCount:readBy.length,readTotal,pinned:!!row.pinned,replyTo:row.reply_to||extras.replyTo||null};
  });
  return json({items,next});
 }
 if(x&&m==="POST"){
  const b=await body(request),mid=clientMessageId(b.clientId),ts=now(),messageText=String(b.text||"").slice(0,5000),media=normalizeChatMedia(b),sticker=await normalizeSticker(env,b.sticker);
  const profileShare=b.profileShare&&typeof b.profileShare==="object"?{
   id:String(b.profileShare.id||"").slice(0,80),
   name:String(b.profileShare.name||"ユーザー").slice(0,80),
   handle:String(b.profileShare.handle||"").replace(/^@/,"").slice(0,80),
   avatar:String(b.profileShare.avatar||"").slice(0,1000),
   bio:String(b.profileShare.bio||"").slice(0,180)
  }:null;
  if(profileShare&&!profileShare.handle&&!profileShare.id)return bad("共有するプロフィールを確認できません",400);
  if(!messageText&&!media.length&&!sticker&&!profileShare)return bad("文章、メディア、スタンプ、またはプロフィールを追加してください",400);
  const direct=await first(stmt(env.DB_DM,"SELECT 1 FROM direct_participants WHERE conversation_id=? AND user_id=?",x[1],u.id));
  if(direct){
   const existing=await first(stmt(env.DB_DM,"SELECT id,sender_id,body,media_json,payload,created_at FROM direct_messages WHERE id=? AND conversation_id=?",mid,x[1]));
   if(existing){if(String(existing.sender_id)!==String(u.id))return bad("メッセージIDが既に使用されています",409);let prior={},priorMedia=[];try{prior=JSON.parse(existing.payload||"{}")}catch{}try{priorMedia=JSON.parse(existing.media_json||"[]")}catch{}return json({id:existing.id,mine:true,name:u.name,text:existing.body||"",img:mediaUrl(priorMedia[0])||"",media:priorMedia,ts:existing.created_at,replyTo:prior.replyTo||null,storyReply:prior.storyReply||null,forwardedFrom:prior.forwardedFrom||null,sticker:normalizeStoredSticker(prior.sticker),profileShare:prior.profileShare||null});}
   await run(stmt(env.DB_DM,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",mid,x[1],u.id,messageText,JSON.stringify(media),b.replyTo?.id||null,JSON.stringify({replyTo:b.replyTo||null,storyReply:b.storyReply||null,forwardedFrom:b.forwardedFrom||null,sticker:sticker,profileShare}),ts));
   await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",ts,x[1]));
   const recipients=await all(stmt(env.DB_DM,"SELECT user_id FROM direct_participants WHERE conversation_id=? AND user_id<>?",x[1],u.id));
   for(const recipient of recipients){
    await notify(env,recipient.user_id,u.id,"dm",u.name+"さんからメッセージが届きました",{conversationId:x[1],handle:u.handle});
    await broadcast(env,recipient.user_id,{type:"message",conversationId:x[1],message:{id:mid,text:messageText,img:mediaUrl(media[0])||"",media,ts,...realtimeSenderFields(u),replyTo:b.replyTo||null,storyReply:b.storyReply||null,forwardedFrom:b.forwardedFrom||null,sticker:sticker,profileShare}});
   }
   await notifyMentions(env,u,messageText,{conversationId:x[1],messageId:mid,direct:true},[],recipients.map(recipient=>recipient.user_id));
  }else{
   const group=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id));
   if(!group)return bad("会話に参加していません",403);
   const existing=await first(stmt(env.DB_GROUP,"SELECT id,sender_id,body,media_json,payload,created_at FROM group_messages WHERE id=? AND group_id=?",mid,x[1]));
   if(existing){if(String(existing.sender_id)!==String(u.id))return bad("メッセージIDが既に使用されています",409);let prior={},priorMedia=[];try{prior=JSON.parse(existing.payload||"{}")}catch{}try{priorMedia=JSON.parse(existing.media_json||"[]")}catch{}return json({id:existing.id,mine:true,name:u.name,text:existing.body||"",img:mediaUrl(priorMedia[0])||"",media:priorMedia,ts:existing.created_at,replyTo:prior.replyTo||null,storyReply:prior.storyReply||null,forwardedFrom:prior.forwardedFrom||null,sticker:normalizeStoredSticker(prior.sticker),profileShare:prior.profileShare||null});}
   await run(stmt(env.DB_GROUP,"INSERT INTO group_messages(id,group_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",mid,x[1],u.id,messageText,JSON.stringify(media),b.replyTo?.id||null,JSON.stringify({replyTo:b.replyTo||null,storyReply:b.storyReply||null,forwardedFrom:b.forwardedFrom||null,sticker:sticker,profileShare}),ts));
   await run(stmt(env.DB_GROUP,"UPDATE group_conversations SET updated_at=? WHERE id=?",ts,x[1]));
   const recipients=await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND user_id<>? AND left_at IS NULL",x[1],u.id));
   const notificationRecipientIds=[];
   for(const recipient of recipients){
    const mute=await first(stmt(env.DB_GROUP,"SELECT muted FROM group_member_settings WHERE group_id=? AND user_id=?",x[1],recipient.user_id));
    if(Number(mute?.muted)!==1){notificationRecipientIds.push(String(recipient.user_id));await notify(env,recipient.user_id,u.id,"dm",u.name+"さんからグループメッセージが届きました",{conversationId:x[1],group:true,handle:u.handle})}
    await broadcast(env,recipient.user_id,{type:"message",conversationId:x[1],group:true,message:{id:mid,text:messageText,img:mediaUrl(media[0])||"",media,ts,...realtimeSenderFields(u),replyTo:b.replyTo||null,storyReply:b.storyReply||null,forwardedFrom:b.forwardedFrom||null,sticker:sticker,profileShare}});
   }
   if(b.replyTo&&b.replyTo.id){
    const parent=await first(stmt(env.DB_GROUP,"SELECT sender_id,body FROM group_messages WHERE id=? AND group_id=? AND deleted_at IS NULL",String(b.replyTo.id),x[1]));
    if(parent&&notificationRecipientIds.includes(String(parent.sender_id)))await notify(env,parent.sender_id,u.id,"reply",u.name+"さんがあなたのメッセージに返信しました",{conversationId:x[1],group:true,messageId:mid,replyTo:String(b.replyTo.id),snippet:messageText.slice(0,180)});
   }
   await notifyMentions(env,u,messageText,{conversationId:x[1],group:true,messageId:mid},[],notificationRecipientIds);
  }
  return json({id:mid,mine:true,name:u.name,text:messageText,img:mediaUrl(media[0])||"",media,ts,replyTo:b.replyTo||null,storyReply:b.storyReply||null,forwardedFrom:b.forwardedFrom||null,sticker,profileShare},201);
 }
 x=p.match(/^\/conversations\/([^/]+)\/messages\/([^/]+)$/);
 if(x&&m==="PATCH"){const b=await body(request),direct=await first(stmt(env.DB_DM,"SELECT sender_id FROM direct_messages WHERE id=? AND conversation_id=?",x[2],x[1]));if(direct){if(direct.sender_id!==u.id)return bad("自分のメッセージだけ編集できます",403);await run(stmt(env.DB_DM,"UPDATE direct_messages SET body=?,edited_at=? WHERE id=?",String(b.text||"").slice(0,5000),now(),x[2]));return json({ok:true});}const group=await first(stmt(env.DB_GROUP,"SELECT sender_id FROM group_messages WHERE id=? AND group_id=?",x[2],x[1]));if(!group)return bad("メッセージが見つかりません",404);if(group.sender_id!==u.id)return bad("自分のメッセージだけ編集できます",403);await run(stmt(env.DB_GROUP,"UPDATE group_messages SET body=?,edited_at=? WHERE id=?",String(b.text||"").slice(0,5000),now(),x[2]));return json({ok:true});}
 if(x&&m==="DELETE"){const direct=await first(stmt(env.DB_DM,"SELECT sender_id FROM direct_messages WHERE id=? AND conversation_id=?",x[2],x[1]));if(direct){if(direct.sender_id!==u.id)return bad("自分のメッセージだけ削除できます",403);await run(stmt(env.DB_DM,"UPDATE direct_messages SET deleted_at=? WHERE id=?",now(),x[2]));return json({ok:true});}const group=await first(stmt(env.DB_GROUP,"SELECT sender_id FROM group_messages WHERE id=? AND group_id=?",x[2],x[1]));if(!group)return bad("メッセージが見つかりません",404);if(group.sender_id!==u.id)return bad("自分のメッセージだけ削除できます",403);await run(stmt(env.DB_GROUP,"UPDATE group_messages SET deleted_at=? WHERE id=?",now(),x[2]));return json({ok:true});}
 x=p.match(/^\/conversations\/([^/]+)\/messages\/([^/]+)\/reactions$/);
 if(x&&m==="PUT"){
  const b=await body(request),emoji=String(b.emoji||"❤️");
  const direct=await first(stmt(env.DB_DM,"SELECT sender_id FROM direct_messages WHERE id=? AND conversation_id=?",x[2],x[1]));
  if(direct){
   const existing=await first(stmt(env.DB_DM,"SELECT 1 FROM direct_reactions WHERE message_id=? AND user_id=? AND reaction=?",x[2],u.id,emoji));
   await run(stmt(env.DB_DM,"INSERT INTO direct_reactions(message_id,user_id,reaction,created_at) VALUES(?,?,?,?) ON CONFLICT(message_id,user_id,reaction) DO NOTHING",x[2],u.id,emoji,now()));
   if(!existing&&direct.sender_id!==u.id)await notify(env,direct.sender_id,u.id,"like",u.name+"さんがあなたのメッセージにリアクションしました",{conversationId:x[1],messageId:x[2],emoji});
   return json({ok:true});
  }
  const group=await first(stmt(env.DB_GROUP,"SELECT sender_id FROM group_messages WHERE id=? AND group_id=?",x[2],x[1]));
  if(!group)return bad("メッセージが見つかりません",404);
  const existing=await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_reactions WHERE message_id=? AND user_id=? AND reaction=?",x[2],u.id,emoji));
  await run(stmt(env.DB_GROUP,"INSERT INTO group_reactions(message_id,user_id,reaction,created_at) VALUES(?,?,?,?) ON CONFLICT(message_id,user_id,reaction) DO NOTHING",x[2],u.id,emoji,now()));
  if(!existing&&group.sender_id!==u.id){
   const setting=await first(stmt(env.DB_GROUP,"SELECT muted FROM group_member_settings WHERE group_id=? AND user_id=?",x[1],group.sender_id));
   if(Number(setting?.muted)!==1)await notify(env,group.sender_id,u.id,"like",u.name+"さんがあなたのメッセージにリアクションしました",{conversationId:x[1],group:true,messageId:x[2],emoji});
  }
  return json({ok:true});
 }
 x=p.match(/^\/conversations\/([^/]+)\/read$/);
 if(x&&m==="POST"){
  const conversationId=String(x[1]||""),ts=now();
  const direct=env.DB_DM?await first(stmt(env.DB_DM,"SELECT 1 FROM direct_participants WHERE conversation_id=? AND user_id=?",conversationId,u.id)):null;
  if(direct){
   const pending=await all(stmt(env.DB_DM,
    "SELECT m.id FROM direct_messages m WHERE m.conversation_id=? AND m.sender_id<>? AND m.created_at<=? AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM direct_read_receipts rr WHERE rr.message_id=m.id AND rr.user_id=?) ORDER BY m.created_at ASC,m.id ASC",
    conversationId,u.id,ts,u.id
   ));
   await env.DB_DM.batch([
    stmt(env.DB_DM,"UPDATE direct_participants SET last_read_at=? WHERE conversation_id=? AND user_id=?",ts,conversationId,u.id),
    stmt(env.DB_DM,"INSERT OR IGNORE INTO direct_read_receipts(message_id,user_id,read_at) SELECT id,?,? FROM direct_messages WHERE conversation_id=? AND sender_id<>? AND created_at<=? AND deleted_at IS NULL",u.id,ts,conversationId,u.id,ts)
   ]);
   const recipients=pending.length?await all(stmt(env.DB_DM,"SELECT user_id FROM direct_participants WHERE conversation_id=? AND user_id<>?",conversationId,u.id)):[];
   const reader={id:String(u.id),name:String(u.name||"ユーザー"),handle:String(u.handle||""),avatar:String(u.avatar||""),readAt:ts};
   const messageIds=pending.map(row=>String(row.id));
   for(let offset=0;offset<messageIds.length;offset+=200){
    const event={type:"read_receipt",conversationId,group:false,readerId:String(u.id),reader,readAt:ts,messageIds:messageIds.slice(offset,offset+200)};
    await Promise.all(recipients.map(row=>broadcast(env,String(row.user_id),event)));
   }
   return json({ok:true,updated:messageIds.length,readAt:ts});
  }
  const groupMember=env.DB_GROUP?await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",conversationId,u.id)):null;
  if(!groupMember)return bad("会話に参加していません",403);
  const pending=await all(stmt(env.DB_GROUP,
   "SELECT m.id FROM group_messages m WHERE m.group_id=? AND m.sender_id<>? AND m.created_at<=? AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM group_read_receipts rr WHERE rr.message_id=m.id AND rr.user_id=?) ORDER BY m.created_at ASC,m.id ASC",
   conversationId,u.id,ts,u.id
  ));
  await env.DB_GROUP.batch([
   stmt(env.DB_GROUP,"UPDATE group_members SET last_read_at=? WHERE group_id=? AND user_id=? AND left_at IS NULL",ts,conversationId,u.id),
   stmt(env.DB_GROUP,"INSERT OR IGNORE INTO group_read_receipts(message_id,user_id,read_at) SELECT id,?,? FROM group_messages WHERE group_id=? AND sender_id<>? AND created_at<=? AND deleted_at IS NULL",u.id,ts,conversationId,u.id,ts)
  ]);
  const recipients=pending.length?await all(stmt(env.DB_GROUP,"SELECT user_id FROM group_members WHERE group_id=? AND left_at IS NULL AND user_id<>?",conversationId,u.id)):[];
  const reader={id:String(u.id),name:String(u.name||"ユーザー"),handle:String(u.handle||""),avatar:String(u.avatar||""),readAt:ts};
  const messageIds=pending.map(row=>String(row.id));
  for(let offset=0;offset<messageIds.length;offset+=200){
   const event={type:"read_receipt",conversationId,group:true,readerId:String(u.id),reader,readAt:ts,messageIds:messageIds.slice(offset,offset+200)};
   await Promise.all(recipients.map(row=>broadcast(env,String(row.user_id),event)));
  }
  return json({ok:true,updated:messageIds.length,readAt:ts});
 }
 x=p.match(/^\/conversations\/([^/]+)\/notifications\/read$/);
 if(x&&m==="POST"){
  const direct=env.DB_DM?await first(stmt(env.DB_DM,"SELECT 1 FROM direct_participants WHERE conversation_id=? AND user_id=?",x[1],u.id)):null;
  const group=env.DB_GROUP?await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",x[1],u.id)):null;
  if(!direct&&!group)return bad("会話に参加していません",403);
  if(!env.DB_SOCIAL)return bad("通知データベースに接続できません",503);
  const updatedNotifications=await all(stmt(env.DB_SOCIAL,"UPDATE notifications SET read_at=? WHERE user_id=? AND kind='dm' AND read_at IS NULL AND json_valid(payload)=1 AND json_extract(payload,'$.conversationId')=? RETURNING id",now(),u.id,x[1]));
  await syncKuroLabNotificationReads(env,u.id,updatedNotifications.map(row=>row.id));
  return json({ok:true,updated:updatedNotifications.length});
 }
 if(p==="/groups"&&m==="POST"){
  const b=await body(request),gid=id(),ts=now(),title=String(b.name||"グループ").trim().slice(0,40)||"グループ",avatar=String(b.avatarUrl||"").trim().slice(0,1000);
  if(avatar){try{if(new URL(avatar).protocol!=="https:")return bad("グループ画像はHTTPS URLを指定してください");}catch{return bad("グループ画像URLが正しくありません");}}
  await run(stmt(env.DB_GROUP,"INSERT INTO group_conversations(id,title,created_by,avatar_url,created_at,updated_at) VALUES(?,?,?,?,?,?)",gid,title,u.id,avatar,ts,ts));
  await run(stmt(env.DB_GROUP,"INSERT INTO group_members(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",gid,u.id,"member",ts));
  for(const member of (b.userIds||[]).map(String).filter(v=>v!==u.id).slice(0,99))await run(stmt(env.DB_GROUP,"INSERT OR IGNORE INTO group_members(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",gid,member,"member",ts));
  await appendGroupSystemEvent(env,gid,u.id,{type:"group_created",actorName:u.name,text:u.name+"さんがグループを作成しました"});
  return json({id:gid,name:title,avatar,group:true},201);
 }
 if(p==="/communities"&&m==="GET"){
  await ensureOfficialCommunity(env,u._accessToken,u.id);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT c.*,m.role_id AS role_id,r.name AS role,r.permissions_json AS role_permissions_json,(SELECT COUNT(*) FROM community_members cm2 WHERE cm2.community_id=c.id) AS member_count FROM communities c JOIN community_members m ON m.community_id=c.id LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.user_id=? ORDER BY c.created_at DESC",u.id));
  const optedOut=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_opt_outs WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id));
  const items=rows.map(r=>{let permissions={};try{permissions=JSON.parse(r.role_permissions_json||"{}")}catch{}const settings=parseCommunitySettings(r.settings_json);return{id:r.id,name:r.name,desc:r.description,invite:r.invite_code,role:r.role||"member",roleId:r.role_id||null,permissions:permissions&&typeof permissions==="object"&&!Array.isArray(permissions)?permissions:{},iconImage:cleanPublicUrl(settings.iconImage),members:Number(r.member_count||0),official:String(r.id)===OFFICIAL_COMMUNITY_ID,icon:String(r.id)===OFFICIAL_COMMUNITY_ID?"K":undefined,joinApproval:settings.joinApproval===true,welcomeMessage:String(settings.welcomeMessage||"")}});
  const available=optedOut?[{id:OFFICIAL_COMMUNITY_ID,name:"KURO SNS 公式コミュニティ",desc:"KURO SNSの公式コミュニティです。お知らせや交流に利用できます。",official:true}]:[];
  return json({items,available});
 }
 if(p==="/communities"&&m==="POST"){
  const b=await body(request),cid=id(),ts=now(),invite="KURO-"+crypto.randomUUID().slice(0,8).toUpperCase(),chid=id(),roleIds={};
  const initialSettings={iconImage:"",joinApproval:b.joinApproval===true,welcomeMessage:String(b.welcomeMessage||"").trim().slice(0,500)};if(b.iconImage){const icon=cleanPublicUrl(String(b.iconImage));if(!icon)return bad("コミュニティアイコンのURLが正しくありません",400);initialSettings.iconImage=icon;}
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO communities(id,name,description,owner_id,invite_code,settings_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",cid,String(b.name||"新しいコミュニティ").slice(0,60),String(b.desc||"").slice(0,500),u.id,invite,JSON.stringify(initialSettings),ts,ts));
  const roles=[{name:"owner",color:"#635BFF",permissions:{all:true},position:100,isDefault:0},{name:"admin",color:"#EF4444",permissions:{all:true,manageChannels:true,manageMembers:true,manageInvites:true,moderateMessages:true,sendMessages:true,attachFiles:true},position:80,isDefault:0},{name:"moderator",color:"#3B82F6",permissions:{manageChannels:true,manageMembers:true,moderateMessages:true,sendMessages:true,attachFiles:true},position:40,isDefault:0},{name:"member",color:"#777777",permissions:{sendMessages:true,attachFiles:true},position:0,isDefault:1}];
  for(const role of roles){const roleId=id();roleIds[role.name]=roleId;await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_roles(id,community_id,name,color,permissions_json,position,is_default) VALUES(?,?,?,?,?,?,?)",roleId,cid,role.name,role.color,JSON.stringify(role.permissions),role.position,role.isDefault));}
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_members(community_id,user_id,role_id,joined_at) VALUES(?,?,?,?)",cid,u.id,roleIds.owner,ts));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_channels(id,community_id,name,position,created_at) VALUES(?,?,?,?,?)",chid,cid,"雑談",0,ts));
  await appendCommunitySystemEvent(env,cid,u.id,{type:"community_created",actorName:u.name,text:u.name+"さんがコミュニティを作成しました"});
  return json({id:cid,name:b.name,desc:b.desc||"",role:"owner",roleId:roleIds.owner,members:1,invite,iconImage:initialSettings.iconImage,joinApproval:initialSettings.joinApproval,welcomeMessage:initialSettings.welcomeMessage},201);
 }
 if(p==="/communities/official/join"&&m==="POST"){
  const adminId=await ensureOfficialCommunity(env,u._accessToken,u.id);
  if(await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_bans WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id)))return bad("このコミュニティには参加できません",403);
  await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_opt_outs WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id));
  const alreadyMember=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id));
  const roleId=String(u.id)===adminId?OFFICIAL_COMMUNITY_ADMIN_ROLE_ID:OFFICIAL_COMMUNITY_MEMBER_ROLE_ID;
  await run(stmt(env.DB_COMMUNITY,"INSERT OR IGNORE INTO community_members(community_id,user_id,role_id,joined_at) VALUES(?,?,?,?)",OFFICIAL_COMMUNITY_ID,u.id,roleId,now()));
  if(String(u.id)===adminId)await run(stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ADMIN_ROLE_ID,OFFICIAL_COMMUNITY_ID,u.id));
  if(!alreadyMember)await appendCommunitySystemEvent(env,OFFICIAL_COMMUNITY_ID,u.id,{type:"member_joined",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがコミュニティに参加しました"});
  return json({id:OFFICIAL_COMMUNITY_ID,name:"KURO SNS 公式コミュニティ",desc:"KURO SNSの公式コミュニティです。お知らせや交流に利用できます。",role:String(u.id)===adminId?"admin":"member",official:true},201);
 }
 if(p==="/communities/join"&&m==="POST"){
  const b=await body(request),code=String(b.code||"").trim().toUpperCase(),community=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM communities WHERE invite_code=?",code));
  if(!community)return bad("招待コードが見つかりません",404);
  if(await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_bans WHERE community_id=? AND user_id=?",community.id,u.id)))return bad("このコミュニティには参加できません",403);
  const exists=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",community.id,u.id));
  if(exists)return bad("すでに参加しています",409);
  let communitySettings={};try{communitySettings=JSON.parse(community.settings_json||"{}")}catch{}
  if(communitySettings.joinApproval===true&&String(community.id)!==OFFICIAL_COMMUNITY_ID){
   const pending=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_join_requests WHERE community_id=? AND user_id=? AND status='pending'",community.id,u.id));
   if(pending)return json({pendingApproval:true,requestId:pending.id,communityId:community.id,name:community.name},202);
   const requestId=id(),ts=now();
   await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_join_requests(id,community_id,user_id,status,created_at) VALUES(?,?,?,'pending',?)",requestId,community.id,u.id,ts));
   const administrators=await all(stmt(env.DB_COMMUNITY,"SELECT m.user_id FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND (m.user_id=? OR r.name IN ('owner','admin'))",community.id,community.owner_id));
   for(const administrator of administrators){
    if(String(administrator.user_id)===String(u.id))continue;
    await notify(env,administrator.user_id,u.id,"community",u.name+"さんから「"+community.name+"」への参加申請が届きました",{communityId:community.id,joinRequestId:requestId});
   }
   return json({pendingApproval:true,requestId,communityId:community.id,name:community.name},202);
  }
  const adminId=String(community.id)===OFFICIAL_COMMUNITY_ID?await resolveOfficialCommunityAdminId(env,u._accessToken):"";
  const role=String(community.id)===OFFICIAL_COMMUNITY_ID
   ?{id:String(u.id)===adminId?OFFICIAL_COMMUNITY_ADMIN_ROLE_ID:OFFICIAL_COMMUNITY_MEMBER_ROLE_ID}
   :await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND is_default=1",community.id));
  if(String(community.id)===OFFICIAL_COMMUNITY_ID)await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_opt_outs WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_members(community_id,user_id,role_id,joined_at) VALUES(?,?,?,?)",community.id,u.id,role?.id||null,now()));
  await appendCommunitySystemEvent(env,community.id,u.id,{type:"member_joined",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがコミュニティに参加しました"});
  await appendCommunityWelcomeMessage(env,community.id,u.id);
  return json({id:community.id,name:community.name,desc:community.description,role:String(community.id)===OFFICIAL_COMMUNITY_ID&&String(u.id)===adminId?"admin":"member",official:String(community.id)===OFFICIAL_COMMUNITY_ID},201);
 }
 x=p.match(/^\/communities\/([^/]+)\/join-requests$/);
 if(x&&m==="GET"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.role))return bad("参加申請を確認する権限がありません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT id,user_id,created_at FROM community_join_requests WHERE community_id=? AND status='pending' ORDER BY created_at ASC",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.user_id));
  return json(rows.map(row=>{const profile=profiles.get(String(row.user_id)),person=profile?profileFromRow(profile):null;return{id:row.id,userId:row.user_id,name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",createdAt:row.created_at}}));
 }
 x=p.match(/^\/communities\/([^/]+)\/join-requests\/([^/]+)$/);
 if(x&&m==="POST"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.role))return bad("参加申請を処理する権限がありません",403);
  const b=await body(request),action=String(b.action||"");
  if(!["approve","reject"].includes(action))return bad("操作が正しくありません");
  const requestRow=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM community_join_requests WHERE id=? AND community_id=? AND status='pending'",x[2],x[1]));
  if(!requestRow)return bad("参加申請が見つからないか、処理済みです",404);
  if(action==="approve"&&await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_bans WHERE community_id=? AND user_id=?",x[1],requestRow.user_id)))return bad("このユーザーは参加できません",403);
  const ts=now();
  await run(stmt(env.DB_COMMUNITY,"UPDATE community_join_requests SET status=?,responded_at=?,reviewed_by=? WHERE id=?",action==="approve"?"approved":"rejected",ts,u.id,x[2]));
  if(action==="approve"){
   const role=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND is_default=1",x[1]));
   await run(stmt(env.DB_COMMUNITY,"INSERT OR IGNORE INTO community_members(community_id,user_id,role_id,joined_at) VALUES(?,?,?,?)",x[1],requestRow.user_id,role?.id||null,ts));
   await appendCommunitySystemEvent(env,x[1],u.id,{type:"member_joined",actorName:u.name,targetId:requestRow.user_id,targetName:"新しいメンバー",text:"新しいメンバーがコミュニティに参加しました"});
   await appendCommunityWelcomeMessage(env,x[1],requestRow.user_id);
  }
  await notify(env,requestRow.user_id,u.id,"community",action==="approve"?"コミュニティへの参加申請が承認されました":"コミュニティへの参加申請が却下されました",{communityId:x[1],joinRequestId:x[2],status:action});
  return json({ok:true,status:action==="approve"?"approved":"rejected"});
 }
 x=p.match(/^\/communities\/([^/]+)$/);
 if(x&&m==="PATCH"){
  const b=await body(request),member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!member||!["owner","admin"].includes(member.name))return bad("コミュニティ編集権限がありません",403);
  const current=await first(stmt(env.DB_COMMUNITY,"SELECT name,description,settings_json FROM communities WHERE id=?",x[1]));
  if(!current)return bad("コミュニティが見つかりません",404);
  const nextName=b.name?String(b.name).trim().slice(0,60):String(current.name||""),description=b.desc!=null?String(b.desc).slice(0,500):String(current.description||"");
  const settings=parseCommunitySettings(current.settings_json);
  if(Object.prototype.hasOwnProperty.call(b,"iconImage")){const raw=String(b.iconImage||"").trim(),icon=raw?cleanPublicUrl(raw):"";if(raw&&!icon)return bad("コミュニティアイコンのURLが正しくありません",400);settings.iconImage=icon;}
  if(b.joinApproval!==undefined)settings.joinApproval=b.joinApproval===true;
  if(b.welcomeMessage!==undefined)settings.welcomeMessage=String(b.welcomeMessage||"").trim().slice(0,500);
  await run(stmt(env.DB_COMMUNITY,"UPDATE communities SET name=?,description=?,settings_json=?,updated_at=? WHERE id=?",nextName,description,JSON.stringify(settings),now(),x[1]));
  if(nextName!==String(current.name||""))await appendCommunitySystemEvent(env,x[1],u.id,{type:"community_renamed",actorName:u.name,oldName:current.name,newName:nextName,text:u.name+"さんがコミュニティ名を「"+current.name+"」から「"+nextName+"」に変更しました"});
  return json({ok:true,iconImage:settings.iconImage||"",joinApproval:settings.joinApproval===true,welcomeMessage:String(settings.welcomeMessage||"")});
 }
  if(x&&m==="DELETE"){if(String(x[1])===OFFICIAL_COMMUNITY_ID)return bad("公式コミュニティは削除できません",403);const community=await first(stmt(env.DB_COMMUNITY,"SELECT owner_id FROM communities WHERE id=?",x[1]));if(!community)return bad("コミュニティが見つかりません",404);if(community.owner_id!==u.id)return bad("削除できるのはオーナーだけです",403);const channels=await all(stmt(env.DB_COMMUNITY,"SELECT id FROM community_channels WHERE community_id=?",x[1]));for(const channel of channels)await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_messages WHERE channel_id=?",channel.id));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_channels WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_members WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_roles WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_invites WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_member_invites WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_bans WHERE community_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM communities WHERE id=?",x[1]));return json({ok:true});}
 x=p.match(/^\/communities\/([^/]+)\/leave$/);
 if(x&&m==="POST"){
  const communityId=x[1],member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",communityId,u.id));
  if(!member)return bad("参加していません",404);
  if(String(communityId)===OFFICIAL_COMMUNITY_ID){
   const adminId=await resolveOfficialCommunityAdminId(env,u._accessToken);
   if(String(u.id)===adminId)return bad("公式管理者は退出できません",403);
   await appendCommunitySystemEvent(env,communityId,u.id,{type:"member_left",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがコミュニティから退出しました"});
   await run(stmt(env.DB_COMMUNITY,"INSERT OR REPLACE INTO community_opt_outs(community_id,user_id,left_at) VALUES(?,?,?)",OFFICIAL_COMMUNITY_ID,u.id,now()));
   await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_members WHERE community_id=? AND user_id=?",OFFICIAL_COMMUNITY_ID,u.id));
   return json({ok:true,left:true});
  }
  if(member.role==="owner"){
   const next=await first(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=? AND user_id<>? ORDER BY joined_at LIMIT 1",communityId,u.id));
   if(next){
    const ownerRole=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND name='owner'",communityId));
    await run(stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=?",ownerRole?.id||null,communityId,next.user_id));
    await run(stmt(env.DB_COMMUNITY,"UPDATE communities SET owner_id=? WHERE id=?",next.user_id,communityId));
   }else{
    await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_channels WHERE community_id=?",communityId));
    await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_roles WHERE community_id=?",communityId));
    await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_member_invites WHERE community_id=?",communityId));
    await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_members WHERE community_id=?",communityId));
    await run(stmt(env.DB_COMMUNITY,"DELETE FROM communities WHERE id=?",communityId));
    return json({ok:true});
   }
  }
  await appendCommunitySystemEvent(env,communityId,u.id,{type:"member_left",actorName:u.name,targetId:u.id,targetName:u.name,text:u.name+"さんがコミュニティから退出しました"});
  await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_members WHERE community_id=? AND user_id=?",communityId,u.id));
  return json({ok:true});
 }
 x=p.match(/^\/communities\/([^/]+)\/invite$/);
 if(x&&m==="POST"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!member||(!["owner","admin"].includes(member.name)&&!communityRoleAllows(member,"manageInvites")))return bad("招待コードの管理権限がありません",403);
  const code="KURO-"+crypto.randomUUID().slice(0,8).toUpperCase();
  await run(stmt(env.DB_COMMUNITY,"UPDATE communities SET invite_code=?,updated_at=? WHERE id=?",code,now(),x[1]));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_invites(code,community_id,created_by,created_at) VALUES(?,?,?,?)",code,x[1],u.id,now()));
  return json({invite:code});
 }
 x=p.match(/^\/communities\/([^/]+)\/member-invites$/);
 if(x&&m==="POST"){
  const communityId=x[1],actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",communityId,u.id));
  let permissions={};try{permissions=JSON.parse(actor?.permissions_json||"{}")}catch{}
  if(!actor||(!["owner","admin"].includes(actor.name)&&permissions.all!==true&&permissions.manageInvites!==true))return bad("メンバーを招待する権限がありません",403);
  if(!env.DB_DM)return bad("DMデータベースに接続できません",503);
  const community=await first(stmt(env.DB_COMMUNITY,"SELECT id,name FROM communities WHERE id=?",communityId));
  if(!community)return bad("コミュニティが見つかりません",404);
  const b=await body(request),rawIds=Array.isArray(b.userIds)?b.userIds.slice(0,50):[],rawHandles=Array.isArray(b.handles)?b.handles.slice(0,50):[];
  const requestedIds=[...new Set(rawIds.map(value=>String(value||"").trim()).filter(Boolean))],validIds=requestedIds.filter(value=>PROFILE_UUID.test(value));
  const note=String(b.message||"").trim().slice(0,300)||"一緒に参加しませんか？コミュニティに招待します。";
  const targets=[],targetSet=new Set(),failed=[];
  for(const value of requestedIds.filter(value=>!PROFILE_UUID.test(value)))failed.push({userId:value.slice(0,80),reason:"ユーザーIDが正しくありません"});
  if(validIds.length){
   try{
    const profiles=await getSupabaseProfiles(env,u._accessToken,validIds);
    for(const target of validIds){
     if(!profiles.has(target)){failed.push({userId:target,reason:"ユーザーを確認できません"});continue}
     if(target===u.id){failed.push({userId:target,reason:"自分自身には招待できません"});continue}
     if(!targetSet.has(target)){targetSet.add(target);targets.push(target)}
    }
   }catch(error){
    console.warn("[community-invite] batch profile lookup failed",{communityId,error:String(error&&error.message||error)});
    for(const target of validIds)failed.push({userId:target,reason:"招待先ユーザーを確認できません"});
   }
  }
  for(const value of rawHandles){
   const handle=String(value||"").trim().replace(/^@/,"");
   if(!handle)continue;
   try{
    const target=await resolveUserId(env,handle,u._accessToken);
    if(!target){failed.push({userId:handle.slice(0,80),reason:"ユーザーを確認できません"});continue}
    if(target===u.id){failed.push({userId:handle.slice(0,80),reason:"自分自身には招待できません"});continue}
    if(!targetSet.has(target)){targetSet.add(target);targets.push(target)}
   }catch(error){
    console.warn("[community-invite] user lookup failed",{communityId,handle,error:String(error&&error.message||error)});
    failed.push({userId:handle.slice(0,80),reason:"招待先ユーザーを確認できません"});
   }
  }
  if(!requestedIds.length&&!rawHandles.length)return bad("招待するユーザーを選んでください");
  if(!targets.length)return json({ok:false,invited:[],alreadyMember:[],alreadyInvited:[],notFollowing:[],failed},200);
  let followingIds;
  try{followingIds=await getSupabaseFollowingIds(env,u._accessToken,u.id)}
  catch(error){console.error("[community-invite] following list lookup failed",{communityId,error:String(error&&error.message||error)});return bad("フォロー一覧を確認できません。時間をおいて再試行してください",503)}
  const invited=[],alreadyMember=[],alreadyInvited=[],notFollowing=[];
  for(const target of targets){
   let inviteId="",conversationId="",messageId="",createdConversation=false,committed=false;
   try{
    if(!followingIds.has(target)){notFollowing.push(target);continue}
    if(env.DB_SOCIAL&&(await blocked(env,u.id,target)||await blocked(env,target,u.id))){failed.push({userId:target,reason:"ブロック関係があるため招待できません"});continue}
    if(await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",communityId,target))){alreadyMember.push(target);continue}
    inviteId=id();
    const ts=now(),inserted=await first(stmt(env.DB_COMMUNITY,"INSERT INTO community_member_invites(id,community_id,inviter_id,invitee_id,status,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(community_id,invitee_id) WHERE status='pending' DO NOTHING RETURNING id",inviteId,communityId,u.id,target,"pending",ts));
    if(!inserted){alreadyInvited.push(target);continue}
    const conversation=await first(stmt(env.DB_DM,"SELECT c.id FROM direct_conversations c JOIN direct_participants me ON me.conversation_id=c.id JOIN direct_participants peer ON peer.conversation_id=c.id WHERE me.user_id=? AND peer.user_id=? AND c.kind='direct' ORDER BY c.updated_at DESC,c.created_at DESC LIMIT 1",u.id,target));
    conversationId=conversation?.id||"";
    if(!conversationId){
     conversationId=id();createdConversation=true;
     await run(stmt(env.DB_DM,"INSERT INTO direct_conversations(id,kind,title,created_by,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?)",conversationId,"direct",null,u.id,ts,ts,"{}"));
     await run(stmt(env.DB_DM,"INSERT INTO direct_participants(conversation_id,user_id,joined_at) VALUES(?,?,?),(?,?,?)",conversationId,u.id,ts,conversationId,target,ts));
    }
    messageId=id();
    const communityInvite={id:inviteId,communityId,communityName:String(community.name||"コミュニティ"),inviterId:u.id,inviterName:u.name,inviterHandle:u.handle,inviterAvatar:u.avatar||"",message:note,status:"pending",createdAt:ts};
    await run(stmt(env.DB_DM,"INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,conversationId,u.id,note,"[]",null,JSON.stringify({communityInvite}),ts));
    await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",ts,conversationId));
    await run(stmt(env.DB_COMMUNITY,"UPDATE community_member_invites SET conversation_id=?,message_id=? WHERE id=?",conversationId,messageId,inviteId));
    committed=true;invited.push(target);
    try{await notify(env,target,u.id,"dm",u.name+"さんから「"+String(community.name||"コミュニティ")+"」への招待がDMで届きました",{conversationId,community:true,communityId,communityInviteId:inviteId,handle:u.handle})}
    catch(error){console.warn("[community-invite] notification delivery failed after DM save",{communityId,target,error:String(error&&error.message||error)})}
    await broadcast(env,target,{type:"message",conversationId,message:{id:messageId,text:note,ts,senderId:u.id,name:u.name,handle:u.handle,avatar:u.avatar||"",communityInvite}});
    await broadcast(env,target,{type:"community_invite",inviteId,communityId,conversationId});
   }catch(error){
    console.error("[community-invite] recipient delivery failed",{communityId,target,error:String(error&&error.message||error)});
    if(!committed){
     if(messageId)try{await run(stmt(env.DB_DM,"DELETE FROM direct_messages WHERE id=? AND conversation_id=?",messageId,conversationId))}catch(cleanupError){console.warn("[community-invite] message cleanup failed",String(cleanupError&&cleanupError.message||cleanupError))}
     if(createdConversation&&conversationId)try{await run(stmt(env.DB_DM,"DELETE FROM direct_participants WHERE conversation_id=?",conversationId));await run(stmt(env.DB_DM,"DELETE FROM direct_conversations WHERE id=?",conversationId))}catch(cleanupError){console.warn("[community-invite] conversation cleanup failed",String(cleanupError&&cleanupError.message||cleanupError))}
     if(inviteId)try{await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_member_invites WHERE id=? AND status='pending'",inviteId))}catch(cleanupError){console.warn("[community-invite] invite cleanup failed",String(cleanupError&&cleanupError.message||cleanupError))}
    }
    failed.push({userId:target,reason:String(error&&error.message||"送信に失敗しました").slice(0,160)});
   }
  }
  return json({ok:invited.length>0||failed.length===0,invited,alreadyMember,alreadyInvited,notFollowing,failed},invited.length?201:200);
 }
 x=p.match(/^\/communities\/([^/]+)\/transfer-owner$/);
 if(x&&m==="POST"){
  const communityId=String(x[1]);
  if(communityId===OFFICIAL_COMMUNITY_ID)return bad("公式コミュニティのオーナーは移行できません",403);
  const b=await body(request),targetId=String(b.userId||b.targetUserId||"");
  if(!targetId||targetId===u.id)return bad("移行先のメンバーを選択してください");
  const community=await first(stmt(env.DB_COMMUNITY,"SELECT owner_id FROM communities WHERE id=?",communityId));
  if(!community)return bad("コミュニティが見つかりません",404);
  if(String(community.owner_id)!==String(u.id))return bad("オーナー本人のみ移行できます",403);
  const [oldOwner,target,ownerRole,adminRole]=await Promise.all([
   first(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=? AND user_id=?",communityId,u.id)),
   first(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=? AND user_id=?",communityId,targetId)),
   first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND name='owner'",communityId)),
   first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND name='admin'",communityId))
  ]);
  if(!oldOwner)return bad("現在のオーナーのメンバー情報が見つかりません",409);
  if(!target)return bad("移行先はこのコミュニティの参加メンバーではありません",404);
  if(!ownerRole||!adminRole)return bad("オーナーまたは管理者ロールが見つかりません",409);
  if(typeof env.DB_COMMUNITY.batch!=="function")return bad("権限移行を実行できるデータベース機能がありません",503);
  const ts=now();
  const transferResults=await env.DB_COMMUNITY.batch([
   stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=? AND EXISTS (SELECT 1 FROM communities WHERE id=? AND owner_id=?) AND EXISTS (SELECT 1 FROM community_members WHERE community_id=? AND user_id=?)",adminRole.id,communityId,u.id,communityId,u.id,communityId,targetId),
   stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=? AND EXISTS (SELECT 1 FROM communities WHERE id=? AND owner_id=?) AND EXISTS (SELECT 1 FROM community_members WHERE community_id=? AND user_id=?)",ownerRole.id,communityId,targetId,communityId,u.id,communityId,u.id),
   stmt(env.DB_COMMUNITY,"UPDATE communities SET owner_id=?,updated_at=? WHERE id=? AND owner_id=? AND EXISTS (SELECT 1 FROM community_members WHERE community_id=? AND user_id=?) AND EXISTS (SELECT 1 FROM community_members WHERE community_id=? AND user_id=?)",targetId,ts,communityId,u.id,communityId,u.id,communityId,targetId)
  ]);
  if(!Array.isArray(transferResults)||transferResults.length!==3||transferResults.some(result=>result?.success===false||Number(result?.meta?.changes??0)<1))return bad("オーナー移行が競合しました。画面を更新して再度お試しください",409);
  try{await appendCommunitySystemEvent(env,communityId,u.id,{type:"owner_transferred",actorName:u.name,targetId,text:u.name+"さんが"+targetId+"さんにコミュニティのオーナーを移行しました。旧オーナーは管理者になりました。"})}
  catch(error){console.warn("[community-owner-transfer] system event delivery failed",String(error&&error.message||error))}
  return json({ok:true,communityId,previousOwnerId:u.id,ownerId:targetId,previousOwnerRole:"admin",role:"owner"});
 }
 x=p.match(/^\/communities\/([^/]+)\/members\/([^/]+)$/);
 if(x&&m==="PUT"){
  const adminId=String(x[1])===OFFICIAL_COMMUNITY_ID?await resolveOfficialCommunityAdminId(env,u._accessToken):"",b=await body(request),actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.name))return bad("ロールを変更する権限がありません",403);
  const target=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],x[2]));
  if(!target)return bad("メンバーが見つかりません",404);
  const requestedRoleId=String(b.roleId||""),requestedRole=String(b.role||"member");
  const roleById=requestedRoleId?await first(stmt(env.DB_COMMUNITY,"SELECT id,name FROM community_roles WHERE community_id=? AND id=?",x[1],requestedRoleId)):null;
  const role=roleById||await first(stmt(env.DB_COMMUNITY,"SELECT id,name FROM community_roles WHERE community_id=? AND name=?",x[1],requestedRole));
  if(!role)return bad("ロールが見つかりません",404);
  if(target.name==="owner"||role.name==="owner")return bad("オーナーの役割はこの操作では変更できません",403);
  if(actor.name!=="owner"&&(target.name==="admin"||role.name==="admin"))return bad("管理者ロールの変更はオーナーのみ可能です",403);
  if(String(x[1])===OFFICIAL_COMMUNITY_ID){if(String(x[2])===adminId&&role.name!=="admin")return bad("公式管理者の権限は変更できません",403);if(role.name==="admin"&&String(x[2])!==adminId)return bad("公式管理者は指定されたアカウントに限定されています",403);}
  await run(stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND user_id=?",role.id,x[1],x[2]));
  await appendCommunitySystemEvent(env,x[1],u.id,{type:"member_role_changed",actorName:u.name,targetId:x[2],text:u.name+"さんがメンバーの役職を変更しました"});
  return json({ok:true,role:role.name,roleId:role.id});
 }
 if(x&&m==="DELETE"){const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id)),target=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],x[2]));if(!actor||!target||x[2]===u.id||(!["owner","admin","moderator"].includes(actor.name)&&!communityRoleAllows(actor,"manageMembers")))return bad("メンバーを退出させる権限がありません",403);if(actor.name!=="owner"&&target.name!=="member")return bad("同等以上のロールは退出させられません",403);await appendCommunitySystemEvent(env,x[1],u.id,{type:url.searchParams.get("ban")==="1"?"member_banned":"member_removed",actorName:u.name,targetId:x[2],text:u.name+"さんがコミュニティのメンバーを"+(url.searchParams.get("ban")==="1"?"BANしました":"削除しました")});await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_members WHERE community_id=? AND user_id=?",x[1],x[2]));if(url.searchParams.get("ban")==="1")await run(stmt(env.DB_COMMUNITY,"INSERT OR REPLACE INTO community_bans(community_id,user_id,actor_id,created_at) VALUES(?,?,?,?)",x[1],x[2],u.id,now()));return json({ok:true});}
 x=p.match(/^\/communities\/([^/]+)\/bans$/);
 if(x&&m==="GET"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||(!["owner","admin","moderator"].includes(actor.name)&&!communityRoleAllows(actor,"manageMembers")))return bad("BAN一覧を表示する権限がありません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_bans WHERE community_id=? ORDER BY created_at DESC",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.user_id));
  return json(rows.map(row=>{const profileRow=profiles.get(String(row.user_id)),person=profileRow?profileFromRow(profileRow):null;return{id:row.user_id,name:person?.name||(row.user_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||""};}));
 }
 x=p.match(/^\/communities\/([^/]+)\/bans\/([^/]+)$/);
 if(x&&m==="DELETE"){const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));if(!actor||(!["owner","admin","moderator"].includes(actor.name)&&!communityRoleAllows(actor,"manageMembers")))return bad("BAN解除権限がありません",403);await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_bans WHERE community_id=? AND user_id=?",x[1],x[2]));return json({ok:true});}
 x=p.match(/^\/communities\/([^/]+)\/channels$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",x[1],u.id));
  if(!member)return bad("コミュニティに参加していません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT * FROM community_channels WHERE community_id=? ORDER BY position",x[1]));
  const items=[];
  for(const channel of rows){
   const setting=await first(stmt(env.DB_COMMUNITY,"SELECT muted,last_read_at FROM community_channel_settings WHERE channel_id=? AND user_id=?",channel.id,u.id));
   const unread=await first(stmt(env.DB_COMMUNITY,"SELECT COUNT(*) AS count FROM community_messages WHERE channel_id=? AND author_id<>? AND deleted_at IS NULL AND created_at>?",channel.id,u.id,Number(setting?.last_read_at||0)));
   items.push({id:channel.id,name:channel.name,topic:channel.topic,unread:Number(unread?.count||0),lastReadAt:Number(setting?.last_read_at||0),muted:Number(setting?.muted)===1});
  }
  return json(items);
 }
 if(x&&m==="POST"){const b=await body(request),member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role,r.permissions_json FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));if(!member||(!["owner","admin"].includes(member.role)&&!communityRoleAllows(member,"manageChannels")))return bad("チャンネルを管理できる権限がありません",403);const chid=id(),ts=now();await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_channels(id,community_id,name,position,created_at) VALUES(?,?,?,?,?)",chid,x[1],String(b.name||"新しいチャンネル").slice(0,50),Date.now(),ts));return json({id:chid,name:b.name,topic:""},201);}
 x=p.match(/^\/communities\/([^/]+)\/roles$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",x[1],u.id));
  if(!member)return bad("コミュニティに参加していません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT id,name,display_name,color,permissions_json,position,is_default FROM community_roles WHERE community_id=? ORDER BY position DESC,name ASC",x[1]));
  return json(rows.map(role=>{let permissions={};try{permissions=JSON.parse(role.permissions_json||"{}")}catch{}return{id:role.id,name:role.name,displayName:role.display_name||null,color:role.color||"#777777",permissions:permissions&&typeof permissions==="object"&&!Array.isArray(permissions)?permissions:{},position:Number(role.position||0),isDefault:Number(role.is_default)===1,isBuiltIn:["owner","admin","moderator","member"].includes(String(role.name))}}));
 }
 if(x&&m==="POST"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.name))return bad("ロールを管理できるのはオーナーまたは管理者だけです",403);
  const b=await body(request),name=String(b.name||"").trim().slice(0,24),color=String(b.color||"#64748b");
  if(!name)return bad("ロール名を入力してください",400);
  if(["owner","admin","moderator","member"].includes(name.toLowerCase()))return bad("この名前は標準ロールに使用されています",409);
  if(!/^#[0-9a-f]{6}$/i.test(color))return bad("ロールカラーが正しくありません",400);
  const count=await first(stmt(env.DB_COMMUNITY,"SELECT COUNT(*) AS count FROM community_roles WHERE community_id=? AND name NOT IN ('owner','admin','moderator','member')",x[1]));
  if(Number(count?.count||0)>=50)return bad("作成できるカスタムロールは50個までです",409);
  const duplicate=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND lower(name)=lower(?)",x[1],name));
  if(duplicate)return bad("同じ名前のロールがあります",409);
  const position=await first(stmt(env.DB_COMMUNITY,"SELECT COALESCE(MAX(position),0)+10 AS position FROM community_roles WHERE community_id=?",x[1]));
  const roleId=id(),permissions=normalizeCommunityRolePermissions(b.permissions),sortPosition=Number(position?.position||10);
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_roles(id,community_id,name,color,permissions_json,position,is_default) VALUES(?,?,?,?,?,?,0)",roleId,x[1],name,color,JSON.stringify(permissions),sortPosition));
  await appendCommunitySystemEvent(env,x[1],u.id,{type:"role_created",actorName:u.name,text:u.name+"さんがロール「"+name+"」を作成しました"});
  return json({id:roleId,name,color,permissions,position:sortPosition,isDefault:false,isBuiltIn:false},201);
 }
 x=p.match(/^\/communities\/([^/]+)\/roles\/([^/]+)$/);
 if(x&&m==="PATCH"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.name))return bad("ロールを管理できるのはオーナーまたは管理者だけです",403);
  const current=await first(stmt(env.DB_COMMUNITY,"SELECT id,name,display_name,color,permissions_json,position,is_default FROM community_roles WHERE community_id=? AND id=?",x[1],x[2]));
  if(!current)return bad("ロールが見つかりません",404);
  const b=await body(request),builtIn=["owner","admin","moderator","member"].includes(String(current.name));
  // Built-in role keys must stay stable because authorization checks depend on them.
  // Owners can rename their visible labels without changing those internal keys.
  const nextName=builtIn?current.name:String(b.name!==undefined?b.name:current.name).trim().slice(0,24);
  const displayNameWasSent=Object.prototype.hasOwnProperty.call(b,"displayName");
  const rawDisplayName=displayNameWasSent?b.displayName:(builtIn?(current.display_name||null):nextName);
  const displayName=rawDisplayName==null||String(rawDisplayName).trim()===""?null:String(rawDisplayName).trim().slice(0,24);
  if(!nextName)return bad("ロール名を入力してください",400);
  if(!builtIn&&["owner","admin","moderator","member"].includes(nextName.toLowerCase()))return bad("この名前は標準ロールに使用されています",409);
  if(displayNameWasSent&&!displayName)return bad("ロール名を入力してください",400);
  if(!builtIn&&!displayName)return bad("ロール名を入力してください",400);
  const color=current.name==="owner"?String(current.color||"#64748b"):String(b.color!==undefined?b.color:current.color||"#64748b");
  if(!/^#[0-9a-f]{6}$/i.test(color))return bad("ロールカラーが正しくありません",400);
  if(!builtIn){
   const duplicate=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND lower(name)=lower(?) AND id<>?",x[1],nextName,x[2]));
   if(duplicate)return bad("同じ名前のロールがあります",409);
  }
  if(displayName){
   const duplicateLabel=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND lower(COALESCE(NULLIF(display_name,''),name))=lower(?) AND id<>?",x[1],displayName,x[2]));
   if(duplicateLabel)return bad("同じ名前のロールがあります",409);
  }
  const previousPermissions=parseCommunitySettings(current.permissions_json);
  const permissions=current.name==="owner"||b.permissions===undefined?previousPermissions:normalizeCommunityRolePermissions(b.permissions);
  await run(stmt(env.DB_COMMUNITY,"UPDATE community_roles SET name=?,display_name=?,color=?,permissions_json=? WHERE community_id=? AND id=?",nextName,displayName,color,JSON.stringify(permissions),x[1],x[2]));
  const eventRoleLabel=displayName||current.display_name||nextName;
  await appendCommunitySystemEvent(env,x[1],u.id,{type:"role_updated",actorName:u.name,text:u.name+"さんがロール「"+eventRoleLabel+"」を更新しました"});
  return json({id:current.id,name:nextName,displayName:displayName||null,color,permissions,position:Number(current.position||0),isDefault:Number(current.is_default)===1,isBuiltIn:builtIn});
 }
 if(x&&m==="DELETE"){
  const actor=await first(stmt(env.DB_COMMUNITY,"SELECT r.name FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=? AND m.user_id=?",x[1],u.id));
  if(!actor||!["owner","admin"].includes(actor.name))return bad("ロールを管理できるのはオーナーまたは管理者だけです",403);
  const role=await first(stmt(env.DB_COMMUNITY,"SELECT id,name,is_default FROM community_roles WHERE community_id=? AND id=?",x[1],x[2]));
  if(!role)return bad("ロールが見つかりません",404);
  if(Number(role.is_default)===1||["owner","admin","moderator","member"].includes(String(role.name)))return bad("標準ロールは削除できません",403);
  const defaultRole=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_roles WHERE community_id=? AND is_default=1",x[1]));
  await run(stmt(env.DB_COMMUNITY,"UPDATE community_members SET role_id=? WHERE community_id=? AND role_id=?",defaultRole?.id||null,x[1],x[2]));
  await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_roles WHERE community_id=? AND id=?",x[1],x[2]));
  await appendCommunitySystemEvent(env,x[1],u.id,{type:"role_deleted",actorName:u.name,text:u.name+"さんがロール「"+role.name+"」を削除しました"});
  return json({ok:true});
 }
 x=p.match(/^\/communities\/([^/]+)\/members$/);
 if(x&&m==="GET"){
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT m.user_id,m.role_id AS role_id,r.name AS role FROM community_members m LEFT JOIN community_roles r ON r.id=m.role_id WHERE m.community_id=?",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.user_id));
  return json(rows.map(row=>{const person=profiles.get(String(row.user_id));const data=person?profileFromRow(person):null;return{id:row.user_id,name:data?.name||(row.user_id===u.id?u.name:"ユーザー"),handle:data?.handle||"",avatar:data?.avatar||"",bio:data?.bio||"",role:row.role||"member",roleId:row.role_id||null,online:row.user_id===u.id};}));
 }
  x=p.match(/^\/communities\/([^/]+)\/messages$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",x[1],u.id));
  if(!member)return bad("権限がありません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT * FROM community_messages WHERE channel_id=? AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 200",url.searchParams.get("channel")||""));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.author_id));
  return json(rows.map(row=>{const profileRow=profiles.get(String(row.author_id)),person=profileRow?profileFromRow(profileRow):null;return{id:row.id,uid:row.author_id,name:person?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||"",text:row.body,ts:row.created_at,mine:row.author_id===u.id};}));
 }
  x=p.match(/^\/channels\/([^/]+)\/settings$/);
 if(x&&m==="PATCH"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_channels c JOIN community_members m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?",x[1],u.id));
  if(!member)return bad("チャンネルに参加していません",403);
  const b=await body(request),muted=b.muted===true||b.muted===1,ts=now();
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_channel_settings(channel_id,user_id,muted,updated_at) VALUES(?,?,?,?) ON CONFLICT(channel_id,user_id) DO UPDATE SET muted=excluded.muted,updated_at=excluded.updated_at",x[1],u.id,muted?1:0,ts));
  return json({ok:true,muted});
 }
 x=p.match(/^\/channels\/([^/]+)\/read$/);
 if(x&&m==="POST"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_channels c JOIN community_members m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?",x[1],u.id));
  if(!member)return bad("チャンネルに参加していません",403);
  const ts=now();
  await run(stmt(env.DB_COMMUNITY,"INSERT OR IGNORE INTO community_message_reads(message_id,user_id,read_at) SELECT id,?,? FROM community_messages WHERE channel_id=? AND author_id<>? AND deleted_at IS NULL AND created_at<=?",u.id,ts,x[1],u.id,ts));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_channel_settings(channel_id,user_id,muted,last_read_at,updated_at) VALUES(?,?,0,?,?) ON CONFLICT(channel_id,user_id) DO UPDATE SET last_read_at=excluded.last_read_at,updated_at=excluded.updated_at",x[1],u.id,ts,ts));
  return json({ok:true,lastReadAt:ts});
 }
 x=p.match(/^\/channels\/([^/]+)\/pins$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT c.community_id FROM community_channels c JOIN community_members m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?",x[1],u.id));
  if(!member)return bad("チャンネルに参加していません",403);
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT p.message_id,p.pinned_by,p.created_at,m.body,m.media_json,m.author_id,m.created_at AS message_created_at FROM community_pins p JOIN community_messages m ON m.id=p.message_id WHERE p.channel_id=? AND m.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT 50",x[1]));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.author_id));
  return json({items:rows.map(row=>{const profile=profiles.get(String(row.author_id)),person=profile?profileFromRow(profile):null;let media=[];try{media=JSON.parse(row.media_json||"[]")}catch{}return{id:row.message_id,text:row.body,media,img:media[0]?.url||media[0]||"",name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",pinnedBy:row.pinned_by,createdAt:row.created_at,messageCreatedAt:row.message_created_at}})});
 }
 x=p.match(/^\/channels\/([^/]+)\/pins$/);
 if(x&&m==="POST"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role,r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));
  if(!member||!["owner","admin"].includes(member.role))return bad("メッセージを固定できるのは管理者のみです",403);
  const b=await body(request),message=await first(stmt(env.DB_COMMUNITY,"SELECT id FROM community_messages WHERE id=? AND channel_id=? AND deleted_at IS NULL",String(b.messageId||""),x[1]));
  if(!message)return bad("固定するメッセージが見つかりません",404);
  await run(stmt(env.DB_COMMUNITY,"INSERT OR IGNORE INTO community_pins(channel_id,message_id,pinned_by,created_at) VALUES(?,?,?,?)",x[1],message.id,u.id,now()));
  return json({ok:true});
 }
 x=p.match(/^\/channels\/([^/]+)\/pins\/([^/]+)$/);
 if(x&&m==="DELETE"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT r.name AS role,r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));
  if(!member||!["owner","admin"].includes(member.role))return bad("メッセージを固定できるのは管理者のみです",403);
  await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_pins WHERE channel_id=? AND message_id=?",x[1],x[2]));
  return json({ok:true});
 }
x=p.match(/^\/channels\/([^/]+)\/messages$/);
 if(x&&m==="GET"){
  const channelId=x[1],member=await first(stmt(env.DB_COMMUNITY,"SELECT cm.community_id,cr.permissions_json FROM community_channels cc JOIN community_members cm ON cm.community_id=cc.community_id LEFT JOIN community_roles cr ON cr.id=cm.role_id WHERE cc.id=? AND cm.user_id=?",channelId,u.id));
  if(!member)return bad("チャンネルに参加していません",403);
  const limit=Math.min(60,Math.max(1,Number(url.searchParams.get("limit")||40)));
  const before=String(url.searchParams.get("before")||""),beforeId=String(url.searchParams.get("beforeId")||"");
  const after=String(url.searchParams.get("after")||""),afterId=String(url.searchParams.get("afterId")||"");
  const cursorFilter=after?"AND (m.created_at>? OR (m.created_at=? AND m.id>?)) ":before?"AND (m.created_at<? OR (m.created_at=? AND m.id<?)) ":"";
  const direction=after?"ASC":"DESC";
  const sql="SELECT m.*,EXISTS(SELECT 1 FROM community_pins p WHERE p.channel_id=m.channel_id AND p.message_id=m.id) AS pinned FROM community_messages m WHERE m.channel_id=? AND m.deleted_at IS NULL "+cursorFilter+"ORDER BY m.created_at "+direction+",m.id "+direction+" LIMIT ?";
  const rows=after?await all(stmt(env.DB_COMMUNITY,sql,channelId,after,after,afterId,limit+1)):before?await all(stmt(env.DB_COMMUNITY,sql,channelId,before,before,beforeId,limit+1)):await all(stmt(env.DB_COMMUNITY,sql,channelId,limit+1));
  const hasMore=rows.length>limit,page=rows.slice(0,limit),last=page[page.length-1];
  const next=hasMore&&last?(after?{after:last.created_at,afterId:last.id}:before?{before:last.created_at,beforeId:last.id}:null):null;
  if(!after)page.reverse();
  const messageIds=page.map(row=>String(row.id)),authorIds=page.map(row=>String(row.author_id));
  const marks=messageIds.map(()=>"?").join(",");
  const [members,readRows,reactionRows]=await Promise.all([
   all(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=?",member.community_id)),
   messageIds.length?all(stmt(env.DB_COMMUNITY,"SELECT message_id,user_id,read_at FROM community_message_reads WHERE message_id IN ("+marks+")",...messageIds)):[],
   messageIds.length&&env.DB_LIKES?all(stmt(env.DB_LIKES,"SELECT message_id,user_id,reaction FROM community_message_reactions WHERE message_id IN ("+marks+")",...messageIds)):[]
  ]);
  const readerIds=readRows.map(row=>String(row.user_id)),profiles=await getSupabaseProfiles(env,u._accessToken,[...new Set([...authorIds,...readerIds])]);
  const readBy=new Map(),reactions=new Map();
  for(const read of readRows){const key=String(read.message_id);if(!readBy.has(key))readBy.set(key,[]);const profile=profiles.get(String(read.user_id)),person=profile?profileFromRow(profile):null;readBy.get(key).push({id:read.user_id,name:person?.name||"ユーザー",handle:person?.handle||"",avatar:person?.avatar||"",readAt:read.read_at});}
  for(const reaction of reactionRows){const key=String(reaction.message_id),emoji=String(reaction.reaction||"❤️");if(!reactions.has(key))reactions.set(key,{});if(!Array.isArray(reactions.get(key)[emoji]))reactions.get(key)[emoji]=[];reactions.get(key)[emoji].push(String(reaction.user_id));}
  const items=page.map(row=>{
   const profile=profiles.get(String(row.author_id)),person=profile?profileFromRow(profile):null;let extras={},media=[];
   try{extras=JSON.parse(row.payload||"{}")}catch{}try{media=JSON.parse(row.media_json||"[]")}catch{}
   if(extras.sticker)extras.sticker=normalizeStoredSticker(extras.sticker);
   const readers=readBy.get(String(row.id))||[];
   return{...extras,id:row.id,uid:row.author_id,name:person?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||"",text:row.body,img:media[0]?.url||media[0]||"",media,ts:row.created_at,mine:row.author_id===u.id,edited:!!row.edited_at,replyTo:extras.replyTo||row.reply_to||null,pinned:!!row.pinned,reactions:reactions.get(String(row.id))||{},readBy:readers,readCount:readers.length,readTotal:Math.max(0,members.length-(row.author_id===u.id?1:0))};
  });
  for(const item of items){
   if(item.pollId){
    const poll=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM community_polls WHERE id=? AND channel_id=?",String(item.pollId),channelId));
    if(poll){
     let options=[];try{options=JSON.parse(poll.options_json||"[]")}catch{}
     const votes=await all(stmt(env.DB_COMMUNITY,"SELECT option_index,user_id FROM community_poll_votes WHERE poll_id=?",poll.id));
     const counts={},userVotes=[];for(const vote of votes){const key=String(vote.option_index);counts[key]=(counts[key]||0)+1;if(String(vote.user_id)===String(u.id))userVotes.push(Number(vote.option_index))}
     item.poll={id:poll.id,question:poll.question,options,allowMultiple:!!poll.allow_multiple,endsAt:poll.ends_at,counts,userVotes,total:votes.length};
    }
   }
   if(item.eventId){
    const event=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM community_events WHERE id=? AND channel_id=?",String(item.eventId),channelId));
    if(event){
     const rsvps=await all(stmt(env.DB_COMMUNITY,"SELECT status,COUNT(*) AS count FROM community_event_rsvps WHERE event_id=? GROUP BY status",event.id));
     const mine=await first(stmt(env.DB_COMMUNITY,"SELECT status FROM community_event_rsvps WHERE event_id=? AND user_id=?",event.id,u.id));
     item.event={id:event.id,title:event.title,description:event.description,location:event.location,startsAt:event.starts_at,endsAt:event.ends_at,counts:Object.fromEntries(rsvps.map(row=>[row.status,Number(row.count||0)])),myStatus:mine?.status||""};
    }
   }
  }
  return json({items,next});
 }
 if(x&&m==="POST"){
  const channelId=x[1],member=await first(stmt(env.DB_COMMUNITY,"SELECT cm.community_id,cr.permissions_json,cc.name AS channel_name FROM community_channels cc JOIN community_members cm ON cm.community_id=cc.community_id LEFT JOIN community_roles cr ON cr.id=cm.role_id WHERE cc.id=? AND cm.user_id=?",channelId,u.id));
  if(!member)return bad("チャンネルに参加していません",403);
  const perms=JSON.parse(member.permissions_json||"{}");
  if(perms.sendMessages===false)return bad("送信権限がありません",403);
  const b=await body(request),mid=clientMessageId(b.clientId),ts=now(),messageText=String(b.text||"").slice(0,5000),media=normalizeChatMedia(b);
  const replyInfo=b.replyTo&&typeof b.replyTo==="object"?b.replyTo:null,replyId=replyInfo?String(replyInfo.id||""):String(b.replyTo||"");
  const sticker=await normalizeSticker(env,b.sticker);
  if(!messageText&&!media.length&&!sticker&&!b.pollId&&!b.eventId)return bad("文章、メディア、またはスタンプを追加してください",400);
  const payload={replyTo:replyInfo,forwardedFrom:b.forwardedFrom||null,sticker};
  if(b.pollId)payload.pollId=String(b.pollId);if(b.eventId)payload.eventId=String(b.eventId);
  const existing=await first(stmt(env.DB_COMMUNITY,"SELECT id,author_id,body,media_json,reply_to,payload,created_at FROM community_messages WHERE id=? AND channel_id=?",mid,channelId));
  if(existing){if(String(existing.author_id)!==String(u.id))return bad("メッセージIDが既に使用されています",409);let prior={},priorMedia=[];try{prior=JSON.parse(existing.payload||"{}")}catch{}try{priorMedia=JSON.parse(existing.media_json||"[]")}catch{}return json({id:existing.id,uid:u.id,name:u.name,handle:u.handle,text:existing.body||"",img:priorMedia[0]?.url||priorMedia[0]||"",media:priorMedia,ts:existing.created_at,mine:true,replyTo:prior.replyTo||existing.reply_to||null,forwardedFrom:prior.forwardedFrom||null,sticker:normalizeStoredSticker(prior.sticker)});}
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_messages(id,channel_id,author_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",mid,channelId,u.id,messageText,JSON.stringify(media),replyId||null,JSON.stringify(payload),ts));
  const recipients=await all(stmt(env.DB_COMMUNITY,"SELECT m.user_id FROM community_members m JOIN community_channels c ON c.community_id=m.community_id WHERE c.id=? AND m.user_id<>?",channelId,u.id));
  const notificationRecipientIds=[];
  for(const recipient of recipients){
   const channelSettings=await first(stmt(env.DB_COMMUNITY,"SELECT muted FROM community_channel_settings WHERE channel_id=? AND user_id=?",channelId,recipient.user_id));
   if(Number(channelSettings?.muted)!==1){notificationRecipientIds.push(String(recipient.user_id));await notify(env,recipient.user_id,u.id,"community",u.name+"さんが #"+String(member.channel_name||"チャンネル")+" に投稿しました",{communityId:member.community_id,channelId,messageId:mid,handle:u.handle})}
   await broadcast(env,recipient.user_id,{type:"community_message",channelId,message:{id:mid,text:messageText,img:media[0]?.url||media[0]||"",media,ts,...realtimeSenderFields(u),replyTo:replyInfo,forwardedFrom:payload.forwardedFrom,sticker:normalizeStoredSticker(payload.sticker)}});
  }
  if(replyId){
   const parent=await first(stmt(env.DB_COMMUNITY,"SELECT author_id,body FROM community_messages WHERE id=? AND channel_id=? AND deleted_at IS NULL",replyId,channelId));
   if(parent&&notificationRecipientIds.includes(String(parent.author_id)))await notify(env,parent.author_id,u.id,"reply",u.name+"さんがあなたのメッセージに返信しました",{communityId:member.community_id,channelId,messageId:mid,replyTo:replyId,snippet:messageText.slice(0,180)});
  }
  await notifyMentions(env,u,messageText,{communityId:member.community_id,channelId,messageId:mid},[],notificationRecipientIds);
  return json({id:mid,uid:u.id,name:u.name,handle:u.handle,text:messageText,img:media[0]?.url||media[0]||"",media,ts,mine:true,replyTo:replyInfo,forwardedFrom:payload.forwardedFrom,sticker:payload.sticker},201);
 }
 x=p.match(/^\/channels\/([^/]+)$/);
 if(x&&m==="PATCH"){const b=await body(request),member=await first(stmt(env.DB_COMMUNITY,"SELECT c.community_id,r.name AS role,r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));if(!member||(!["owner","admin"].includes(member.role)&&!communityRoleAllows(member,"manageChannels")))return bad("チャンネルを管理できる権限がありません",403);await run(stmt(env.DB_COMMUNITY,"UPDATE community_channels SET name=COALESCE(?,name),topic=COALESCE(?,topic) WHERE id=?",b.name?String(b.name).slice(0,50):null,b.topic!=null?String(b.topic).slice(0,200):null,x[1]));return json({ok:true});}
 if(x&&m==="DELETE"){const member=await first(stmt(env.DB_COMMUNITY,"SELECT c.community_id,r.name AS role,r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));if(!member||(!["owner","admin"].includes(member.role)&&!communityRoleAllows(member,"manageChannels")))return bad("チャンネルを管理できる権限がありません",403);const count=await first(stmt(env.DB_COMMUNITY,"SELECT COUNT(*) AS n FROM community_channels WHERE community_id=?",member.community_id));if(count.n<=1)return bad("最後のチャンネルは削除できません",409);await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_messages WHERE channel_id=?",x[1]));await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_channels WHERE id=?",x[1]));return json({ok:true});}
 x=p.match(/^\/channels\/([^/]+)\/messages\/([^/]+)$/);
 if(x&&m==="PATCH"){const b=await body(request),message=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM community_messages WHERE id=? AND channel_id=?",x[2],x[1]));if(!message)return bad("メッセージが見つかりません",404);const member=await first(stmt(env.DB_COMMUNITY,"SELECT r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));const perms=JSON.parse(member?.permissions_json||"{}");if(message.author_id!==u.id&&!perms.all&&!perms.moderateMessages)return bad("編集権限がありません",403);await run(stmt(env.DB_COMMUNITY,"UPDATE community_messages SET body=?,edited_at=? WHERE id=?",String(b.text||"").slice(0,5000),now(),x[2]));return json({ok:true});}
 if(x&&m==="DELETE"){const message=await first(stmt(env.DB_COMMUNITY,"SELECT * FROM community_messages WHERE id=? AND channel_id=?",x[2],x[1]));if(!message)return bad("メッセージが見つかりません",404);const member=await first(stmt(env.DB_COMMUNITY,"SELECT r.permissions_json FROM community_channels c JOIN community_members m ON m.community_id=c.community_id LEFT JOIN community_roles r ON r.id=m.role_id WHERE c.id=? AND m.user_id=?",x[1],u.id));const perms=JSON.parse(member?.permissions_json||"{}");if(message.author_id!==u.id&&!perms.all&&!perms.moderateMessages)return bad("削除権限がありません",403);await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_messages WHERE id=?",x[2]));return json({ok:true});}
 x=p.match(/^\/channels\/([^/]+)\/messages\/([^/]+)\/reactions$/);
 if(x&&m==="PUT"){
  const message=await first(stmt(env.DB_COMMUNITY,"SELECT m.author_id,c.community_id,c.id AS channel_id FROM community_messages m JOIN community_channels c ON c.id=m.channel_id JOIN community_members cm ON cm.community_id=c.community_id AND cm.user_id=? WHERE m.id=? AND m.channel_id=? AND m.deleted_at IS NULL",u.id,x[2],x[1]));
  if(!message)return bad("メッセージが見つかりません",404);
  const b=await body(request),emoji=String(b.emoji||"❤️");
  const existing=await first(stmt(env.DB_LIKES,"SELECT reaction FROM community_message_reactions WHERE message_id=? AND user_id=?",x[2],u.id));
  await run(stmt(env.DB_LIKES,"INSERT INTO community_message_reactions(message_id,user_id,reaction,created_at) VALUES(?,?,?,?) ON CONFLICT(message_id,user_id) DO UPDATE SET reaction=excluded.reaction,created_at=excluded.created_at",x[2],u.id,emoji,now()));
  if(!existing&&message.author_id!==u.id){
   const setting=await first(stmt(env.DB_COMMUNITY,"SELECT muted FROM community_channel_settings WHERE channel_id=? AND user_id=?",message.channel_id,message.author_id));
   if(Number(setting?.muted)!==1)await notify(env,message.author_id,u.id,"like",u.name+"さんがあなたのコミュニティメッセージにリアクションしました",{communityId:message.community_id,channelId:x[1],messageId:x[2],emoji});
  }
  return json({ok:true});
 }
 x=p.match(/^\/communities\/([^/]+)\/polls$/);
 if(x&&m==="POST"){
  const b=await body(request),channelId=String(b.channelId||""),member=await first(stmt(env.DB_COMMUNITY,"SELECT cc.id,cc.name,cm.community_id,cr.permissions_json FROM community_channels cc JOIN community_members cm ON cm.community_id=cc.community_id LEFT JOIN community_roles cr ON cr.id=cm.role_id WHERE cc.id=? AND cc.community_id=? AND cm.user_id=?",channelId,x[1],u.id));
  if(!member)return bad("チャンネルを選択してください",403);
  const perms=JSON.parse(member.permissions_json||"{}");if(perms.sendMessages===false)return bad("投票を作成する権限がありません",403);
  const question=String(b.question||"").trim().slice(0,240),options=[...new Set((Array.isArray(b.options)?b.options:[]).map(value=>String(value||"").trim().slice(0,100)).filter(Boolean))].slice(0,8);
  if(!question||options.length<2)return bad("質問と2つ以上の選択肢を入力してください",400);
  const pollId=id(),messageId=id(),ts=now(),endsAt=Number(b.endsAt)||null;
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_polls(id,community_id,channel_id,created_by,question,options_json,allow_multiple,ends_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)",pollId,x[1],channelId,u.id,question,JSON.stringify(options),b.allowMultiple?1:0,endsAt,ts));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_messages(id,channel_id,author_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,channelId,u.id,"【投票】"+question,"[]",null,JSON.stringify({pollId}),ts));
  const recipients=await all(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=? AND user_id<>?",x[1],u.id));
  for(const recipient of recipients){const setting=await first(stmt(env.DB_COMMUNITY,"SELECT muted FROM community_channel_settings WHERE channel_id=? AND user_id=?",channelId,recipient.user_id));if(Number(setting?.muted)!==1)await notify(env,recipient.user_id,u.id,"community","新しい投票が作成されました",{communityId:x[1],channelId,messageId,pollId});await broadcast(env,recipient.user_id,{type:"community_message",channelId,message:{id:messageId,text:"【投票】"+question,ts,...realtimeSenderFields(u),pollId}})}
  return json({id:pollId,messageId,question,options,allowMultiple:!!b.allowMultiple,endsAt},201);
 }
 x=p.match(/^\/community-polls\/([^/]+)\/votes$/);
 if(x&&m==="POST"){
  const poll=await first(stmt(env.DB_COMMUNITY,"SELECT p.*,m.user_id FROM community_polls p JOIN community_members m ON m.community_id=p.community_id AND m.user_id=? WHERE p.id=?",u.id,x[1]));
  if(!poll)return bad("投票が見つからないか、参加権限がありません",404);
  if(poll.ends_at&&Number(poll.ends_at)<=now())return bad("この投票は終了しました",409);
  let options=[];try{options=JSON.parse(poll.options_json||"[]")}catch{}
  const b=await body(request),selected=[...new Set((Array.isArray(b.options)?b.options:[]).map(Number))];
  if(!selected.length||selected.some(index=>!Number.isInteger(index)||index<0||index>=options.length))return bad("選択肢が正しくありません",400);
  if(!Number(poll.allow_multiple)&&selected.length>1)return bad("この投票では1つだけ選択できます",400);
  await run(stmt(env.DB_COMMUNITY,"DELETE FROM community_poll_votes WHERE poll_id=? AND user_id=?",x[1],u.id));
  for(const optionIndex of selected)await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_poll_votes(poll_id,option_index,user_id,created_at) VALUES(?,?,?,?)",x[1],optionIndex,u.id,now()));
  const votes=await all(stmt(env.DB_COMMUNITY,"SELECT option_index,COUNT(*) AS count FROM community_poll_votes WHERE poll_id=? GROUP BY option_index",x[1]));
  return json({ok:true,counts:Object.fromEntries(votes.map(row=>[String(row.option_index),Number(row.count||0)])),selected});
 }
 x=p.match(/^\/communities\/([^/]+)\/events$/);
 if(x&&m==="POST"){
  const b=await body(request),channelId=String(b.channelId||""),member=await first(stmt(env.DB_COMMUNITY,"SELECT cc.id,cc.name,cm.community_id,cr.permissions_json FROM community_channels cc JOIN community_members cm ON cm.community_id=cc.community_id LEFT JOIN community_roles cr ON cr.id=cm.role_id WHERE cc.id=? AND cc.community_id=? AND cm.user_id=?",channelId,x[1],u.id));
  if(!member)return bad("チャンネルを選択してください",403);
  const perms=JSON.parse(member.permissions_json||"{}");if(perms.sendMessages===false)return bad("イベントを作成する権限がありません",403);
  const title=String(b.title||"").trim().slice(0,120),description=String(b.description||"").trim().slice(0,1000),location=String(b.location||"").trim().slice(0,180),startsAt=Number(b.startsAt);
  if(!title||!Number.isFinite(startsAt)||startsAt<=0)return bad("イベント名と開催日時を入力してください",400);
  const eventId=id(),messageId=id(),ts=now(),endsAt=Number(b.endsAt)||null;
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_events(id,community_id,channel_id,created_by,title,description,location,starts_at,ends_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",eventId,x[1],channelId,u.id,title,description,location,startsAt,endsAt,ts));
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_messages(id,channel_id,author_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",messageId,channelId,u.id,"【イベント】"+title,"[]",null,JSON.stringify({eventId}),ts));
  const recipients=await all(stmt(env.DB_COMMUNITY,"SELECT user_id FROM community_members WHERE community_id=? AND user_id<>?",x[1],u.id));
  for(const recipient of recipients){const setting=await first(stmt(env.DB_COMMUNITY,"SELECT muted FROM community_channel_settings WHERE channel_id=? AND user_id=?",channelId,recipient.user_id));if(Number(setting?.muted)!==1)await notify(env,recipient.user_id,u.id,"community","新しいイベントが告知されました",{communityId:x[1],channelId,messageId,eventId});await broadcast(env,recipient.user_id,{type:"community_message",channelId,message:{id:messageId,text:"【イベント】"+title,ts,...realtimeSenderFields(u),eventId}})}
  return json({id:eventId,messageId,title,description,location,startsAt,endsAt},201);
 }
 x=p.match(/^\/community-events\/([^/]+)\/rsvp$/);
 if(x&&m==="POST"){
  const event=await first(stmt(env.DB_COMMUNITY,"SELECT e.id,e.community_id FROM community_events e JOIN community_members m ON m.community_id=e.community_id AND m.user_id=? WHERE e.id=?",u.id,x[1]));
  if(!event)return bad("イベントが見つからないか、参加権限がありません",404);
  const b=await body(request),status=String(b.status||"");
  if(!["going","interested","declined"].includes(status))return bad("参加状況が正しくありません",400);
  await run(stmt(env.DB_COMMUNITY,"INSERT INTO community_event_rsvps(event_id,user_id,status,updated_at) VALUES(?,?,?,?) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at",x[1],u.id,status,now()));
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT status,COUNT(*) AS count FROM community_event_rsvps WHERE event_id=? GROUP BY status",x[1]));
  return json({ok:true,counts:Object.fromEntries(rows.map(row=>[row.status,Number(row.count||0)])),status});
 }
 x=p.match(/^\/communities\/([^/]+)\/search$/);
 if(x&&m==="GET"){
  const member=await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_members WHERE community_id=? AND user_id=?",x[1],u.id));
  if(!member)return bad("コミュニティに参加していません",403);
  const q="%"+String(url.searchParams.get("q")||"").slice(0,100)+"%";
  const rows=await all(stmt(env.DB_COMMUNITY,"SELECT m.*,c.name AS channel_name FROM community_messages m JOIN community_channels c ON c.id=m.channel_id WHERE c.community_id=? AND m.body LIKE ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 50",x[1],q));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.author_id));
  return json(rows.map(row=>{const profileRow=profiles.get(String(row.author_id)),person=profileRow?profileFromRow(profileRow):null;return{id:row.id,chid:row.channel_id,channel:row.channel_name,name:person?.name||(row.author_id===u.id?u.name:"ユーザー"),handle:person?.handle||"",avatar:person?.avatar||"",bio:person?.bio||"",text:row.body,ts:row.created_at};}));
 }
 if(p==="/notification-settings"&&m==="GET")return json(await getNotificationSettings(env,u.id));
 if(p==="/notification-settings"&&m==="PUT"){
  const settings=await saveNotificationSettings(env,u.id,await body(request));
  return json(settings);
 }
 if(p==="/notifications"&&m==="GET"){
  const retentionCutoff=Date.now()-30*86400000;
  const after=String(url.searchParams.get("after")||""),afterId=String(url.searchParams.get("afterId")||"");
  const limit=Math.min(60,Math.max(1,Number(url.searchParams.get("limit")||30)));
  const rows=after
   ?await all(stmt(env.DB_SOCIAL,"SELECT * FROM notifications WHERE user_id=? AND created_at>=? AND (created_at>? OR (created_at=? AND id>?)) ORDER BY created_at ASC,id ASC LIMIT ?",u.id,retentionCutoff,after,after,afterId,limit+1))
   :await all(stmt(env.DB_SOCIAL,"SELECT * FROM notifications WHERE user_id=? AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT 30",u.id,retentionCutoff));
  const page=after?rows.slice(0,limit):rows,last=page[page.length-1];
  const next=after&&rows.length>limit&&last?{after:last.created_at,afterId:last.id}:null;
  const settings=await getNotificationSettings(env,u.id);
  const allowed=page.filter(row=>{
   const extra=JSON.parse(row.payload||"{}"),content=(String(row.body||"")+" "+String(extra.snippet||"")).toLowerCase();
   return settings.notificationPrefs[row.kind]!==false&&!settings.mutedWords.some(word=>content.includes(word));
  });
  const profiles=await getSupabaseProfiles(env,u._accessToken,allowed.map(row=>row.actor_id));
  const items=allowed.map(row=>{const extra=JSON.parse(row.payload||"{}"),profileRow=profiles.get(String(row.actor_id)),actor=profileRow?profileFromRow(profileRow):null;const text=row.kind==="follow"?((actor?.name||"ユーザー")+"さんがあなたをフォローしました"):row.body;return{...extra,id:row.id,text,actorId:row.actor_id,actorName:actor?.name||"",actorHandle:actor?.handle||"",actorAvatar:actor?.avatar||"",actorBio:actor?.bio||"",ts:row.created_at,read:!!row.read_at,kind:row.kind};});
  return json(after?{items,next}:items);
 }
 if(p==="/notifications/read"&&m==="POST"){
  // With ids, mark only those owned notifications; without ids, mark the current unread snapshot.
  // D1 permits 100 bound variables; the two fixed values leave room for at most 98 IDs.
  const readRequest=await body(request);
  let notificationIds=[];
  if(Object.prototype.hasOwnProperty.call(readRequest||{},"ids")){
   if(!Array.isArray(readRequest.ids)||!readRequest.ids.length||readRequest.ids.length>200)return bad("通知IDを1〜200件で指定してください",400);
   notificationIds=[...new Set(readRequest.ids.map(value=>String(value||"")).filter(value=>PROFILE_UUID.test(value)))];
   if(!notificationIds.length)return bad("通知IDが正しくありません",400);
  }else{
   const rows=await all(stmt(env.DB_SOCIAL,"SELECT id FROM notifications WHERE user_id=? AND read_at IS NULL ORDER BY created_at DESC",u.id));
   notificationIds=[...new Set(rows.map(row=>String(row.id||"")).filter(value=>PROFILE_UUID.test(value)))];
  }
  const readAt=now();
  let updated=0;
  for(let offset=0;offset<notificationIds.length;offset+=90){
   const batch=notificationIds.slice(offset,offset+90),placeholders=batch.map(()=>"?").join(",");
   const result=await run(stmt(env.DB_SOCIAL,
    "UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL AND id IN ("+placeholders+")",
    readAt,u.id,...batch
   ));
   updated+=Number(result?.meta?.changes||0);
  }
  if(notificationIds.length&&!await syncKuroLabNotificationReads(env,u.id,notificationIds)){
   console.warn("[kuro-sns-worker] local notification reads saved; KURO LAB mirror deferred",{userId:u.id,count:notificationIds.length});
  }
  return json({ok:true,updated,mirror:"best-effort"});
 }
 x=p.match(/^\/notifications\/([^/]+)\/read$/);
 if(x&&m==="POST"){
  const notificationId=String(x[1]||"");
  if(!PROFILE_UUID.test(notificationId))return bad("通知IDが正しくありません",400);
  const owned=await first(stmt(env.DB_SOCIAL,"SELECT id FROM notifications WHERE id=? AND user_id=? LIMIT 1",notificationId,u.id));
  if(!owned)return bad("通知が見つかりません",404);
  // Save the local read receipt first; bridge synchronization must not block the UI.
  const result=await run(stmt(env.DB_SOCIAL,"UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL",now(),notificationId,u.id));
  const updated=Number(result?.meta?.changes||0);
  if(!await syncKuroLabNotificationReads(env,u.id,[notificationId])){
   console.warn("[kuro-sns-worker] local notification read saved; KURO LAB mirror deferred",{userId:u.id,notificationId});
  }
  return json({ok:true,updated,mirror:"best-effort"});
 }
 x=p.match(/^\/users\/([^/]+)$/);
 if(x&&m==="GET"){
  const target=await resolveUserId(env,x[1],u._accessToken);
  if(!target)return bad("ユーザーが見つかりません",404);
  if(await blocked(env,u.id,target))return bad("ブロック中のユーザーです",403);
  const row=await getSupabaseProfile(env,u._accessToken,target);
  if(!row)return bad("ユーザーが見つかりません",404);
  const person=profileFromRow(row);
  const [socialCounts,postCount]=await Promise.all([
   first(stmt(env.DB_SOCIAL,"SELECT (SELECT COUNT(*) FROM follows WHERE followed_id=?) AS followers,(SELECT COUNT(*) FROM follows WHERE follower_id=?) AS following",target,target)),
   first(stmt(env.DB_POSTS,"SELECT COUNT(*) AS posts FROM posts WHERE author_id=? AND parent_id IS NULL",target))
  ]);
  const relation=!!await first(stmt(env.DB_SOCIAL,"SELECT 1 FROM follows WHERE follower_id=? AND followed_id=?",u.id,target));
  return json({...person,followers:Number(socialCounts?.followers||0),following:Number(socialCounts?.following||0),posts:Number(postCount?.posts||0),isMe:target===u.id,isFollowing:relation});
 }
 x=p.match(/^\/users\/([^/]+)\/(followers|following)$/);
 if(x&&m==="GET"){
  const target=await resolveUserId(env,x[1],u._accessToken);
  if(!target)return bad("ユーザーが見つかりません",404);
  if(await blocked(env,u.id,target))return bad("ブロック中のユーザーです",403);
  const isFollowers=x[2]==="followers";
  const rows=await all(stmt(env.DB_SOCIAL,
   isFollowers
    ? "SELECT follower_id AS user_id FROM follows WHERE followed_id=? ORDER BY created_at DESC LIMIT 100"
    : "SELECT followed_id AS user_id FROM follows WHERE follower_id=? ORDER BY created_at DESC LIMIT 100",
   target
  ));
  const visibleIds=[];
  for(const row of rows){
   const personId=String(row.user_id||"");
   if(personId&&!await blocked(env,u.id,personId))visibleIds.push(personId);
  }
  const people=await getSupabaseProfiles(env,u._accessToken,visibleIds);
  return json(visibleIds.map(personId=>people.get(personId)).filter(Boolean).map(profileFromRow));
 }
 x=p.match(/^\/users\/([^/]+)\/follow$/);
 if(x&&(m==="PUT"||m==="DELETE")){const target=await resolveUserId(env,x[1],u._accessToken);if(!target)return bad("ユーザーが見つかりません",404);if(target===u.id)return bad("自分自身はフォローできません");if(await blocked(env,u.id,target))return bad("ブロック関係があるため操作できません",403);if(m==="PUT"){const inserted=await first(stmt(env.DB_SOCIAL,"INSERT OR IGNORE INTO follows(follower_id,followed_id,created_at) VALUES(?,?,?) RETURNING follower_id",u.id,target,now()));if(inserted)await notify(env,target,u.id,"follow","新しいフォローがあります");}else await run(stmt(env.DB_SOCIAL,"DELETE FROM follows WHERE follower_id=? AND followed_id=?",u.id,target));return json({ok:true});}
 if(p==="/followed-users"&&m==="GET"){
  const followingIds=[...await getSupabaseFollowingIds(env,u._accessToken,u.id)];
  if(!followingIds.length)return json([]);
  const profiles=await getSupabaseProfiles(env,u._accessToken,followingIds);
  const blockedIds=new Set();
  for(let offset=0;offset<followingIds.length;offset+=300){
   const chunk=followingIds.slice(offset,offset+300),marks=chunk.map(()=>"?").join(",");
   const rows=await all(stmt(env.DB_SOCIAL,
    "SELECT blocker_id,blocked_id FROM blocks WHERE (blocker_id=? AND blocked_id IN ("+marks+")) OR (blocked_id=? AND blocker_id IN ("+marks+"))",
    u.id,...chunk,u.id,...chunk
   ));
   for(const row of rows)blockedIds.add(String(row.blocker_id)===u.id?String(row.blocked_id):String(row.blocker_id));
  }
  const query=String(url.searchParams.get("q")||"").trim().toLocaleLowerCase();
  const people=followingIds.filter(target=>target!==u.id&&!blockedIds.has(target)&&profiles.has(target)).map(target=>{
   const person=profileFromRow(profiles.get(target));
   return {...person,isFollowing:true};
  }).filter(person=>!query||person.name.toLocaleLowerCase().includes(query)||person.handle.toLocaleLowerCase().includes(query));
  people.sort((a,b)=>a.name.localeCompare(b.name));
  return json(people);
 }
 if(p==="/users"&&m==="GET"){
  const rawQuery=String(url.searchParams.get("q")||"").trim().slice(0,80);
  const safeQuery=rawQuery.replace(/[^\p{L}\p{N}_ -]/gu," ").replace(/\s+/g," ").trim();
  const params=new URLSearchParams({select:PROFILE_COLUMNS,order:"updated_at.desc",limit:"50"});
  if(safeQuery)params.set("or","(username.ilike.*"+safeQuery+"*,display_name.ilike.*"+safeQuery+"*)");
  const [people,followingIds]=await Promise.all([
   supabaseRest(env,u._accessToken,"profiles?"+params.toString()),
   getSupabaseFollowingIds(env,u._accessToken,u.id)
  ]);
  const visible=[];
  for(const row of Array.isArray(people)?people:[]){
   if(String(row.id)===u.id||await blocked(env,u.id,String(row.id)))continue;
   visible.push({...profileFromRow(row),isFollowing:followingIds.has(String(row.id))});
  }
  return json(visible);
 }
 if(p==="/trends"&&m==="GET"){
  const rows=await all(stmt(env.DB_POSTS,"SELECT body,created_at FROM posts WHERE parent_id IS NULL ORDER BY created_at DESC LIMIT 1500"));
  const counts=new Map(),recentCounts=new Map(),dayAgo=Date.now()-86400000;
  for(const row of rows){
   const stamp=Date.parse(String(row.created_at||""))||Number(row.created_at)||0;
   for(const tag of extractHashtags(row.body)){
    counts.set(tag,(counts.get(tag)||0)+1);
    if(stamp>=dayAgo)recentCounts.set(tag,(recentCounts.get(tag)||0)+1);
   }
  }
  return json([...counts.entries()].sort((a,b)=>(recentCounts.get(b[0])||0)-(recentCounts.get(a[0])||0)||b[1]-a[1]).slice(0,10).map(([tag,count])=>({tag:"#"+tag,count,recentCount:recentCounts.get(tag)||0})));
 }
 if(p==="/blocked-users"&&m==="GET"){
  const rows=await all(stmt(env.DB_SOCIAL,"SELECT blocked_id FROM blocks WHERE blocker_id=? ORDER BY created_at DESC",u.id));
  const profiles=await getSupabaseProfiles(env,u._accessToken,rows.map(row=>row.blocked_id));
  return json(rows.map(row=>{const person=profiles.get(String(row.blocked_id));const data=person?profileFromRow(person):null;return{id:row.blocked_id,name:data?.name||"ユーザー",handle:data?.handle||"",avatar:data?.avatar||"",bio:data?.bio||""};}));
 }
 if(p==="/reports"&&m==="GET"){const rows=await all(stmt(env.DB_SOCIAL,"SELECT * FROM reports WHERE reporter_id=? ORDER BY created_at DESC LIMIT 100",u.id));return json(rows);}
 x=p.match(/^\/users\/([^/]+)\/block$/);
 if(x&&(m==="PUT"||m==="DELETE")){if(m==="PUT")await run(stmt(env.DB_SOCIAL,"INSERT OR IGNORE INTO blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)",u.id,x[1],now()));else await run(stmt(env.DB_SOCIAL,"DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?",u.id,x[1]));return json({ok:true});}
 if(p==="/reports"&&m==="POST"){const b=await body(request);await run(stmt(env.DB_SOCIAL,"INSERT INTO reports(id,reporter_id,target_type,target_id,reason,created_at) VALUES(?,?,?,?,?,?)",id(),u.id,String(b.type||"post"),String(b.id||""),String(b.reason||"その他").slice(0,500),now()));return json({ok:true},201);}
  if(p==="/uploads"&&m==="POST"){
   if(!env.CLOUDINARY_CLOUD_NAME||!env.CLOUDINARY_UPLOAD_PRESET)return bad("Cloudinary設定が未完了です",503);
   const contentType=String(request.headers.get("content-type")||"application/octet-stream").split(";")[0].trim().toLowerCase();
   const isVideo=contentType.startsWith("video/");
   if(isVideo&&!VIDEO_POST_MIME_TYPES.has(contentType))return bad("動画はMP4・WebM・MOVに対応しています",415);
   const fileBytes=await request.arrayBuffer();
   if(!fileBytes.byteLength)return bad("アップロードするファイルが空です",400);
   if(isVideo&&fileBytes.byteLength>50*1024*1024)return bad("動画は50MB以下にしてください",413);
   const form=new FormData();
   form.append("file",new Blob([fileBytes],{type:contentType}));
   form.append("upload_preset",env.CLOUDINARY_UPLOAD_PRESET);
    form.append("folder","kurosns/user-media-30d");
    form.append("tags","kurosns_retention_30d");
    form.append("context","app=kurosns|retention=30_days");
   const r=await fetch("https://api.cloudinary.com/v1_1/"+env.CLOUDINARY_CLOUD_NAME+"/auto/upload",{method:"POST",body:form});
   const data=await parse(r);
   if(!r.ok)return bad("Cloudinaryへのアップロードに失敗しました",502);
   if(!data.secure_url)return bad("CloudinaryからメディアURLが返されませんでした",502);
   const resourceType=String(data.resource_type||(isVideo?"video":""));
   if(isVideo&&resourceType!=="video")return bad("Cloudinaryで動画として保存できませんでした",502);
   const uploadedAt=Date.parse(String(data.created_at||""))||now();
    if(data.public_id&&data.resource_type)await enqueueCloudinaryUpload(env,data,uploadedAt);
    return json({url:data.secure_url,resourceType,format:String(data.format||""),bytes:Number(data.bytes||fileBytes.byteLength),publicId:String(data.public_id||""),assetId:String(data.asset_id||""),createdAt:uploadedAt});
  }
 return bad("未対応のAPIルートです: "+m+" "+p,404);
}
export async function handleKuroAdminUserSocialStats(request, env = {}) {
  if (request.method !== "POST") return bad("POST required", 405);
  const secret = String(env?.KURO_SNS_NOTIFICATION_SECRET || "");
  if (!secret) return bad("Admin statistics bridge is not configured", 503);

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 4096) return bad("Request too large", 413);
  const timestamp = String(request.headers.get("x-kuro-sns-timestamp") || "");
  const signature = String(request.headers.get("x-kuro-sns-signature") || "").toLowerCase();
  const timestampNumber = Number(timestamp);
  if (!/^[0-9]{10,16}$/.test(timestamp) ||
      !Number.isFinite(timestampNumber) ||
      Math.abs(Date.now() - timestampNumber) > 300000 ||
      !/^[a-f0-9]{64}$/.test(signature)) {
    return bad("Invalid bridge signature", 401);
  }
  const expected = await hmacSha256Hex(secret, timestamp + "." + raw);
  if (!safeHexEqual(signature, expected)) return bad("Invalid bridge signature", 401);

  let input;
  try { input = raw ? JSON.parse(raw) : {}; } catch { return bad("Invalid JSON body", 400); }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      input.action !== "get_user_social_stats" ||
      !PROFILE_UUID.test(String(input.user_id || ""))) {
    return bad("Invalid social statistics request", 400);
  }
  const userId = String(input.user_id);
  const requiredBindings = ["DB_POSTS", "DB_COMMENTS", "DB_LIKES", "DB_SOCIAL", "DB_DM", "DB_GROUP"];
  if (requiredBindings.some(name => !env[name] || typeof env[name].prepare !== "function")) {
    return bad("SNS statistics database is unavailable", 503);
  }

  try {
    const [
      postsRow, postRepliesRow, commentsRow, postIds, commentIds,
      likesGivenRow, followRow, directMessagesRow, groupMessagesRow,
      groupsJoinedRow, conversationsRow
    ] = await Promise.all([
      first(stmt(env.DB_POSTS, "SELECT COUNT(*) AS total FROM posts WHERE author_id=? AND parent_id IS NULL", userId)),
      first(stmt(env.DB_POSTS, "SELECT COUNT(*) AS total FROM posts WHERE author_id=? AND parent_id IS NOT NULL", userId)),
      first(stmt(env.DB_COMMENTS, "SELECT COUNT(*) AS total FROM comments WHERE author_id=?", userId)),
      all(stmt(env.DB_POSTS, "SELECT id FROM posts WHERE author_id=?", userId)),
      all(stmt(env.DB_COMMENTS, "SELECT id FROM comments WHERE author_id=?", userId)),
      first(stmt(env.DB_LIKES,
        "SELECT (SELECT COUNT(*) FROM post_reactions WHERE user_id=? AND reaction='like') + " +
        "(SELECT COUNT(*) FROM comment_reactions WHERE user_id=? AND reaction='like') AS total",
        userId, userId)),
      first(stmt(env.DB_SOCIAL,
        "SELECT (SELECT COUNT(*) FROM follows WHERE followed_id=?) AS followers, " +
        "(SELECT COUNT(*) FROM follows WHERE follower_id=?) AS following",
        userId, userId)),
      first(stmt(env.DB_DM,
        "SELECT COUNT(*) AS total FROM direct_messages WHERE sender_id=? AND deleted_at IS NULL AND json_extract(payload,'$.callHistory') IS NULL", userId)),
      first(stmt(env.DB_GROUP,
        "SELECT COUNT(*) AS total FROM group_messages WHERE sender_id=? AND deleted_at IS NULL " +
        "AND json_extract(payload,'$.systemEvent') IS NULL", userId)),
      first(stmt(env.DB_GROUP,
        "SELECT COUNT(*) AS total FROM group_members WHERE user_id=? AND left_at IS NULL", userId)),
      first(stmt(env.DB_DM,
        "SELECT COUNT(DISTINCT conversation_id) AS total FROM direct_participants WHERE user_id=?", userId))
    ]);

    const countReceivedLikes = async (table, idColumn, rows) => {
      const ids = rows.map(row => String(row?.id || "")).filter(Boolean);
      if (!ids.length) return 0;
      const row = await first(stmt(env.DB_LIKES,
        "SELECT COUNT(*) AS total FROM " + table + " WHERE reaction='like' " +
        "AND " + idColumn + " IN (SELECT value FROM json_each(?))",
        JSON.stringify(ids)));
      return Number(row?.total || 0);
    };
    const [postLikesReceived, commentLikesReceived] = await Promise.all([
      countReceivedLikes("post_reactions", "post_id", postIds),
      countReceivedLikes("comment_reactions", "comment_id", commentIds)
    ]);

    return json({
      ok: true,
      social: {
        available: true,
        posts: Number(postsRow?.total || 0),
        replies: Number(postRepliesRow?.total || 0) + Number(commentsRow?.total || 0),
        likes_given: Number(likesGivenRow?.total || 0),
        likes_received: postLikesReceived + commentLikesReceived,
        followers: Number(followRow?.followers || 0),
        following: Number(followRow?.following || 0),
        direct_messages_sent: Number(directMessagesRow?.total || 0),
        group_messages_sent: Number(groupMessagesRow?.total || 0),
        groups_joined: Number(groupsJoinedRow?.total || 0),
        direct_conversations: Number(conversationsRow?.total || 0),
        source: "kurosns-live-d1"
      }
    });
  } catch (error) {
    console.error("[KURO SNS] admin social statistics query failed", String(error?.message || error).slice(0, 180));
    return bad("SNS statistics query failed", 503);
  }
}



async function handleMarketNewsDelivery(payload,env){
 const articleId=String(payload.articleId||"").trim().slice(0,100);
 const title=String(payload.title||"").trim().slice(0,300);
 const summary=String(payload.summary||"").trim().slice(0,1800);
 const articleBody=String(payload.body||"").trim().slice(0,10000);
 const category=String(payload.category||"ニュース").trim().slice(0,60)||"ニュース";
 const importance=String(payload.importance||"normal").trim().slice(0,24)||"normal";
 const publishedAt=String(payload.publishedAt||"").slice(0,64);
 const postEnabled=payload.postEnabled===true;
 const chatEnabled=payload.chatEnabled===true;
 if(!/^[A-Za-z0-9_-]{1,100}$/.test(articleId)||!title||(!summary&&!articleBody))return bad("Invalid Market News article",400);
 if(!postEnabled&&!chatEnabled)return json({ok:true,skipped:true,reason:"all_delivery_disabled",chatDelivered:0,chatFailed:0});
 if(!env.DB_SOCIAL||(postEnabled&&!env.DB_POSTS)||(chatEnabled&&!env.DB_DM))return bad("Market News delivery database is unavailable",503);
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)return bad("Supabase public profile access is unavailable",503);
 const publicToken=String(env.SUPABASE_ANON_KEY);
 const configuredUserId=String(env.KURO_MARKET_NEWS_USER_ID||"").trim();
 let officialRow=null;
 if(PROFILE_UUID.test(configuredUserId))officialRow=await getSupabaseProfile(env,publicToken,configuredUserId);
 if(!officialRow)officialRow=await getSupabaseProfileByUsername(env,publicToken,"kuro_market_news");
 if(!officialRow||!PROFILE_UUID.test(String(officialRow.id||"")))return bad("KURO MARKET NEWS account was not found",503);
 const authorId=String(officialRow.id),author=profileFromRow(officialRow),createdAt=now();
 const postText=[title,summary,articleBody].filter(Boolean).join("\n\n").slice(0,10000);
 const messageText=[title,summary,articleBody].filter(Boolean).join("\n\n").slice(0,10000);
 await run(stmt(env.DB_SOCIAL,
  "CREATE TABLE IF NOT EXISTS market_news_deliveries(article_id TEXT PRIMARY KEY,post_id TEXT NOT NULL,post_status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)"
 ));
 await run(stmt(env.DB_SOCIAL,
  "INSERT OR IGNORE INTO market_news_official_profile(id,display_name,bio,avatar_url,website,updated_at) VALUES(1,'KURO MARKET NEWS','KURO MARKET公式ニュースアカウント','','',?)",
  createdAt
 ));
 const candidatePostId=id();
 await run(stmt(env.DB_SOCIAL,
  "INSERT OR IGNORE INTO market_news_deliveries(article_id,post_id,post_status,created_at,updated_at) VALUES(?,?,'pending',?,?)",
  articleId,candidatePostId,createdAt,createdAt
 ));
 const delivery=await first(stmt(env.DB_SOCIAL,
  "SELECT post_id,post_status FROM market_news_deliveries WHERE article_id=? LIMIT 1",articleId
 ));
 if(!delivery||!delivery.post_id)return bad("Market News delivery record could not be created",503);
 const postId=String(delivery.post_id);
 let postDelivered=false;
 if(postEnabled){
  const existing=await first(stmt(env.DB_POSTS,"SELECT id FROM posts WHERE id=? AND author_id=? LIMIT 1",postId,authorId));
  if(!existing){
   await run(stmt(env.DB_POSTS,
    "INSERT OR IGNORE INTO posts(id,author_id,parent_id,quote_post_id,body,media_json,payload,created_at,updated_at) VALUES(?,?,NULL,NULL,?,'[]',?,?,?)",
    postId,authorId,postText,JSON.stringify({source:"kuro-market-news",articleId,category,importance,publishedAt}),createdAt,createdAt
   ));
  }
  const stored=await first(stmt(env.DB_POSTS,"SELECT id FROM posts WHERE id=? AND author_id=? LIMIT 1",postId,authorId));
  if(!stored)return bad("Market News post could not be saved",503);
  await run(stmt(env.DB_SOCIAL,
   "UPDATE market_news_deliveries SET post_status='delivered',updated_at=? WHERE article_id=?",
   now(),articleId
  ));
  postDelivered=true;
 }
 let chatDelivered=0,chatFailed=0,followers=[];
 if(postDelivered||chatEnabled){
  try{
   const query=new URLSearchParams({select:"follower_id",following_id:"eq."+authorId,order:"created_at.desc",limit:"1000"});
   const rows=await supabaseRest(env,publicToken,"follows?"+query.toString());
   followers=[...new Set((Array.isArray(rows)?rows:[]).map(row=>String(row.follower_id||"")).filter(value=>PROFILE_UUID.test(value)&&value!==authorId))];
  }catch(error){
   console.error("[KURO MARKET NEWS] follower list lookup failed",String(error?.message||error).slice(0,160));
   if(chatEnabled)chatFailed=1;
  }
 }
 const realtimePost=postDelivered?{
  type:"post",
  eventId:"market-news-post:"+articleId,
  post:{id:postId,uid:authorId,name:author.name,handle:author.handle,avatar:author.avatar||"",bio:author.bio||"",text:postText,media:[],img:"",ts:createdAt,likes:0,reposts:0,liked:false,reposted:false,mine:false,replies:0}
 }:null;
 for(const followerId of followers){
  try{
   if(await blocked(env,authorId,followerId)||await blocked(env,followerId,authorId))continue;
   if(realtimePost)await broadcast(env,followerId,realtimePost);
   if(!chatEnabled)continue;
   const conversation=await first(stmt(env.DB_DM,
    "SELECT c.id FROM direct_conversations c JOIN direct_participants author ON author.conversation_id=c.id JOIN direct_participants follower ON follower.conversation_id=c.id WHERE author.user_id=? AND follower.user_id=? AND c.kind='direct' ORDER BY c.updated_at DESC,c.created_at DESC LIMIT 1",
    authorId,followerId
   ));
   let conversationId=String(conversation?.id||"");
   if(!conversationId){
    conversationId=id();
    await run(stmt(env.DB_DM,
     "INSERT INTO direct_conversations(id,kind,title,created_by,created_at,updated_at,payload) VALUES(?,'direct',NULL,?,?,?,'{}')",
     conversationId,authorId,createdAt,createdAt
    ));
    await run(stmt(env.DB_DM,
     "INSERT INTO direct_participants(conversation_id,user_id,joined_at) VALUES(?,?,?),(?,?,?)",
     conversationId,authorId,createdAt,conversationId,followerId,createdAt
    ));
   }
   const existingMessage=await first(stmt(env.DB_DM,
    "SELECT id FROM direct_messages WHERE conversation_id=? AND sender_id=? AND json_valid(payload)=1 AND json_extract(payload,'$.marketNews.articleId')=? LIMIT 1",
    conversationId,authorId,articleId
   ));
   if(existingMessage){chatDelivered++;continue;}
   const messageId=id(),messageAt=now();
   const marketNews={articleId,title,category,importance,publishedAt,postId:postDelivered?postId:null};
   await run(stmt(env.DB_DM,
    "INSERT INTO direct_messages(id,conversation_id,sender_id,body,media_json,reply_to,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",
    messageId,conversationId,authorId,messageText,"[]",null,JSON.stringify({marketNews}),messageAt
   ));
   await run(stmt(env.DB_DM,"UPDATE direct_conversations SET updated_at=? WHERE id=?",messageAt,conversationId));
   try{
    await notify(env,followerId,authorId,"dm","KURO MARKETから新しいニュースが届きました",{conversationId,marketNews:true,marketNewsArticleId:articleId,handle:author.handle});
   }catch(error){
    console.warn("[KURO MARKET NEWS] DM notification failed after message save",String(error?.message||error).slice(0,120));
   }
   await broadcast(env,followerId,{
    type:"message",
    conversationId,
    group:false,
    message:{id:messageId,senderId:authorId,name:author.name,handle:author.handle,avatar:author.avatar||"",text:messageText,media:[],img:"",ts:messageAt,marketNews}
   });
   chatDelivered++;
  }catch(error){
   chatFailed++;
   console.error("[KURO MARKET NEWS] follower delivery failed",{followerId,error:String(error?.message||error).slice(0,160)});
  }
 }
 return json({ok:true,articleId,postId:postDelivered?postId:null,delivered:postDelivered?1:0,chatDelivered,chatFailed});
}

async function handleInternalMarketNews(request,env){
 const secrets=[...new Set([env?.KURO_SNS_NOTIFICATION_SECRET,env?.KURO_MARKET_NEWS_SECRET].map(value=>String(value||"").trim()).filter(Boolean))];
 if(!secrets.length)return bad("Market News bridge is not configured",503);
 if(request.method!=="POST")return bad("POST required",405);
 const raw=await request.text();
 if(new TextEncoder().encode(raw).byteLength>20000)return bad("Request too large",413);
 const timestamp=String(request.headers.get("x-kuro-market-timestamp")||"");
 const signature=String(request.headers.get("x-kuro-market-signature")||"").toLowerCase();
 const stamp=Number(timestamp);
 if(!/^\d{10,16}$/.test(timestamp)||!Number.isFinite(stamp)||Math.abs(Date.now()-stamp)>5*60*1000||!/^[a-f0-9]{64}$/.test(signature))return bad("Invalid Market News signature",401);
 let signatureValid=false;
 for(const secret of secrets){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const signed=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode("kuro-market-news:v1\n"+timestamp+"\n"+raw)));
  const expected=Array.from(signed,b=>b.toString(16).padStart(2,"0")).join("");
  let diff=0;for(let i=0;i<64;i++)diff|=expected.charCodeAt(i)^signature.charCodeAt(i);
  if(diff===0)signatureValid=true;
 }
 if(!signatureValid)return bad("Invalid Market News signature",401);
 let payload;try{payload=raw?JSON.parse(raw):{}}catch{return bad("Invalid JSON",400)}
 const action=String(payload.action||"");
 const db=env.DB_SOCIAL;
 if(!db)return bad("Social database is unavailable",503);
 await run(stmt(db,"CREATE TABLE IF NOT EXISTS market_news_official_profile(id INTEGER PRIMARY KEY CHECK(id=1),display_name TEXT NOT NULL DEFAULT 'KURO MARKET NEWS',bio TEXT NOT NULL DEFAULT '',avatar_url TEXT NOT NULL DEFAULT '',website TEXT NOT NULL DEFAULT '',updated_at INTEGER NOT NULL)"));
 await run(stmt(db,"INSERT OR IGNORE INTO market_news_official_profile(id,display_name,bio,avatar_url,website,updated_at) VALUES(1,'KURO MARKET NEWS','KURO MARKET公式ニュースアカウント','','',?)",now()));
 if(action==="get_profile"){
  const row=await first(stmt(db,"SELECT display_name,bio,avatar_url,website FROM market_news_official_profile WHERE id=1"));
  return json({ok:true,profile:{username:"kuro_market_news",display_name:String(row?.display_name||"KURO MARKET NEWS"),bio:String(row?.bio||""),avatar_url:String(row?.avatar_url||""),website:String(row?.website||"")}});
 }
 if(action==="update_profile"){
  const displayName=String(payload.displayName||"").trim().slice(0,60),bio=String(payload.bio||"").trim().slice(0,500);
  const avatarUrl=String(payload.avatarUrl||"").trim().slice(0,2048),website=String(payload.website||"").trim().slice(0,2048);
  for(const value of [avatarUrl,website])if(value){let parsed;try{parsed=new URL(value)}catch{return bad("Invalid profile URL",400)}if(parsed.protocol!=="https:")return bad("Profile URLs must use HTTPS",400)}
  if(!displayName)return bad("Display name is required",400);
  await run(stmt(db,"UPDATE market_news_official_profile SET display_name=?,bio=?,avatar_url=?,website=?,updated_at=? WHERE id=1",displayName,bio,avatarUrl,website,now()));
  return json({ok:true,profile:{username:"kuro_market_news",display_name:displayName,bio,avatar_url:avatarUrl,website}});
 }
 if(action==="publish"||(!action&&payload.articleId))return await handleMarketNewsDelivery(payload,env);
 return bad("Unsupported Market News action",400);
}

export default {async fetch(request,env,ctx){
 const url=new URL(request.url);
 try{
  if(request.method==="OPTIONS")return corsPreflight(request,env);
  if(url.pathname==="/api/supabase-proxy"||url.pathname.startsWith("/api/supabase-proxy/"))return cors(await handleSupabaseProxy(request,env),request,env);
  if(url.pathname==="/api/auth-gate")return cors(await handleAuthGate(request,env),request,env);
  if(url.pathname==="/api/health")return cors(json({app:"kuro-sns",status:"ok",backend:"cloudflare-d1",auth:"supabase"}),request,env);
  if(url.pathname==="/api/notifications/read-sync")return cors(await handleKuroLabReadSync(request,env),request,env);
  if(url.pathname==="/api/admin/user-social-stats")return cors(await handleKuroAdminUserSocialStats(request,env),request,env);
  if(url.pathname==="/api/internal/market-news")return cors(await handleInternalMarketNews(request,env),request,env);
  if(url.pathname==="/api/hashtags/suggest"&&request.method==="GET"){
   const query=normalizeHashtag(url.searchParams.get("q")||"").slice(0,30);
   const rows=await all(stmt(env.DB_POSTS,"SELECT body FROM posts WHERE parent_id IS NULL ORDER BY created_at DESC LIMIT 1500"));
   const counts=new Map();
   for(const row of rows)for(const tag of extractHashtags(row.body)){
    if(query&&!tag.startsWith(query))continue;
    counts.set(tag,(counts.get(tag)||0)+1);
   }
   return cors(json([...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,8).map(([tag,count])=>({tag,count}))),request,env);
  }
  const publicProfileMatch=url.pathname.match(/^\/api\/public\/users\/([^/]+)$/);
  if(publicProfileMatch&&request.method==="GET"){
   const target=String(publicProfileMatch[1]||"");
   if(!PROFILE_UUID.test(target))return cors(bad("ユーザーIDが正しくありません",400),request,env);
   const counts=await first(stmt(env.DB_SOCIAL,
    "SELECT (SELECT COUNT(*) FROM follows WHERE followed_id=?) AS followers,(SELECT COUNT(*) FROM follows WHERE follower_id=?) AS following",
    target,target
   ));
   return cors(json({followers:Number(counts?.followers||0),following:Number(counts?.following||0)}),request,env);
  }
  const user=await auth(request,env);
  const realtime=url.pathname.match(/^\/api\/realtime\/(user|dm|group|channel):([A-Za-z0-9_-]+)$/);
  if(realtime){
   if(!env.REALTIME)return bad("Durable Objectsのバインディングが未設定です",503);
   const [,kind,roomId]=realtime;
   let allowed=false;
   if(kind==="user")allowed=roomId===user.id;
   if(kind==="dm")allowed=!!await first(stmt(env.DB_DM,"SELECT 1 FROM direct_participants WHERE conversation_id=? AND user_id=?",roomId,user.id));
   if(kind==="group")allowed=!!await first(stmt(env.DB_GROUP,"SELECT 1 FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL",roomId,user.id));
   if(kind==="channel")allowed=!!await first(stmt(env.DB_COMMUNITY,"SELECT 1 FROM community_channels c JOIN community_members m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?",roomId,user.id));
   if(!allowed)return bad("リアルタイムルームに参加していません",403);
   const roomName=kind==="user"?"user:"+roomId:kind+":"+roomId;
   const stub=env.REALTIME.get(env.REALTIME.idFromName(roomName));
   const target=new URL(request.url);target.pathname="/ws";target.searchParams.set("userId",user.id);
   return await stub.fetch(new Request(target.toString(),request));
  }
  return cors(await route(request,env,user,ctx),request,env);
 }catch(e){
  console.error("[kuro-sns-worker] request failed",{path:url.pathname,method:request.method,error:String(e?.message||e),stack:String(e?.stack||"").slice(0,1800)});
  try{return cors(json({error:e.message||"Internal Server Error"},e.status||500),request,env);}
  catch(corsError){console.error("[kuro-sns-worker] error response failed",String(corsError?.message||corsError));return json({error:"Internal Server Error"},500);}
 }
 },
 async scheduled(controller,env){
  const currentTime=Date.now();
  if(env.DB_SOCIAL){
   const storyCutoff=currentTime-30*86400000;
   const expiredStories=await all(stmt(env.DB_SOCIAL,"SELECT id,media_json,created_at FROM stories WHERE created_at<=? ORDER BY created_at ASC LIMIT 500",storyCutoff));
   for(const story of expiredStories)await enqueueCloudinaryMediaValue(env,story.media_json,Number(story.created_at||0)+CLOUDINARY_MEDIA_RETENTION_MS,"story");
   for(let offset=0;offset<expiredStories.length;offset+=80){
    const ids=expiredStories.slice(offset,offset+80).map(row=>String(row.id)).filter(Boolean);
    if(!ids.length)continue;
    await deleteRetentionRows(env.DB_LIKES,"story_reactions","story_id",ids);
    await deleteRetentionRows(env.DB_SOCIAL,"story_views","story_id",ids);
    await deleteRetentionRows(env.DB_SOCIAL,"stories","id",ids);
   }
   const notificationCutoff=currentTime-30*86400000;
   await run(stmt(env.DB_SOCIAL,"DELETE FROM notifications WHERE created_at<?",notificationCutoff));
  }
  const cleaned=await cleanupRetentionData(env,currentTime);
  if(Object.values(cleaned).some(value=>value>0))console.info("[kuro-sns-retention] cleanup completed",cleaned);
   const media=await deleteExpiredCloudinaryMedia(env,currentTime);
   if(media.deleted||media.pending)console.info("[kuro-sns-retention] Cloudinary media cleanup",media);
 }
 };
export class RealtimeHub {
 constructor(state,env){this.state=state;this.env=env;this.sessions=new Map();}
 async fetch(request){
  const path=new URL(request.url).pathname;
  if(request.method==="POST"&&path==="/issue"){
   const input=await request.json().catch(()=>null);
   const identityHash=String(input?.identityHash||""),authAction=String(input?.authAction||""),token=String(input?.token||"");
   if(!/^[a-f0-9]{64}$/.test(identityHash)||!["login","register"].includes(authAction)||!/^[a-f0-9]{64}$/.test(token))return json({success:false,error:"invalid_auth_gate_request"},400);
   const tokenHash=await sha256Hex("kuro-auth-token:"+token),now=Date.now(),expiresAt=now+120000;
   const result=await this.state.storage.transaction(async tx=>{
    const current=await tx.get("auth:attempts");
    const active=!!(current&&Number.isFinite(current.windowStartedAt)&&now-current.windowStartedAt<600000);
    const attempts=active?Number(current.attempts||0)+1:1;
    const windowStartedAt=active?current.windowStartedAt:now;
    await tx.put("auth:attempts",{windowStartedAt,attempts});
    const existing=await tx.list({prefix:"auth:token:"});
    for(const [key,value] of existing)if(!value||Number(value.expiresAt)<=now)await tx.delete(key);
    if(attempts>8)return {limited:true};
    await tx.put("auth:token:"+tokenHash,{identityHash,authAction,expiresAt});
    return {limited:false};
   });
   if(result.limited)return json({success:false,error:"rate_limited",message:"試行回数が多すぎます。10分ほど待ってから再度お試しください。"},429);
   return json({success:true,token,expiresAt});
  }
  if(request.method==="POST"&&path==="/consume"){
   const input=await request.json().catch(()=>null);
   const identityHash=String(input?.identityHash||""),authAction=String(input?.authAction||""),token=String(input?.token||"").toLowerCase();
   if(!/^[a-f0-9]{64}$/.test(identityHash)||!["login","register"].includes(authAction)||!/^[a-f0-9]{64}$/.test(token))return json({success:false,error:"auth_gate_token_invalid"},403);
   const tokenHash=await sha256Hex("kuro-auth-token:"+token),now=Date.now();
   const consumed=await this.state.storage.transaction(async tx=>{
    const key="auth:token:"+tokenHash,record=await tx.get(key);
    if(!record||record.authAction!==authAction||record.identityHash!==identityHash||Number(record.expiresAt)<=now)return false;
    await tx.delete(key);
    return true;
   });
   return consumed?json({success:true,source:"durable-object"}):json({success:false,error:"auth_gate_token_invalid",message:"認証の有効期限が切れたか、確認情報が無効です。もう一度お試しください。"},403);
  }
  if(request.method==="POST"&&path==="/publish"){
   const event=await request.json().catch(()=>null);
   if(!event||typeof event!=="object"||Array.isArray(event))return json({ok:false,error:"invalid_event"},400);
   const packet=JSON.stringify({...event,eventId:String(event.eventId||id()),at:Date.now()});
   for(const socket of this.sessions.keys())if(socket.readyState===1)try{socket.send(packet)}catch{}
   return json({ok:true});
  }
  if(request.headers.get("Upgrade")!=="websocket")return new Response("WebSocket required",{status:426});
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];server.accept();
  const userId=new URL(request.url).searchParams.get("userId")||"anonymous";
  this.sessions.set(server,{userId});server.addEventListener("message",event=>{let data;try{data=JSON.parse(event.data)}catch{return;}if(data.type==="ping")server.send(JSON.stringify({type:"pong",at:Date.now()}));if(data.type==="typing"||data.type==="presence"){const packet=JSON.stringify({...data,userId,at:Date.now()});for(const [socket,meta] of this.sessions)if(socket!==server&&socket.readyState===1)try{socket.send(packet)}catch{}}});
  const cleanup=()=>this.sessions.delete(server);server.addEventListener("close",cleanup);server.addEventListener("error",cleanup);
  return new Response(null,{status:101,webSocket:client,headers:{"Sec-WebSocket-Protocol":"kuro-sns"}});
 }
}