'use strict';
const {parseCsvRecords,MAX_ROWS}=require('./leaveOpeningBalanceImport');
const {applyOpeningBalances}=require('./leaveOpeningBalances');
const {reconcileOpeningHistory,insertOpeningHistory}=require('./leaveOpeningHistory');
// One row = one line of an employee's paper leave card, in card order. The first
// line is the balance forward; every later balance is recomputed, and the last
// line becomes the verified opening balance as of its end date (the cutoff).
const PAPER_CARD_COLUMNS=['employee_number','period_from','period_to','particulars',
 'vl_earned','vl_used','vl_without_pay','vl_balance','sl_earned','sl_used','sl_without_pay','sl_balance','qualifying_leave_days'];
const MAX_LINES=3000;
const AMOUNTS=['vl_earned','vl_used','vl_without_pay','sl_earned','sl_used','sl_without_pay','qualifying_leave_days'];
function fail(message,statusCode=400,extra={}){throw Object.assign(new Error(message),{statusCode,...extra});}
function parsePaperCardCsv(csv){
 return parseCsvRecords(csv,{columns:PAPER_CARD_COLUMNS,maxRows:MAX_LINES,
  limitMessage:`Import at most ${MAX_LINES} leave card lines at a time.`});
}
const isPaperCardCsv=csv=>typeof csv==='string'&&
 csv.replace(/^﻿/,'').split(/\r?\n/,1)[0].trim().toLowerCase()===PAPER_CARD_COLUMNS.join(',');
const days=units=>(units/1000).toFixed(3);
function units(value,required=false){
 const text=String(value??'').trim();
 if(text==='')return required?null:0;
 if(!/^\d+(\.\d{1,3})?$/.test(text))return NaN;
 const result=Math.round(Number(text)*1000);
 return Number.isSafeInteger(result)&&result<=9999999999?result:NaN;
}
function isoDate(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return false;
 const parsed=new Date(`${value}T00:00:00Z`);
 return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
function employeeNumber(value){
 const text=String(value||'').trim();
 return /^\d+$/.test(text)&&Number(text)>=1&&Number(text)<=2147483647?String(Number(text)):null;
}
function lineError(row){
 if(!isoDate(row.period_from)||!isoDate(row.period_to))return 'Enter valid period dates (YYYY-MM-DD).';
 if(row.period_to<row.period_from)return 'The period end cannot be before the period start.';
 if(!row.particulars||row.particulars.length>200)return 'Enter the particulars (up to 200 characters).';
 return null;
}
/** Checks each card's arithmetic and derives its opening balance and history lines. */
function buildPaperCards(rows){
 const groups=new Map(),invalid=[];
 for(const row of rows){
  const number=employeeNumber(row.employee_number);
  if(!number){invalid.push({row:row.row,employee_number:row.employee_number,particulars:row.particulars,
   error:'Enter a valid positive employee number, not a name or biometric ID.'});continue;}
  row.employee_number=number;
  if(!groups.has(number))groups.set(number,[]);groups.get(number).push(row);
 }
 const cards=invalid.length?[{employee_number:null,lines:invalid.length,errors:invalid,opening:null,history:[]}]:[];
 for(const [number,group] of groups){
  const errors=[];let previous=null,qualifying=0;
  const history=group.map((row,i)=>{
   const report=message=>errors.push({row:row.row,employee_number:number,particulars:row.particulars,error:message});
   const amount=Object.fromEntries(AMOUNTS.map(c=>[c,units(row[c])]));
   const balance={vl:units(row.vl_balance,true),sl:units(row.sl_balance,true)};
   const basic=lineError(row);let checked=false;
   if(basic)report(basic);
   else if([...Object.values(amount),balance.vl,balance.sl].some(Number.isNaN))report('Enter non-negative days with up to three decimal places.');
   else if(balance.vl===null||balance.sl===null)report('Enter the VL and SL balance on every line.');
   else if(i===0&&Object.values(amount).some(Boolean))report('The first line must be the balance forward: fill in only the VL and SL balance columns.');
   else if(i>0&&previous){
    // Carry the correct balance forward so one typo is reported once.
    const expected={};
    for(const [label,key] of [['VL','vl'],['SL','sl']]){
     const earned=amount[`${key}_earned`],used=amount[`${key}_used`];
     expected[key]=previous[key]+earned-used;
     if(expected[key]!==balance[key])
      report(`${label} balance should be ${days(expected[key])} (${days(previous[key])} + ${days(earned)} − ${days(used)}), not ${days(balance[key])}.`);
    }
    previous=expected;
    checked=true;
   }
   // A line rejected before its balance check still moves the running balance,
   // so the next line is checked against the right figure.
   if(i>0&&previous&&!checked&&['vl','sl'].every(k=>Number.isFinite(amount[`${k}_earned`])&&Number.isFinite(amount[`${k}_used`])))
    previous={vl:previous.vl+amount.vl_earned-amount.vl_used,sl:previous.sl+amount.sl_earned-amount.sl_used};
   if(i===0&&Number.isFinite(balance.vl)&&Number.isFinite(balance.sl))previous=balance;
   if(Number.isFinite(amount.qualifying_leave_days))qualifying+=amount.qualifying_leave_days;
   const first=i===0;
   return {row:row.row,employee_number:number,entry_type:first?'balance_forward':'entry',
    period_from:row.period_from,period_to:row.period_to,particulars:row.particulars,
    vl_earned:first?row.vl_balance:row.vl_earned,vl_used:first?'':row.vl_used,vl_without_pay:first?'':row.vl_without_pay,
    sl_earned:first?row.sl_balance:row.sl_earned,sl_used:first?'':row.sl_used,sl_without_pay:first?'':row.sl_without_pay};
  });
  const last=group.at(-1);
  cards.push({employee_number:number,lines:group.length,errors,history,
   opening:{employee_number:number,cutoff_date:last.period_to,
    vacation_leave_days:previous?days(previous.vl):null,sick_leave_days:previous?days(previous.sl):null,
    qualifying_leave_days:days(qualifying)}});
 }
 return cards;
}
async function runPaperCardImport(pool,{actor,csv,commit=false,confirmed=false},options={}){
 if(!actor?.id||!['hr','admin'].includes(actor.role))fail('HR or administrator access is required.',403);
 if(commit&&confirmed!==true)fail('Confirm every leave card line was checked against the paper leave card.');
 const cards=buildPaperCards(parsePaperCardCsv(csv));
 const lineErrors=cards.flatMap(c=>c.errors);
 const numbered=cards.filter(c=>c.employee_number);
 if(numbered.length>MAX_ROWS)fail(`Import at most ${MAX_ROWS} employees at a time.`);
 const client=await pool.connect();let transaction=false;
 try{
  await client.query('BEGIN');transaction=true;
  await client.query('SELECT pg_advisory_xact_lock(743022, 0)');
  const employees=numbered.length?(await client.query('SELECT id,employee_number,full_name,date_hired::text AS date_hired FROM users WHERE employee_number=ANY($1::int[])',
   [numbered.map(c=>Number(c.employee_number))])).rows:[];
  const setups=employees.length?(await client.query(`SELECT opening.user_id,to_char(opening.cutoff_date,'YYYY-MM-DD') AS cutoff_date,
     opening.sick_leave_days,opening.vacation_leave_days,
     EXISTS (SELECT 1 FROM leave_opening_history h WHERE h.user_id=opening.user_id) AS has_history
    FROM leave_opening_balance_setups opening WHERE opening.user_id=ANY($1::uuid[]) FOR UPDATE OF opening`,
   [employees.map(e=>e.id)])).rows:[];
  const summaries=[],plans=[];
  const reconcile=(card,target)=>{
   const result=reconcileOpeningHistory(card.history,target);
   for(const row of result.rows)if(row.error&&!lineErrors.some(e=>e.row===row.row))
    lineErrors.push({row:row.row,employee_number:card.employee_number,particulars:row.particulars,error:row.error});
   return result;
  };
  for(const card of numbered){
   const opening=card.opening;
   const summary={employee_number:card.employee_number,employee_name:null,mode:null,cutoff_date:opening.cutoff_date,
    vacation_leave_days:opening.vacation_leave_days,sick_leave_days:opening.sick_leave_days,
    qualifying_leave_days:opening.qualifying_leave_days,lines:card.lines,error:null};
   summaries.push(summary);
   const matches=employees.filter(e=>String(e.employee_number)===card.employee_number);
   if(matches.length!==1){summary.error='Employee number not found or not unique.';continue;}
   const employee=matches[0];summary.employee_name=employee.full_name;
   const setup=setups.find(s=>String(s.user_id)===String(employee.id));
   summary.mode=setup?'history':'opening';
   if(card.errors.length){summary.error='Fix the listed lines on this leave card.';continue;}
   // A balance-forward-only card is a plain opening balance: nothing to explain.
   const withHistory=card.history.length>1;
   if(setup){
    if(setup.has_history)summary.error='Leave history is already recorded for this employee.';
    else if(!withHistory)summary.error='The opening balance is already recorded. Add the paper card lines to import its history.';
    else if(setup.cutoff_date!==opening.cutoff_date)summary.error=`The card ends ${opening.cutoff_date}, but the recorded opening cutoff is ${setup.cutoff_date}.`;
    else{
     const result=reconcile(card,{...setup,date_hired:employee.date_hired});
     if(!result.matches)summary.error=result.error;
     else plans.push({employee_number:card.employee_number,user_id:employee.id,history:result.rows});
    }
    continue;
   }
   const input={...opening,reason:`Paper leave card: ${card.lines} line${card.lines===1?'':'s'} through ${opening.cutoff_date}`,
    userId:employee.id,actor,confirmed:true};
   await client.query('SAVEPOINT paper_card_employee');
   try{await applyOpeningBalances(client,input,options);}
   catch(error){if(!error.statusCode)throw error;summary.error=error.message;}
   finally{
    await client.query('ROLLBACK TO SAVEPOINT paper_card_employee');
    await client.query('RELEASE SAVEPOINT paper_card_employee');
   }
   if(summary.error)continue;
   let history=[];
   if(withHistory){
    const result=reconcile(card,{...opening,date_hired:employee.date_hired});
    if(!result.matches){summary.error=result.error;continue;}
    history=result.rows;
   }
   plans.push({employee_number:card.employee_number,user_id:employee.id,input,history});
  }
  const valid=!lineErrors.length&&summaries.every(s=>!s.error);
  const response={valid,imported:0,history_imported:0,total:summaries.length,employees:summaries,line_errors:lineErrors};
  if(commit&&!valid)fail('Import rejected. Fix the listed leave cards; nothing was saved.',422,response);
  if(commit){
   for(const plan of plans.sort((a,b)=>a.employee_number.localeCompare(b.employee_number))){
    if(plan.input){
     try{await applyOpeningBalances(client,plan.input,options);}
     catch(error){if(!error.statusCode)throw error;fail('An employee changed during import. Nothing was saved. Validate the file again.',409,response);}
     response.imported++;
    }
    response.history_imported+=await insertOpeningHistory(client,plan.user_id,plan.history,actor);
   }
   await client.query('COMMIT');
  }else await client.query('ROLLBACK');
  transaction=false;
  return response;
 }catch(error){if(transaction)await client.query('ROLLBACK');throw error;}
 finally{client.release();}
}
module.exports={PAPER_CARD_COLUMNS,MAX_LINES,parsePaperCardCsv,isPaperCardCsv,buildPaperCards,runPaperCardImport};
