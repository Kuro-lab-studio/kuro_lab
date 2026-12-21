import test from "node:test";
import assert from "node:assert/strict";
import { chooseAggregateSide } from "../market-bots-d1.js";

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
