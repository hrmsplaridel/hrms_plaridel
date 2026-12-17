'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const paper=require('../src/services/leavePaperCardImport');
const {loadOpeningHistory}=require('../src/services/leaveOpeningHistory');
const H=paper.PAPER_CARD_COLUMNS.join(',');
// employee,from,to,particulars,vl_earned,vl_used,vl_wop,vl_balance,sl_earned,sl_used,sl_wop,sl_balance,qualifying
const end=m=>({'02':28,'04':30,'06':30,'09':30,'11':30}[m]||31);
// [from,to,particulars,vlEarned,vlUsed,vlWop,slEarned,slUsed,qualifying]
const events=[];
for(let i=1;i<=11;i++){
 const m=String(i).padStart(2,'0');
 events.push([`2026-${m}-01`,`2026-${m}-${end(m)}`,'Monthly earning',1.25,0,0,1.25,0,0]);
 if(m==='03')events.push(['2026-03-09','2026-03-11','Vacation leave',0,3,0,0,0,3]);
 if(m==='06')events.push(['2026-06-15','2026-06-19','Sick leave',0,0,0,0,5,0]);
 if(m==='07')events.push(['2026-07-01','2026-07-31','Late/undertime July',0,0.125,0.5,0,0,0]);
 if(m==='10')events.push(['2026-10-12','2026-10-16','Vacation leave',0,5,0,0,0,5]);
}
const f=v=>v?v.toFixed(3):'';
let vl=40.5,sl=50;
const lines=['24,2026-01-01,2026-01-01,Balance forward,,,,40.500,,,,50.000,',...events.map(([from,to,p,ve,vu,vw,se,su,q])=>{
 vl+=ve-vu;sl+=se-su;return `24,${from},${to},${p},${f(ve)},${f(vu)},${f(vw)},${vl.toFixed(3)},${f(se)},${f(su)},,${sl.toFixed(3)},${q||''}`;
})];
// Row 6 is the March vacation leave: 44.250 - 3 = 41.250.
const MARCH_VL=4;
const csv=(...rows)=>`${H}\r\n${rows.join('\r\n')}\r\n`;

test('paper card CSV requires the exact columns',()=>{
 for(const bad of ['',H,H.replace('vl_balance','vl_bal')+'\n'+lines[0],H+'\n24,2026-01-01'])
  assert.throws(()=>paper.parsePaperCardCsv(bad),e=>e.statusCode===400);
 assert.equal(paper.parsePaperCardCsv('﻿'+csv(lines[0]))[0].vl_balance,'40.500');
});

test('every line balance is recomputed and the last line becomes the opening balance',()=>{
 const [result]=paper.buildPaperCards(paper.parsePaperCardCsv(csv(...lines)));
 assert.deepEqual(result.errors,[]);
 assert.deepEqual(result.opening,{employee_number:'24',cutoff_date:'2026-11-30',vacation_leave_days:'46.125',
  sick_leave_days:'58.750',qualifying_leave_days:'8.000'});
 assert.equal(result.history.length,lines.length);
 assert.deepEqual([result.history[0].entry_type,result.history[0].vl_earned,result.history[0].sl_earned],['balance_forward','40.500','50.000']);
 const late=result.history.find(h=>h.particulars==='Late/undertime July');
 assert.deepEqual([late.entry_type,late.vl_used,late.vl_without_pay],['entry','0.125','0.500']);
});

test('a wrong running balance names the expected value',()=>{
 const broken=[...lines];broken[MARCH_VL]=broken[MARCH_VL].replace(',41.250,',',42.250,');
 const [result]=paper.buildPaperCards(paper.parsePaperCardCsv(csv(...broken)));
 assert.equal(result.errors.length,1);assert.equal(result.errors[0].row,MARCH_VL+2);
 assert.match(result.errors[0].error,/VL balance should be 41\.250 \(44\.250 \+ 0\.000 − 3\.000\), not 42\.250/);
});

test('a missing balance is reported once and the next line is still checked correctly',()=>{
 const missing=[...lines];missing[1]=missing[1].replace(/,41\.750,1\.250,,,51\.250,/,',,1.250,,,,');
 const [result]=paper.buildPaperCards(paper.parsePaperCardCsv(csv(...missing)));
 assert.deepEqual(result.errors.map(e=>e.row),[3]);
 assert.match(result.errors[0].error,/VL and SL balance/);
});

for(const [name,rows,pattern] of [
 ['first line with usage',['24,2026-01-01,2026-01-01,Balance forward,1.250,,,40.500,,,,50.000,'],/first line must be the balance forward/],
 ['missing balance',[lines[0],'24,2026-01-01,2026-01-31,Monthly earning,1.250,,,,1.250,,,51.250,'],/VL and SL balance/],
 ['negative balance',['24,2026-01-01,2026-01-01,Balance forward,,,,1.000,,,,0,','24,2026-01-05,2026-01-06,Vacation leave,,2.000,,-1.000,,,,0,'],/non-negative|three decimal/],
 ['reversed period',[lines[0],'24,2026-02-10,2026-02-01,Monthly earning,1.250,,,41.750,1.250,,,51.250,'],/period/i],
 ['four decimals',[lines[0],'24,2026-01-01,2026-01-31,Monthly earning,1.2500,,,41.750,1.250,,,51.250,'],/three decimal/],
 ['bad employee number',['abc,2026-01-01,2026-01-01,Balance forward,,,,1,,,,1,'],/employee number/],
]) test(`paper card line is rejected: ${name}`,()=>{
 const results=paper.buildPaperCards(paper.parsePaperCardCsv(csv(...rows)));
 const errors=results.flatMap(r=>r.errors);
 assert.ok(errors.length,'expected an error');assert.match(errors.map(e=>e.error).join(' | '),pattern);
});

const ID='11111111-1111-4111-8111-111111111111';
const actor={id:'22222222-2222-4222-8222-222222222222',role:'hr'};
function fakePool({setup=null,hasHistory=false,known=true}={}){
 const calls=[];
 const client={release(){},query:async(sql,params=[])=>{
  calls.push({sql,params});
  if(/FROM users WHERE employee_number=ANY/.test(sql))return {rows:known?[{id:ID,employee_number:24,full_name:'Lorna Villamor',date_hired:'2021-09-06'}]:[]};
  if(/FROM leave_opening_balance_setups opening/.test(sql))return {rows:setup?[{user_id:ID,has_history:hasHistory,...setup}]:[]};
  if(/FROM users WHERE id=\$1::uuid FOR SHARE/.test(sql))return {rows:[{id:ID,role:'employee',employment_type:'permanent',leave_credit_eligible:true,is_active:true,employment_status:'active',date_hired:'2021-09-06'}]};
  if(/FROM leave_balances WHERE user_id=\$1::uuid AND leave_type=ANY/.test(sql))return {rows:['sickLeave','vacationLeave'].map(t=>({leave_type:t,earned_days:0,used_days:0,pending_days:0,adjusted_days:0,last_accrual_date:null}))};
  if(/^UPDATE leave_balances/.test(sql))return {rows:[{leave_type:params[1]}]};
  if(/INSERT INTO leave_opening_balance_setups/.test(sql))return {rows:[{user_id:params[0]}]};
  return {rows:[]};
 }};
 return {calls,connect:async()=>client};
}
const nov30=lines;
// Card ending mid-month (Nov 28) to test the month-end cutoff rule.
const nov28=lines.map(l=>l.replace('2026-11-01,2026-11-30','2026-11-01,2026-11-28'));
const options={today:'2026-12-14'};
const has=(pool,re)=>pool.calls.some(c=>re.test(c.sql));

test('preview of a new employee validates the opening balance without saving',async()=>{
 const pool=fakePool();
 const result=await paper.runPaperCardImport(pool,{actor,csv:csv(...nov30)},options);
 assert.equal(result.valid,true,JSON.stringify(result));
 assert.deepEqual(result.employees[0],{employee_number:'24',employee_name:'Lorna Villamor',mode:'opening',cutoff_date:'2026-11-30',
  vacation_leave_days:'46.125',sick_leave_days:'58.750',qualifying_leave_days:'8.000',lines:nov30.length,error:null});
 assert.equal(has(pool,/INSERT INTO leave_opening_history/),false);assert.equal(pool.calls.at(-1).sql,'ROLLBACK');
});

test('import saves the opening balance and the card lines in one transaction',async()=>{
 const pool=fakePool();
 const result=await paper.runPaperCardImport(pool,{actor,csv:csv(...nov30),commit:true,confirmed:true},options);
 assert.equal(result.imported,1);assert.equal(result.history_imported,nov30.length);
 const setup=pool.calls.findIndex(c=>/INSERT INTO leave_opening_balance_setups/.test(c.sql));
 const history=pool.calls.findIndex(c=>/INSERT INTO leave_opening_history/.test(c.sql));
 assert.ok(setup>=0&&history>setup);assert.equal(pool.calls.at(-1).sql,'COMMIT');
 const saved=pool.calls[setup].params;assert.ok(saved.includes(8));
});

test('a balance-only card records the opening balance without history lines',async()=>{
 const pool=fakePool();
 const result=await paper.runPaperCardImport(pool,{actor,csv:csv('24,2026-11-30,2026-11-30,Balance per leave card,,,,1.167,,,,1.167,'),commit:true,confirmed:true},options);
 assert.equal(result.imported,1);assert.equal(result.history_imported,0);
 assert.equal(has(pool,/INSERT INTO leave_opening_history/),false);
});

test('a card for an employee with a recorded balance only adds the history',async()=>{
 const setup={cutoff_date:'2026-11-30',vacation_leave_days:'46.125',sick_leave_days:'58.750'};
 const preview=await paper.runPaperCardImport(fakePool({setup}),{actor,csv:csv(...nov30)},options);
 assert.equal(preview.valid,true,JSON.stringify(preview));assert.equal(preview.employees[0].mode,'history');
 const pool=fakePool({setup});
 const result=await paper.runPaperCardImport(pool,{actor,csv:csv(...nov30),commit:true,confirmed:true},options);
 assert.equal(result.imported,0);assert.equal(result.history_imported,nov30.length);
 assert.equal(has(pool,/UPDATE leave_balances|INSERT INTO leave_balance_ledger|INSERT INTO leave_opening_balance_setups/),false);
});

test('adding history must match the recorded cutoff and balances, once',async()=>{
 const run=setup=>paper.runPaperCardImport(fakePool(setup),{actor,csv:csv(...nov30)},options);
 const gap=await run({setup:{cutoff_date:'2026-11-30',vacation_leave_days:'47.125',sick_leave_days:'58.750'}});
 assert.equal(gap.valid,false);assert.match(gap.employees[0].error,/Vacation Leave.*47\.125/);
 const cutoff=await run({setup:{cutoff_date:'2026-10-31',vacation_leave_days:'46.125',sick_leave_days:'58.750'}});
 assert.match(cutoff.employees[0].error,/recorded opening cutoff is 2026-10-31/);
 const twice=await run({setup:{cutoff_date:'2026-11-30',vacation_leave_days:'46.125',sick_leave_days:'58.750'},hasHistory:true});
 assert.match(twice.employees[0].error,/already recorded/);
 const only=await paper.runPaperCardImport(fakePool({setup:{cutoff_date:'2026-11-30',vacation_leave_days:'1',sick_leave_days:'1'}}),
  {actor,csv:csv('24,2026-11-30,2026-11-30,Balance,,,,1,,,,1,')},options);
 assert.match(only.employees[0].error,/already recorded/);
});

test('cutoff must be a completed month end and errors block the whole import',async()=>{
 const pool=fakePool();
 const result=await paper.runPaperCardImport(pool,{actor,csv:csv(...nov28)},options);
 assert.equal(result.valid,false);assert.match(result.employees[0].error,/last day of a completed month/);
 await assert.rejects(paper.runPaperCardImport(fakePool(),{actor,csv:csv(...nov28),commit:true,confirmed:true},options),e=>e.statusCode===422);
});

test('line errors, unknown employees, access and confirmation are enforced',async()=>{
 const broken=[...nov30];broken[MARCH_VL]=broken[MARCH_VL].replace(',41.250,',',42.250,');
 const bad=await paper.runPaperCardImport(fakePool(),{actor,csv:csv(...broken)},options);
 assert.equal(bad.valid,false);assert.equal(bad.line_errors[0].row,MARCH_VL+2);assert.match(bad.employees[0].error,/Fix the listed lines/);
 const unknown=await paper.runPaperCardImport(fakePool({known:false}),{actor,csv:csv(...nov30)},options);
 assert.match(unknown.employees[0].error,/not found/);
 await assert.rejects(paper.runPaperCardImport(fakePool(),{actor:{id:actor.id,role:'employee'},csv:csv(...nov30)},options),e=>e.statusCode===403);
 await assert.rejects(paper.runPaperCardImport(fakePool(),{actor,csv:csv(...nov30),commit:true},options),/Confirm/);
});

test('leave card history is loaded in stored order with numeric days',async()=>{
 const db={query:async(sql,params)=>{
  assert.match(sql,/ORDER BY line_no/);assert.equal(params[0],ID);
  return {rows:[{line_no:1,entry_type:'balance_forward',period_from:'2026-01-01',period_to:'2026-01-01',particulars:'Forward',
   vl_earned:'40.500',vl_used:'0.000',vl_without_pay:'0.000',sl_earned:'50.000',sl_used:'0.000',sl_without_pay:'0.000'}]};
 }};
 const rows=await loadOpeningHistory(db,ID);
 assert.equal(rows[0].vl_earned,40.5);assert.equal(rows[0].entry_type,'balance_forward');
});
