import test from "node:test";
import assert from "node:assert/strict";
import { chooseAggregateSide, resolveAggregateQuote, rankAggregateCompanies, buildAggregateMarketMakerOrders, buildAggregateTraderOrders, resolveMarketBotMicroRoundsTarget } from "../market-bots-d1.js";
import { marketMatchAggregateBotOrders } from "../kuro-market-d1.js";

const state={newsArticles:[]};

test("maximum active mode runs up to 20 micro-rounds per minute",()=>{
 assert.equal(resolveMarketBotMicroRoundsTarget(100,1000,"active"),1);
 assert.equal(resolveMarketBotMicroRoundsTarget(1000,1000,"active"),20);
 assert.equal(resolveMarketBotMicroRoundsTarget(1000,1,"active"),11);
 assert.equal(resolveMarketBotMicroRoundsTarget(1000,1000,"balanced"),1);
});

test("market AI creates buy demand within its entry range",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1100,o:1000},state,{}),"buy");
});
test("market AI sells a profitable consolidated holding",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1129.72,o:1000},state,{q:20,a:1000}),"sell");
});
test("maximum active trader sells held inventory even without a profit signal",()=>{
 const company={s:"KRTC",p:100,o:100,sh:100000};
 assert.equal(chooseAggregateSide(company,state,{q:12,a:100},1000,"active",1000),null);
 assert.equal(chooseAggregateSide(company,state,{q:12,a:100},1000,"active",1000,true),"sell");

 const sellOrders=buildAggregateTraderOrders(
  [company],state,{cash:10000,hold:{KRTC:{q:12,a:100}}},
  {activity_percent:50,max_order_value_kco:50000000},"active",1000,10,1700000000000,
  [{sym:"KRTC",side:"buy",q:5,lp:100}],1000,true
 );
 assert.equal(sellOrders.length,1);
 assert.equal(sellOrders[0].side,"sell");
 assert.equal(sellOrders[0].q,5,"sell quantity must be backed by the trader's holdings and maker bid");

 const buyOrders=buildAggregateTraderOrders(
  [company],state,{cash:10000,hold:{}},
  {activity_percent:50,max_order_value_kco:50000000},"active",1000,10,1700000000000,
  [{sym:"KRTC",side:"sell",q:40,lp:100}],1000,true
 );
 assert.equal(buyOrders.length,1);
 assert.equal(buyOrders[0].side,"buy");
 assert.equal(buyOrders[0].q,40,"buy quantity must remain within cash and maker inventory");
});

test("market AI avoids a new purchase after a sharp price increase without positive news",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1400,o:1000},state,{}),null);
});
test("market AI avoids new purchases when relevant market news is negative",()=>{
 const negative={newsArticles:[{status:"published",factIds:["quote-KRTC"],title:"KRTC 下方修正",summary:"業績下落"}]};
 assert.equal(chooseAggregateSide({s:"KRTC",p:1000,o:1000},negative,{}),null);
});
test("higher market AI levels use more selective entry thresholds",()=>{
 const company={s:"KRTC",p:106,o:100};
 assert.equal(chooseAggregateSide(company,state,{},1),"buy");
 assert.equal(chooseAggregateSide(company,state,{},1000),null);
});

test("1000% activity widens active entry opportunities and scales order size",()=>{
 const volatileCompany={s:"KRTC",p:130,o:100,sh:100000};
 assert.equal(chooseAggregateSide(volatileCompany,state,{},1000,"active",100),null);
 assert.equal(chooseAggregateSide(volatileCompany,state,{},1000,"active",1000),"buy");

 const company={s:"KRTC",p:100,o:100,sh:100000};
 const baseline=buildAggregateTraderOrders(
  [company],state,{cash:100000000,hold:{}},
  {activity_percent:100,max_order_value_kco:50000000},"active",1000,10,1700000000000
 );
 const maximum=buildAggregateTraderOrders(
  [company],state,{cash:100000000,hold:{}},
  {activity_percent:1000,max_order_value_kco:50000000},"active",1000,10,1700000000000
 );
 assert.equal(baseline.length,1);
 assert.equal(maximum.length,1);
 assert.equal(baseline[0].q,250);
 assert.equal(maximum[0].q,2500);
 assert.equal(maximum[0].side,"buy");
});

test("market AI can price an unquoted IPO from its primary issue lot",()=>{
 const company={s:"KIPO",p:0,o:0,sh:100000};
 const ipoState={
  newsArticles:[],
  corp:{KIPO:{primaryAvailableShares:5000,primaryIssueLots:[{id:"ipo-kipo-1",quantity:5000,price:120}]}}
 };
 const quote=resolveAggregateQuote(company,ipoState);
 assert.deepEqual(quote,{
  price:120,open:120,source:"primary",issueLotId:"ipo-kipo-1",availableShares:5000
 });
 assert.equal(
  chooseAggregateSide({...company,p:quote.price,o:quote.open},ipoState,{},1000,"active"),
  "buy"
 );
});
test("market AI supports legacy primary inventory with a known issue price",()=>{
 const quote=resolveAggregateQuote(
  {s:"KLEG",p:0,o:0},
  {corp:{KLEG:{primaryAvailableShares:250,primaryIssuePrice:80}}}
 );
 assert.equal(quote?.price,80);
 assert.equal(quote?.issueLotId,"legacy-KLEG");
 assert.equal(quote?.source,"primary");
});
test("active market AI prioritizes larger price moves",()=>{
 const companies=[
  {s:"CALM",p:101,o:100},
  {s:"ACTIVE",p:118,o:100},
  {s:"MID",p:105,o:100}
 ];
 assert.deepEqual(
  rankAggregateCompanies(companies,{newsArticles:[]},"active","batch-1").map(item=>item.s),
  ["ACTIVE","MID","CALM"]
 );
});
test("market AI prefers a verified market quote when one already exists",()=>{
 const company={s:"KQ",p:105,o:100};
 const state={
  corp:{KQ:{primaryAvailableShares:400,primaryIssueLots:[{id:"ipo-kq",quantity:400,price:90}]}}
 };
 assert.deepEqual(resolveAggregateQuote(company,state),{
  price:105,open:100,source:"market",issueLotId:"",availableShares:0
 });
});
test("market AI uses the IPO price when primary shares are the only remaining inventory",()=>{
 const company={s:"KNEW",p:150,o:100,sh:100000};
 const state={
  newsArticles:[],
  corp:{KNEW:{
   primaryAvailableShares:2000,
   secondaryAvailableShares:0,
   primaryIssueLots:[{id:"issue-knew",quantity:2000,price:108}]
  }}
 };
 const quote=resolveAggregateQuote(company,state);
 assert.equal(quote?.source,"primary");
 assert.equal(quote?.price,108);
 assert.equal(
  chooseAggregateSide({...company,p:quote.price,o:quote.open},state,{},1000,"active"),
  "buy"
 );
});


function matchingDb(rows) {
 const updates=[];
 return {
  updates,
  marketAccounts:{
   async withOpenOrders(){ return rows; },
   async prepareUpdate(row,expectedVersion){
    const update={row,expectedVersion};
    updates.push(update);
    return update;
   }
  }
 };
}

function stockState() {
 return {
  cos:[{s:"KRTC",n:"KURO TECH",p:100,o:100,sh:100000,vol:0}],
  corp:{},
  halt:false,
  priceHistory:{},
  priceBars:{}
 };
}

test("aggregate BOT buys from a user's backed sell order and persists both legs",async()=>{
 const now=new Date().toISOString();
 const seller={
  user_id:"seller-1",cash:500,
  holdings_json:JSON.stringify({KRTC:{q:10,a:80}}),
  wallets_json:"{}",
  orders_json:JSON.stringify([{id:"ask-1",side:"sell",sym:"KRTC",q:4,lp:100,createdAtMs:1}]),
  history_json:"[]",fx_history_json:"[]",version:3,created_at:now,updated_at:now
 };
 const db=matchingDb([seller]);
 const state=stockState();
 const bot={cash:10000,hold:{},hist:[]};
 const result=await marketMatchAggregateBotOrders(db,state,bot,[
  {key:"KRTC|buy",symbol:"KRTC",side:"buy",quantity:4,limitPrice:105}
 ],Date.now());

 assert.equal(result.fills.length,1);
 assert.equal(result.fills[0].quantity,4);
 assert.equal(result.fills[0].price,100);
 assert.equal(result.fills[0].fee,0.4);
 assert.equal(result.remainingByKey.get("KRTC|buy"),0);
 assert.equal(bot.cash,9599.6);
 assert.equal(bot.hold.KRTC.q,4);
 assert.equal(seller.cash,500,"the fetched database row remains unchanged until the guarded transaction commits");
 assert.equal(JSON.parse(seller.holdings_json).KRTC.q,10,"source row is not mutated before the transaction");
 assert.equal(db.updates.length,1);
 const saved= db.updates[0].row;
 assert.equal(Number(saved.cash),899.6);
 assert.equal(JSON.parse(saved.holdings_json).KRTC.q,6);
 assert.deepEqual(JSON.parse(saved.orders_json),[]);
 assert.equal(JSON.parse(saved.history_json)[0].tradeType,"matched");
 assert.equal(state.cos[0].vol,4);
});

test("aggregate BOT sells held shares into a backed user buy order",async()=>{
 const now=new Date().toISOString();
 const buyer={
  user_id:"buyer-1",cash:10000,holdings_json:"{}",wallets_json:"{}",
  orders_json:JSON.stringify([{id:"bid-1",side:"buy",sym:"KRTC",q:3,lp:110,createdAtMs:1}]),
  history_json:"[]",fx_history_json:"[]",version:2,created_at:now,updated_at:now
 };
 const db=matchingDb([buyer]);
 const state=stockState();
 const bot={cash:1000,hold:{KRTC:{q:5,a:90}},hist:[]};
 const result=await marketMatchAggregateBotOrders(db,state,bot,[
  {key:"KRTC|sell",symbol:"KRTC",side:"sell",quantity:3,limitPrice:100}
 ],Date.now());

 assert.equal(result.fills.length,1);
 assert.equal(result.fills[0].quantity,3);
 assert.equal(result.fills[0].price,110);
 assert.equal(result.fills[0].fee,0.33);
 assert.equal(result.remainingByKey.get("KRTC|sell"),0);
 assert.equal(bot.cash,1329.67);
 assert.equal(bot.hold.KRTC.q,2);
 assert.equal(db.updates.length,1);
 const saved=db.updates[0].row;
 assert.equal(Number(saved.cash),9669.67);
 assert.equal(JSON.parse(saved.holdings_json).KRTC.q,3);
 assert.deepEqual(JSON.parse(saved.orders_json),[]);
 assert.equal(JSON.parse(saved.history_json)[0].tradeType,"matched");
 assert.equal(state.cos[0].vol,3);
});

test("aggregate BOT does not cross sell orders above its buy limit or buy orders below its sell limit",async()=>{
 const now=new Date().toISOString();
 const seller={
  user_id:"seller-2",cash:0,holdings_json:JSON.stringify({KRTC:{q:5,a:80}}),
  wallets_json:"{}",orders_json:JSON.stringify([
   {id:"ask-high",side:"sell",sym:"KRTC",q:5,lp:120,createdAtMs:1}
  ]),history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
 };
 const buyer={
  user_id:"buyer-2",cash:10000,holdings_json:"{}",wallets_json:"{}",
  orders_json:JSON.stringify([{id:"bid-low",side:"buy",sym:"KRTC",q:5,lp:80,createdAtMs:2}]),
  history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
 };
 const db=matchingDb([seller,buyer]);
 const state=stockState();
 const bot={cash:10000,hold:{KRTC:{q:5,a:90}},hist:[]};
 const result=await marketMatchAggregateBotOrders(db,state,bot,[
  {key:"KRTC|buy",symbol:"KRTC",side:"buy",quantity:2,limitPrice:100},
  {key:"KRTC|sell",symbol:"KRTC",side:"sell",quantity:2,limitPrice:100}
 ],Date.now());

 assert.equal(result.fills.length,0);
 assert.equal(result.remainingByKey.get("KRTC|buy"),2);
 assert.equal(result.remainingByKey.get("KRTC|sell"),2);
 assert.equal(db.updates.length,0);
 assert.equal(bot.cash,10000);
 assert.equal(bot.hold.KRTC.q,5);
});

test("aggregate BOT cannot sell more shares than its portfolio owns",async()=>{
 const now=new Date().toISOString();
 const buyer={
  user_id:"buyer-3",cash:10000,holdings_json:"{}",wallets_json:"{}",
  orders_json:JSON.stringify([{id:"bid-3",side:"buy",sym:"KRTC",q:8,lp:110,createdAtMs:1}]),
  history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
 };
 const db=matchingDb([buyer]);
 const state=stockState();
 const bot={cash:1000,hold:{KRTC:{q:3,a:90}},hist:[]};
 const result=await marketMatchAggregateBotOrders(db,state,bot,[
  {key:"KRTC|sell",symbol:"KRTC",side:"sell",quantity:8,limitPrice:100}
 ],Date.now());

 assert.equal(result.fills.reduce((sum,item)=>sum+item.quantity,0),3);
 assert.equal(result.remainingByKey.get("KRTC|sell"),5);
 assert.equal(Number(bot.hold.KRTC?.q||0),0);
 assert.equal(db.updates.length,1);
 assert.equal(JSON.parse(db.updates[0].row.holdings_json).KRTC.q,3);
});



test("market maker posts a cash-backed bid and does not invent an ask without held shares",()=>{
 const company={s:"KRTC",p:100,o:100,sh:1000000};
 const quotes=buildAggregateMarketMakerOrders(
  [company],{newsArticles:[]},{cash:10000,hold:{}},
  {activity_percent:100,max_order_value_kco:625000},"active",1000,10,1700000000000
 );
 const bids=quotes.filter(order=>order.side==="buy");
 const asks=quotes.filter(order=>order.side==="sell");
 assert.equal(bids.length,1);
 assert.equal(asks.length,0);
 assert.equal(bids[0].lp,company.p,"active Lv.1000 should quote at the live midpoint");
 assert.ok(bids[0].q*bids[0].lp*1.001<=10000+1e-7);
 assert.equal(bids[0].marketMaker,true);
});

test("market maker adds an inventory-backed ask when the BOT owns shares",()=>{
 const company={s:"KRTC",p:100,o:100,sh:1000000};
 const quotes=buildAggregateMarketMakerOrders(
  [company],{newsArticles:[]},{cash:10000,hold:{KRTC:{q:40,a:90}}},
  {activity_percent:100,max_order_value_kco:625000},"active",1000,10,1700000000000
 );
 const bid=quotes.find(order=>order.side==="buy");
 const ask=quotes.find(order=>order.side==="sell");
 assert.ok(bid);
 assert.ok(ask);
 assert.equal(ask.lp,company.p,"active Lv.1000 ask should be immediately executable at the live midpoint");
 assert.equal(bid.lp,ask.lp,"active Lv.1000 should keep a zero-spread two-sided quote");
 assert.ok(ask.q<=40);
 assert.equal(ask.sym,"KRTC");
});

test("active trader places only a cash-backed buy when it has no shares",()=>{
 const company={s:"KRTC",p:100,o:100,sh:1000000};
 const orders=buildAggregateTraderOrders(
  [company],{newsArticles:[]},{cash:10000,hold:{}},
  {activity_percent:1000,max_order_value_kco:625000},"active",1000,10,1700000000000
 );
 assert.equal(orders.length,1);
 assert.equal(orders[0].side,"buy");
 assert.equal(orders[0].lp,100);
 assert.ok(orders[0].q*orders[0].lp*1.001<=10000+1e-7);
 assert.equal(orders[0].marketBot,"kuro-market-trader");
});

test("active trader prioritizes and crosses a backed maker ask when it has a buy signal",()=>{
 const company={s:"KRTC",p:100,o:100,sh:1000000};
 const orders=buildAggregateTraderOrders(
  [company],state,{cash:10000,hold:{}},
  {activity_percent:1000,max_order_value_kco:625000},"active",1000,10,1700000000000,
  [{id:"maker-ask",sym:"KRTC",side:"sell",q:4,lp:100,createdAtMs:1,marketMaker:true}]
 );
 assert.equal(orders.length,1);
 assert.equal(orders[0].side,"buy");
 assert.equal(orders[0].lp,100);
 assert.equal(orders[0].q,4);
 assert.equal(orders[0].counterpartyBotId,"kuro-market-maker");
});

test("active trader sells into a backed maker bid using its own held inventory",()=>{
 const company={s:"KRTC",p:101,o:100,sh:1000000};
 const orders=buildAggregateTraderOrders(
  [company],state,{cash:10000,hold:{KRTC:{q:8,a:100}}},
  {activity_percent:1000,max_order_value_kco:625000},"active",1000,10,1700000000000,
  [{id:"maker-bid",sym:"KRTC",side:"buy",q:3,lp:101,createdAtMs:1,marketMaker:true}]
 );
 assert.equal(orders.length,1);
 assert.equal(orders[0].side,"sell");
 assert.equal(orders[0].lp,101);
 assert.equal(orders[0].q,3);
 assert.equal(orders[0].counterpartyBotId,"kuro-market-maker");
});

test("active trader sells only its own profitable inventory",()=>{
 const company={s:"KRTC",p:101,o:100,sh:1000000};
 const orders=buildAggregateTraderOrders(
  [company],{newsArticles:[]},{cash:10000,hold:{KRTC:{q:12,a:100}}},
  {activity_percent:1000,max_order_value_kco:625000},"active",1000,10,1700000000000
 );
 assert.equal(orders.length,1);
 assert.equal(orders[0].side,"sell");
 assert.equal(orders[0].q,12);
 assert.equal(orders[0].lp,101);
});

test("market maker skips unquoted companies without a verified primary quote and never creates phantom inventory",()=>{
 const company={s:"KNEW",p:0,o:0,sh:1000000};
 const quotes=buildAggregateMarketMakerOrders(
  [company],{newsArticles:[],corp:{}},{cash:10000,hold:{}},
  {activity_percent:100,max_order_value_kco:625000},"active",1000,10,1700000000000
 );
 assert.deepEqual(quotes,[]);
});

test("active market maker spread tightens with its configured level while other strategies keep a protective spread",()=>{
 const company={s:"KRTC",p:100,o:100,sh:1000000};
 const activeMid=buildAggregateMarketMakerOrders(
  [company],state,{cash:10000,hold:{KRTC:{q:10,a:95}}},
  {activity_percent:100,max_order_value_kco:625000},"active",500,10,1700000000000
 );
 const activeBid=activeMid.find(order=>order.side==="buy");
 const activeAsk=activeMid.find(order=>order.side==="sell");
 assert.ok(activeBid.lp<100);
 assert.ok(activeAsk.lp>100);
 assert.ok(activeAsk.lp-activeBid.lp<=1);

 const balanced=buildAggregateMarketMakerOrders(
  [company],state,{cash:10000,hold:{KRTC:{q:10,a:95}}},
  {activity_percent:100,max_order_value_kco:625000},"balanced",1000,10,1700000000000
 );
 assert.ok(balanced.find(order=>order.side==="buy").lp<100);
 assert.ok(balanced.find(order=>order.side==="sell").lp>100);
});
