import {
  marketJson, marketParseJson, marketGetAll, marketRequireAdmin, marketGetSharedRow,
  marketGuardedBatch, marketAdminAudit, marketNormalizeState
} from "./kuro-market-d1.js";

import { getKuroMarketDb } from "./kuro-market-turso-db.js";
import { appendMarketPerformanceHistory } from "./market-performance-history.js";

const ORIGINS = new Set(["https://kurolab.cc.cd", "https://www.kurolab.cc.cd", "https://admin.kurolab.cc.cd"]);
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const PERSONAS = {
  growth: "成長重視。新市場や販売拡大を検討するが、資金上限を守る。",
  stability: "安定重視。資金繰りと継続的な利益を優先する。",
  efficiency: "効率重視。固定費や業務コストの改善を優先する。",
  innovation: "研究開発重視。短期利益より研究・新商品への段階投資を重視する。",
  value: "収益性重視。投資回収と利益率を慎重に評価する。"
};
const PERSONA_LABELS = {
  growth: "成長重視", stability: "安定重視", efficiency: "効率重視",
  innovation: "研究開発重視", value: "収益性重視"
};
const ACTIONS = new Set(["marketing", "research", "expansion", "efficiency", "hold"]);

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, number(value, min)));
}
function shortText(value, max, fallback) {
  const text = String(value || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();
  return (text || fallback).slice(0, max);
}
function parseModelObject(value) {
  const source = typeof value === "string" ? value : String(value?.response || value?.text || value?.output || "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) throw Object.assign(new Error("AI社長から有効な経営計画が返されませんでした。"), { status: 502 });
  try {
    const parsed = JSON.parse(source.slice(start, end + 1));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    return parsed;
  } catch (_) {
    throw Object.assign(new Error("AI社長の経営計画を読み取れませんでした。"), { status: 502 });
  }
}
export function normalizeCompanyPlan(value, cash = 0) {
  const action = ACTIONS.has(String(value?.action || "")) ? String(value.action) : "hold";
  const budgetLimit = Math.min(5000, Math.max(0, number(cash) * 0.05));
  const budget = action === "hold" || action === "efficiency"
    ? 0 : clamp(value?.budgetKco, 0, budgetLimit);
  return {
    action,
    budgetKco: Math.round(budget * 100) / 100,
    rationale: shortText(value?.rationale, 420, "財務の安定を優先し、現状維持を選択しました。"),
    headline: shortText(value?.headline, 90, "AI経営レポート：定期経営判断"),
    summary: shortText(value?.summary, 260, "AI社長が財務状況を確認し、次期の経営方針を決定しました。"),
    companyChanges: normalizeAiCompanyChanges(value?.companyChanges),
    shareIssue: normalizeAiShareIssue(value?.shareIssue)
  };
}

export function normalizeAiCompanyChanges(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const output = {};
  const fields = [["name",60],["industry",30],["ceo",40],["hq",80],["business",400],["vision",300],["midTerm",300],["retention",240]];
  for (const [key,max] of fields) {
    const raw=value[key]; if(typeof raw!=="string"||!raw.trim()) continue;
    const clean=shortText(raw,max,""); if(clean) output[key]=clean;
  }
  if(value.employees!==undefined&&value.employees!==null&&value.employees!==""){
    const employees=Number(value.employees);
    if(Number.isSafeInteger(employees)&&employees>=0&&employees<=1000000) output.employees=employees;
  }
  return Object.fromEntries(Object.entries(output).slice(0,4));
}
export function normalizeAiShareIssue(value) {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const quantity=Number(value.quantity),price=Number(value.price);
  if(!Number.isSafeInteger(quantity)||quantity<=0||!Number.isFinite(price)||price<=0||price>1e9)return null;
  return {quantity,price:Math.round(price*100)/100,reason:shortText(value.reason,180,"事業資金の確保")};
}
function ensureAiCompanyRecord(state,company) {
  state.corp=state.corp&&typeof state.corp==="object"&&!Array.isArray(state.corp)?state.corp:{};
  let corp=state.corp[company.s];
  if(!corp||typeof corp!=="object"||Array.isArray(corp)){
    corp=state.corp[company.s]={
      info:{legal:company.n+" 株式会社",ceo:"",founded:"",hq:"",biz:"",emp:0,url:""},
      policy:{vision:"",mid:"",div:"none",payout:0,ret:""},
      cash:0,treasury:0,auth:Number(company.sh)||0,fin:[],ir:[],log:[]
    };
  }
  corp.info=corp.info&&typeof corp.info==="object"&&!Array.isArray(corp.info)?corp.info:{};
  corp.policy=corp.policy&&typeof corp.policy==="object"&&!Array.isArray(corp.policy)?corp.policy:{};
  corp.log=Array.isArray(corp.log)?corp.log:[];
  corp.ir=Array.isArray(corp.ir)?corp.ir:[];
  corp.fin=Array.isArray(corp.fin)?corp.fin:[];
  corp.cash=Math.max(0,number(corp.cash));corp.treasury=Math.max(0,number(corp.treasury));
  corp.auth=Math.max(Number(company.sh)||0,number(corp.auth));
  return corp;
}
export function applyAiCompanyChanges(state,symbol,rawChanges,now=new Date().toISOString()) {
  const company=state.cos.find(item=>item.s===symbol);if(!company)return[];
  const corp=ensureAiCompanyRecord(state,company),normalized=normalizeAiCompanyChanges(rawChanges),changes=[];
  const set=(target,key,value,label)=>{
    if(value===undefined||value===null||value===""||String(target[key]??"")===String(value))return;
    changes.push({field:label,before:target[key]??"",after:value});target[key]=value;
  };
  const oldName=String(company.n||"");
  set(company,"n",normalized.name,"会社名");set(company,"sec",normalized.industry,"業種");
  set(corp.info,"ceo",normalized.ceo,"代表者");set(corp.info,"hq",normalized.hq,"本社所在地");
  set(corp.info,"biz",normalized.business,"事業内容");set(corp.info,"emp",normalized.employees,"従業員数");
  set(corp.policy,"vision",normalized.vision,"経営ビジョン");set(corp.policy,"mid",normalized.midTerm,"中期経営方針");
  set(corp.policy,"ret",normalized.retention,"株主還元方針");
  if(oldName!==company.n&&String(corp.info.legal||"")===oldName+" 株式会社")corp.info.legal=company.n+" 株式会社";
  if(changes.length){corp.log.unshift({t:new Date(now).toLocaleString("ja-JP"),a:"AI経営："+changes.map(item=>item.field+"を更新").join("・")});corp.log=corp.log.slice(0,200);}
  return changes;
}
export function applyAiCompanyShareIssue(state,symbol,rawIssue,operatingCash=0,now=new Date().toISOString()) {
  const proposal=normalizeAiShareIssue(rawIssue);if(!proposal)return null;
  const company=state.cos.find(item=>item.s===symbol);if(!company||!(Number(company.p)>0))return null;
  const corp=ensureAiCompanyRecord(state,company);
  const issued=Math.floor(Number(company.sh)||0),authorized=Math.floor(Number(corp.auth)||0),remaining=Math.max(0,authorized-issued),marketPrice=Number(company.p);
  if(!Number.isSafeInteger(issued)||issued<=0||remaining<=0)return null;
  const price=Math.max(.01,Math.round(Math.min(marketPrice*1.2,Math.max(marketPrice*.8,proposal.price))*100)/100);
  const cashLimit=Math.max(5000,Math.min(5000000,Math.max(0,number(operatingCash))*.25));
  const limit=Math.min(1000000,Math.max(1,Math.floor(issued*.05)),remaining,Math.floor(cashLimit/price));
  const quantity=Math.min(proposal.quantity,limit),potentialProceeds=quantity*price;
  const primaryAvailable=Math.max(0,Math.floor(number(corp.primaryAvailableShares)));
  if(!Number.isSafeInteger(quantity)||quantity<=0||!Number.isFinite(potentialProceeds)||potentialProceeds<=0||potentialProceeds>1e12||
     !Number.isSafeInteger(primaryAvailable+quantity)||primaryAvailable+quantity>issued+quantity)return null;
  const priorPrice=Number(corp.primaryIssuePrice)>0?Number(corp.primaryIssuePrice):marketPrice;
  const issueLots=Array.isArray(corp.primaryIssueLots)?corp.primaryIssueLots.map((lot,index)=>({
    id:String(lot?.id||("legacy-"+symbol+"-"+index)),
    quantity:Math.max(0,Math.floor(number(lot?.quantity))),
    price:Number(lot?.price)>0?Number(lot.price):priorPrice,
    createdAt:String(lot?.createdAt||"")
  })).filter(lot=>lot.quantity>0&&Number.isFinite(lot.price)&&lot.price>0):[];
  const recordedQuantity=issueLots.reduce((sum,lot)=>sum+lot.quantity,0);
  if(primaryAvailable>recordedQuantity){
    issueLots.unshift({
      id:"legacy-"+symbol+"-"+Date.now(),
      quantity:primaryAvailable-recordedQuantity,
      price:priorPrice,
      createdAt:""
    });
  }
  const timestamp=new Date(now).toLocaleString("ja-JP");
  issueLots.push({id:crypto.randomUUID(),quantity,price,createdAt:timestamp});
  company.sh=issued+quantity;
  corp.primaryAvailableShares=primaryAvailable+quantity;
  corp.primaryIssuePrice=price;
  corp.primaryIssueLots=issueLots;
  corp.log.unshift({t:timestamp,a:"AI経営：新株発行 "+quantity.toLocaleString("ja-JP")+"株 × "+price.toLocaleString("ja-JP")+" KCO（発行時の会社入金なし。購入成立時に入金）。理由："+proposal.reason});
  corp.log=corp.log.slice(0,200);
  state.news=Array.isArray(state.news)?state.news:[];
  state.news.unshift(["本日",company.n+"（"+symbol+"）がAI経営判断により新株 "+quantity.toLocaleString("ja-JP")+"株を発行。発行済株式数は "+company.sh.toLocaleString("ja-JP")+"株になりました。"]);
  state.news=state.news.slice(0,20);
  return {quantity,price,proceeds:0,cashReceived:0,potentialProceeds,previousShares:issued,issuedShares:company.sh,
    authorizedShares:authorized,primaryAvailableShares:corp.primaryAvailableShares,reason:proposal.reason};
}

export function calculateCompanyCycle(profile, plan, now = new Date().toISOString()) {
  const action = ACTIONS.has(plan?.action) ? plan.action : "hold";
  const cashBefore = Math.max(0, number(profile.cash));
  const oldRevenue = Math.max(0, number(profile.revenue, 24000));
  const oldExpenses = Math.max(0, number(profile.expenses, 18000));
  const budget = clamp(plan?.budgetKco, 0, Math.min(5000, cashBefore * 0.05));
  const growth = ({ marketing: 0.035, research: 0.02, expansion: 0.05, efficiency: 0.005, hold: 0 })[action];
  const revenue = Math.round(oldRevenue * (1 + growth) * 100) / 100;
  let expenses = oldExpenses;
  let reputationDelta = 0;
  let researchDelta = 0;
  if (action === "marketing") {
    expenses = oldExpenses * 1.01 + budget;
    reputationDelta = 1;
  } else if (action === "research") {
    expenses = oldExpenses + budget;
    researchDelta = 1;
  } else if (action === "expansion") {
    expenses = oldExpenses * 1.02 + budget * 1.2;
    reputationDelta = 1;
    researchDelta = 1;
  } else if (action === "efficiency") {
    expenses = oldExpenses * 0.94;
    reputationDelta = 1;
  }
  expenses = Math.round(expenses * 100) / 100;
  const profit = Math.round((revenue - expenses) * 100) / 100;
  const cash = Math.max(0, Math.round((cashBefore + profit) * 100) / 100);
  return {
    cash, revenue, expenses, netProfit: profit,
    cumulativeRevenue: Math.round((number(profile.cumulative_revenue) + revenue) * 100) / 100,
    cumulativeExpenses: Math.round((number(profile.cumulative_expenses) + expenses) * 100) / 100,
    reputation: clamp(number(profile.reputation, 50) + reputationDelta, 0, 100),
    researchPoints: Math.max(0, number(profile.research_points) + researchDelta),
    action, budgetKco: Math.round(budget * 100) / 100, decidedAt: now
  };
}

/**
 * Convert a simulated operating result into a small fundamental valuation move.
 * This is not a random quote tick: unchanged fundamentals produce no movement.
 */
export function calculateCompanyMarketImpact(profile, cycle) {
  const previousRevenue = Math.max(1, number(profile.revenue));
  const previousProfit = number(profile.net_profit);
  const revenueGrowth = (number(cycle.revenue) - previousRevenue) / previousRevenue;
  const profitChange = (number(cycle.netProfit) - previousProfit) / Math.max(10000, Math.abs(previousProfit));
  const reputationChange = clamp(
    number(cycle.reputation, number(profile.reputation, 50)) - number(profile.reputation, 50),
    -20, 20
  );
  const researchChange = clamp(number(cycle.researchPoints) - number(profile.research_points), 0, 10);
  return clamp(
    revenueGrowth * 0.12 + profitChange * 0.05 + reputationChange * 0.0015 + researchChange * 0.0005,
    -0.04, 0.04
  );
}

async function readSettings(db) {
  const row = await db.prepare("SELECT enabled,interval_minutes,max_runs_per_tick,updated_at FROM market_ai_company_settings WHERE id=1").first();
  if (!row) throw Object.assign(new Error("AI経営企業のDBスキーマが未適用です。デプロイのDB移行を確認してください。"), { status: 503 });
  return {
    enabled: Number(row.enabled) === 1,
    intervalMinutes: [360, 720, 1440].includes(Number(row.interval_minutes)) ? Number(row.interval_minutes) : 360,
    maxRunsPerTick: Math.max(1, Math.min(2, number(row.max_runs_per_tick, 1))),
    updatedAt: row.updated_at || null
  };
}
async function readAdmin(db) {
  const [settings, rows, decisions, actionRows] = await Promise.all([
    readSettings(db),
    marketGetAll(db.prepare("SELECT * FROM market_ai_companies ORDER BY created_at ASC")),
    marketGetAll(db.prepare("SELECT d.id,d.symbol,c.company_name,d.action,d.budget_kco,d.revenue,d.expenses,d.net_profit,d.headline,d.summary,d.rationale,d.created_at FROM market_ai_company_decisions d LEFT JOIN market_ai_companies c ON c.symbol=d.symbol ORDER BY d.created_at DESC LIMIT 50")),
    marketGetAll(db.prepare("SELECT a.id,a.symbol,c.company_name,a.action_type,a.details_json,a.created_at FROM market_ai_company_actions a LEFT JOIN market_ai_companies c ON c.symbol=a.symbol ORDER BY a.created_at DESC LIMIT 50"))
  ]);
  const companies = rows.map(row => ({
    symbol: row.symbol, companyName: row.company_name, persona: row.persona,
    personaLabel: PERSONA_LABELS[row.persona] || "経営AI",
    enabled: Number(row.enabled) === 1, cash: number(row.cash),
    revenue: number(row.revenue), expenses: number(row.expenses), netProfit: number(row.net_profit),
    cumulativeRevenue: number(row.cumulative_revenue), cumulativeExpenses: number(row.cumulative_expenses),
    reputation: number(row.reputation, 50), researchPoints: number(row.research_points),
    decisionCount: number(row.decision_count), lastAction: row.last_action || "",
    lastSummary: row.last_summary || "", lastDecisionAt: row.last_decision_at || null,
    nextRunAt: row.next_run_at || null, lastError: row.last_error || ""
  }));
  const actions=actionRows.map(row=>({id:row.id,symbol:row.symbol,companyName:row.company_name||row.symbol,
    actionType:row.action_type,details:marketParseJson(row.details_json,{}),created_at:row.created_at}));
  return {ok:true,settings,summary:{companyCount:companies.length,enabledCount:companies.filter(item=>item.enabled).length,
    decisionCount:companies.reduce((total,item)=>total+item.decisionCount,0)},companies,decisions,actions};
}
async function publishCompanyReport(db, company, plan, cycle, createdAt, operations = {}) {
  try {
    const shared = await marketGetSharedRow(db);
    if (!shared) return false;
    const state = marketNormalizeState(marketParseJson(shared.state_json, {}));
    const body = [
      company.company_name + "（" + company.symbol + "）のAI社長が定期経営判断を行いました。",
      "今回の方針：" + plan.rationale,
      "経営アクション：" + ({marketing:"販売・広報投資",research:"研究開発",expansion:"事業拡大",efficiency:"業務効率化",hold:"現状維持"})[cycle.action] + "。",
      ...(operations.companyChanges?.length?["会社情報の更新："+operations.companyChanges.map(item=>item.field).join("・")]:[]),
      ...(operations.shareIssue?["新株発行："+operations.shareIssue.quantity.toLocaleString("ja-JP")+"株、発行価格 "+operations.shareIssue.price.toLocaleString("ja-JP")+" KCO。発行時の会社入金は0 KCOで、新株の初回購入成立時に購入金額が会社資金へ入金されます。"]:[]),
      "今回のシミュレーション結果：売上 " + cycle.revenue.toLocaleString("ja-JP") + " KCO、経費 " + cycle.expenses.toLocaleString("ja-JP") +
        " KCO、営業損益 " + cycle.netProfit.toLocaleString("ja-JP") + " KCO。",
      ...(operations.marketPriceChange ? ["業績連動の企業価値評価：株価 " + operations.marketPriceChange.before.toLocaleString("ja-JP") + " → " +
        operations.marketPriceChange.after.toLocaleString("ja-JP") + " KCO（" + (operations.marketPriceChange.percent >= 0 ? "+" : "") +
        operations.marketPriceChange.percent.toFixed(2) + "%）。"] : []),
      "これはKURO MARKET内のAI経営シミュレーション記録であり、現実の企業発表や実績ではありません。"
    ].join("\n\n");
    const article = {
      id: crypto.randomUUID(), status: "published", category: "企業動向", importance: "normal",
      title: plan.headline, summary: plan.summary, body,
      factIds: ["company-" + company.symbol], sourceFacts: [],
      generatedBy: "KURO MARKET AI経営陣", agentId: "company", eventIds: [],
      createdAt, updatedAt: createdAt, publishedAt: createdAt
    };
    state.newsArticles = [article, ...state.newsArticles.filter(item => item.id !== article.id)].slice(0, 100);
    const saved = await db.prepare(
      "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL WHERE id=1 AND config_version=?"
    ).bind(JSON.stringify(state), createdAt, Number(shared.config_version || 1)).run();
    return Number(saved?.meta?.changes || 0) > 0;
  } catch (error) {
    console.warn("[KURO MARKET AI COMPANY] report publish skipped", String(error?.message || error).slice(0, 160));
    return false;
  }
}
async function runCompany(env, db, symbol, options = {}) {
  const profile = await db.prepare("SELECT * FROM market_ai_companies WHERE symbol=? LIMIT 1").bind(symbol).first();
  if (!profile) throw Object.assign(new Error("AI経営企業が見つかりません。"), { status: 404 });
  if (Number(profile.enabled) !== 1) throw Object.assign(new Error("このAI経営企業は停止中です。"), { status: 409 });
  const setting = await readSettings(db);
  if (options.scheduled && !setting.enabled) return { skipped: true, reason: "ai_company_management_disabled" };
  const shared = await marketGetSharedRow(db);
  if (!shared) throw Object.assign(new Error("市場データを読み込めません。"), { status: 503 });
  const state = marketNormalizeState(marketParseJson(shared.state_json, {}));
  const listed = state.cos.find(item => item.s === symbol);
  if (!listed) throw Object.assign(new Error("対象企業が市場に上場していません。"), { status: 404 });
  if (Number(listed.sh) <= 0 || Number(listed.p) <= 0) {
    throw Object.assign(new Error("対象企業の初値・発行済株式数が設定されていません。"), { status: 409 });
  }
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const intervalMs = setting.intervalMinutes * 60 * 1000;
  const reservationExpiry = new Date(nowMs + Math.max(intervalMs, 10 * 60 * 1000)).toISOString();
  const oldVersion = Math.max(1, number(profile.version, 1));
  const reserve = await db.prepare(
    "UPDATE market_ai_companies SET next_run_at=?,version=version+1,updated_at=? WHERE symbol=? AND enabled=1 AND version=?"
  ).bind(reservationExpiry, now, symbol, oldVersion).run();
  if (Number(reserve?.meta?.changes || 0) === 0) {
    throw Object.assign(new Error("この企業は別の経営判断を実行中です。"), { status: 409 });
  }
  const reservedVersion = oldVersion + 1;
  try {
    if (!env?.AI || typeof env.AI.run !== "function") {
      throw Object.assign(new Error("Cloudflare Workers AIが未接続です。"), { status: 503 });
    }
    const initialCorp = ensureAiCompanyRecord(state, listed);
    const ledgerInitialized = initialCorp.aiManagement?.initialized === true;
    const operatingCash = ledgerInitialized
      ? Math.max(0, number(initialCorp.cash))
      : Math.max(0, number(initialCorp.cash), number(profile.cash));
    const activeBusiness = Array.isArray(initialCorp.business?.offers) &&
      initialCorp.business.offers.some(offer => offer?.active !== false);
    const businessRevenue = Math.max(0, number(initialCorp.business?.lastRevenue));
    const businessExpenses = Math.max(0, number(initialCorp.business?.lastExpenses));
    const financeProfile = {
      ...profile,
      revenue: activeBusiness ? businessRevenue : 0,
      expenses: activeBusiness ? businessExpenses : 0,
      net_profit: activeBusiness
        ? number(initialCorp.business?.lastProfit, businessRevenue - businessExpenses) : 0,
      reputation: number(initialCorp.aiManagement?.reputation, number(profile.reputation, 50)),
      research_points: number(initialCorp.aiManagement?.researchPoints, number(profile.research_points))
    };
    const companyContext = {
      name: listed.n, symbol: listed.s, industry: listed.sec,
      quote: { price: number(listed.p), referencePrice: number(listed.o), issuedShares: number(listed.sh) },
      finances: {
        cash: operatingCash, revenue: number(financeProfile.revenue), expenses: number(financeProfile.expenses),
        netProfit: number(financeProfile.net_profit), reputation: number(financeProfile.reputation, 50),
        researchPoints: number(financeProfile.research_points)
      },
      corporateProfile: { ...initialCorp, cash: operatingCash },
      recentCompanyNews: state.newsArticles.filter(item => item.factIds?.includes("company-" + symbol)).slice(0, 3).map(item => ({
        title: item.title, summary: item.summary
      }))
    };
    const messages = [
      { role: "system", content:
        "あなたはKURO MARKET内の架空企業のAI社長です。現実の出来事・売上・顧客・契約・実績を捏造しないでください。あなた自身は株価やユーザー資産を書き換えません。経営判断の財務結果に応じた株価評価はシステム側で自動計算されます。ユーザー資産・保有株数は変更しません。自社の会社名、業種、代表者、本社所在地、事業内容、経営ビジョン、中期経営方針、株主還元方針、従業員数の変更案をcompanyChangesに最大4件まで含めて構いません。事実のない情報は創作せず、必要な場合だけ変更してください。新株発行はcorporateProfile.authが発行済株式数を上回る場合だけshareIssueに提案できます。システム側で1回あたり発行済株式数の5%以下、残存発行可能株式数以下、現在株価の80〜120%の価格帯に制限します。新株を発行した時点では会社資金は増えず、発行した新株が投資家に初めて購入された時点で、その購入金額だけ会社資金へ入金されます。初回購入後の投資家間売買では会社資金は増えません。株式発行で市場価格は変わりません。不要ならcompanyChangesは空オブジェクト、shareIssueはnull。JSONキーはaction,budgetKco,rationale,headline,summary,companyChanges,shareIssue。actionはmarketing,research,expansion,efficiency,hold。budgetKcoは現金の5%または5000 KCOの小さい方を超えないこと。見出し・要約にはAI経営シミュレーションと明記してください。"
      },
      { role: "user", content:
        "経営方針： " + (PERSONAS[profile.persona] || PERSONAS.stability) +
        "\n対象企業データ： " + JSON.stringify(companyContext) +
        "\n今回の経営判断を1つ選び、投資額、判断理由、ニュース見出しと要約を作成してください。必要な場合だけcompanyChangesに自社情報の変更案を最大4件、shareIssueに新株発行案を1件返してください。shareIssueは残存発行可能株式数と資金需要を確認して提案してください。"
      }
    ];
    const modelResult = await env.AI.run(MODEL, { messages, temperature: 0.3, max_tokens: 760 });
    const proposedPlan = normalizeCompanyPlan(parseModelObject(modelResult), operatingCash);
    const plan = activeBusiness ? proposedPlan : {
      ...proposedPlan, action: "hold", budgetKco: 0,
      rationale: "事業の商品・サービスが登録されるまで、売上や経営投資を発生させません。"
    };
    const managementCycle = calculateCompanyCycle({ ...financeProfile, cash: operatingCash }, plan, now);
    const cycle = activeBusiness ? {
      ...managementCycle,
      revenue: businessRevenue,
      expenses: businessExpenses + managementCycle.budgetKco,
      netProfit: Math.round((businessRevenue - businessExpenses - managementCycle.budgetKco) * 100) / 100,
      cash: Math.max(0, Math.round((operatingCash - managementCycle.budgetKco) * 100) / 100),
      cumulativeRevenue: Math.max(0, number(initialCorp.business?.totalRevenue, profile.cumulative_revenue)),
      cumulativeExpenses: Math.max(0, number(initialCorp.business?.totalExpenses, profile.cumulative_expenses) + managementCycle.budgetKco)
    } : managementCycle;
    const latestShared = await marketGetSharedRow(db);
    if (!latestShared || Number(latestShared.config_version||1)!==Number(shared.config_version||1)) {
      throw Object.assign(new Error("AI判断中に会社・市場の管理情報が変更されました。次回の判断で最新情報を使います。"),{status:409});
    }
    const latestState=marketNormalizeState(marketParseJson(latestShared.state_json,{}));
    const latestCompany=latestState.cos.find(item=>item.s===symbol);
    if(!latestCompany)throw Object.assign(new Error("対象企業が市場に存在しません。"),{status:404});
    const corp = ensureAiCompanyRecord(latestState,latestCompany);
    corp.cash = cycle.cash;
    const companyChanges=applyAiCompanyChanges(latestState,symbol,plan.companyChanges,now);
    const shareIssue=applyAiCompanyShareIssue(latestState,symbol,plan.shareIssue,cycle.cash,now);
    const finalCash = Math.max(0, number(corp.cash, cycle.cash));
    const priceImpact = calculateCompanyMarketImpact(financeProfile, cycle);
    const previousPrice = number(latestCompany.p);
    const nextPrice = Math.max(0.01, Math.round(previousPrice * (1 + priceImpact) * 100) / 100);
    const actualPriceChange = previousPrice > 0 ? (nextPrice / previousPrice - 1) * 100 : 0;
    latestCompany.p = nextPrice;
    latestCompany.h = Math.max(number(latestCompany.h, previousPrice), nextPrice);
    latestCompany.l = Math.min(number(latestCompany.l, previousPrice), nextPrice);
    latestState.priceHistory = latestState.priceHistory && typeof latestState.priceHistory === "object"
      ? latestState.priceHistory : {};
    const quotePoints = Array.isArray(latestState.priceHistory[symbol]) ? latestState.priceHistory[symbol] : [];
    quotePoints.push([nowMs, nextPrice, 0]);
    latestState.priceHistory[symbol] = quotePoints.slice(-500);

    const periodNumber = Math.max(1, number(profile.decision_count) + 1);
    corp.cash = finalCash;
    // AI management results remain in market_ai_company_decisions and corp.aiManagement,
    // never in the official company financial-statement history.
    const actionLabel = ({marketing:"販売・広報投資",research:"研究開発",expansion:"事業拡大",efficiency:"業務効率化",hold:"現状維持"})[cycle.action];
    corp.log.unshift({
      t: new Date(now).toLocaleString("ja-JP"),
      a: "AI経営：" + actionLabel + "／売上 " + cycle.revenue.toLocaleString("ja-JP") +
        " KCO・損益 " + cycle.netProfit.toLocaleString("ja-JP") + " KCO／株価 " +
        previousPrice.toLocaleString("ja-JP") + " → " + nextPrice.toLocaleString("ja-JP") + " KCO"
    });
    corp.log = corp.log.slice(0, 200);
    corp.aiManagement = {
      initialized: true, source: "KURO MARKET AI",
      decisionCount: periodNumber, status: finalCash > 0 ? "営業中" : "資金難",
      reputation: cycle.reputation, researchPoints: cycle.researchPoints,
      lastAction: cycle.action, lastActionLabel: actionLabel,
      lastRevenue: cycle.revenue, lastExpenses: cycle.expenses, lastProfit: cycle.netProfit,
      lastBudgetKco: cycle.budgetKco, lastCash: finalCash,
      lastStockPrice: nextPrice, lastStockChangePct: Math.round(actualPriceChange * 100) / 100,
      lastDecisionAt: now,
      performanceHistory: appendMarketPerformanceHistory(
        Array.isArray(corp.aiManagement?.performanceHistory) && corp.aiManagement.performanceHistory.length
          ? corp.aiManagement.performanceHistory
          : corp.aiManagement?.performanceHistoryCleared === true ? [] : corp.aiManagement?.lastDecisionAt ? [{
              at: corp.aiManagement.lastDecisionAt,
              revenue: corp.aiManagement.lastRevenue,
              expenses: corp.aiManagement.lastExpenses,
              profit: corp.aiManagement.lastProfit
            }] : [],
        { at: now, revenue: cycle.revenue, expenses: cycle.expenses, profit: cycle.netProfit }
      ),
      performanceHistoryCleared: corp.aiManagement?.performanceHistoryCleared === true
    };
    const marketPriceChange = {
      before: previousPrice, after: nextPrice,
      percent: Math.round(actualPriceChange * 100) / 100
    };
    const finalCompanyName=String(latestCompany.n||profile.company_name);
    const updated=db.prepare(
      "UPDATE market_ai_companies SET company_name=?,cash=?,revenue=?,expenses=?,net_profit=?,cumulative_revenue=?,cumulative_expenses=?,reputation=?,research_points=?,decision_count=decision_count+1,last_action=?,last_summary=?,last_decision_at=?,next_run_at=?,last_error='',version=version+1,updated_at=? WHERE symbol=? AND version=?"
    ).bind(finalCompanyName,finalCash,cycle.revenue,cycle.expenses,cycle.netProfit,cycle.cumulativeRevenue,cycle.cumulativeExpenses,
      cycle.reputation,cycle.researchPoints,cycle.action,plan.summary,now,reservationExpiry,now,symbol,reservedVersion);
    const decisionId=crypto.randomUUID();
    const insert=db.prepare("INSERT INTO market_ai_company_decisions(id,symbol,action,budget_kco,revenue,expenses,net_profit,headline,summary,rationale,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .bind(decisionId,symbol,cycle.action,cycle.budgetKco,cycle.revenue,cycle.expenses,cycle.netProfit,plan.headline,plan.summary,plan.rationale,now);
    const required=[updated,insert],actionInserts=[];
    if(companyChanges.length)actionInserts.push(db.prepare("INSERT INTO market_ai_company_actions(id,symbol,action_type,details_json,created_at) VALUES(?,?,?,?,?)")
      .bind(crypto.randomUUID(),symbol,"company_update",JSON.stringify({changes:companyChanges}),now));
    if(shareIssue)actionInserts.push(db.prepare("INSERT INTO market_ai_company_actions(id,symbol,action_type,details_json,created_at) VALUES(?,?,?,?,?)")
      .bind(crypto.randomUUID(),symbol,"share_issue",JSON.stringify(shareIssue),now));
    required.push(db.prepare(
      "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL WHERE id=1 AND version=? AND config_version=?"
    ).bind(JSON.stringify(latestState),now,Number(latestShared.version||1),Number(latestShared.config_version||1)));
    required.push(...actionInserts);
    await marketGuardedBatch(db,required);
    await publishCompanyReport(db,{company_name:finalCompanyName,symbol},plan,cycle,now,{companyChanges,shareIssue,marketPriceChange});
    if(options.actorUserId){try{await marketAdminAudit(db,options.actorUserId,"market_ai_company_run",null,{
      symbol,action:cycle.action,decisionId,budgetKco:cycle.budgetKco,companyChanges:companyChanges.length,
      shareIssue:shareIssue?{quantity:shareIssue.quantity,potentialProceeds:shareIssue.potentialProceeds,cashReceived:0}:null
    });}catch(_){}}
    return {ok:true,symbol,action:cycle.action,budgetKco:cycle.budgetKco,cash:finalCash,revenue:cycle.revenue,
      expenses:cycle.expenses,netProfit:cycle.netProfit,stockPrice:nextPrice,stockChangePct:marketPriceChange.percent,
      companyChanges,shareIssue,decisionId,createdAt:now};
  } catch (error) {
    const retryAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    try {
      await db.prepare("UPDATE market_ai_companies SET last_error=?,next_run_at=?,version=version+1,updated_at=? WHERE symbol=? AND version=?")
        .bind(shortText(error?.message, 180, "経営判断に失敗しました。"), retryAt, new Date().toISOString(), symbol, reservedVersion).run();
    } catch (_) {}
    throw error;
  }
}

export async function handleKuroMarketAiCompaniesRequest(request, env) {
  const origin = request.headers.get("Origin") || null;
  const db = await getKuroMarketDb(env);
  if (request.method === "OPTIONS") {
    const headers = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, content-type, accept", "Access-Control-Max-Age": "600", "Vary": "Origin" };
    if (origin && ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
    return new Response(null, { status: 204, headers });
  }
  if (!db) return marketJson({ error: "市場データベースに接続できません。" }, 503, origin);
  if (request.method === "POST" && origin && !ORIGINS.has(origin)) return marketJson({ error: "Origin not allowed" }, 403, origin);
  try {
    if (request.method === "GET") {
      await marketRequireAdmin(request, env);
      return marketJson(await readAdmin(db), 200, origin);
    }
    if (request.method !== "POST") return marketJson({ error: "method_not_allowed" }, 405, origin);
    const auth = await marketRequireAdmin(request, env);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 12000) throw Object.assign(new Error("リクエストが大きすぎます。"), { status: 413 });
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { throw Object.assign(new Error("JSONが正しくありません。"), { status: 400 }); }
    const action = String(body.action || "");
    const now = new Date().toISOString();
    if (action === "settings") {
      const enabled = body.enabled === true ? 1 : 0;
      const interval = Math.floor(number(body.intervalMinutes, 360));
      if (![360, 720, 1440].includes(interval)) throw Object.assign(new Error("経営判断の間隔は6・12・24時間から選択してください。"), { status: 400 });
      await db.prepare("UPDATE market_ai_company_settings SET enabled=?,interval_minutes=?,updated_at=?,updated_by=? WHERE id=1")
        .bind(enabled, interval, now, auth.user.id).run();
      await marketAdminAudit(db, auth.user.id, "market_ai_company_settings", null, { enabled: Boolean(enabled), intervalMinutes: interval });
    } else if (action === "add") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const persona = String(body.persona || "stability");
      if (!/^[A-Z0-9]{2,6}$/.test(symbol) || !Object.hasOwn(PERSONAS, persona)) throw Object.assign(new Error("企業コードまたは経営方針が正しくありません。"), { status: 400 });
      const shared = await marketGetSharedRow(db);
      const state = marketNormalizeState(marketParseJson(shared?.state_json, {}));
      const company = state.cos.find(item => item.s === symbol);
      if (!company) throw Object.assign(new Error("市場に存在する企業を選択してください。"), { status: 404 });
      if (!(number(company.p) > 0 && number(company.sh) > 0)) throw Object.assign(new Error("AI経営には初値と発行済株式数の設定が必要です。"), { status: 409 });
      const existing = await db.prepare("SELECT symbol FROM market_ai_companies WHERE symbol=? LIMIT 1").bind(symbol).first();
      if (existing) throw Object.assign(new Error("この企業はすでにAI経営企業に登録されています。"), { status: 409 });
      const count = await db.prepare("SELECT COUNT(*) AS count FROM market_ai_companies").first();
      if (number(count?.count) >= 8) throw Object.assign(new Error("AI経営企業は最大8社まで登録できます。"), { status: 409 });
      await db.prepare(
        "INSERT INTO market_ai_companies(symbol,company_name,persona,enabled,cash,revenue,expenses,net_profit,cumulative_revenue,cumulative_expenses,reputation,research_points,decision_count,last_action,last_summary,last_decision_at,next_run_at,last_error,version,created_at,updated_at) VALUES(?,?,?,1,100000,24000,18000,6000,0,0,50,0,0,'','',NULL,?,?,1,?,?)"
      ).bind(symbol, shortText(company.n, 80, symbol), persona, now, "", now, now).run();
      await marketAdminAudit(db, auth.user.id, "market_ai_company_added", null, { symbol, companyName: company.n, persona });
    } else if (action === "profile") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const persona = String(body.persona || "");
      const enabled = body.enabled;
      if (!/^[A-Z0-9]{2,6}$/.test(symbol) || !Object.hasOwn(PERSONAS, persona) || typeof enabled !== "boolean") {
        throw Object.assign(new Error("企業コード・経営方針・稼働状態を確認してください。"), { status: 400 });
      }
      const result = await db.prepare("UPDATE market_ai_companies SET persona=?,enabled=?,version=version+1,updated_at=? WHERE symbol=?")
        .bind(persona, enabled ? 1 : 0, now, symbol).run();
      if (number(result?.meta?.changes) === 0) throw Object.assign(new Error("AI経営企業が見つかりません。"), { status: 404 });
      await marketAdminAudit(db, auth.user.id, "market_ai_company_profile", null, { symbol, persona, enabled });
    } else if (action === "remove") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const result = await db.prepare("UPDATE market_ai_companies SET enabled=0,version=version+1,updated_at=? WHERE symbol=?").bind(now, symbol).run();
      if (number(result?.meta?.changes) === 0) throw Object.assign(new Error("AI経営企業が見つかりません。"), { status: 404 });
      await marketAdminAudit(db, auth.user.id, "market_ai_company_removed", null, { symbol });
    } else if (action === "run") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const result = await runCompany(env, db, symbol, { actorUserId: auth.user.id });
      return marketJson({ ...(await readAdmin(db)), runResult: result }, 200, origin);
    } else {
      throw Object.assign(new Error("未対応のAI経営企業操作です。"), { status: 400 });
    }
    return marketJson(await readAdmin(db), 200, origin);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("[KURO MARKET AI COMPANIES]", String(error?.message || error).slice(0, 180));
    return marketJson({ error: error?.message || "AI経営企業を処理できませんでした。" }, status, origin);
  }
}

export async function handleKuroMarketScheduledAiCompanies(env) {
  const db = await getKuroMarketDb(env);
  if (!db) return { skipped: true, reason: "market_database_unavailable" };
  try {
    const settings = await readSettings(db);
    if (!settings.enabled) return { skipped: true, reason: "ai_company_management_disabled" };
    const now = new Date().toISOString();
    const rows = await marketGetAll(db.prepare(
      "SELECT symbol FROM market_ai_companies WHERE enabled=1 AND (next_run_at IS NULL OR next_run_at<=?) ORDER BY COALESCE(next_run_at,'') ASC,symbol ASC LIMIT ?"
    ).bind(now, settings.maxRunsPerTick));
    if (!rows.length) return { skipped: true, reason: "no_ai_company_due" };
    const results = [];
    for (const row of rows) {
      try {
        results.push(await runCompany(env, db, row.symbol, { scheduled: true }));
      } catch (error) {
        results.push({ symbol: row.symbol, skipped: true, reason: "company_run_failed", error: shortText(error?.message, 140, "経営判断に失敗しました。") });
      }
    }
    return { processed: results.length, results };
  } catch (error) {
    console.error("[KURO MARKET AI COMPANY SCHEDULER]", String(error?.message || error).slice(0, 180));
    return { skipped: true, reason: "ai_company_tick_failed" };
  }
}
