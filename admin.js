const ADMIN_EMAIL="bigguy@admin.com",ADMIN_PASSWORD="bigguyadmin123";
const ATTENDANCE_START_DATE="2026-11-03";
const activeAttendance=rows=>(Array.isArray(rows)?rows:[]).filter(row=>row.date>=ATTENDANCE_START_DATE);
const KEY="bigguys_dtr_v2",MODEL_URLS=["https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights","https://justadudewhohacks.github.io/face-api.js/models"];
let state=JSON.parse(localStorage.getItem(KEY)||'{"employees":[],"attendance":[],"sales":[],"faces":{},"dailyReports":{}}');
state.employees=Array.isArray(state.employees)?state.employees:[];
state.attendance=activeAttendance(state.attendance);
state.sales=Array.isArray(state.sales)?state.sales:[];
state.faces=state.faces&&typeof state.faces==="object"?state.faces:{};
state.faceUpdatedAt=state.faceUpdatedAt&&typeof state.faceUpdatedAt==="object"?state.faceUpdatedAt:{};
state.dailyReports=state.dailyReports&&typeof state.dailyReports==="object"?state.dailyReports:{};
state.scheduleWeekOf=state.scheduleWeekOf||"";
state.scheduleDrafts=state.scheduleDrafts&&typeof state.scheduleDrafts==="object"?state.scheduleDrafts:{};
const SCHEDULE_DRAFT_SESSION_KEY="bigguys_schedule_create_drafts_v2";
const SCHEDULE_UI_STATE_KEY="bigguys_schedule_ui_state_v1";
try{const cachedDrafts=JSON.parse(sessionStorage.getItem(SCHEDULE_DRAFT_SESSION_KEY)||"{}");if(cachedDrafts&&typeof cachedDrafts==="object")state.scheduleDrafts={...state.scheduleDrafts,...cachedDrafts};}catch(e){}
let enrollStream=null,modelsReady=false;
// Start the schedule screen as a blank, unsaved draft without deleting any saved Firebase schedule/time data.
let scheduleBlankDraft=true;
let scheduleMode='create';
let scheduleModeInitialized=false;
let scheduleSaveInProgress=false;
let scheduleCleanupInProgress=false;
let scheduleMutationVersion=0;
let scheduleActionMessage="";
let scheduleCleanupAttempted="";
let scheduleCleanupError="";
let scheduleEditingWeek="";
let scheduleDraftActive=false;
let scheduleDraftWeek="";
let scheduleSelectedDate="";
let scheduleUiStateLoaded=false;
let rosterEditContext="";
let rosterEditSlots=null;
let attendanceCaptureDisplayedKey=null;
let selectedDtrEmployeeId="";
let attendanceCaptureHideTimer=null;
const $=id=>document.getElementById(id);
const cacheState=()=>{const c={...state,faces:{},faceUpdatedAt:{},lastFaceCapture:null};try{localStorage.setItem(KEY,JSON.stringify(c));}catch(e){console.warn("Local cache skipped:",e);}};
const save=async()=>{
 cacheState();
 if(!window.BigGuysCloud?.configured) return state;
 try{
   await window.BigGuysCloud.init(state,remote=>{ state=remote; cacheState(); },'admin');
   if(window.BigGuysCloud?.ready){
     const merged=await window.BigGuysCloud.push(state);
     if(merged){state=merged;cacheState();}
   }
   return state;
 }catch(err){
   console.error('Central Firebase save failed:',err);
   throw err;
 }
};
async function syncAdminNow(){
 if(!window.BigGuysCloud?.configured) return state;
 await window.BigGuysCloud.init(state,remote=>{ state=remote; cacheState(); },'admin');
 const merged=await window.BigGuysCloud.push(state);
 if(merged){state=merged;cacheState();}
 return state;
}
function syncStateFromStorage(){
 try{
   const raw=JSON.parse(localStorage.getItem(KEY)||"{}");
   if(!raw||typeof raw!=="object")return;
   state.employees=Array.isArray(raw.employees)?raw.employees:[];
   state.attendance=activeAttendance(raw.attendance);
   state.sales=Array.isArray(raw.sales)?raw.sales:[];
   // Face descriptors are intentionally NOT stored in localStorage. Firebase is
   // the source of truth for faces, so never replace a live Firebase face map
   // with the empty cache placeholder written by cacheState().
   if(raw.faces&&typeof raw.faces==="object"&&Object.keys(raw.faces).length)state.faces=raw.faces;
   if(raw.faceUpdatedAt&&typeof raw.faceUpdatedAt==="object"&&Object.keys(raw.faceUpdatedAt).length)state.faceUpdatedAt=raw.faceUpdatedAt;
   state.dailyReports=raw.dailyReports&&typeof raw.dailyReports==="object"?raw.dailyReports:{};
   state.scheduleDrafts=raw.scheduleDrafts&&typeof raw.scheduleDrafts==="object"?raw.scheduleDrafts:loadScheduleDrafts();
   if(raw.scheduleWeekOf)state.scheduleWeekOf=raw.scheduleWeekOf;
 }catch(e){console.warn("Could not sync dashboard data",e)}
}
const today=()=>{const n=new Date();const y=n.getFullYear(),m=String(n.getMonth()+1).padStart(2,"0"),d=String(n.getDate()).padStart(2,"0");return `${y}-${m}-${d}`};
const money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const WEEKDAYS=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const DTR_SITES={
 site1:{name:"Site 1",lat:14.118861,lng:122.950854,radius:250},
 site2:{name:"Site 2",lat:14.0956367,lng:122.9469572,radius:250},
 site3:{name:"Site 3 - Maple St, Magang, Daet",lat:14.091396,lng:122.946775,radius:250}
};
function siteLabel(id){return DTR_SITES[id]?.name||"Unassigned";}
const SCHEDULE_SITE_OPTIONS=["site1","site2","site3","off"];
function scheduleForEmployee(e,dateOrWeek=today(),useLegacy=true){
 const raw=String(dateOrWeek||today());
 const weekKey=/^\d{4}-\d{2}-\d{2}$/.test(raw)?mondayOfWeek(raw):raw;
 const weekly=e?.weeklySchedules&&typeof e.weeklySchedules==="object"?e.weeklySchedules:{};
 const hasSavedWeek=Object.prototype.hasOwnProperty.call(weekly,weekKey)&&weekly[weekKey]&&typeof weekly[weekKey]==="object";
 const legacy=e?.weeklySchedule&&typeof e.weeklySchedule==="object"?e.weeklySchedule:{};
 const useSavedWeek=hasSavedWeek;
 const existing=useSavedWeek?weekly[weekKey]:(useLegacy&&!Object.keys(weekly).length?legacy:{});
 const out={};
 WEEKDAYS.forEach(day=>{
   const value=existing?.[day];
   out[day]=SCHEDULE_SITE_OPTIONS.includes(value)?value:"";
   if(DTR_SITES[out[day]])out[day+"Shift"]=window.BigGuysShifts.shiftForDay(e,weekKey,day,useLegacy).id;
 });
 return out;
}
function scheduledSiteId(e,date=today()){
 return window.BigGuysShifts.assignmentForDate(e,date).site;
}
function scheduledSiteName(e,date=today()){return siteLabel(scheduledSiteId(e,date));}

function employeeOffDays(e){return Array.isArray(e?.offDays)?e.offDays:[];}
function isEmployeeOff(e,date){return window.BigGuysShifts.assignmentForDate(e,date).off;}
function employeeShiftLabel(e,date,record){return window.BigGuysShifts.scheduleLabel(e,date,record);}
function isBeforeHire(e,date){return !!(e?.hireDate&&date<e.hireDate);}
function previousDate(date){const d=new Date(date+"T00:00:00");d.setDate(d.getDate()-1);return d.toISOString().slice(0,10);}
function previousDayPenaltyApplies(emp,date){
 const prev=previousDate(date);
 if(prev<ATTENDANCE_START_DATE)return false;
 if(isBeforeHire(emp,prev))return false;
 const a=state.attendance.find(x=>String(x.employeeId)===String(emp.id)&&x.date===prev);
 const status=String(a?.status||"").toLowerCase();
 return status==="absent"||status==="awol";
}
function effectiveCommissionRate(emp,date,status){return String(status||"").toLowerCase()==="early"?commRate(status):(previousDayPenaltyApplies(emp,date)?0.30:commRate(status));}
async function ensureAutomaticAbsences(){
 if(!window.BigGuysCloud?.isAdmin?.()||!window.BigGuysCloud?.getStatus?.().ready||window.BigGuysCloud?.getStatus?.().lastSyncError)return;
 const yesterday=priorCalendarDay(today()),pending=[];
 if(yesterday<ATTENDANCE_START_DATE)return;
 for(const e of state.employees){
   if(isBeforeHire(e,yesterday)||!scheduledSiteId(e,yesterday)||isEmployeeOff(e,yesterday))continue;
   const existing=state.attendance.find(x=>String(x.employeeId)===String(e.id)&&x.date===yesterday);
   if(existing)continue;
   pending.push({id:`attendance_${String(e.id).replace(/[^a-zA-Z0-9_-]/g,"_")}_${yesterday}`,employeeId:e.id,date:yesterday,status:"absent",punchType:"automatic",markedAbsentAt:new Date().toISOString(),autoAbsent:true,scheduledSiteId:scheduledSiteId(e,yesterday),scheduledShiftId:window.BigGuysShifts.assignmentForDate(e,yesterday).shift.id,scheduledStart:window.BigGuysShifts.assignmentForDate(e,yesterday).shift.start,scheduledEnd:window.BigGuysShifts.assignmentForDate(e,yesterday).shift.end});
 }
 if(!pending.length)return;
 try{
   for(const record of pending){if(window.BigGuysCloud?.saveAttendance)state=await window.BigGuysCloud.saveAttendance(record);}
   cacheState();refresh();
 }catch(err){console.error("Automatic absent marking failed:",err);}
}
function attendanceDateValue(){return $("attendanceDate")?.value||today();}

// Employee IDs: YYYYMM + monthly hire sequence. The sequence never reuses an
// existing number for that month, so deleting an employee will not recycle an ID.
// Example: first hire in September 2026 = 20260901, next = 20260902.
function nextEmployeeId(hireDate){
 const m=/^(\d{4})-(\d{2})-\d{2}$/.exec(hireDate||"");
 if(!m){const d=today(); return nextEmployeeId(d);}
 const prefix=m[1]+m[2];
 let max=0;
 state.employees.forEach(e=>{
   const id=String(e?.id||"");
   if(id.startsWith(prefix)){
     const n=Number(id.slice(prefix.length));
     if(Number.isFinite(n)&&n>max)max=n;
   }
 });
 const next=max+1;
 return prefix+String(next).padStart(2,"0");
}
function updateEmployeeIdPreview(){
 const date=$("empHireDate")?.value;
 const input=$("empId");
 if(input)input.value=date?nextEmployeeId(date):"";
}
// Keep historical employment types for previously recorded payroll. New policy
// starts on the next work date; do not recalculate completed historical days.
const COMMISSION_ONLY_FROM="2026-12-29";
const baseRate=t=>t==="commission"?0:t==="full"?250:t==="semi"?200:150;
const payrollBasis=(employee,date)=>date>=COMMISSION_ONLY_FROM||employee.type==="commission"?"Commission only":"Historical minimum / commission";
const commRate=s=>{const v=String(s||"awol").toLowerCase().replace(/[\s_-]+/g,"");if(v==="late")return .35;if(v==="awol"||v==="absent")return .30;return .40;};
function table(rows,heads){if(!rows.length)return'<p class="muted">No records yet.</p>';return`<table class="table"><thead><tr>${heads.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`}
function isWorkedAttendance(a){return !!(a&&a.clockIn&&a.status&&! ["absent","awol","off","excuse"].includes(String(a.status).toLowerCase()));}
function pay(emp,date){
 const a=state.attendance.find(x=>String(x.employeeId)===String(emp.id)&&x.date===date);
 if(!isWorkedAttendance(a))return 0;
 const sales=state.sales.filter(x=>String(x.employeeId)===String(emp.id)&&x.date===date).reduce((t,x)=>t+Number(x.amount||0),0);
 const rate=effectiveCommissionRate(emp,date,a.status),commission=sales*rate;
 if(payrollBasis(emp,date)==="Commission only"||previousDayPenaltyApplies(emp,date)||String(a.status).toLowerCase()==="late")return commission;
 return Math.max(baseRate(emp.type),commission);
}
function commissionFor(emp,date){
 const a=state.attendance.find(x=>String(x.employeeId)===String(emp.id)&&x.date===date);
 if(!isWorkedAttendance(a))return 0;
 const rate=effectiveCommissionRate(emp,date,a.status);
 return state.sales.filter(x=>String(x.employeeId)===String(emp.id)&&x.date===date).reduce((t,x)=>t+Number(x.amount||0)*rate,0);
}
function statusBadge(status){
 const s=(status||"AWOL").toLowerCase();
 const label=s==="ontime"?"On Time":s.charAt(0).toUpperCase()+s.slice(1);
 const cls=s==="no schedule"?"status-off":s==="early"?"status-early":s==="late"||s==="awol"?"status-late":s==="absent"?"status-absent":s==="excuse"?"status-excuse":s==="off"?"status-off":"status-ontime";
 return `<span class="${cls}">${label}</span>`;
}
function dateLabel(date){return new Date(date+"T00:00:00").toLocaleDateString("en-PH",{month:"short",day:"numeric",year:"numeric"})}
function refreshDashboardCharts(){
 const now=new Date(), d=today();
 const dayNames=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
 const week=[]; for(let i=6;i>=0;i--){const x=new Date(now);x.setDate(now.getDate()-i);week.push(x.toISOString().slice(0,10));}
 const period=document.getElementById("salesChartPeriod")?.value||"week";
 let labels=[],dates=[];
 if(period==="today"){labels=["Today"];dates=[d]}
 else if(period==="month"){const days=new Date(now.getFullYear(),now.getMonth()+1,0).getDate();const step=Math.max(1,Math.ceil(days/7));for(let i=0;i<days;i+=step){const end=Math.min(days,i+step);labels.push(`${i+1}-${end}`);dates.push({start:new Date(now.getFullYear(),now.getMonth(),i+1),end:new Date(now.getFullYear(),now.getMonth(),end)});}}
 else if(period==="year"){labels=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];dates=labels.map((_,i)=>({start:new Date(now.getFullYear(),i,1),end:new Date(now.getFullYear(),i+1,0)}));}
 else {dates=week;labels=week.map(x=>dayNames[new Date(x+"T00:00:00").getDay()]);}
 const amounts=dates.map(x=>{if(typeof x==="string")return state.sales.filter(s=>s.date===x).reduce((t,s)=>t+Number(s.amount||0),0);return state.sales.filter(s=>{const q=new Date(s.date+"T00:00:00");return q>=x.start&&q<=x.end}).reduce((t,s)=>t+Number(s.amount||0),0)});
 const max=Math.max(1,...amounts);
 const chart=document.getElementById("salesChart");
 if(chart)chart.innerHTML=amounts.map((v,i)=>`<div class="bar-col"><span class="bar-value">${v?money(v):"₱0"}</span><div class="bar" style="height:${Math.max(2,(v/max)*150)}px"></div><span class="bar-label">${labels[i]}</span></div>`).join("");
 const cperiod=document.getElementById("carwashChartPeriod")?.value||"week";
 let cdates=dates,clabels=labels;
 if(cperiod!==period){ if(cperiod==="today"){clabels=["Today"];cdates=[d]} else if(cperiod==="week"){cdates=week;clabels=week.map(x=>dayNames[new Date(x+"T00:00:00").getDay()]);} else if(cperiod==="year"){clabels=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];cdates=clabels.map((_,i)=>({start:new Date(now.getFullYear(),i,1),end:new Date(now.getFullYear(),i+1,0)}));} else {const days=new Date(now.getFullYear(),now.getMonth()+1,0).getDate();const step=Math.max(1,Math.ceil(days/7));clabels=[];cdates=[];for(let i=0;i<days;i+=step){const end=Math.min(days,i+step);clabels.push(`${i+1}-${end}`);cdates.push({start:new Date(now.getFullYear(),now.getMonth(),i+1),end:new Date(now.getFullYear(),now.getMonth(),end)});}}}
 const counts=cdates.map(x=>{const ok=s=>!s.category||String(s.category).toLowerCase()==="carwash";if(typeof x==="string")return state.sales.filter(s=>s.date===x&&ok(s)).length;return state.sales.filter(s=>{const q=new Date(s.date+"T00:00:00");return q>=x.start&&q<=x.end&&ok(s)}).length});
 const cmax=Math.max(1,...counts),line=document.getElementById("carwashChart");
 if(line){const w=520,h=175,pad=12;const pts=counts.map((v,i)=>{const x=pad+(i*(w-pad*2))/Math.max(1,counts.length-1),y=h-pad-(v/cmax)*(h-pad*2);return `${x},${y}`}).join(" ");line.innerHTML=`<svg class="line-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#18df8a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${counts.map((v,i)=>{const x=pad+(i*(w-pad*2))/Math.max(1,counts.length-1),y=h-pad-(v/cmax)*(h-pad*2);return `<circle cx="${x}" cy="${y}" r="4" fill="#18df8a"/>`}).join("")}</svg><div class="line-labels">${clabels.map(x=>`<span>${x}</span>`).join("")}</div>`;}
 const total=state.sales.filter(s=>s.date===d).reduce((t,s)=>t+Number(s.amount||0),0);
 const carwash=state.sales.filter(s=>s.date===d&&(String(s.category||"").toLowerCase()==="carwash"||(!s.category&&/carwash|wash/i.test(s.note||"")))).reduce((t,s)=>t+Number(s.amount||0),0);
 const detail=state.sales.filter(s=>s.date===d&&(String(s.category||"").toLowerCase()==="detailing"||(!s.category&&/detail/i.test(s.note||"")))).reduce((t,s)=>t+Number(s.amount||0),0);
 const addon=state.sales.filter(s=>s.date===d&&String(s.category||"").toLowerCase()==="add-ons").reduce((t,s)=>t+Number(s.amount||0),0);
 const classified=carwash+detail+addon, rest=Math.max(0,total-classified), values=classified? [carwash,detail,addon+rest]:[0,0,0];
 const perc=total?[Math.round(values[0]/total*100),Math.round(values[1]/total*100),Math.max(0,100-Math.round(values[0]/total*100)-Math.round(values[1]/total*100))]:[0,0,0];
 const donut=document.getElementById("incomeDonut"); if(donut)donut.style.background=`conic-gradient(#1687ff 0 ${perc[0]}%,#ffb51b ${perc[0]}% ${perc[0]+perc[1]}%,#d5e3ef ${perc[0]+perc[1]}% 100%)`;
 if($("incomeTotal"))$("incomeTotal").textContent=money(total); if($("incomeCarwash"))$("incomeCarwash").textContent=perc[0]+"%"; if($("incomeDetailing"))$("incomeDetailing").textContent=perc[1]+"%"; if($("incomeAddons"))$("incomeAddons").textContent=perc[2]+"%";
}
function refreshRightPanel(){
 const d=today(), records=state.attendance.filter(a=>a.date===d).slice().sort((a,b)=>(b.clockIn||"").localeCompare(a.clockIn||""));
 const captureEl=$("rightFaceCapture"),capturePlaceholder=$("rightFacePlaceholder");
 let captured=state.lastFaceCapture||null;
 if(!captured){try{captured=JSON.parse(localStorage.getItem("bigguys_last_face_capture")||"null");}catch(e){}}
 const capturedEmployee=captured?.employeeId?state.employees.find(x=>x.id===captured.employeeId):null;
 const captureKey=captured?.capturedAt||((captured?.employeeId||"")+"|"+(captured?.dataUrl||""));
 const consumedKey=localStorage.getItem("bigguys_consumed_attendance_capture")||"";
 const shouldShowCapture=!!(captured?.dataUrl&&captureEl&&capturedEmployee&&captureKey&&captureKey!==consumedKey);
 if(shouldShowCapture){
   attendanceCaptureDisplayedKey=captureKey;
   localStorage.setItem("bigguys_consumed_attendance_capture",captureKey);
   if(attendanceCaptureHideTimer)clearTimeout(attendanceCaptureHideTimer);
   captureEl.src=captured.dataUrl;
   captureEl.classList.remove("hidden");
   capturePlaceholder?.classList.add("hidden");
   attendanceCaptureHideTimer=setTimeout(()=>{
     captureEl?.classList.add("hidden");
     capturePlaceholder?.classList.remove("hidden");
     attendanceCaptureHideTimer=null;
   },1000);
 }else{
   captureEl?.classList.add("hidden");
   capturePlaceholder?.classList.remove("hidden");
 }
 const a=records[0],e=capturedEmployee|| (a?state.employees.find(x=>x.id===a.employeeId):state.employees[0]);
 const title=$("rightStatusTitle"),text=$("rightStatusText"),notice=$("rightNoticeTitle"),noticeText=$("rightNoticeText");
 if(e){const attendance=a&&a.employeeId===e.id?a:attendanceForEmployeeDate(e.id,d);$("rightEmployeeId").textContent=e.id;$("rightEmployeeType").textContent=payrollBasis(e,d);$("rightSchedule").textContent=employeeShiftLabel(e,d,attendance);$("rightClockIn").textContent=attendance?.clockIn||"—";const st=attendance?.status||"AWOL";title.textContent=attendance?"Attendance Recorded":"Ready for Attendance";text.textContent=attendance?`${e.name} is marked ${st.toUpperCase()}.`:`Latest employee: ${e.name}.`;notice.textContent=attendance?.clockOut?"Clock-out Recorded":attendance?"Clock In Successful!":"Attendance Status";noticeText.textContent=attendance?.clockOut?"Clock-out recorded successfully.":attendance?`${st==="early"?"Early arrival recorded.":st==="late"?"Late arrival recorded.":"You are on time."}`:"No attendance action recorded yet.";}else{$("rightEmployeeId").textContent="—";$('rightEmployeeType').textContent="—";$('rightSchedule').textContent="—";$('rightClockIn').textContent="—";title.textContent="Ready for Attendance";text.textContent="Add an employee to begin tracking attendance.";notice.textContent="Attendance Status";noticeText.textContent="No employee records yet.";}
}

function wrapTableScroll(id){
 const host=$(id);
 if(!host)return;
 const t=host.querySelector(':scope > table');
 if(!t)return;
 const wrap=document.createElement('div');
 wrap.className='table-scroll';
 host.replaceChildren(wrap);
 wrap.appendChild(t);
}
function wrapAllTableScrolls(){
 ['overviewAttendance','employeeTable','attendanceTable','salesTable','reportOutput','reportMonthlyEmployees','topSalesToday','employeeTypeSummary','recentSales'].forEach(wrapTableScroll);
}

function attendanceForEmployeeDate(employeeId,date){
 const matches=(state.attendance||[]).filter(a=>String(a.employeeId)===String(employeeId)&&a.date===date);
 return matches.sort((a,b)=>{
  const score=x=>x?.clockIn?3:x?.clockOut?2:x?.status==="excuse"?1:0;
  const delta=score(b)-score(a);
  if(delta)return delta;
  return String(b.clockInAt||b.clockOutAt||"").localeCompare(String(a.clockInAt||a.clockOutAt||""));
 })[0]||null;
}
function displayedAttendanceStatus(employee,date,record){
 if(record?.clockIn && ["early","ontime","late"].includes(record.status)) return record.status;
 if(record?.clockIn){
  const time=String(record.clockIn).slice(0,5);
  const scheduled=String(record.scheduledStart||employee?.start||"").slice(0,5);
  const parse=t=>/^\d{1,2}:\d{2}$/.test(t)?Number(t.split(":")[0])*60+Number(t.split(":")[1]):null;
  const actualMinutes=parse(time),scheduledMinutes=parse(scheduled);
  if(actualMinutes!==null&&scheduledMinutes!==null)
   return actualMinutes>scheduledMinutes?"late":actualMinutes<scheduledMinutes?"early":"ontime";
  return record.status||"ontime";
 }
 if(record)return record.status||"pending";
 if(isEmployeeOff(employee,date))return "off";
 if(!scheduledSiteId(employee,date))return "no schedule";
 return date>=today()?"pending":"absent";
}
// One attendance table with a shared header and real row groups. Historical
// punch snapshots take precedence over a roster that may have been edited.
function attendanceShiftGroups(employees,date){
 const groups=[
   {key:"early",label:window.BigGuysShifts.shifts["08:00"].label,entries:[]},
   {key:"late",label:window.BigGuysShifts.shifts["09:00"].label,entries:[]},
   {key:"off",label:"Day Off",entries:[]},
   {key:"unassigned",label:"No schedule",entries:[]},
   {key:"legacy",label:"Other recorded shifts",entries:[]}
 ];
 employees.forEach((employee,index)=>{
   const record=attendanceForEmployeeDate(employee.id,date);
   const label=employeeShiftLabel(employee,date,record);
   const group=groups.find(g=>g.label===label)||(label==="OFF"?groups[2]:groups[4]);
   group.entries.push({employee,record,index});
 });
 return groups.filter((g,i)=>i<2||g.entries.length);
}
function groupedAttendanceTable(groups,heads,renderRow){
 return `<div class="table-scroll unified-attendance-scroll" tabindex="0" role="region" aria-label="Attendance by shift"><table class="table unified-attendance-table"><thead><tr>${heads.map(h=>`<th scope="col">${h}</th>`).join("")}</tr></thead>${groups.map(group=>`<tbody class="attendance-shift-body"><tr class="unified-group-row group-${group.key}"><th colspan="${heads.length}" scope="rowgroup"><span class="unified-group-heading"><span class="unified-group-label">${group.label}</span><span class="unified-group-count">${group.entries.length} employee${group.entries.length===1?"":"s"}</span></span></th></tr>${group.entries.length?group.entries.map(entry=>`<tr class="attendance-employee-row" data-employee-index="${entry.index}">${renderRow(entry).map(c=>`<td>${c}</td>`).join("")}</tr>`).join(""):`<tr class="unified-empty-row"><td colspan="${heads.length}">No employees assigned to this shift.</td></tr>`}</tbody>`).join("")}</table></div>`;
}
function attendanceMobileCards(groups,renderRow){
 return `<div class="attendance-mobile-cards">${groups.map(group=>`<section class="attendance-mobile-group group-${group.key}"><div class="attendance-mobile-group-title"><strong>${group.label}</strong><small>${group.entries.length} employee${group.entries.length===1?"":"s"}</small></div>${group.entries.length?group.entries.map(entry=>{
    const r=renderRow(entry);
    return `<article class="attendance-mobile-card" data-employee-index="${entry.index}"><div class="mobile-attendance-identity">${r[0]}${r[3]}</div><div class="mobile-attendance-times"><div><span>Time In</span><strong>${r[4]}</strong></div><div><span>Time Out</span><strong>${r[5]}</strong></div><div><span>Hours</span><strong>${r[6]}</strong></div></div><div class="mobile-attendance-checks"><label>Equipment</label>${r[1]}<label>Uniform</label>${r[2]}</div><details class="mobile-attendance-details"><summary>Attendance &amp; pay details</summary><div class="mobile-attendance-detail-grid">${[["Shift",r[7]],["Absence form",r[8]],["Incentive",r[9]],["Sales",r[10]],["Commission %",r[11]],["Commission",r[12]],["Daily pay",r[13]]].map(([label,value])=>`<div><span>${label}</span><strong>${value}</strong></div>`).join("")}</div>${r[14]!=="—"?`<div class="mobile-attendance-actions">${r[14]}</div>`:""}</details></article>`;
  }).join(""):'<p class="attendance-mobile-empty">No employees match.</p>'}</section>`).join("")}</div>`;
}
function equipmentFilterState(employee,date){
 const c=dailyEquipment(employee,date);
 return c.issues.length?"issue":c.checked===6?"complete":"unchecked";
}
function attendanceFilteredGroups(groups,date,query="",filter="all"){
 const needle=String(query).trim().toLowerCase();
 return groups.map(g=>({...g,entries:g.entries.filter(({employee})=>{
   return (!needle||String(employee.name||"").toLowerCase().includes(needle)||String(employee.id).toLowerCase().includes(needle))&&(filter==="all"||equipmentFilterState(employee,date)===filter);
 })})).filter(g=>g.entries.length);
}
function complianceSyncLabel(){
 const cloud=window.BigGuysCloud?.getStatus?.()||{};
 if(cloud.lastSyncError||cloud.status==="error")return ["error","Firebase sync needs attention"];
 if(cloud.ready&&cloud.status==="connected")return ["connected","Firebase connected"];
 return ["pending","Connecting to Firebase"];
}
function complianceNotice(message,error=false){
 const node=$("complianceNotice");if(!node)return;
 node.textContent=message;node.className="compliance-notice "+(error?"notice-error":"notice-success");node.hidden=false;
 clearTimeout(complianceNotice.timer);complianceNotice.timer=setTimeout(()=>{node.hidden=true;},3500);
}
async function updateUniformFromControl(select,record){
 const previous=record.uniformStatus||"unchecked",value=select.value;
 select.disabled=true;
 try{
   const saved=await window.BigGuysCloud.saveUniformStatusPatch(record.id,value,previous);
   const current=state.attendance.find(a=>String(a.id)===String(record.id));
   if(current)current.uniformStatus=saved.uniformStatus;
   cacheState();select.dataset.state=saved.uniformStatus;select.dataset.current=saved.uniformStatus;
   select.blur?.();refresh();renderIncentives();complianceNotice("Uniform status saved");
 }catch(err){select.value=previous;select.dataset.state=previous;complianceNotice(err?.message||"Uniform status was not saved.",true);}
 finally{select.disabled=false;}
}
function renderAttendanceAdmin(date){
 const target=date||today();
 renderDtrSalesSummary(target);
 if(target<ATTENDANCE_START_DATE){$("attendanceTable").innerHTML='<p class="muted">Attendance tracking starts November 3, 2026. No attendance or penalties apply before this date.</p>';return;}
 if($("attendanceDate") && $("attendanceDate").value!==target)$("attendanceDate").value=target;
 const allGroups=attendanceShiftGroups(state.employees,target);
 const groups=attendanceFilteredGroups(allGroups,target,$("attendanceEmployeeSearch")?.value||"",$("attendanceEquipmentFilter")?.value||"all");
 const count=allGroups.flatMap(g=>g.entries).reduce((acc,entry)=>{acc[equipmentFilterState(entry.employee,target)]++;return acc;},{complete:0,issue:0,unchecked:0});
 const summary=$("attendanceComplianceSummary");
 if(summary)summary.innerHTML=`<div><span class="compliance-dot dot-complete"></span><strong>${count.complete}</strong><span>Complete</span></div><div><span class="compliance-dot dot-issue"></span><strong>${count.issue}</strong><span>Incomplete</span></div><div><span class="compliance-dot dot-pending"></span><strong>${count.unchecked}</strong><span>Not checked</span></div>`;
 const connection=$("attendanceComplianceConnection");
 if(connection){const [tone,label]=complianceSyncLabel();connection.dataset.state=tone;connection.textContent=label;}
 const rowFor=({employee:e,record:a})=>{
   const off=isEmployeeOff(e,target);
   const employeeSales=state.sales.filter(x=>String(x.employeeId)===String(e.id)&&x.date===target);
   const sales=employeeSales.reduce((t,x)=>t+Number(x.amount||0),0);
   const rate=isWorkedAttendance(a)?effectiveCommissionRate(e,target,a.status):0;
   let status=displayedAttendanceStatus(e,target,a);
   let action="—";
   if(off && !a) status="off";
   else if(a?.clockIn) action='<button type="button" class="small-action edit-clock-in">EDIT TIME IN</button>';
   else if(!a||["absent","awol"].includes(String(a.status).toLowerCase())){
     action=`<button type="button" class="small-action mark-excuse" data-id="${e.id}" data-date="${target}">RECORD ABSENCE FORM</button>`;
     if(target<today()&&!isBeforeHire(e,target)&&!off&&((a?.autoAbsent&&!a.scheduledSiteId&&!scheduledSiteId(e,target))||(!a&&scheduledSiteId(e,target))))
       action+=` <button type="button" class="small-action confirm-absence" data-id="${e.id}" data-date="${target}">CONFIRM ABSENCE</button>`;
   }
   const uniform=a?.clockIn?'<select class="uniform-status" data-state="'+(["complete","missing"].includes(a.uniformStatus)?a.uniformStatus:"unchecked")+'" aria-label="Uniform compliance">'+[['unchecked','Not checked'],['complete','Complete uniform'],['missing','No uniform']].map(([v,label])=>`<option value="${v}" ${(a.uniformStatus||'unchecked')===v?'selected':''}>${label}</option>`).join('')+'</select>':"—";
   const daily=incentiveForDay(e,target,a,today(),scheduledSiteId(e,target),off);
   const incentive=daily?(daily.kind==="review"?"Review":(daily.adjustment>0?"+":daily.adjustment<0?"−":"")+money(Math.abs(daily.adjustment))):"—";
   const absence=a?.clockIn||off?"—":a?.absenceFormSubmitted||status==="excuse"?"Submitted":a?.absenceConfirmed?"Not submitted":"Pending review";
   return [`<div class="attendance-identity"><strong>${benefitText(e.name)}</strong><small>${benefitText(e.id)}</small></div>`,equipmentSummary(e,target,true),uniform,statusBadge(status),a?.clockIn||"—",a?.clockOut||"—",dtrHours(a),employeeShiftLabel(e,target,a),absence,incentive,`<span class="dtr-sales-cell"><span>${money(sales)}</span><small>${employeeSales.length} transaction${employeeSales.length===1?"":"s"}</small></span>`,`${Math.round(rate*100)}%`,money(commissionFor(e,target)),money(pay(e,target)),action];
 };
 const attendanceHost=$("attendanceTable");
 const markup=groups.length?groupedAttendanceTable(groups,["Employee","Equipment","Uniform","Status","Time In","Time Out","Hours","Assigned shift","Absence form","Incentive","Sales","Commission %","Commission","Daily Pay","Action"],rowFor)+attendanceMobileCards(groups,rowFor):'<div class="compliance-empty"><strong>No employees match your filters.</strong><span>Change the search or equipment status to see more employees.</span></div>';
 if(attendanceHost.dataset.complianceMarkup!==markup){
   const openCards=new Set([...attendanceHost.querySelectorAll(".attendance-mobile-card details[open]")].map(d=>d.closest("[data-employee-index]").dataset.employeeIndex));
   const scroll=attendanceHost.querySelector(".unified-attendance-scroll"),sameDate=attendanceHost.dataset.complianceDate===target,top=sameDate?(scroll?.scrollTop||0):0,left=sameDate?(scroll?.scrollLeft||0):0;
   attendanceHost.innerHTML=markup;attendanceHost.dataset.complianceMarkup=markup;attendanceHost.dataset.complianceDate=target;
   const next=attendanceHost.querySelector(".unified-attendance-scroll");if(next){next.scrollTop=top;next.scrollLeft=left;}
   if(sameDate)attendanceHost.querySelectorAll(".attendance-mobile-card details").forEach(d=>{d.open=openCards.has(d.closest("[data-employee-index]").dataset.employeeIndex);});
 }

 $("attendanceTable").querySelectorAll(".equipment-check-btn").forEach(btn=>btn.onclick=()=>openEquipmentChecklist(btn.dataset.employeeId,target));
 document.querySelectorAll(".mark-excuse").forEach(btn=>btn.onclick=()=>markEmployeeExcuse(btn.dataset.id,btn.dataset.date));
 document.querySelectorAll(".confirm-absence").forEach(btn=>btn.onclick=()=>confirmEmployeeAbsence(btn.dataset.id,btn.dataset.date));
 $("attendanceTable").querySelectorAll("[data-employee-index]").forEach(row=>{
   const uniform=row.querySelector(".uniform-status");
   if(uniform){uniform.onchange=()=>{const employee=state.employees[Number(row.dataset.employeeIndex)];const record=employee&&attendanceForEmployeeDate(employee.id,target);if(record)updateUniformFromControl(uniform,record);};}
   const button=row.querySelector(".edit-clock-in");
   if(!button)return;
   const employee=state.employees[Number(row.dataset.employeeIndex)];
   if(!employee)return;
   const record=attendanceForEmployeeDate(employee.id,target);
   button.onclick=()=>openAdminTimeEditor(employee,record);
   if(record.clockInEditReason&&!row.querySelector(".time-in-edit-note")){
     const note=document.createElement("small");
     note.className="time-in-edit-note";
     note.textContent="Correction reason: "+record.clockInEditReason;
     button.after(note);
   }
 });
 wrapTableScroll("attendanceTable");
}
function openAdminTimeEditor(employee,record){
 const cloud=window.BigGuysCloud;
 if(!cloud?.isAdmin?.()){alert("Admin sign-in is required.");return;}
 if($("adminTimeEditor"))return;
 const dialog=document.createElement("dialog");
 dialog.id="adminTimeEditor";
 dialog.className="card inner";
 dialog.innerHTML=`<form><h2></h2><p class="muted"></p><label>Time (PH)<input type="time" required></label>
 <label class="time-edit-reason" hidden>Reason for change<textarea rows="3" maxlength="300" placeholder="Enter the reason for correcting the Time In"></textarea></label>
 <p role="alert"></p><button type="button" class="small-action">Cancel</button> <button type="submit" class="small-action">Save</button></form>`;
 const form=dialog.querySelector("form");
 const input=form.querySelector("input");
 const reason=form.querySelector("textarea");
 reason.closest("label").hidden=!record;
 reason.disabled=!record;
 reason.required=Boolean(record);
 const cancel=form.querySelector('button[type="button"]');
 const saveButton=form.querySelector('button[type="submit"]');
 const error=form.querySelector('[role="alert"]');
 const original=record?record.clockIn:employee.start;
 let shiftSelect=null;
 if(!record){
   shiftSelect=document.createElement("select");
   shiftSelect.required=true;
   shiftSelect.innerHTML=Object.values(window.BigGuysShifts.shifts).map(shift=>`<option value="${shift.id}">${shift.label}</option>`).join("");
   shiftSelect.value=window.BigGuysShifts.defaultShift(employee).id;
   input.replaceWith(shiftSelect);
   shiftSelect.parentNode.firstChild.textContent="Default duty shift";
 }
 form.querySelector("h2").textContent=record?"Edit Time In":"Edit Default Duty Shift";
 form.querySelector(".muted").textContent=record?`${employee.name} · ${record.date}`:`${employee.name} · Saved daily shifts take priority over this default.`;
 input.value=String(original||"").slice(0,5);
 cancel.onclick=()=>dialog.close();
 dialog.addEventListener("close",()=>dialog.remove(),{once:true});
 dialog.addEventListener("cancel",event=>{if(saveButton.disabled)event.preventDefault();});
 form.onsubmit=async event=>{
   event.preventDefault();
   const nextValue=record?input.value:shiftSelect.value;
   if(nextValue===String(original||"").slice(0,5)&& (record||employee.shiftId===nextValue)){dialog.close();return;}
   const note=reason.value.trim();
   if(record&&!note){error.textContent="Enter a reason for changing the Time In.";reason.focus();return;}
   saveButton.disabled=cancel.disabled=input.disabled=reason.disabled=true;if(shiftSelect)shiftSelect.disabled=true;
   error.textContent="";
   try{
     state=record
       ?await cloud.correctClockIn(employee.id,record,input.value,note)
       :await cloud.updateRegularStart(employee.id,original,nextValue);
     cacheState();
     refresh();
     dialog.close();
   }catch(err){
     error.textContent=err?.message||"Unable to save the time. Please try again.";
     saveButton.disabled=cancel.disabled=input.disabled=false;if(shiftSelect)shiftSelect.disabled=false;
     reason.disabled=!record;
   }
 };
 document.body.append(dialog);
 dialog.showModal();
}
async function markEmployeeExcuse(employeeId,date){
 const e=state.employees.find(x=>String(x.id)===String(employeeId));
 if(!e||!date||date<ATTENDANCE_START_DATE||isBeforeHire(e,date))return;
 if(!window.BigGuysCloud?.isAdmin?.()){alert("Admin sign-in is required.");return;}
 if(isEmployeeOff(e,date)){alert(`${e.name} is scheduled OFF on ${date}.`);return;}
 const existing=attendanceForEmployeeDate(employeeId,date);
 if(existing?.clockIn){alert("This employee already has a Time In record for this date.");return;}
 if(!confirm(`Confirm that ${e.name} submitted an absence form for ${date}? This will remove the monthly absence incentive adjustment.`))return;
 const record={...(existing||{}),id:existing?.id||`attendance_${String(employeeId).replace(/[^a-zA-Z0-9_-]/g,"_")}_${date}`,employeeId,date,status:"excuse",punchType:"manual",markedExcuseAt:new Date().toISOString(),absenceFormSubmitted:true,autoAbsent:false};
 try{
   if(!window.BigGuysCloud?.saveAttendance)throw new Error("Firebase connection required to record an absence form.");
   state=await window.BigGuysCloud.saveAttendance(record);
   cacheState();refresh();
 }catch(err){console.error("Mark excuse failed",err);alert(`Unable to mark excuse: ${err?.code||err?.message||err}`);}
}
async function confirmEmployeeAbsence(employeeId,date){
 const employee=state.employees.find(e=>String(e.id)===String(employeeId));
 if(!employee||!date||date<ATTENDANCE_START_DATE||date>=today()||isBeforeHire(employee,date)||isEmployeeOff(employee,date))return;
 const existing=attendanceForEmployeeDate(employeeId,date);
 if(existing?.clockIn||existing?.status==="excuse"||existing?.absenceFormSubmitted)return;
 const cloud=window.BigGuysCloud;
 if(!cloud?.isAdmin?.()||!cloud.saveAttendance){alert("Admin Firebase connection is required.");return;}
 if(!confirm(`Confirm that ${employee.name} was scheduled to work on ${date}, was absent, and did not submit an absence form? This records a ₱500 monthly incentive adjustment.`))return;
 const record={...(existing||{}),id:existing?.id||`attendance_${String(employeeId).replace(/[^a-zA-Z0-9_-]/g,"_")}_${date}`,employeeId,date,status:"absent",punchType:"manual",absenceConfirmed:true,autoAbsent:false,absenceFormSubmitted:false,markedAbsentAt:new Date().toISOString()};
 try{state=await cloud.saveAttendance(record);cacheState();refresh();}
 catch(err){alert(`Unable to confirm absence: ${err?.message||err}`);}
}
function mondayOfWeek(dateValue){
 const raw=/^\d{4}-\d{2}-\d{2}$/.test(String(dateValue||""))?String(dateValue):today();
 const [y,m,d0]=raw.split("-").map(Number);
 const d=new Date(Date.UTC(y,m-1,d0));
 const day=d.getUTCDay();
 const diff=day===0?-6:1-day;
 d.setUTCDate(d.getUTCDate()+diff);
 return d.toISOString().slice(0,10);
}
function addDaysISO(dateValue,offset){
 const raw=/^\d{4}-\d{2}-\d{2}$/.test(String(dateValue||""))?String(dateValue):today();
 const [y,m,d0]=raw.split("-").map(Number);
 const d=new Date(Date.UTC(y,m-1,d0));
 d.setUTCDate(d.getUTCDate()+Number(offset||0));
 return d.toISOString().slice(0,10);
}
function prettyScheduleDate(dateValue){
 return new Date(dateValue+"T00:00:00").toLocaleDateString("en-PH",{month:"short",day:"numeric",year:"numeric"});
}
function rosterEmployees(){
 const seen=new Set();
 return state.employees.filter(employee=>{
   const id=String(employee?.id||"");
   if(!id||seen.has(id))return false;
   seen.add(id);return true;
 });
}
// A single employee/day cell owns its assignment. Site and shift are one
// atomic selection, not independent slots that can duplicate an employee.
function rosterSlotKey(sel){return JSON.stringify([String(sel.dataset.rosterEmployee),sel.dataset.rosterDay]);}
function rosterValue(site,shift){return site==="off"?"off":site&&window.BigGuysShifts.sites.includes(site)&&window.BigGuysShifts.validShift(shift)?site+"|"+shift:"";}
function parseRosterValue(value){
 if(!value)return {site:"",shift:""};
 if(value==="off")return {site:"off",shift:""};
 const [site,shift,...extra]=String(value).split("|");
 if(extra.length||!window.BigGuysShifts.sites.includes(site)||!window.BigGuysShifts.validShift(shift))throw Error("Invalid site or duty shift.");
 return {site,shift};
}
function setRosterAssignment(out,id,day,site,shift){
 if(!id)return;
 if(!out[id])out[id]={};
 out[id][day]=site;
 if(!site||site==="off")delete out[id][day+"Shift"];
 else out[id][day+"Shift"]=shift;
}
function scheduleRosterAssignments(){
 const out=Object.create(null),seen=new Set();
 document.querySelectorAll('#scheduleRoster select[data-roster-employee][data-roster-day]').forEach(sel=>{
   const id=String(sel.dataset.rosterEmployee||""),day=sel.dataset.rosterDay,key=rosterSlotKey(sel);
   if(!id||!WEEKDAYS.includes(day))throw Error("Invalid employee or schedule day.");
   if(seen.has(key))throw Error("A person can only be scheduled once per day. Reload the schedule before saving.");
   seen.add(key);
   const {site,shift}=parseRosterValue(sel.value);
   setRosterAssignment(out,id,day,site,shift);
 });
 return out;
}
function loadScheduleUiState(){
  try{
    const raw=JSON.parse(localStorage.getItem(SCHEDULE_UI_STATE_KEY)||"{}");
    if(!raw||typeof raw!=="object")return null;
    return {
      mode:raw.mode==="scheduled"?"scheduled":"create",
      week:/^\d{4}-\d{2}-\d{2}$/.test(String(raw.week||""))?mondayOfWeek(raw.week):"",
      draftActive:raw.draftActive===true,
      draftWeek:raw.draftWeek||"",
      selectedDate:/^\d{4}-\d{2}-\d{2}$/.test(String(raw.selectedDate||""))?String(raw.selectedDate):"",
      editingWeek:/^\d{4}-\d{2}-\d{2}$/.test(String(raw.editingWeek||""))?mondayOfWeek(raw.editingWeek):""
    };
  }catch(err){return null;}
}
function persistScheduleUiState(){
  try{
    const selectedDate=$("scheduleWeekOf")?.value||scheduleSelectedDate||state.scheduleWeekOf||today();
    const week=mondayOfWeek(selectedDate);
    scheduleSelectedDate=selectedDate;
    localStorage.setItem(SCHEDULE_UI_STATE_KEY,JSON.stringify({mode:scheduleMode,week,selectedDate,editingWeek:scheduleEditingWeek||"",draftActive:scheduleDraftActive===true,draftWeek:scheduleDraftWeek||""}));
  }catch(err){console.warn("Schedule UI state local save skipped:",err);}
}
function restoreScheduleUiState(){
  if(scheduleUiStateLoaded)return;
  const saved=loadScheduleUiState();
  if(saved){
    scheduleMode=saved.mode;
    scheduleEditingWeek=saved.editingWeek||""; // Reopen the selected saved week after reload
    scheduleDraftActive=saved.draftActive===true;
    scheduleDraftWeek=saved.draftWeek||"";
    scheduleSelectedDate=saved.selectedDate||saved.week||"";
    if(scheduleSelectedDate && $("scheduleWeekOf"))$("scheduleWeekOf").value=scheduleSelectedDate;
    if(saved.week)state.scheduleWeekOf=saved.week;
  }
  scheduleUiStateLoaded=true;
}
function persistScheduleDrafts(){
  try{
    state.scheduleDrafts=state.scheduleDrafts&&typeof state.scheduleDrafts==="object"?state.scheduleDrafts:{};
    localStorage.setItem("bigguys_schedule_drafts",JSON.stringify(state.scheduleDrafts));
  }catch(err){ console.warn("Schedule draft local save skipped:",err); }
}
function loadScheduleDrafts(){
  try{
    const raw=localStorage.getItem("bigguys_schedule_drafts");
    const parsed=raw?JSON.parse(raw):{};
    return parsed&&typeof parsed==="object"?parsed:{};
  }catch(err){ return {}; }
}
function preserveScheduleDrafts(){
  const memory=state.scheduleDrafts&&typeof state.scheduleDrafts==="object"?state.scheduleDrafts:{};
  const stored=loadScheduleDrafts();
  return {...stored,...memory};
}
function scheduleDraftForWeek(weekOf){
 const key=mondayOfWeek(weekOf||today());
 if(!state.scheduleDrafts||typeof state.scheduleDrafts!=="object")state.scheduleDrafts=loadScheduleDrafts();
 const draft=state.scheduleDrafts?.[key];
 return draft&&typeof draft==="object"?draft:null;
}
function captureCurrentScheduleDraft(weekOf){
 const key=mondayOfWeek(weekOf||today());
 const selects=document.querySelectorAll('#scheduleRoster select[data-roster-employee][data-roster-day]');
 // Ignore a hidden/unloaded roster or a table belonging to a different week.
 if(!selects.length||$("scheduleRoster")?.dataset.rosterContext!==`create|${key}|`)return scheduleDraftForWeek(key);
 const draft=scheduleRosterAssignments();
 state.scheduleDrafts=state.scheduleDrafts||{};
 state.scheduleDrafts[key]=draft;
 if(scheduleMode==="create"){scheduleDraftActive=true;scheduleDraftWeek=key;persistScheduleUiState();}
 state.scheduleWeekOf=key;
 persistScheduleDrafts();
 cacheState();
 return draft;
}
function draftAssignmentsForWeek(weekOf){
 const key=mondayOfWeek(weekOf||today());
 const draft=scheduleDraftForWeek(key);
 if(!draft)return null;
 const out={};
 Object.entries(draft).forEach(([id,days])=>{
   if(!id||id==="__slots"||!days||typeof days!=="object")return;
   out[id]={...days};
 });
 return out;
}
function clearScheduleDraft(weekOf){
 const key=mondayOfWeek(weekOf||today());
 if(state.scheduleDrafts&&Object.prototype.hasOwnProperty.call(state.scheduleDrafts,key)){
   delete state.scheduleDrafts[key];
   if(scheduleDraftWeek===key){scheduleDraftActive=false;scheduleDraftWeek="";persistScheduleUiState();}
   persistScheduleDrafts();
   cacheState();
 }
}
function hasSavedScheduleForWeek(weekOf){
 const key=mondayOfWeek(weekOf||today());
 return state.employees.some(e=>{
   const weekly=e?.weeklySchedules&&typeof e.weeklySchedules==="object"?e.weeklySchedules:{};
   return Object.prototype.hasOwnProperty.call(weekly,key) && weekly[key] && typeof weekly[key]==="object";
 });
}
function savedScheduleWeeks(){
 const keys=new Set();
 state.employees.forEach(e=>{
   const weekly=e?.weeklySchedules&&typeof e.weeklySchedules==="object"?e.weeklySchedules:{};
   Object.keys(weekly).forEach(k=>{if(/^\d{4}-\d{2}-\d{2}$/.test(k))keys.add(k);});
 });
 return [...keys].sort();
}
function availableScheduleSources(target){
 return savedScheduleWeeks().filter(week=>week<target).reverse();
}
function previousSavedScheduleWeek(target){
 return availableScheduleSources(target)[0]||"";
}
function renderReusePreviousSchedule(){
 const btn=$("reusePreviousSchedule"),hint=$("reusePreviousScheduleHint");
 if(!btn||!hint)return;
 btn.hidden=scheduleMode!=="create";
 const target=mondayOfWeek($("scheduleWeekOf")?.value||today());
 const source=previousSavedScheduleWeek(target);
 btn.disabled=scheduleSaveInProgress||!source;
 hint.textContent=source?"Choose a past saved week to reuse. You can edit the assignments before saving.":"No previous saved week available. Select a later schedule date.";
}
function buildPreviousScheduleDraft(source){
 const draft={};
 for(const employee of rosterEmployees()){
   const schedule=scheduleForEmployee(employee,source,false);
   const days={};
   for(const day of WEEKDAYS){if(schedule[day]){days[day]=schedule[day];if(schedule[day+"Shift"])days[day+"Shift"]=schedule[day+"Shift"];}}
   if(Object.keys(days).length)draft[String(employee.id)]=days;
 }
 return draft;
}
function renderSchedulePreviewSource(){
 const modal=$("scheduleReusePreview"),selector=$("schedulePreviewSource");
 if(!modal||!selector)return;
 const source=selector.value,target=modal.dataset.target;
 if(!availableScheduleSources(target).includes(source)){
   $("schedulePreviewApply").disabled=true;
   $("schedulePreviewStats").textContent="This saved week is no longer available.";
   return;
 }
 modal.dataset.source=source;
 $("schedulePreviewApply").disabled=false;
 const draft=buildPreviousScheduleDraft(source);
 const assignments=Object.values(draft).flatMap(days=>WEEKDAYS.map(day=>days[day]).filter(Boolean));
 $("schedulePreviewStats").textContent=Object.keys(draft).length+" employees • "+assignments.filter(site=>site!=="off").length+" site assignments • "+assignments.filter(site=>site==="off").length+" days off";
}
function reusePreviousSchedule(){
 if(scheduleMode!=="create"||scheduleSaveInProgress)return;
 const target=mondayOfWeek($("scheduleWeekOf")?.value||today());
 const sources=availableScheduleSources(target);
 const modal=$("scheduleReusePreview"),selector=$("schedulePreviewSource");
 if(!sources.length||!modal||!selector||modal.open)return;
 const existing=scheduleDraftForWeek(target);
 const hasAssignments=existing&&Object.entries(existing).some(([id,days])=>id!=="__slots"&&days&&Object.values(days).some(Boolean));
 modal.dataset.target=target;
 // All choices originate from the local saved roster. No additional reads.
 selector.innerHTML=sources.map(week=>`<option value="${week}">${prettyScheduleDate(week)} – ${prettyScheduleDate(addDaysISO(week,6))}</option>`).join("");
 selector.value=sources[0];
 $("schedulePreviewTarget").textContent=prettyScheduleDate(target)+" – "+prettyScheduleDate(addDaysISO(target,6));
 const warn=$("schedulePreviewWarning"),savedTarget=hasSavedScheduleForWeek(target);
 warn.hidden=!hasAssignments&&!savedTarget;
 warn.textContent=savedTarget?"The target week is already saved. Preview changes only the draft; Save Schedule will ask you to confirm updating that saved week.":"This will replace the assignments in your current draft. Your original saved week stays unchanged.";
 renderSchedulePreviewSource();
 modal.showModal();
}
function cancelPreviousSchedulePreview(){
 const modal=$("scheduleReusePreview");
 if(modal?.open)modal.close();
}
function previewPreviousSchedule(){
 const modal=$("scheduleReusePreview");
 if(!modal?.open||scheduleSaveInProgress||scheduleMode!=="create")return;
 const {source,target}=modal.dataset;
 if(target!==mondayOfWeek($("scheduleWeekOf")?.value||today())||!availableScheduleSources(target).includes(source)){
   modal.close();alert("The saved weeks changed. Open Schedule Preview again.");return;
 }
 const draft=buildPreviousScheduleDraft(source);
 state.scheduleDrafts=state.scheduleDrafts||{};
 state.scheduleDrafts[target]=draft;
 scheduleDraftActive=true;scheduleDraftWeek=target;scheduleBlankDraft=false;
 rosterEditContext="";rosterEditSlots=null;
 persistScheduleDrafts();persistScheduleUiState();cacheState();
 modal.close();
 renderSchedules();
 // The legacy draft guard also holds roster slots. Refresh its snapshot now,
 // or its observer can restore the pre-preview choices after rendering.
 window.dispatchEvent(new Event("bigguys:schedule-draft-replaced"));
}
async function cleanupOldScheduleWeeks(force=false){
 const weeks=savedScheduleWeeks();
 const signature=weeks.join("|");
 if(!force||weeks.length<=4||scheduleCleanupInProgress||scheduleSaveInProgress)return;
 if(!window.BigGuysCloud?.isAdmin?.())return;
 scheduleCleanupAttempted=signature;scheduleCleanupError="";scheduleCleanupInProgress=true;
 const mutationAtStart=scheduleMutationVersion;
 renderSavedScheduleWeeks();
 try{
   if(!window.BigGuysCloud?.pruneScheduleWeeks)throw new Error("Refresh to load the latest schedule update.");
   const fresh=await window.BigGuysCloud.pruneScheduleWeeks();
   if(!Array.isArray(fresh?.employees))throw new Error("Firebase cleanup was not confirmed.");
   // A newer explicit save/delete takes precedence over the cleanup response.
   // Firestore transactions serialize conflicting changes; listeners reconcile the UI.
   if(mutationAtStart!==scheduleMutationVersion)return;
   state.employees=fresh.employees;
   const remaining=savedScheduleWeeks();
   if(scheduleMode==="scheduled"&&!remaining.includes(mondayOfWeek($("scheduleWeekOf")?.value||today()))){
     const newest=remaining.at(-1)||mondayOfWeek(today());
     scheduleEditingWeek="";scheduleSelectedDate=newest;state.scheduleWeekOf=newest;scheduleBlankDraft=true;
     if($("scheduleWeekOf"))$("scheduleWeekOf").value=newest;
   }
   cacheState();persistScheduleUiState();
 }catch(err){
   console.error("Old schedule cleanup failed",err);
   scheduleCleanupError=/resource-exhausted|quota exceeded/i.test(String(err?.code||"")+" "+String(err?.message||err))?"Firebase quota exceeded. Older weeks remain saved. Retry when quota is available; cleanup will not run automatically.":"Cleanup failed: "+String(err?.message||err);
 }finally{
   scheduleCleanupInProgress=false;
   renderSchedules();
 }
}
function nextCreateScheduleWeek(){
 const weeks=savedScheduleWeeks();
 if(!weeks.length)return mondayOfWeek(today());
 return addDaysISO(weeks[weeks.length-1],7);
}
function setScheduleMode(mode){
 scheduleMode=mode==="scheduled"?"scheduled":"create";
 persistScheduleUiState();
 const createBtn=$("scheduleModeCreate"),scheduledBtn=$("scheduleModeScheduled");
 createBtn?.classList.toggle("active",scheduleMode==="create");
 scheduledBtn?.classList.toggle("active",scheduleMode==="scheduled");
 createBtn?.setAttribute("aria-selected",scheduleMode==="create"?"true":"false");
 scheduledBtn?.setAttribute("aria-selected",scheduleMode==="scheduled"?"true":"false");
 $("scheduleCreatePanel")?.classList.toggle("hidden",scheduleMode!=="create");
 $("scheduleScheduledPanel")?.classList.toggle("hidden",scheduleMode!=="scheduled");
 if(scheduleMode==="scheduled")renderSavedScheduleWeeks();
 renderReusePreviousSchedule();
 const saveBtn=$("saveRosterSchedule");
 if(saveBtn){saveBtn.disabled=scheduleSaveInProgress || (scheduleMode==="scheduled"&&!scheduleEditingWeek);}
}
function createNewSchedule(){
 if(scheduleSaveInProgress)return;
 if(scheduleMode==="create" && $("scheduleRoster")) captureCurrentScheduleDraft(state.scheduleWeekOf||$("scheduleWeekOf")?.value||today());
 scheduleEditingWeek="";
 const week=nextCreateScheduleWeek();
 if($("scheduleWeekOf"))$("scheduleWeekOf").value=week;
 scheduleSelectedDate=week;
 state.scheduleWeekOf=week;
 scheduleDraftActive=true;
 scheduleDraftWeek=week;
 if(!scheduleDraftForWeek(week)){state.scheduleDrafts=state.scheduleDrafts||{};state.scheduleDrafts[week]={};persistScheduleDrafts();}
 scheduleBlankDraft=!scheduleDraftForWeek(week);
 scheduleModeInitialized=true;
 setScheduleMode("create");
 const saveBtn=$("saveRosterSchedule"); if(saveBtn){saveBtn.textContent="SAVE SCHEDULE";saveBtn.disabled=scheduleSaveInProgress;}
 renderScheduleRoster();
 renderSavedScheduleWeeks();
}

function renderSavedScheduleWeeks(){
 const root=$("scheduleSavedWeeks"); if(!root)return;
 const weeks=savedScheduleWeeks();
 const cleanupStatus=$("scheduleCleanupStatus"),cleanupButton=$("retryScheduleCleanup"),cleanupMessage=$("scheduleCleanupMessage");
 if(cleanupStatus&&cleanupButton&&cleanupMessage){
   cleanupStatus.hidden=weeks.length<=4;
   cleanupButton.disabled=scheduleSaveInProgress||scheduleCleanupInProgress;
   cleanupMessage.textContent=scheduleCleanupError||((scheduleSaveInProgress||scheduleCleanupInProgress)?"Updating schedules…":(weeks.length-4)+" old schedule(s) need removal. Only the four newest weeks will remain.");
 }
 if(!weeks.length){
   root.innerHTML='<div class="schedule-empty-saved"><strong>No saved schedules yet.</strong><span>Create a schedule, assign employees, then click SAVE SCHEDULE.</span></div>';
   return;
 }
 const current=mondayOfWeek($("scheduleWeekOf")?.value||today());
 root.innerHTML='<div class="saved-weeks-heading"><strong>Saved weeks</strong><span>Choose EDIT to load that saved week into the table below.</span></div><div class="saved-weeks-list">'+weeks.slice().reverse().map(w=>`<div class="saved-week-item ${w===current?'active':''}"><button type="button" class="saved-week-btn" data-week="${w}" ${scheduleSaveInProgress?"disabled":""}><span>${prettyScheduleDate(w)} – ${prettyScheduleDate(addDaysISO(w,6))}</span><small>EDIT</small></button><button type="button" class="saved-week-delete" data-delete-week="${w}" title="Delete saved schedule" ${scheduleSaveInProgress?"disabled":""}>DELETE</button></div>`).join('')+'</div>';
 root.querySelectorAll('.saved-week-btn').forEach(btn=>btn.addEventListener('click',async()=>{
   if(scheduleSaveInProgress)return;
   const week=mondayOfWeek(btn.dataset.week||today());
   if(!hasSavedScheduleForWeek(week)){
     alert("That saved week is no longer available. Refreshing the saved schedule list.");
     renderSavedScheduleWeeks();
     return;
   }
   // EDIT must load ONLY the selected saved week. It must never reuse the
   // create-draft buffer or another week's schedule.
   scheduleEditingWeek=week;
   scheduleDraftActive=false;
   scheduleDraftWeek="";
   scheduleBlankDraft=false;
   state.scheduleWeekOf=week;
   scheduleSelectedDate=week;
   if($("scheduleWeekOf"))$("scheduleWeekOf").value=week;
   scheduleMode="scheduled";
   scheduleModeInitialized=true;
   persistScheduleUiState();
   setScheduleMode("scheduled");
   const saveBtn=$("saveRosterSchedule"); if(saveBtn){saveBtn.textContent="UPDATE SCHEDULE";saveBtn.disabled=false;}
   renderScheduleRoster();
   renderSavedScheduleWeeks();
 }));
 root.querySelectorAll('.saved-week-delete').forEach(btn=>btn.addEventListener('click',async()=>{
   const week=btn.dataset.deleteWeek;
   if(!week||scheduleSaveInProgress)return;
   if(!confirm(`Delete the saved schedule for ${prettyScheduleDate(week)} – ${prettyScheduleDate(addDaysISO(week,6))}? This removes only that weekly schedule, not attendance, sales, payroll, employees, or faces.`))return;
   scheduleSaveInProgress=true;scheduleMutationVersion++;renderSavedScheduleWeeks();
   try{
     if(!window.BigGuysCloud?.deleteScheduleWeek)throw new Error("Firebase schedule deletion is unavailable. Please reload and try again.");
     const fresh=await window.BigGuysCloud.deleteScheduleWeek(week);
     // Firebase is authoritative. Use the fresh cloud result instead of
     // locally guessing which employee documents changed.
     if(!Array.isArray(fresh?.employees))throw new Error("Firebase deletion was not confirmed.");
     state.employees=fresh.employees;
     scheduleCleanupError="";
     clearScheduleDraft(week);
     if(scheduleEditingWeek===week)scheduleEditingWeek="";
     const current=mondayOfWeek($("scheduleWeekOf")?.value||today());
     if(current===week){
       const next=savedScheduleWeeks().filter(w=>w!==week).sort().pop()||mondayOfWeek(today());
       if($("scheduleWeekOf"))$("scheduleWeekOf").value=next;
       state.scheduleWeekOf=next;
       scheduleBlankDraft=true;
       setScheduleMode("scheduled");
     }
     cacheState();
     persistScheduleUiState();
     renderSchedules();
     alert(`Schedule deleted for the week of ${prettyScheduleDate(week)}.`);
   }catch(err){console.error("Schedule delete failed",err);alert(/resource-exhausted|quota exceeded/i.test(String(err?.code||"")+" "+String(err?.message||err))?"Firebase usage quota exceeded. No deletion was confirmed. Check Firebase Usage/Billing and try again when quota is available.":`Unable to delete schedule: ${err?.code||err?.message||err}`);}finally{scheduleSaveInProgress=false;renderSchedules();}
 }));
}

function renderScheduleActionNote(){
 const note=$("scheduleActionNote");if(!note)return;
 const cloud=window.BigGuysCloud?.getStatus?.()||{};
 const quotaPaused=(window.BigGuysCloud?.scheduleQuotaUntil?.()||0)>Date.now();
 const quota=quotaPaused||/resource-exhausted|quota exceeded/i.test(String(cloud.lastSyncError?.code||"")+" "+String(cloud.lastSyncError?.message||cloud.error?.message||"")+" "+scheduleCleanupError);
 const message=scheduleActionMessage||(quotaPaused?"Firebase quota exceeded. Schedule requests paused for 2 minutes to prevent repeated errors. Your draft is safe.":quota?"Firebase quota exceeded. You can edit or preview a draft; cloud saving and deletion require available quota.":"");
 note.textContent=message;note.hidden=!message;
}
function renderSchedules(){
 renderScheduleActionNote();
 restoreScheduleUiState();
 const weekInput=$("scheduleWeekOf");
 if(weekInput && !weekInput.value)weekInput.value=scheduleSelectedDate||state.scheduleWeekOf||today();
 const selectedDate=weekInput?.value||scheduleSelectedDate||state.scheduleWeekOf||today();
 scheduleSelectedDate=selectedDate;
 const weekOf=mondayOfWeek(selectedDate);
 state.scheduleWeekOf=weekOf;
 if(!scheduleModeInitialized){
   const savedWeeks=savedScheduleWeeks();
   if(scheduleMode==="scheduled" && (!savedWeeks.length || !hasSavedScheduleForWeek(weekOf))){
     scheduleMode=savedWeeks.length?"scheduled":"create";
     if(scheduleMode==="scheduled")scheduleEditingWeek="";
   }
   scheduleModeInitialized=true;
 }
 if(scheduleMode==="create"&&hasSavedScheduleForWeek(weekOf)){
   scheduleMode="scheduled";scheduleEditingWeek=weekOf;scheduleDraftActive=false;scheduleDraftWeek="";
   rosterEditContext="";rosterEditSlots=null;
 }
 if(scheduleMode==="create")scheduleBlankDraft=!scheduleDraftForWeek(weekOf);
 else scheduleBlankDraft=!hasSavedScheduleForWeek(weekOf);
 renderSavedScheduleWeeks();
 setScheduleMode(scheduleMode);
 const saveBtn=$("saveRosterSchedule");
 const canEdit=!scheduleSaveInProgress && (scheduleMode==="create" || (scheduleMode==="scheduled"&&scheduleEditingWeek===weekOf&&hasSavedScheduleForWeek(weekOf)));
 if(saveBtn){saveBtn.textContent=scheduleMode==="scheduled"?"UPDATE SCHEDULE":"SAVE SCHEDULE";saveBtn.disabled=!canEdit;}
 renderScheduleRoster();
 persistScheduleUiState();
}

// Premium non-blocking success notice; does not change the schedule save workflow.
let scheduleNoticeTimer=null;
function showScheduleSavedNotice(weekOf){
 const notice=document.getElementById("scheduleSavedNotice");
 if(!notice)return;
 const date=document.getElementById("scheduleSavedNoticeDate");
 if(date)date.textContent="Week of "+prettyScheduleDate(weekOf);
 clearTimeout(scheduleNoticeTimer);
 notice.classList.remove("visible");
 notice.hidden=false;
 requestAnimationFrame(()=>notice.classList.add("visible"));
 scheduleNoticeTimer=setTimeout(()=>dismissScheduleSavedNotice(),4200);
}
function dismissScheduleSavedNotice(){
 const notice=document.getElementById("scheduleSavedNotice");
 if(!notice)return;
 notice.classList.remove("visible");
 clearTimeout(scheduleNoticeTimer);
 scheduleNoticeTimer=setTimeout(()=>{notice.hidden=true;},260);
}
document.getElementById("scheduleSavedNoticeClose")?.addEventListener("click",dismissScheduleSavedNotice);

function confirmScheduleSave(weekOf,updating){
 return new Promise(resolve=>{
  const modal=document.getElementById("scheduleSaveConfirm");
  if(!modal){resolve(window.confirm("Are you sure you want to "+(updating?"update":"save")+" this schedule?"));return;}
  const title=document.getElementById("scheduleSaveConfirmTitle");
  const detail=document.getElementById("scheduleSaveConfirmDetail");
  const yes=document.getElementById("scheduleSaveConfirmYes");
  const no=document.getElementById("scheduleSaveConfirmNo");
  if(title)title.textContent=updating?"Update this schedule?":"Save this schedule?";
  if(detail)detail.textContent="Are you sure you want to "+(updating?"update":"save")+" the schedule for the week of "+prettyScheduleDate(weekOf)+"? Only the four latest saved weeks will be retained." ;
  if(yes)yes.textContent=updating?"Yes, Update Schedule":"Yes, Save Schedule";
  modal.hidden=false;
  const oldFocus=document.activeElement;
  const finish=value=>{modal.hidden=true;yes.removeEventListener("click",accept);no.removeEventListener("click",cancel);modal.removeEventListener("click",backdrop);document.removeEventListener("keydown",escape);oldFocus?.focus?.();resolve(value);};
  const accept=()=>finish(true),cancel=()=>finish(false),backdrop=e=>{if(e.target===modal)finish(false);},escape=e=>{if(e.key==="Escape"){e.preventDefault();finish(false);}};
  yes.addEventListener("click",accept);no.addEventListener("click",cancel);modal.addEventListener("click",backdrop);document.addEventListener("keydown",escape);no.focus();
 });
}
async function saveRosterSchedule(){
 if(scheduleSaveInProgress)return;
 const weekOf=mondayOfWeek($("scheduleWeekOf")?.value||today());
 if(scheduleMode==="create"&&hasSavedScheduleForWeek(weekOf)){
   renderSchedules();alert("This week already has a saved schedule. Edit the existing schedule instead.");return;
 }
 const updating=scheduleMode==="scheduled"&&scheduleEditingWeek===weekOf&&hasSavedScheduleForWeek(weekOf);
 if(scheduleMode==="scheduled"&&!updating){alert("Choose a saved week before updating it.");return;}
 scheduleSaveInProgress=true;
 try{
   if(!await confirmScheduleSave(weekOf,updating))return;
   scheduleMutationVersion++;
   scheduleActionMessage="Saving schedule to Firebase…";renderScheduleActionNote();
   if($("saveRosterSchedule"))$("saveRosterSchedule").disabled=true;
   if(mondayOfWeek($("scheduleWeekOf")?.value||today())!==weekOf)throw Error("The selected week changed. Please review it again.");
   const assignments=scheduleRosterAssignments();
   if(!Object.keys(assignments).length)throw Error("No employee schedule is loaded.");
   if(scheduleMode==="create")captureCurrentScheduleDraft(weekOf);
   if(window.BigGuysCloud?.saveScheduleWeek){
     const scheduleMap={};
     rosterEmployees().forEach(employee=>{
       const days=assignments[String(employee.id)];
       if(!days||WEEKDAYS.some(day=>!Object.prototype.hasOwnProperty.call(days,day)))throw Error("Employee roster changed. Reload the week before saving.");
       scheduleMap[String(employee.id)]=window.BigGuysShifts.normalizeWeek(employee,days);
     });
     const fresh=await window.BigGuysCloud.saveScheduleWeek(weekOf,scheduleMap,{expectedExisting:updating});
     if(!Array.isArray(fresh?.employees))throw new Error("Firebase schedule save was not confirmed.");
     state.employees=fresh.employees;
   }else{
     throw new Error("Firebase schedule saving is unavailable. Please reload and try again.");
   }
   state.scheduleWeekOf=weekOf;
   clearScheduleDraft(weekOf);
   // Preserve the edited week in the roster after a successful update.
    rosterEditContext="";rosterEditSlots=null;
    scheduleEditingWeek=weekOf;
    scheduleBlankDraft=false;
    scheduleMode='scheduled';
   persistScheduleUiState();
   cacheState();
   renderSchedules();renderAttendanceAdmin(attendanceDateValue());renderPayroll();refresh();
   scheduleActionMessage="";
   showScheduleSavedNotice(weekOf);
 }catch(err){
  console.error("Roster schedule save failed",err);
  const message=String(err?.message||err?.code||err);
  if(/Admin authentication required|auth\/user-token-expired|auth\/invalid-user-token/i.test(message)){
    // Preserve the visible roster selections while the admin signs in again.
    const week=mondayOfWeek($("scheduleWeekOf")?.value||today());
    rosterEditContext=`${scheduleMode}|${week}|${scheduleEditingWeek}`;
    rosterEditSlots={};
    document.querySelectorAll('#scheduleRoster select[data-roster-employee][data-roster-day]').forEach(input=>{
      rosterEditSlots[rosterSlotKey(input)]=input.value;
    });
    $("dashboard").classList.add("hidden");
    $("adminLogin").classList.remove("hidden");
    document.body.classList.remove("logged-in");
    $("loginError").textContent="Your admin session needs to be verified. Please sign in again; your unsaved schedule selections are retained on this page.";
    return;
  }
  if(/resource-exhausted|quota exceeded/i.test(String(err?.code||"")+" "+message)){
    scheduleActionMessage="Firebase quota exceeded. Your draft is retained. Try again once Firebase quota is available.";
    alert(scheduleActionMessage);
  }else {scheduleActionMessage=`Save not confirmed: ${message}. Your draft is retained.`;alert(scheduleActionMessage);}
 }finally{
   if(scheduleActionMessage==="Saving schedule to Firebase…")scheduleActionMessage="";
   scheduleSaveInProgress=false;
   renderSchedules();
 }
}
function renderScheduleRoster(){
 const root=$("scheduleRoster");if(!root)return;
 const selectedDate=$("scheduleWeekOf")?.value||state.scheduleWeekOf||today();
 const weekOf=mondayOfWeek(selectedDate);
 const days=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
 const escapeHtml=v=>String(v??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[ch]));
 const draft=scheduleMode==="create"?draftAssignmentsForWeek(weekOf):null;
 const viewingSavedWeek=scheduleMode==="scheduled"&&scheduleEditingWeek===weekOf&&hasSavedScheduleForWeek(weekOf);
 const context=`${scheduleMode}|${weekOf}|${scheduleEditingWeek}`;
 const summary=$("scheduleWeekSummary");
 if(summary)summary.innerHTML=`<strong>Schedule week:</strong><span>${prettyScheduleDate(weekOf)} – ${prettyScheduleDate(addDaysISO(weekOf,6))}</span>`;
 if(scheduleMode==="scheduled"&&!viewingSavedWeek){
   root.innerHTML='<div class="schedule-editor-empty"><strong>No schedule loaded.</strong><span>Choose a saved week above to load its employee schedule.</span></div>';
   root.dataset.rosterContext="";return;
 }
 const slots=rosterEditContext===context?rosterEditSlots:null;
 const employees=rosterEmployees();
 const shifts=Object.values(window.BigGuysShifts.shifts);
 const valueFor=(employee,day)=>{
   const key=JSON.stringify([String(employee.id),day]);
   if(slots&&Object.prototype.hasOwnProperty.call(slots,key))return slots[key];
   const schedule=scheduleMode==="create"?draft?.[String(employee.id)]||{}:scheduleForEmployee(employee,weekOf,true);
   return rosterValue(schedule[day],schedule[day+"Shift"]||window.BigGuysShifts.defaultShift(employee).id);
 };
 const tone=value=>value==="off"?"off":value.endsWith("|08:00")?"early":value.endsWith("|09:00")?"late":"empty";
 const options=(selected)=>{
   const opt=(value,label)=>`<option value="${value}"${selected===value?" selected":""}>${escapeHtml(label)}</option>`;
   return opt("","Unassigned")+shifts.map((shift,i)=>`<optgroup label="Shift ${i+1} · ${shift.label}">${window.BigGuysShifts.sites.map(site=>opt(rosterValue(site,shift.id),DTR_SITES[site].name.split(" - ")[0]+" · "+(i===0?"8AM–6PM":"9AM–7PM"))).join("")}</optgroup>`).join("")+opt("off","Day Off");
 };
 const header=`<thead><tr><th class="unified-roster-slot" scope="col">Employee</th>${days.map((day,i)=>`<th scope="col"><span>${day}</span><small>${prettyScheduleDate(addDaysISO(weekOf,i))}</small></th>`).join("")}</tr></thead>`;
 const rows=employees.map(employee=>`<tr class="unified-roster-entry" data-employee-row="${escapeHtml(employee.id)}"><th class="unified-roster-slot" scope="row"><strong>${escapeHtml(employee.name||employee.id)}</strong><small>${escapeHtml(employee.id)}</small></th>${days.map(day=>{
   const value=valueFor(employee,day);
   return `<td class="site-roster-cell assignment-${tone(value)}"><select class="site-roster-select employee-assignment-select" data-roster-employee="${escapeHtml(employee.id)}" data-roster-day="${day}" aria-label="${escapeHtml(employee.name||employee.id)} · ${day} site and shift">${options(value)}</select></td>`;
 }).join("")}</tr>`).join("");
 const legend='<div class="roster-legend"><span class="roster-key early">8 AM – 6 PM</span><span class="roster-key late">9 AM – 7 PM</span><span class="roster-key off">Day Off</span><span class="roster-key empty">Unassigned</span></div>';
 const markup=legend+`<div class="table-scroll unified-roster-scroll" tabindex="0" role="region" aria-label="Weekly schedule, one employee per row"><table class="unified-roster-table employee-roster-table" aria-label="Weekly employee schedule">${header}<tbody>${rows||'<tr><td colspan="8" class="roster-empty">Add employees to create a schedule.</td></tr>'}</tbody></table></div>`;
 if(root.dataset.rosterContext===context&&root.dataset.rosterMarkup===markup&&root.querySelector('.employee-assignment-select'))return;
 root.dataset.rosterContext=context;root.dataset.rosterMarkup=markup;root.innerHTML=markup;
 root.querySelectorAll('.employee-assignment-select').forEach(sel=>sel.addEventListener('change',()=>{
   const cell=sel.closest('.site-roster-cell');
   if(cell){cell.classList.remove("assignment-early","assignment-late","assignment-off","assignment-empty");cell.classList.add("assignment-"+tone(sel.value));}
   rosterEditContext=context;rosterEditSlots={};
   root.querySelectorAll('.employee-assignment-select').forEach(input=>{rosterEditSlots[rosterSlotKey(input)]=input.value;});
   if(scheduleMode==="create")captureCurrentScheduleDraft(weekOf);
 }));
}

function scrollContainerKey(el,i=0){
 const host=el.closest('[id]');
 if(el.dataset.scrollKey)return el.dataset.scrollKey;
 if(el.id)return `id:${el.id}`;
 if(host?.id)return `host:${host.id}:${el.className||''}`;
 const cls=String(el.className||'').replace(/\s+/g,'-');
 return `scroll:${cls}:${i}`;
}
function getHorizontalScrollContainers(){
 const seen=new Set(),out=[];
 ['.table-scroll','.dtr-table-wrap','.report-box','.sales-period-table','#employeeTable'].forEach(sel=>document.querySelectorAll(sel).forEach(el=>{
   const unified=el.classList.contains("unified-roster-scroll")||el.classList.contains("unified-attendance-scroll");
   if(seen.has(el)||el.classList.contains("benefit-table-scroll")||(el.scrollWidth<=el.clientWidth&&(!unified||el.scrollHeight<=el.clientHeight)))return;
   seen.add(el);out.push(el);
 }));
 return out;
}
function preserveTableScrollPositions(){
 const positions={};
 getHorizontalScrollContainers().forEach((el,i)=>{const key=scrollContainerKey(el,i);el.dataset.scrollKey=key;positions[key]={left:el.scrollLeft,top:el.scrollTop};});
 return positions;
}
function restoreTableScrollPositions(positions){
 if(!positions)return;
 const restore=()=>getHorizontalScrollContainers().forEach((el,i)=>{const key=scrollContainerKey(el,i);if(Object.prototype.hasOwnProperty.call(positions,key)){const {left,top}=positions[key];el.scrollLeft=left;el.scrollTop=top;requestAnimationFrame(()=>{el.scrollLeft=left;el.scrollTop=top;});}});
 restore();requestAnimationFrame(restore);setTimeout(restore,60);
}
function bindHorizontalScrollPersistence(){
 getHorizontalScrollContainers().forEach((el,i)=>{
   const key=scrollContainerKey(el,i);el.dataset.scrollKey=key;
   if(el.dataset.scrollPersistenceBound==='1')return;
   el.dataset.scrollPersistenceBound='1';
   el.addEventListener('scroll',()=>{try{sessionStorage.setItem('bigguys_scroll_'+key,String(el.scrollLeft));}catch(e){}},{passive:true});
   try{const saved=Number(sessionStorage.getItem('bigguys_scroll_'+key));if(Number.isFinite(saved)&&saved>0)requestAnimationFrame(()=>{el.scrollLeft=saved;});}catch(e){}
 });
}
function renderSettings(){
 const select=$("settingsEmployee"); if(!select)return;
 const current=select.value;
 select.innerHTML='<option value="">Select Employee</option>'+state.employees.map(e=>`<option value="${e.id}">${e.name} — ${e.id}</option>`).join("");
 if(state.employees.some(e=>String(e.id)===String(current)))select.value=current;
 const e=state.employees.find(x=>String(x.id)===String(select.value));
 const wrap=$("employeeOffDays"); if(!wrap)return;
 const selected=new Set(employeeOffDays(e));
 wrap.innerHTML=WEEKDAYS.map(day=>`<label class="off-day-option ${selected.has(day)?"selected":""}"><input type="checkbox" value="${day}" ${selected.has(day)?"checked":""}><span>${day}</span></label>`).join("");
 wrap.querySelectorAll('input[type="checkbox"]').forEach(input=>input.addEventListener("change",()=>input.closest(".off-day-option")?.classList.toggle("selected",input.checked)));
 $("offDaysSummary").innerHTML=e?`<strong>${e.name}</strong><span>${selected.size?Array.from(selected).join(" • "):"No regular days off selected."}</span>`:"Select an employee to configure days off.";
}
function refresh(){
 // Keep native dropdowns mounted while the user is choosing an option.
 if(document.activeElement?.tagName==="SELECT")return;
 const __scrollPositions=preserveTableScrollPositions();
 syncStateFromStorage();
 const d=today(),ds=state.sales.filter(x=>x.date===d),totalSales=ds.reduce((t,x)=>t+Number(x.amount||0),0);
 if($("salesTotal"))$("salesTotal").textContent=money(totalSales);
 if($("carsWashed"))$("carsWashed").textContent=ds.filter(x=>String(x.category||"").toLowerCase()==="carwash"||(!x.category&&/carwash|wash/i.test(x.note||""))).length;
 if($("employeeTotal"))$("employeeTotal").textContent=state.employees.length;
 if($("payrollTotal"))$("payrollTotal").textContent=money(state.employees.reduce((t,e)=>t+pay(e,d),0));
 const attendanceGroups=attendanceShiftGroups(state.employees,d);
 $("overviewAttendance").innerHTML=groupedAttendanceTable(attendanceGroups,["#","Employee","Shift","Clock In","Status","Sales","Commission","Daily Pay"],({employee:e,record:a,index:i})=>{const sales=state.sales.filter(x=>x.employeeId===e.id&&x.date===d).reduce((t,x)=>t+Number(x.amount||0),0);return[i+1,e.name,employeeShiftLabel(e,d,a),a?.clockIn||"—",statusBadge(displayedAttendanceStatus(e,d,a)),money(sales),money(sales*effectiveCommissionRate(e,d,a?.status||"awol")),money(pay(e,d))]});
 renderAttendanceAdmin(attendanceDateValue());
 $("employeeTable").innerHTML=table(state.employees.map(e=>[e.id,e.name,window.BigGuysShifts.defaultShift(e).label,employeeShiftLabel(e,d,attendanceForEmployeeDate(e.id,d)),scheduledSiteName(e,d),state.faces[e.id]?"Enrolled":"Not enrolled",`<button type="button" class="edit-regular-start">EDIT SHIFT</button> <button class="history-employee" data-id="${e.id}">HISTORY</button> <button class="face-employee" data-id="${e.id}">FACE</button> <button class="delete-employee" data-id="${e.id}">DELETE</button>`]),["ID","Name","Default shift","Today's shift","Today's Site","Face","Action"]);
 $("employeeTable").querySelectorAll(".edit-regular-start").forEach((button,index)=>{
   const employee=state.employees[index];
   button.onclick=()=>openAdminTimeEditor(employee);
 });
 document.querySelectorAll(".history-employee").forEach(btn=>btn.onclick=()=>showEmployeeHistory(btn.dataset.id));
document.querySelectorAll(".face-employee").forEach(btn=>btn.onclick=()=>openEnrollmentModal(btn.dataset.id));
document.querySelectorAll(".delete-employee").forEach(btn=>btn.onclick=()=>deleteEmployee(btn.dataset.id));
 refreshDtrSelector();
 renderSettings();
 const opts=state.employees.map(e=>`<option value="${e.id}">${e.name} (${e.id})</option>`).join("");
 ["saleEmployee","enrollEmployee"].forEach(id=>{
   const select=$(id);if(!select||select.dataset.employeeOptions===opts)return;
   const selected=select.value;select.innerHTML=opts;select.dataset.employeeOptions=opts;
   if([...select.options].some(option=>option.value===selected))select.value=selected;
 });
 $("salesTable").innerHTML=table(state.sales.slice().reverse().map(s=>[s.date,state.employees.find(e=>e.id===s.employeeId)?.name||s.employeeId,money(s.amount),s.note||"—"]),["Date","Employee","Amount","Service / Note"]);
 wrapAllTableScrolls();
 bindHorizontalScrollPersistence();
 renderPayroll();
 if(!$("incentives")?.classList.contains("hidden"))renderIncentives();
 if(!$("thirteenthPay")?.classList.contains("hidden"))renderThirteenth();
 const top=state.employees.map(e=>({name:e.name,sales:state.sales.filter(s=>s.date===d&&s.employeeId===e.id).reduce((t,s)=>t+Number(s.amount||0),0)})).filter(x=>x.sales>0).sort((a,b)=>b.sales-a.sales);
 $("topSalesToday").innerHTML=table(top.slice(0,6).map((x,i)=>[i+1,x.name,money(x.sales)]),["#","Employee","Sales"]);
 $("employeeTypeSummary").innerHTML=table([["Active employees",state.employees.length],["Scheduled today",state.employees.filter(e=>!!scheduledSiteId(e,d)).length],["Worked today",state.employees.filter(e=>isWorkedAttendance(attendanceForEmployeeDate(e.id,d))).length]],["Status","Count"]);
 $("recentSales").innerHTML=table(state.sales.slice().reverse().slice(0,6).map(s=>[new Date((s.date||d)+"T"+(s.time||"12:00") ).toLocaleTimeString("en-PH",{hour:"numeric",minute:"2-digit"}),s.note||"Carwash",money(s.amount)]),["Time","Service","Amount"]);
 refreshDashboardCharts();refreshRightPanel();if(!$('sales').classList.contains('hidden'))renderSalesPage('daily');if(!$('reports').classList.contains('hidden'))makeReport(currentReportView);
 restoreTableScrollPositions(__scrollPositions);
 bindHorizontalScrollPersistence();
}
async function loadModels(){
 if(modelsReady)return true;
 if(typeof faceapi==="undefined"){
   $("enrollStatus").textContent="Face recognition library did not load. Refresh the page.";
   return false;
 }
 $("enrollStatus").textContent="Loading face recognition model…";
 for(const url of MODEL_URLS){
   try{
     await Promise.all([
       faceapi.nets.tinyFaceDetector.loadFromUri(url),
       faceapi.nets.faceLandmark68TinyNet.loadFromUri(url),
       faceapi.nets.faceRecognitionNet.loadFromUri(url)
     ]);
     modelsReady=true;
     $("enrollStatus").textContent="Face recognition ready.";
     return true;
   }catch(e){ console.warn("Face model source failed:",url,e); }
 }
 $("enrollStatus").textContent="Could not load face models. Check your internet connection and refresh.";
 return false;
}
if($("empHireDate")){
 $("empHireDate").value=today();
 $("empHireDate").addEventListener("change",updateEmployeeIdPreview);
 updateEmployeeIdPreview();
}

// Separate admin-only inbox; it never adds a pending submission to state.sales.
let faceSubmissionRows=[],faceSubmissionUnsubscribe=null,faceSubmissionWatchGeneration=0;
const faceApprovalBusy=new Set();
let faceApprovalConnected=false,faceApprovalMessage="Connecting to sales submissions…";
function faceApprovalElement(tag,text,className){
 const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;
}
function faceSubmittedMillis(row){
 const ts=row.submittedAt;return ts?.toMillis?.()||0;
}
function dailySalesSummaryTotals(date,sales,submissions){
 const official=sales.filter(r=>r.date===date),requests=submissions.filter(r=>r.date===date);
 const total=(rows,key)=>rows.reduce((sum,r)=>sum+Math.round(Number(r[key]||0)*100),0)/100;
 const pending=requests.filter(r=>r.status==="pending"),approved=requests.filter(r=>r.status==="approved"),rejected=requests.filter(r=>r.status==="rejected");
 return {count:official.length,sales:total(official,"amount"),pendingCount:pending.length,pendingAmount:total(pending,"amount"),approvedCount:approved.length,rejectedCount:rejected.length,requestCount:requests.length};
}
function renderDtrSalesSummary(date){
 const host=$("dtrSalesSummary");if(!host)return;
 const s=dailySalesSummaryTotals(date,state.sales,faceSubmissionRows);
 const expenses=totalExpensesForDate(date),remitted=totalRemittanceForDate(date),expected=s.sales-expenses;
 const commission=state.employees.reduce((sum,e)=>sum+commissionFor(e,date),0),payroll=state.employees.reduce((sum,e)=>sum+pay(e,date),0);
 const cards=[["Official sales",money(s.sales),s.count+" logged transactions","approved"],["Pending approval",faceApprovalConnected?money(s.pendingAmount):"—",faceApprovalConnected?s.pendingCount+" pending submissions":"Live status unavailable","pending"],["Expenses",money(expenses),"Official sales expenses",""],["Expected remittance",money(expected),"Sales less expenses",""],["Actual remittance",money(remitted),money(Math.abs(remitted-expected))+(remitted<expected?" short":remitted>expected?" over":" balanced"),""],["Total commission",money(commission),"Based on employee attendance",""],["Total daily pay",money(payroll),"Existing payroll calculation",""]];
 host.innerHTML=cards.map(([label,value,detail,tone])=>`<div class="sale-summary-stat ${tone}"><span>${label}</span><strong>${value}</strong><small>${detail}</small></div>`).join("");
 $("dtrSalesSummaryDate").textContent=date;
 $("dtrSalesSummaryStatus").textContent=faceApprovalConnected?`${s.requestCount} face-scan submissions · ${s.approvedCount} approved · ${s.pendingCount} pending · ${s.rejectedCount} rejected. Pending and rejected submissions are excluded from official totals.`:"Approval counts unavailable until Firebase connects. Official totals use the Daily Sales Log.";
}
function renderFaceSalesApprovals(){
 const list=$("faceApprovalList"),history=$("faceApprovalHistory"),status=$("faceApprovalStatus");
 if(!list||!history||!status)return;
 if($("dtrSalesSummary"))renderDtrSalesSummary(attendanceDateValue());
 const pending=faceSubmissionRows.filter(r=>r.status==="pending").sort((a,b)=>faceSubmittedMillis(b)-faceSubmittedMillis(a));
 const unavailable=!faceApprovalConnected&&faceApprovalMessage.startsWith("Sales approvals unavailable");
 const countLabel=faceApprovalConnected?`${pending.length} pending`:unavailable?"Unavailable":"Connecting…";
 const countState=faceApprovalConnected?(pending.length?"pending":"clear"):unavailable?"error":"loading";
 for(const id of ["faceApprovalCount","faceApprovalSideCount"]){
  const count=$(id);count.textContent=countLabel;count.dataset.state=countState;
 }
 status.textContent=faceApprovalMessage||(!pending.length?"No pending sales submissions.":"");
 status.dataset.state=unavailable||faceApprovalMessage.startsWith("Decision could not be confirmed")||faceApprovalMessage.startsWith("The employee is no longer active")?"error":!faceApprovalConnected||faceApprovalMessage==="Saving decision…"?"loading":/^(Approved|Rejected) —/.test(faceApprovalMessage)?"success":!pending.length&&!faceApprovalMessage?"empty":"info";
 const detail=(label,value)=>{
  const group=faceApprovalElement("div",undefined,"face-approval-detail");
  group.append(faceApprovalElement("span",label),faceApprovalElement("strong",value));return group;
 };
 const buildRow=(row,review)=>{
  const card=faceApprovalElement("article",undefined,"face-approval-row"),main=faceApprovalElement("div",undefined,"face-approval-main");
  const employee=state.employees.find(e=>String(e.id)===String(row.employeeId));
  const employeeName=employee?.name||row.employeeId;
  main.append(faceApprovalElement("strong",employeeName,"face-approval-name"));
  main.append(faceApprovalElement("span",`${row.employeeId} · ${row.date} ${row.time}`,"face-approval-meta"));
  main.append(faceApprovalElement("span",`${siteLabel(row.siteId)} · ${row.category}`,"face-approval-meta"));
  const amount=faceApprovalElement("div",undefined,"face-approval-total");
  amount.append(faceApprovalElement("span","Sales amount"),faceApprovalElement("strong",money(row.amount),"face-approval-amount"));
  const details=faceApprovalElement("div",undefined,"face-approval-details");
  details.append(detail("Remittance",money(row.remittance)),detail("Expenses",money(row.expense)));
  card.append(main,amount,details);
  if(review){
   const controls=faceApprovalElement("div",undefined,"face-approval-actions");
   for(const [decision,label] of [["rejected","Reject"],["approved","Approve"]]){
    const button=faceApprovalElement("button",label,decision==="approved"?"face-approve":"face-reject");
    button.type="button";button.disabled=faceApprovalBusy.has(row.id)||!faceApprovalConnected;
    button.setAttribute("aria-label",`${label} sale for ${employeeName} (${money(row.amount)})`);
    button.onclick=()=>reviewFaceSale(row,decision);controls.append(button);
   }
   card.append(controls);
  }else{
   card.append(faceApprovalElement("span",row.status==="approved"?"Approved":"Rejected",`face-approval-state ${row.status}`));
  }
  return card;
 };
 list.replaceChildren(...pending.map(row=>buildRow(row,true)));
 const reviewed=faceSubmissionRows.filter(r=>["approved","rejected"].includes(r.status)).sort((a,b)=>(b.reviewedAt?.toMillis?.()||0)-(a.reviewedAt?.toMillis?.()||0)).slice(0,20);
 history.replaceChildren(...(reviewed.length?reviewed.map(row=>buildRow(row,false)):[faceApprovalElement("p","No reviewed submissions yet.","face-approval-history-empty")]));
}
async function reviewFaceSale(row,decision){
 if(!faceApprovalConnected||faceApprovalBusy.has(row.id)||!window.BigGuysCloud?.isAdmin())return;
 const employee=state.employees.find(e=>String(e.id)===String(row.employeeId));
 if(decision==="approved"&&!employee){faceApprovalMessage="The employee is no longer active. Reject or resolve this request.";renderFaceSalesApprovals();return;}
 const similar=state.sales.some(s=>String(s.employeeId)===String(row.employeeId)&&s.date===row.date&&Number(s.amount)===Number(row.amount)&&s.category===row.category&&Number(s.remittance||0)===Number(row.remittance)&&Number(s.expense||0)===Number(row.expense));
 const extra=decision==="approved"&&similar?"\n\nA matching sale already exists in the Daily Sales Log. Verify that this is a separate transaction before approving.":"";
 if(!confirm(`${decision==="approved"?"Approve":"Reject"} ${money(row.amount)} for ${employee?.name||row.employeeId} on ${row.date}?${extra}`))return;
 faceApprovalBusy.add(row.id);faceApprovalMessage="Saving decision…";renderFaceSalesApprovals();
 try{
  const result=await BigGuysCloud.decideSalesSubmission(row.id,decision);
  faceSubmissionRows=faceSubmissionRows.map(r=>r.id===row.id?{...r,status:result.status}:r);
  faceApprovalMessage=result.status==="approved"?"Approved — added to the employee’s Daily Sales Log.":"Rejected — no sale was recorded.";
 }catch(err){
  console.warn("Sales review failed:",err);faceApprovalMessage=`Decision could not be confirmed: ${err?.message||err}. Retry or wait for the live status.`;
 }finally{faceApprovalBusy.delete(row.id);renderFaceSalesApprovals();}
}
function stopFaceSalesApprovals(){
 faceSubmissionWatchGeneration++;faceSubmissionUnsubscribe?.();faceSubmissionUnsubscribe=null;
 faceSubmissionRows=[];faceApprovalConnected=false;faceApprovalBusy.clear();faceApprovalMessage="Connecting to sales submissions…";renderFaceSalesApprovals();
}
async function startFaceSalesApprovals(){
 stopFaceSalesApprovals();const generation=faceSubmissionWatchGeneration;
 try{
  const stop=await BigGuysCloud.watchSalesSubmissions(rows=>{
   if(generation!==faceSubmissionWatchGeneration)return;
   faceSubmissionRows=rows;faceApprovalConnected=true;
   if(faceApprovalMessage==="Connecting to sales submissions…"||faceApprovalMessage.startsWith("Sales approvals unavailable"))faceApprovalMessage="";
   renderFaceSalesApprovals();
  },err=>{
   if(generation!==faceSubmissionWatchGeneration)return;
   faceApprovalConnected=false;faceApprovalMessage=`Sales approvals unavailable: ${err?.message||err}. Check the published Firestore rules and refresh.`;renderFaceSalesApprovals();
  });
  if(generation!==faceSubmissionWatchGeneration)stop();else faceSubmissionUnsubscribe=stop;
 }catch(err){
  if(generation!==faceSubmissionWatchGeneration)return;
  faceApprovalConnected=false;faceApprovalMessage=`Sales approvals unavailable: ${err?.message||err}`;renderFaceSalesApprovals();
 }
}
$("faceApprovalsShortcut")?.addEventListener("click",()=>{activateTab("overview");$("faceSalesApprovals")?.scrollIntoView({behavior:"smooth",block:"start"});});
// Restore a valid Firebase admin session without interrupting the dashboard.
function showAdminDashboard(){
 $("adminLogin").classList.add("hidden");
 $("dashboard").classList.remove("hidden");
 document.body.classList.add("logged-in");
 $("loginError").textContent="";
 refresh();startClock();
}
function startAdminCloudSync(){
 void startFaceSalesApprovals();
 BigGuysCloud.init(state,remote=>{
  const drafts=preserveScheduleDrafts();state=remote;state.scheduleDrafts=drafts;cacheState();scheduleModeInitialized=false;refresh();renderFaceSalesApprovals();renderSchedules();
 },'admin').then(ok=>{if(ok)void ensureAutomaticAbsences();}).catch(err=>console.error("Background Firestore sync failed:",err));
}
async function restoreAdminSession(){
 try{
  const user=await BigGuysCloud.restoreAdminSession();
  if(user){showAdminDashboard();startAdminCloudSync();}
  else $("adminLogin").classList.remove("hidden");
 }catch(err){
  console.warn("Admin session restoration failed:",err);
  $("adminLogin").classList.remove("hidden");
 }
}
restoreAdminSession();
$("loginBtn").onclick=async()=>{
  const email=$("adminEmail").value.trim(),password=$("adminPassword").value;
  $("loginBtn").disabled=true;$("loginError").textContent="Signing in…";
  try{
    if(!window.BigGuysCloud?.configured)throw new Error("Firebase is not configured.");
    if(email!==ADMIN_EMAIL)throw new Error("This account is not authorized as the Big Guy's administrator.");
    await BigGuysCloud.adminLogin(email,password);
    showAdminDashboard();
    startAdminCloudSync();
  }catch(err){
    console.error(err);
    $("loginError").textContent=err?.message||"Invalid admin email or password.";
  }finally{$("loginBtn").disabled=false;}
};
$("logoutBtn").onclick=async()=>{
  stopFaceSalesApprovals();
  try{sessionStorage.removeItem(FACE_SCAN_SESSION_KEY);}catch(e){}
  try{await BigGuysCloud.adminLogout();}catch(e){console.warn(e)}
  $("dashboard").classList.add("hidden");$("adminLogin").classList.remove("hidden");$("adminPassword").value="";document.body.classList.remove("logged-in");
};
$("employeeForm").onsubmit=async e=>{
 e.preventDefault();
 const btn=e.target.querySelector('button[type="submit"]');
 const first=$("empFirstName").value.trim(),last=$("empLastName").value.trim();
 if(!first||!last)return;
 if(btn){btn.disabled=true;btn.textContent='SAVING EMPLOYEE…';}
 try{
   await window.BigGuysCloud?.init?.(state,remote=>{
     state=remote;
     cacheState();
   },'admin');
   const hireDate=$("empHireDate").value||today();
   const id=window.BigGuysCloud?.reserveEmployeeId ? await window.BigGuysCloud.reserveEmployeeId(hireDate) : nextEmployeeId(hireDate);
   const employee={id,firstName:first,lastName:last,name:`${first} ${last}`.trim(),type:"commission",start:$("empStart").value,shiftId:$("empStart").value,hireDate,siteId:"",weeklySchedules:{},weeklySchedule:{Monday:"",Tuesday:"",Wednesday:"",Thursday:"",Friday:"",Saturday:"",Sunday:""},offDays:[]};
   state.employees.push(employee);
   cacheState();
   if(window.BigGuysCloud?.saveEmployee){
     state=await window.BigGuysCloud.saveEmployee(employee);
     cacheState();
   }else{
     await syncAdminNow();
   }
   e.target.reset();
   $("empStart").value='08:00';
   $("empHireDate").value=today();
   updateEmployeeIdPreview();
   refresh();
   openEnrollmentModal(id);
 }catch(err){
   console.error('Employee creation failed:',err);
   alert('Employee was not fully saved. Please check the Firebase connection and try again.');
 }finally{
   if(btn){btn.disabled=false;btn.textContent='ADD EMPLOYEE & ENROLL FACE';}
 }
};
$("salesForm").onsubmit=async e=>{e.preventDefault();const now=new Date();const sale={id:(crypto.randomUUID?crypto.randomUUID():`sale_${Date.now()}_${Math.random().toString(36).slice(2)}`),date:today(),time:now.toTimeString().slice(0,8),createdAtISO:now.toISOString(),employeeId:$("saleEmployee").value,amount:Number($("saleAmount").value||0),remittance:Number($("saleRemittance").value||0),expense:Number($("saleExpense").value||0),category:$("saleCategory").value,note:"",paymentMethod:"Cash"};if(sale.amount<0||sale.remittance<0||sale.expense<0){alert('Please enter valid amounts.');return;}state.sales.push(sale);try{if(window.BigGuysCloud?.saveSale){state=await window.BigGuysCloud.saveSale(sale);}else{state=await save();}cacheState();try{const f=dailyFinancials(sale.date);await saveReportRecord(sale.date,{cash:f.cash,expenses:f.expenses,cashRemitted:f.cashRemitted,expectedRemittance:f.expected,short:f.short,over:f.over,lastSaleAtISO:sale.createdAtISO});}catch(reportErr){console.warn("Automatic report snapshot failed:",reportErr);}e.target.reset();$("salesViewDate").value=sale.date;refresh()}catch(err){console.error(err);alert(`Sale cloud save failed: ${err?.code||err?.message||err}`)}};
document.querySelectorAll(".tabs button").forEach(btn=>btn.onclick=()=>{document.querySelectorAll(".tabs button").forEach(x=>x.classList.remove("active"));btn.classList.add("active");document.querySelectorAll(".tab-panel").forEach(x=>x.classList.add("hidden"));$(btn.dataset.tab).classList.remove("hidden")});
let enrollmentRunning=false,enrollmentSamples=[];
const ENROLL_STEPS=[
  {name:"Normal face",instruction:"Look straight at the camera with your face centered."},
  {name:"Slight left",instruction:"Turn your face slightly to the LEFT."},
  {name:"Slight right",instruction:"Turn your face slightly to the RIGHT."},
  {name:"Slight up/down",instruction:"Tilt your face slightly UP, then slightly DOWN."},
  {name:"Normal expression",instruction:"Return to center with a natural, relaxed expression."}
];
let enrollmentStep=0;
function normalizeFaceRecords(value){
 if(!value)return [];
 if(Array.isArray(value)&&value.length&&Array.isArray(value[0]))return value;
 if(Array.isArray(value))return [value];
 return [];
}
function averageDescriptor(samples){
 const len=samples[0].length,avg=new Array(len).fill(0);
 for(const sample of samples)for(let i=0;i<len;i++)avg[i]+=sample[i];
 for(let i=0;i<len;i++)avg[i]/=samples.length;
 return avg;
}
function enrollmentFaceIsInsideOval(d){
 const video=$("enrollCamera"),w=video.videoWidth||720,h=video.videoHeight||720,box=d.detection.box;
 const cx=(box.x+box.width/2)/w,cy=(box.y+box.height/2)/h;
 const rx=.23,ry=.40;
 const ellipse=((cx-.5)**2)/(rx**2)+((cy-.50)**2)/(ry**2);
 const faceHeight=box.height/h,faceWidth=box.width/w;
 return ellipse<=1&&faceHeight>=.22&&faceHeight<=.82&&faceWidth>=.14&&faceWidth<=.72;
}
function facePoseForStep(d,step){
 const pos=d?.landmarks?.positions||[];
 if(pos.length<68)return true;
 const nose=pos[30], leftEye=pos[36], rightEye=pos[45], chin=pos[8], brow=pos[27];
 const eyeMidX=(leftEye.x+rightEye.x)/2, eyeDist=Math.max(1,Math.abs(rightEye.x-leftEye.x));
 const yaw=(nose.x-eyeMidX)/eyeDist;
 const faceVertical=Math.max(1,chin.y-brow.y);
 const pitch=(nose.y-(brow.y+faceVertical*.45))/faceVertical;
 if(step===0||step===4)return Math.abs(yaw)<.16;
 if(step===1)return yaw<-.08;
 if(step===2)return yaw>.08;
 if(step===3)return Math.abs(yaw)<.22 && pitch<.20;
 return true;
}
async function captureEnrollmentSample(id,step){
 const d=await faceapi.detectSingleFace($("enrollCamera"),new faceapi.TinyFaceDetectorOptions({inputSize:416,scoreThreshold:.45})).withFaceLandmarks(true).withFaceDescriptor();
 if(!d)return false;
 const good=enrollmentFaceIsInsideOval(d) && facePoseForStep(d,step);
 const frame=$("enrollOvalFrame");
 frame?.classList.toggle("oval-green",good); frame?.classList.toggle("oval-red",!good);
 if(!good)return false;
 const descriptor=Array.from(d.descriptor);
 if(descriptor.length!==128||descriptor.some(v=>!Number.isFinite(Number(v))))return false;
 enrollmentSamples.push(descriptor);
 const next=enrollmentSamples.length;
 $("enrollResult").innerHTML=`<div class="result success enrollment-progress"><strong>${ENROLL_STEPS[step].name}</strong><br>Sample ${next}/5 captured ✓<br><small>${next<5?ENROLL_STEPS[next].instruction:"All 5 face samples captured. Saving to Firebase…"}</small></div>`;
 return true;
}
function stopEnrollmentCamera(){
 if(enrollStream){enrollStream.getTracks().forEach(t=>t.stop());enrollStream=null;}
 const v=$("enrollCamera");if(v)v.srcObject=null;
}
function setEnrollmentRetryVisible(show){const b=$("retryEnrollment");if(b)b.classList.toggle("hidden",!show);}
function closeEnrollmentModal(){
 stopEnrollmentCamera();
 enrollmentRunning=false;
 setEnrollmentRetryVisible(false);
 $("enrollmentModal")?.classList.add('hidden');
}
async function runAutoEnrollment(){
 const id=$("enrollEmployee").value;if(!id||enrollmentRunning)return false;
 setEnrollmentRetryVisible(false);
 enrollmentRunning=true;enrollmentSamples=[];enrollmentStep=0;
 $("enrollStatus").textContent=`Step 1/5 — ${ENROLL_STEPS[0].instruction}`;
 $("enrollResult").innerHTML=`<div class="result success enrollment-progress"><strong>${ENROLL_STEPS[0].name}</strong><br><small>${ENROLL_STEPS[0].instruction}</small></div>`;
 for(enrollmentStep=0;enrollmentStep<ENROLL_STEPS.length&&enrollmentRunning;enrollmentStep++){
   let captured=false, attempts=0;
   $("enrollStatus").textContent=`Step ${enrollmentStep+1}/5 — ${ENROLL_STEPS[enrollmentStep].instruction}`;
   while(!captured&&attempts<80&&enrollmentRunning){
     attempts++;
     try{captured=await captureEnrollmentSample(id,enrollmentStep);}catch(err){console.warn('Enrollment detection error:',err);}
     if(!captured)$("enrollStatus").textContent=`🔴 Step ${enrollmentStep+1}/5 — ${ENROLL_STEPS[enrollmentStep].instruction}`;
     else if(enrollmentStep<4)$("enrollStatus").textContent=`🟢 Step ${enrollmentStep+1}/5 captured — now: ${ENROLL_STEPS[enrollmentStep+1].instruction}`;
     await new Promise(r=>setTimeout(r,350));
   }
   if(!captured){
     $("enrollStatus").textContent="Enrollment paused — please reposition and try again.";
     $("enrollResult").innerHTML='<div class="result late-result">Could not capture this required face position. Keep your face inside the oval and follow the instruction.</div>';
     enrollmentRunning=false;
    setEnrollmentRetryVisible(true);
    return false;
   }
   await new Promise(r=>setTimeout(r,500));
 }
 if(enrollmentSamples.length===5){
   state.faces[id]=enrollmentSamples;
   state.faceUpdatedAt=state.faceUpdatedAt||{};state.faceUpdatedAt[id]=new Date().toISOString();cacheState();
   try{
     let lastErr=null,confirmed=false;
     for(let attempt=1;attempt<=5&&!confirmed;attempt++){
       try{
         if(window.BigGuysCloud?.saveFaceEnrollment)state=await window.BigGuysCloud.saveFaceEnrollment(id,enrollmentSamples);else await syncAdminNow();
         // Keep the just-confirmed samples visible locally even if a realtime listener
         // delivers an older collection snapshot during the same save cycle.
         state.faces=state.faces&&typeof state.faces==='object'?state.faces:{};
         state.faces[id]=enrollmentSamples.map(sample=>Array.from(sample));
         state.faceUpdatedAt=state.faceUpdatedAt&&typeof state.faceUpdatedAt==='object'?state.faceUpdatedAt:{};
         state.faceUpdatedAt[id]=new Date().toISOString();
         cacheState();
         const enrolledEmployee=state.employees.find(e=>String(e.id)===String(id));
         confirmed=Array.isArray(state.faces?.[id])&&state.faces[id].length>=5&&enrolledEmployee?.faceEnrolled===true;
         if(!confirmed)throw new Error('Firebase returned without confirming the enrolled face.');
       }catch(err){lastErr=err;if(attempt<5)await new Promise(r=>setTimeout(r,500*attempt));}
     }
     if(!confirmed)throw lastErr||new Error('Firebase did not confirm the face enrollment.');
     const employee=state.employees.find(e=>e.id===id);
     $("enrollStatus").textContent="✓ Employee enrolled successfully.";
     $("enrollResult").innerHTML=`<div class="enrolled-success"><div class="enrolled-check">✓</div><strong>EMPLOYEE ENROLLED</strong><span>${employee?.name||''}</span><small>${id} • 5 face samples saved to Firebase</small></div>`;
     refresh();
     setTimeout(()=>{closeEnrollmentModal();const nav=document.querySelector('.side-nav[data-tab="employees"]');if(nav)nav.click();const form=$("employeeForm");if(form){form.reset();$("empStart").value='08:00';$("empHireDate").value=today();updateEmployeeIdPreview();}$("empFirstName")?.focus();},1400);
     enrollmentRunning=false;return true;
   }catch(err){
     console.error('Face enrollment cloud save failed:',err);const detail=[err?.code,err?.message].filter(Boolean).join(' — ')||'Unknown Firebase error';
     $("enrollStatus").textContent="Cloud save could not be confirmed.";
     $("enrollResult").innerHTML=`<div class="result late-result">Face samples captured, but Firebase did not confirm the save.<br><small>${detail}</small></div>`;
     setEnrollmentRetryVisible(true);
   }
 }else{$("enrollStatus").textContent="Enrollment failed — all 5 face samples are required.";$("enrollResult").innerHTML='<div class="result late-result">All 5 guided face samples are required.</div>';setEnrollmentRetryVisible(true)}
 enrollmentRunning=false;return false;
}
async function startEnrollmentCamera(){
 if(!await loadModels())return false;
 try{
   stopEnrollmentCamera();
   enrollStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:720},height:{ideal:720}},audio:false});
   const video=$("enrollCamera");
   video.srcObject=enrollStream;
   await new Promise(resolve=>{
     if(video.readyState>=2)return resolve();
     video.onloadedmetadata=()=>resolve();
   });
   try{await video.play();}catch(e){}
   $("enrollStatus").textContent="Camera ready — position your face inside the oval.";
   return true;
 }catch(e){
   console.error(e);
   $("enrollStatus").textContent="Camera permission denied or unavailable. Please allow camera access and try again.";
   return false;
 }
}

async function openEnrollmentModal(id){
 const employee=state.employees.find(e=>e.id===id);
 if(!employee)return;
 const modal=$("enrollmentModal"),select=$("enrollEmployee");
 if(select){select.innerHTML=`<option value="${employee.id}">${employee.name} (${employee.id})</option>`;select.value=employee.id;}
 $("enrollmentEmployeeName").textContent=employee.name;
 $("enrollmentEmployeeId").textContent=employee.id;
 $("enrollmentEmployeeLabel").textContent="Position your face inside the oval. Enrollment will start automatically.";
 $("enrollResult").innerHTML='';
 setEnrollmentRetryVisible(false);
 $("enrollOvalFrame")?.classList.remove('oval-green');
 $("enrollOvalFrame")?.classList.add('oval-red');
 modal?.classList.remove('hidden');
 const cameraReady=await startEnrollmentCamera();
 if(cameraReady) await runAutoEnrollment();
}
$("startEnrollCamera").onclick=startEnrollmentCamera;
$("enrollFace").onclick=runAutoEnrollment;
$("retryEnrollment").onclick=async()=>{setEnrollmentRetryVisible(false);if(!enrollStream){const ready=await startEnrollmentCamera();if(!ready){setEnrollmentRetryVisible(true);return;}}await runAutoEnrollment();};
$("closeEnrollmentModal").onclick=closeEnrollmentModal;
$("enrollmentModal")?.querySelector('.enrollment-modal-backdrop')?.addEventListener('click',()=>{if(!enrollmentRunning)closeEnrollmentModal();});

function dtrMinutes(a){
 const start=a?.clockInAt?new Date(a.clockInAt):null, end=a?.clockOutAt?new Date(a.clockOutAt):null;
 if(start&&end&&!Number.isNaN(start.getTime())&&!Number.isNaN(end.getTime()))return Math.max(0,(end-start)/60000);
 if(a?.clockIn&&a?.clockOut){const [h1,m1,s1=0]=a.clockIn.split(":").map(Number),[h2,m2,s2=0]=a.clockOut.split(":").map(Number);return Math.max(0,(h2*60+m2+s2/60)-(h1*60+m1+s1/60));}
 return null;
}
function dtrHours(a){const mins=dtrMinutes(a);return mins==null?"—":(mins/60).toFixed(2)+" hrs";}
function payrollMonthValue(){ return $("payrollMonth")?.value || today().slice(0,7); }
function payrollDates(month){
 const [y,m]=month.split("-").map(Number); if(!y||!m)return [];
 const out=[]; const last=new Date(y,m,0).getDate();
 for(let d=1;d<=last;d++)out.push(`${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`);
 return out;
}
function renderPayroll(){
 const month=payrollMonthValue(); if($("payrollMonth"))$("payrollMonth").value=month;
 const dates=payrollDates(month);
 const rows=state.employees.map(e=>{
   let accumulated=0,days=0,totalSales=0,totalCommission=0;
   dates.forEach(date=>{
     const a=state.attendance.find(x=>String(x.employeeId)===String(e.id)&&x.date===date);
     if(!isWorkedAttendance(a))return;
     days++;
     const sales=state.sales.filter(x=>String(x.employeeId)===String(e.id)&&x.date===date).reduce((t,x)=>t+Number(x.amount||0),0);
     const commission=commissionFor(e,date);
     totalSales+=sales; totalCommission+=commission; accumulated+=pay(e,date);
   });
   return {e,days,totalSales,totalCommission,accumulated};
 }).sort((a,b)=>b.accumulated-a.accumulated||b.totalSales-a.totalSales);
 const total=rows.reduce((t,r)=>t+r.accumulated,0);
 const worked=rows.reduce((t,r)=>t+r.days,0);
 if($("payrollPeriodLabel"))$("payrollPeriodLabel").textContent=`${month} • ${dates[0]} to ${dates[dates.length-1]}`;
 if($("payrollSummary"))$("payrollSummary").innerHTML=`<div><span>Monthly Payroll</span><b>${money(total)}</b></div><div><span>Employees</span><b>${rows.length}</b></div><div><span>Work / Attendance Days</span><b>${worked}</b></div><div><span>Highest Accumulated</span><b>${money(rows[0]?.accumulated||0)}</b></div>`;
 renderBenefitTable("payrollTable",table(rows.map((r,i)=>[i+1,r.e.name,r.days,money(r.totalSales),money(r.totalCommission),money(r.accumulated)]),["#","Employee","Days Worked","Sales","Commission","Accumulated Pay"]),month);
 let running={}; const daily=[];
 dates.forEach(date=>state.employees.forEach(e=>{
   const a=state.attendance.find(x=>String(x.employeeId)===String(e.id)&&x.date===date); if(!isWorkedAttendance(a))return;
   const sales=state.sales.filter(x=>String(x.employeeId)===String(e.id)&&x.date===date).reduce((t,x)=>t+Number(x.amount||0),0);
   const rate=effectiveCommissionRate(e,date,a.status), commission=commissionFor(e,date), dailyPay=pay(e,date);
   running[e.id]=(running[e.id]||0)+dailyPay;
   daily.push([date,e.name,employeeShiftLabel(e,date,a),statusBadge(a.status),money(sales),`${Math.round(rate*100)}%`,money(dailyPay),money(running[e.id])]);
 }));
 daily.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
 const dailyHost=$("payrollDailyTable");
 if(dailyHost){
   const nextMarkup=daily.length?table(daily,["Date","Employee","Shift","Status","Sales","Commission %","Daily Pay","Accumulated"]):'<p class="muted">No actual work / attendance records for this month.</p>';
   const sameMonth=dailyHost.dataset.month===month;
   const top=sameMonth?dailyHost.scrollTop:0,left=sameMonth?dailyHost.scrollLeft:0;
   if(dailyHost.innerHTML!==nextMarkup)dailyHost.innerHTML=nextMarkup;
   dailyHost.dataset.month=month;
   dailyHost.scrollTop=top;dailyHost.scrollLeft=left;
 }
}
function priorCalendarDay(date){
 const d=new Date(date+"T00:00:00Z");d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10);
}
function benefitText(value){
 return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function cents(value){const n=Number(value);return Number.isFinite(n)?Math.round(n*100):0;}
function incentiveForDay(employee,date,record,asOf,scheduled,off){
 if(date<ATTENDANCE_START_DATE||date>asOf||isBeforeHire(employee,date))return null;
 const status=String(record?.status||"").toLowerCase();
 if(isWorkedAttendance(record)){
   const actual=displayedAttendanceStatus(employee,date,record);
   if(actual==="late")return {date,status:"Late",adjustment:-300,kind:"late"};
   if(actual==="early"||actual==="ontime")return {date,status:actual==="early"?"Early":"On time",adjustment:100,kind:"earned"};
   return {date,status:"Review attendance status",adjustment:0,kind:"review"};
 }
 if(status==="excuse"||record?.absenceFormSubmitted)return {date,status:"Absence form received / excused",adjustment:0,kind:"excused"};
 if(off||status==="off")return null;
 if(status==="absent"||status==="awol"){
   if(date>=asOf)return null;
   // Legacy automatic absences may have been generated even without a saved
   // schedule; only apply the adjustment when a shift or admin confirmation exists.
   if(record.autoAbsent&&!record.scheduledSiteId&&!scheduled&&!record.absenceConfirmed)
     return {date,status:"Review: automatic absence without verified schedule",adjustment:0,kind:"review"};
   return {date,status:"Absent — no form",adjustment:-500,kind:"absent"};
 }
 if(date<asOf&&scheduled)return {date,status:"Review: scheduled shift has no DTR record",adjustment:0,kind:"review"};
 return null;
}
const INCENTIVE_EQUIPMENT=[["chamois","Chamois"],["microfiber","Microfiber"],["shampooSponge","Shampoo sponge"],["towel","Towel"],["brush","Brush"],["detailingBrush","Detailing brush"]];
const EQUIPMENT_STATES=[["unchecked","Not checked"],["complete","Complete"],["missing","Missing"],["lost","Lost"]];
function monthlyEquipment(employee,month){
 const checked=employee.equipmentChecks?.[month]||{};
 const items=INCENTIVE_EQUIPMENT.map(([key,label])=>({key,label,status:EQUIPMENT_STATES.some(([v])=>v===checked[key])?checked[key]:"unchecked"}));
 return {items,complete:items.filter(i=>i.status==="complete").length,missing:items.filter(i=>i.status==="missing").length,lost:items.filter(i=>i.status==="lost").length,unchecked:items.filter(i=>i.status==="unchecked").length};
}
function monthlyUniform(employee,month,asOf=today()){
 const result={complete:0,missing:0,unchecked:0};
 for(const date of payrollDates(month)){
   if(date>asOf||date<ATTENDANCE_START_DATE||isBeforeHire(employee,date))continue;
   const record=attendanceForEmployeeDate(employee.id,date);
   if(!isWorkedAttendance(record))continue;
   const status=["complete","missing"].includes(record.uniformStatus)?record.uniformStatus:"unchecked";
   result[status]++;
 }
 return result;
}
function incentiveCheckBadge(status,label){return `<span class="incentive-check-badge check-${status}">${benefitText(label)}</span>`;}
const DAILY_EQUIPMENT_STATES=["complete","incomplete","missing","lost"];
function dailyEquipment(employee,date){
 const stored=employee.equipmentDailyChecks?.[date]||{};
 const items=INCENTIVE_EQUIPMENT.map(([key,label])=>({key,label,status:DAILY_EQUIPMENT_STATES.includes(stored[key])?stored[key]:"unchecked"}));
 const issues=items.filter(i=>["incomplete","missing","lost"].includes(i.status));
 return {items,issues,checked:items.filter(i=>i.status!=="unchecked").length,complete:items.filter(i=>i.status==="complete").length};
}
function equipmentSummary(employee,date,compact=false){
 const check=dailyEquipment(employee,date);
 const future=date>today()||date<ATTENDANCE_START_DATE||isBeforeHire(employee,date);
 const tone=check.issues.length?"issue":check.checked===6?"ok":"pending";
 const label=check.issues.length?check.issues.length+" incomplete":check.checked===6?"All 6 complete":"Mark equipment";
 const detail=check.issues.length?check.issues.map(i=>i.label+" · "+i.status).join(", "):check.checked===6?"Checked":"Not checked";
 return `<button type="button" class="equipment-check-btn equipment-status-control tone-${tone}${compact?" attendance-equipment-cell":""}" data-employee-id="${benefitText(employee.id)}" data-equipment-date="${date}" aria-label="Mark equipment for ${benefitText(employee.name)} on ${date}"${future?' disabled title="Date not eligible"':""}><span class="equipment-status-dot" aria-hidden="true"></span><span class="equipment-status-copy"><strong>${benefitText(label)}</strong><small>${benefitText(detail)}</small></span><svg class="equipment-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></button>`;
}
function equipmentMonthSummary(employee,month){
 const dates=Object.keys(employee.equipmentDailyChecks||{}).filter(d=>d.startsWith(month+"-")&&d<=today());
 const checks=dates.map(d=>dailyEquipment(employee,d)).filter(c=>c.checked);
 const issues=checks.reduce((sum,c)=>sum+c.issues.length,0);
 return `<button type="button" class="uniform-review-btn equipment-status-control tone-${issues?"issue":checks.length?"ok":"pending"}" data-employee-id="${benefitText(employee.id)}"><span class="equipment-status-dot" aria-hidden="true"></span><span class="equipment-status-copy"><strong>${checks.length} checked day${checks.length===1?"":"s"}</strong><small>${issues} incomplete item${issues===1?"":"s"} · Review days</small></span><span class="equipment-chevron" aria-hidden="true">›</span></button>`;
}
function uniformSummary(employee,month){
 const u=monthlyUniform(employee,month);
 return `<div class="incentive-check-cell">${incentiveCheckBadge("complete",u.complete+" complete")}${incentiveCheckBadge("missing",u.missing+" no uniform")}${u.unchecked?incentiveCheckBadge("unchecked",u.unchecked+" unchecked"):""}<button type="button" class="small-action uniform-review-btn" data-employee-id="${benefitText(employee.id)}">Review days</button></div>`;
}
function uniformDailyControl(employee,date){
 const record=attendanceForEmployeeDate(employee.id,date);
 if(!record?.id||!isWorkedAttendance(record))return "—";
 const value=["complete","missing"].includes(record.uniformStatus)?record.uniformStatus:"unchecked";
 return `<select class="incentive-uniform-select" data-record-id="${benefitText(record.id)}" data-current="${value}" data-state="${value}" aria-label="Uniform status for ${benefitText(employee.name)} on ${date}">${[["unchecked","Not checked"],["complete","Complete uniform"],["missing","No uniform"]].map(([v,label])=>`<option value="${v}"${v===value?" selected":""}>${label}</option>`).join("")}</select>`;
}
function openEquipmentChecklist(employeeId,date){
 const employee=state.employees.find(e=>String(e.id)===String(employeeId));
 if(!employee||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>today()||date<ATTENDANCE_START_DATE||isBeforeHire(employee,date))return;
 if($("incentiveEquipmentDialog"))return;
 const initial=dailyEquipment(employee,date).items;
 const dialog=document.createElement("dialog");dialog.id="incentiveEquipmentDialog";dialog.className="incentive-equipment-dialog daily-equipment-dialog";
 dialog.setAttribute("aria-labelledby","equipmentChecklistTitle");
 dialog.setAttribute("aria-describedby","equipmentChecklistNote");
 dialog.innerHTML=`<form><div class="equipment-dialog-head"><div><h2 id="equipmentChecklistTitle" tabindex="-1" autofocus>Daily equipment check</h2><p>${benefitText(employee.name)} · ${date}</p></div><button type="button" class="equipment-cancel equipment-close" aria-label="Close"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="equipment-dialog-body"><p class="equipment-dialog-note" id="equipmentChecklistNote">Select only items with an issue. Unmarked items are saved as complete.</p><div class="equipment-dialog-progress" aria-live="polite"></div><div class="equipment-item-list">${initial.map(i=>{const incomplete=["incomplete","missing","lost"].includes(i.status);return `<div class="equipment-item equipment-daily-item${incomplete?" flagged":""}"><label class="equipment-item-check"><input type="checkbox" name="${i.key}" ${incomplete?"checked":""}><span>${benefitText(i.label)}</span></label><span class="equipment-clear-state">No issue</span><select name="${i.key}Reason" aria-label="${benefitText(i.label)} condition" ${incomplete?"":"disabled"}><option value="incomplete"${i.status==="incomplete"?" selected":""}>Incomplete</option><option value="missing"${i.status==="missing"?" selected":""}>Missing</option><option value="lost"${i.status==="lost"?" selected":""}>Lost</option></select></div>`;}).join("")}</div><p class="equipment-dialog-error" role="status" hidden></p></div><div class="equipment-dialog-actions"><button type="button" class="equipment-cancel">Cancel</button><button type="submit" class="small-action equipment-save">Save daily check</button></div></form>`;
 document.body.append(dialog);
 dialog.querySelectorAll(".equipment-cancel").forEach(btn=>btn.onclick=()=>dialog.close());
 const updateProgress=()=>{
   const flagged=dialog.querySelectorAll('input[type="checkbox"]:checked').length;
   dialog.querySelector(".equipment-dialog-progress").innerHTML=`<span><strong>${6-flagged}/6</strong> complete when saved</span><span class="${flagged?"progress-flagged":""}">${flagged} flagged</span>`;
 };
 dialog.querySelectorAll('input[type="checkbox"]').forEach(box=>box.onchange=()=>{const field=dialog.querySelector(`select[name="${box.name}Reason"]`);field.disabled=!box.checked;box.closest(".equipment-daily-item").classList.toggle("flagged",box.checked);updateProgress();});
 updateProgress();
 dialog.addEventListener("close",()=>dialog.remove(),{once:true});
 let saving=false;
 dialog.addEventListener("cancel",ev=>{if(saving)ev.preventDefault();});
 dialog.querySelector("form").onsubmit=async ev=>{
   ev.preventDefault();if(saving)return;
   const changes={},expected={};
   for(const item of initial){const box=dialog.querySelector(`input[name="${item.key}"]`);changes[item.key]=box.checked?dialog.querySelector(`select[name="${item.key}Reason"]`).value:"complete";expected[item.key]=item.status;}
   const submit=dialog.querySelector(".equipment-save"),error=dialog.querySelector(".equipment-dialog-error");
   saving=true;submit.disabled=true;submit.textContent="Saving…";error.hidden=true;
   dialog.querySelectorAll("input,select,.equipment-cancel").forEach(el=>el.disabled=true);
   try{
     const saved=await window.BigGuysCloud.saveDailyEquipmentChecklist(employeeId,date,changes,expected);
     const current=state.employees.find(e=>String(e.id)===String(employeeId));
     if(current){current.equipmentDailyChecks={...(current.equipmentDailyChecks||{}),[date]:saved};cacheState();}
     dialog.close();refresh();renderIncentives();complianceNotice("Daily equipment check saved");
   }catch(err){error.textContent=err?.message||"Unable to save equipment checklist.";error.hidden=false;}
   finally{saving=false;submit.disabled=false;submit.textContent="Save daily check";dialog.querySelectorAll("input,.equipment-cancel").forEach(el=>el.disabled=false);dialog.querySelectorAll("select").forEach(el=>{el.disabled=!el.closest(".equipment-daily-item").querySelector("input").checked;});}
 };
 dialog.showModal();
}
function monthlyIncentive(employee,month,asOf=today()){
 const days=payrollDates(month).map(date=>incentiveForDay(employee,date,attendanceForEmployeeDate(employee.id,date),asOf,scheduledSiteId(employee,date),isEmployeeOff(employee,date))).filter(Boolean);
 const earned=days.filter(d=>d.kind==="earned").length,late=days.filter(d=>d.kind==="late").length,absent=days.filter(d=>d.kind==="absent").length;
 const reward=earned*100,deductions=late*300+absent*500;
 return {employee,days,earned,late,absent,excused:days.filter(d=>d.kind==="excused").length,review:days.filter(d=>d.kind==="review").length,reward,deductions,balance:Math.max(0,reward-deductions)};
}
function benefitEmployeeOptions(id,includeAll){
 const select=$(id);if(!select)return;
 const opts=(includeAll?'<option value="">All employees</option>':'')+state.employees.map(e=>`<option value="${benefitText(e.id)}">${benefitText(e.name)} (${benefitText(e.id)})</option>`).join("");
 if(select.dataset.benefitOptions===opts)return;
 const prior=select.value;select.innerHTML=opts;select.dataset.benefitOptions=opts;
 if([...select.options].some(o=>o.value===prior))select.value=prior;
}
// Benefit/summary tables own both scroll axes. Keep the user's place on live
// refresh, but start at the first row and column after a filter change.
function renderBenefitTable(id,markup,context){
 const host=$(id);if(!host)return;
 const same=host.dataset.tableContext===context;
 const top=same?host.scrollTop:0,left=same?host.scrollLeft:0;
 if(host.innerHTML!==markup)host.innerHTML=markup;
 host.dataset.tableContext=context;
 host.scrollTop=top;host.scrollLeft=left;
}
function incentiveMobileCards(rows,month){
 return `<div class="incentive-mobile-cards">${rows.map(r=>`<article class="incentive-mobile-card"><div class="incentive-mobile-heading"><div class="attendance-identity"><strong>${benefitText(r.employee.name)}</strong><small>${benefitText(r.employee.id)}</small></div><div class="incentive-mobile-balance"><span>Net incentive</span><strong>${money(r.balance)}</strong></div></div><div class="incentive-mobile-metrics"><div><span>Earned</span><strong>${money(r.reward)}</strong></div><div><span>Adjustments</span><strong>−${money(r.deductions)}</strong></div><div><span>Review</span><strong>${r.review}</strong></div></div><div class="incentive-mobile-controls">${equipmentMonthSummary(r.employee,month)}${uniformSummary(r.employee,month)}</div><details class="mobile-attendance-details"><summary>Attendance breakdown</summary><div class="mobile-attendance-detail-grid">${[["On time / early",r.earned],["Late",r.late],["Absent, no form",r.absent],["Excused",r.excused]].map(([label,value])=>`<div><span>${label}</span><strong>${value}</strong></div>`).join("")}</div></details></article>`).join("")||'<p class="muted">No employee records yet.</p>'}</div>`;
}
function incentiveDailyMobileCards(detail){
 return `<div class="incentive-mobile-cards">${detail.map(r=>`<article class="incentive-mobile-card incentive-daily-card"><div class="incentive-mobile-heading"><div class="attendance-identity"><strong>${r[1]}</strong><small>${r[0]}</small></div><div class="incentive-mobile-balance"><span>Adjustment</span><strong>${r[3]}</strong></div></div><p class="daily-review-text">${benefitText(r[2])}</p><div class="mobile-attendance-checks"><label>Equipment</label>${r[5]}<label>Uniform</label>${r[4]}</div></article>`).join("")||'<p class="muted">No daily records for this filter.</p>'}</div>`;
}
function renderIncentives(){
 const month=$( "incentiveMonth")?.value||today().slice(0,7);
 if(!$( "incentiveSummary"))return;
 $("incentiveMonth").value=month;
 benefitEmployeeOptions("incentiveEmployee",true);
 const rows=state.employees.map(e=>monthlyIncentive(e,month));
 const total=key=>rows.reduce((sum,r)=>sum+r[key],0);
 $("incentiveSummary").innerHTML=`<div><span>Earned rewards</span><b>${money(total("reward"))}</b></div><div><span>Attendance adjustments</span><b>−${money(total("deductions"))}</b></div><div><span>Net incentive</span><b>${money(total("balance"))}</b></div><div><span>Dates to review</span><b>${total("review")}</b></div>`;
 renderBenefitTable("incentiveTable",table(rows.map(r=>[benefitText(r.employee.name),equipmentMonthSummary(r.employee,month),uniformSummary(r.employee,month),r.earned,r.late,r.absent,r.excused,money(r.reward),"−"+money(r.deductions),money(r.balance),r.review]),["Employee","Daily equipment","Daily uniform","On time / early","Late","Absent, no form","Excused","Earned","Adjustments","Net incentive","Review"])+incentiveMobileCards(rows,month),month);
 $("incentiveTable").querySelectorAll(".uniform-review-btn").forEach(btn=>btn.onclick=()=>{
   $("incentiveEmployee").value=btn.dataset.employeeId;renderIncentives();$("incentiveDetail")?.scrollIntoView({behavior:"smooth",block:"nearest"});
 });
 $("incentiveReviewNote").textContent=(total("review")?"Unverified or missing attendance is not penalized until reviewed. ":"")+"These are monthly calculations, not deductions from wages or automatic payments. Review earlier periods against the policy effective date before release.";
 const selected=$("incentiveEmployee")?.value||"";
 const detail=rows.filter(r=>!selected||String(r.employee.id)===selected).flatMap(r=>{
   const byDate=new Map(r.days.map(d=>[d.date,d]));
   for(const date of Object.keys(r.employee.equipmentDailyChecks||{}))if(date.startsWith(month+"-")&&date<=today()&&!byDate.has(date))byDate.set(date,{date,status:"Equipment check only",adjustment:0});
   return [...byDate.values()].map(d=>[d.date,benefitText(r.employee.name),d.status,d.adjustment<0?"−"+money(-d.adjustment):d.adjustment>0?"+"+money(d.adjustment):money(0),uniformDailyControl(r.employee,d.date),equipmentSummary(r.employee,d.date)]);
 });
 detail.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
 renderBenefitTable("incentiveDetail",table(detail,["Date","Employee","Attendance / review","Incentive adjustment","Uniform status","Daily equipment"])+incentiveDailyMobileCards(detail),JSON.stringify([month,selected]));
 $("incentiveDetail").querySelectorAll(".equipment-check-btn").forEach(btn=>btn.onclick=()=>openEquipmentChecklist(btn.dataset.employeeId,btn.dataset.equipmentDate));
 $("incentiveDetail").querySelectorAll(".incentive-uniform-select").forEach(select=>select.onchange=()=>{
   const record=state.attendance.find(a=>String(a.id)===String(select.dataset.recordId));
   if(record)updateUniformFromControl(select,record);
 });
}
function annualThirteenth(employee,year,asOf=today()){
 const months=Array.from({length:12},(_,i)=>({month:`${year}-${String(i+1).padStart(2,"0")}`,sales:0,earnings:0,regular:0,days:0}));
 const dailySales=new Map();
 for(const sale of state.sales){
   const date=String(sale.date||"");
   if(String(sale.employeeId)!==String(employee.id)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!date.startsWith(year+"-")||date>asOf||isBeforeHire(employee,date))continue;
   const month=months[Number(date.slice(5,7))-1];if(!month)continue;
   dailySales.set(date,(dailySales.get(date)||0)+cents(sale.amount));
 }
 for(const [date,sales] of dailySales){
   const month=months[Number(date.slice(5,7))-1];
   month.sales+=sales;month.earnings+=Math.round(sales*0.4);
 }
 for(const month of months){
   for(const date of payrollDates(month.month)){
     if(date>asOf||isBeforeHire(employee,date))continue;
     const record=attendanceForEmployeeDate(employee.id,date);
     if(!isWorkedAttendance(record))continue;
     month.days++;month.regular+=cents(pay(employee,date));
   }
 }
 const sum=key=>months.reduce((t,m)=>t+m[key],0);
 const sales=sum("sales"),earnings=sum("earnings"),regular=sum("regular");
 return {employee,months,sales,earnings,regular,estimate:Math.round(earnings/12),regularEstimate:Math.round(regular/12)};
}
function renderThirteenth(){
 const yearInput=$("thirteenthYear");if(!yearInput)return;
 const currentYear=today().slice(0,4);
 if(!/^\d{4}$/.test(yearInput.value)||Number(yearInput.value)<2000||Number(yearInput.value)>Number(currentYear))yearInput.value=currentYear;
 const year=yearInput.value;yearInput.max=currentYear;
 benefitEmployeeOptions("thirteenthEmployee",false);
 const rows=state.employees.map(e=>annualThirteenth(e,year));
 const sum=key=>rows.reduce((total,r)=>total+r[key],0);
 const php=value=>money(value/100);
 $("thirteenthSummary").innerHTML=`<div><span>Assigned sales</span><b>${php(sum("sales"))}</b></div><div><span>40% earnings basis</span><b>${php(sum("earnings"))}</b></div><div><span>13th month estimate</span><b>${php(sum("estimate"))}</b></div><div><span>Employees</span><b>${rows.length}</b></div>`;
 renderBenefitTable("thirteenthTable",table(rows.map(r=>[benefitText(r.employee.name),php(r.sales),php(r.earnings),php(r.estimate),php(r.regularEstimate),r.regularEstimate>r.estimate?'Review: recorded regular pay is higher':'Review full-year basic salary']),["Employee","Annual assigned sales","40% earnings basis","13th month estimate (÷12)","Recorded regular pay (÷12)","Review before payment"]),year);
 const r=rows.find(r=>String(r.employee.id)===$("thirteenthEmployee")?.value);
 renderBenefitTable("thirteenthDetail",r?table(r.months.map(m=>[m.month,php(m.sales),php(m.earnings),php(m.regular),m.days]),["Month","Assigned sales","40% earnings","Recorded regular payroll","DTR days"]):'<p class="muted">Select an employee to view the twelve-month breakdown.</p>',JSON.stringify([year,r?.employee.id||""]));
}

function renderEmployeeDtr(id){
 const box=$("employeeDtrProfile"); if(!box)return;
 const e=state.employees.find(x=>String(x.id)===String(id));
 if(!e){box.className="employee-dtr-profile empty-dtr";box.innerHTML='<div class="dtr-empty-icon">◷</div><h3>Select an employee</h3><p class="muted">The employee\'s DTR details will appear here.</p>';return;}
 selectedDtrEmployeeId=e.id;
 const rows=state.attendance.filter(a=>String(a.employeeId)===String(e.id)).slice().sort((a,b)=>(b.date||"").localeCompare(a.date||"")||(b.clockInAt||b.clockIn||"").localeCompare(a.clockInAt||a.clockIn||""));
 const totalSales=state.sales.filter(x=>String(x.employeeId)===String(e.id)).reduce((t,x)=>t+Number(x.amount||0),0);
 const completed=rows.filter(a=>a.clockIn&&a.clockOut); const totalMinutes=completed.reduce((t,a)=>t+(dtrMinutes(a)||0),0);
 const todayRecord=rows.find(a=>a.date===today()); const todaySales=state.sales.filter(x=>String(x.employeeId)===String(e.id)&&x.date===today()).reduce((t,x)=>t+Number(x.amount||0),0);
 const rate=isWorkedAttendance(todayRecord)?effectiveCommissionRate(e,today(),todayRecord.status):0;
 const commission=isWorkedAttendance(todayRecord)?todaySales*rate:0;
 const totalSalary=rows.reduce((t,a)=>t+pay(e,a.date),0);
 const type=payrollBasis(e,today());
 const monthKeys=[...new Set(rows.map(a=>String(a.date||"").slice(0,7)).filter(Boolean))].sort();
 const recentMonth=monthKeys[monthKeys.length-1]||today().slice(0,7);
 const recentMonthRows=rows.filter(a=>String(a.date||"").startsWith(recentMonth));
 const recentLabel=new Date(recentMonth+"-01T00:00:00").toLocaleDateString("en-PH",{month:"long",year:"numeric"});
 const history=recentMonthRows.length?recentMonthRows.map(a=>{
   const sales=state.sales.filter(x=>String(x.employeeId)===String(e.id)&&x.date===a.date).reduce((t,x)=>t+Number(x.amount||0),0);
   const r=effectiveCommissionRate(e,a.date,a.status||"awol");
   const scheduled=siteLabel(a.scheduledSiteId||scheduledSiteId(e,a.date));
   const actual=siteLabel(a.actualSiteId||a.siteId||"");
   return [dateLabel(a.date),scheduled,actual,employeeShiftLabel(e,a.date,a),a.clockIn||"—",a.clockOut||"—",money(sales),`${Math.round(r*100)}%`,money(isWorkedAttendance(a)?sales*r:0),statusBadge(a.status||"awol")];
 }):[];
 box.className="employee-dtr-profile";
 box.innerHTML=`<div class="dtr-employee-header"><div class="dtr-avatar">${(e.name||"?").split(/\s+/).map(x=>x[0]).slice(0,2).join("").toUpperCase()}</div><div class="dtr-employee-main"><span class="section-kicker">EMPLOYEE DTR PROFILE</span><h3>${e.name}</h3><p>${e.id} · ${type} · Today's Site: ${scheduledSiteName(e,today())} · Shift: ${employeeShiftLabel(e,today(),todayRecord)}</p></div><button type="button" class="dtr-print" onclick="window.print()">PRINT DTR</button></div>
 <div class="dtr-kpi-grid"><div class="dtr-kpi"><span>TIME IN TODAY</span><b>${todayRecord?.clockIn||"—"}</b><small>${todayRecord?statusBadge(todayRecord.status||"awol"):"No record yet"}</small></div><div class="dtr-kpi"><span>TIME OUT TODAY</span><b>${todayRecord?.clockOut||"—"}</b><small>${todayRecord?.clockOut?dtrHours(todayRecord):"Pending"}</small></div><div class="dtr-kpi"><span>TODAY'S SALES</span><b>${money(todaySales)}</b><small>Commission ${Math.round(rate*100)}%</small></div><div class="dtr-kpi"><span>TOTAL SALES</span><b>${money(totalSales)}</b><small>${rows.length} attendance record${rows.length===1?"":"s"}</small></div><div class="dtr-kpi"><span>TOTAL HOURS</span><b>${(totalMinutes/60).toFixed(2)}</b><small>Completed shifts</small></div><div class="dtr-kpi"><span>TOTAL SALARY</span><b>${money(totalSalary)}</b><small>Historical minimum through Dec 28; commission thereafter</small></div><div class="dtr-kpi"><span>TODAY COMMISSION</span><b>${money(commission)}</b><small>${Math.round(rate*100)}% of today's sales</small></div></div>
 <div class="dtr-recent-month"><span class="section-kicker">RECENT MONTH</span><strong>${recentLabel}</strong><span class="muted">Showing the latest month with DTR records for this employee.</span></div>
 <div class="dtr-table-wrap">${history.length?table(history,["DATE","SCHEDULED SITE","ACTUAL SITE","SHIFT","TIME IN","TIME OUT","SALES","COMMISSION %","COMMISSION","STATUS"]):'<p class="muted dtr-no-records">No DTR history for this employee yet.</p>'}</div>`;
}
function refreshDtrSelector(){
 const select=$("dtrEmployeeSelect"); if(!select)return;
 const current=selectedDtrEmployeeId||select.value||"";
 select.innerHTML='<option value="">Select Employee</option>'+state.employees.map(e=>`<option value="${e.id}">${e.name} — ${e.id}</option>`).join("");
 if(state.employees.some(e=>String(e.id)===String(current))){select.value=current;renderEmployeeDtr(current);}else{select.value="";selectedDtrEmployeeId="";renderEmployeeDtr("");}
}

function showEmployeeHistory(id){
 const e=state.employees.find(x=>x.id===id);
 if(!e)return;
 const rows=state.attendance.filter(a=>a.employeeId===id).slice().sort((a,b)=>(b.date||"").localeCompare(a.date||"")||(b.clockIn||"").localeCompare(a.clockIn||""));
 const html=rows.length?table(rows.map(a=>{
   const sales=state.sales.filter(x=>x.employeeId===id&&x.date===a.date).reduce((t,x)=>t+Number(x.amount||0),0);
   const scheduled=siteLabel(a.scheduledSiteId||scheduledSiteId(e,a.date));
   const actual=siteLabel(a.actualSiteId||a.siteId||"");
   return [a.date,scheduled,actual,employeeShiftLabel(e,a.date,a),a.clockIn||"—",a.clockOut||"—",statusBadge(a.status||"awol"),money(sales),money(pay(e,a.date))];
 }),["DATE","SCHEDULED SITE","ACTUAL SITE","SHIFT","TIME IN","TIME OUT","STATUS","SALES","DAILY PAY"]):'<p class="muted">No DTR history for this employee yet.</p>';
 const box=$("employeeHistory");
 if(box){
   box.innerHTML=`<div class="history-head"><div><h3>${e.name} — DTR History</h3><p class="muted">${e.id}</p></div><button type="button" id="closeHistory">CLOSE</button></div>${html}`;
   box.classList.remove("hidden");
   $("closeHistory").onclick=()=>box.classList.add("hidden");
   box.scrollIntoView({behavior:"smooth",block:"nearest"});
 }
}
async function deleteEmployee(id){
 const employee=state.employees.find(e=>e.id===id);
 if(!employee)return;
 const ok=confirm(`Delete employee ${employee.name} (${employee.id})?\n\nThis will also delete the employee's enrolled face, attendance records, and sales records from Firebase.`);
 if(!ok)return;
 try{
   if(window.BigGuysCloud?.deleteEmployee){
     state=await window.BigGuysCloud.deleteEmployee(id);
   }else{
     state.employees=state.employees.filter(e=>e.id!==id);
     state.attendance=state.attendance.filter(a=>a.employeeId!==id);
     state.sales=state.sales.filter(s=>s.employeeId!==id);
     delete state.faces[id];
     await save();
   }
   cacheState();
   refresh();
 }catch(err){
   console.error('Employee delete failed:',err);
   alert(`Employee could not be deleted from Firebase: ${err?.code||err?.message||err}`);
 }
}

function expenseItemsFor(date){
 const logged=state.sales.filter(s=>s.date===date&&Number(s.expense||0)>0);
 if(logged.length)return logged.map(s=>({category:'Other Expense',description:s.note||'Daily sales expense',amount:Number(s.expense||0),paymentMethod:'Cash',notes:`${s.time||''} • ${state.employees.find(e=>String(e.id)===String(s.employeeId))?.name||s.employeeId}`}));
 const r=state.dailyReports?.[date]||{};return Array.isArray(r.expenseItems)?r.expenseItems:[];
}
function totalExpensesForDate(date){
 const logged=state.sales.filter(s=>s.date===date);
 if(logged.length)return logged.reduce((t,x)=>t+Number(x.expense||0),0);
 return Number((state.dailyReports?.[date]||{}).expenses||0);
}
function totalRemittanceForDate(date){return state.sales.filter(s=>s.date===date).reduce((t,x)=>t+Number(x.remittance||0),0);}
function reportDates(){
 const dates=new Set();state.sales.forEach(s=>{if(s.date)dates.add(s.date)});Object.keys(state.dailyReports||{}).forEach(d=>dates.add(d));return [...dates].sort().reverse();
}
function salesForDate(date){return state.sales.filter(x=>x.date===date)}
function dailyFinancials(date){
 const rows=salesForDate(date),totalSale=rows.reduce((t,x)=>t+Number(x.amount||0),0),expenses=totalExpensesForDate(date),cashRemitted=totalRemittanceForDate(date);
 const legacy=state.dailyReports?.[date]||{};const legacyCash=Number(legacy.cash||0);const cash=rows.length?totalSale:legacyCash;
 const expected=totalSale-expenses,difference=cashRemitted-expected,hasRemitted=rows.some(x=>x.remittance!==undefined&&x.remittance!==null)||legacy.cashRemitted!==undefined;
 return {totalSale,cash,expenses,cashRemitted,expected,difference,short:difference<0?Math.abs(difference):0,over:difference>0?difference:0,hasRemitted};
}
async function saveReportRecord(date,patch){
 const current=state.dailyReports?.[date]||{};
 const report={...current,...patch,date};
 try{
   if(window.BigGuysCloud?.saveDailyReport) state=await window.BigGuysCloud.saveDailyReport(date,report); else {state.dailyReports[date]=report;state=await save();}
   cacheState();
   return report;
 }catch(err){console.error(err);alert(`Report cloud save failed: ${err?.code||err?.message||err}`);throw err;}
}
function periodDates(mode,selected){
 const prefix=mode==="yearly"?selected.slice(0,4):selected.slice(0,7);
 return reportDates().filter(date=>date.startsWith(prefix));
}
function periodFinancials(mode,period){
 const dates=reportDates().filter(date=>mode==="yearly"?date.startsWith(period):date.startsWith(period));
 let totalSale=0,cash=0,expenses=0,cashRemitted=0,short=0,over=0,payroll=0,remittedCount=0;
 dates.forEach(date=>{
   const f=dailyFinancials(date);totalSale+=f.totalSale;cash+=f.cash;expenses+=f.expenses;
   if(f.hasRemitted){cashRemitted+=f.cashRemitted;remittedCount++;short+=f.short;over+=f.over;}
   state.employees.forEach(e=>{if(state.attendance.some(a=>a.date===date&&a.employeeId===e.id))payroll+=pay(e,date)});
 });
 return {totalSale,cash,expenses,cashRemitted,short,over,payroll,remittedCount,net:totalSale-expenses-payroll};
}
function reportSalesSet(mode,date){
 if(mode==="daily")return salesForDate(date);
 const prefix=mode==="monthly"?date.slice(0,7):date.slice(0,4);
 return state.sales.filter(s=>String(s.date||"").startsWith(prefix));
}
function reportPeriodLabel(mode,date){return mode==="daily"?date:mode==="monthly"?date.slice(0,7):date.slice(0,4)}
function sumSales(rows){return rows.reduce((t,x)=>t+Number(x.amount||0),0)}
function breakdownHTML(items,emptyText="No records yet."){
 if(!items.length)return `<p class="muted">${emptyText}</p>`;
 const total=items.reduce((t,x)=>t+Number(x.value||0),0)||1;
 return `<div class="breakdown-list">${items.slice(0,8).map(x=>{const pct=(Number(x.value||0)/total*100);return `<div class="breakdown-row"><div><span>${x.label}</span><b>${money(x.value)}</b></div><div class="breakdown-track"><i style="width:${Math.max(2,pct)}%"></i></div><small>${pct.toFixed(0)}%</small></div>`}).join("")}</div>`;
}
function renderReportSummary(f,rows){
 const tx=rows.length, cars=rows.filter(x=>String(x.category||"").toLowerCase()==="carwash"||(!x.category&&/carwash|wash/i.test(x.note||""))).length;
 const commission=rows.reduce((t,s)=>{const e=state.employees.find(x=>String(x.id)===String(s.employeeId));return t+(e?commissionFor(e,s.date):0)},0);
 const cards=[
  ['Total Sales',money(f.totalSale),'blue'],
  ['Cash Sales',money(f.cash||0),'green'],
  ['Expenses',money(f.expenses),'red'],
  ['Cash Remaining',money(f.totalSale-f.expenses),'gold'],
  ['Transactions',tx,'blue'],
  ['Total Payroll',money(f.payroll||0),'purple'],
  ['Total Commission',money(commission),'red'],
  ['Cars Washed',cars,'blue'],
  ['Short',money(f.short||0),'red'],
  ['Over',money(f.over||0),'green']
 ];
 $("reportSummaryCards").innerHTML=cards.map(c=>`<div class="report-summary-card report-${c[2]}"><span>${c[0]}</span><b>${c[1]}</b></div>`).join("");
}
function renderReports(mode){
 currentReportView=mode;const date=$("reportDate")?.value||today();if($("reportDate"))$("reportDate").value=date;
 const rows=reportSalesSet(mode,date);let f;if(mode==='daily')f=dailyFinancials(date);else f=periodFinancials(mode,mode==='monthly'?date.slice(0,7):date.slice(0,4));
 renderReportSummary(f,rows);
 const service={};rows.forEach(s=>{const key=s.category||(/detail/i.test(s.note||'')?'Detailing':/wax/i.test(s.note||'')?'Wax':/interior/i.test(s.note||'')?'Interior':/add/i.test(s.note||'')?'Add-ons':/carwash|wash/i.test(s.note||'')?'Carwash':'Other');service[key]=(service[key]||0)+Number(s.amount||0)});
 const payments={};rows.forEach(s=>{const key='Cash Remitted';payments[key]=(payments[key]||0)+Number(s.remittance||0)});
 $("reportSalesBreakdown").innerHTML=breakdownHTML(Object.entries(service).map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value));
 $("reportPaymentBreakdown").innerHTML=breakdownHTML(Object.entries(payments).map(([label,value])=>({label,value})),"No remittance records yet.");
 $("reportTableTitle").textContent=mode==='daily'?'Daily Sales Transactions':mode==='monthly'?'Monthly Sales Transactions':'Yearly Sales Transactions';
 $("reportTableSubtitle").textContent=mode==='daily'?`Selected date: ${date}`:mode==='monthly'?`Selected month: ${date.slice(0,7)}`:`Selected year: ${date.slice(0,4)}`;
 let tableRows;
 if(mode==='daily'){
   tableRows=rows.slice().sort((a,b)=>String(b.time||'').localeCompare(String(a.time||''))).map(s=>{
     const expected=Number(s.amount||0)-Number(s.expense||0),variance=Number(s.remittance||0)-expected;
     return[s.time||'—',state.employees.find(e=>String(e.id)===String(s.employeeId))?.name||s.employeeId,money(s.amount),money(s.expense||0),money(expected),money(s.remittance||0),variance<0?`<span class="cash-short">Short ${money(Math.abs(variance))}</span>`:variance>0?`<span class="cash-over">Over ${money(variance)}</span>`:'—',s.note||'—'];
   });
 } else {
   const prefix=mode==='monthly'?date.slice(0,7):date.slice(0,4);
   const periods=new Set(rows.map(s=>String(s.date||'').slice(0,mode==='monthly'?7:4)));
   tableRows=[...periods].sort().reverse().map(period=>{
     const rr=rows.filter(s=>String(s.date||'').startsWith(prefix)&&String(s.date||'').slice(0,mode==='monthly'?7:4)===period);
     const gross=sumSales(rr),exp=rr.reduce((t,s)=>t+Number(s.expense||0),0),expected=gross-exp,rem=rr.reduce((t,s)=>t+Number(s.remittance||0),0),variance=rem-expected;
     return[period,rr.length,money(gross),money(exp),money(expected),money(rem),variance<0?`<span class="cash-short">Short ${money(Math.abs(variance))}</span>`:variance>0?`<span class="cash-over">Over ${money(variance)}</span>`:'—'];
   });
 }
 $("reportOutput").innerHTML=table(tableRows,mode==='daily'?["Time","Employee","Sales","Expenses","Expected Remittance","Remitted","Over / Short","Note"]:[mode==='monthly'?"Month":"Year","Transactions","Total Sales","Expenses","Expected Remittance","Remitted","Over / Short"]);
 renderMonthlyEmployeeSales(date,mode);
}
function renderMonthlyEmployeeSales(date,mode){
 const month=mode==='monthly'?date.slice(0,7):mode==='yearly'?date.slice(0,4):date.slice(0,7);
 const rows=state.employees.map(e=>{
   const empSales=state.sales.filter(s=>String(s.employeeId)===String(e.id)&&String(s.date||'').startsWith(month));
   const sales=empSales.reduce((t,s)=>t+Number(s.amount||0),0),remitted=empSales.reduce((t,s)=>t+Number(s.remittance||0),0),expenses=empSales.reduce((t,s)=>t+Number(s.expense||0),0);
   const dates=[...new Set(state.attendance.filter(a=>String(a.employeeId)===String(e.id)&&String(a.date||'').startsWith(month)).map(a=>a.date))];
   const commission=dates.reduce((t,d)=>t+state.sales.filter(s=>String(s.employeeId)===String(e.id)&&s.date===d).reduce((z,s)=>{const a=state.attendance.find(x=>String(x.employeeId)===String(e.id)&&x.date===d);return z+(a&&isWorkedAttendance(a)?Number(s.amount||0)*effectiveCommissionRate(e,s.date,a.status):0)},0),0);
   const payroll=dates.reduce((t,d)=>t+pay(e,d),0);
   return[e.name,money(sales),money(expenses),money(remitted),money(commission),money(payroll)]
 }).filter(r=>Number(String(r[1]).replace(/[^0-9.-]/g,''))>0||Number(String(r[3]).replace(/[^0-9.-]/g,''))>0||Number(String(r[5]).replace(/[^0-9.-]/g,''))>0).sort((a,b)=>Number(String(b[1]).replace(/[^0-9.-]/g,''))-Number(String(a[1]).replace(/[^0-9.-]/g,'')));
 $("reportMonthlyEmployees").innerHTML=rows.length?table(rows,["Employee","Accumulated Sales","Expenses","Total Remitted","Commission","Payroll"]):'<p class="muted">No employee sales for this period.</p>';
}
function renderExpenseList(date){return;}
function renderBusinessSummary(){
 const dates=reportDates();const all=state.sales;const expenses=dates.reduce((t,d)=>t+totalExpensesForDate(d),0);const payroll=dates.reduce((t,d)=>t+state.employees.reduce((z,e)=>z+(state.attendance.some(a=>a.date===d&&a.employeeId===e.id)?pay(e,d):0),0),0);const f={totalSale:sumSales(all),cash:dates.reduce((t,d)=>t+dailyFinancials(d).cash,0),expenses,cashRemitted:dates.reduce((t,d)=>t+dailyFinancials(d).cashRemitted,0),payroll};renderReportSummary(f,all);$("reportSalesBreakdown").innerHTML=breakdownHTML(Object.entries(all.reduce((o,s)=>{const k=s.category||(/detail/i.test(s.note||"")?'Detailing':/wax/i.test(s.note||"")?'Wax':/carwash|wash/i.test(s.note||"")?'Carwash':'Other');o[k]=(o[k]||0)+Number(s.amount||0);return o},{})).map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value));$("reportPaymentBreakdown").innerHTML=breakdownHTML(Object.entries(all.reduce((o,s)=>{const k=s.paymentMethod||'Cash';o[k]=(o[k]||0)+Number(s.amount||0);return o},{})).map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value));$("reportTableTitle").textContent='Business Summary';$("reportTableSubtitle").textContent='All available business records';$("reportOutput").innerHTML=table(dates.map(d=>{const x=dailyFinancials(d);return[d,money(x.totalSale),money(x.expenses),money(x.cashRemitted),x.hasRemitted&&x.short?money(x.short):'—',x.hasRemitted&&x.over?money(x.over):'—']}),["Date","Sales","Expenses","Remitted","Short","Over"]);renderExpenseList(date);}
function renderEmployeeReport(){
 const rows=state.employees.map(e=>{const sales=sumSales(state.sales.filter(s=>String(s.employeeId)===String(e.id)));const days=state.attendance.filter(a=>String(a.employeeId)===String(e.id)).length;const commission=state.sales.filter(s=>String(s.employeeId)===String(e.id)).reduce((t,s)=>{const a=state.attendance.find(x=>x.employeeId===s.employeeId&&x.date===s.date);return t+(a&&isWorkedAttendance(a)?Number(s.amount||0)*effectiveCommissionRate(e,s.date,a.status):0)},0);return[e.id,e.name,money(sales),days,money(commission)]});$("reportSummaryCards").innerHTML=`<div class="report-summary-card report-blue"><span>Total Employees</span><b>${state.employees.length}</b></div><div class="report-summary-card report-green"><span>Employees With Sales</span><b>${new Set(state.sales.map(s=>String(s.employeeId))).size}</b></div><div class="report-summary-card report-purple"><span>Total Sales</span><b>${money(sumSales(state.sales))}</b></div><div class="report-summary-card report-gold"><span>Total Commission</span><b>${money(rows.reduce((t,r)=>t+Number(String(r[4]).replace(/[^0-9.-]/g,'')),0))}</b></div>`;$("reportSalesBreakdown").innerHTML='<p class="muted">Employee performance is calculated from actual sales and attendance.</p>';$("reportPaymentBreakdown").innerHTML='<p class="muted">Select a date/report period for payment breakdown.</p>';$("reportTableTitle").textContent='Employee Performance';$("reportTableSubtitle").textContent='Sales, attendance and commission';$("reportOutput").innerHTML=table(rows,["ID","Employee","Sales","Attendance Days","Commission"]);renderExpenseList($("reportDate")?.value||today());}
let currentReportView = (() => {
 try { return sessionStorage.getItem('bigGuysReportView') || 'daily'; } catch(e) { return 'daily'; }
})();
function syncReportTabButtons(mode){
 document.querySelectorAll('[data-report-view]').forEach(btn=>{
   btn.classList.toggle('active', btn.dataset.reportView===mode);
   btn.setAttribute('aria-selected', btn.dataset.reportView===mode ? 'true' : 'false');
 });
}
function makeReport(mode){
 mode = ['daily','monthly','yearly','business','employee'].includes(mode) ? mode : 'daily';
 currentReportView = mode;
 try { sessionStorage.setItem('bigGuysReportView', mode); } catch(e) {}
 syncReportTabButtons(mode);
 if(mode==='business') renderBusinessSummary();
 else if(mode==='employee') renderEmployeeReport();
 else renderReports(mode);
}

function salesDateRows(mode,date){
 if(mode==='daily')return salesForDate(date);
 const prefix=mode==='monthly'?date.slice(0,7):date.slice(0,4);return state.sales.filter(s=>String(s.date||'').startsWith(prefix));
}
function renderSalesExpenseSummary(date){
 const gross=sumSales(salesForDate(date));
 const expenses=totalExpensesForDate(date);
 const net=gross-expenses;
 const el=$("salesExpenseSummary");
 if(el)el.innerHTML=`<div><span>Gross Sales</span><b>${money(gross)}</b></div><div><span>Expenses</span><b class="expense-value">− ${money(expenses)}</b></div><div><span>Net / Expected Remittance</span><b>${money(net)}</b></div>`;
}
function renderSalesPage(mode='daily'){
 const date=$("salesViewDate")?.value||today();if($("salesViewDate"))$("salesViewDate").value=date;
 const rows=salesForDate(date),total=sumSales(rows),expenses=totalExpensesForDate(date),remitted=totalRemittanceForDate(date),net=total-expenses;
 if($("salesHistoryLabel"))$("salesHistoryLabel").textContent=`${date} • ${rows.length} transaction${rows.length===1?'':'s'}`;
 const variance=remitted-net;
 if($("salesExpenseSummary"))$("salesExpenseSummary").innerHTML=`<div><span>Total Sales</span><b>${money(total)}</b></div><div><span>Other Expenses</span><b class="expense-value">− ${money(expenses)}</b></div><div><span>Expected Remittance</span><b>${money(net)}</b></div><div><span>Total Remitted</span><b>${money(remitted)}</b></div><div><span>Over / Short</span><b class="${variance<0?'cash-short':variance>0?'cash-over':''}">${variance<0?'Short ':variance>0?'Over ':''}${money(Math.abs(variance))}</b></div>`;
 if($("salesTable"))$("salesTable").innerHTML=rows.length?table(rows.slice().reverse().map(s=>{const expected=Number(s.amount||0)-Number(s.expense||0),v=Number(s.remittance||0)-expected;return[s.time||'—',state.employees.find(e=>String(e.id)===String(s.employeeId))?.name||s.employeeId,money(s.amount),money(s.expense||0),money(expected),money(s.remittance||0),v<0?`<span class="cash-short">Short ${money(Math.abs(v))}</span>`:v>0?`<span class="cash-over">Over ${money(v)}</span>`:'—',s.category||'—'];}),["Date/Time","Employee","Sales","Expenses","Expected","Remitted","Over / Short","Service"]):'<p class="muted">No sales logged for this date.</p>';
}
function exportCurrentTable(kind){const source=kind==='sales'?$("salesPeriodTable")||$("salesRecentTransactions"):$("reportOutput");const tableEl=source?.querySelector('table');if(!tableEl){alert('No table data to export.');return;}const csv=[...tableEl.rows].map(r=>[...r.cells].map(c=>'"'+c.textContent.replace(/"/g,'""')+'"').join(',')).join('\n');const blob=new Blob([csv],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`big-guys-${kind}-${today()}.csv`;a.click();URL.revokeObjectURL(url);}
$("dtrEmployeeSelect")?.addEventListener("change",e=>{
 selectedDtrEmployeeId=e.target.value||"";
 renderEmployeeDtr(selectedDtrEmployeeId);
 requestAnimationFrame(()=>{
   const box=$("employeeDtrProfile");
   if(box && selectedDtrEmployeeId) box.scrollIntoView({behavior:"smooth",block:"nearest"});
 });
});
$("payrollMonth")?.addEventListener("change",renderPayroll);
$("incentiveMonth")?.addEventListener("change",renderIncentives);
$("incentiveEmployee")?.addEventListener("change",renderIncentives);
$("thirteenthYear")?.addEventListener("change",renderThirteenth);
$("thirteenthEmployee")?.addEventListener("change",renderThirteenth);
$("salesViewDate")?.addEventListener("change",()=>renderSalesPage("daily"));
$("attendanceDate")?.addEventListener("change",()=>renderAttendanceAdmin(attendanceDateValue()));
$("attendanceEmployeeSearch")?.addEventListener("input",()=>renderAttendanceAdmin(attendanceDateValue()));
$("attendanceEquipmentFilter")?.addEventListener("change",()=>renderAttendanceAdmin(attendanceDateValue()));
$("scheduleWeekOf")?.addEventListener("change",()=>{
 const previous=state.scheduleWeekOf||$("scheduleWeekOf")?.value||today();
 if(scheduleMode==="create" && $("scheduleRoster")) captureCurrentScheduleDraft(previous);
 const selected=$("scheduleWeekOf")?.value||today();
 scheduleSelectedDate=selected;
 const weekOf=mondayOfWeek(selected);
 state.scheduleWeekOf=weekOf;
 rosterEditContext="";rosterEditSlots=null;
 if(hasSavedScheduleForWeek(weekOf)){
   scheduleMode="scheduled";scheduleEditingWeek=weekOf;scheduleDraftActive=false;scheduleDraftWeek="";scheduleBlankDraft=false;
 }else{
   scheduleMode="create";scheduleEditingWeek="";
   scheduleDraftActive=!!scheduleDraftForWeek(weekOf);scheduleDraftWeek=scheduleDraftActive?weekOf:"";
   scheduleBlankDraft=!scheduleDraftForWeek(weekOf);
 }
 renderSchedules();
 persistScheduleUiState();
});
$("scheduleModeCreate")?.addEventListener("click",createNewSchedule);
$("createAnotherSchedule")?.addEventListener("click",createNewSchedule);
$("reusePreviousSchedule")?.addEventListener("click",reusePreviousSchedule);
$("schedulePreviewCancel")?.addEventListener("click",cancelPreviousSchedulePreview);
$("schedulePreviewApply")?.addEventListener("click",previewPreviousSchedule);
$("schedulePreviewSource")?.addEventListener("change",renderSchedulePreviewSource);
$("retryScheduleCleanup")?.addEventListener("click",()=>cleanupOldScheduleWeeks(true));
$("scheduleModeScheduled")?.addEventListener("click",()=>{
 if(scheduleMode==="create" && $("scheduleRoster")) captureCurrentScheduleDraft(state.scheduleWeekOf||$("scheduleWeekOf")?.value||today());
 const week=mondayOfWeek($("scheduleWeekOf")?.value||today());
 const selected=hasSavedScheduleForWeek(week)?week:savedScheduleWeeks().at(-1);
 scheduleEditingWeek=selected||"";
 scheduleDraftActive=false;scheduleDraftWeek="";
 scheduleBlankDraft=!selected;scheduleMode="scheduled";
 if(selected){$("scheduleWeekOf").value=selected;state.scheduleWeekOf=selected;scheduleSelectedDate=selected;}
 rosterEditContext="";rosterEditSlots=null;
 renderSchedules();
});
$("saveRosterSchedule")?.addEventListener("click",saveRosterSchedule);

$("reportDate").value=today();
$("salesViewDate").value=today();
if($("attendanceDate"))$("attendanceDate").value=today();
renderSchedules();
let salesDayKey=today();setInterval(()=>{const d=today();if(d!==salesDayKey){salesDayKey=d;ensureAutomaticAbsences();if($("salesViewDate"))$("salesViewDate").value=d;if(!$('sales').classList.contains('hidden'))renderSalesPage('daily');}},1000);

$("payrollMonth").value=today().slice(0,7);
$("incentiveMonth").value=today().slice(0,7);
$("thirteenthYear").value=today().slice(0,4);

function updateAdminClock(){
 const n=new Date();
 const time=n.toLocaleTimeString("en-PH",{hour:"numeric",minute:"2-digit",second:"2-digit"});
 const date=n.toLocaleDateString("en-PH",{weekday:"long",month:"long",day:"numeric",year:"numeric"});
 const day=n.toLocaleDateString("en-PH",{weekday:"long"});
 const long=n.toLocaleDateString("en-PH",{month:"long",day:"numeric",year:"numeric"});
 if($("digitalClock"))$("digitalClock").textContent=time;
 if($("rightDate"))$("rightDate").textContent=date;
 if($("headerDay"))$("headerDay").textContent=day;
 if($("headerDate"))$("headerDate").textContent=long;
}
function startClock(){
 clearInterval(window.bigGuysClock);
 updateAdminClock();
 window.bigGuysClock=setInterval(updateAdminClock,1000);
}
// Keep the admin clock/date live even after tab restore, browser sleep, or visibility changes.
startClock();
document.addEventListener("visibilitychange",()=>{if(!document.hidden)startClock();});
function activateTab(tab){
 if(tab!=="schedules" && scheduleMode==="create" && $("scheduleRoster")) captureCurrentScheduleDraft(state.scheduleWeekOf||$("scheduleWeekOf")?.value||today());
 document.querySelectorAll(".side-nav[data-tab]").forEach(x=>x.classList.toggle("active",x.dataset.tab===tab));
 document.querySelectorAll(".tab-panel").forEach(x=>x.classList.add("hidden"));
 const panel=$(tab);if(panel)panel.classList.remove("hidden");
 if(tab!=="sales")document.getElementById("salesSubnav")?.classList.remove("open");
 if(tab==="attendance")renderAttendanceAdmin(attendanceDateValue());
 if(tab==="incentives")renderIncentives();
 if(tab==="thirteenthPay")renderThirteenth();
 if(tab==="schedules")renderSchedules();
 document.getElementById("adminSidebar")?.classList.remove("open");
}
document.querySelectorAll(".side-nav[data-tab]").forEach(btn=>btn.addEventListener("click",(ev)=>{ev.preventDefault();if(btn.id==="salesNav"){const sub=document.getElementById("salesSubnav");sub?.classList.toggle("open");activateTab("sales");}else activateTab(btn.dataset.tab)}));
document.querySelectorAll("[data-tab-target]").forEach(btn=>btn.addEventListener("click",(ev)=>{ev.preventDefault();activateTab(btn.dataset.tabTarget)}));
document.querySelectorAll("[data-sales-mode]").forEach(btn=>btn.addEventListener("click",(ev)=>{ev.preventDefault();activateTab("sales");renderSalesPage("daily");}));

document.querySelectorAll('[data-report-view]').forEach(btn=>btn.addEventListener('click',()=>makeReport(btn.dataset.reportView)));

$("reportDate")?.addEventListener('change',()=>makeReport(currentReportView));

// Keep the Reports tab and its content synchronized even when the browser restores
// the previous visual tab state after a reload.
syncReportTabButtons(currentReportView);
$("salesAddQuick")?.addEventListener('click',()=>document.getElementById('saleAmount')?.focus());
$("salesExportBtn")?.addEventListener('click',()=>exportCurrentTable('sales'));
$("reportExportBtn")?.addEventListener('click',()=>exportCurrentTable('report'));

$("reportPrintBtn")?.addEventListener('click',()=>window.print());$("salesPrintBtn")?.addEventListener('click',()=>window.print());

window.addEventListener("storage",()=>{syncStateFromStorage();if(!document.getElementById("dashboard")?.classList.contains("hidden"))refresh()});
window.addEventListener("bigguys:cloud-state",ev=>{const remote=ev.detail;if(!remote)return;restoreScheduleUiState();const localDrafts=preserveScheduleDrafts();state=remote;state.scheduleDrafts={...(state.scheduleDrafts||{}),...localDrafts};persistScheduleDrafts();cacheState();if(!document.getElementById("dashboard")?.classList.contains("hidden"))refresh();});
async function initCloud(){ restoreScheduleUiState(); state.scheduleDrafts={...loadScheduleDrafts(),...(state.scheduleDrafts||{})}; if(window.BigGuysCloud){ await window.BigGuysCloud.init(state,remote=>{ restoreScheduleUiState(); const localDrafts=preserveScheduleDrafts(); state=remote; state.scheduleDrafts={...(state.scheduleDrafts||{}),...localDrafts}; persistScheduleDrafts(); cacheState(); if(!document.getElementById("dashboard")?.classList.contains("hidden"))refresh(); }); } }
setInterval(()=>{if(!document.getElementById("dashboard")?.classList.contains("hidden")){refresh()}},2000); // Cloud sync starts only after a verified admin login or restored session.
// Never start the default DTR/anonymous Firebase login on the admin page.
window.addEventListener("load",()=>{restoreScheduleUiState();state.scheduleDrafts={...loadScheduleDrafts(),...(state.scheduleDrafts||{})};});
$("salesChartPeriod")?.addEventListener("change",refreshDashboardCharts);$("carwashChartPeriod")?.addEventListener("change",refreshDashboardCharts);
$("mobileMenu")?.addEventListener("click",()=>$("adminSidebar")?.classList.toggle("open"));
document.addEventListener("click",ev=>{const side=$("adminSidebar"),btn=$("mobileMenu");if(window.innerWidth<=950&&side?.classList.contains("open")&&!side.contains(ev.target)&&!btn?.contains(ev.target))side.classList.remove("open");});

setInterval(()=>{renderScheduleActionNote();const el=$("cloudStatus");if(!el)return;const c=window.BIGGUYS_CLOUD||{};if(c.ready&&c.lastSyncError)el.textContent="Cloud sync: ERROR — "+(c.lastSyncError.message||"write/read failed");else if(c.ready)el.textContent="Cloud sync: CONNECTED to Firebase";else if(c.status==="error")el.textContent="Cloud sync: ERROR — "+(c.error?.message||c.lastSyncError?.message||"Firebase connection failed");else if(c.status==="authenticated")el.textContent="Cloud sync: authenticated — starting Firestore…";else el.textContent=window.BigGuysCloud?.configured?"Cloud sync: waiting for Admin login":"Cloud sync: local mode";},1000);

