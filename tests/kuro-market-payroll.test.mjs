import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const worker = read("kuro-market-d1.js");
const marketDb = read("kuro-market-turso-db.js");
const entry = read("worker.js");
const schema = read("market-turso-schema.js");
const company = read("market/company.html");
const work = read("market/work.html");
const market = read("market/index.html");

const inlineScripts = html => [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1].trim()).filter(Boolean);

test("employee and payroll storage is part of the canonical Market schema", () => {
  for (const table of [
    "market_company_employees",
    "market_company_work_invites",
    "market_company_payroll_ledger"
  ]) {
    assert.ok(schema.includes('name: "' + table + '"'), "missing schema entry " + table);
    assert.ok(worker.includes("CREATE TABLE IF NOT EXISTS " + table), "missing runtime schema " + table);
  }
  assert.match(schema, /UNIQUE\(employee_id,period_key\)/);
  assert.match(schema, /idx_market_company_payroll_user/);
  assert.match(schema, /reason TEXT NOT NULL DEFAULT/);
  assert.match(worker, /ALTER TABLE market_company_payroll_ledger ADD COLUMN reason TEXT NOT NULL DEFAULT/);
});

test("payroll posts company cash, employee KCO and an immutable ledger entry in one guarded batch", () => {
  assert.match(worker, /async function processCompanyPayrollPayment/);
  const start = worker.indexOf("async function processCompanyPayrollPayment");
  const end = worker.indexOf("export async function handleKuroMarketScheduledPayroll", start);
  assert.ok(start >= 0 && end > start);
  const source = worker.slice(start, end);
  assert.match(source, /corp\.cash = Math\.round\(\(companyCash - salary\)/);
  assert.match(source, /account\.cash = Math\.round\(\(Number\(account\.cash \|\| 0\) \+ salary\)/);
  assert.match(source, /marketAccountPrepareUpdate|marketAccountPrepareInsert/);
  assert.match(source, /market_company_payroll_ledger/);
  assert.match(source, /guardedBatch\(db, \[sharedOperation, nextEmployeeOperation, accountOperation, ledgerOperation\]\)/);
  assert.match(source, /already_paid/);
  assert.match(source, /"manual:" \+ String\(nowMs\)/);
  assert.match(source, /already_paid_this_cycle/);
  assert.match(source, /note: reason, reason/);
  assert.match(source, /salary, reason, timestamp, timestamp/);
  assert.match(worker, /payrollExpenses/);
  assert.match(worker, /operating\.profit\+shopRevenue-payrollExpenses/);
});

test("company hiring actions require company authentication and limit employee self-service to the signed-in user", () => {
  const start = worker.indexOf("async function handleKuroMarketCompanyRequest");
  const end = worker.indexOf("const MARKET_NEWS_MODEL", start);
  const source = worker.slice(start, end);
  assert.match(source, /requireMarketCompanyManager\(request, env\)/);
  assert.match(source, /verifyCompanySession\(env, auth\.user, symbol/);
  for (const action of ["employee_search", "employee_invite", "employee_update", "employee_terminate", "employee_cancel_invite", "payroll_run"]) {
    assert.ok(source.includes('body.action === "' + action + '"'), "missing company action " + action);
  }
  const workStart = worker.indexOf("export async function handleKuroMarketWorkRequest");
  const workEnd = worker.indexOf("const MARKET_NEWS_MODEL", workStart);
  assert.ok(workStart >= 0 && workEnd > workStart);
  const workSource = worker.slice(workStart, workEnd);
  assert.match(workSource, /WHERE user_id=\? AND status='active'/);
  assert.match(workSource, /WHERE user_id=\? AND status='pending'/);
  assert.match(workSource, /WHERE id=\? AND user_id=\? AND status='pending'/);
  assert.match(workSource, /WHERE id=\? AND user_id=\? AND status='active'/);
});

test("new companies create the founder employee privately in the same guarded transaction", () => {
  const start = worker.indexOf('if (request.method === "POST" && body.action === "found")');
  const end = worker.indexOf('if (!/^[A-Z0-9]{2,6}$/.test(symbol))', start + 1);
  assert.ok(start >= 0 && end > start);
  const source = worker.slice(start, end);
  assert.doesNotMatch(source, /workOwnerUserId/);
  assert.match(source, /ensureCompanyWorkSchema\(db\)/);
  assert.match(source, /"代表取締役"/);
  assert.match(source, /guardedBatch\(db, \[sharedUpdate, accountUpdate, founderEmployee\]\)/);
  const listStart = worker.indexOf('if (body.action === "employees_list")');
  const listEnd = worker.indexOf('if (body.action === "employee_self_register")', listStart);
  assert.ok(listStart >= 0 && listEnd > listStart);
  assert.doesNotMatch(worker.slice(listStart, listEnd), /workOwnerUserId/);
});

test("employee search includes the signed-in account", () => {
  const start = worker.indexOf('if (body.action === "employee_search")');
  const end = worker.indexOf('if (body.action === "employee_invite")', start);
  assert.ok(start >= 0 && end > start);
  const source = worker.slice(start, end);
  assert.match(source, /const users = \(result\?\.results \|\| \[\]\)\.map\(row=>\(\{/);
  assert.doesNotMatch(source, /filter\(row=>String\(row\.id\)!==String\(auth\.user\.id\)\)/);
  assert.match(source, /username:String\(row\.username/);
});

test("company employee search routes the signed-in user to representative registration", () => {
  assert.match(company, /const isSelf=String\(x\.id\)===String\(d\.viewerUserId\|\|""\)/);
  assert.match(company, /onclick="selfRegisterCompanyEmployee\(\)">自分を代表者として登録/);
  assert.match(company, /onclick="inviteCompanyEmployee/);
  assert.match(company, /already\?'<span class="note">在籍中<\/span>'/);
});

test("company owner can register as an employee even when other staff already exist", () => {
  const start = worker.indexOf('if (body.action === "employee_self_register")');
  const end = worker.indexOf('if (body.action === "employee_search")', start);
  assert.ok(start >= 0 && end > start);
  const source = worker.slice(start, end);
  assert.doesNotMatch(source, /社員が在籍している企業では/);
  assert.match(source, /ON CONFLICT\(company_symbol,user_id\) DO UPDATE/);
  assert.match(company, /const canSelf=Boolean\(d\.viewerUserId\)&&!active\.some\(x=>String\(x\.user_id\)===String\(d\.viewerUserId\)\)/);
});

test("Worker exposes the employee API and runs automatic salary payments", () => {
  assert.match(entry, /handleKuroMarketWorkRequest/);
  assert.match(entry, /url\.pathname === "\/api\/kuro-market\/work"/);
  assert.match(entry, /handleKuroMarketScheduledPayroll\(scopedEnv, scheduledAt\)/);
  assert.match(entry, /marketPayroll,/);
});

test("company management offers hiring, salary settings and payroll controls", () => {
  assert.match(company, /\['employees','人事・給与'\]/);
  for (const term of ["employee_search", "employee_invite", "employee_update", "payroll_run", "自分を代表取締役として登録", "全社員の給与を今すぐ支給"]) {
    assert.ok(company.includes(term), "missing company UI feature " + term);
  }
  assert.match(company, /async function loadCompanyWorkData/);
  assert.match(company, /async function refreshCompanyWorkData/);
  assert.match(company, /ew_pay_reason_/);
  assert.match(company, /ew_bulk_reason/);
  assert.match(work, /理由の記載なし/);
  assert.match(work, /支給理由/);
});

test("My Work page exposes offer acceptance, refusal, resignation and payroll history", () => {
  assert.match(market, /href="\/market\/work\.html"/);
  for (const term of ["採用オファー", "在籍企業", "給与支給履歴", 'data-action="accept"', 'data-action="decline"', 'data-action="resign"']) {
    assert.ok(work.includes(term), "missing My Work feature " + term);
  }
});

test("company landing shows the signed-in user's active employers and password-free My Work route", () => {
  assert.match(company, /window\.loadMyCompanyEmployment=async function/);
  assert.match(company, /fetch\("\/api\/kuro-market\/work"/);
  assert.match(company, /setMyEmploymentRows/);
  assert.match(company, /<span class="pill on">雇用中<\/span>/);
  assert.match(company, /マイワーク（ノーパス）/);
  assert.match(company, /雇用情報は会社パスワード不要/);
});

test("company and employee page inline scripts parse", () => {
  for (const [name, html] of [["company", company], ["work", work]]) {
    const scripts = inlineScripts(html);
    assert.ok(scripts.length > 0, name + " inline scripts exist");
    scripts.forEach((source, index) => {
      assert.doesNotThrow(
        () => new Script(source, { filename: name + "-inline-" + index + ".js" }),
        name + " inline script " + index + " should parse"
      );
    });
  }
});

test("company can issue repeatable extra salary without changing recurring payroll schedule", () => {
  assert.match(worker, /async function processCompanyExtraPayrollPayment/);
  assert.match(worker, /body\.action === "payroll_extra"/);
  const start = worker.indexOf("async function processCompanyExtraPayrollPayment");
  const end = worker.indexOf("export async function handleKuroMarketScheduledPayroll", start);
  const source = worker.slice(start, end);
  assert.match(source, /"extra:" \+ ledgerId/);
  assert.match(source, /guardedBatch\(db, \[sharedOperation, accountOperation, ledgerOperation\]\)/);
  assert.doesNotMatch(source, /UPDATE market_company_employees SET next_pay_at/);
  assert.match(company, /async function payExtraCompanyEmployee/);
  assert.match(company, /通常給与の支給理由/);
  assert.match(company, /一括給与の支給理由/);
  assert.match(company, /臨時給与を支給/);
});

test("market state loads only accounts with open orders", () => {
  assert.match(worker, /async function marketAccountWithOpenOrders\(db\)/);
  assert.match(worker, /marketAccounts\?\.withOpenOrders/);
  assert.match(worker, /const rows = await marketAccountWithOpenOrders\(db\);/);
  assert.match(marketDb, /withOpenOrders: \(\) => this\.getPrivateAccountsWithOpenOrders\(\)/);
  assert.match(marketDb, /FROM market_user_accounts WHERE orders_json IS NOT NULL AND orders_json <> '' AND orders_json <> '\[\]'/);
});
