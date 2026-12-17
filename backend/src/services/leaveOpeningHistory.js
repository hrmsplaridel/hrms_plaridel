'use strict';
const {dateOnly}=require('./holidayOverlay');
// Stored lines of an employee's paper leave card up to the opening cutoff.
// History is a verified record only: balances come from the opening setup.
const HISTORY_COLUMNS=['employee_number','entry_type','period_from','period_to','particulars',
 'vl_earned','vl_used','vl_without_pay','sl_earned','sl_used','sl_without_pay'];
const AMOUNT_COLUMNS=HISTORY_COLUMNS.slice(5);
const LABELS={vacationLeave:'Vacation Leave',sickLeave:'Sick Leave'};
function isoDate(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return null;
 const parsed=new Date(`${value}T00:00:00Z`);
 return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value?value:null;
}
const days=units=>(units/1000).toFixed(3);
function validateRow(row){
 if(row.amounts)return;
 row.amounts={};
 const check=()=>{
  if(!['balance_forward','entry'].includes(row.entry_type))return 'Entry type must be balance_forward or entry.';
  if(!isoDate(row.period_from)||!isoDate(row.period_to))return 'Enter valid period dates (YYYY-MM-DD).';
  if(row.period_to<row.period_from)return 'The period end cannot be before the period start.';
  if(!row.particulars||row.particulars.length>200)return 'Enter the particulars (up to 200 characters).';
  for(const column of AMOUNT_COLUMNS){
   const text=String(row[column]??'').trim();
   if(text===''){row.amounts[column]=0;continue;}
   if(!/^\d+(\.\d{1,3})?$/.test(text))return 'Enter non-negative days with up to three decimal places.';
   const value=Math.round(Number(text)*1000);
   if(!Number.isSafeInteger(value)||value>9999999999)return 'Leave history days are out of range.';
   row.amounts[column]=value;
  }
  const {vl_earned,sl_earned,...rest}=row.amounts;
  if(row.entry_type==='balance_forward'&&Object.values(rest).some(Boolean))
   return 'A balance forward row carries the VL and SL balances in the earned columns only.';
  if(row.entry_type==='entry'&&!Object.values(row.amounts).some(Boolean))return 'Enter at least one day amount.';
  return null;
 };
 row.error=check()||row.error||undefined;
}
/** Validates one employee's rows and checks they add up to the opening balance. */
function reconcileOpeningHistory(rows,opening){
 const cutoff=dateOnly(opening.cutoff_date);
 const yearStart=`${cutoff.slice(0,4)}-01-01`;
 const hired=dateOnly(opening.date_hired);
 for(const row of rows){
  validateRow(row);
  if(row.error)continue;
  if(row.period_to>cutoff)row.error=`History must be on or before the cutoff date ${cutoff}.`;
  else if(row.period_from<yearStart)row.error=`History must be within the cutoff year (${yearStart} to ${cutoff}).`;
  else if(row.entry_type==='entry'&&hired&&row.period_from<hired)row.error='History cannot start before the employee’s hire date.';
 }
 const forwards=rows.filter(r=>r.entry_type==='balance_forward'&&!r.error);
 if(forwards.length>1)for(const row of forwards)row.error='Only one balance forward row is allowed per employee.';
 else if(forwards.length===1&&rows.some(r=>r.entry_type==='entry'&&!r.error&&r.period_from<forwards[0].period_from))
  forwards[0].error='The balance forward must come before every entry.';
 const ordered=[...rows].sort((a,b)=>(a.entry_type==='balance_forward'?0:1)-(b.entry_type==='balance_forward'?0:1)||
  String(a.period_from).localeCompare(String(b.period_from))||String(a.period_to).localeCompare(String(b.period_to))||a.row-b.row);
 const total=(earned,used)=>rows.reduce((sum,r)=>sum+(r.amounts[earned]||0)-(r.amounts[used]||0),0);
 const compare=(history,openingDays)=>{
  const target=Math.round(Number(openingDays)*1000);
  return {history:days(history),opening:days(target),difference:days(history-target)};
 };
 const result={vacationLeave:compare(total('vl_earned','vl_used'),opening.vacation_leave_days),
  sickLeave:compare(total('sl_earned','sl_used'),opening.sick_leave_days)};
 const gaps=['vacationLeave','sickLeave'].filter(t=>result[t].difference!=='0.000')
  .map(t=>`${LABELS[t]} history totals ${result[t].history} but the opening balance is ${result[t].opening} (difference ${result[t].difference}).`);
 const rowErrors=rows.some(r=>r.error);
 return {...result,rows:ordered,matches:!rowErrors&&!gaps.length,
  error:rowErrors?'Fix the listed leave history rows.':gaps.join(' ')||null};
}
async function insertOpeningHistory(db,userId,rows,actor){
 if(!rows.length)return 0;
 const records=rows.map((r,i)=>({line_no:i+1,entry_type:r.entry_type,period_from:r.period_from,period_to:r.period_to,
  particulars:r.particulars,...Object.fromEntries(AMOUNT_COLUMNS.map(c=>[c,Number(days(r.amounts[c]))]))}));
 await db.query(`INSERT INTO leave_opening_history (user_id,line_no,entry_type,period_from,period_to,particulars,
   vl_earned,vl_used,vl_without_pay,sl_earned,sl_used,sl_without_pay,created_by)
  SELECT $1::uuid,x.line_no,x.entry_type,x.period_from,x.period_to,x.particulars,
   x.vl_earned,x.vl_used,x.vl_without_pay,x.sl_earned,x.sl_used,x.sl_without_pay,$3::uuid
  FROM jsonb_to_recordset($2::jsonb) AS x(line_no int,entry_type text,period_from date,period_to date,particulars text,
   vl_earned numeric,vl_used numeric,vl_without_pay numeric,sl_earned numeric,sl_used numeric,sl_without_pay numeric)`,
 [userId,JSON.stringify(records),actor.id]);
 return rows.length;
}
async function loadOpeningHistory(db,userId){
 const result=await db.query(`SELECT line_no,entry_type,to_char(period_from,'YYYY-MM-DD') AS period_from,
   to_char(period_to,'YYYY-MM-DD') AS period_to,particulars,${AMOUNT_COLUMNS.join(',')}
  FROM leave_opening_history WHERE user_id=$1::uuid ORDER BY line_no`,[userId]);
 return result.rows.map(r=>({...r,...Object.fromEntries(AMOUNT_COLUMNS.map(c=>[c,Number(r[c])]))}));
}
module.exports={HISTORY_COLUMNS,reconcileOpeningHistory,insertOpeningHistory,loadOpeningHistory};
