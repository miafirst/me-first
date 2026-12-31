import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";

// ─── Storage ──────────────────────────────────────────────────────────────────
// v6: data lives in this browser's localStorage and nowhere else. The old
// Claude-preview storage and its 2-second timer are gone: that timer could start
// the app (and save defaults) before the real data had loaded.
const KEYS = {
  pay:"mf:pay", hours:"mf:hours", paydayday:"mf:paydayday", spendcats:"mf:spendcats",
  goals:"mf:goals", wishlist:"mf:wishlist", spending:"mf:spending",
  recurring:"mf:recurring", budget:"mf:budget",
};
const K_CHECKLIST = "mf:hidechecklist";
const K_BACKUP_AT = "mf:lastbackup";     // date of the last backup
const K_UNDO      = "mf:beforerestore";  // copy taken just before a restore
const K_DAMAGED   = "mf:damaged";        // raw copy of anything unreadable

function storageSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function storageDelete(key) { try { localStorage.removeItem(key); } catch {} }
function storageRead(key) { // small flags only — unreadable just means "not set"
  try { const v = localStorage.getItem(key); return v==null ? null : JSON.parse(v); } catch { return null; }
}

// What each stored item must look like. Used on load AND on restore.
const isNum  = n => typeof n==="number" && Number.isFinite(n);
const isObj  = o => !!o && typeof o==="object" && !Array.isArray(o);
const isDate = d => typeof d==="string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d+"T00:00:00"));
const listOf = ok => v => Array.isArray(v) && v.every(x=>isObj(x)&&ok(x));
const VALID = {
  pay:isNum, hours:isNum, paydayday:n=>isNum(n)&&n>=1&&n<=31,
  spendcats:v=>Array.isArray(v)&&v.every(x=>typeof x==="string"),
  goals:    listOf(g=>isNum(g.target)&&isNum(g.current)),
  wishlist: listOf(w=>isNum(w.price)),
  spending: listOf(x=>isNum(x.amount)&&typeof x.date==="string"),
  recurring:listOf(r=>isNum(r.amount)),
  budget:   listOf(b=>isNum(b.pct)),
};

// Reads everything. Anything present but unreadable is reported in `bad`
// instead of being treated as "empty" and then overwritten.
function readAll() {
  const data = {}, bad = [];
  let raw = null;
  for (const name in KEYS) {
    try { raw = localStorage.getItem(KEYS[name]); }
    catch { return {data:{}, bad:[], blocked:true}; }
    if (raw == null) continue;
    try {
      const v = JSON.parse(raw);
      if (VALID[name](v)) data[name] = v; else bad.push(name);
    } catch { bad.push(name); }
  }
  return {data, bad, blocked:false};
}
function readRaw() {
  const out = {};
  for (const name in KEYS) { try { const v = localStorage.getItem(KEYS[name]); if (v!=null) out[name]=v; } catch {} }
  return out;
}

// ─── Backup files ─────────────────────────────────────────────────────────────
function parseBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { return {error:"This file can't be read. Is it a me, first. backup?"}; }
  if (!isObj(b) || b.app!=="me-first" || !isObj(b.data)) return {error:"This isn't a me, first. backup file."};
  if (b.format!==1) return {error:"This backup comes from a newer version of the app."};
  for (const name in KEYS) {
    if (!(name in b.data))          return {error:`This backup is incomplete (${name} is missing). Nothing was changed.`};
    if (!VALID[name](b.data[name])) return {error:`This backup is damaged (${name}). Nothing was changed.`};
  }
  return {backup:b};
}
// Returns "saved", "cancelled" or "failed". On iPhone this opens the share
// sheet ("Save to Files"); elsewhere it downloads the file.
async function sendFile(name, text) {
  try {
    const file = new File([text], name, {type:"application/json"});
    const touch = navigator.maxTouchPoints > 0;
    if (touch && navigator.canShare && navigator.canShare({files:[file]})) {
      try { await navigator.share({files:[file]}); return "saved"; }
      catch(e) { if (e && e.name==="AbortError") return "cancelled"; } // otherwise fall through to download
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 60000);
    return "saved";
  } catch { return "failed"; }
}

// ─── Design ───────────────────────────────────────────────────────────────────
// Green = money you have. Plum = spending and hours of work. Terracotta = too much.
const C = {
  green:"#214D40", onGreen:"#C9D8CF", dark:"#10271F", plum:"#55304A", gold:"#D9B56A",
  ivory:"#F6ECE2", stone:"#EADCCD", track:"#D3BFAC", line:"#D8C7B6", stoneLine:"#CDB9A5",
  text:"#30251F", grey:"#6B5A50", edge:"#8C7566", field:"#FFFAF4", red:"#9A4A32",
};
const SERIF = {fontFamily:"'Cormorant Garamond', Georgia, serif", fontWeight:500, fontVariantNumeric:"lining-nums"};
const SANS  = "Figtree, system-ui, sans-serif";
const ROW   = {display:"flex", justifyContent:"space-between", alignItems:"center", gap:12};
const COL   = gap => ({display:"flex", flexDirection:"column", gap});

// ─── Defaults ─────────────────────────────────────────────────────────────────
const DEFAULT_CATS = ["Groceries","Transport","Dining","Beauty","Home","Entertainment","Clothing","Health","Travel","Other"];
const DEFAULT_BUDGET = [
  { id:1, label:"Savings",        pct:20, color:"#7a9e7e", cats:[],            kind:"savings"    },
  { id:2, label:"Home & Bills",   pct:30, color:"#c4a882", cats:["Home"],      kind:"spending"   },
  { id:3, label:"Transport",      pct:10, color:"#b8796a", cats:["Transport"], kind:"spending"   },
  { id:4, label:"Groceries",      pct:15, color:"#a8b5c8", cats:["Groceries"], kind:"spending"   },
  { id:5, label:"Personal & Fun", pct:15, color:"#c4a0b0", cats:["Beauty","Entertainment","Clothing","Dining"], kind:"spending" },
  { id:6, label:"Investments",    pct:10, color:"#7a9ea0", cats:[],            kind:"investment" },
];
const SAVE_RATE = 15; // the "€15 less a day" tip on Savings
const WAIT_DAYS = 30; // a wish has waited long enough after this many days
const QUIZ = [
  {q:"Will you use it at least once a week?",  w:3},
  {q:"Do you already own something similar?",  w:-2},
  {q:"Will it make your daily life better?",   w:2},
  {q:"Is it replacing something broken?",      w:2},
  {q:"Will you still want it in 3 months?",    w:3},
];

// ─── Money ────────────────────────────────────────────────────────────────────
const round2 = n => { const v = Math.round((Number(n)||0)*100)/100; return v===0 ? 0 : v; };
const fmt = n => {
  const v = round2(n), d = Number.isInteger(v) ? 0 : 2;
  return (v<0?"−":"") + "€" + Math.abs(v).toLocaleString("en",{minimumFractionDigits:d,maximumFractionDigits:d});
};
// Big headline amounts: whole euros, always rounded towards zero
const fmtBig = n => Math.abs(n)<10 ? fmt(n) : fmt(Math.trunc(n));
const sumAmt = items => round2(items.reduce((a,x)=>a+x.amount,0));
const plural = (n,one,many) => `${n} ${n===1?one:many}`;

// Understands 12,99 and 12.99, 1 234,56, 1.234,56 and 1,234.56. Three digits
// after a single mark can't be cents, so 1.234 and 1,234 both mean 1234.
function parseNum(text) {
  let t = String(text??"").replace(/[\s\u00a0€]/g,"");
  const c = t.lastIndexOf(","), d = t.lastIndexOf(".");
  if (c>=0 && d>=0) t = c>d ? t.replace(/\./g,"").replace(",",".") : t.replace(/,/g,"");
  else if (/^[1-9]\d{0,2}([.,]\d{3})+$/.test(t)) t = t.replace(/[.,]/g,"");
  else t = t.replace(",",".");
  return /^(\d+\.?\d*|\.\d+)$/.test(t) ? parseFloat(t) : NaN;
}
const money = text => { const n = round2(parseNum(text)); return n>0 && n<10000000 ? n : 0; };
const numText = n => { const v = round2(n); return Number.isInteger(v) ? String(v) : v.toFixed(2); };
const toText = n => n ? numText(n) : "";

// ─── Dates ────────────────────────────────────────────────────────────────────
// FIX #1: NEVER use toISOString() for calendar dates — it converts to UTC and
// shifts the day backwards in UTC+ timezones (Tallinn = UTC+2/+3).
// These two helpers are the only way dates cross the string<->Date boundary.
function toLocalISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function localDate(str) {
  return new Date(str + "T00:00:00"); // parse as LOCAL midnight, not UTC midnight
}
function todayLocalISO() {
  return toLocalISO(new Date());
}

// Payday for a given (year, month) — day capped to month length, weekend-shifted
// to the previous Friday. month may be out of range (e.g. 13, -1); it normalizes.
function paydayForMonth(year, month, dayOfMonth) {
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12;
  const lastDay = new Date(y, m + 1, 0).getDate();
  const d = new Date(y, m, Math.min(dayOfMonth, lastDay)); // cap BEFORE constructing
  if (d.getDay() === 6) d.setDate(d.getDate() - 1); // Sat → Fri
  if (d.getDay() === 0) d.setDate(d.getDate() - 2); // Sun → Fri
  return d;
}

const addDays   = (iso,n) => { const d = localDate(iso); d.setDate(d.getDate()+n); return toLocalISO(d); };
const daysFrom  = (a,b) => Math.round((localDate(b)-localDate(a))/86400000); // whole days, safe across clock changes
const dayMonth  = iso => localDate(iso).toLocaleDateString("en-GB",{day:"numeric",month:"short",...(iso.slice(0,4)!==todayLocalISO().slice(0,4)?{year:"numeric"}:{})}).replace("Sept","Sep");
const dayLong   = iso => localDate(iso).toLocaleDateString("en-GB",{day:"numeric",month:"long"});
const shortDay  = iso => localDate(iso).toLocaleDateString("en-GB",{day:"numeric",month:"short"}).replace("Sept","Sep");
const nth       = n => n + (n%10===1&&n!==11 ? "st" : n%10===2&&n!==12 ? "nd" : n%10===3&&n!==13 ? "rd" : "th");
const relDay    = (iso,today) => iso===today ? "today" : iso===addDays(today,-1) ? "yesterday" : dayMonth(iso);

// The pay period a date belongs to: from one payday up to the day before the
// next. A date on payday itself belongs to the period that starts that day.
// `key` is the month the payday belongs to; bill ticks are stored under it.
function periodOf(iso, paydayDay) {
  const y = +iso.slice(0,4), m = +iso.slice(5,7)-1, at = i => toLocalISO(paydayForMonth(y,m+i,paydayDay));
  let i = 1;
  while (at(i) > iso) i--;
  const n = new Date(y, m+i, 1), start = at(i), end = at(i+1);
  return {start, end, last:addDays(end,-1), key:toLocalISO(n).slice(0,7), year:n.getFullYear(), month:n.getMonth(),
          label:`${shortDay(start)} – ${shortDay(addDays(end,-1))}${start.slice(0,4)!==todayLocalISO().slice(0,4)&&addDays(end,-1).slice(0,4)!==todayLocalISO().slice(0,4)?" "+start.slice(0,4):""}`};
}
// Every day of the month falls exactly once between two paydays' set days
function billDue(bill, period, paydayDay) {
  const day = Math.min(28, Math.max(1, Math.round(Number(bill.dayOfMonth))||1));
  return toLocalISO(new Date(period.year, period.month + (day>=paydayDay?0:1), day));
}

// ─── Reading older data ───────────────────────────────────────────────────────
// Fills in what newer versions need, without changing what is already there.
const TRANSFER = "Transfer to Savings", INVEST = "Investment";
const BILL = "Bill"; // a ticked bill, when it is listed together with expenses
const isExpense = x => x.type!==TRANSFER && x.type!==INVEST && x.type!==BILL;
// What was paid for a bill in one pay period, or null. The amount belongs to that
// period, so changing the usual amount later never changes the past.
const paidFor = (b,key) => isObj(b.paid) && isDate(b.paid[key]) ? {date:b.paid[key], amount:isObj(b.paidAmount)&&isNum(b.paidAmount[key]) ? Math.max(0,b.paidAmount[key]) : b.amount} : null;
const text = v => typeof v==="string" ? v : v==null ? "" : String(v);
let lastId = 0;
const newId = () => (lastId = Math.max(Date.now(), lastId+1));
function tidyList(list, fix) {
  const seen = new Set();
  return list.map(x => {
    let id = x.id;
    if (id==null || seen.has(String(id))) id = newId(); // two things must never share an id
    seen.add(String(id));
    return {...fix(x), id};
  });
}
function upgrade(d, asOf) {
  const out = {...d};
  if (d.spendcats) out.spendcats = [...new Set(d.spendcats)];
  if (d.spending) out.spending = tidyList(d.spending, s => {
    const category = s.type===TRANSFER ? "Savings" : s.type===INVEST ? "Investments" : text(s.category)||"Other";
    return {...s, category, name:text(s.name)||category};
  });
  if (d.goals)     out.goals     = tidyList(d.goals,     g => ({...g, name:text(g.name)||"Goal"}));
  if (d.recurring) out.recurring = tidyList(d.recurring, r => {
    const b = {...r, name:text(r.name)||"Bill", category:text(r.category)||"Other"};
    if (r.paid!==undefined && !isObj(r.paid)) delete b.paid;
    // Ticks from before amounts were remembered: keep what the bill costs now
    if (isObj(r.paid) && Object.keys(r.paid).length) b.paidAmount = Object.fromEntries(Object.keys(r.paid).map(k=>[k, isObj(r.paidAmount)&&isNum(r.paidAmount[k]) ? r.paidAmount[k] : r.amount]));
    return b;
  });
  if (d.budget)    out.budget    = tidyList(d.budget,    b => ({...b, label:text(b.label)||"Bucket", cats:Array.isArray(b.cats)?b.cats.filter(c=>typeof c==="string"):[],
      kind:b.kind || (b.label==="Savings"?"savings":b.label==="Investments"?"investment":"spending")}));
  // Wishes used to hold a number of days that never moved. Now they hold the date
  // the wanting began. The id of a wish is the moment it was added.
  if (d.wishlist)  out.wishlist  = tidyList(d.wishlist,  w => {
    if (isDate(w.since)) return {...w, name:text(w.name)||"Wish", category:text(w.category)||"Other"};
    const added = isNum(w.id) && w.id>1.5e12 && w.id<4e12 ? toLocalISO(new Date(w.id)) : asOf;
    const days = Math.min(36500, Math.max(isNum(w.daysWanted)?Math.round(w.daysWanted):0, daysFrom(added,asOf), 0));
    return {...w, name:text(w.name)||"Wish", category:text(w.category)||"Other", since:addDays(asOf,-days)};
  });
  return out;
}

// ─── Rules ────────────────────────────────────────────────────────────────────
const bucketEuros = (b,pay) => isNum(b.eur) ? b.eur : round2(pay*b.pct/100);
const bucketPct   = (b,pay) => isNum(b.eur) ? (pay>0 ? b.eur/pay*100 : 0) : b.pct;
const pctText     = n => String(Math.round(n*10)/10);
function bucketUsed(b, items, bills) {
  if (b.kind==="savings")    return sumAmt(items.filter(s=>s.type===TRANSFER));
  if (b.kind==="investment") return sumAmt(items.filter(s=>s.type===INVEST));
  return round2(sumAmt(items.filter(s=>isExpense(s)&&b.cats.includes(s.category))) + sumAmt(bills.filter(r=>b.cats.includes(r.category))));
}
// 0 to 10, from the saved answers. Older versions started at 5, so "no" to everything scored 5.
function quizScore(w) {
  const a = isObj(w.savedAnswers) ? w.savedAnswers : {};
  if (QUIZ.every((_,i)=>a[i]==="yes"||a[i]==="no"))
    return Math.max(0, Math.min(10, QUIZ.reduce((s,q,i)=>s+(a[i]==="yes"?q.w:0),0)));
  return isNum(w.quizScore) ? w.quizScore : null;
}
// Half from waiting (up to 30 days), half from the quiz
function wishRating(w, today) {
  const days = Math.max(0, daysFrom(w.since, today)), quiz = quizScore(w);
  const score = Math.min(days/WAIT_DAYS,1)*50 + (quiz??3)*5;
  return {days, quiz, ok: score > 74.999};
}
// This week's share of the money left until payday. Weeks run Monday to Sunday and
// are cut off at payday, so a short week gets a share for the days it has.
// Money moved to savings makes the share smaller; it doesn't count as spent.
function weekMoney(items, free, period, today) {
  const monday = addDays(today, -((localDate(today).getDay()+6)%7)), next = addDays(monday,7);
  const start = monday>period.start ? monday : period.start, end = next<period.end ? next : period.end;
  const exp = items.filter(isExpense), inWeek = x => x.date>=start && x.date<end;
  const pool = round2(free - sumAmt(items.filter(x=>!isExpense(x))) - sumAmt(exp.filter(x=>!inWeek(x))));
  const days = daysFrom(start,end), spent = sumAmt(exp.filter(inWeek));
  const plan = round2(Math.max(0,pool)*days/daysFrom(start,period.end)), left = round2(plan-spent);
  return {start, end, days, spent, plan, left, perDay:Math.floor(Math.max(0,left)/daysFrom(today,end)*100+1e-6)/100, first:start===period.start, last:end===period.end};
}
const goalPct = g => g.target>0 ? (g.current>=g.target ? 100 : Math.min(99, Math.max(0, Math.round(g.current/g.target*100)))) : 0;

// ─── Icons ────────────────────────────────────────────────────────────────────
const ICONS = {
  plus:<path d="M12 5v14M5 12h14"/>, right:<path d="M9 5l7 7-7 7"/>, left:<path d="M15 5l-7 7 7 7"/>,
  down:<path d="M5 9l7 7 7-7"/>, close:<path d="M6 6l12 12M18 6L6 18"/>, tick:<path d="M5 12.5l4.5 4.5L19 7.5"/>,
  trash:<path d="M4 7h16M9 7V4.5h6V7M18 7l-1 13H7L6 7"/>,
  sliders:<><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></>,
  gear:<><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></>,
  spending:<><g transform="rotate(10 12 10)"><rect x="3" y="5" width="18" height="10" rx="1.8"/><circle cx="12" cy="10" r="2.4"/><path d="M6.2 10v.01M17.8 10v.01"/></g><path d="M3.4 16.4l.5 2.4a1.6 1.6 0 001.9 1.25L15.8 18.2"/></>,
  budget:<><path d="M12 6.6C10 5.2 7 4.6 3 4.6v13.2c4 0 7 .6 9 2 2-1.4 5-2 9-2V4.6c-4 0-7 .6-9 2z"/><path d="M7 14.6v-1.8M10.3 15.2v-4M13.7 15.2V9.8M17 14.6V8.2"/></>,
  home:<><path d="M4 11l8-7 8 7v9h-5.5v-5h-5v5H4z"/></>,
  savings:<><path d="M5.2 9.2C6.5 7.2 8.9 6 11.6 6c1 0 2 .15 2.9.45C15.3 5.4 16.6 4.8 18 4.8v3.3c.8.7 1.4 1.5 1.8 2.4H21.5v4.2h-1.9c-.5.9-1.2 1.6-2.1 2.2V19.5h-3v-1.3c-.9.2-1.9.3-2.9.3-.7 0-1.4-.05-2-.15V19.5h-3v-2.4C5 16 3.9 14.2 3.9 12.2c0-1.1.45-2.1 1.3-3z"/><path d="M9.3 9.3c1.5-.6 3.1-.6 4.6-.1M16.6 11.2v.01M3.9 12.3C2.8 12.2 2.2 11.4 2.3 10.3"/></>,
  wishlist:<><path d="M12 20S4 15.2 4 9.3A4.3 4.3 0 0112 7a4.3 4.3 0 018 2.3C20 15.2 12 20 12 20z"/></>,
};

// ─── Building blocks ──────────────────────────────────────────────────────────
const Icon = ({name,size=20,w=1.6}) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w}
    strokeLinecap="round" strokeLinejoin="round" style={{display:"block",flex:"none"}}>{ICONS[name]}</svg>
);
const BTN = {
  main:{background:C.green,color:C.ivory}, line:{border:`1.5px solid ${C.green}`,color:C.green},
  red:{border:`1.5px solid ${C.red}`,color:C.red}, redfill:{background:C.red,color:C.ivory}, text:{color:C.green},
};
const Btn = ({kind="main",style,...p}) => <button type="button" {...p} style={{minHeight:52,padding:"6px 16px",borderRadius:20,fontWeight:500,textAlign:"center",
  display:"flex",alignItems:"center",justifyContent:"center",gap:8,...BTN[kind],...style}}/>;
const AddBtn = ({label,icon="plus",children="Add",dark,...p}) => <button type="button" aria-label={label} {...p} style={{height:48,padding:"0 20px",borderRadius:19,flex:"none",
  background:dark?C.green:C.ivory,color:dark?C.ivory:C.text,fontWeight:500,display:"flex",alignItems:"center",gap:8}}><Icon name={icon} size={18} w={icon==="plus"?2:1.8}/>{children}</button>;
const LinkBtn = ({style,...p}) => <button type="button" {...p} style={{minHeight:44,display:"flex",alignItems:"center",gap:6,fontSize:15,fontWeight:500,color:C.green,flex:"none",...style}}/>;
const H2   = ({children,size=27,style,...p}) => <h2 {...p} style={{margin:0,...SERIF,fontStyle:"italic",fontSize:size,lineHeight:1.1,...style}}>{children}</h2>;
const Big  = ({children,color=C.text,size=46}) => <div style={{...SERIF,fontSize:size,lineHeight:1.05,color,overflowWrap:"anywhere"}}>{children}</div>;
const Note = ({children,color=C.grey}) => <p style={{margin:0,fontSize:15,color}}>{children}</p>;
const Card = ({children,style}) => <section style={{background:C.stone,borderRadius:26,padding:20,...style}}>{children}</section>;
const Bar  = ({pct,color=C.plum,label}) => (
  <div role="img" aria-label={label} style={{height:10,borderRadius:5,background:C.track,overflow:"hidden"}}>
    <div style={{width:`${Math.max(0,Math.min(100,pct||0))}%`,height:"100%",borderRadius:5,background:color}}/>
  </div>
);
// One line in a list: title, small print, amount
const Row = ({title,sub,value,onClick,last,inline,label}) => {
  const style = {width:"100%",boxSizing:"border-box",borderTop:`1px solid ${C.line}`,borderBottom:last?`1px solid ${C.line}`:0,minHeight:inline?54:58,padding:"6px 0",display:"flex",alignItems:"center",gap:10,textAlign:"left"};
  const body = <>
    <span style={{flex:1,minWidth:0,overflowWrap:"anywhere"}}><span style={{fontWeight:500}}>{title}</span>{sub && (inline ? " " : <br/>)}{sub && <span style={{fontSize:14,color:C.grey}}>{sub}</span>}</span>
    <span style={{fontSize:17,flex:"none"}}>{value}</span>
    {onClick && !inline && <span style={{color:C.green}}><Icon name="right" w={1.8}/></span>}
  </>;
  return onClick ? <button type="button" aria-label={label} onClick={onClick} style={style}>{body}</button> : <div style={style}>{body}</div>;
};
const Tick = ({on}) => <span style={{width:26,height:26,flex:"none",boxSizing:"border-box",borderRadius:9,border:`1.5px solid ${on?C.green:C.grey}`,background:on?C.green:"transparent",color:C.ivory,display:"flex",alignItems:"center",justifyContent:"center"}}>{on&&<Icon name="tick" size={16} w={3}/>}</span>;
const Chip = ({on,children,style,...p}) => <button type="button" aria-pressed={!!on} {...p} style={{minHeight:44,padding:"4px 15px",borderRadius:15,boxSizing:"border-box",border:`1.5px solid ${on?C.green:C.edge}`,background:on?C.green:"transparent",color:on?C.ivory:C.text,fontSize:15,fontWeight:500,textAlign:"center",overflowWrap:"anywhere",...style}}>{children}</button>;
const Chips = ({label,children}) => <div role="group" aria-label={label} style={{display:"flex",flexWrap:"wrap",gap:8}}>{children}</div>;
const Problem = ({children}) => <div role="alert" style={{fontSize:14,color:C.red,textAlign:"center",minHeight:20}}>{children}</div>;

// ─── Fields (16px text, so an iPhone doesn't zoom in) ─────────────────────────
const FIELD = {background:C.field,border:`1.5px solid ${C.edge}`,borderRadius:16,width:"100%",boxSizing:"border-box",height:50,padding:"0 16px",font:"inherit",color:C.text};
const Labelled = ({label,children}) => <label style={{display:"block",minWidth:0}}><span style={{display:"block",fontSize:14,color:C.grey,marginBottom:5}}>{label}</span>{children}</label>;
const TextField  = ({label,value,onChange,...p}) => <Labelled label={label}><input value={value} maxLength={60} onChange={e=>onChange(e.target.value)} {...p} style={FIELD}/></Labelled>;
const cleanMoney = t => t.replace(/[^\d.,\s]/g,"").slice(0,12);
const MoneyField = ({label,value,onChange,placeholder="0",...p}) => <Labelled label={label}><input value={value} inputMode="decimal" autoComplete="off" placeholder={placeholder} onChange={e=>onChange(cleanMoney(e.target.value))} {...p} style={FIELD}/></Labelled>;
const WholeField = ({label,value,onChange,placeholder="0",...p}) => <Labelled label={label}><input value={value} inputMode="numeric" autoComplete="off" placeholder={placeholder} onChange={e=>onChange(e.target.value.replace(/\D/g,"").slice(0,5))} {...p} style={FIELD}/></Labelled>;
const SelectField = ({label,value,onChange,options}) => { // options: text or [value,text]
  const all = options.map(o=>Array.isArray(o)?o:[o,o]);
  if (!all.some(o=>o[0]===value)) all.unshift([value,value]); // never silently change a category that was removed
  return <Labelled label={label}><span style={{position:"relative",display:"block"}}>
    <select value={value} onChange={e=>onChange(e.target.value)} style={{...FIELD,appearance:"none",WebkitAppearance:"none",paddingRight:44}}>{all.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>
    <span style={{position:"absolute",right:14,top:15,pointerEvents:"none"}}><Icon name="down" w={1.8}/></span>
  </span></Labelled>;
};
const Two = ({children}) => <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",gap:10}}>{children}</div>;

// Today, Yesterday, or a day picked from a calendar. Future days can't be picked.
function DateChips({value,onChange,today}) {
  const [month,setMonth] = useState(null); // first of the month shown, null = closed
  const yday = addDays(today,-1), other = value!==today && value!==yday;
  const move = n => { const d = localDate(month); d.setMonth(d.getMonth()+n); setMonth(toLocalISO(d)); };
  const newest = month!=null && month.slice(0,7)>=today.slice(0,7);
  let cells = [];
  if (month) {
    const d = localDate(month), lead = (d.getDay()+6)%7, count = new Date(d.getFullYear(),d.getMonth()+1,0).getDate();
    cells = [...Array(lead).fill(null), ...Array.from({length:count},(_,i)=>addDays(month,i))];
  }
  const arrow = {width:44,height:44,display:"flex",alignItems:"center",justifyContent:"center"};
  return <>
    <div role="group" aria-label="When" style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8}}>
      <Chip on={value===today} style={{padding:4}} onClick={()=>onChange(today)}>Today</Chip>
      <Chip on={value===yday}  style={{padding:4}} onClick={()=>onChange(yday)}>Yesterday</Chip>
      <Chip on={other}         style={{padding:4}} onClick={()=>setMonth((value>today?today:value).slice(0,8)+"01")}>{other?dayMonth(value):"Other day"}</Chip>
    </div>
    {month && <div style={{position:"fixed",inset:0,zIndex:20,background:"rgba(16,39,31,0.6)",display:"flex",flexDirection:"column"}}>
      <button type="button" aria-label="Close the calendar" onClick={()=>setMonth(null)} style={{flex:1}}/>
      <section role="dialog" aria-label="Choose a date" style={{width:"100%",maxWidth:480,margin:"0 auto",boxSizing:"border-box",background:C.ivory,borderRadius:"30px 30px 0 0",padding:"18px 20px calc(24px + env(safe-area-inset-bottom))"}}>
        <div style={{...ROW,paddingBottom:12}}>
          <button type="button" aria-label="Previous month" onClick={()=>move(-1)} style={arrow}><Icon name="left" size={22}/></button>
          <H2 size={28} aria-live="polite">{localDate(month).toLocaleDateString("en-GB",{month:"long",year:"numeric"})}</H2>
          <button type="button" aria-label="Next month" disabled={newest} onClick={()=>move(1)} style={{...arrow,opacity:newest?0.3:1}}><Icon name="right" size={22}/></button>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,minmax(0,1fr))",rowGap:2,justifyItems:"center"}}>
          {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d=><span key={d} style={{fontSize:13,color:C.grey,paddingBottom:4}}>{d}</span>)}
          {cells.map((iso,i)=>iso===null ? <span key={i}/> :
            <button type="button" key={i} disabled={iso>today} aria-pressed={iso===value} aria-label={localDate(iso).toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric"})+(iso===today?", today":"")}
              onClick={()=>{onChange(iso);setMonth(null);}} style={{width:44,maxWidth:"100%",height:44,boxSizing:"border-box",borderRadius:15,textAlign:"center",
              border:`1.5px solid ${iso===value||iso===today?C.green:"transparent"}`,background:iso===value?C.green:"transparent",color:iso===value?C.ivory:iso>today?"#A8978A":C.text,fontWeight:iso===value||iso===today?600:400}}>{+iso.slice(8)}</button>)}
        </div>
      </section>
    </div>}
  </>;
}

// ─── Windows ──────────────────────────────────────────────────────────────────
function Sheet({title,onClose,children,small,top}) {
  const ref = useRef(null);
  useEffect(()=>{ ref.current?.focus({preventScroll:true}); },[]);
  return <div aria-hidden={top?undefined:true} style={{position:"fixed",inset:0,zIndex:10,background:C.dark,display:"flex",flexDirection:"column",justifyContent:"flex-end",paddingTop:"calc(14px + env(safe-area-inset-top))"}}>
    <div role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1} style={{flex:small?"0 1 auto":1,minHeight:0,overflowY:"auto",overscrollBehavior:"contain",width:"100%",maxWidth:480,margin:"0 auto",boxSizing:"border-box",background:C.ivory,
      borderRadius:"30px 30px 0 0",padding:"14px 20px calc(26px + env(safe-area-inset-bottom))",outline:"none",...COL(16)}}>
      <div style={ROW}><h1 style={{margin:0,minWidth:0,overflowWrap:"anywhere",...SERIF,fontStyle:"italic",fontSize:32,lineHeight:1.05}}>{title}</h1>
        <button type="button" aria-label="Close" onClick={onClose} style={{width:44,height:44,flex:"none",display:"flex",alignItems:"center",justifyContent:"flex-end"}}><Icon name="close" size={24}/></button></div>
      {children}
    </div>
  </div>;
}
const Push  = () => <div style={{flex:1}}/>;
const Stack = ({children}) => <div style={COL(10)}>{children}</div>;

const Ask = ({a,w,...s}) => <Sheet {...s} small title={w.title}>
  <p style={{margin:0,fontSize:17}}>{w.text}</p>
  <Stack><Btn kind={w.red===false?"main":"redfill"} onClick={w.onYes}>{w.yes}</Btn><Btn kind="line" onClick={s.onClose}>{w.no||"Keep it"}</Btn></Stack>
</Sheet>;

function AddWin({a,w,...s}) {
  const [f,setF] = useState(()=>({type:"Expense",amount:"",cat:a.cats[0]||"Other",goal:null,name:"",date:a.today,...w.start}));
  const [more,setMore] = useState(false), [err,setErr] = useState(""), [done,setDone] = useState(false);
  const [wish,setWish] = useState(w.wish||null);
  const set = o => { setErr(""); setF(x=>({...x,...o})); };
  // The five categories you use most come first; the order stays put while the window is open
  const order = useMemo(()=>{ const n={}; a.spending.forEach(x=>{ if(isExpense(x)) n[x.category]=(n[x.category]||0)+1; }); return [...a.cats].sort((p,q)=>(n[q]||0)-(n[p]||0)); },[]);
  const list = order.includes(f.cat) ? order : [f.cat,...order];
  const shown = more||list.length<=6 ? list : list.filter((c,i)=>i<5||c===f.cat);
  const amt = money(f.amount), exp = f.type==="Expense", sav = f.type===TRANSFER;
  const per = a.period(f.date), past = per.start<a.now.start;
  const left = past ? a.available : round2(a.available-amt), color = n => n<0?C.red:C.text;
  const over = n => n<0 ? fmt(-n)+" over" : fmt(n);
  const goal = sav && a.goals.find(g=>g.id===f.goal);
  const rows = [];
  if (goal) { const now=goalPct(goal), then=goalPct({...goal,current:goal.current+amt}); rows.push([goal.name, now===then?`${now}%`:`${then}%, was ${now}%`, C.green]); }
  if (past) rows.push(["Counts in",per.label],["Available to spend",fmt(a.available)+", no change",color(a.available)]);
  else {
    if (exp) {
      const b = a.budget.find(x=>x.kind==="spending"&&x.cats.includes(f.cat));
      const bl = b ? round2(bucketEuros(b,a.pay)-bucketUsed(b,a.nowItems,a.billsNow)-amt) : 0;
      rows.push(b ? [b.label, bl<0?fmt(-bl)+" over":fmt(bl)+" left", color(bl)] : [f.cat,"not in a bucket yet"]);
    } else {
      const bs = a.budget.filter(x=>x.kind===(sav?"savings":"investment")), plan = sumAmt(bs.map(x=>({amount:bucketEuros(x,a.pay)})));
      const moved = round2(sumAmt(a.nowItems.filter(x=>x.type===f.type))+amt);
      rows.push([(sav?"Savings":"Investments")+" this period", plan?`${fmt(moved)} of ${fmt(plan)}`:fmt(moved)]);
    }
    rows.push(["Available to spend",over(left),color(left)]);
    if (a.available>0) { const wk = a.weekWith({type:f.type,category:f.cat,amount:amt,date:f.date}).left; rows.push(["This week", wk<0?`${fmtBig(-wk)} over`:a.week.left>0?`${fmtBig(wk)} left, was ${fmtBig(a.week.left)}`:`${fmtBig(wk)} left`, color(wk)]); }
  }
  const save = () => {
    if (!amt) { setErr(parseNum(f.amount)>=10000000?"That amount is too big.":"Type an amount first."); return; }
    a.addTx({type:f.type,amount:amt,category:exp?f.cat:sav?"Savings":"Investments",name:f.name,date:f.date,goalId:goal?goal.id:""}, wish);
    setDone(true);
  };
  if (done) return <Sheet {...s} title="Add">
    <div aria-live="polite" style={{flex:1,...COL(10),justifyContent:"center",textAlign:"center"}}>
      {a.saveFailed ? <><H2 size={38} style={{color:C.red}}>Not saved</H2><p style={{margin:0,fontSize:17}}>Your phone couldn’t store this. Back up now, before you close the app.</p><Btn onClick={a.backUp}>Back up now</Btn></> :
      <><span style={{alignSelf:"center",color:C.green}}><Icon name="tick" size={44}/></span><H2 size={38}>Saved.</H2>
        <p style={{margin:0,fontSize:17,textWrap:"balance"}}>{a.available<0 ? `That’s ${fmt(-a.available)} more than you have until payday.` : `You have ${fmt(a.available)} until payday, ${a.week.left<=0?"and nothing left for this week":a.week.last?"and it’s the last week":`${fmtBig(a.week.left)} of it this week`}.`}</p></>}
    </div>
    <Btn onClick={s.onClose}>Done</Btn>
    <Btn kind="text" onClick={()=>{setF(x=>({...x,amount:"",name:"",goal:null,type:"Expense",date:a.today}));setWish(null);setDone(false);}}>Add another</Btn>
  </Sheet>;
  return <Sheet {...s} title="Add">
    <div role="group" aria-label="Type" style={{background:C.stone,borderRadius:18,padding:4,display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))"}}>
      {[["Expense","Expense"],[TRANSFER,"Savings"],[INVEST,"Investment"]].map(([t,n])=><button type="button" key={t} aria-pressed={f.type===t} onClick={()=>set({type:t})} style={{height:44,borderRadius:15,textAlign:"center",fontWeight:500,background:f.type===t?C.green:"transparent",color:f.type===t?C.ivory:C.text}}>{n}</button>)}
    </div>
    <label style={{display:"flex",alignItems:"center",justifyContent:"center",gap:2,borderBottom:`1.5px solid ${C.edge}`,...SERIF,fontSize:f.amount.length>7?46:64,lineHeight:1,color:exp?C.plum:C.green}}>
      <span>€</span><input aria-label="Amount in euros" value={f.amount} onChange={e=>set({amount:cleanMoney(e.target.value)})} inputMode="decimal" autoComplete="off" placeholder="0"
        style={{font:"inherit",color:"inherit",background:"none",border:0,padding:0,height:68,width:`${Math.max(1,f.amount.length)*0.52+0.1}em`,fontVariantNumeric:"inherit"}}/></label>
    <section aria-live="polite" style={{background:C.stone,borderRadius:24,padding:"14px 18px 5px"}}>
      <H2 size={28} style={{paddingBottom:10,color:!amt?C.grey:exp?C.plum:C.green}}>{!amt?"Type an amount to see what it takes.":!exp?"You’re paying yourself first":a.rate>0?a.hours(amt)+" of your work":"What it takes"}</H2>
      {amt>0 && rows.map(([l,v,c])=><div key={l} style={{...ROW,borderTop:`1px solid ${C.stoneLine}`,padding:"9px 0",fontSize:15}}><span style={{minWidth:0,overflowWrap:"anywhere"}}>{l}</span><span style={{fontWeight:500,textAlign:"right",color:c||C.text}}>{v}</span></div>)}
    </section>
    {exp && <Chips label="Category">{shown.map(c=><Chip key={c} on={c===f.cat} onClick={()=>set({cat:c})}>{c}</Chip>)}{shown.length<list.length && <Chip style={{border:"1.5px solid transparent",color:C.green}} onClick={()=>setMore(true)}>More</Chip>}</Chips>}
    {sav && a.goals.length>0 && <Chips label="Goal">{a.goals.map(g=><Chip key={g.id} on={g.id===f.goal} onClick={()=>set({goal:g.id})}>{g.name}</Chip>)}<Chip on={!goal} onClick={()=>set({goal:null})}>No goal</Chip></Chips>}
    {!sav && <TextField label="What was it? (optional)" value={f.name} onChange={v=>set({name:v})}/>}
    <DateChips value={f.date} onChange={d=>set({date:d})} today={a.today}/>
    <div>{err ? <Problem>{err}</Problem> : <div style={{fontSize:14,color:C.grey,textAlign:"center",minHeight:20}}>{wish?`Saving this takes ${wish.name} off your wishlist.`:""}</div>}
      <Btn style={{width:"100%"}} onClick={save}>{exp?"Save expense":sav?"Move to savings":"Save investment"}</Btn></div>
  </Sheet>;
}

function EditWin({a,w,...s}) {
  const tx = a.spending.find(x=>x.id===w.id);
  const [f,setF] = useState(()=>tx&&{name:tx.name,amount:toText(tx.amount),date:tx.date,cat:tx.category,goal:tx.goalId||""}), [err,setErr] = useState("");
  if (!tx) return null;
  const set = o => { setErr(""); setF(x=>({...x,...o})); }, exp = isExpense(tx), word = exp?"expense":tx.type===TRANSFER?"savings":"investment";
  const save = () => { const amount = money(f.amount); if (!amount) { setErr("Type an amount above zero."); return; }
    a.editTx(tx,{name:f.name.trim()||f.cat,amount,date:f.date,category:f.cat,goalId:f.goal}); s.onClose(); };
  const b = a.budget.find(x=>x.kind==="spending"&&x.cats.includes(tx.category)), goal = !exp && a.goals.find(g=>String(g.id)===String(tx.goalId));
  return <Sheet {...s} title={`Change ${word}`}>
    <TextField label="What was it?" value={f.name} onChange={v=>set({name:v})}/>
    <MoneyField label="Amount, €" value={f.amount} onChange={v=>set({amount:v})}/>
    {exp ? <SelectField label="Category" value={f.cat} onChange={v=>set({cat:v})} options={a.cats}/>
         : a.goals.length>0 && <SelectField label="Goal" value={String(goal?f.goal:f.goal&&a.goals.some(g=>String(g.id)===String(f.goal))?f.goal:"")} onChange={v=>set({goal:v})} options={[["","No goal"],...a.goals.map(g=>[String(g.id),g.name])]}/>}
    <DateChips value={f.date} onChange={d=>set({date:d})} today={a.today}/>
    <Push/><Problem>{err}</Problem>
    <Stack><Btn onClick={save}>Save changes</Btn>
      <Btn kind="red" onClick={()=>a.open("ask",{title:`Delete this ${exp?"expense":word==="savings"?"transfer":word}?`,yes:"Delete",
        text:`${tx.name}, ${fmt(tx.amount)}. `+(goal?`${goal.name} goes down by the same amount.`:exp&&b&&a.period(tx.date).start===a.now.start?`The money goes back to ${b.label}.`:"It disappears from your spending."),
        onYes:()=>{a.deleteTx(tx);a.close(2);a.say("Deleted");}})}>Delete {word==="savings"?"transfer":word}</Btn></Stack>
  </Sheet>;
}

// A category and money moved to savings can share a name, so they get different keys
const groupOf = x => isExpense(x) ? "c:"+x.category : x.type;
function AllWin({a,w,...s}) {
  const [pick,setPick] = useState(w.group||"");
  const p = a.period(w.day), all = a.entriesIn(p), groups = {}, own = k => k===TRANSFER||k===INVEST;
  all.forEach(x=>{ const k=groupOf(x); groups[k]=round2((groups[k]||0)+x.amount); });
  const keys = Object.keys(groups).sort((x,y)=>(own(x)-own(y))||groups[y]-groups[x]);
  const on = groups[pick]===undefined ? "" : pick; // the last one in a category may just have been deleted or moved
  const items = on ? all.filter(x=>groupOf(x)===on) : all, counted = on ? items : items.filter(x=>!own(x.type));
  const moved = own(on), bills = counted.some(x=>x.type===BILL), name = k => k===BILL?"Bills":k===TRANSFER?"To savings":k===INVEST?"Invested":k.slice(2);
  return <Sheet {...s} title={p.label}>
    <div style={{...ROW,alignItems:"baseline"}} aria-live="polite"><Big color={moved?C.green:C.plum}>{fmt(sumAmt(counted))}</Big><span style={{color:C.grey,flex:"none"}}>{moved?plural(counted.length,"entry","entries"):on===BILL?plural(counted.length,"bill","bills"):bills?plural(counted.length,"payment","payments"):plural(counted.length,"expense","expenses")}</span></div>
    {(keys.length>1||on) && <Chips label="Show">{[["","All"],...keys.map(k=>[k,name(k)])].map(([k,n])=><Chip key={k} on={on===k} onClick={()=>setPick(k)}>{n}</Chip>)}</Chips>}
    <TxList a={a} items={items} short={!!on}/>
  </Sheet>;
}
const TxList = ({a,items,inline,short}) => <div>{items.length===0 ? <Note>Nothing here yet.</Note> : items.map((x,i)=>
  <Row key={x.id} title={x.name} inline={inline} last={i===items.length-1} value={fmt(x.amount)} onClick={()=>x.type===BILL?a.open("pay",{id:x.billId,key0:x.key}):a.open("edit",{id:x.id})}
    sub={inline ? relDay(x.date,a.today)+(isExpense(x)?"":x.type===TRANSFER?", savings":", invested") : short ? relDay(x.date,a.today) : `${x.type===BILL?"Bill":x.category}, ${relDay(x.date,a.today)}`}/>)}</div>;

const BillsWin = ({a,w,...s}) => <Sheet {...s} title="Bills">
  <div style={{...ROW,alignItems:"baseline"}}><Big>{fmt(sumAmt(a.bills))}</Big><span style={{color:C.grey}}>every month</span></div>
  {a.bills.length>0 && <div>{a.bills.map((r,i)=><Row key={r.id} title={r.name} sub={`${nth(Math.round(r.dayOfMonth)||1)}, ${r.category}${r.varies?", changes":""}`} value={(r.varies?"about ":"")+fmt(r.amount)} last={i===a.bills.length-1} onClick={()=>a.open("bill",{id:r.id})}/>)}</div>}
  <Note>This comes off your salary first, so “available to spend” is always yours.</Note>
  <Push/><Btn onClick={()=>a.open("bill",{})}><Icon name="plus" size={18} w={2}/>Add a bill</Btn>
</Sheet>;

// Ticking a bill: what did it cost this time?
function PayWin({a,w,...s}) {
  const bill = a.allBills.find(b=>b.id===w.id), was = bill && paidFor(bill,w.key0);
  const [t,setT] = useState(()=>!bill||(bill.varies&&!was)?"":numText(was?was.amount:bill.amount)), [err,setErr] = useState("");
  if (!bill) return null;
  const n = round2(parseNum(t)), ok = parseNum(t)>=0 && n<10000000, now = w.key0===a.now.key, more = ok ? round2(n-bill.amount) : 0;
  const save = () => { if (!ok) return setErr("Type what you paid."); a.payBill(bill,w.key0,n); s.onClose(); a.say(was?"Saved":"Marked as paid"); };
  // Full height with the buttons near the top, so the keyboard doesn't cover them
  return <Sheet {...s} title={bill.name}>
    <MoneyField label={now?"What did you pay this time? €":"What did you pay then? €"} value={t} placeholder={bill.varies?`About ${numText(bill.amount)}`:"0"} onChange={v=>{setErr("");setT(v);}}/>
    <Note color={C.text}>{!ok ? `You usually pay about ${fmt(bill.amount)}.` : more===0 ? "Same as usual." : `${fmt(Math.abs(more))} ${more>0?"more":"less"} than usual${now?`, so you have ${more>0?"less":"more"} to spend`:""}.`}</Note>
    <Note>Only for this pay period.{!bill.ended&&` The usual amount stays ${fmt(bill.amount)}.`}</Note>
    <Problem>{err}</Problem>
    <Stack><Btn onClick={save}>{was?"Save":"Mark as paid"}</Btn>{was&&<Btn kind="line" onClick={()=>{a.unpayBill(bill,w.key0);s.onClose();}}>Not paid yet</Btn>}</Stack>
  </Sheet>;
}

function BillWin({a,w,...s}) {
  const bill = w.id!=null ? a.bills.find(r=>r.id===w.id) : null;
  const [f,setF] = useState(()=>bill?{name:bill.name,amount:toText(bill.amount),day:String(bill.dayOfMonth),cat:bill.category,varies:!!bill.varies}:{name:"",amount:"",day:"",varies:false,cat:a.cats.includes("Home")?"Home":a.cats[0]||"Other"}), [err,setErr] = useState("");
  const set = o => { setErr(""); setF(x=>({...x,...o})); };
  const save = () => { const amount=money(f.amount), day=parseInt(f.day,10);
    if (!f.name.trim()) return setErr("Give the bill a name."); if (!amount) return setErr("Type an amount above zero."); if (!(day>=1&&day<=31)) return setErr("Type a day from 1 to 31.");
    a.saveBill(bill,{name:f.name.trim(),amount,dayOfMonth:Math.min(28,day),category:f.cat,varies:f.varies}); s.onClose(); };
  return <Sheet {...s} title={bill?"Change bill":"New bill"}>
    <TextField label="Name" placeholder="Rent, phone, Netflix" value={f.name} onChange={v=>set({name:v})}/>
    <div><div style={{fontSize:14,color:C.grey,marginBottom:5}}>Is it the same every month?</div>
      <div role="group" aria-label="Is it the same every month?" style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}><Chip on={!f.varies} onClick={()=>set({varies:false})}>Always the same</Chip><Chip on={f.varies} onClick={()=>set({varies:true})}>It changes</Chip></div>
      <div style={{fontSize:14,color:C.grey,marginTop:7}}>{f.varies?"The app asks what you paid when you tick it. Until then, it sets aside the amount below.":"One tap marks it as paid."}</div></div>
    <Two><MoneyField label={f.varies?"About how much, €":"Amount, €"} value={f.amount} onChange={v=>set({amount:v})}/><WholeField label="Day of the month" placeholder="1" value={f.day} onChange={v=>set({day:v})}/></Two>
    <SelectField label="Category" value={f.cat} onChange={v=>set({cat:v})} options={a.cats}/>
    <Note>Days 29 to 31 count as the 28th, so no month is skipped.</Note>
    {bill && paidFor(bill,a.now.key) && <Note>You’ve already ticked this bill for this pay period. {f.varies?"To change that payment, tap the bill in Spending.":"To change that payment, open See all in Spending and tap the bill there."}</Note>}
    <Push/><Problem>{err}</Problem>
    <Stack><Btn onClick={save}>{bill?"Save changes":"Save bill"}</Btn>
      {bill && <Btn kind="red" onClick={()=>a.open("ask",{title:"Delete this bill?",yes:"Delete",text:`${bill.name}, ${fmt(bill.amount)} a month. Only delete it if you’ve stopped paying it. ${isObj(bill.paid)&&Object.keys(bill.paid).length?"What you’ve already paid stays in your spending.":"You’ll have that much more to spend."}`,onYes:()=>{a.deleteBill(bill);a.close(2);a.say("Bill deleted");}})}>Delete bill</Btn>}</Stack>
  </Sheet>;
}

function BudgetWin({a,w,...s}) {
  const [unit,setUnit] = useState("€"), [typed,setTyped] = useState({}); // typed: {bucketId:{u,t}}
  const val = b => { const t=typed[b.id]; if (!t) return bucketEuros(b,a.pay); const n=parseNum(t.t)||0; return t.u==="€"?n:a.pay*n/100; };
  const pc  = b => { const t=typed[b.id]; if (!t) return bucketPct(b,a.pay); const n=parseNum(t.t)||0; return t.u==="%"?n:a.pay>0?n/a.pay*100:0; };
  const left = round2(a.pay-a.budget.reduce((x,b)=>x+val(b),0)), near = Math.abs(left)<1;
  const save = () => { a.setBudget(bs=>bs.map(b=>typed[b.id]?setBucket(b,typed[b.id].u,parseNum(typed[b.id].t)||0,a.pay):b)); s.onClose(); a.say("Budget saved"); };
  return <Sheet {...s} title="Edit budget">
    <div style={ROW}><div aria-live="polite"><div style={{fontSize:15,color:C.grey}}>{left<=-1?"More than your salary by":"Left to plan"}</div><Big color={left<=-1?C.red:C.green}>{near?"€0":fmt(Math.round(Math.abs(left)))}</Big></div>
      <div role="group" aria-label="Type in" style={{background:C.stone,borderRadius:18,padding:4,display:"grid",gridTemplateColumns:"56px 56px"}}>{["€","%"].map(u=><button type="button" key={u} aria-label={u==="€"?"Euros":"Percent"} aria-pressed={unit===u} onClick={()=>setUnit(u)} style={{height:44,borderRadius:15,textAlign:"center",fontSize:18,fontWeight:500,background:unit===u?C.green:"transparent",color:unit===u?C.ivory:C.text}}>{u}</button>)}</div></div>
    {!(a.pay>0) && <Note color={C.red}>Add your salary in Settings first. Percentages need it.</Note>}
    <div>{a.budget.map(b=>{ const t=typed[b.id], e=unit==="€"; return <div key={b.id} style={{borderTop:`1px solid ${C.line}`,minHeight:68,display:"grid",gridTemplateColumns:"minmax(0,1fr) 104px 52px",alignItems:"center",gap:10}}>
      <button type="button" onClick={()=>a.open("bucket",{id:b.id,start:t,onSaved:()=>setTyped(({[b.id]:_,...rest})=>rest)})} style={{...SERIF,fontStyle:"italic",fontSize:24,lineHeight:1.1,padding:"12px 0",textAlign:"left",overflowWrap:"anywhere",textDecoration:"underline",textDecorationThickness:1,textDecorationColor:"#B9A38F",textUnderlineOffset:5}}>{b.label}</button>
      <input aria-label={`${b.label}, ${e?"euros":"percent"}`} inputMode="decimal" autoComplete="off" value={t&&t.u===unit?t.t:e?numText(val(b)):pctText(pc(b))} onChange={x=>{const v=cleanMoney(x.target.value);setTyped(y=>({...y,[b.id]:{u:unit,t:v}}));}} style={{...FIELD,height:48,padding:"0 12px",textAlign:"right",fontSize:18,fontWeight:500}}/>
      <span style={{textAlign:"right",fontSize:15,color:C.grey}}>{e?pctText(pc(b))+"%":fmt(Math.round(val(b)))}</span></div>; })}</div>
    <Note>Tap a bucket’s name to choose what goes in it.</Note>
    <Push/><Btn onClick={save}>Save budget</Btn>
  </Sheet>;
}
// Typed in euros, a bucket keeps its euros when your salary changes. Typed in percent, it keeps its share.
function setBucket(b, unit, n, pay) {
  const {eur, ...rest} = b; n = Math.max(0,n);
  return unit==="€" ? {...rest, eur:round2(n), pct:pay>0?n/pay*100:b.pct} : {...rest, pct:n};
}
function BucketWin({a,w,...s}) {
  const b = a.budget.find(x=>x.id===w.id);
  const [name,setName] = useState(b?.label||""), [amt,setAmt] = useState(w.start||null), [mine,setMine] = useState(b?.cats||[]), [err,setErr] = useState("");
  if (!b) return null;
  const n = amt ? parseNum(amt.t)||0 : 0, eur = amt ? (amt.u==="€"?n:a.pay*n/100) : bucketEuros(b,a.pay), pct = amt ? (amt.u==="%"?n:a.pay>0?n/a.pay*100:0) : bucketPct(b,a.pay);
  const others = [...a.cats.filter(c=>!mine.includes(c))], where = c => a.budget.find(x=>x.id!==b.id&&x.cats.includes(c))?.label||"no bucket";
  const save = () => { if (!name.trim()) return setErr("Give the bucket a name.");
    a.setBudget(bs=>bs.map(x=>x.id===b.id ? {...(amt?setBucket(x,amt.u,n,a.pay):x),label:name.trim(),cats:b.kind==="spending"?mine:x.cats} : {...x,cats:x.cats.filter(c=>!mine.includes(c))}));
    w.onSaved?.(); s.onClose(); a.say("Bucket saved"); };
  return <Sheet {...s} title={b.label}>
    <TextField label="Name" value={name} onChange={v=>{setErr("");setName(v);}}/>
    <Two><MoneyField label="Euros" value={amt?.u==="€"?amt.t:numText(eur)} onChange={t=>setAmt({u:"€",t})}/><MoneyField label="Percent of salary" value={amt?.u==="%"?amt.t:pctText(pct)} onChange={t=>setAmt({u:"%",t})}/></Two>
    {b.kind!=="spending" ? <Note>This fills by itself when you {b.kind==="savings"?"move money to savings":"add an investment"}, so it needs no categories.</Note> : <>
      <H2 size={25}>Counts here</H2>{mine.length ? <Chips label="Counts here">{mine.map(c=><Chip key={c} on aria-label={`Take ${c} out of this bucket`} onClick={()=>setMine(m=>m.filter(x=>x!==c))}>{c}</Chip>)}</Chips> : <Note>Nothing yet. Tap a category below.</Note>}
      {others.length>0 && <><H2 size={25}>Counts somewhere else</H2><Chips label="Counts somewhere else">{others.map(c=><Chip key={c} aria-label={`Move ${c} here, now in ${where(c)}`} onClick={()=>setMine(m=>[...m,c])}>{c}</Chip>)}</Chips></>}
      <Note>Tap to move a category in or out. Each one can only be in one bucket.</Note></>}
    <Push/><Problem>{err}</Problem><Btn onClick={save}>Save bucket</Btn>
  </Sheet>;
}

function GoalWin({a,w,...s}) {
  const goal = w.id!=null ? a.goals.find(g=>g.id===w.id) : null;
  const [f,setF] = useState(()=>goal?{name:goal.name,why:text(goal.why),target:toText(goal.target),saved:toText(goal.current)}:{name:"",why:"",target:"",saved:""}), [err,setErr] = useState("");
  // Money moved here while this window is open must show up in it
  const was = useRef(goal?.current);
  useEffect(()=>{ if (goal && goal.current!==was.current) { was.current=goal.current; setF(x=>({...x,saved:toText(goal.current)})); } },[goal?.current]);
  const set = o => { setErr(""); setF(x=>({...x,...o})); }, target=money(f.target), saved=money(f.saved), go=round2(target-saved);
  const save = () => { if (!f.name.trim()) return setErr("Give the goal a name."); if (!target) return setErr("Type a target above zero.");
    a.saveGoal(goal,{name:f.name.trim(),why:f.why.trim(),target,current:saved}); s.onClose(); };
  return <Sheet {...s} title={goal?"Savings goal":"New goal"}>
    {goal && <Btn kind="line" onClick={()=>a.open("add",{start:{type:TRANSFER,goal:goal.id}})}><Icon name="plus" size={18} w={2}/>Move money here</Btn>}
    <TextField label="Name" placeholder="Summer trip" value={f.name} onChange={v=>set({name:v})}/>
    <TextField label="What is it for?" placeholder="A week with no phone" value={f.why} onChange={v=>set({why:v})}/>
    <Two><MoneyField label="Target, €" value={f.target} onChange={v=>set({target:v})}/><MoneyField label="Already saved, €" value={f.saved} onChange={v=>set({saved:v})}/></Two>
    <div aria-live="polite" style={{minHeight:22,fontWeight:500,color:C.green}}>{!target?"":go<=0?"You’ve got there.":`${goalPct({target,current:saved})}% saved, ${fmt(go)} to go`}</div>
    <Push/><Problem>{err}</Problem>
    <Stack><Btn onClick={save}>{goal?"Save changes":"Save goal"}</Btn>
      {goal && <Btn kind="red" onClick={()=>a.open("ask",{title:"Delete this goal?",yes:"Delete",text:`${goal.name}, ${fmt(goal.current)} saved. The money stays in your account. Only the goal goes.`,onYes:()=>{a.deleteGoal(goal);a.close(2);a.say("Goal deleted");}})}>Delete goal</Btn>}</Stack>
  </Sheet>;
}

function WishWin({a,w,...s}) {
  const [f,setF] = useState({name:"",price:"",days:"",cat:a.cats.includes("Clothing")?"Clothing":a.cats[0]||"Other"}), [err,setErr] = useState("");
  const set = o => { setErr(""); setF(x=>({...x,...o})); }, price=money(f.price);
  const save = () => { if (!f.name.trim()) return setErr("What do you want?"); if (!price) return setErr("Type a price above zero.");
    a.addWish({name:f.name.trim(),price,category:f.cat,since:addDays(a.today,-(parseInt(f.days,10)||0))}); s.onClose(); a.say("Added to your wishlist"); };
  return <Sheet {...s} title="New wish">
    <TextField label="What do you want?" placeholder="Boots" value={f.name} onChange={v=>set({name:v})}/>
    <Two><MoneyField label="Price, €" value={f.price} onChange={v=>set({price:v})}/><WholeField label="Days you’ve wanted it" value={f.days} onChange={v=>set({days:v})}/></Two>
    <SelectField label="Category" value={f.cat} onChange={v=>set({cat:v})} options={a.cats}/>
    <Card style={{borderRadius:24,padding:"16px 18px"}}><H2 size={28} aria-live="polite" style={{color:C.plum}}>{a.rate<=0?"Add your salary to see the hours.":price?a.hours(price)+" of your work":"Type a price to see the hours."}</H2></Card>
    <Note>From here the app counts the days for you.</Note>
    <Push/><Problem>{err}</Problem><Btn onClick={save}>Add to wishlist</Btn>
  </Sheet>;
}

function QuizWin({a,w,...s}) {
  const wish = a.wishlist.find(x=>x.id===w.id);
  const [ans,setAns] = useState(()=>isObj(wish?.savedAnswers)?wish.savedAnswers:{}), [done,setDone] = useState(false);
  if (!wish) return null;
  const n = QUIZ.filter((_,i)=>ans[i]).length, r = wishRating(wish,a.today);
  const why = r.ok ? "You’ve waited, and your answers say it’s worth it." : r.quiz<5 ? "Your answers don’t make a strong case for it. Give it time, or let it go."
    : `Your answers sound good, but you’ve only wanted it for ${plural(r.days,"day","days")}. See if you still do in a while.`;
  if (done) return <Sheet {...s} title="Do you really need it?">
    <div aria-live="polite" style={{flex:1,...COL(14),justifyContent:"center",textAlign:"center"}}><div style={{color:C.grey}}>{wish.name}, {fmt(wish.price)}</div>
      <H2 size={46} style={{color:r.ok?C.green:C.plum}}>{r.ok?"OK to buy":"Smart to wait"}</H2><p style={{margin:"0 auto",maxWidth:290,fontSize:17,textWrap:"balance"}}>{why}</p></div>
    <div><Row title="Your answers" value={`${r.quiz} of 10`}/><Row title="Waited" value={r.days>=WAIT_DAYS?plural(r.days,"day","days"):`${r.days} of ${WAIT_DAYS} days`} last/></div>
    <Stack><Btn onClick={s.onClose}>Keep it on the list</Btn><Btn kind="line" onClick={()=>a.buyWish(wish,1)}>I bought it</Btn><Btn kind="text" onClick={()=>setDone(false)}>Change my answers</Btn></Stack>
  </Sheet>;
  return <Sheet {...s} title="Do you really need it?">
    <div style={{...ROW,fontSize:15,color:C.grey}}><span style={{minWidth:0,overflowWrap:"anywhere"}}>{wish.name}, {fmt(wish.price)}</span>{a.rate>0&&<span style={{flex:"none"}}>{a.hours(wish.price)} of your work</span>}</div>
    <div>{QUIZ.map((q,i)=><div key={i} style={{borderTop:`1px solid ${C.line}`,padding:"13px 0 15px"}}><div style={{marginBottom:9,fontWeight:500}}>{q.q}</div>
      <div role="group" aria-label={q.q} style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>{["yes","no"].map(v=><Chip key={v} on={ans[i]===v} onClick={()=>setAns(x=>({...x,[i]:v}))}>{v==="yes"?"Yes":"No"}</Chip>)}</div></div>)}</div>
    <Push/><div><div aria-live="polite" style={{fontSize:14,color:C.grey,textAlign:"center",minHeight:26}}>{n<5?`${plural(5-n,"question","questions")} to go`:""}</div>
      <Btn style={{width:"100%",opacity:n<5?0.5:1}} aria-disabled={n<5} onClick={()=>{ if (n===5) { a.answerQuiz(wish,ans); setDone(true); } }}>See the answer</Btn></div>
  </Sheet>;
}

// Saves as you type. Leaving a field empty puts the saved number back.
function LiveField({Field=MoneyField,value,onValue,parse=money,...p}) {
  const [t,setT] = useState(null);
  return <Field {...p} value={t??String(value||"")} onChange={v=>{ setT(v); const n=parse(v); if (n>0) onValue(n); }} onBlur={()=>setT(null)}/>;
}
function SettingsWin({a,w,...s}) {
  return <Sheet {...s} title="Settings">
    <H2 size={25}>Your pay</H2>
    <Two><LiveField label="Salary, €" value={a.pay} onValue={a.setPay}/><LiveField label="Hours a month" value={a.workHours} onValue={a.setWorkHours} parse={t=>Math.min(744,money(t))}/></Two>
    <Two><LiveField Field={WholeField} label="Payday, day of the month" value={a.paydayDay} onValue={a.setPaydayDay} parse={t=>Math.min(31,parseInt(t,10)||0)}/>
      <div style={{alignSelf:"end",paddingBottom:3}}><div style={{fontSize:14,color:C.grey}}>Next payday</div><div style={{fontWeight:500}}>{localDate(a.now.end).toLocaleDateString("en-GB",{weekday:"short",day:"numeric",month:"long"})}</div></div></Two>
    <Note color={C.text}>{a.rate>0 && <>An hour of your work is worth <span style={{fontWeight:500,color:C.plum}}>€{a.rate.toFixed(2)}</span>. </>}If payday falls on a weekend, it moves to Friday.</Note>
    <div><Row title="Bills" sub={plural(a.bills.length,"bill","bills")} value={a.bills.length?fmt(sumAmt(a.bills)):""} onClick={()=>a.open("bills")}/>
      <Row title="Categories" sub={plural(a.cats.length,"category","categories")} onClick={()=>a.open("categories")}/>
      <Row title="Budget" sub={plural(a.budget.length,"bucket","buckets")} onClick={()=>a.open("budget")} last/></div>
    <H2 size={25}>Your data</H2>
    <Note color={C.text}>Everything is only on this phone. Last backup: {a.backupText}.</Note>
    {a.restoreError && <Problem>{a.restoreError}</Problem>}
    <Stack><Btn onClick={a.backUp}>Back up now</Btn><Btn kind="line" onClick={a.pickFile}>Restore from a backup</Btn>
      {a.canUndo && <Btn kind="line" onClick={()=>a.open("ask",{title:"Undo the restore?",text:"This brings back what was in the app before your last restore. Anything you added since then goes.",yes:"Undo the restore",no:"Cancel",onYes:a.undoRestore})}>Undo last restore</Btn>}
      <Btn kind="red" onClick={()=>a.open("ask",{title:"Delete everything?",text:`All your spending, goals, wishes and bills will be gone for good. ${a.lastBackup?`Your last backup is from ${dayLong(a.lastBackup)}.`:"You have no backup."}`,yes:"Delete everything",no:"Cancel",onYes:a.eraseAll})}>Delete everything</Btn></Stack>
  </Sheet>;
}

function CategoriesWin({a,w,...s}) {
  const [name,setName] = useState(""), [bucket,setBucket] = useState(""), [err,setErr] = useState("");
  const add = () => { const n=name.trim(); if (!n) return setErr("Type a name first."); if (a.cats.some(c=>c.toLowerCase()===n.toLowerCase())) return setErr("You already have that one.");
    a.addCat(n,bucket); setName(""); setBucket(""); a.say("Category added"); };
  const remove = c => { const used=[a.spending.some(x=>x.category===c)&&"spending",a.bills.some(x=>x.category===c)&&"bills",a.wishlist.some(x=>x.category===c)&&"wishes"].filter(Boolean);
    if (a.cats.length===1) return a.say("You need at least one category");
    if (used.length) return a.say(`${c} is used in your ${used.join(" and ")}, so it stays`);
    a.open("ask",{title:`Remove ${c}?`,text:"You haven’t used it anywhere.",yes:"Remove",onYes:()=>{a.removeCat(c);a.close(1);}}); };
  return <Sheet {...s} title="Categories">
    <div>{a.cats.map(c=>{ const b=a.budget.find(x=>x.cats.includes(c)); return <div key={c} style={{borderTop:`1px solid ${C.line}`,minHeight:48,display:"flex",alignItems:"center",gap:10}}>
      <span style={{flex:1,minWidth:0,fontWeight:500,overflowWrap:"anywhere"}}>{c}</span><span style={{fontSize:14,color:b?C.grey:C.text}}>{b?b.label:"No bucket yet"}</span>
      <button type="button" aria-label={`Remove ${c}`} onClick={()=>remove(c)} style={{width:44,height:44,marginRight:-12,color:C.grey,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="close" size={18}/></button></div>; })}</div>
    <Card style={{borderRadius:24,padding:"16px 18px",...COL(12)}}>
      <TextField label="New category" placeholder="Pets" maxLength={24} value={name} onChange={v=>{setErr("");setName(v);}}/>
      <SelectField label="Bucket" value={bucket} onChange={setBucket} options={[["","No bucket yet"],...a.budget.filter(b=>b.kind==="spending").map(b=>[String(b.id),b.label])]}/>
      {err&&<Problem>{err}</Problem>}<Btn onClick={add}>Add category</Btn></Card>
  </Sheet>;
}
const WINDOWS = {ask:Ask,add:AddWin,edit:EditWin,all:AllWin,bills:BillsWin,bill:BillWin,pay:PayWin,budget:BudgetWin,bucket:BucketWin,goal:GoalWin,wish:WishWin,quiz:QuizWin,settings:SettingsWin,categories:CategoriesWin};

// ─── Pages ────────────────────────────────────────────────────────────────────
const GREEN_CARD = {background:C.green,color:C.ivory,borderRadius:26,padding:"22px 24px 20px"};
const fit = (s,max,room,wide=0.47,share=1) => Math.min(max, Math.floor((room+share*Math.min(0,window.innerWidth-390))/(s.length*wide))); // shrink long amounts to fit, also on narrow phones

// One dot per day, Monday to Sunday: gold = gone, white = today, ring = payday
function PeriodDots({start,end,today}) {
  const lead = (localDate(start).getDay()+6)%7, total = daysFrom(start,end), gone = daysFrom(start,today);
  const at = i => { const c=lead+i; return [7+18*(c%7), 30+20*Math.floor(c/7)]; };
  const [px,py] = at(total), beside = px<=61, height = py+(beside?10:26);
  return <svg role="img" width="122" height={height} viewBox={`0 0 122 ${height}`} style={{display:"block",flex:"none"}}
    aria-label={`Calendar of this pay period. ${plural(gone,"day has","days have")} passed and ${plural(total-gone,"day is","days are")} left until payday on ${dayLong(end)}.`}>
    <g fontSize="12" fill={C.onGreen} textAnchor="middle">{"MTWTFSS".split("").map((d,i)=><text key={i} x={7+18*i} y="11">{d}</text>)}</g>
    {Array.from({length:total},(_,i)=>{ const [x,y]=at(i); return <circle key={i} cx={x} cy={y} r={i===gone?6.5:i<gone?5:3} fill={i===gone?C.ivory:i<gone?C.gold:"#8FB0A3"}/>; })}
    <circle cx={px} cy={py} r="5" fill="none" stroke={C.gold} strokeWidth="2"/>
    <text x={beside?px+12:121} y={beside?py+4.5:py+21} textAnchor={beside?"start":"end"} fontSize="13" fill={C.ivory}>{shortDay(end)}</text>
  </svg>;
}

// Spending per day. The curve never dips below zero or above the highest day.
function DayChart({start,today,items}) {
  const n = daysFrom(start,today)+1, v = Array(n).fill(0);
  items.forEach(x=>{ const i=daysFrom(start,x.date); if (i>=0&&i<n) v[i]+=x.amount; });
  const max = Math.max(...v), W=302, base=100, X=i=>n>1?i*W/(n-1):W/2, Y=a=>max>0?base-a/max*86:base;
  const p = v.map((a,i)=>[X(i),Y(a)]), sl = p.slice(1).map((q,i)=>(q[1]-p[i][1])/(q[0]-p[i][0]));
  const m = p.map((_,i)=>i===0?sl[0]||0:i===n-1?sl[n-2]:sl[i-1]*sl[i]<=0?0:2*sl[i-1]*sl[i]/(sl[i-1]+sl[i]));
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i=1;i<n;i++) { const h=(p[i][0]-p[i-1][0])/3; d+=` C${(p[i-1][0]+h).toFixed(1)} ${(p[i-1][1]+m[i-1]*h).toFixed(1)} ${(p[i][0]-h).toFixed(1)} ${(p[i][1]-m[i]*h).toFixed(1)} ${p[i][0].toFixed(1)} ${p[i][1].toFixed(1)}`; }
  const hi = v.indexOf(max), hx = X(hi), hd = addDays(start,hi);
  return <svg role="img" width="100%" viewBox="-6 0 314 124" style={{display:"block",marginTop:12}}
    aria-label={max>0?`Spending per day from ${dayLong(start)} to today. The highest day was ${dayLong(hd)}, ${fmt(max)}.`:"Nothing spent in this pay period yet."}>
    <path d={`M0 ${base}H${W}`} stroke={C.edge}/>
    {max>0 && <>{n>1 && <><path d={`${d} L${W} ${base} L0 ${base} Z`} fill={C.plum} fillOpacity="0.16"/><path d={d} fill="none" stroke={C.plum} strokeWidth="2"/></>}
      <path d={`M${hx} 20V${base}`} stroke={C.grey} strokeDasharray="3 4"/><circle cx={hx} cy="14" r="5" fill={C.plum}/></>}
    {hi!==n-1||max===0 ? <circle cx={X(n-1)} cy={p[n-1][1]} r="5" fill={C.ivory} stroke={C.plum} strokeWidth="2"/> : null}
    <g fontSize="13" fill={C.grey}>
      {(max===0||hx>85)&&n>1&&<text x="0" y="119">{shortDay(start)}</text>}
      {max>0&&<text x={Math.max(0,Math.min(W,hx))} y="119" textAnchor={hx<45?"start":hx>W-45?"end":"middle"}>{fmt(max)}, {hd===today?"today":shortDay(hd)}</text>}
      {(max===0||(n>1&&hx<W-90))&&<text x={n>1?W:W/2} y="119" textAnchor={n>1?"end":"middle"}>Today</text>}
    </g>
  </svg>;
}

const GoalLine = ({g}) => <>
  <Bar pct={goalPct(g)} color={C.green} label={`${g.name}, ${goalPct(g)}% saved`}/>
  <div style={{...ROW,flexWrap:"wrap",gap:"0 12px",marginTop:9,fontSize:15}}><span style={{fontWeight:500}}>{fmt(g.current)} saved</span><span style={{color:C.grey}}>{g.current>=g.target?"You’ve got there":`${fmt(g.target-g.current)} to go`}</span></div>
</>;
const Step = ({done,title,sub,onClick}) => <button type="button" onClick={onClick} style={{width:"100%",borderTop:`1px solid ${C.line}`,minHeight:70,display:"flex",alignItems:"center",gap:14,textAlign:"left"}}>
  <Tick on={done}/><span style={{flex:1}}><span style={{display:"block",fontWeight:500}}>{title}</span><span style={{display:"block",fontSize:14,color:C.grey}}>{sub}</span></span><span style={{color:C.green}}><Icon name="right" w={1.8}/></span></button>;

function WeekCard({a}) {
  const w = a.week, none = a.available<=0, over = none || w.left<0, color = over?C.red:C.green;
  const left = over?"€0":fmtBig(w.left), day = over?"€0":fmtBig(w.perDay), size = Math.min(fit(left,46,165),fit(day,46,120));
  const line = none ? <>Nothing left until payday. You start fresh on {dayLong(a.now.end).replace(" ","\u00a0")}.</>
    : w.left<0 ? `${fmt(-w.left)} more than this week’s ${fmtBig(w.plan)}. The weeks after this get smaller.`
    : w.last ? `${fmt(w.spent)} of ${fmtBig(w.plan)} spent. Payday is on ${dayLong(a.now.end)}.`
    : w.first && w.days<7 && w.spent===0 ? `Only ${plural(w.days,"day","days")} until Monday, so it’s a smaller amount.`
    : `${fmt(w.spent)} of ${fmtBig(w.plan)} spent. New week on Monday.`;
  const num = {...SERIF,fontSize:size,lineHeight:1.05,color,whiteSpace:"nowrap"}, small = {fontSize:15,color:C.grey};
  return <Card style={{padding:"18px 20px"}}>
    <div style={{display:"grid",gridTemplateColumns:"minmax(0,1.25fr) minmax(0,1fr)"}}><div><div style={small}>Left this week</div><div style={num}>{left}</div></div>
      <div style={{borderLeft:`1px solid ${C.stoneLine}`,paddingLeft:18}}><div style={small}>A day</div><div style={num}>{day}</div></div></div>
    <div style={{margin:"12px 0 9px"}}><Bar pct={over?100:w.plan>0?w.spent/w.plan*100:0} color={over?C.red:C.plum} label={over?"This week’s money is spent":`${fmt(w.spent)} of ${fmtBig(w.plan)} spent this week`}/></div>
    <div style={{fontSize:15}}>{line}</div></Card>;
}

function HomePage({a}) {
  const v = a.available, over = v<0, hero = fmtBig(v), unpaid = a.billsNow.filter(b=>!b.paid), next = unpaid[0];
  const steps = [
    {done:a.pay>0, title:"Salary and payday", sub:a.pay>0?`${fmt(a.pay)} on the ${nth(a.paydayDay)}`:"What comes in, and when", go:()=>a.open("settings")},
    {done:a.bills.length>0, title:"Your bills", sub:"Rent, phone, subscriptions", go:()=>a.open("bill",{})},
    {done:a.goals.length>0, title:"A savings goal", sub:"Something you want more than shopping", go:()=>a.open("goal",{})},
    {done:a.spending.length>0, title:"Your first expense", sub:"Even a coffee counts", go:()=>a.open("add")},
  ];
  const setup = !a.hideSetup && steps.some(s=>!s.done);
  const prev = a.period(addDays(a.now.start,-1)), upTo = addDays(prev.start, daysFrom(a.now.start,a.today));
  const before = a.itemsIn(prev).filter(isExpense), then = sumAmt(before.filter(x=>x.date<=upTo)), diff = round2(a.nowSpent-then);
  const goal = a.goals.find(g=>g.current<g.target) || a.goals[0];
  return <>
    {!a.saveFailed && a.hasData && (a.backupAge===null||a.backupAge>=7) && <Card style={{borderRadius:24,padding:"14px 16px 14px 20px",...ROW}}>
      <span><span style={{display:"block",fontWeight:500}}>Time to back up</span><span style={{display:"block",fontSize:14,color:C.grey}}>Last backup: {a.backupText}</span></span><AddBtnless onClick={a.backUp}>Back up</AddBtnless></Card>}
    <section style={GREEN_CARD}><div style={{...ROW,gap:14}}>
      <div style={{minWidth:0}}><div style={{color:C.onGreen}}>Available to spend</div>
        <div style={{...SERIF,fontSize:fit(hero,76,166,hero.length<5?0.54:0.47),lineHeight:1,marginTop:2,whiteSpace:"nowrap"}}>{hero}</div>
        <div style={{fontWeight:500,marginTop:10}}>{plural(a.daysLeft,"day","days")} to payday</div>
        {(over||!(a.pay>0))&&<div style={{fontSize:14,color:C.onGreen}}>{over?"More than you have":"Add your salary to begin"}</div>}</div>
      <PeriodDots start={a.now.start} end={a.now.end} today={a.today}/></div></section>
    {a.pay>0 && <WeekCard a={a}/>}
    {a.billsNow.length>0 && <button type="button" onClick={()=>a.goTo("spending","bills")} style={{width:"100%",borderTop:`1px solid ${C.line}`,borderBottom:`1px solid ${C.line}`,minHeight:64,...ROW,textAlign:"left"}}>
      <span style={{minWidth:0,overflowWrap:"anywhere"}}><span style={{display:"block",fontWeight:500}}>{next?`${fmt(sumAmt(unpaid))} set aside for bills`:"All bills are paid"}</span><span style={{display:"block",fontSize:14,color:C.grey}}>{next?(next.due<a.today?`${next.name} was due ${dayLong(next.due)}`:`Next is ${next.name}, ${next.due===a.today?"today":dayLong(next.due)}`):`${fmt(a.nowPaid)} this pay period`}</span></span>
      <span style={{color:C.green}}><Icon name="right" w={1.8}/></span></button>}
    {setup && <section><div style={{...ROW,marginBottom:8}}><H2>Set it up</H2><LinkBtn onClick={a.hideSetupNow}>Hide</LinkBtn></div>{steps.map(s=><Step key={s.title} {...s} onClick={s.go}/>)}</section>}
    {(a.spending.length>0||!setup) && <section><div style={{...ROW,marginBottom:10}}><H2>This period</H2><AddBtn dark label="Add an expense" onClick={()=>a.open("add")}/></div>
      <Card style={{padding:"18px 20px 16px"}}>
        <div style={{...ROW,alignItems:"baseline",flexWrap:"wrap",gap:"2px 12px"}}><span><span style={{fontSize:26,fontWeight:500,color:C.plum}}>{fmt(a.nowSpent+a.nowPaid)}</span><span style={{fontSize:15,color:C.grey}}> spent</span></span></div>
        {a.billsNow.length>0 && <div style={{fontSize:15,marginTop:2}}>{a.billsNow.some(b=>b.paid)?`${fmt(a.nowPaid)} on bills, ${fmt(a.nowSpent)} on everything else`:"No bills ticked yet"}</div>}
        <div style={{...ROW,flexWrap:"wrap",gap:"0 12px",fontSize:14,color:C.grey,marginTop:14}}><span>Per day{a.billsNow.length>0&&", without bills"}</span>{before.length>0&&<span style={{fontWeight:500,color:diff>0?C.text:C.green}}>{diff===0?"Same as last time":`${fmtBig(Math.abs(diff))} ${diff<0?"less":"more"} than last time`}</span>}</div>
        <DayChart start={a.now.start} today={a.today} items={a.nowItems.filter(isExpense)}/></Card></section>}
    {goal && <section><div style={{...ROW,minHeight:44}}><H2 style={{minWidth:0,overflowWrap:"anywhere"}}>{goal.name}</H2><LinkBtn onClick={()=>a.goTo("savings")}>All goals</LinkBtn></div><GoalLine g={goal}/></section>}
  </>;
}
const AddBtnless = p => <Btn {...p} style={{minHeight:48,padding:"0 20px",borderRadius:19,flex:"none"}}/>;
const Empty = ({title,children,button,onClick}) => <section style={{flex:1,...COL(12),justifyContent:"center",alignItems:"center",textAlign:"center",padding:"0 16px 40px"}}>
  <H2 size={36}>{title}</H2><p style={{margin:"0 0 10px",fontSize:17,textWrap:"balance"}}>{children}</p><Btn style={{padding:"0 28px"}} onClick={onClick}>{button}</Btn></section>;

function SpendingPage({a}) {
  if (a.spending.length===0 && a.billsNow.length===0) return <Empty title="Nothing spent yet" button="Add an expense" onClick={()=>a.open("add")}>Add what you buy as you go. Even a coffee counts.</Empty>;
  const p = a.period(a.viewDay||a.today), now = p.start===a.now.start, items = a.itemsIn(p), exp = items.filter(isExpense), paid = a.billsIn(p), spent = sumAmt([...exp,...paid]);
  const cats = {}; exp.forEach(x=>{const k=groupOf(x); cats[k]=round2((cats[k]||0)+x.amount);});
  if (sumAmt(paid)>0) cats[BILL] = sumAmt(paid);
  const list = Object.entries(cats).sort((x,y)=>y[1]-x[1]), top = Math.max(...list.map(x=>x[1]),0.01);
  const saved = sumAmt(items.filter(x=>x.type===TRANSFER)), inv = sumAmt(items.filter(x=>x.type===INVEST));
  const older = a.oldest && a.oldest<p.start;
  const arrow = {height:48,display:"flex",alignItems:"center",justifyContent:"center"};
  const v = a.available;
  return <>
    <section><div style={{background:C.stone,borderRadius:20,padding:2,display:"grid",gridTemplateColumns:"48px 1fr 48px",alignItems:"center",textAlign:"center"}}>
        {older?<button type="button" aria-label="Previous pay period" onClick={()=>a.setViewDay(addDays(p.start,-1))} style={arrow}><Icon name="left" w={1.8}/></button>:<span/>}
        <span style={{fontWeight:500}}>{p.label}</span>
        {!now?<button type="button" aria-label="Next pay period" onClick={()=>a.setViewDay(p.end>=a.now.start?null:p.end)} style={arrow}><Icon name="right" w={1.8}/></button>:<span/>}</div>
      <div style={{textAlign:"center",marginTop:18}}><Big size={fit(fmt(spent),72,330)} color={C.plum}>{fmt(spent)}</Big>
        <div style={{color:C.grey}}>{!now?"spent in this pay period":v<0?<>spent, <span style={{color:C.red,fontWeight:500}}>{fmt(-v)} more than you have</span></>:`spent, and ${fmt(v)} still available`}</div></div></section>
    {list.length>0 && <Card style={{padding:"18px 20px 20px",...COL(14)}}><h2 style={{margin:0,fontSize:17,fontWeight:500}}>Where it went</h2>
      {list.map(([k,n])=>{ const c = k===BILL?"Bills":k.slice(2); return <button type="button" key={k} onClick={()=>a.open("all",{day:p.start,group:k})} style={{display:"block",width:"100%",minHeight:44,textAlign:"left"}}><div style={{...ROW,marginBottom:6}}><span style={{minWidth:0,overflowWrap:"anywhere",textDecoration:"underline",textDecorationThickness:1,textDecorationColor:"#B9A38F",textUnderlineOffset:5}}>{c}</span><span style={{flex:"none"}}><span style={{fontWeight:500}}>{fmt(n)}</span> <span style={{fontSize:14,color:C.grey}}>{Math.round(n/spent*100)}%</span></span></div>
        <Bar pct={n/top*100} label={`${c}, ${Math.round(n/spent*100)}% of spending`}/></button>; })}</Card>}
    {(saved>0||inv>0) && <section><H2 style={{marginBottom:10}}>Paid to yourself</H2><div>
      {saved>0&&<Row title="Moved to savings" value={fmt(saved)} last={!inv}/>}{inv>0&&<Row title="Invested" value={fmt(inv)} last/>}</div></section>}
    {now && <section id="bills" style={{scrollMarginTop:70}}><div style={{...ROW,minHeight:44}}><H2>Bills</H2>{a.bills.length>0&&<LinkBtn onClick={()=>a.open("bills")}><Icon name="sliders" size={18} w={1.8}/>Manage</LinkBtn>}</div>
      {a.billsNow.length===0 ? <Btn kind="line" style={{width:"100%"}} onClick={()=>a.open("bill",{})}><Icon name="plus" size={18} w={2}/>Add a bill</Btn> :
      <div>{a.billsNow.map((b,i)=><button type="button" key={b.id} aria-label={`${b.name}, ${fmt(b.amount)}, ${b.paid?"paid":"not paid yet"}`} onClick={()=>a.tapBill(b)} style={{width:"100%",boxSizing:"border-box",textAlign:"left",borderTop:`1px solid ${C.line}`,borderBottom:i===a.billsNow.length-1?`1px solid ${C.line}`:0,minHeight:54,padding:"4px 0",display:"flex",alignItems:"center",gap:20}}>
        <Tick on={!!b.paid}/><span style={{flex:1,minWidth:0,overflowWrap:"anywhere"}}><span style={{fontWeight:500}}>{b.name}</span> <span style={{fontSize:14,color:!b.paid&&b.due<a.today?C.red:C.grey}}>{b.paid?`paid ${relDay(b.paid,a.today)}`:b.due<a.today?`was due ${shortDay(b.due)}`:b.due===a.today?"due today":`due ${shortDay(b.due)}`}</span></span><span style={{fontSize:17,flex:"none"}}>{(b.varies&&!b.paid?"about ":"")+fmt(b.amount)}</span></button>)}</div>}</section>}
    <section><div style={{...ROW,minHeight:44}}><H2>{now?"Latest":"All spending"}</H2>{(items.length>3||(paid.length>0&&items.length>0))&&<LinkBtn onClick={()=>a.open("all",{day:p.start})}>See all</LinkBtn>}</div>
      <TxList a={a} inline items={items.slice(0,3)}/></section>
  </>;
}

function BudgetPage({a}) {
  const left = round2(a.pay-a.budget.reduce((x,b)=>x+bucketEuros(b,a.pay),0)), near=Math.abs(left)<1;
  const loose = a.cats.filter(c=>!a.budget.some(b=>b.cats.includes(c))), looseSpent = sumAmt(a.nowItems.filter(x=>isExpense(x)&&!a.budget.some(b=>b.cats.includes(x.category))));
  return <>
    <section style={{...ROW,alignItems:"baseline"}}><span style={{fontSize:17,color:C.grey}}>Salary</span><Big size={fit(fmt(a.pay),46,250)}>{fmt(a.pay)}</Big></section>
    {!near && <button type="button" onClick={()=>a.open("budget")} style={{width:"100%",boxSizing:"border-box",background:C.stone,borderRadius:24,padding:"12px 16px 12px 20px",minHeight:64,...ROW,textAlign:"left"}}>
      <span style={{minWidth:0}}><span style={{display:"block",fontWeight:500,color:left<0?C.red:C.text}}>{left<0?`${fmt(Math.round(-left))} more than your salary`:`${fmt(Math.round(left))} left to plan`}</span><span style={{display:"block",fontSize:14,color:C.grey}}>{left<0?"Make a bucket smaller":"Give it to a bucket"}</span></span><span style={{color:C.green}}><Icon name="right" w={1.8}/></span></button>}
    <section>{a.budget.map(b=>{ const plan=bucketEuros(b,a.pay), used=bucketUsed(b,a.nowItems,a.billsNow), rest=round2(plan-used), spend=b.kind==="spending", over=spend&&rest<0;
      return <div key={b.id} style={{borderTop:`1px solid ${C.line}`,padding:"14px 0 16px"}}><div style={{...ROW,alignItems:"baseline"}}><span style={{...SERIF,fontStyle:"italic",fontSize:25,lineHeight:1.1,minWidth:0,overflowWrap:"anywhere"}}>{b.label}</span><span style={{flex:"none"}}><span style={{fontSize:18,fontWeight:500}}>{fmt(Math.round(plan))}</span> <span style={{fontSize:14,color:C.grey}}>{Math.round(bucketPct(b,a.pay))}%</span></span></div>
        <div style={{margin:"9px 0 7px"}}><Bar pct={plan>0?used/plan*100:used>0?100:0} color={over?C.red:spend?C.plum:C.green} label={`${b.label}, ${fmt(used)} of ${fmt(plan)} used`}/></div>
        <div style={{...ROW,fontSize:14}}><span style={{color:C.grey}}>{spend?(b.cats.length?`${fmt(used)} used`:"No categories yet"):used>0?`${fmt(used)} ${b.kind==="savings"?"moved":"invested"}`:b.kind==="savings"?"Fills when you move money":"Fills when you invest"}</span>
          <span style={{fontWeight:500,flex:"none",color:over?C.red:C.text}}>{over?`${fmt(-rest)} over`:spend?`${fmt(rest)} left`:rest>0?`${fmt(rest)} to move`:plan>0?"Done":""}</span></div></div>; })}
      {looseSpent>0 && <div style={{borderTop:`1px solid ${C.line}`,padding:"14px 0 0"}}><Note>{fmt(looseSpent)} went to categories without a bucket ({loose.join(", ")||"removed ones"}). Tap Edit, then a bucket’s name, to give them one.</Note></div>}</section>
  </>;
}

function SavingsPage({a}) {
  if (a.goals.length===0) return <Empty title="No goals yet" button="Add a goal" onClick={()=>a.open("goal",{})}>A trip, a safety net, something you’ve wanted for years.</Empty>;
  const total = sumAmt(a.goals.map(g=>({amount:g.current}))), g = a.goals.find(x=>x.current<x.target), extra = SAVE_RATE*a.daysLeft;
  const tip = g && a.available/a.daysLeft>=SAVE_RATE, need = g?round2(g.target-g.current):0;
  return <>
    <section style={{textAlign:"center",paddingTop:4}}><Big size={fit(fmt(total),72,330)} color={C.green}>{fmt(total)}</Big><div style={{color:C.grey}}>saved so far</div></section>
    {a.goals.map(x=><button type="button" key={x.id} onClick={()=>a.open("goal",{id:x.id})} style={{width:"100%",boxSizing:"border-box",textAlign:"left",background:C.stone,borderRadius:26,padding:20}}>
      <div style={{...ROW,alignItems:"baseline",marginBottom:text(x.why)?4:14}}><span style={{...SERIF,fontStyle:"italic",fontSize:28,lineHeight:1.1,minWidth:0,overflowWrap:"anywhere"}}>{x.name}</span><span style={{...SERIF,fontSize:32,lineHeight:1,color:C.green,flex:"none"}}>{goalPct(x)}%</span></div>
      {text(x.why)&&<div style={{marginBottom:14,overflowWrap:"anywhere"}}>{x.why}</div>}<GoalLine g={x}/></button>)}
    {tip && <section style={{...GREEN_CARD,padding:"20px 22px"}}><H2>€{SAVE_RATE} less a day would get you {extra>=need?"all the way there":`to ${goalPct({target:g.target,current:g.current+extra})}%`} by payday.</H2><div style={{fontSize:15,color:C.onGreen,marginTop:6}}>That’s {fmt(Math.min(extra,need))} towards {g.name}.</div></section>}
  </>;
}

function WishlistPage({a}) {
  if (a.wishlist.length===0) return <Empty title="No wishes yet" button="Add a wish" onClick={()=>a.open("wish")}>Put it here instead of in the basket. In a month you’ll know if you still want it.</Empty>;
  return <>
    <p style={{margin:0,fontSize:17}}>{a.rate>0?<>An hour of your work is worth <span style={{fontWeight:500}}>€{a.rate.toFixed(2)}</span>.</>:"Add your salary in Settings to see prices in hours of work."}</p>
    {a.wishlist.map(w=>{ const r=wishRating(w,a.today); return <Card key={w.id}>
      <div style={{...ROW,alignItems:"flex-start"}}><div style={{minWidth:0,overflowWrap:"anywhere"}}><div style={{fontSize:14,color:C.grey}}>{w.category}</div><H2 size={30}>{w.name}</H2></div>
        <button type="button" aria-label={`Remove ${w.name}`} onClick={()=>a.open("ask",{title:`Remove ${w.name}?`,text:"Got it as a gift, or don’t want it any more? It won’t count as spending.",yes:"Remove from wishlist",red:false,onYes:()=>{a.removeWish(w);a.close(1);a.say("Removed");}})} style={{width:44,height:44,margin:"-8px -10px 0 0",flex:"none",display:"flex",alignItems:"center",justifyContent:"center",color:C.grey}}><Icon name="trash"/></button></div>
      <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",margin:"12px 0 16px"}}><div><div style={{fontSize:fit(fmt(w.price),26,145,0.62,0.5),fontWeight:500,lineHeight:1.15}}>{fmt(w.price)}</div><div style={{fontSize:14,color:C.grey}}>price</div></div>
        {a.rate>0&&<div style={{borderLeft:`1px solid ${C.stoneLine}`,paddingLeft:18}}><div style={{fontSize:fit(a.hours(w.price),26,135,0.56,0.5),fontWeight:500,lineHeight:1.15,color:C.plum,whiteSpace:"nowrap"}}>{a.hours(w.price)}</div><div style={{fontSize:14,color:C.grey}}>of your work</div></div>}</div>
      <div style={{...ROW,marginBottom:7}}><span style={{fontWeight:500,flex:"none",color:r.ok?C.green:C.text}}>{r.ok?"OK to buy":"Smart to wait"}</span><span style={{fontSize:14,color:C.grey,textAlign:"right"}}>{r.days>=WAIT_DAYS?plural(r.days,"day","days"):`${r.days} of ${WAIT_DAYS} days`}, {r.quiz===null?"no quiz yet":`quiz ${r.quiz}/10`}</span></div>
      <Bar pct={r.days/WAIT_DAYS*100} color={r.ok?C.green:C.plum} label={`Waited ${r.days} of ${WAIT_DAYS} days`}/>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginTop:18}}><Btn kind="line" style={{minHeight:48,borderRadius:19,padding:"4px 8px"}} onClick={()=>a.open("quiz",{id:w.id})}>{r.quiz===null?"Take the quiz":"Retake the quiz"}</Btn><Btn style={{minHeight:48,borderRadius:19,padding:"4px 8px"}} onClick={()=>a.buyWish(w,0)}>I bought it</Btn></div>
    </Card>; })}
  </>;
}

// ─── App ──────────────────────────────────────────────────────────────────────
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;1,500&family=Figtree:wght@400;500;600&display=swap');
html{-webkit-text-size-adjust:100%}
/* iPhones colour the strip behind the clock with this */
body{margin:0;background:${C.green}}
.mf,.mf *{-webkit-tap-highlight-color:transparent}
.mf{overflow-wrap:break-word}
.mf button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation}
.mf button:active{opacity:.75}
.mf button:disabled{cursor:default}
.mf ::placeholder{color:${C.grey};opacity:1}
.mf :focus-visible{outline:2px solid ${C.gold};outline-offset:2px}
.mf main :focus-visible,.mf [role=dialog] :focus-visible{outline-color:${C.green}}`;
const SHELL = {fontFamily:SANS,fontSize:16,lineHeight:1.4,fontVariantNumeric:"tabular-nums",color:C.text,background:C.ivory,minHeight:"100dvh"};
const Header = ({title,children}) => <header style={{background:C.green,color:C.ivory}}><div style={{maxWidth:480,margin:"0 auto",boxSizing:"border-box",padding:"calc(44px + env(safe-area-inset-top)) 24px 60px 28px",...ROW,minHeight:"calc(152px + env(safe-area-inset-top))"}}>
  <h1 style={{margin:0,...SERIF,fontStyle:"italic",fontSize:48,lineHeight:1}}>{title}</h1>{children}</div></header>;
const Main = ({children,style}) => <div style={{background:C.ivory,borderRadius:"30px 30px 0 0",marginTop:-30,position:"relative"}}><main style={{maxWidth:480,margin:"0 auto",boxSizing:"border-box",padding:"20px 20px 0",...COL(24),...style}}>{children}</main></div>;
const TABS = [["spending","Spending"],["budget","Budget"],["home","Home"],["savings","Savings"],["wishlist","Wishlist"]];
const PAGES = {home:HomePage,spending:SpendingPage,budget:BudgetPage,savings:SavingsPage,wishlist:WishlistPage};

function App() {
  const [ready,  setReady]  = useState(false);
  const [pay,       setPay]       = useState(0);
  const [workHours, setWorkHours] = useState(160);
  const [paydayDay, setPaydayDay] = useState(6);
  const [cats,      setCats]      = useState(DEFAULT_CATS);
  const [goals,     setGoals]     = useState([]);
  const [wishlist,  setWishlist]  = useState([]);
  const [spending,  setSpending]  = useState([]);
  const [bills,     setBills]     = useState([]);
  const [budget,    setBudget]    = useState(DEFAULT_BUDGET);

  const [tab,     setTab]     = useState("home");
  const [wins,    setWins]    = useState([]);    // open windows, the last one on top
  const [viewDay, setViewDay] = useState(null);  // a day in the past pay period being looked at
  const [hideSetup,    setHideSetup]    = useState(false);
  const [toast,        setToast]        = useState("");
  const [failed,       setFailed]       = useState([]);   // items that could not be saved
  const [problem,      setProblem]      = useState(null); // {bad:[…]} or {blocked:true}
  const [lastBackup,   setLastBackup]   = useState(()=>{ const d=storageRead(K_BACKUP_AT); return isDate(d)?d:null; });
  const [restoreError, setRestoreError] = useState("");
  const [canUndo,      setCanUndo]      = useState(()=>storageRead(K_UNDO)!=null);
  const [today,        setToday]        = useState(todayLocalISO);
  const fileRef = useRef(null), toastRef = useRef(null), stored = useRef({}), scrollRef = useRef(null), tapRef = useRef(0);

  const say = msg => { setToast(msg); clearTimeout(toastRef.current); toastRef.current=setTimeout(()=>setToast(""),2600); };
  const open  = (name,props={}) => { setRestoreError(""); setWins(x=>[...x,{name,key:newId(),...props}]); };
  const close = (n=1) => setWins(x=>x.slice(0,Math.max(0,x.length-n)));

  // ── Loading and saving ──
  function applyData(raw, asOf=todayLocalISO()) {
    const d = upgrade(raw, asOf);
    if (d.pay       != null) setPay(Math.max(0,d.pay));
    if (d.hours     != null) setWorkHours(Math.max(0,d.hours));
    if (d.paydayday != null) setPaydayDay(Math.round(d.paydayday));
    if (d.spendcats != null) setCats(d.spendcats);
    if (d.goals     != null) setGoals(d.goals);
    if (d.wishlist  != null) setWishlist(d.wishlist);
    if (d.spending  != null) setSpending(d.spending);
    if (d.recurring != null) setBills(d.recurring);
    if (d.budget    != null) setBudget(d.budget);
  }
  useEffect(()=>{
    const {data, bad, blocked} = readAll();
    // Unreadable data: stop here. Nothing is saved until you decide.
    if (blocked || bad.length) { setProblem({bad,blocked}); return; }
    stored.current = readRaw();
    applyData(data);
    if (storageRead(K_CHECKLIST)) setHideSetup(true);
    setReady(true);
    // Ask the browser not to clear this data when space runs low
    try { navigator.storage?.persist?.().catch(()=>{}); } catch {}
  },[]);

  function persist(name, value) {
    if (!ready) return;
    const json = JSON.stringify(value);
    if (stored.current[name]===json) return;
    const ok = storageSet(KEYS[name], value);
    if (ok) stored.current[name] = json;
    setFailed(f => ok ? (f.includes(name)?f.filter(x=>x!==name):f) : (f.includes(name)?f:[...f,name]));
    if (!ok) setToast(""); // never leave "saved" up after a failure
  }
  // Before the screen is drawn, so "Saved" can never show for something that failed
  useLayoutEffect(()=>persist("pay",       pay),       [pay,      ready]);
  useLayoutEffect(()=>persist("hours",     workHours), [workHours,ready]);
  useLayoutEffect(()=>persist("paydayday", paydayDay), [paydayDay,ready]);
  useLayoutEffect(()=>persist("spendcats", cats),      [cats,     ready]);
  useLayoutEffect(()=>persist("goals",     goals),     [goals,    ready]);
  useLayoutEffect(()=>persist("wishlist",  wishlist),  [wishlist, ready]);
  useLayoutEffect(()=>persist("spending",  spending),  [spending, ready]);
  useLayoutEffect(()=>persist("recurring", bills),     [bills,    ready]);
  useLayoutEffect(()=>persist("budget",    budget),    [budget,   ready]);

  // The app can stay open for days, or be open twice. Keep the date right, and
  // pick up what another open copy saved instead of writing over it.
  const saveFailed = failed.length>0;
  useEffect(()=>{
    const sync = () => {
      if (document.hidden) return;
      setToday(todayLocalISO());
      if (!ready || saveFailed) return;
      const raw = readRaw();
      if (!Object.keys(raw).some(k=>raw[k]!==stored.current[k])) return;
      const {data, bad, blocked} = readAll();
      if (blocked || bad.length) return;
      stored.current = raw; applyData(data);
    };
    const clock = setInterval(()=>setToday(todayLocalISO()),30000);
    document.addEventListener("visibilitychange",sync); window.addEventListener("focus",sync); window.addEventListener("storage",sync);
    return () => { clearInterval(clock); document.removeEventListener("visibilitychange",sync); window.removeEventListener("focus",sync); window.removeEventListener("storage",sync); };
  },[ready,saveFailed]);

  // Lock the page behind an open window; Escape closes the top one
  useEffect(()=>{
    document.body.style.overflow = wins.length ? "hidden" : "";
    const key = e => { if (e.key==="Escape") close(1); };
    if (wins.length) window.addEventListener("keydown",key);
    return () => window.removeEventListener("keydown",key);
  },[wins.length]);
  useEffect(()=>{
    const id = scrollRef.current; scrollRef.current = null;
    const el = id && document.getElementById(id);
    if (el) el.scrollIntoView(); else window.scrollTo(0,0);
  },[tab]);

  // ── Backup and restore ──
  const allData = () => ({pay,hours:workHours,paydayday:paydayDay,spendcats:cats,goals,wishlist,spending,recurring:bills,budget});
  async function backUp() {
    const file = {app:"me-first",format:1,date:todayLocalISO(),data:allData()};
    const result = await sendFile(`me-first-backup-${file.date}.json`, JSON.stringify(file,null,2));
    if (result==="saved") { storageSet(K_BACKUP_AT,file.date); setLastBackup(file.date); say("Backup created"); }
    else say(result==="cancelled" ? "Backup cancelled" : "Backup failed, nothing was saved");
  }
  async function pickBackup(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = ""; setRestoreError("");
    if (!f) return;
    let t; try { t = await f.text(); } catch { setRestoreError("This file couldn’t be opened."); return; }
    const {backup, error} = parseBackup(t);
    if (error) { setRestoreError(error); return; }
    const d = backup.data;
    open("ask",{title:"Restore this backup?",yes:"Restore",no:"Cancel",red:false,onYes:()=>doRestore(backup),
      text:`From ${isDate(backup.date)?localDate(backup.date).toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric"}):"an unknown date"}: ${plural(d.spending.length,"entry","entries")} in spending and savings, ${plural(d.goals.length,"goal","goals")}, ${plural(d.wishlist.length,"wish","wishes")} and ${plural(d.recurring.filter(r=>!r.ended).length,"bill","bills")}. It replaces everything in the app now.${problem?"":" You can undo it afterwards in Settings."}`});
  }
  function doRestore(backup) {
    // Keep what is here now, so a restore can be undone
    const before = problem ? null : {app:"me-first",format:1,date:todayLocalISO(),data:allData()};
    const kept = problem ? storageSet(K_DAMAGED,readRaw()) : storageSet(K_UNDO,before);
    if (!kept) { close(1); setRestoreError("There isn’t room to keep a copy of your current data, so nothing was changed."); return; }
    applyData(backup.data, isDate(backup.date)?backup.date:undefined);
    if (before) setCanUndo(true);
    setProblem(null); setReady(true); setViewDay(null); setWins([]); say("Backup restored");
  }
  function undoRestore() {
    const {backup} = parseBackup(JSON.stringify(storageRead(K_UNDO)));
    if (!backup) { close(1); say("Couldn’t undo, your data is unchanged"); return; }
    applyData(backup.data, backup.date); storageDelete(K_UNDO); setCanUndo(false); setViewDay(null); setWins([]); say("Restore undone");
  }
  function continueWithReadable() {
    if (!storageSet(K_DAMAGED,readRaw())) { setRestoreError("Couldn’t keep a copy of the damaged data, so nothing was changed. Save it as a file first."); return; }
    applyData(readAll().data); setProblem(null); setReady(true);
  }
  function eraseAll() {
    [...Object.values(KEYS),K_CHECKLIST,K_BACKUP_AT,K_UNDO,K_DAMAGED].forEach(storageDelete); stored.current = {};
    setPay(0); setWorkHours(160); setPaydayDay(6); setCats(DEFAULT_CATS); setBudget(DEFAULT_BUDGET);
    setGoals([]); setWishlist([]); setSpending([]); setBills([]);
    setHideSetup(false); setLastBackup(null); setCanUndo(false); setViewDay(null); setWins([]); setTab("home"); say("Everything is deleted");
  }

  const files = <input ref={fileRef} type="file" accept=".json,application/json" onChange={pickBackup} style={{display:"none"}} aria-label="Backup file"/>;

  // ── Numbers ──
  const period  = iso => periodOf(iso,paydayDay);
  const now     = period(today);
  const itemsIn = p => spending.filter(x=>isDate(x.date)&&x.date>=p.start&&x.date<p.end).sort((x,y)=>x.date<y.date?1:x.date>y.date?-1:(Number(y.id)||0)-(Number(x.id)||0));
  const nowItems = itemsIn(now);
  const daysLeft = Math.max(1,daysFrom(today,now.end));
  // This period's bills: what was really paid when ticked, otherwise the usual amount.
  // A deleted bill stays for as long as something was paid for it in this period.
  const billsNow  = bills.map(b=>{ const p=paidFor(b,now.key); return {...b,amount:p?p.amount:b.amount,paid:p?p.date:null,due:billDue(b,now,paydayDay)}; }).filter(b=>b.paid||!b.ended)
    .sort((x,y)=>!!x.paid-!!y.paid||(x.due<y.due?-1:x.due>y.due?1:0));
  const billsIn   = p => bills.map(b=>({b,q:paidFor(b,p.key)})).filter(x=>x.q).map(({b,q})=>({id:"bill-"+b.id,billId:b.id,key:p.key,type:BILL,name:b.name,category:b.category,amount:q.amount,date:q.date}));
  const free      = round2(pay-sumAmt(billsNow));          // salary after bills
  const available = round2(free-sumAmt(nowItems));         // minus spending, savings and investments
  const week      = weekMoney(nowItems, free, now, today);
  const rate = workHours>0 ? pay/workHours : 0;
  const backupAge = lastBackup ? Math.max(0,daysFrom(lastBackup,today)) : null;

  // Money moved to or from goals follows the entries that did it
  const moveGoals = changes => setGoals(gs=>gs.map(g=>{ const d=changes.filter(c=>c[0]!=null&&c[0]!==""&&String(c[0])===String(g.id)).reduce((s,c)=>s+c[1],0); return d ? {...g,current:Math.max(0,round2(g.current+d))} : g; }));

  const a = {
    pay,setPay,workHours,setWorkHours,paydayDay,setPaydayDay,cats,goals,wishlist,spending,bills:bills.filter(b=>!b.ended),allBills:bills,billsNow,billsIn,nowPaid:sumAmt(billsIn(now)),budget,setBudget,
    entriesIn:p=>[...itemsIn(p),...billsIn(p)].sort((x,y)=>x.date<y.date?1:x.date>y.date?-1:0),
    today,period,now,itemsIn,nowItems,nowSpent:sumAmt(nowItems.filter(isExpense)),daysLeft,free,available,week,weekWith:x=>weekMoney([...nowItems,x],free,now,today),rate,saveFailed,
    hours:n=>{ const h=Math.round(n/rate*10)/10; return h===1?"1 hour":`${h<0.1?"under 0.1":h.toLocaleString("en")} hours`; },
    hasData:spending.length+goals.length+wishlist.length+bills.length>0, oldest:spending.reduce((m,x)=>isDate(x.date)&&(!m||x.date<m)?x.date:m,null),
    lastBackup,backupAge,backupText:backupAge===null?"never":backupAge===0?"today":backupAge===1?"yesterday":dayLong(lastBackup),
    hideSetup,hideSetupNow:()=>{setHideSetup(true);storageSet(K_CHECKLIST,true);},
    viewDay,setViewDay,open,close,say,backUp,restoreError,canUndo,undoRestore,eraseAll,pickFile:()=>{setRestoreError("");fileRef.current.click();},
    goTo:(t,id)=>{ scrollRef.current=id||null; setViewDay(null); setTab(t); },

    addTx:(x,wish)=>{ const name=x.name.trim()||x.category; setSpending(s=>[...s,{id:newId(),...x,name}]); if (!isExpense(x)) moveGoals([[x.goalId,x.amount]]); if (wish) setWishlist(w=>w.filter(y=>y.id!==wish.id)); },
    editTx:(old,x)=>{ setSpending(s=>s.map(y=>y.id===old.id?{...y,...x}:y)); if (!isExpense(old)) moveGoals([[old.goalId,-old.amount],[x.goalId,x.amount]]); },
    deleteTx:x=>{ setSpending(s=>s.filter(y=>y.id!==x.id)); if (!isExpense(x)) moveGoals([[x.goalId,-x.amount]]); },
    saveBill:(old,x)=>setBills(b=>old?b.map(y=>y.id===old.id?{...y,...x}:y):[...b,{id:newId(),...x}]),
    // Payments that were made stay in the history
    deleteBill:x=>setBills(b=>b.filter(y=>y.id!==x.id||(isObj(y.paid)&&Object.keys(y.paid).length)).map(y=>y.id===x.id?{...y,ended:true}:y)),
    // A fixed bill is ticked and unticked with one tap. A changing bill, or one that was
    // paid at another price, opens its window so no amount is lost by accident.
    tapBill:x=>{ const t=Date.now(); if (t-tapRef.current<500) return; tapRef.current=t; // ticked bills move down, so a double tap would hit the next one
      const bill=bills.find(y=>y.id===x.id), was=paidFor(bill,now.key);
      if (bill.varies || bill.ended || (was&&was.amount!==round2(bill.amount))) return open("pay",{id:x.id,key0:now.key});
      if (was) a.unpayBill(bill,now.key); else { a.payBill(bill,now.key,round2(bill.amount)); say(`${bill.name} is paid`); } },
    payBill:(x,key,amount)=>setBills(b=>b.map(y=>y.id===x.id?{...y,paid:{...y.paid,[key]:paidFor(y,key)?.date||today},paidAmount:{...y.paidAmount,[key]:amount}}:y)),
    unpayBill:(x,key)=>setBills(b=>b.map(y=>{ if (y.id!==x.id) return y; const {[key]:_,...paid}=y.paid, {[key]:__,...paidAmount}=y.paidAmount||{}; return {...y,paid,paidAmount}; }).filter(y=>!y.ended||Object.keys(y.paid).length)),
    saveGoal:(old,x)=>setGoals(g=>old?g.map(y=>y.id===old.id?{...y,...x}:y):[...g,{id:newId(),...x}]),
    deleteGoal:x=>setGoals(g=>g.filter(y=>y.id!==x.id)),
    addWish:x=>setWishlist(w=>[...w,{id:newId(),...x,quizScore:null,savedAnswers:{}}]),
    removeWish:x=>setWishlist(w=>w.filter(y=>y.id!==x.id)),
    answerQuiz:(x,ans)=>setWishlist(w=>w.map(y=>y.id===x.id?{...y,savedAnswers:ans,quizScore:quizScore({savedAnswers:ans})}:y)),
    buyWish:(x,n)=>{ if (n) close(n); open("add",{wish:x,start:{amount:toText(x.price),name:x.name,cat:cats.includes(x.category)?x.category:cats.includes("Other")?"Other":cats[0]||"Other"}}); },
    addCat:(n,b)=>{ setCats(c=>[...c,n]); if (b) setBudget(bs=>bs.map(x=>String(x.id)===b?{...x,cats:[...x.cats,n]}:x)); },
    removeCat:n=>{ setCats(c=>c.filter(x=>x!==n)); setBudget(bs=>bs.map(x=>({...x,cats:x.cats.filter(c=>c!==n)}))); },
  };

  const windows = wins.map((w,i)=>{ const W=WINDOWS[w.name]; return <W key={w.key} a={a} w={w} top={i===wins.length-1} onClose={()=>close(1)}/>; });
  const toastBox = <div role="status" style={{position:"fixed",left:0,right:0,bottom:"calc(96px + env(safe-area-inset-bottom))",zIndex:30,display:"flex",justifyContent:"center",padding:"0 20px",pointerEvents:"none"}}>{toast&&<span style={{background:C.text,color:C.ivory,borderRadius:16,padding:"12px 18px",fontSize:15,textAlign:"center"}}>{toast}</span>}</div>;
  // White clock and battery stay readable when the page scrolls under them
  const strip = <div style={{position:"fixed",top:0,left:0,right:0,height:"env(safe-area-inset-top)",background:C.green,zIndex:5}}/>;

  // Something stored can't be read: stop, explain, overwrite nothing
  if (problem) return <div className="mf" style={SHELL}><style>{CSS}</style>{files}{strip}<Header title="me, first."/><Main style={{paddingTop:28,gap:16,paddingBottom:40}}>
    <H2 size={32}>{problem.blocked?"This browser is blocking storage":"Some of your data can’t be read"}</H2>
    <p style={{margin:0,fontSize:17}}>{problem.blocked?"The app can’t save anything here. Turn off private browsing, or open the app from your home screen icon.":<>Nothing has been deleted or changed. {lastBackup?`Your last backup, from ${dayLong(lastBackup)}, is the safest way back.`:"If you have a backup, that’s the safest way back."}</>}</p>
    {!problem.blocked&&<><Problem>{restoreError}</Problem><Stack><Btn onClick={a.pickFile}>Restore from a backup</Btn><Btn kind="line" onClick={()=>sendFile(`me-first-damaged-${todayLocalISO()}.json`,JSON.stringify(readRaw(),null,2))}>Save the damaged data as a file</Btn><Btn kind="text" onClick={continueWithReadable}>Carry on without the damaged part</Btn></Stack></>}
  </Main>{windows}{toastBox}</div>;
  if (!ready) return <div className="mf" style={SHELL}><style>{CSS}</style></div>;

  const Page = PAGES[tab], title = tab==="home"?"me, first.":TABS.find(t=>t[0]===tab)[1];
  return <div className="mf" style={SHELL}><style>{CSS}</style>{files}{strip}
    <div aria-hidden={wins.length?true:undefined}>
      <Header title={title}>
        {tab==="home"&&<button type="button" aria-label="Settings" onClick={()=>open("settings")} style={{width:48,height:48,flex:"none",boxSizing:"border-box",borderRadius:17,border:`1px solid ${C.ivory}`,display:"flex",alignItems:"center",justifyContent:"center"}}><Icon name="gear" size={22} w={1.5}/></button>}
        {tab==="spending"&&<AddBtn label="Add an expense" onClick={()=>open("add")}/>}
        {tab==="budget"&&<AddBtn icon="sliders" onClick={()=>open("budget")}>Edit</AddBtn>}
        {tab==="savings"&&<AddBtn label="Add a goal" onClick={()=>open("goal",{})}/>}
        {tab==="wishlist"&&<AddBtn label="Add a wish" onClick={()=>open("wish")}/>}
      </Header>
      <Main style={{minHeight:"calc(100dvh - 122px - env(safe-area-inset-top))",paddingBottom:"calc(110px + env(safe-area-inset-bottom))"}}>
        {saveFailed&&<section role="alert" style={{border:`1.5px solid ${C.red}`,borderRadius:24,padding:"18px 20px",...COL(14)}}><div><H2 style={{color:C.red}}>Your last change isn’t saved</H2><p style={{margin:"6px 0 0"}}>Your phone’s storage may be full. Back up now, before you close the app.</p></div><Btn onClick={backUp}>Back up now</Btn></section>}
        <Page a={a}/>
      </Main>
      <nav aria-label="Main" style={{position:"fixed",left:0,right:0,bottom:0,zIndex:4,background:C.ivory,borderTop:`1px solid ${C.line}`,paddingBottom:"max(12px, env(safe-area-inset-bottom))"}}>
        <div style={{maxWidth:480,margin:"0 auto",boxSizing:"border-box",padding:"10px 8px 0",display:"grid",gridTemplateColumns:"repeat(5,minmax(0,1fr))",fontSize:12}}>
          {TABS.map(([id,n])=><button type="button" key={id} aria-current={tab===id?"page":undefined} onClick={()=>{ if (tab===id) window.scrollTo({top:0,behavior:"smooth"}); a.goTo(id); }} style={{color:tab===id?C.green:C.grey,fontWeight:tab===id?600:400,display:"flex",flexDirection:"column",alignItems:"center",gap:5,height:48}}><Icon name={id} size={24} w={tab===id?2:1.5}/>{n}</button>)}
        </div>
      </nav>
    </div>
    {windows}{toastBox}
  </div>;
}

// If a bug ever stops the app from drawing, your data is still there. Offer it as a file.
class Safe extends React.Component {
  state = {error:null};
  static getDerivedStateFromError(error) { return {error}; }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="mf" style={SHELL}><style>{CSS}</style><Header title="me, first."/><Main style={{paddingTop:28,gap:16}}>
      <H2 size={32}>Something went wrong</H2><p style={{margin:0,fontSize:17}}>Your data is still on this phone. Save a copy, then open the app again.</p>
      <Stack><Btn onClick={()=>sendFile(`me-first-copy-${todayLocalISO()}.json`,rawCopy())}>Save a copy of my data</Btn><Btn kind="line" onClick={()=>location.reload()}>Open the app again</Btn></Stack></Main></div>;
  }
}
// As a normal backup when everything is readable, otherwise exactly as stored
function rawCopy() {
  const {data,bad,blocked} = readAll();
  const whole = !blocked && !bad.length && Object.keys(KEYS).every(k=>k in data);
  return JSON.stringify(whole ? {app:"me-first",format:1,date:todayLocalISO(),data} : readRaw(), null, 2);
}
export default function MeFirst() { return <Safe><App/></Safe>; }
