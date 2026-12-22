import test from "node:test";
import assert from "node:assert/strict";
import { chooseAggregateSide, resolveAggregateQuote, rankAggregateCompanies } from "../market-bots-d1.js";

const state={newsArticles:[]};

test("market AI creates buy demand within its entry range",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1100,o:1000},state,{}),"buy");
});
test("market AI sells a profitable consolidated holding",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1129.72,o:1000},state,{q:20,a:1000}),"sell");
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
