const KEY="bigguys_dtr_v2";
const MODEL_URLS=["https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights","https://justadudewhohacks.github.io/face-api.js/models"];
const DTR_WEEKDAYS=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
function mondayOfWeekISO(date){
 const d=new Date(String(date||today())+"T00:00:00");
 const day=d.getDay();
 const diff=day===0?-6:1-day;
 d.setDate(d.getDate()+diff);
 const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,"0"),dd=String(d.getDate()).padStart(2,"0");
 return `${y}-${m}-${dd}`;
}
function assignedDuty(employee,date=today()){return window.BigGuysShifts.assignmentForDate(employee,date);}
function scheduledSiteIdForEmployee(employee,date=today()){return assignedDuty(employee,date).site;}
function scheduleValueForEmployee(employee,date=today()){const duty=assignedDuty(employee,date);return duty.off?"off":duty.site;}
function assignedShift(employee,date=today()){return assignedDuty(employee,date).shift;}
function showRecognizedShift(employee,date=today()){
 const el=$("employeeDutyShift");if(el)el.textContent="Assigned shift: "+window.BigGuysShifts.scheduleLabel(employee,date,findTodayAttendance(employee.id,date));
}
function employeeSiteId(employee,date=today()){return scheduledSiteIdForEmployee(employee,date);}
function employeeSiteName(employee,date=today()){const id=employeeSiteId(employee,date);if(!id){const day=DTR_WEEKDAYS[new Date(date+"T00:00:00").getDay()];return `${day} — ${scheduleValueForEmployee(employee,date)==="off"?"OFF":"NO SCHEDULE"}`;}const s=window.BIGGUYS_DTR_SITES?.[id];return s?.name||"Unassigned Site";}
async function verifyEmployeeSite(employee){
 const siteId=employeeSiteId(employee);
 if(!siteId||!window.BIGGUYS_DTR_SITES?.[siteId])return false;
 // The employee may use the DTR ONLY inside the site assigned to that
 // employee for today. Being inside another approved site is never enough.
 // Do not require the assigned site to also be the globally-nearest site;
 // that can falsely reject a valid location near two approved geofences.
 if(window.BIGGUYS_DTR_IS_AT_ASSIGNED_SITE)return await window.BIGGUYS_DTR_IS_AT_ASSIGNED_SITE(siteId);
 if(window.BIGGUYS_DTR_IS_AT_SITE)return await window.BIGGUYS_DTR_IS_AT_SITE(siteId);
 return false;
}
let state=JSON.parse(localStorage.getItem(KEY)||'{"employees":[],"attendance":[],"sales":[],"faces":{}}');
let stream=null, modelsReady=false, recognizedEmployee=null, scanning=false, validSince=0, captureBusy=false, recordBusy=false, recognitionToastTimer=null, nextRecognitionAt=0;
const $=id=>document.getElementById(id);
const cacheState=()=>{const c={...state,faces:{},lastFaceCapture:null};try{localStorage.setItem(KEY,JSON.stringify(c));}catch(e){console.warn("Local cache skipped:",e);}};
const save=()=>{cacheState(); if(window.BIGGUYS_CLOUD?.ready) window.BigGuysCloud.push(state).catch(console.warn);};
const LAST_CAPTURE_KEY="bigguys_last_face_capture";
const CAPTURE_HOLD_MS=500;
let attendanceCooldownUntil=0;
let salesSession=null,salesExpiryTimer=null,salesSubmitBusy=false;
let lastVerifiedAt=0, salesSummarySession=null, salesSummaryTimer=null;
const SALES_RECOGNITION_MS=15000, SALES_FORM_MS=120000;
function disableSalesAction(){lastVerifiedAt=0;$("enterSales").disabled=true;$("viewSalesSummary").disabled=true;}
function clearSalesSession(){
 clearTimeout(salesExpiryTimer);salesExpiryTimer=null;salesSession=null;
 const dialog=$("employeeSalesDialog");
 if(dialog.open)dialog.close();
 $("employeeSalesForm").reset();
}
function finishSalesSession(message){
 clearSalesSession();clearAfterAttendance(message);
}
function salesFeedback(message,error=false){
 const node=$("employeeSalesStatus");node.textContent=message;node.classList.toggle("cash-short",error);
}
function showSalesResult(message,error=false){
 const result=document.createElement("div");result.className=error?"result late-result":"result success";result.textContent=message;
 $("result").replaceChildren(result);
}
function pendingSaleKey(employeeId,date){return `bigguys_unconfirmed_sale:${employeeId}:${date}`;}
function loadUnconfirmedSale(employeeId,date){
 try{return JSON.parse(sessionStorage.getItem(pendingSaleKey(employeeId,date))||"null");}catch{return null;}
}
function rememberUnconfirmedSale(session){
 try{sessionStorage.setItem(pendingSaleKey(session.employeeId,session.date),JSON.stringify({id:session.id,payload:session.payload}));}catch{}
}
function forgetUnconfirmedSale(session){
 try{sessionStorage.removeItem(pendingSaleKey(session.employeeId,session.date));}catch{}
}
function receiptStorageKey(employeeId,date){return `bigguys_sale_receipts:${employeeId}:${date}`;}
function receiptIds(employeeId,date){
 try{const ids=JSON.parse(localStorage.getItem(receiptStorageKey(employeeId,date))||"[]");return Array.isArray(ids)?ids:[];}catch{return [];}
}
function rememberSaleReceipt(session){
 try{const ids=receiptIds(session.employeeId,session.date);localStorage.setItem(receiptStorageKey(session.employeeId,session.date),JSON.stringify([...new Set([...ids,session.id])]));}catch(err){console.warn("Receipt index could not be saved",err);}
}
function closeSalesSummary(){
 clearTimeout(salesSummaryTimer);salesSummaryTimer=null;salesSummarySession=null;
 const dialog=$("employeeSalesSummaryDialog");if(dialog.open)dialog.close();
 $("employeeSalesSummaryContent").replaceChildren();$("employeeSalesSummaryIdentity").textContent="";
}
function endSalesSummary(){closeSalesSummary();clearAfterAttendance("Sales summary closed. Scan again to continue.");}
const saleSummaryMoney=n=>new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP"}).format(n);
function receiptTotals(rows){
 const totals={pending:{count:0,amount:0},approved:{count:0,amount:0},rejected:{count:0,amount:0}};
 for(const row of rows){if(!Object.hasOwn(totals,row.status))continue;totals[row.status].count++;totals[row.status].amount+=Math.round(Number(row.amount||0)*100);}
 for(const item of Object.values(totals))item.amount/=100;
 return totals;
}
async function refreshEmployeeSalesSummary(){
 const session=salesSummarySession;if(!session||session.loading)return;
 const host=$("employeeSalesSummaryContent"),refreshBtn=$("refreshEmployeeSalesSummary");session.loading=true;refreshBtn.disabled=true;host.textContent="Checking receipts in Firebase…";
 try{
  const result=await window.BigGuysCloud.readOwnSalesReceipts(session.employeeId,session.date,receiptIds(session.employeeId,session.date));
  if(salesSummarySession!==session)return;
  const rows=result.rows.slice().sort((a,b)=>String(b.time).localeCompare(String(a.time))),totals=receiptTotals(rows);
  host.replaceChildren();
  const grid=document.createElement("div");grid.className="sale-summary-grid";
  for(const [status,label] of [["approved","Approved"],["pending","Pending"],["rejected","Rejected"]]){
   const card=document.createElement("div");card.className="sale-summary-stat "+status;
   const name=document.createElement("span");name.textContent=label+" · "+totals[status].count;
   const amount=document.createElement("strong");amount.textContent=saleSummaryMoney(totals[status].amount);card.append(name,amount);grid.append(card);
  }
  host.append(grid);
  const count=document.createElement("p");count.className="sale-summary-note";count.textContent=rows.length+" confirmed receipt"+(rows.length===1?"":"s")+(result.unavailable?" · "+result.unavailable+" unavailable; totals may be incomplete":"");host.append(count);
  for(const r of rows){const item=document.createElement("div");item.className="sale-summary-receipt";const info=document.createElement("div");const label=document.createElement("strong");label.textContent=r.category+" · "+saleSummaryMoney(r.amount);const time=document.createElement("small");time.textContent=r.time;info.append(label,time);const status=document.createElement("span");status.className="sale-summary-status "+r.status;status.textContent=r.status;item.append(info,status);host.append(item);}
 }catch(error){if(salesSummarySession===session)host.textContent="Unable to verify receipts. Refresh to retry.";}
 finally{if(salesSummarySession===session){session.loading=false;refreshBtn.disabled=false;}}
}
function openEmployeeSalesSummary(){
 if(recordBusy||salesSession||salesSubmitBusy||salesSummarySession||!recognizedEmployee||!lastVerifiedAt||performance.now()-lastVerifiedAt>=SALES_RECOGNITION_MS||!window.__DTR_ACCESS_UNLOCKED__)return;
 const employee=recognizedEmployee,date=today();
 salesSummarySession={employeeId:String(employee.id),date,siteId:employeeSiteId(employee,date),shiftId:assignedShift(employee,date)?.id};
 $("employeeSalesSummaryIdentity").textContent=employee.name+" · "+date;
 $("timeIn").disabled=true;$("timeOut").disabled=true;disableSalesAction();clearTimeout(recognitionToastTimer);recognitionToastTimer=null;
 $("employeeSalesSummaryDialog").showModal();
 salesSummaryTimer=setTimeout(endSalesSummary,45000);refreshEmployeeSalesSummary();
}
function openEmployeeSales(){
 if(recordBusy||salesSession||!recognizedEmployee||!lastVerifiedAt||performance.now()-lastVerifiedAt>=SALES_RECOGNITION_MS||!window.__DTR_ACCESS_UNLOCKED__)return;
 const employee=recognizedEmployee, date=today();
 const id=crypto.randomUUID?crypto.randomUUID():`sale_${Date.now()}_${Math.random().toString(36).slice(2)}`;
 salesSession={id,employeeId:String(employee.id),date,siteId:employeeSiteId(employee,date),shiftId:assignedShift(employee,date)?.id,expiresAt:performance.now()+SALES_FORM_MS};
 $("employeeSalesForm").reset();salesFeedback("");
 const unconfirmed=loadUnconfirmedSale(salesSession.employeeId,date);
 if(unconfirmed?.id&&unconfirmed.payload?.employeeId===salesSession.employeeId&&unconfirmed.payload?.date===date&&unconfirmed.payload?.siteId===salesSession.siteId){
  salesSession.id=unconfirmed.id;salesSession.payload=unconfirmed.payload;
  $("employeeSalesAmount").value=unconfirmed.payload.amount;
  $("employeeSalesRemittance").value=unconfirmed.payload.remittance;
  $("employeeSalesExpense").value=unconfirmed.payload.expense;
  $("employeeSalesCategory").value=unconfirmed.payload.category;
  salesFeedback("A previous submission was not confirmed. Retry the same details to avoid a duplicate.");
 }
 $("employeeSalesIdentity").textContent=`${employee.name} • ${employee.id}`;
 $("employeeSalesDate").textContent=`${date} • ${employeeSiteName(employee,date)} • ${assignedShift(employee,date)?.label||"No shift"}`;
 $("timeIn").disabled=true;$("timeOut").disabled=true;disableSalesAction();
 if(recognitionToastTimer){clearTimeout(recognitionToastTimer);recognitionToastTimer=null;}
 $("employeeSalesDialog").showModal();
 salesExpiryTimer=setTimeout(()=>{
  if(salesSubmitBusy)return;
  showSalesResult("Sales session expired. Scan your face again to enter sales.",true);
  finishSalesSession("Scan your face again to continue.");
 },SALES_FORM_MS);
}
async function submitEmployeeSales(event){
 event.preventDefault();
 if(salesSubmitBusy||!salesSession)return;
 const session=salesSession, employee=(state.employees||[]).find(e=>String(e.id)===session.employeeId);
 const amount=Number($("employeeSalesAmount").value),remittance=Number($("employeeSalesRemittance").value),expense=Number($("employeeSalesExpense").value);
 const category=$("employeeSalesCategory").value;
 if(![amount,remittance,expense].every(x=>Number.isFinite(x)&&x>=0&&x<100000000&&Math.abs(x*100-Math.round(x*100))<0.00001)||amount<=0||!["Carwash","Detailing"].includes(category)){salesFeedback("Enter valid amounts and a service category.",true);return;}
 if(!employee||!window.__DTR_ACCESS_UNLOCKED__||session.date!==today()||performance.now()>=session.expiresAt||employeeSiteId(employee)!==session.siteId||assignedShift(employee)?.id!==session.shiftId){
  showSalesResult("Verification expired or schedule changed. Scan again.",true);finishSalesSession("Scan again to enter sales.");return;
 }
 salesSubmitBusy=true;
 $("submitEmployeeSales").disabled=true;$("cancelEmployeeSales").disabled=true;
 salesFeedback("Verifying location and submitting…");
 try{
  if(!await verifyEmployeeSite(employee)||salesSession!==session||!window.__DTR_ACCESS_UNLOCKED__||performance.now()>=session.expiresAt)throw new Error("Location or verification expired. Scan again at your assigned site.");
  if(!window.BigGuysCloud?.submitFaceSale)throw new Error("Cloud connection unavailable. Sales were not submitted.");
  // A submission is not a sale. The same ID is retained on retry so a lost
  // acknowledgement cannot create a second request.
  const submitted=session.payload||{employeeId:session.employeeId,date:session.date,time:timeNow(),siteId:session.siteId,amount,remittance,expense,category};
  if(session.payload&&(amount!==submitted.amount||remittance!==submitted.remittance||expense!==submitted.expense||category!==submitted.category))throw new Error("Retry the original amounts to check whether the previous submission succeeded.");
  session.payload=submitted;rememberUnconfirmedSale(session);rememberSaleReceipt(session);
  const receipt=await window.BigGuysCloud.submitFaceSale(session.id,submitted);
  const status=receipt.status;forgetUnconfirmedSale(session);
  if(salesSession!==session)return;
  showSalesResult(status==="approved"?"✓ Sales already approved.":status==="rejected"?"Sales already rejected by admin.":"✓ Sales submitted — pending admin approval.",status==="rejected");
  finishSalesSession("Sales submission saved. Ready for the next face scan.");
 }catch(err){
  console.warn("Face sales submission failed:",err);
  if(salesSession===session){
   salesFeedback(`Could not confirm submission: ${err?.message||err}. Retry with the same details.`,true);
  }
 }finally{
  salesSubmitBusy=false;$("submitEmployeeSales").disabled=false;$("cancelEmployeeSales").disabled=false;
 }
}
$("enterSales").onclick=openEmployeeSales;
$("viewSalesSummary").onclick=openEmployeeSalesSummary;
$("closeEmployeeSalesSummary").onclick=endSalesSummary;
$("doneEmployeeSalesSummary").onclick=endSalesSummary;
$("refreshEmployeeSalesSummary").onclick=refreshEmployeeSalesSummary;
$("employeeSalesSummaryDialog").addEventListener("cancel",e=>{e.preventDefault();endSalesSummary();});
$("employeeSalesForm").onsubmit=submitEmployeeSales;
$("cancelEmployeeSales").onclick=()=>{if(!salesSubmitBusy)finishSalesSession("Sales entry closed. Ready for the next scan.");};
$("employeeSalesDialog").addEventListener("cancel",event=>{event.preventDefault();if(!salesSubmitBusy)finishSalesSession("Sales entry closed. Ready for the next scan.");});
const today=()=>{const n=new Date();const y=n.getFullYear(),m=String(n.getMonth()+1).padStart(2,"0"),d=String(n.getDate()).padStart(2,"0");return `${y}-${m}-${d}`};
const timeNow=()=>new Date().toTimeString().slice(0,8);
const minutes=t=>{const [h,m]=t.split(":").map(Number);return h*60+m};
function findTodayAttendance(employeeId,date=today()){
 const rows=(state.attendance||[]).filter(a=>String(a.employeeId)===String(employeeId)&&a.date===date&&(a.clockIn||a.clockOut));
 return rows.sort((a,b)=>String(a.clockInAt||a.clockIn||"").localeCompare(String(b.clockInAt||b.clockIn||"")))[0]||null;
}
function updateDtrClock(){const n=new Date();if($("liveTime"))$("liveTime").textContent=n.toLocaleTimeString("en-PH",{hour12:true});if($("liveDate"))$("liveDate").textContent=n.toLocaleDateString("en-PH",{weekday:"long",year:"numeric",month:"long",day:"numeric"})}
function startDtrClock(){clearInterval(window.bigGuysDtrClock);updateDtrClock();window.bigGuysDtrClock=setInterval(updateDtrClock,1000);}
startDtrClock();
document.addEventListener("visibilitychange",()=>{if(!document.hidden)startDtrClock();});
function setOval(status){const oval=$("ovalFrame");oval.classList.remove("oval-red","oval-green");oval.classList.add(status==="good"?"oval-green":"oval-red")}
function resetRecognition(message="Place your face inside the oval."){closeSalesSummary();disableSalesAction();recognizedEmployee=null;validSince=0;captureBusy=false;if(recognitionToastTimer){clearTimeout(recognitionToastTimer);recognitionToastTimer=null;}$("cameraStatus").textContent=message;$("recognized").classList.add("hidden");$("timeIn").disabled=true;$("timeOut").disabled=true}
async function loadModels(){
 if(modelsReady)return true;
 if(typeof faceapi==="undefined"){$("cameraStatus").textContent="Face recognition library did not load. Refresh the page.";setOval("bad");return false}
 $("cameraStatus").textContent="Loading face recognition…";
 for(const url of MODEL_URLS){try{await Promise.all([faceapi.nets.tinyFaceDetector.loadFromUri(url),faceapi.nets.faceLandmark68TinyNet.loadFromUri(url),faceapi.nets.faceRecognitionNet.loadFromUri(url)]);modelsReady=true;return true}catch(err){console.warn("Face model source failed:",url,err)}}
 $("cameraStatus").textContent="Face recognition model could not load. Check your internet connection and refresh.";setOval("bad");return false;
}
function stopDtrForLocation(){
 clearSalesSession();disableSalesAction();
 try{if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}}catch(e){}
 scanning=false;captureBusy=false;recognizedEmployee=null;validSince=0;
 if(window.BIGGUYS_DTR_STOP_LOCATION_WATCH)window.BIGGUYS_DTR_STOP_LOCATION_WATCH();
 try{if($("camera"))$("camera").srcObject=null;}catch(e){}
 resetRecognition("DTR closed — return to your assigned site to continue.");
}
window.stopDtrForLocation=stopDtrForLocation;
async function startCamera(){
 if(!await loadModels())return;
 try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});$("camera").srcObject=stream;$("cameraStatus").textContent="Scanning live — place one face inside the red oval.";setOval("bad");scanLoop()}catch(err){console.error(err);$("cameraStatus").textContent="Camera permission is required.";setOval("bad")}
}
function normalizeFaceRecords(value){
 if(!value)return [];
 if(Array.isArray(value)&&value.length&&Array.isArray(value[0]))return value;
 if(Array.isArray(value)&&value.length&&value.every(x=>x&&typeof x==="object"&&Array.isArray(x.values)))return value.map(x=>x.values);
 if(Array.isArray(value))return [value];
 return [];
}
function faceDistance(a,b){let sum=0;for(let i=0;i<a.length;i++){const d=a[i]-b[i];sum+=d*d}return Math.sqrt(sum)}
function faceIsInsideOval(d){
 const video=$("camera"),w=video.videoWidth||720,h=video.videoHeight||720,box=d.detection.box;
 const cx=(box.x+box.width/2)/w,cy=(box.y+box.height/2)/h;
 const rx=.23,ry=.40,ellipse=((cx-.5)**2)/(rx**2)+((cy-.50)**2)/(ry**2);
 const faceHeight=box.height/h,faceWidth=box.width/w;
 return ellipse<=1&&faceHeight>=.22&&faceHeight<=.82&&faceWidth>=.14&&faceWidth<=.72;
}
function bestEmployee(descriptor){
 let best=null,bestDistance=Infinity;
 const employeesById=new Map();
 (state.employees||[]).forEach(e=>{
   const id=String(e?.id||e?.employeeId||'').trim();
   if(id)employeesById.set(id,e);
 });
 const faceEntries=Object.entries(state.faces||{});
 for(const [faceEmployeeId,rawRecords] of faceEntries){
   const key=String(faceEmployeeId||'').trim();
   // Firebase face records are keyed by the employee ID. Keep the lookup strict
   // so one employee's face can never be assigned to another employee.
   const employee=employeesById.get(key);
   if(!employee)continue;
   const records=normalizeFaceRecords(rawRecords);
   for(const stored of records){
     if(!Array.isArray(stored)||stored.length!==128)continue;
     const d=faceDistance(Array.from(descriptor),stored);
     if(d<bestDistance){bestDistance=d;best=employee;}
   }
 }
 return {employee:best,distance:bestDistance};
}
function saveFaceSnapshot(employee,detection){
 try{
  const video=$("camera"),oval=$("ovalFrame");
  const vr=video.getBoundingClientRect(),or=oval.getBoundingClientRect();
  const vw=video.videoWidth||720,vh=video.videoHeight||720,dw=vr.width||video.clientWidth||720,dh=vr.height||video.clientHeight||430;
  const scale=Math.max(dw/vw,dh/vh),rw=vw*scale,rh=vh*scale,ox=(dw-rw)/2,oy=(dh-rh)/2;
  const x=or.left-vr.left,y=or.top-vr.top,w=or.width,h=or.height;
  const sx=Math.max(0,(x-ox)/scale),sy=Math.max(0,(y-oy)/scale),ex=Math.min(vw,(x+w-ox)/scale),ey=Math.min(vh,(y+h-oy)/scale);
  const sw=Math.max(1,ex-sx),sh=Math.max(1,ey-sy),canvas=document.createElement("canvas");
  canvas.width=360;canvas.height=Math.max(420,Math.round(360*sh/sw));
  const ctx=canvas.getContext("2d");ctx.save();ctx.translate(canvas.width,0);ctx.scale(-1,1);ctx.drawImage(video,sx,sy,sw,sh,0,0,canvas.width,canvas.height);ctx.restore();
  const snap={employeeId:employee.id,name:employee.name,dataUrl:canvas.toDataURL("image/jpeg",.88),capturedAt:new Date().toISOString()}; localStorage.setItem(LAST_CAPTURE_KEY,JSON.stringify(snap)); state.lastFaceCapture=snap; if(window.BigGuysCloud?.saveAttendanceSnapshot){ window.BigGuysCloud.saveAttendanceSnapshot(snap).catch(console.warn); }
 }catch(err){console.warn("Could not save face snapshot",err)}
}
function updateAttendanceControls(employee){
 const date=today();
 const attendance=findTodayAttendance(employee.id,date);
 const statusEl=$("attendanceStatus");
 const timeInBtn=$("timeIn"),timeOutBtn=$("timeOut");
 if(!attendance){
  statusEl.textContent="● NOT SIGNED IN — TIME IN AVAILABLE";
  statusEl.className="attendance-status not-signed";
  timeInBtn.disabled=false; timeOutBtn.disabled=true;
  return null;
 }
 if(attendance.clockOut){
  statusEl.textContent=`✓ SIGNED OUT — TIME IN ${attendance.clockIn||"—"} • TIME OUT ${attendance.clockOut}`;
  statusEl.className="attendance-status signed-out";
  timeInBtn.disabled=true; timeOutBtn.disabled=true;
  return attendance;
 }
 statusEl.textContent=`✓ SIGNED IN — TIME IN ${attendance.clockIn||"—"} • TIME OUT AVAILABLE`;
 statusEl.className="attendance-status signed-in";
 timeInBtn.disabled=true; timeOutBtn.disabled=false;
 return attendance;
}

async function verifyFace(detection){
 const match=bestEmployee(detection.descriptor);
 if(salesSession||salesSubmitBusy||recordBusy)return;
  if(salesSummarySession)return;
 if(recognizedEmployee&&String(recognizedEmployee.id)!==String(match.employee?.id||""))resetRecognition("Verifying the next employee…");
 if(match.employee&&match.distance<=.60){
  const verifiedDuty=assignedDuty(match.employee);
  const atAssignedSite=await verifyEmployeeSite(match.employee);
  if(salesSession||salesSubmitBusy||recordBusy||salesSummarySession||!window.__DTR_ACCESS_UNLOCKED__)return;
  const currentEmployee=(state.employees||[]).find(e=>String(e.id)===String(match.employee.id));
  const currentDuty=assignedDuty(currentEmployee);
  if(!currentEmployee||verifiedDuty.site!==currentDuty.site||verifiedDuty.shift?.id!==currentDuty.shift?.id){resetRecognition("Schedule changed. Scan again.");return;}
  if(!atAssignedSite){
   const assignedName=employeeSiteName(match.employee);
   const currentId=window.__DTR_CURRENT_SITE_ID__;
   const currentName=window.BIGGUYS_DTR_SITES?.[currentId]?.name || "another location";
   recognizedEmployee=null;
   if(window.lockDtrForLocation){
     window.lockDtrForLocation(`You are not assigned on this site.\n\nCurrent location: ${currentName}\nYou are assigned to: ${assignedName} today.`);
   }else{
     resetRecognition(`YOU ARE NOT ASSIGNED ON THIS SITE\n\nCurrent location: ${currentName}\nYou are assigned to: ${assignedName} today.`);
   }
   setOval("bad");
   return;
  }
  recognizedEmployee=match.employee;
  if(window.BIGGUYS_DTR_SET_ASSIGNED_SITE)window.BIGGUYS_DTR_SET_ASSIGNED_SITE(employeeSiteId(match.employee));
  nextRecognitionAt=performance.now()+2000;
  lastVerifiedAt=performance.now();$("enterSales").disabled=false;$("viewSalesSummary").disabled=false;
  saveFaceSnapshot(match.employee,detection);
  $("employeeName").textContent=match.employee.name;
  $("employeeId").textContent=match.employee.id;
  showRecognizedShift(match.employee);
  $("recognized").classList.remove("hidden");
  if(recognitionToastTimer) clearTimeout(recognitionToastTimer);
  recognitionToastTimer=setTimeout(()=>{
    resetRecognition("Scan your face again to choose an action.");
    recognitionToastTimer=null;
  },SALES_RECOGNITION_MS);
  const current=updateAttendanceControls(match.employee);
  $("cameraStatus").textContent=current?.clockOut?`✓ ${match.employee.name} already completed TIME IN and TIME OUT today.`:current?.clockIn?`✓ ${match.employee.name} is already SIGNED IN — TIME OUT is available.`:`✓ ${match.employee.name} recognized — TIME IN is available.`;
  setOval("good");
  // A verified first face scan automatically records Time In once per day.
  // Existing Time Out remains manual to prevent accidental clock-outs.
  if(!current?.clockIn && !recordBusy && performance.now()>=attendanceCooldownUntil){
   await record("in",{retainVerified:true});
  }
 }else{resetRecognition(match.employee?`Face detected, but match is not strong enough (${match.distance.toFixed(2)}). Look straight at the camera.`:"Face captured, but this employee is not enrolled.");setOval("bad")}
}
async function scanLoop(){
 if(scanning||!modelsReady)return;scanning=true;
 try{
  if(salesSession||salesSubmitBusy||recordBusy)return;
  if(salesSummarySession)return;
  const video=$("camera");
  if(video.readyState<2){$("cameraStatus").textContent="Starting live face scan…";return}
  if(performance.now()<attendanceCooldownUntil){
    setOval("bad");
    $("cameraStatus").textContent="🔴 Ready — place the next face inside the oval.";
    return;
  }
  const detection=await faceapi.detectSingleFace(video,new faceapi.TinyFaceDetectorOptions({inputSize:416,scoreThreshold:.45})).withFaceLandmarks(true).withFaceDescriptor();
  if(detection){
   if(faceIsInsideOval(detection)){
    setOval("good");
    if(performance.now()>=nextRecognitionAt){
      if(!validSince)validSince=performance.now();
      const held=performance.now()-validSince;
      if(held>=CAPTURE_HOLD_MS&&!captureBusy){
        captureBusy=true;
        $("cameraStatus").textContent="✓ Face position correct — capturing and verifying…";
        await verifyFace(detection);
      }else if(!captureBusy){
        $("cameraStatus").textContent=`✓ Face position correct — automatic capture in ${Math.max(0,(CAPTURE_HOLD_MS-held)/1000).toFixed(1)}s`;
      }
    }
   }else{
    validSince=0;captureBusy=false;
    if(performance.now()>=nextRecognitionAt){setOval("bad");$("cameraStatus").textContent="🔴 Keep your face centered inside the red oval."}
   }
  }else{
   if(performance.now()>=nextRecognitionAt){validSince=0;captureBusy=false;setOval("bad");$("cameraStatus").textContent="🔴 No clear face detected — place your face inside the oval."}
  }
 }catch(err){
  console.error("Face scan error:",err);
  if(performance.now()>=nextRecognitionAt){setOval("bad");$("cameraStatus").textContent="Face scan is retrying…"}
 }finally{scanning=false;setTimeout(scanLoop,120)}
}
function clearAfterAttendance(message){
 disableSalesAction();
 recognizedEmployee=null;
 validSince=0;
 captureBusy=false;
 if(recognitionToastTimer){clearTimeout(recognitionToastTimer);recognitionToastTimer=null;}
 attendanceCooldownUntil=performance.now()+300;
 nextRecognitionAt=performance.now()+300;
 $("recognized").classList.add("hidden");
 $("timeIn").disabled=true;
 $("timeOut").disabled=true;
 setOval("bad");
 $("cameraStatus").textContent=message||"🔴 Ready — place the next face inside the oval.";
}
function speakAttendance(message){
 try{
  if("speechSynthesis" in window){window.speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(message);u.lang="en-US";u.rate=.92;u.pitch=1;window.speechSynthesis.speak(u);}
 }catch(e){console.warn("Voice confirmation unavailable:",e)}
}
async function record(type,{retainVerified=false}={}){
 if(recordBusy||salesSession||salesSubmitBusy||salesSummarySession)return;
 if(!recognizedEmployee){$("result").innerHTML='<div class="result late-result">Face not recognized.</div>';return}
 const employee=recognizedEmployee;
 const verificationAt=lastVerifiedAt;
 const date=today(), nowDate=new Date(), now=timeNow(), iso=nowDate.toISOString();
 const duty=assignedDuty(employee,date);
 recordBusy=true;
 $("timeIn").disabled=true; $("timeOut").disabled=true;disableSalesAction();
 let siteOk=false;try{siteOk=await verifyEmployeeSite(employee);}catch(err){console.warn("Location verification failed:",err);}
 const latest=(state.employees||[]).find(e=>String(e.id)===String(employee.id));
 const freshDuty=assignedDuty(latest,date);
 if(!siteOk||!window.__DTR_ACCESS_UNLOCKED__||date!==today()||!duty.shift||freshDuty.site!==duty.site||freshDuty.shift?.id!==duty.shift.id){
  recordBusy=false;
  $("result").innerHTML=`<div class="result late-result">LOCATION NOT AUTHORIZED<br><br>${employee.name} is assigned to ${employeeSiteName(employee)}.<br>Please move to the assigned site before recording attendance.</div>`;
  clearAfterAttendance("🔴 Wrong location — attendance is blocked for this employee.");
  return;
 }
 let attendance=findTodayAttendance(employee.id,date);
 try{
  if(type==="in"){
   if(attendance){
    updateAttendanceControls(employee);
    $("result").innerHTML=`<div class="result late-result">ALREADY SIGNED IN<br><br>${employee.name}<br>TIME IN: ${attendance.clockIn||"—"}</div>`;
    clearAfterAttendance("🔴 Already signed in — scan again for another employee.");
    recordBusy=false;
    return;
   }
   const shift=duty.shift;
   const diff=minutes(now)-minutes(shift.start),status=window.BigGuysShifts.statusForTime(now,shift);
   const scheduledSiteId=employeeSiteId(employee,date);
   const actualSiteId=window.__DTR_CURRENT_SITE_ID__||"";
   attendance={id:`attendance_${String(employee.id).replace(/[^a-zA-Z0-9_-]/g,"_")}_${date}`,date,employeeId:employee.id,clockIn:now,clockInAt:iso,clockOut:null,clockOutAt:null,status,scheduledStart:shift.start,scheduledEnd:shift.end,scheduledShiftId:shift.id,punchType:"in",scheduledSiteId,actualSiteId};
   if(window.BigGuysCloud?.saveAttendance){ state=await window.BigGuysCloud.saveAttendance(attendance); cacheState(); } else { state.attendance=state.attendance||[]; state.attendance.push(attendance); save(); }
   showRecognizedShift(employee,date);
   const statusText=status==="late"?`🔴 LATE — ${diff} minutes late`:status==="early"?`🔵 EARLY — ${Math.abs(diff)} minutes early`:"ON TIME";
   $("result").innerHTML=`<div class="result ${status==="late"?"late-result":"success"}>✓ TIME IN RECORDED<br><br>${employee.name}<br>${now}<br><br>${shift.label}<br>${statusText}</div>`;
   speakAttendance("Time in recorded.");
  }else{
   if(!attendance){
    $("result").innerHTML='<div class="result late-result">NOT SIGNED IN — TIME IN must be recorded first.</div>';
    clearAfterAttendance("🔴 Not signed in — scan again and choose TIME IN first.");
    recordBusy=false;
    return;
   }
   if(attendance.clockOut){
    $("result").innerHTML=`<div class="result late-result">ALREADY SIGNED OUT<br><br>${employee.name}<br>TIME OUT: ${attendance.clockOut}</div>`;
    clearAfterAttendance("🔴 Already signed out — scanning for the next employee…");
    recordBusy=false;
    return;
   }
   attendance.clockOut=now;
   attendance.clockOutAt=iso;
   attendance.punchType="out";
   if(window.BigGuysCloud?.saveAttendance){ state=await window.BigGuysCloud.saveAttendance(attendance); cacheState(); } else save();
   $("result").innerHTML=`<div class="result success">✓ TIME OUT RECORDED<br><br>${employee.name}<br>${now}</div>`;
   speakAttendance("Time out recorded.");
  }
 }catch(err){
  console.error("Attendance save failed:",err);
  $("result").innerHTML=`<div class="result late-result">ATTENDANCE WAS NOT SAVED<br><br>${err?.code||err?.message||err}</div>`;
  updateAttendanceControls(employee);
  recordBusy=false;
  return;
 }
 recordBusy=false;
 if(type==="in"&&retainVerified&&recognizedEmployee?.id===employee.id&&verificationAt&&performance.now()-verificationAt<SALES_RECOGNITION_MS&&window.__DTR_ACCESS_UNLOCKED__){
  // Preserve a short verified action window after automatic Time In.
  // Scanning still allows a different employee to replace this identity.
  lastVerifiedAt=verificationAt;
  $("enterSales").disabled=false;$("viewSalesSummary").disabled=false;
  updateAttendanceControls(employee);
  $("cameraStatus").textContent="✓ Time In saved. Enter Sales, Time Out, or scan the next employee.";
  return;
 }
 clearAfterAttendance("🔴 Attendance saved — scanning for the next employee…");
}
$("timeIn").onclick=()=>record("in");$("timeOut").onclick=()=>record("out");async function handleRemoteDtrState(remote){
 if(!remote||typeof remote!=="object")return;
 const previous=state;
 state=remote;
 cacheState();
 // Firestore listeners deliver schedule/employee changes in near-real-time.
 // If the currently recognized employee's schedule changes, immediately
 // switch the live geofence to the new assigned site and re-check GPS.
 if(salesSummarySession){
  const current=state.employees?.find(e=>String(e.id)===salesSummarySession.employeeId);
  if(!current||employeeSiteId(current)!==salesSummarySession.siteId||assignedShift(current)?.id!==salesSummarySession.shiftId||salesSummarySession.date!==today()){endSalesSummary();}
 }
 if(salesSession){
  const current=state.employees?.find(e=>String(e.id)===salesSession.employeeId);
  if(!current||employeeSiteId(current)!==salesSession.siteId||assignedShift(current)?.id!==salesSession.shiftId){
   showSalesResult("Schedule changed. Scan again before entering sales.",true);
   finishSalesSession("Schedule changed — scan again.");
  }
 }
 if(recognizedEmployee?.id){ 
  const updated=(state.employees||[]).find(e=>String(e?.id)===String(recognizedEmployee.id));
  if(updated){
   const before=assignedDuty(recognizedEmployee),after=assignedDuty(updated);
   if(before.site!==after.site||before.shift?.id!==after.shift?.id){
    resetRecognition("Assigned duty changed. Scan again to use the latest schedule.");
    return;
   }
   recognizedEmployee=updated;
   showRecognizedShift(updated);
   const newSite=employeeSiteId(updated);
   if(window.BIGGUYS_DTR_SET_ASSIGNED_SITE)window.BIGGUYS_DTR_SET_ASSIGNED_SITE(newSite||null);
   if(newSite){
    const ok=await verifyEmployeeSite(updated);
    if(!ok){
     if(window.lockDtrForLocation)window.lockDtrForLocation(`Your schedule changed to ${employeeSiteName(updated)}, and your current location is not inside that assigned site.`);
     else if(window.BIGGUYS_DTR_LOCATION_CHECK)window.BIGGUYS_DTR_LOCATION_CHECK();
    }else if($("cameraStatus")){
     $("cameraStatus").textContent=`✓ Schedule updated live — ${employeeSiteName(updated)} is your assigned site.`;
    }
   }else{
    if(window.lockDtrForLocation)window.lockDtrForLocation(`Your schedule changed to OFF for today. DTR is locked until you have an assigned work site.`);
   }
  }
 }
}
async function initCloud(){
 if(!window.BigGuysCloud)return false;
 const ok=await window.BigGuysCloud.init(state,remote=>{ handleRemoteDtrState(remote).catch(err=>console.warn("Live DTR state update failed:",err)); });
 if(!ok){
   const cloudErr=window.BIGGUYS_CLOUD?.lastSyncError;
   const code=cloudErr?.code||cloudErr?.message||"unknown Firebase error";
   console.error("DTR Firebase initialization failed:",cloudErr);
   $("cameraStatus").textContent=`Firebase could not load enrolled faces: ${code}`;
   setOval("bad");
   return false;
 }
 try{
   // Always fetch a fresh cloud state immediately before starting the scanner.
   // This prevents an empty/stale local cache from making an enrolled employee
   // appear as "not enrolled" on another device.
   if(window.BigGuysCloud.refresh){ state=await window.BigGuysCloud.refresh(); cacheState(); }
 }catch(err){
   console.error("Fresh face-record sync failed:",err);
   $("cameraStatus").textContent=`Firebase face records could not be loaded: ${err?.code||err?.message||err}`;
   setOval("bad");
   return false;
 }
 return true;
}
window.addEventListener("beforeunload",()=>stream?.getTracks().forEach(t=>t.stop()));
async function bootDTR(){
 if(!window.__DTR_ACCESS_UNLOCKED__)return;
 if(await initCloud())startCamera();
}
window.addEventListener("dtr-access-unlocked",()=>{if(window.BIGGUYS_DTR_START_LOCATION_WATCH)window.BIGGUYS_DTR_START_LOCATION_WATCH();bootDTR();});
window.addEventListener("load",bootDTR);
