import React, { useState, useEffect, useRef, useCallback } from "react";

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

// ─── Design Tokens ────────────────────────────────────────────────────────────
const T = {
  cream:    "#faf6f0",
  paper:    "#f5ede3",
  ink:      "#2e2520",
  inkLight: "#8a7060",
  border:   "#e8ddd4",
  white:    "#ffffff",
  sage:     "#7a9e7e",
  clay:     "#b8796a",
  sand:     "#c4a882",
  mist:     "#a8b5c8",
  blush:    "#c4a0b0",
  teal:     "#7a9ea0",
  serif:    "'Cormorant Garamond', Georgia, serif",
  sans:     "'DM Sans', sans-serif",
};

const WISH_CATS  = ["Fashion","Beauty","Tech","Travel","Home","Wellness","Other"];
const DEFAULT_SPEND_CATS = ["Groceries","Transport","Dining","Beauty","Home","Entertainment","Clothing","Health","Travel","Other"];
const TRANSACTION_TYPES  = ["Expense","Transfer to Savings","Investment"];

// FIX #11 (minor): the €/day savings assumption lives in ONE place now
const SAVE_RATE = 15;

// FIX #9: buckets now have a `kind` — "savings" and "investment" buckets fill
// from transaction TYPE (transfers / investments), not from spending categories.
const DEFAULT_BUDGET = [
  { id:1, label:"Savings",        pct:20, color:T.sage,  cats:[], kind:"savings"    },
  { id:2, label:"Home & Bills",   pct:30, color:T.sand,  cats:["Home"],      kind:"spending" },
  { id:3, label:"Transport",      pct:10, color:T.clay,  cats:["Transport"], kind:"spending" },
  { id:4, label:"Groceries",      pct:15, color:T.mist,  cats:["Groceries"], kind:"spending" },
  { id:5, label:"Personal & Fun", pct:15, color:T.blush, cats:["Beauty","Entertainment","Clothing","Dining"], kind:"spending" },
  { id:6, label:"Investments",    pct:10, color:T.teal,  cats:[], kind:"investment" },
];

// FIX #9: migrate budgets saved before `kind` existed
function migrateBudget(bud) {
  return bud.map(b => ({
    ...b,
    kind: b.kind || (b.label === "Savings" ? "savings" : b.label === "Investments" ? "investment" : "spending"),
  }));
}

// FIX (v3): older transfers/investments were saved with the Expense default
// category ("Groceries") — relabel them on load
function migrateSpending(sp) {
  return sp.map(s =>
    s.type === "Transfer to Savings" ? {...s, category:"Savings"}
    : s.type === "Investment"        ? {...s, category:"Investments"}
    : s
  );
}

const QUIZ_Q = [
  { q:"Will you use this at least once a week?", w: 3 },
  { q:"Do you already own something similar?",   w:-2 },
  { q:"Will it improve your daily life?",        w: 2 },
  { q:"Is this replacing something broken?",     w: 2 },
  { q:"Would you still want it in 3 months?",   w: 3 },
];

// v6: cents are shown whenever there are any (€12.99), whole euros stay short (€12)
const round2 = n => Math.round((Number(n)||0)*100)/100;
const fmt = n => {
  const v = round2(n), d = Number.isInteger(v) ? 0 : 2;
  return (v<0?"-":"") + "€" + Math.abs(v).toLocaleString("en", {minimumFractionDigits:d,maximumFractionDigits:d});
};
const sumAmt = items => round2(items.reduce((a,x)=>a+x.amount,0));

// v6: understands 12,99 and 12.99, plus 1 234,56 / 1.234,56 / 1,234.56.
// parseFloat stops at a comma, which is how "12,99" used to be saved as 12.
function parseNum(text) {
  let t = String(text??"").replace(/[\s€]/g,"");
  const c = t.lastIndexOf(","), d = t.lastIndexOf(".");
  if (c>=0 && d>=0) t = c>d ? t.replace(/\./g,"").replace(",",".") : t.replace(/,/g,"");
  else if (c>=0)    t = t.split(",").length>2 ? t.replace(/,/g,"") : t.replace(",",".");
  else if (t.split(".").length>2) t = t.replace(/\./g,"");
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? parseFloat(t) : NaN;
}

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

// FIX #7: keep walking forward until a payday >= today is found. The weekend
// shift can pull day 1–2 of next month back before today; offset<=2 covers it.
function getNextPayday(dayOfMonth) {
  const today = new Date(); today.setHours(0,0,0,0);
  for (let offset = 0; offset <= 2; offset++) {
    const d = paydayForMonth(today.getFullYear(), today.getMonth() + offset, dayOfMonth);
    if (d >= today) return toLocalISO(d); // FIX #1: local serialization
  }
  return toLocalISO(paydayForMonth(today.getFullYear(), today.getMonth() + 2, dayOfMonth));
}

// FIX #2: half-open payday-to-payday periods: [payday_n, payday_n+1).
// Every transaction lands in EXACTLY one period; a transaction dated on payday
// belongs to the new period that starts that day.
function getPayPeriods(spending, paydayDay) {
  const today = new Date(); today.setHours(0,0,0,0);
  const y = today.getFullYear(), m = today.getMonth();
  let k = 0;
  // FIX (v4): strict "<=" — on payday itself the NEW period starts today.
  // With "<", the payday date was treated as the END of the old period,
  // leaving today (and today's transactions) outside every period.
  while (paydayForMonth(y, m + k, paydayDay) <= today && k < 3) k++;
  const bounds = [];
  // v6: go back as far as the oldest transaction (was: last 6 periods only)
  const oldest = spending.reduce((a,s)=>isDate(s.date)&&s.date<a?s.date:a, "9999");
  let back = k - 6;
  while (oldest!=="9999" && back > k - 240 && toLocalISO(paydayForMonth(y, m + back, paydayDay)) > oldest) back--;
  for (let i = back; i <= k; i++) bounds.push(paydayForMonth(y, m + i, paydayDay));
  const periods = [];
  for (let i = bounds.length - 1; i >= 1; i--) {
    const start = bounds[i-1], end = bounds[i];
    const endDisp = new Date(end); endDisp.setDate(endDisp.getDate() - 1); // inclusive label
    periods.push({
      label: start.toLocaleDateString("en-GB",{day:"numeric",month:"short"}) + " – " + endDisp.toLocaleDateString("en-GB",{day:"numeric",month:"short",...(end.getFullYear()!==y&&end<today?{year:"numeric"}:{})}),
      start, end,
      items: spending.filter(s => {
        const d = localDate(s.date);
        return d >= start && d < end; // half-open: no double-counting
      }),
    });
  }
  return periods; // periods[0] = current period
}

function getCatColor(cat, budget) {
  const bucket = budget.find(b=>(b.cats||[]).includes(cat));
  return bucket ? bucket.color : T.sand;
}

// FIX #9 + #10: one source of truth for how much a bucket has "used".
// savings/investment buckets count by transaction TYPE; spending buckets count
// category expenses PLUS the monthly recurring bills mapped to their categories.
function bucketActual(b, items, recurring) {
  if (b.kind === "savings")
    return sumAmt(items.filter(s=>s.type==="Transfer to Savings"));
  if (b.kind === "investment")
    return sumAmt(items.filter(s=>s.type==="Investment"));
  const cats = b.cats || [];
  const spent = items.filter(s=>cats.includes(s.category)&&(s.type==="Expense"||!s.type)).reduce((a,x)=>a+x.amount,0);
  const rec = recurring.filter(r=>cats.includes(r.category)).reduce((a,x)=>a+x.amount,0);
  return round2(spent + rec);
}

function impulseScore(days, quiz) {
  // FIX (v5): 30-day horizon (was 90) — waiting now visibly moves the verdict
  const d = Math.min(days/30,1), q = quiz!=null?quiz/10:0.3;
  return Math.min((d*0.5+q*0.5)*100,100);
}
function impulseLabel(score) {
  if (score<30) return {text:"Impulse buy",   color:T.clay,    bg:T.clay+"22"};
  if (score<55) return {text:"Think it over", color:"#c4a060", bg:"#c4a06022"};
  if (score<75) return {text:"Getting there", color:"#8aab7a", bg:"#8aab7a22"};
  return              {text:"You deserve it", color:T.sage,    bg:T.sage+"22"};
}

const CAT_EMOJI = {
  "Groceries":"🛒","Transport":"🚌","Dining":"🍽️","Beauty":"💅","Home":"🏠",
  "Entertainment":"🎬","Clothing":"👗","Health":"💊","Travel":"✈️","Other":"📦",
  "Savings":"🐷","Investments":"📈","Home & Bills":"🏠","Personal & Fun":"✨",
};
function CatEmoji({cat, size=18}) {
  return <span style={{fontSize:size,lineHeight:1,display:"inline-block"}}>{CAT_EMOJI[cat]||"💰"}</span>;
}
const Label = ({children,style}) => (
  <div style={{fontFamily:T.sans,fontSize:10,letterSpacing:2.5,textTransform:"uppercase",color:T.inkLight,marginBottom:6,...style}}>{children}</div>
);
const Field = ({label,children}) => <div style={{display:"grid",gap:4}}>{label&&<Label>{label}</Label>}{children}</div>;

// FIX #12 (minor): clearing the field no longer snaps back to "0" while typing.
// We only re-sync local text from the value prop when they genuinely disagree.
// v6: accepts a comma or a point. Fields with a minimum (payday) can be emptied
// while typing — before, clearing "6" snapped to "1", so typing 5 gave 15.
function NumInput({value,onChange,style,min=0,...rest}) {
  const [local,setLocal] = useState(String(value??""));
  useEffect(()=>{
    if (local==="" && min>0) return;
    if ((parseNum(local)||0) !== (Number(value)||0)) setLocal(String(value??""));
  },[value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input {...rest} inputMode="decimal" value={local}
      onChange={e=>{
        const text = e.target.value.replace(/[^\d.,\s-]/g,"");
        setLocal(text);
        const n = parseNum(text);
        if (!isNaN(n)) { if (n>=min) onChange(n); }
        else if (min<=0) onChange(0);
      }}
      onBlur={()=>{ const n=parseNum(local); if(isNaN(n)||n<min) setLocal(String(value??"")); }}
      style={{fontFamily:T.sans,fontSize:16,border:`1.5px solid ${T.border}`,borderRadius:10,padding:"11px 14px",background:T.cream,color:T.ink,outline:"none",width:"100%",WebkitAppearance:"none",...style}}
    />
  );
}
const TextInput = ({style,...p}) => (
  <input {...p} style={{fontFamily:T.sans,fontSize:16,border:`1.5px solid ${T.border}`,borderRadius:10,padding:"11px 14px",background:T.cream,color:T.ink,outline:"none",width:"100%",WebkitAppearance:"none",...style}}/>
);
const Sel = ({children,style,...p}) => (
  <select {...p} style={{fontFamily:T.sans,fontSize:16,border:`1.5px solid ${T.border}`,borderRadius:10,padding:"11px 14px",background:T.cream,color:T.ink,outline:"none",width:"100%",WebkitAppearance:"none",...style}}>
    {children}
  </select>
);
const Btn = ({variant="primary",style,children,icon,...p}) => {
  const base = {fontFamily:T.sans,fontSize:14,fontWeight:500,border:"none",borderRadius:10,padding:"12px 20px",cursor:"pointer",transition:"opacity 0.15s",WebkitTapHighlightColor:"transparent",display:"flex",alignItems:"center",justifyContent:"center",gap:8};
  const v = {
    primary:{...base,background:T.ink,   color:T.cream},
    outline:{...base,background:"transparent",color:T.ink,border:`1.5px solid ${T.border}`},
    ghost:  {...base,background:"transparent",color:T.inkLight,padding:"8px 12px"},
    danger: {...base,background:"transparent",color:T.clay,border:`1.5px solid ${T.clay}`},
    sand:   {...base,background:T.paper,color:T.ink,border:`1.5px solid ${T.border}`},
  };
  return <button {...p} style={{...v[variant]||v.primary,...style}}>{icon&&<Icon name={icon} size={16} color={variant==="primary"?T.cream:variant==="danger"?T.clay:T.ink}/>}{children}</button>;
};
const Card = ({style,children,onClick}) => (
  <div onClick={onClick} style={{background:T.white,borderRadius:16,padding:"18px 16px",boxShadow:"0 1px 12px rgba(46,37,32,0.07)",...(onClick?{cursor:"pointer"}:{}),...style}}>{children}</div>
);
const Bar = ({pct,color=T.sand,style}) => (
  <div style={{height:6,borderRadius:100,background:T.paper,overflow:"hidden",...style}}>
    <div style={{height:"100%",width:`${Math.min(Math.max(pct||0,0),100)}%`,background:color,borderRadius:100,transition:"width 0.7s ease"}}/>
  </div>
);
const Pill = ({children,color,bg}) => (
  <span style={{fontFamily:T.sans,fontSize:11,fontWeight:500,letterSpacing:0.3,padding:"4px 10px",borderRadius:100,background:bg||color+"22",color,display:"inline-block"}}>{children}</span>
);
const TypeBadge = ({type}) => {
  const map = {
    "Expense":             {color:T.clay, bg:T.clay+"22", label:"Expense"},
    "Transfer to Savings": {color:T.sage, bg:T.sage+"22", label:"→ Savings"},
    "Investment":          {color:T.teal, bg:T.teal+"22", label:"Investment"},
  };
  const s = map[type]||map["Expense"];
  return <Pill color={s.color} bg={s.bg}>{s.label}</Pill>;
};

// FIX #4: Icon now accepts and applies a `style` prop — rotated chevrons
// (period navigator, settings accordion) actually rotate.
const Icon = ({name,size=22,color="currentColor",strokeWidth=1.4,style}) => {
  const s={width:size,height:size,display:"block",...style};
  const paths={
    home:    <><path d="M3 10.5L12 3l9 7.5V21a1 1 0 01-1 1H15v-5h-6v5H4a1 1 0 01-1-1V10.5z" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round"/></>,
    spending:<><circle cx="12" cy="12" r="9" fill="none" stroke={color} strokeWidth={strokeWidth}/><path d="M12 6v2m0 8v2M9 9.5h4.5a1.5 1.5 0 010 3h-3a1.5 1.5 0 000 3H15" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    budget:  <><rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke={color} strokeWidth={strokeWidth}/><path d="M3 9h18M9 3v18" fill="none" stroke={color} strokeWidth={strokeWidth}/></>,
    savings: <><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    wishlist:<><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round"/></>,
    settings:<><circle cx="12" cy="12" r="3" fill="none" stroke={color} strokeWidth={strokeWidth}/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" fill="none" stroke={color} strokeWidth={strokeWidth}/></>,
    plus:    <><path d="M12 5v14M5 12h14" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    close:   <><path d="M18 6L6 18M6 6l12 12" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    chevron: <><path d="M9 18l6-6-6-6" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"/></>,
    trash:   <><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"/></>,
    edit:    <><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    repeat:  <><path d="M17 1l4 4-4 4" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"/><path d="M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"/><path d="M21 13v2a4 4 0 01-4 4H3" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"/></>,
    transfer:<><path d="M5 12h14M15 6l6 6-6 6" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"/></>,
  };
  return <svg viewBox="0 0 24 24" style={s}>{paths[name]}</svg>;
};

const Backdrop = ({open,onClose}) => (
  <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(46,37,32,0.4)",zIndex:200,opacity:open?1:0,pointerEvents:open?"auto":"none",transition:"opacity 0.22s"}}/>
);
const Sheet = ({open,onClose,title,children}) => (
  <>
    <Backdrop open={open} onClose={onClose}/>
    <div style={{position:"fixed",left:0,right:0,bottom:0,zIndex:201,background:T.cream,borderRadius:"20px 20px 0 0",padding:"0 20px 44px",transform:open?"translateY(0)":"translateY(105%)",transition:"transform 0.28s cubic-bezier(0.32,0.72,0,1)",maxHeight:"88dvh",overflowY:"auto"}}>
      <div style={{width:36,height:4,background:T.border,borderRadius:100,margin:"14px auto 18px"}}/>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
        {title&&<h3 style={{fontFamily:T.serif,fontStyle:"italic",fontWeight:300,fontSize:22,color:T.ink}}>{title}</h3>}
        <button onClick={onClose} style={{background:"none",border:"none",cursor:"pointer",padding:4,marginLeft:"auto"}}>
          <Icon name="close" size={20} color={T.inkLight}/>
        </button>
      </div>
      {children}
    </div>
  </>
);
const Popup = ({open,onClose,title,children}) => (
  <>
    <Backdrop open={open} onClose={onClose}/>
    <div style={{position:"fixed",left:"50%",top:"50%",zIndex:301,transform:open?"translate(-50%,-50%) scale(1)":"translate(-50%,-50%) scale(0.96)",opacity:open?1:0,pointerEvents:open?"auto":"none",transition:"all 0.2s ease",background:T.cream,borderRadius:18,padding:"24px 20px",width:"calc(100% - 40px)",maxWidth:400}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
        {title&&<h3 style={{fontFamily:T.serif,fontStyle:"italic",fontWeight:300,fontSize:22,color:T.ink}}>{title}</h3>}
        <button onClick={onClose} style={{background:"none",border:"none",cursor:"pointer",padding:4}}><Icon name="close" size={20} color={T.inkLight}/></button>
      </div>
      {children}
    </div>
  </>
);

const hasHinted = { current: false };
function SwipeableRow({ onEdit, onDelete, children, hintOnMount=false }) {
  const [offset, setOffset] = useState(0);
  const [swiped, setSwiped] = useState(false);
  const startX = useRef(null);
  const ACTION_W = 130;

  useEffect(() => {
    if (!hintOnMount || hasHinted.current) return;
    hasHinted.current = true;
    const t1 = setTimeout(() => setOffset(-52), 700);
    const t2 = setTimeout(() => setOffset(0),   1250);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [hintOnMount]);

  function onTouchStart(e) { startX.current = e.touches[0].clientX; }
  function onTouchMove(e) {
    if (startX.current===null) return;
    const dx = e.touches[0].clientX - startX.current;
    if (dx<0) setOffset(Math.max(dx,-ACTION_W));
  }
  function onTouchEnd() {
    if (offset < -ACTION_W/2) { setOffset(-ACTION_W); setSwiped(true); }
    else { setOffset(0); setSwiped(false); }
    startX.current = null;
  }
  function close() { setOffset(0); setSwiped(false); }

  return (
    <div style={{position:"relative",overflow:"hidden",borderRadius:14}}>
      <div style={{position:"absolute",right:0,top:0,bottom:0,width:ACTION_W,display:"flex"}}>
        <button onClick={()=>{close();onEdit();}} style={{flex:1,background:T.sand,border:"none",cursor:"pointer",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:4}}>
          <Icon name="edit" size={16} color={T.ink}/>
          <span style={{fontFamily:T.sans,fontSize:10,color:T.ink,fontWeight:500}}>Edit</span>
        </button>
        <button onClick={()=>{close();onDelete();}} style={{flex:1,background:T.clay,border:"none",cursor:"pointer",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:4,borderRadius:"0 14px 14px 0"}}>
          <Icon name="trash" size={16} color={T.white}/>
          <span style={{fontFamily:T.sans,fontSize:10,color:T.white,fontWeight:500}}>Delete</span>
        </button>
      </div>
      <div
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
        onClick={swiped?close:undefined}
        style={{transform:`translateX(${offset}px)`,transition:startX.current?'none':'transform 0.32s ease',position:"relative",zIndex:1}}
      >
        {children}
      </div>
    </div>
  );
}

function EmptyState({emoji,title,subtitle,action,onAction}) {
  return (
    <div style={{textAlign:"center",padding:"48px 20px",display:"grid",gap:12}}>
      <div style={{fontSize:40}}>{emoji}</div>
      <div style={{fontFamily:T.serif,fontStyle:"italic",fontSize:20,color:T.ink}}>{title}</div>
      <div style={{fontFamily:T.sans,fontSize:13,color:T.inkLight,lineHeight:1.6}}>{subtitle}</div>
      {action&&<Btn variant="primary" style={{margin:"8px auto 0"}} icon="plus" onClick={onAction}>{action}</Btn>}
    </div>
  );
}

function Toast({message,visible}) {
  return (
    <div style={{
      position:"fixed",bottom:90,left:"50%",transform:`translateX(-50%) translateY(${visible?0:16}px)`,
      opacity:visible?1:0,transition:"all 0.25s ease",zIndex:500,pointerEvents:"none",
      background:T.ink,color:T.white,borderRadius:100,padding:"10px 20px",
      fontFamily:T.sans,fontSize:13,fontWeight:500,width:"max-content",maxWidth:"calc(100vw - 32px)",textAlign:"center",
      boxShadow:"0 4px 20px rgba(70,49,38,0.25)",display:"flex",alignItems:"center",gap:8,
    }}>
      {message}
    </div>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function MeFirst() {
  const [tab,   setTab]   = useState("home");
  const [ready, setReady] = useState(false);

  const [monthlyPay,   setMonthlyPay]   = useState(3200);
  const [monthlyHours, setMonthlyHours] = useState(160);
  const [paydayDay,    setPaydayDay]    = useState(6);
  const hourlyRate = monthlyHours>0 ? monthlyPay/monthlyHours : 0;
  const nextPayday = getNextPayday(paydayDay);

  const [spendCats, setSpendCats] = useState(DEFAULT_SPEND_CATS);
  const [goals,     setGoals]     = useState([]);
  const [wishlist,  setWishlist]  = useState([]);
  const [spending,  setSpending]  = useState([]);
  const [recurring, setRecurring] = useState([]);
  const [budget,    setBudget]    = useState(DEFAULT_BUDGET);

  const [sheet,          setSheet]          = useState(null);
  const [settingsPage,   setSettingsPage]   = useState("general");
  const [expandedBucket, setExpandedBucket] = useState(null);
  const [quizItem,       setQuizItem]       = useState(null);
  const [quizAns,        setQuizAns]        = useState({});
  const [editGoal,       setEditGoal]       = useState(null);
  const [editSpend,      setEditSpend]      = useState(null);
  const [editRecurr,     setEditRecurr]     = useState(null);
  const [periodIdx,      setPeriodIdx]      = useState(0);
  const [confirmClear,   setConfirmClear]   = useState(false);
  const [newCatName,     setNewCatName]     = useState("");
  const [newCatBucket,   setNewCatBucket]   = useState(""); // NEW (v5): bucket chosen while creating a category
  const [hideChecklist,  setHideChecklist]  = useState(false); // NEW (v5): setup checklist dismissed
  const [purchaseWishId, setPurchaseWishId] = useState(null); // wishlist item being logged as purchased
  const [toast,          setToast]          = useState({visible:false,message:""});
  const [saveFailed,     setSaveFailed]     = useState([]);    // v6: items that could not be saved
  const [loadProblem,    setLoadProblem]    = useState(null);  // v6: {bad:[…]} or {blocked:true}
  const [lastBackup,     setLastBackup]     = useState(()=>{ const d=storageRead(K_BACKUP_AT); return isDate(d)?d:null; });
  const [restoreAsk,     setRestoreAsk]     = useState(null);  // v6: checked backup waiting for a yes
  const [restoreError,   setRestoreError]   = useState("");
  const [canUndo,        setCanUndo]        = useState(()=>storageRead(K_UNDO)!=null);
  const [,               setNow]            = useState(0);
  const fileRef  = useRef(null);
  const toastRef = useRef(null);

  // FIX #1: local-timezone "today" — toISOString() gave yesterday's date
  // between midnight and 03:00 in Tallinn
  const today = todayLocalISO();
  const freshSpend = useCallback(() => ({name:"",category:spendCats.includes("Groceries")?"Groceries":spendCats[0]||"Other",amount:"",date:todayLocalISO(),type:"Expense",goalId:""}), [today,spendCats]);
  const [draftSpend,  setDraftSpend]  = useState(freshSpend());
  const [draftWish,   setDraftWish]   = useState({name:"",price:"",category:"Clothing",daysWanted:""});
  const [draftGoal,   setDraftGoal]   = useState({name:"",target:"",current:""});
  const [draftRecurr, setDraftRecurr] = useState({name:"",category:"Groceries",amount:"",dayOfMonth:1});

  function showToast(msg) {
    setToast({visible:true,message:msg});
    clearTimeout(toastRef.current);
    toastRef.current = setTimeout(()=>setToast(t=>({...t,visible:false})),2600);
  }

  // ── Persistence ──
  function applyData(d) {
    if (d.pay       != null) setMonthlyPay(d.pay);
    if (d.hours     != null) setMonthlyHours(d.hours);
    if (d.paydayday != null) setPaydayDay(d.paydayday);
    if (d.spendcats != null) setSpendCats(d.spendcats);
    if (d.goals     != null) setGoals(d.goals);
    if (d.wishlist  != null) setWishlist(d.wishlist);
    if (d.spending  != null) setSpending(migrateSpending(d.spending));
    if (d.recurring != null) setRecurring(d.recurring);
    if (d.budget    != null) setBudget(migrateBudget(d.budget));
  }
  useEffect(()=>{
    const {data, bad, blocked} = readAll();
    // Unreadable data: stop here. Nothing is saved until you decide.
    if (blocked || bad.length) { setLoadProblem({bad, blocked}); return; }
    applyData(data);
    if (storageRead(K_CHECKLIST)) setHideChecklist(true);
    setReady(true);
    // Ask the browser not to clear this data when space runs low
    try { navigator.storage?.persist?.().catch(()=>{}); } catch {}
  },[]);

  // A home screen app can stay open for days. Refresh dates when it comes back.
  useEffect(()=>{
    const wake = () => { if (!document.hidden) setNow(n=>n+1); };
    document.addEventListener("visibilitychange", wake);
    return () => document.removeEventListener("visibilitychange", wake);
  },[]);

  function persist(name, value) {
    if (!ready) return;
    const ok = storageSet(KEYS[name], value);
    setSaveFailed(f => ok ? (f.includes(name)?f.filter(x=>x!==name):f) : (f.includes(name)?f:[...f,name]));
    if (!ok) setToast({visible:false,message:""}); // never leave "Saved ✓" up after a failure
  }
  useEffect(()=>persist("pay",       monthlyPay),   [monthlyPay,  ready]);
  useEffect(()=>persist("hours",     monthlyHours), [monthlyHours,ready]);
  useEffect(()=>persist("paydayday", paydayDay),    [paydayDay,   ready]);
  useEffect(()=>persist("spendcats", spendCats),    [spendCats,   ready]);
  useEffect(()=>persist("goals",     goals),        [goals,       ready]);
  useEffect(()=>persist("wishlist",  wishlist),     [wishlist,    ready]);
  useEffect(()=>persist("spending",  spending),     [spending,    ready]);
  useEffect(()=>persist("recurring", recurring),    [recurring,   ready]);
  useEffect(()=>persist("budget",    budget),       [budget,      ready]);

  // ── Backup & restore ──
  const allData = () => ({pay:monthlyPay,hours:monthlyHours,paydayday:paydayDay,spendcats:spendCats,
                          goals,wishlist,spending,recurring,budget});
  async function backUp() {
    const file = {app:"me-first",format:1,date:todayLocalISO(),data:allData()};
    const result = await sendFile(`me-first-backup-${file.date}.json`, JSON.stringify(file,null,2));
    if (result==="saved") {
      storageSet(K_BACKUP_AT, file.date); setLastBackup(file.date);
      showToast("Backup created ✓");
    } else showToast(result==="cancelled" ? "Backup cancelled" : "Backup failed — nothing was saved");
  }
  async function pickBackup(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    setRestoreAsk(null); setRestoreError("");
    let text; try { text = await f.text(); } catch { setRestoreError("This file couldn't be opened."); return; }
    const {backup, error} = parseBackup(text);
    if (error) setRestoreError(error); else setRestoreAsk(backup);
  }
  function doRestore() {
    // Keep what is here now, so a restore can be undone
    const before = loadProblem ? null : {app:"me-first",format:1,date:todayLocalISO(),data:allData()};
    const kept = loadProblem ? storageSet(K_DAMAGED, readRaw()) : storageSet(K_UNDO, before);
    if (!kept) { setRestoreError("There isn't room to keep a copy of your current data, so nothing was changed."); return; }
    applyData(restoreAsk.data);
    if (before) setCanUndo(true);
    setRestoreAsk(null); setLoadProblem(null); setReady(true); setPeriodIdx(0); setSheet(null);
    showToast("Backup restored ✓");
  }
  function undoRestore() {
    const {backup} = parseBackup(JSON.stringify(storageRead(K_UNDO)));
    if (!backup) { showToast("Couldn't undo — your data is unchanged"); return; }
    applyData(backup.data); storageDelete(K_UNDO); setCanUndo(false); setPeriodIdx(0); setSheet(null);
    showToast("Restore undone ✓");
  }
  function continueWithReadable() {
    if (!storageSet(K_DAMAGED, readRaw())) { setRestoreError("Couldn't keep a copy of the damaged data, so nothing was changed. Save it as a file first."); return; }
    applyData(readAll().data); setLoadProblem(null); setReady(true);
  }

  // ── Computed ──
  const hasData = spending.length+goals.length+wishlist.length+recurring.length > 0;
  const payday      = localDate(nextPayday);
  const todayMidnight = new Date(); todayMidnight.setHours(0,0,0,0);
  // FIX #13 (minor): round, not ceil — ceil was off by one across DST changes
  const daysLeft    = Math.max(Math.round((payday - todayMidnight) / 86400000), 0);

  // FIX #2: periods anchored payday→payday, half-open
  const periods     = getPayPeriods(spending, paydayDay);
  // Home / reality check / budget ALWAYS use the current period —
  // browsing an old period on the Spending tab no longer changes them
  const nowPeriod   = periods[0] || {items:spending, label:"current period"};
  const curPeriod   = periods[periodIdx] || nowPeriod;

  const daysSinceBackup = lastBackup ? Math.max(0,Math.round((todayMidnight - localDate(lastBackup))/86400000)) : null;
  const backupText = daysSinceBackup===null ? "never" : daysSinceBackup===0 ? "today" : daysSinceBackup===1 ? "yesterday" : `${daysSinceBackup} days ago`;

  const sumExpenses = items => sumAmt(items.filter(s=>s.type==="Expense"||!s.type));
  const sumOutflow  = items => sumAmt(items); // expenses + transfers + investments

  const recurringTotal = sumAmt(recurring);
  const freeToSpend = round2(monthlyPay - recurringTotal);

  // FIX #8: transfers & investments now reduce "left to spend" — money moved
  // to savings is money you no longer have available. Pay yourself first.
  const nowOutflow  = sumOutflow(nowPeriod.items);
  const nowSaved    = sumAmt(nowPeriod.items.filter(s=>s.type==="Transfer to Savings"||s.type==="Investment"));
  const remaining   = round2(freeToSpend - nowOutflow);

  // Spending tab (browsable periods)
  const periodExpenseItems = curPeriod.items.filter(s=>s.type==="Expense"||!s.type);
  const periodSpend   = sumExpenses(curPeriod.items);
  const periodOutflow = sumOutflow(curPeriod.items);
  const periodSaved   = round2(periodOutflow - periodSpend);
  const spentByCat    = periodExpenseItems.reduce((acc,s)=>{acc[s.category]=(acc[s.category]||0)+s.amount;return acc;},{});
  const maxCat        = Math.max(...Object.values(spentByCat),1);

  // Home tab (always current period)
  const nowExpenseItems = nowPeriod.items.filter(s=>s.type==="Expense"||!s.type);
  const nowSpend        = sumExpenses(nowPeriod.items);
  const nowSpentByCat   = nowExpenseItems.reduce((acc,s)=>{acc[s.category]=(acc[s.category]||0)+s.amount;return acc;},{});
  const nowMaxCat       = Math.max(...Object.values(nowSpentByCat),1);

  // ── Goal helpers (FIX #3) ──
  function applyGoalDelta(goalId, delta) {
    if (!goalId) return;
    setGoals(g=>g.map(x=>x.id===parseInt(goalId)?{...x,current:Math.max(0, round2(x.current+delta))}:x));
  }

  // FIX #3: single delete path that REVERSES goal contributions —
  // deleting a €200 transfer now removes €200 from the goal too
  function deleteSpendById(id) {
    const tx = spending.find(x=>x.id===id);
    if (tx && (tx.type==="Transfer to Savings"||tx.type==="Investment") && tx.goalId) {
      applyGoalDelta(tx.goalId, -tx.amount);
    }
    setSpending(s=>s.filter(x=>x.id!==id));
  }

  // ── Financial Actions ──
  function addSpend() {
    const amt = round2(draftSpend.amount);
    if (!amt || amt <= 0) { showToast("Enter an amount above zero"); return; }
    if (!isDate(draftSpend.date)) { showToast("Choose a date"); return; } // v6: no date = hidden everywhere
    // FIX (v3): transfers/investments carry their own label — never the
    // leftover Expense default ("Groceries")
    const category = draftSpend.type==="Transfer to Savings" ? "Savings"
                   : draftSpend.type==="Investment" ? "Investments"
                   : draftSpend.category;
    const name = draftSpend.name.trim() || category;
    const entry = {id:Date.now(),...draftSpend,name,category,amount:amt};
    setSpending(s=>[...s,entry]);
    if ((entry.type==="Transfer to Savings"||entry.type==="Investment") && entry.goalId) {
      applyGoalDelta(entry.goalId, entry.amount);
    }
    setDraftSpend(freshSpend());
    // NEW (v3): if this came from the wishlist "I bought it" button,
    // remove the item from the wishlist
    if (purchaseWishId != null) {
      setWishlist(w=>w.filter(x=>x.id!==purchaseWishId));
      setPurchaseWishId(null);
      setSheet(null); showToast("Purchased ✓ — off the wishlist");
    } else {
      setSheet(null);
      const later = nowPeriod.end && localDate(entry.date) >= nowPeriod.end;
      showToast(later ? `Saved ✓ Counts from ${nowPeriod.end.toLocaleDateString("en-GB",{day:"numeric",month:"short"})}` : "Saved ✓");
    }
  }
  // v6: always start with today's date — an app left open since Monday used to
  // date Wednesday's coffee as Monday
  function openAddSpend() { setDraftSpend(freshSpend()); setPurchaseWishId(null); setSheet("addSpend"); }

  // FIX #3 + #5: editing a transfer adjusts the goal by the difference,
  // and edited amounts are validated as positive
  function saveSpend() {
    const amt = round2(editSpend.amount);
    if (!amt || amt <= 0) { showToast("Amount must be above zero"); return; }
    if (!isDate(editSpend.date)) { showToast("Choose a date"); return; }
    const orig = spending.find(x=>x.id===editSpend.id);
    const updated = {...editSpend, amount:amt};
    if (orig && (orig.type==="Transfer to Savings"||orig.type==="Investment") && orig.goalId) {
      applyGoalDelta(orig.goalId, amt - orig.amount);
    }
    setSpending(s=>s.map(x=>x.id===updated.id?updated:x));
    setEditSpend(null); setSheet(null); showToast("Updated ✓");
  }

  function addWish() {
    const price = round2(draftWish.price);
    if (!draftWish.name || !price || price <= 0) { showToast("Add a name and price above zero"); return; }
    // NEW (v5): "how long have you wanted this?" captured at creation —
    // the first verdict is meaningful instead of always "Impulse buy"
    const daysWanted = Math.max(0, Math.round(parseFloat(draftWish.daysWanted)||0));
    setWishlist(w=>[...w,{id:Date.now(),...draftWish,price,daysWanted,quizScore:null,savedAnswers:{}}]);
    setDraftWish({name:"",price:"",category:spendCats.includes("Clothing")?"Clothing":spendCats[0]||"Other",daysWanted:""}); setSheet(null); showToast("Added to wishlist ✓");
  }

  // FIX #5: goals validated — target must be positive, starting amount non-negative
  function addGoal() {
    const target = round2(draftGoal.target);
    const current = round2(draftGoal.current);
    if (!draftGoal.name || !target || target <= 0) { showToast("Add a name and target above zero"); return; }
    if (current < 0) { showToast("Saved amount can't be negative"); return; }
    setGoals(g=>[...g,{id:Date.now(),name:draftGoal.name,target,current}]);
    setDraftGoal({name:"",target:"",current:""}); setSheet(null); showToast("Goal created ✓");
  }
  function saveGoal() {
    const target = round2(editGoal.target);
    const current = round2(editGoal.current);
    if (!editGoal.name || !target || target <= 0 || isNaN(current) || current < 0) {
      showToast("Check the name and amounts"); return;
    }
    setGoals(g=>g.map(x=>x.id===editGoal.id?{...editGoal,target,current}:x));
    setEditGoal(null); setSheet(null); showToast("Goal updated ✓");
  }
  function deleteGoal() { setGoals(g=>g.filter(x=>x.id!==editGoal.id)); setEditGoal(null); setSheet(null); showToast("Goal deleted"); }

  // FIX #5: recurring amounts validated as positive — a negative recurring
  // expense used to silently INCREASE free-to-spend
  function addRecurring() {
    const amt = round2(draftRecurr.amount);
    if (!draftRecurr.name || !amt || amt <= 0) { showToast("Add a name and amount above zero"); return; }
    setRecurring(r=>[...r,{id:Date.now(),...draftRecurr,amount:amt}]);
    setDraftRecurr({name:"",category:spendCats[0]||"Other",amount:"",dayOfMonth:1});
    setSettingsPage("spending"); setSheet("settings"); showToast("Recurring added ✓");
  }
  function saveRecurring() {
    const amt = round2(editRecurr.amount);
    if (!editRecurr.name || !amt || amt <= 0) { showToast("Amount must be above zero"); return; }
    setRecurring(r=>r.map(x=>x.id===editRecurr.id?{...editRecurr,amount:amt}:x));
    setEditRecurr(null); setSettingsPage("spending"); setSheet("settings"); showToast("Updated ✓");
  }
  function deleteRecurring() { setRecurring(r=>r.filter(x=>x.id!==editRecurr.id)); setEditRecurr(null); setSettingsPage("spending"); setSheet("settings"); showToast("Deleted"); }

  function addSpendCat() {
    const name = newCatName.trim();
    if (!name||spendCats.includes(name)) return;
    setSpendCats(c=>[...c,name]);
    // NEW (v5): bucket assignment happens at creation — no more invisible
    // "unassigned" categories
    if (newCatBucket) {
      setBudget(bg=>bg.map(b=>String(b.id)===newCatBucket?{...b,cats:[...(b.cats||[]),name]}:b));
    }
    showToast(newCatBucket?"Category added ✓":"Category added — no bucket yet");
    setNewCatName(""); setNewCatBucket("");
  }

  // FIX #6: deleting a category that's in use is blocked (would leave ghost
  // categories on transactions/recurring); unused ones are also cleaned out
  // of budget bucket assignments
  function removeSpendCat(cat) {
    const usedBy = [];
    if (spending.some(s=>s.category===cat))  usedBy.push("transactions");
    if (recurring.some(r=>r.category===cat)) usedBy.push("recurring bills");
    if (wishlist.some(w=>w.category===cat))  usedBy.push("wishlist items");
    if (usedBy.length) { showToast(`"${cat}" is used by ${usedBy.join(" & ")}`); return; }
    setSpendCats(c=>c.filter(x=>x!==cat));
    setBudget(bg=>bg.map(b=>({...b,cats:(b.cats||[]).filter(c=>c!==cat)})));
    showToast("Category removed");
  }

  function submitQuiz() {
    let score=5;
    QUIZ_Q.forEach((q,i)=>{ if(quizAns[i]==="yes") score+=q.w; });
    const norm=Math.max(0,Math.min(score,10));
    setWishlist(w=>w.map(x=>x.id===quizItem.id?{...x,quizScore:norm,savedAnswers:quizAns}:x));
    setQuizItem(null); setQuizAns({});
  }

  function clearAllData() {
    setGoals([]); setWishlist([]); setSpending([]); setRecurring([]);
    setBudget(DEFAULT_BUDGET); setSpendCats(DEFAULT_SPEND_CATS);
    setMonthlyPay(0); setMonthlyHours(160); setPaydayDay(6);
    setEditGoal(null); setEditSpend(null); setEditRecurr(null);
    setQuizItem(null); setQuizAns({});
    setPeriodIdx(0); setExpandedBucket(null);
    setHideChecklist(false); setNewCatBucket(""); setPurchaseWishId(null); // NEW (v5)
    ["mf:goals","mf:wishlist","mf:spending","mf:recurring","mf:budget",
     "mf:pay","mf:hours","mf:paydayday","mf:spendcats",K_CHECKLIST,K_BACKUP_AT,K_UNDO,K_DAMAGED].forEach(k=>storageDelete(k));
    setLastBackup(null); setCanUndo(false);
    setConfirmClear(false); setSheet(null);
  }

  const restoreUI = (
    <>
      <input ref={fileRef} type="file" accept=".json,application/json" onChange={pickBackup} style={{display:"none"}} aria-label="Backup file"/>
      {restoreError && <div role="alert" style={{background:"#fff0ee",borderRadius:10,padding:"10px 14px",fontFamily:T.sans,fontSize:13,color:"#8f4a3b",lineHeight:1.5}}>{restoreError}</div>}
      {restoreAsk && (
        <div style={{background:T.paper,borderRadius:12,padding:16,display:"grid",gap:10}}>
          <div style={{fontFamily:T.sans,fontSize:13,color:T.ink,lineHeight:1.5}}>
            <strong>Backup from {isDate(restoreAsk.date)?localDate(restoreAsk.date).toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric"}):"unknown date"}</strong><br/>
            {restoreAsk.data.spending.length} transactions · {restoreAsk.data.goals.length} goals · {restoreAsk.data.wishlist.length} wishlist items · {restoreAsk.data.recurring.length} bills<br/>
            This replaces everything in the app now.
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
            <Btn variant="outline" onClick={()=>setRestoreAsk(null)}>Cancel</Btn>
            <Btn variant="primary" onClick={doRestore}>Restore</Btn>
          </div>
        </div>
      )}
    </>
  );

  // v6: something stored can't be read — stop, explain, overwrite nothing
  if (loadProblem) return (
    <div style={{minHeight:"100dvh",background:T.cream,color:T.ink,padding:"72px 20px 40px"}}>
      <div style={{maxWidth:440,margin:"0 auto",display:"grid",gap:14}}>
        <h2 style={{fontFamily:T.serif,fontStyle:"italic",fontWeight:300,fontSize:28,margin:0}}>
          {loadProblem.blocked ? "This browser is blocking storage" : "Some of your data can't be read"}
        </h2>
        <div style={{fontFamily:T.sans,fontSize:14,lineHeight:1.6}}>
          {loadProblem.blocked
            ? "The app can't save anything here. Turn off private browsing, or open the app from your home screen icon."
            : `The problem is in: ${loadProblem.bad.join(", ")}. Nothing has been changed or deleted.`}
        </div>
        {!loadProblem.blocked && <>
          <Btn variant="primary" onClick={()=>fileRef.current.click()}>Restore from a backup</Btn>
          <Btn variant="outline" onClick={()=>sendFile(`me-first-damaged-${todayLocalISO()}.json`, JSON.stringify(readRaw(),null,2))}>Save the damaged data as a file</Btn>
          <Btn variant="outline" onClick={continueWithReadable}>Continue without the damaged part</Btn>
          {restoreUI}
        </>}
      </div>
    </div>
  );

  if (!ready) return (
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100dvh",fontFamily:T.serif,fontSize:22,fontStyle:"italic",color:T.inkLight,background:T.cream}}>
      loading your world…
    </div>
  );

  const TABS = [
    {id:"spending",label:"Spending",icon:"spending"},
    {id:"budget",  label:"Budget",  icon:"budget"  },
    {id:"home",    label:"Home",    icon:"home"     },
    {id:"savings", label:"Savings", icon:"savings"  },
    {id:"wishlist",label:"Wishlist",icon:"wishlist" },
  ];

  return (
    <div style={{fontFamily:T.serif,background:T.cream,minHeight:"100dvh",paddingBottom:72,color:T.ink}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;1,300;1,400&family=DM+Sans:wght@300;400;500&display=swap');
        body{margin:0;background:#faf6f0;}
        *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
        ::-webkit-scrollbar{display:none;}
        input[type=number]::-webkit-outer-spin-button,input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;}
        button:active{opacity:0.75;}
      `}</style>

      {/* Header */}
      <div style={{background:T.ink,color:T.cream,padding:"44px 20px 14px",position:"sticky",top:0,zIndex:100}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",maxWidth:480,margin:"0 auto"}}>
          <div>
            <div style={{fontSize:22,fontWeight:300,fontStyle:"italic",letterSpacing:1}}>me, first.</div>
            <div style={{fontFamily:T.sans,fontSize:9,letterSpacing:3,opacity:0.45,textTransform:"uppercase"}}>your money, your rules</div>
          </div>
          <button onClick={()=>setSheet("settings")} style={{background:"none",border:`1px solid rgba(255,255,255,0.2)`,borderRadius:10,width:38,height:38,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>
            <Icon name="settings" size={18} color={T.cream} strokeWidth={1.3}/>
          </button>
        </div>
      </div>

      <div style={{padding:"20px 16px",maxWidth:480,margin:"0 auto"}}>

        {/* v6: stays up until saving works again */}
        {saveFailed.length>0 && (
          <div role="alert" style={{background:"#fff0ee",border:"1.5px solid #8f4a3b",borderRadius:14,padding:16,marginBottom:12,display:"grid",gap:10}}>
            <div style={{fontFamily:T.sans,fontSize:14,lineHeight:1.5,color:"#8f4a3b"}}>
              <strong>Your latest changes are not saved.</strong> The phone's storage may be full or blocked. Back up now, before you close the app.
            </div>
            <Btn variant="primary" onClick={backUp}>Back up now</Btn>
          </div>
        )}

        {/* ════ HOME ════ */}
        {tab==="home" && (
          <div style={{display:"grid",gap:12}}>
            {/* NEW (v5): persistent setup checklist — derived purely from
                existing state, shows until every step is done or dismissed */}
            {(()=>{
              const steps = [
                {done: monthlyPay>0,      label:"Add your income & payday in ⚙ Settings"},
                {done: goals.length>0,    label:"Create a savings goal"},
                {done: spending.length>0, label:"Log your first expense"},
                {done: recurring.length>0,label:"Add a recurring bill (rent, livery…)"},
              ];
              if (hideChecklist || steps.every(s=>s.done)) return null;
              return (
                <Card style={{background:T.cream}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                    <div style={{fontFamily:T.serif,fontStyle:"italic",fontSize:18,color:T.ink}}>Getting set up 🌿</div>
                    <button onClick={()=>{setHideChecklist(true);storageSet(K_CHECKLIST,true);}} style={{background:"none",border:"none",cursor:"pointer",padding:4,opacity:0.4}}>
                      <Icon name="close" size={16} color={T.ink}/>
                    </button>
                  </div>
                  {steps.map((s,i)=>(
                    <div key={i} style={{fontFamily:T.sans,fontSize:13,color:s.done?T.sage:T.inkLight,marginTop:6,display:"flex",gap:8,alignItems:"center"}}>
                      <span>{s.done?"✅":"⬜"}</span>
                      <span style={{textDecoration:s.done?"line-through":"none",opacity:s.done?0.7:1}}>{s.label}</span>
                    </div>
                  ))}
                </Card>
              );
            })()}

            {/* v6: weekly backup reminder */}
            {hasData && saveFailed.length===0 && (daysSinceBackup===null || daysSinceBackup>=7) && (
              <Card style={{background:T.paper,padding:"12px 16px",display:"flex",alignItems:"center",gap:12}}>
                <div style={{fontFamily:T.sans,fontSize:13,lineHeight:1.4,flex:1}}>
                  <strong style={{fontWeight:500}}>Time to back up</strong><br/>Last backup: {backupText}
                </div>
                <Btn variant="primary" style={{padding:"10px 16px"}} onClick={backUp}>Back up</Btn>
              </Card>
            )}

            <Card style={{background:T.ink,color:T.cream}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
                <div>
                  <Label style={{color:"rgba(250,246,240,0.4)"}}>Next payday</Label>
                  <div style={{fontSize:52,fontWeight:300,lineHeight:1,fontFamily:T.serif}}>{daysLeft}</div>
                  <div style={{fontStyle:"italic",fontSize:16,opacity:0.55,marginTop:2}}>days to go</div>
                </div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontFamily:T.sans,fontSize:12,opacity:0.4}}>{payday.toLocaleDateString("en-GB",{day:"numeric",month:"long"})}</div>
                  <div style={{marginTop:6,fontFamily:T.sans,fontSize:13}}>
                    <span style={{opacity:0.45}}>left to spend </span>
                    <span style={{color:remaining>=0?"#a8d4a0":"#d4a0a0",fontWeight:500}}>{fmt(remaining)}</span>
                  </div>
                  {nowSaved>0 && (
                    <div style={{marginTop:3,fontFamily:T.sans,fontSize:11,opacity:0.45}}>
                      incl. <span style={{color:"#a8d4a0"}}>{fmt(nowSaved)}</span> set aside 🌿
                    </div>
                  )}
                  <div style={{marginTop:4,fontFamily:T.sans,fontSize:11,opacity:0.35}}>
                    if you save €{SAVE_RATE}/day<br/>
                    <span style={{color:"#a8d4a0"}}>+{fmt(SAVE_RATE*daysLeft)} by payday</span>
                  </div>
                </div>
              </div>
            </Card>

            {recurring.length>0 && (
              <>
                <div style={{fontStyle:"italic",fontSize:18,marginTop:4}}>Recurring this month</div>
                <Card style={{background:T.paper,padding:"12px 16px"}}>
                  {recurring.map(r=>(
                    <div key={r.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8,fontFamily:T.sans,fontSize:13}}>
                      <div style={{display:"flex",gap:8,alignItems:"center"}}>
                        <Icon name="repeat" size={14} color={T.clay}/>
                        <span>{r.name}</span>
                        <span style={{fontSize:11,color:T.inkLight}}>day {r.dayOfMonth}</span>
                      </div>
                      <span style={{fontWeight:500,color:T.clay}}>{fmt(r.amount)}</span>
                    </div>
                  ))}
                  <div style={{borderTop:`1px solid ${T.border}`,paddingTop:8,marginTop:4,display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:13}}>
                    <span style={{color:T.inkLight}}>Total recurring</span>
                    <span style={{fontWeight:600,color:T.clay}}>{fmt(recurringTotal)}</span>
                  </div>
                </Card>
              </>
            )}

            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:4}}>
              <div style={{fontStyle:"italic",fontSize:18}}>This Period</div>
              <span style={{fontFamily:T.sans,fontSize:18,fontWeight:500,color:T.clay}}>{fmt(nowSpend)}</span>
            </div>
            <Card>
              {Object.entries(nowSpentByCat).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([cat,amt])=>(
                <div key={cat} style={{marginBottom:12}}>
                  <div style={{display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:13,marginBottom:5}}>
                    <span style={{color:getCatColor(cat,budget),fontWeight:500}}>{cat}</span><span style={{fontWeight:500}}>{fmt(amt)}</span>
                  </div>
                  <Bar pct={amt/nowMaxCat*100} color={getCatColor(cat,budget)}/>
                </div>
              ))}
              <Btn variant="outline" style={{width:"100%",marginTop:6}} onClick={()=>setTab("spending")}>View full spending log</Btn>
            </Card>

            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:4}}>
              <div style={{fontStyle:"italic",fontSize:18}}>Savings</div>
              <button onClick={()=>setTab("savings")} style={{background:"none",border:"none",cursor:"pointer",fontFamily:T.sans,fontSize:12,color:T.inkLight}}>See all</button>
            </div>
            {goals.slice(0,2).map(g=>{
              const pct=Math.min(g.current/g.target*100,100);
              return (
                <Card key={g.id}>
                  <div style={{display:"flex",justifyContent:"space-between",marginBottom:8}}>
                    <div style={{fontStyle:"italic",fontSize:16}}>{g.name}</div>
                    <div style={{fontFamily:T.sans,fontSize:12,color:T.sage,fontWeight:500}}>{Math.round(pct)}%</div>
                  </div>
                  <Bar pct={pct} color={T.sage} style={{marginBottom:6}}/>
                  <div style={{display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:12}}>
                    <span style={{color:T.sage,fontWeight:500}}>{fmt(g.current)}</span>
                    <span style={{color:T.inkLight}}>{fmt(g.target)}</span>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        {/* ════ SPENDING ════ */}
        {tab==="spending" && (
          <div style={{display:"grid",gap:12}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <h2 style={{fontStyle:"italic",fontWeight:300,fontSize:26}}>Spending</h2>
              <Btn variant="primary" icon="plus" onClick={openAddSpend}>Add</Btn>
            </div>

            <Card style={{background:T.paper,padding:"12px 16px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:2}}>
                <button onClick={()=>setPeriodIdx(i=>Math.min(i+1,periods.length-1))} style={{background:"none",border:"none",cursor:"pointer",padding:6,opacity:periodIdx>=periods.length-1?0.3:1}}>
                  <Icon name="chevron" size={18} color={T.ink} strokeWidth={1.5} style={{transform:"rotate(180deg)"}}/>
                </button>
                <div style={{textAlign:"center"}}>
                  <div style={{fontFamily:T.sans,fontSize:12,color:T.inkLight}}>{curPeriod.label}</div>
                  <div style={{fontSize:24,fontWeight:300,fontStyle:"italic"}}>{fmt(periodSpend)}</div>
                  {periodSaved>0 && (
                    <div style={{fontFamily:T.sans,fontSize:11,color:T.sage}}>+ {fmt(periodSaved)} to savings &amp; investments</div>
                  )}
                </div>
                <button onClick={()=>setPeriodIdx(i=>Math.max(i-1,0))} style={{background:"none",border:"none",cursor:"pointer",padding:6,opacity:periodIdx<=0?0.3:1}}>
                  <Icon name="chevron" size={18} color={T.ink} strokeWidth={1.5}/>
                </button>
              </div>
              <Bar pct={freeToSpend>0?periodOutflow/freeToSpend*100:0} color={periodOutflow>freeToSpend?T.clay:T.sand} style={{marginTop:8}}/>
              <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,textAlign:"center",marginTop:5}}>
                {periodIdx===0
                  ? (remaining>=0?`${fmt(remaining)} free to spend · ${fmt(recurringTotal)} reserved for bills`:`${fmt(Math.abs(remaining))} over your free budget`)
                  : `${fmt(periodOutflow)} total out this period`}
              </div>
            </Card>

            {recurring.length>0 && (
              <Card style={{background:T.paper,padding:"14px 16px",borderLeft:`3px solid ${T.clay}`}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                  <div style={{display:"flex",gap:8,alignItems:"center"}}>
                    <Icon name="repeat" size={16} color={T.clay}/>
                    <Label style={{marginBottom:0,color:T.clay}}>Recurring this month</Label>
                  </div>
                  <button onClick={()=>{setSettingsPage("spending");setSheet("settings");}} style={{background:"none",border:"none",cursor:"pointer",fontFamily:T.sans,fontSize:11,color:T.inkLight}}>Manage</button>
                </div>
                {recurring.map(r=>(
                  <div key={r.id} style={{display:"flex",justifyContent:"space-between",marginBottom:8,fontFamily:T.sans,fontSize:13}}>
                    <span>{r.name} <span style={{fontSize:11,color:T.inkLight}}>· day {r.dayOfMonth}</span></span>
                    <span style={{fontWeight:500,color:T.clay}}>{fmt(r.amount)}</span>
                  </div>
                ))}
                <div style={{borderTop:`1px solid ${T.border}`,paddingTop:8,display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:13}}>
                  <span style={{color:T.inkLight}}>Monthly total</span>
                  <span style={{fontWeight:600,color:T.clay}}>{fmt(recurringTotal)}</span>
                </div>
              </Card>
            )}

            {recurring.length===0 && spending.length>0 && (
              <button onClick={()=>{setSettingsPage("spending");setSheet("settings");}} style={{background:"none",border:`1.5px dashed ${T.border}`,borderRadius:14,padding:"12px 16px",cursor:"pointer",display:"flex",gap:10,alignItems:"center",width:"100%",textAlign:"left"}}>
                <Icon name="repeat" size={16} color={T.inkLight}/>
                <span style={{fontFamily:T.sans,fontSize:13,color:T.inkLight,flex:1}}>Add recurring bills like rent or subscriptions</span>
                <Icon name="chevron" size={16} color={T.inkLight}/>
              </button>
            )}

            {Object.entries(spentByCat).length>0 && (
              <Card>
                <Label>By category</Label>
                {Object.entries(spentByCat).sort((a,b)=>b[1]-a[1]).map(([cat,amt])=>(
                  <div key={cat} style={{marginBottom:10}}>
                    <div style={{display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:13,marginBottom:4}}>
                      <span style={{color:getCatColor(cat,budget),fontWeight:500}}>{cat}</span><span style={{fontWeight:500}}>{fmt(amt)}</span>
                    </div>
                    <Bar pct={amt/maxCat*100} color={getCatColor(cat,budget)}/>
                  </div>
                ))}
              </Card>
            )}

            {curPeriod.items.length>0 && (
              <>
                <div style={{fontStyle:"italic",fontSize:16,opacity:0.6,marginTop:4}}>Transactions</div>
                {[...curPeriod.items].sort((a,b)=>localDate(b.date)-localDate(a.date)).map((s,idx)=>{
                  // FIX (v3): transfers/investments get their own color, not the old category's
                  const catColor = s.type==="Transfer to Savings" ? T.sage
                                 : s.type==="Investment" ? T.teal
                                 : getCatColor(s.category, budget);
                  return (
                  <SwipeableRow key={s.id} hintOnMount={idx===0}
                    onEdit={()=>{setEditSpend({...s});setSheet("editSpend");}}
                    onDelete={()=>{deleteSpendById(s.id);showToast("Deleted");}}
                  >
                    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",background:T.white,padding:"12px 14px",boxShadow:`0 1px 8px rgba(70,49,38,0.06)`}}>
                      <div style={{display:"flex",gap:12,alignItems:"center",flex:1}}>
                        <div style={{background:catColor+"18",border:`1.5px solid ${catColor}30`,borderRadius:12,width:42,height:42,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                          <CatEmoji cat={s.category} size={20}/>
                        </div>
                        <div style={{flex:1,minWidth:0}}>
                          <div style={{fontFamily:T.sans,fontSize:14,fontWeight:500,marginBottom:2}}>{s.name||s.category}</div>
                          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                            <span style={{fontFamily:T.sans,fontSize:11,color:T.inkLight}}>
                              {localDate(s.date).toLocaleDateString("en-GB",{day:"numeric",month:"short"})}
                            </span>
                            <span style={{fontFamily:T.sans,fontSize:11,color:catColor,fontWeight:500}}>{s.category}</span>
                            {s.type&&s.type!=="Expense"&&<TypeBadge type={s.type}/>}
                          </div>
                        </div>
                      </div>
                      <div style={{fontFamily:T.sans,fontSize:15,fontWeight:500,color:s.type==="Transfer to Savings"?T.sage:s.type==="Investment"?T.teal:T.clay,flexShrink:0}}>{fmt(s.amount)}</div>
                    </div>
                  </SwipeableRow>
                  );
                })}
              </>
            )}

            {curPeriod.items.length===0 && spending.length===0 && (
              <EmptyState emoji="💸" title="No expenses yet"
                subtitle={"Log your first expense to start tracking.\nEven a coffee counts."}
                action="Log first expense" onAction={openAddSpend}/>
            )}
            {curPeriod.items.length===0 && spending.length>0 && (
              <Card style={{textAlign:"center",padding:32}}>
                <div style={{fontStyle:"italic",fontSize:16,opacity:0.4,marginBottom:8}}>Nothing logged this period</div>
                <Btn variant="outline" style={{margin:"0 auto"}} icon="plus" onClick={openAddSpend}>Add expense</Btn>
              </Card>
            )}
          </div>
        )}

        {/* ════ SAVINGS ════ */}
        {tab==="savings" && (
          <div style={{display:"grid",gap:12}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <h2 style={{fontStyle:"italic",fontWeight:300,fontSize:26}}>Savings Goals</h2>
              <Btn variant="primary" icon="plus" onClick={()=>setSheet("addGoal")}>Add</Btn>
            </div>
            {goals.length>0 && (()=>{
              const totalSaved  = goals.reduce((a,g)=>a+g.current,0);
              const totalTarget = goals.reduce((a,g)=>a+g.target,0);
              const overallPct  = totalTarget>0?Math.min(totalSaved/totalTarget*100,100):0;
              return (
                <Card style={{background:T.ink,color:T.white}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",marginBottom:12}}>
                    <div>
                      <Label style={{color:"rgba(250,246,240,0.4)"}}>Total saved</Label>
                      <div style={{fontSize:28,fontWeight:300,fontStyle:"italic",color:T.sage}}>{fmt(totalSaved)}</div>
                    </div>
                    <div style={{textAlign:"right"}}>
                      <Label style={{color:"rgba(250,246,240,0.4)"}}>Target</Label>
                      <div style={{fontSize:18,fontWeight:300,fontStyle:"italic",opacity:0.5}}>{fmt(totalTarget)}</div>
                    </div>
                  </div>
                  <div style={{height:8,borderRadius:100,background:"rgba(255,255,255,0.12)",overflow:"hidden"}}>
                    <div style={{height:"100%",width:`${overallPct}%`,background:T.sage,borderRadius:100,transition:"width 0.8s ease"}}/>
                  </div>
                  <div style={{fontFamily:T.sans,fontSize:11,opacity:0.35,marginTop:6,textAlign:"right"}}>{Math.round(overallPct)}% of all goals</div>
                </Card>
              );
            })()}
            {goals.length===0 && (
              <EmptyState emoji="🌱" title="No goals yet"
                subtitle="What are you saving towards? A trip, an emergency fund, something you've been dreaming of?"
                action="Create first goal" onAction={()=>setSheet("addGoal")}/>
            )}
            {goals.map(g=>{
              const pct=Math.min(g.current/g.target*100,100);
              const daysTo=g.current>=g.target?0:Math.ceil((g.target-g.current)/SAVE_RATE);
              return (
                <Card key={g.id} onClick={()=>{setEditGoal({...g});setSheet("editGoal");}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:10}}>
                    <div style={{fontStyle:"italic",fontSize:20}}>{g.name}</div>
                    <Icon name="chevron" size={18} color={T.inkLight}/>
                  </div>
                  <Bar pct={pct} color={T.sage} style={{marginBottom:8}}/>
                  <div style={{display:"flex",justifyContent:"space-between",fontFamily:T.sans,fontSize:13}}>
                    <span style={{color:T.sage,fontWeight:500}}>{fmt(g.current)}</span>
                    <span style={{color:T.inkLight}}>{fmt(g.target)}</span>
                  </div>
                  <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,marginTop:5}}>
                    {daysTo===0?"🎉 Goal reached!":`~${daysTo} days at €${SAVE_RATE}/day`}
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        {/* ════ WISHLIST ════ */}
        {tab==="wishlist" && (
          <div style={{display:"grid",gap:12}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <h2 style={{fontStyle:"italic",fontWeight:300,fontSize:26}}>Wishlist</h2>
              <Btn variant="primary" icon="plus" onClick={()=>setSheet("addWish")}>Add</Btn>
            </div>
            {hourlyRate>0 && (
              <div style={{background:T.cream,borderRadius:10,padding:"10px 14px",display:"flex",gap:8,alignItems:"center",border:`1px solid ${T.border}`}}>
                <span style={{fontFamily:T.sans,fontSize:12,color:T.inkLight}}>Your time is worth</span>
                <span style={{fontFamily:T.sans,fontSize:14,fontWeight:600,color:T.ink}}>€{hourlyRate.toFixed(2)}/hr</span>
                <span style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,marginLeft:"auto"}}>{fmt(monthlyPay)} · {monthlyHours}h</span>
              </div>
            )}
            {wishlist.length===0 && (
              <EmptyState emoji="✨" title="Your wishlist is empty"
                subtitle="Add things you're tempted to buy. The impulse quiz will help you decide if it's worth it — or just a moment."
                action="Add first item" onAction={()=>setSheet("addWish")}/>
            )}
            {wishlist.map(item=>{
              const score = impulseScore(item.daysWanted, item.quizScore);
              const {text, color, bg} = impulseLabel(score);
              const hours = hourlyRate>0 ? (item.price/hourlyRate).toFixed(1) : "—";
              const steps = [15,35,55,75,90];
              const activeStep = steps.findIndex(s=>score<s);
              const filledSteps = activeStep===-1 ? 5 : activeStep;
              return (
                <Card key={item.id} style={{padding:"16px 16px"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:12}}>
                    <div style={{flex:1,minWidth:0,paddingRight:8}}>
                      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:4}}>
                        <CatEmoji cat={item.category} size={14}/>
                        <span style={{fontFamily:T.sans,fontSize:10,letterSpacing:1.5,textTransform:"uppercase",color:T.inkLight}}>{item.category}</span>
                      </div>
                      <div style={{fontStyle:"italic",fontSize:19,color:T.ink,lineHeight:1.2}}>{item.name}</div>
                    </div>
                    <button onClick={()=>setWishlist(w=>w.filter(x=>x.id!==item.id))} style={{background:"none",border:"none",cursor:"pointer",padding:4,opacity:0.25,flexShrink:0}}>
                      <Icon name="trash" size={15} color={T.ink}/>
                    </button>
                  </div>
                  <div style={{display:"flex",gap:0,marginBottom:14}}>
                    <div style={{flex:1,background:T.paper,borderRadius:"10px 0 0 10px",padding:"8px 12px"}}>
                      <div style={{fontFamily:T.sans,fontSize:10,color:T.inkLight,marginBottom:2}}>PRICE</div>
                      <div style={{fontFamily:T.sans,fontSize:16,fontWeight:600,color:T.ink}}>{fmt(item.price)}</div>
                    </div>
                    <div style={{flex:1,background:T.paper,borderRadius:"0 10px 10px 0",padding:"8px 12px",borderLeft:`1px solid ${T.border}`}}>
                      <div style={{fontFamily:T.sans,fontSize:10,color:T.inkLight,marginBottom:2}}>HOURS OF WORK</div>
                      <div style={{fontFamily:T.sans,fontSize:16,fontWeight:600,color:T.inkLight}}>{hours}h</div>
                    </div>
                  </div>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}}>
                    <Pill color={color} bg={bg}>{text}</Pill>
                    <div style={{display:"flex",gap:5,alignItems:"center"}}>
                      {[0,1,2,3,4].map(i=>(
                        <div key={i} style={{width:i<filledSteps?10:8,height:i<filledSteps?10:8,borderRadius:"50%",background:i<filledSteps?color:T.border,transition:"all 0.4s ease"}}/>
                      ))}
                    </div>
                  </div>
                  {/* NEW (v5): the verdict shows its work */}
                  <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,marginBottom:14}}>
                    {item.daysWanted>0?`waited ${item.daysWanted}d of 30`:"just added"} · {item.quizScore!=null?`quiz ${item.quizScore}/10`:"quiz not taken yet"}
                  </div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                    <Field label="Days wanted">
                      <NumInput value={item.daysWanted} onChange={v=>setWishlist(w=>w.map(x=>x.id===item.id?{...x,daysWanted:Math.max(0,Math.round(v))}:x))}/>
                    </Field>
                    <div style={{display:"flex",alignItems:"flex-end"}}>
                      <Btn variant={item.quizScore!=null?"outline":"primary"} style={{width:"100%",fontSize:13}} onClick={()=>{
                        setQuizItem(item);
                        setQuizAns(item.savedAnswers||{});
                      }}>
                        {item.quizScore!=null?"Retake quiz":"Take the quiz"}
                      </Btn>
                    </div>
                  </div>
                  {/* NEW (v3): mark as purchased → prefilled transaction sheet */}
                  <Btn variant="sand" style={{width:"100%",marginTop:10,fontSize:13}} onClick={()=>{
                    const cat = spendCats.includes(item.category) ? item.category
                              : spendCats.includes("Other") ? "Other" : spendCats[0]||"Other";
                    setDraftSpend({name:item.name,category:cat,amount:item.price,date:todayLocalISO(),type:"Expense",goalId:""});
                    setPurchaseWishId(item.id);
                    setSheet("addSpend");
                  }}>I bought it — log the purchase 🛍️</Btn>
                </Card>
              );
            })}
          </div>
        )}

        {/* ════ BUDGET ════ */}
        {tab==="budget" && (
          <div style={{display:"grid",gap:12}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <h2 style={{fontStyle:"italic",fontWeight:300,fontSize:26}}>Budget Plan</h2>
              <Btn variant="ghost" onClick={()=>{setSettingsPage("budget");setSheet("settings");}}>Edit %</Btn>
            </div>
            <Card style={{background:T.ink,color:T.white}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end"}}>
                <div>
                  <Label style={{color:"rgba(250,246,240,0.4)"}}>Monthly income</Label>
                  <div style={{fontSize:28,fontWeight:300,fontStyle:"italic"}}>{fmt(monthlyPay)}</div>
                </div>
                <div style={{textAlign:"right"}}>
                  {/* FIX (v3): live number — was showing the static plan, ignoring actual spending */}
                  <Label style={{color:"rgba(250,246,240,0.4)"}}>Left this period</Label>
                  <div style={{fontSize:28,fontWeight:300,fontStyle:"italic",color:remaining>=0?"#a8d4a0":"#d4a0a0"}}>{fmt(remaining)}</div>
                </div>
              </div>
              <div style={{fontFamily:T.sans,fontSize:10,opacity:0.3,marginTop:8}}>{nowPeriod.label} · {fmt(nowOutflow)} out of {fmt(freeToSpend)} free · {fmt(recurringTotal)} reserved for bills</div>
            </Card>

            {budget.map(b=>{
              // FIX #9 + #10: bucketActual counts transfers/investments for
              // savings/investment buckets, and includes recurring bills for
              // spending buckets. Budget tab always uses the CURRENT period.
              const bucketCats = b.cats || [];
              const ideal = monthlyPay * b.pct / 100;
              const actual = bucketActual(b, nowPeriod.items, recurring);
              const bucketRec = b.kind==="spending" ? recurring.filter(r=>bucketCats.includes(r.category)).reduce((a,x)=>a+x.amount,0) : 0;
              const over = actual > ideal;
              const pct = ideal > 0 ? Math.min(actual/ideal*100,100) : 0;
              const noCats = b.kind==="spending" && bucketCats.length === 0;
              return (
                <Card key={b.id||b.label} style={{padding:"14px 16px",borderLeft:`3px solid ${over?T.clay:b.color}`}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:10}}>
                    <div>
                      <div style={{fontStyle:"italic",fontSize:17,marginBottom:2}}>{b.label}</div>
                      <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight}}>{b.pct}% of income · {fmt(ideal)} budget</div>
                    </div>
                    <div style={{textAlign:"right"}}>
                      <div style={{fontFamily:T.sans,fontSize:18,fontWeight:500,color:over?T.clay:actual>0?T.sage:T.inkLight}}>{fmt(actual)}</div>
                      {over && <div style={{fontFamily:T.sans,fontSize:11,color:T.clay}}>+{fmt(actual-ideal)} over</div>}
                      {!over && actual>0 && <div style={{fontFamily:T.sans,fontSize:11,color:T.sage}}>{fmt(ideal-actual)} left</div>}
                      {actual===0 && <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,opacity:0.5}}>nothing yet</div>}
                    </div>
                  </div>
                  <div style={{height:6,borderRadius:100,background:T.paper,overflow:"hidden",marginBottom:6}}>
                    <div style={{height:"100%",width:`${pct}%`,background:over?T.clay:b.color,borderRadius:100,transition:"width 0.7s"}}/>
                  </div>
                  {b.kind==="savings" && (
                    <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight}}>Fills from "Transfer to Savings" transactions</div>
                  )}
                  {b.kind==="investment" && (
                    <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight}}>Fills from "Investment" transactions</div>
                  )}
                  {noCats && (
                    <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,opacity:0.6,fontStyle:"italic"}}>
                      No categories linked — tap "Edit %" to connect spending
                    </div>
                  )}
                  {b.kind==="spending" && !noCats && (
                    <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight}}>
                      {bucketCats.join(", ")}{bucketRec>0 && ` · incl. ${fmt(bucketRec)} recurring`}
                    </div>
                  )}
                </Card>
              );
            })}
            <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,textAlign:"center"}}>
              Total: {round2(budget.reduce((a,b)=>a+b.pct,0))}%
              {round2(budget.reduce((a,b)=>a+b.pct,0))!==100&&<span style={{color:T.clay}}> — should add up to 100%</span>}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Nav */}
      <div style={{position:"fixed",bottom:0,left:0,right:0,background:`rgba(250,246,240,0.96)`,backdropFilter:"blur(14px)",borderTop:`1px solid ${T.border}`,paddingBottom:20,paddingTop:8,zIndex:100}}>
        <div style={{display:"flex",justifyContent:"space-around",maxWidth:480,margin:"0 auto"}}>
          {TABS.map(t=>(
            <button key={t.id} onClick={()=>setTab(t.id)} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4,background:"none",border:"none",cursor:"pointer",padding:"4px 12px",color:tab===t.id?T.ink:T.border,transition:"color 0.18s"}}>
              <Icon name={t.icon} size={22} color={tab===t.id?T.ink:T.border} strokeWidth={tab===t.id?1.6:1.2}/>
              <div style={{fontFamily:T.sans,fontSize:9,fontWeight:tab===t.id?500:400,letterSpacing:0.8,textTransform:"uppercase"}}>{t.label}</div>
            </button>
          ))}
        </div>
      </div>

      {/* ══ Sheets ══ */}

      {/* Add Spend */}
      <Sheet open={sheet==="addSpend"} onClose={()=>{setSheet(null);setPurchaseWishId(null);}} title="Add transaction">
        <div style={{display:"grid",gap:14}}>
          {purchaseWishId!=null && (
            <div style={{background:T.sage+"18",borderRadius:10,padding:"10px 14px",fontFamily:T.sans,fontSize:12,color:T.inkLight}}>
              Logging a wishlist purchase — saving removes it from your wishlist. 🛍️
            </div>
          )}
          {draftSpend.type==="Expense" && parseFloat(draftSpend.amount)>0 && (()=>{
            const amt = parseFloat(draftSpend.amount)||0;
            const afterSpend = remaining - amt; // remaining is always CURRENT period
            const hoursEq = hourlyRate>0?(amt/hourlyRate).toFixed(1):"—";
            const isOver = afterSpend < 0;
            const bucketMatch = budget.find(b=>b.kind==="spending"&&(b.cats||[]).includes(draftSpend.category));
            const bucketIdeal = bucketMatch ? monthlyPay*bucketMatch.pct/100 : 0;
            const bucketNow = bucketMatch ? bucketActual(bucketMatch, nowPeriod.items, recurring) : 0;
            const bucketAfter = bucketIdeal - bucketNow - amt;
            const bucketOver = bucketAfter < 0;
            return (
              <div style={{background:isOver?"#fff0ee":T.paper,borderRadius:12,padding:"12px 14px",display:"grid",gap:8}}>
                <div style={{fontFamily:T.sans,fontSize:10,letterSpacing:2,textTransform:"uppercase",color:isOver?T.clay:T.inkLight}}>Reality check</div>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontFamily:T.sans,fontSize:13,color:T.inkLight}}>After this spend</span>
                  <span style={{fontFamily:T.sans,fontSize:15,fontWeight:600,color:isOver?T.clay:T.sage}}>
                    {isOver?"–":""}{fmt(Math.abs(afterSpend))} {isOver?"over budget":"left this period"}
                  </span>
                </div>
                {hourlyRate>0 && (
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontFamily:T.sans,fontSize:13,color:T.inkLight}}>That's</span>
                    <span style={{fontFamily:T.sans,fontSize:13,color:T.ink,fontWeight:500}}>{hoursEq}h of your work</span>
                  </div>
                )}
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontFamily:T.sans,fontSize:13,color:T.inkLight}}>Days to payday</span>
                  <span style={{fontFamily:T.sans,fontSize:13,color:T.ink,fontWeight:500}}>{daysLeft} days</span>
                </div>
                {bucketMatch && (
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontFamily:T.sans,fontSize:13,color:T.inkLight}}>{bucketMatch.label} bucket</span>
                    <span style={{fontFamily:T.sans,fontSize:13,fontWeight:500,color:bucketOver?T.clay:T.sage}}>
                      {bucketOver?`${fmt(Math.abs(bucketAfter))} over`:`${fmt(bucketAfter)} left`}
                    </span>
                  </div>
                )}
              </div>
            );
          })()}
          <Field label="Amount (€)">
            <NumInput value={draftSpend.amount||""} onChange={v=>setDraftSpend(d=>({...d,amount:v}))} placeholder="0"/>
          </Field>
          <Field label="Type">
            {/* FIX (v3): switching type also swaps the category — no more "Groceries" ghost on transfers */}
            <Sel value={draftSpend.type} onChange={e=>{
              const type = e.target.value;
              setDraftSpend(d=>({...d,type,goalId:"",
                category: type==="Transfer to Savings" ? "Savings"
                        : type==="Investment" ? "Investments"
                        : (spendCats.includes(d.category) ? d.category : spendCats[0]||"Other")}));
            }}>
              {TRANSACTION_TYPES.map(t=><option key={t}>{t}</option>)}
            </Sel>
          </Field>
          {/* FIX (v5): goal is OPTIONAL — general savings/investing without a
              named goal is normal; the Savings/Investments buckets fill from
              transaction type regardless */}
          {(draftSpend.type==="Transfer to Savings"||draftSpend.type==="Investment") && goals.length>0 && (
            <Field label="Which goal? (optional)">
              <Sel value={draftSpend.goalId} onChange={e=>setDraftSpend(d=>({...d,goalId:e.target.value}))}>
                <option value="">No specific goal</option>
                {goals.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
              </Sel>
            </Field>
          )}
          <Field label="Name (optional)">
            <TextInput placeholder={draftSpend.category} value={draftSpend.name} onChange={e=>setDraftSpend(d=>({...d,name:e.target.value}))}/>
          </Field>
          {draftSpend.type==="Expense" && (
            <Field label="Category">
              <Sel value={draftSpend.category} onChange={e=>setDraftSpend(d=>({...d,category:e.target.value}))}>
                {spendCats.map(c=><option key={c}>{c}</option>)}
              </Sel>
            </Field>
          )}
          <Field label="Date">
            <TextInput type="date" value={draftSpend.date} onChange={e=>setDraftSpend(d=>({...d,date:e.target.value}))}/>
          </Field>
          <Btn variant="primary" style={{width:"100%"}} onClick={addSpend}>Save</Btn>
        </div>
      </Sheet>

      {/* Edit Spend */}
      <Sheet open={sheet==="editSpend"&&!!editSpend} onClose={()=>setSheet(null)} title="Edit transaction">
        {editSpend&&(
          <div style={{display:"grid",gap:14}}>
            {editSpend.type&&editSpend.type!=="Expense"&&(
              <div style={{background:T.sage+"18",borderRadius:10,padding:"10px 14px",fontFamily:T.sans,fontSize:12,color:T.inkLight}}>
                <TypeBadge type={editSpend.type}/> — changing the amount also adjusts the linked goal.
              </div>
            )}
            <Field label="Name">
              <TextInput value={editSpend.name||""} onChange={e=>setEditSpend({...editSpend,name:e.target.value})} placeholder={editSpend.category}/>
            </Field>
            {(!editSpend.type||editSpend.type==="Expense")&&(
              <Field label="Category">
                <Sel value={editSpend.category} onChange={e=>setEditSpend({...editSpend,category:e.target.value})}>
                  {spendCats.map(c=><option key={c}>{c}</option>)}
                </Sel>
              </Field>
            )}
            <Field label="Amount (€)"><NumInput value={editSpend.amount} onChange={v=>setEditSpend({...editSpend,amount:v})}/></Field>
            <Field label="Date"><TextInput type="date" value={editSpend.date} onChange={e=>setEditSpend({...editSpend,date:e.target.value})}/></Field>
            <Btn variant="primary" style={{width:"100%"}} onClick={saveSpend}>Save changes</Btn>
            <Btn variant="danger" style={{width:"100%"}} icon="trash" onClick={()=>{deleteSpendById(editSpend.id);setEditSpend(null);setSheet(null);showToast("Deleted");}}>Delete</Btn>
          </div>
        )}
      </Sheet>

      {/* Add Wish */}
      <Sheet open={sheet==="addWish"} onClose={()=>setSheet(null)} title="Add to wishlist">
        <div style={{display:"grid",gap:14}}>
          <Field label="Item name"><TextInput placeholder="e.g. Dyson Airwrap" value={draftWish.name} onChange={e=>setDraftWish({...draftWish,name:e.target.value})}/></Field>
          <Field label="Price (€)"><NumInput value={draftWish.price||""} onChange={v=>setDraftWish({...draftWish,price:v})} placeholder="0"/></Field>
          <Field label="How long have you wanted this? (days)">
            <NumInput value={draftWish.daysWanted||""} onChange={v=>setDraftWish({...draftWish,daysWanted:v})} placeholder="0"/>
          </Field>
          <Field label="Category">
            <Sel value={draftWish.category} onChange={e=>setDraftWish({...draftWish,category:e.target.value})}>
              {spendCats.map(c=><option key={c}>{c}</option>)}
            </Sel>
          </Field>
          <Btn variant="primary" style={{width:"100%"}} onClick={addWish}>Save</Btn>
        </div>
      </Sheet>

      {/* Add Goal */}
      <Sheet open={sheet==="addGoal"} onClose={()=>setSheet(null)} title="New savings goal">
        <div style={{display:"grid",gap:14}}>
          <Field label="Goal name"><TextInput placeholder="e.g. Dream holiday ✈️" value={draftGoal.name} onChange={e=>setDraftGoal({...draftGoal,name:e.target.value})}/></Field>
          <Field label="Target amount (€)"><NumInput value={draftGoal.target||""} onChange={v=>setDraftGoal({...draftGoal,target:v})} placeholder="0"/></Field>
          <Field label="Already saved (€)"><NumInput value={draftGoal.current||""} onChange={v=>setDraftGoal({...draftGoal,current:v})} placeholder="0"/></Field>
          <Btn variant="primary" style={{width:"100%"}} onClick={addGoal}>Save</Btn>
        </div>
      </Sheet>

      {/* Edit Goal */}
      <Sheet open={sheet==="editGoal"&&!!editGoal} onClose={()=>setSheet(null)} title={editGoal?.name}>
        {editGoal&&(
          <div style={{display:"grid",gap:14}}>
            <Field label="Goal name"><TextInput value={editGoal.name} onChange={e=>setEditGoal({...editGoal,name:e.target.value})}/></Field>
            <Field label="Target (€)"><NumInput value={editGoal.target} onChange={v=>setEditGoal({...editGoal,target:v})}/></Field>
            <Field label="Currently saved (€)"><NumInput value={editGoal.current} onChange={v=>setEditGoal({...editGoal,current:v})}/></Field>
            <Btn variant="primary" style={{width:"100%"}} onClick={saveGoal}>Save changes</Btn>
            <Btn variant="danger" style={{width:"100%"}} icon="trash" onClick={deleteGoal}>Delete goal</Btn>
          </div>
        )}
      </Sheet>

      {/* Settings */}
      <Sheet open={sheet==="settings"} onClose={()=>{setSheet(null);setConfirmClear(false);setSettingsPage("general");setRestoreAsk(null);setRestoreError("");}} title="Settings">
        <div style={{display:"flex",gap:4,background:T.paper,borderRadius:12,padding:4,marginBottom:20}}>
          {[["general","General"],["spending","Spending"],["budget","Budget"]].map(([id,label])=>(
            <button key={id} onClick={()=>setSettingsPage(id)} style={{flex:1,fontFamily:T.sans,fontSize:12,fontWeight:500,padding:"8px 4px",borderRadius:9,border:"none",cursor:"pointer",transition:"all 0.18s",
              background:settingsPage===id?T.cream:"transparent",
              color:settingsPage===id?T.ink:T.inkLight,
              boxShadow:settingsPage===id?"0 1px 4px rgba(70,49,38,0.12)":"none"}}>
              {label}
            </button>
          ))}
        </div>

        {settingsPage==="general" && (
          <div style={{display:"grid",gap:14}}>
            <Field label="Monthly income (€)"><NumInput value={monthlyPay} onChange={v=>setMonthlyPay(Math.max(0,v))}/></Field>
            <Field label="Monthly working hours"><NumInput value={monthlyHours} onChange={v=>setMonthlyHours(Math.max(0,v))} placeholder="e.g. 160"/></Field>
            <div style={{background:T.clay+"22",borderRadius:10,padding:"10px 14px",fontFamily:T.sans,fontSize:13,color:T.clay,border:`1px solid ${T.clay}44`}}>
              Hourly rate: <strong>€{hourlyRate.toFixed(2)}</strong>
              <span style={{fontSize:11,opacity:0.7}}> (calculated automatically)</span>
            </div>
            <Field label="Payday — day of month">
              <NumInput value={paydayDay} min={1} onChange={v=>setPaydayDay(Math.min(28,Math.round(v)))} placeholder="e.g. 6"/>
            </Field>
            <div style={{background:T.paper,borderRadius:10,padding:"10px 14px",fontFamily:T.sans,fontSize:13,color:T.inkLight}}>
              Next payday: <strong style={{color:T.ink}}>{localDate(nextPayday).toLocaleDateString("en-GB",{weekday:"short",day:"numeric",month:"long"})}</strong>
              <div style={{fontSize:11,marginTop:3,opacity:0.7}}>Weekend → moved to previous Friday automatically</div>
            </div>
            <Btn variant="primary" style={{width:"100%",marginTop:4}} onClick={()=>{setSheet(null);setConfirmClear(false);setSettingsPage("general");}}>Done</Btn>
            <div style={{marginTop:8,paddingTop:16,borderTop:`1px solid ${T.border}`}}>
              <Label>Your data</Label>
              <div style={{display:"grid",gap:10,marginBottom:24}}>
                <div style={{fontFamily:T.sans,fontSize:13,lineHeight:1.5}}>
                  Everything is stored only on this device. Last backup: <strong>{backupText}</strong>
                </div>
                <Btn variant="primary" onClick={backUp}>Back up now</Btn>
                <Btn variant="outline" onClick={()=>{setRestoreError("");fileRef.current.click();}}>Restore from a backup</Btn>
                {restoreUI}
                {canUndo && !restoreAsk && <Btn variant="ghost" onClick={undoRestore}>Undo last restore</Btn>}
              </div>
              <Label>Danger zone</Label>
              {!confirmClear?(
                <Btn variant="danger" style={{width:"100%"}} icon="trash" onClick={()=>setConfirmClear(true)}>Clear all data</Btn>
              ):(
                <div style={{background:"#fff0ee",borderRadius:12,padding:16,display:"grid",gap:10}}>
                  <div style={{fontFamily:T.sans,fontSize:13,color:T.clay,lineHeight:1.5}}>
                    This permanently deletes everything in the app. Last backup: <strong>{backupText}</strong>.
                  </div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                    <Btn variant="outline" style={{width:"100%"}} onClick={()=>setConfirmClear(false)}>Cancel</Btn>
                    <Btn variant="danger" style={{width:"100%",background:T.clay,color:T.cream}} onClick={clearAllData}>Yes, clear</Btn>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {settingsPage==="spending" && (
          <div style={{display:"grid",gap:16}}>
            <div>
              <Label>Spending categories</Label>
              <div style={{display:"grid",gap:6,marginBottom:12}}>
                {spendCats.map(cat=>{
                  const bucket = budget.find(b=>(b.cats||[]).includes(cat));
                  const color = bucket ? bucket.color : T.border;
                  return (
                    <div key={cat} style={{display:"flex",alignItems:"center",gap:10,background:T.cream,borderRadius:10,padding:"8px 12px"}}>
                      <CatEmoji cat={cat} size={18}/>
                      <span style={{fontFamily:T.sans,fontSize:13,flex:1}}>{cat}</span>
                      <span style={{fontFamily:T.sans,fontSize:11,color:bucket?color:T.inkLight,opacity:bucket?1:0.5}}>
                        {bucket ? bucket.label : "unassigned"}
                      </span>
                      <button onClick={()=>removeSpendCat(cat)} style={{background:"none",border:"none",cursor:"pointer",padding:0,lineHeight:1,opacity:0.3,display:"flex"}}>
                        <Icon name="close" size={14} color={T.ink}/>
                      </button>
                    </div>
                  );
                })}
              </div>
              {/* NEW (v5): pick the budget bucket while creating the category */}
              <div style={{display:"grid",gap:8}}>
                <TextInput placeholder="New category…" value={newCatName} onChange={e=>setNewCatName(e.target.value)}
                  onKeyDown={e=>{ if(e.key==="Enter") addSpendCat(); }}/>
                <div style={{display:"flex",gap:8}}>
                  <Sel value={newCatBucket} onChange={e=>setNewCatBucket(e.target.value)}>
                    <option value="">No bucket (assign later)</option>
                    {budget.filter(b=>b.kind==="spending").map(b=><option key={b.id} value={String(b.id)}>{b.label}</option>)}
                  </Sel>
                  <Btn variant="primary" style={{flexShrink:0,padding:"11px 18px"}} onClick={addSpendCat}>Add</Btn>
                </div>
              </div>
            </div>
            <div style={{paddingTop:8,borderTop:`1px solid ${T.border}`}}>
              <Label style={{marginBottom:10}}>Recurring expenses</Label>
              {recurring.length===0&&<div style={{fontFamily:T.sans,fontSize:13,color:T.inkLight,opacity:0.6,marginBottom:12}}>No recurring expenses yet</div>}
              {recurring.map(r=>{
                const color = getCatColor(r.category, budget);
                return (
                  <div key={r.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10,background:T.cream,borderRadius:10,padding:"10px 12px",borderLeft:`3px solid ${color}`}}>
                    <div style={{display:"flex",alignItems:"center",gap:10}}>
                      <CatEmoji cat={r.category} size={16}/>
                      <div>
                        <div style={{fontFamily:T.sans,fontSize:14,fontWeight:500}}>{r.name}</div>
                        <div style={{fontFamily:T.sans,fontSize:11,color}}>
                          {r.category} · day {r.dayOfMonth}
                        </div>
                      </div>
                    </div>
                    <div style={{display:"flex",gap:8,alignItems:"center"}}>
                      <span style={{fontFamily:T.sans,fontSize:14,fontWeight:500,color:T.clay}}>{fmt(r.amount)}</span>
                      <button onClick={()=>{setEditRecurr({...r});setSheet("editRecurring");}} style={{background:"none",border:"none",cursor:"pointer",padding:4,opacity:0.4}}>
                        <Icon name="edit" size={16} color={T.ink}/>
                      </button>
                    </div>
                  </div>
                );
              })}
              <Btn variant="primary" style={{width:"100%",marginTop:4}} icon="plus" onClick={()=>setSheet("addRecurring")}>Add recurring expense</Btn>
            </div>
          </div>
        )}

        {settingsPage==="budget" && (
          <div style={{display:"grid",gap:10}}>
            {(()=>{
              const total = round2(budget.reduce((a,b)=>a+b.pct,0));
              const ok = total===100;
              return (
                <div style={{fontFamily:T.sans,fontSize:12,color:ok?T.sage:T.clay,padding:"10px 14px",borderRadius:10,background:ok?T.sage+"18":"#fff0ee",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span>Total allocation</span>
                  <strong>{total}% {ok?"✓":"— needs 100%"}</strong>
                </div>
              );
            })()}
            {budget.map((b,i)=>{
              const isOpen = expandedBucket === (b.id||b.label);
              const assignedCats = b.cats||[];
              const otherBuckets = budget.filter((_,j)=>j!==i);
              const ideal = monthlyPay*b.pct/100;
              return (
                <div key={b.id||b.label} style={{background:T.cream,borderRadius:14,overflow:"hidden",border:`1.5px solid ${isOpen?b.color:T.border}`}}>
                  <button onClick={()=>setExpandedBucket(isOpen?null:(b.id||b.label))}
                    style={{width:"100%",background:"none",border:"none",cursor:"pointer",padding:"12px 14px",display:"flex",alignItems:"center",gap:10,textAlign:"left"}}>
                    <div style={{width:12,height:12,borderRadius:"50%",background:b.color,flexShrink:0}}/>
                    <div style={{flex:1}}>
                      <div style={{fontStyle:"italic",fontSize:15,color:T.ink}}>{b.label}</div>
                      <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,marginTop:1}}>
                        {b.pct}% · {fmt(ideal)}
                        {b.kind==="savings" ? " · fills from transfers"
                          : b.kind==="investment" ? " · fills from investments"
                          : assignedCats.length>0
                            ? ` · ${assignedCats.length} categor${assignedCats.length===1?"y":"ies"}`
                            : " · no categories yet"}
                      </div>
                    </div>
                    <div style={{width:48,height:4,borderRadius:100,background:T.paper,overflow:"hidden"}}>
                      <div style={{height:"100%",width:`${Math.min(b.pct,100)}%`,background:b.color,borderRadius:100}}/>
                    </div>
                    <Icon name="chevron" size={16} color={T.inkLight} style={{transform:isOpen?"rotate(-90deg)":"rotate(90deg)",transition:"transform 0.2s"}}/>
                  </button>
                  {isOpen && (
                    <div style={{padding:"0 14px 14px",borderTop:`1px solid ${T.border}`}}>
                      <div style={{display:"flex",gap:10,alignItems:"center",marginBottom:14,paddingTop:12}}>
                        <Label style={{marginBottom:0,flex:1}}>Percentage</Label>
                        <NumInput value={b.pct} onChange={v=>setBudget(bg=>bg.map((x,j)=>j===i?{...x,pct:Math.max(0,v)}:x))} style={{width:70,flex:"none",textAlign:"center"}}/>
                        <div style={{fontFamily:T.sans,fontSize:13,color:T.inkLight}}>%</div>
                      </div>
                      <Bar pct={b.pct*5} color={b.color} style={{marginBottom:14}}/>
                      {b.kind!=="spending" ? (
                        <div style={{fontFamily:T.sans,fontSize:12,color:T.inkLight,lineHeight:1.5}}>
                          This bucket fills automatically from {b.kind==="savings"?'"Transfer to Savings"':'"Investment"'} transactions — no spending categories needed.
                        </div>
                      ):(
                        <>
                          <div style={{fontFamily:T.sans,fontSize:11,color:T.inkLight,marginBottom:8}}>Assign categories:</div>
                          <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                            {spendCats.map(cat=>{
                              const included = assignedCats.includes(cat);
                              const takenBy = otherBuckets.find(x=>(x.cats||[]).includes(cat));
                              return (
                                <button key={cat}
                                  onClick={()=>{
                                    if (!included && takenBy) {
                                      setBudget(bg=>bg.map(x=>
                                        x.id===takenBy.id ? {...x,cats:(x.cats||[]).filter(c=>c!==cat)} :
                                        x.id===b.id      ? {...x,cats:[...(x.cats||[]),cat]} : x
                                      ));
                                    } else {
                                      setBudget(bg=>bg.map((x,j)=>j===i?{...x,cats:included?assignedCats.filter(c=>c!==cat):[...assignedCats,cat]}:x));
                                    }
                                  }}
                                  style={{fontFamily:T.sans,fontSize:12,padding:"7px 12px",borderRadius:100,minHeight:34,cursor:"pointer",display:"flex",alignItems:"center",gap:5,
                                    border:`1.5px solid ${included?b.color:takenBy?takenBy.color+"66":T.border}`,
                                    background:included?b.color+"25":takenBy?takenBy.color+"10":"transparent",
                                    color:included?T.ink:takenBy?takenBy.color:T.inkLight}}>
                                  <CatEmoji cat={cat} size={13}/>
                                  <span>{cat}</span>
                                  {takenBy&&!included&&<span style={{fontSize:9,opacity:0.6}}>({takenBy.label})</span>}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <Btn variant="outline" style={{width:"100%",marginTop:4}} onClick={()=>setSettingsPage("general")}>← Back to General</Btn>
          </div>
        )}
      </Sheet>

      {/* Add Recurring */}
      <Sheet open={sheet==="addRecurring"} onClose={()=>{setSettingsPage("spending");setSheet("settings");}} title="New recurring expense">
        <div style={{display:"grid",gap:14}}>
          <Field label="Name"><TextInput placeholder="e.g. Rent, Netflix, Horse livery" value={draftRecurr.name} onChange={e=>setDraftRecurr({...draftRecurr,name:e.target.value})}/></Field>
          <Field label="Category"><Sel value={draftRecurr.category} onChange={e=>setDraftRecurr({...draftRecurr,category:e.target.value})}>{spendCats.map(c=><option key={c}>{c}</option>)}</Sel></Field>
          <Field label="Amount (€)"><NumInput value={draftRecurr.amount||""} onChange={v=>setDraftRecurr({...draftRecurr,amount:v})} placeholder="0"/></Field>
          <Field label="Day of month"><NumInput value={draftRecurr.dayOfMonth} onChange={v=>setDraftRecurr({...draftRecurr,dayOfMonth:Math.min(28,Math.round(v))})} min={1} placeholder="1"/></Field>
          <Btn variant="primary" style={{width:"100%"}} onClick={addRecurring}>Save</Btn>
          <Btn variant="outline" style={{width:"100%"}} onClick={()=>{setSettingsPage("spending");setSheet("settings");}}>Cancel</Btn>
        </div>
      </Sheet>

      {/* Edit Recurring */}
      <Sheet open={sheet==="editRecurring"&&!!editRecurr} onClose={()=>{setSettingsPage("spending");setSheet("settings");}} title="Edit recurring">
        {editRecurr&&(
          <div style={{display:"grid",gap:14}}>
            <Field label="Name"><TextInput value={editRecurr.name} onChange={e=>setEditRecurr({...editRecurr,name:e.target.value})}/></Field>
            <Field label="Category"><Sel value={editRecurr.category} onChange={e=>setEditRecurr({...editRecurr,category:e.target.value})}>{spendCats.map(c=><option key={c}>{c}</option>)}</Sel></Field>
            <Field label="Amount (€)"><NumInput value={editRecurr.amount} onChange={v=>setEditRecurr({...editRecurr,amount:v})}/></Field>
            <Field label="Day of month"><NumInput value={editRecurr.dayOfMonth} onChange={v=>setEditRecurr({...editRecurr,dayOfMonth:Math.min(28,Math.round(v))})} min={1} /></Field>
            <Btn variant="primary" style={{width:"100%"}} onClick={saveRecurring}>Save changes</Btn>
            <Btn variant="danger" style={{width:"100%"}} icon="trash" onClick={deleteRecurring}>Delete</Btn>
          </div>
        )}
      </Sheet>

      {/* Wishlist Quiz */}
      <Popup open={!!quizItem} onClose={()=>{setQuizItem(null);setQuizAns({});}} title="Do you really need it?">
        {quizItem&&(
          <div>
            <div style={{fontFamily:T.sans,fontSize:12,color:T.inkLight,marginBottom:20}}>
              For: <strong style={{color:T.ink}}>{quizItem.name}</strong>
              {quizItem.quizScore!=null&&<span style={{marginLeft:8,opacity:0.5}}>(previous answers loaded)</span>}
            </div>
            <div style={{display:"grid",gap:16,marginBottom:20}}>
              {QUIZ_Q.map((q,i)=>(
                <div key={i}>
                  <div style={{fontFamily:T.sans,fontSize:14,marginBottom:8,lineHeight:1.4}}>{q.q}</div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                    {["yes","no"].map(ans=>(
                      <button key={ans} onClick={()=>setQuizAns(a=>({...a,[i]:ans}))}
                        style={{padding:"10px 0",fontFamily:T.sans,fontSize:14,borderRadius:10,cursor:"pointer",transition:"all 0.15s",
                          border:`1.5px solid ${quizAns[i]===ans?T.ink:T.border}`,
                          background:quizAns[i]===ans?T.ink:"transparent",
                          color:quizAns[i]===ans?T.cream:T.ink}}>
                        {ans}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <Btn variant="primary" style={{width:"100%",opacity:Object.keys(quizAns).length<QUIZ_Q.length?0.45:1}}
              disabled={Object.keys(quizAns).length<QUIZ_Q.length} onClick={submitQuiz}>
              Get my verdict
            </Btn>
          </div>
        )}
      </Popup>

      <Toast message={toast.message} visible={toast.visible}/>
    </div>
  );
}
