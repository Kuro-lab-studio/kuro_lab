import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseAggregateSide,
  MARKET_BOT_VIRTUAL_POPULATION,
  MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK
} from "../market-bots-d1.js";

const state={newsArticles:[]};

test("aggregate BOT represents the full virtual participant pool with one shared strategy",()=>{
 assert.equal(MARKET_BOT_VIRTUAL_POPULATION,10000);
 assert.equal(MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK,100);
});
test("aggregate BOT creates buy demand for a reasonably priced listing",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1129.72,o:1000},state,{}),"buy");
});
test("aggregate BOT sells a profitable aggregate holding",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1129.72,o:1000},state,{q:20,a:1000}),"sell");
});
test("aggregate BOT does not buy after a sharp price increase without positive news",()=>{
 assert.equal(chooseAggregateSide({s:"KRTC",p:1400,o:1000},state,{}),null);
});
test("aggregate BOT avoids new purchases when relevant market news is negative",()=>{
 const negative={newsArticles:[{status:"published",factIds:["quote-KRTC"],title:"KRTC 下方修正",summary:"業績下落"}]};
 assert.equal(chooseAggregateSide({s:"KRTC",p:1000,o:1000},negative,{}),null);
});
