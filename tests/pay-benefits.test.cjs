const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../admin.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../admin.html'),'utf8');
function setup(){
 const employee={id:'e1',name:'Staff',hireDate:'2026-11-03'};
 const ctx={state:{employees:[employee],attendance:[],sales:[]},ATTENDANCE_START_DATE:'2026-11-03',today:()=> '2026-12-21',isBeforeHire:(e,d)=>d<e.hireDate,scheduledSiteId:()=>'',isEmployeeOff:()=>false,
 pay:()=>500,console};
 for(const [start,end] of [
 ['function isWorkedAttendance(a)','function pay(emp,date)'],
 ['function attendanceForEmployeeDate(employeeId,date)','function renderAttendanceAdmin(date)'],
 ['function payrollDates(month)','function renderPayroll()'],
 ['function priorCalendarDay(date)','function renderEmployeeDtr(id)']
 ])vm.runInNewContext(src.slice(src.indexOf(start),src.indexOf(end)),ctx);
 return {ctx,employee};
}
test('monthly incentive: early and on time +100, late -300, unexcused absence -500, form exempt, duplicates counted once',()=>{
 const {ctx,employee}=setup();
 const add=(date,status,extra={})=>ctx.state.attendance.push({employeeId:'e1',date,status,...extra});
 for(let day=1;day<=12;day++)add('2026-12-'+String(day).padStart(2,'0'),day===1?'early':'ontime',{clockIn:'08:00'});
 add('2026-12-01','ontime',{clockIn:'08:00'});
 add('2026-12-13','late',{clockIn:'09:00'});
 add('2026-12-14','absent',{autoAbsent:true,scheduledSiteId:'site1'});
 add('2026-12-15','excuse',{absenceFormSubmitted:true});
 add('2026-12-16','absent',{autoAbsent:true});
 add('2026-12-17','off');
 add('2026-12-22','ontime',{clockIn:'08:00'});
 add('2026-11-20','late',{clockIn:'09:00'});
 const result=ctx.monthlyIncentive(employee,'2026-12');
 assert.equal(result.earned,12);assert.equal(result.reward,1200);assert.equal(result.late,1);assert.equal(result.absent,1);assert.equal(result.excused,1);assert.equal(result.review,1);assert.equal(result.deductions,800);assert.equal(result.balance,400);
});
test('negative incentive cannot reduce regular payroll; missing scheduled DTR is review only',()=>{
 const {ctx,employee}=setup();
 ctx.state.attendance.push({employeeId:'e1',date:'2026-12-02',status:'awol',absenceConfirmed:true});
 ctx.scheduledSiteId=(_e,d)=>d==='2026-12-03'?'site1':'';
 const r=ctx.monthlyIncentive(employee,'2026-12');
 assert.equal(r.balance,0);assert.equal(r.absent,1);assert.equal(r.review,1);
 assert.equal(ctx.incentiveForDay(employee,'2026-12-04',{status:'absent'},'2026-12-21','site1',true),null);
 assert.equal(ctx.priorCalendarDay('2027-01-01'),'2026-12-31');
});
test('13th month uses per-employee calendar-year daily sales at 40%, excludes fees/incentives and divides by twelve',()=>{
 const {ctx,employee}=setup();
 ctx.state.sales=[
  {employeeId:'e1',date:'2026-11-15',amount:1000},
  {employeeId:'e1',date:'2026-11-15',amount:2000},
  {employeeId:'e1',date:'2026-12-15',amount:3000},
  {employeeId:'e2',date:'2026-12-15',amount:10000},
  {employeeId:'e1',date:'2025-12-15',amount:20000},
  {employeeId:'e1',date:'2026-12-22',amount:5000},
  {employeeId:'e1',date:'2026-11-01',amount:9999}
 ];
 ctx.state.attendance=[{employeeId:'e1',date:'2026-11-15',status:'ontime',clockIn:'08:00',incentive:100},{employeeId:'e1',date:'2026-12-15',status:'late',clockIn:'09:00',incentive:-300}];
 const result=ctx.annualThirteenth(employee,'2026');
 assert.equal(result.months.length,12);assert.equal(result.sales,600000);assert.equal(result.earnings,240000);assert.equal(result.months[10].earnings,120000);assert.equal(result.months[11].earnings,120000);assert.equal(result.estimate,20000);assert.equal(result.regular,100000);assert.equal(result.regularEstimate,8333);
});
test('both admin pages have month/year selectors and live refresh; absence form records are not limited to missing attendance',()=>{
 assert.match(html,/data-tab="incentives"/);assert.match(html,/data-tab="thirteenthPay"/);
 assert.match(html,/id="incentiveMonth" type="month"/);assert.match(html,/id="thirteenthYear" type="number"/);
 assert.match(src,/renderIncentives\(\);/);assert.match(src,/renderThirteenth\(\);/);
 assert.match(src,/\["absent","awol"\]\.includes\(String\(a.status\)\.toLowerCase\(\)\)/);
 assert.match(src,/absenceFormSubmitted:true/);
});

test('all benefit and monthly payroll tables have accessible independent scroll containers',()=>{
 const css=fs.readFileSync(path.join(__dirname,'../styles.css'),'utf8');
 for(const id of ['payrollTable','incentiveTable','incentiveDetail','thirteenthTable','thirteenthDetail']){
   assert.match(html,new RegExp('id="'+id+'" class="table-scroll benefit-table-scroll" tabindex="0" role="region" aria-label="[^"]+"'));
   assert.ok(src.includes('renderBenefitTable("'+id+'"'));
 }
 assert.match(css,/\.benefit-table-scroll\.table-scroll\{[^}]*max-height:[^}]*overflow:auto/);
 assert.match(css,/\.benefit-table-scroll \.table thead th\{position:sticky;top:0;/);
});
test('benefit scroll positions survive markup refresh, reset when a filter changes, and avoid replacing identical markup',()=>{
 let writes=0,markup='';
 const host={dataset:{},scrollTop:0,scrollLeft:0,get innerHTML(){return markup},set innerHTML(value){markup=value;writes++;this.scrollTop=0;this.scrollLeft=0;}};
 const ctx={$:()=>host};
 vm.runInNewContext(src.slice(src.indexOf('function renderBenefitTable('),src.indexOf('function renderIncentives(')),ctx);
 ctx.renderBenefitTable('incentiveDetail','first','dec-e1');
 host.scrollTop=360;host.scrollLeft=110;
 ctx.renderBenefitTable('incentiveDetail','first','dec-e1');
 assert.equal(writes,1);assert.equal(host.scrollTop,360);assert.equal(host.scrollLeft,110);
 ctx.renderBenefitTable('incentiveDetail','updated','dec-e1');
 assert.equal(writes,2);assert.equal(host.scrollTop,360);assert.equal(host.scrollLeft,110);
 ctx.renderBenefitTable('incentiveDetail','updated','dec-e2');
 assert.equal(host.scrollTop,0);assert.equal(host.scrollLeft,0);
});

test('monthly equipment checks and daily uniform flags are independent from incentive amounts',()=>{
 const {ctx,employee}=setup();
 employee.equipmentChecks={'2026-12':{chamois:'lost',microfiber:'missing',towel:'complete'},'2026-11':{chamois:'complete'}};
 ctx.state.attendance=[
  {id:'a1',employeeId:'e1',date:'2026-12-01',status:'ontime',clockIn:'08:00',uniformStatus:'complete'},
  {id:'a2',employeeId:'e1',date:'2026-12-02',status:'late',clockIn:'09:01',uniformStatus:'missing'},
  {id:'a3',employeeId:'e1',date:'2026-12-03',status:'early',clockIn:'07:59'},
  {id:'a4',employeeId:'e1',date:'2026-12-04',status:'absent',uniformStatus:'missing',absenceConfirmed:true},
  {id:'a5',employeeId:'e1',date:'2026-11-04',status:'ontime',clockIn:'08:00',uniformStatus:'complete'}
 ];
 const gear=ctx.monthlyEquipment(employee,'2026-12');
 assert.equal(gear.items.length,6);assert.equal(gear.lost,1);assert.equal(gear.missing,1);assert.equal(gear.complete,1);assert.equal(gear.unchecked,3);
 assert.equal(ctx.monthlyEquipment(employee,'2026-11').lost,0);
 assert.deepEqual(JSON.parse(JSON.stringify(ctx.monthlyUniform(employee,'2026-12'))),{complete:1,missing:1,unchecked:1});
 assert.match(ctx.equipmentSummary(employee,'2026-12-01'),/Not checked/); // old month records are not assigned to any day
 employee.equipmentDailyChecks={'2026-12-01':{chamois:'lost',microfiber:'missing',towel:'complete'}};
 assert.match(ctx.equipmentSummary(employee,'2026-12-01'),/Chamois · lost/);
 assert.match(ctx.equipmentSummary(employee,'2026-12-01'),/Microfiber · missing/);
 assert.match(ctx.uniformDailyControl(employee,'2026-12-01'),/value="complete" selected>Complete uniform/);
 assert.match(ctx.uniformDailyControl(employee,'2026-12-02'),/value="missing" selected>No uniform/);
 assert.equal(ctx.uniformDailyControl(employee,'2026-12-04'),'—');
 const incentives=ctx.monthlyIncentive(employee,'2026-12');
 assert.equal(incentives.reward,200);assert.equal(incentives.deductions,800);
});
test('equipment updates use an admin transaction, validate statuses and avoid duplicate or stale monthly records',async()=>{
 const cloudSrc=fs.readFileSync(path.join(__dirname,'../firebase-sync.js'),'utf8');
 const record={name:'Staff',equipmentChecks:{'2026-11':{towel:'complete'},'2026-12':{brush:'complete'}}};
 let anonymous=false,writes=0;
 const auth={get currentUser(){return {isAnonymous:anonymous,uid:'admin'}},authStateReady:async()=>{}};
 const db={doc:p=>({path:p}),runTransaction:async fn=>{
  let patch;const result=await fn({get:async ref=>({exists:ref.path==='bigguys_employees/e1',data:()=>record}),set:(ref,fields,opts)=>{assert.equal(opts.merge,true);patch=fields;}});
  if(patch){writes++;Object.assign(record.equipmentChecks,patch.equipmentChecks);}
  return result;
 }};
 const firebase={apps:[{}],firestore:Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>123}}),auth:()=>auth};
 const window={firebase,BIGGUYS_FIREBASE_CONFIG:{apiKey:'test',authDomain:'test',projectId:'test',appId:'test'}};
 vm.runInNewContext(cloudSrc,{window,firebase,console,Date});
 const api=window.BigGuysCloud;
 const result=await api.saveEquipmentChecklist('e1','2026-12',{chamois:'lost',towel:'missing'},{chamois:'unchecked',towel:'unchecked'});
 assert.equal(result.brush,'complete');assert.equal(result.chamois,'lost');assert.equal(record.equipmentChecks['2026-11'].towel,'complete');
 await api.saveEquipmentChecklist('e1','2026-12',{chamois:'complete'},{chamois:'lost'});
 assert.equal(record.equipmentChecks['2026-12'].chamois,'complete');assert.equal(record.equipmentChecks['2026-12'].towel,'missing');
 await assert.rejects(api.saveEquipmentChecklist('e1','2026-12',{chamois:'lost'},{chamois:'unchecked'}),/changed/);
 await assert.rejects(api.saveEquipmentChecklist('e1','2026-12',{chamois:'fake'},{chamois:'complete'}),/Invalid equipment/);
 anonymous=true;await assert.rejects(api.saveEquipmentChecklist('e1','2026-12',{towel:'complete'},{towel:'missing'}),/Admin authentication/);
 assert.equal(writes,2);
});

test('attendance shows equipment for only the selected day, with compact accessible controls',()=>{
 const {ctx,employee}=setup();
 employee.equipmentDailyChecks={'2026-12-01':{chamois:'lost',towel:'missing'},'2026-12-02':{chamois:'complete'}};
 const cell=ctx.equipmentSummary(employee,'2026-12-01',true);
 assert.match(cell,/attendance-equipment-cell/);assert.match(cell,/Chamois · lost/);assert.match(cell,/Towel · missing/);assert.match(cell,/Mark equipment/);
 assert.doesNotMatch(ctx.equipmentSummary(employee,'2026-12-02',true),/Chamois · lost/);
 assert.match(ctx.equipmentSummary(employee,'2027-01-01',true),/disabled/);
 assert.match(ctx.equipmentMonthSummary(employee,'2026-12'),/2 checked days/);
 assert.match(src,/equipmentSummary\(e,target,true\)/);
 assert.match(src,/openEquipmentChecklist\(btn\.dataset\.employeeId,target\)/);
 assert.match(src,/"Employee","Equipment","Uniform","Status"/);
 assert.match(src,/dialog\.close\(\);refresh\(\);renderIncentives\(\)/);
 assert.match(src,/type="checkbox" name="\$\{i.key\}"/);
});
test('daily equipment saves verify all items, preserve other dates and block stale changes',async()=>{
 const cloudSrc=fs.readFileSync(path.join(__dirname,'../firebase-sync.js'),'utf8');
 const record={name:'Staff',hireDate:'2026-11-03',equipmentChecks:{'2026-12':{towel:'missing'}},equipmentDailyChecks:{}};
 let anonymous=false,writes=0;
 const auth={get currentUser(){return {isAnonymous:anonymous,uid:'admin'}},authStateReady:async()=>{}};
 const db={doc:p=>({path:p}),runTransaction:async fn=>{let patch;const result=await fn({get:async()=>({exists:true,data:()=>record}),set:(ref,fields,opts)=>{assert.equal(opts.merge,true);patch=fields;}});if(patch){writes++;Object.assign(record.equipmentDailyChecks,patch.equipmentDailyChecks);}return result;}};
 const firebase={apps:[{}],firestore:Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>123}}),auth:()=>auth};
 const window={firebase,BIGGUYS_FIREBASE_CONFIG:{apiKey:'test',authDomain:'test',projectId:'test',appId:'test'}};
 vm.runInNewContext(cloudSrc,{window,firebase,console,Date});
 const api=window.BigGuysCloud,keys=['chamois','microfiber','shampooSponge','towel','brush','detailingBrush'];
 const complete=Object.fromEntries(keys.map(k=>[k,'complete'])),expected=Object.fromEntries(keys.map(k=>[k,'unchecked']));
 await api.saveDailyEquipmentChecklist('e1','2026-12-01',{...complete,chamois:'missing',brush:'incomplete'},expected);
 await api.saveDailyEquipmentChecklist('e1','2026-12-02',complete,expected);
 assert.equal(record.equipmentDailyChecks['2026-12-01'].chamois,'missing');assert.equal(record.equipmentDailyChecks['2026-12-02'].chamois,'complete');
 assert.equal(record.equipmentChecks['2026-12'].towel,'missing');
 await assert.rejects(api.saveDailyEquipmentChecklist('e1','2026-12-01',complete,expected),/changed/);
 await assert.rejects(api.saveDailyEquipmentChecklist('e1','2026-12-03',{chamois:'complete'},expected),/Invalid daily equipment/);
 anonymous=true;await assert.rejects(api.saveDailyEquipmentChecklist('e1','2026-12-03',complete,expected),/Admin authentication/);
 assert.equal(writes,2);
});

test('mobile attendance cards use the same employee, equipment and uniform actions as desktop and filters use daily checks',()=>{
 const {ctx,employee}=setup();
 employee.equipmentDailyChecks={'2026-12-01':{chamois:'lost'}};
 const second={id:'e2',name:'Other Worker'};
 const groups=[{key:'early',label:'8 AM – 6 PM',entries:[{employee,index:0},{employee:second,index:1}]}];
 assert.equal(ctx.attendanceFilteredGroups(groups,'2026-12-01','staff','issue')[0].entries.length,1);
 assert.equal(ctx.attendanceFilteredGroups(groups,'2026-12-02','staff','issue').length,0);
 assert.equal(ctx.attendanceFilteredGroups(groups,'2026-12-01','e2','unchecked')[0].entries[0].employee.id,'e2');
 const render=({employee:e})=>[e.name,ctx.equipmentSummary(e,'2026-12-01'),'<select class="uniform-status"></select>','On time','08:00','18:00','10','8–6','—','₱100','₱0','40%','₱0','₱250','<button class="edit-clock-in">Edit time in</button>'];
 const mobile=ctx.attendanceMobileCards(groups,render);
 assert.equal((mobile.match(/attendance-mobile-card" data-employee-index/g)||[]).length,2);
 assert.match(mobile,/Chamois · lost/);assert.match(mobile,/uniform-status/);assert.match(mobile,/₱250/);assert.match(mobile,/edit-clock-in/);
 assert.match(html,/id="attendanceEmployeeSearch"/);assert.match(html,/id="attendanceEquipmentFilter"/);assert.match(html,/id="attendanceComplianceConnection"/);
 const css=fs.readFileSync(path.join(__dirname,'../styles.css'),'utf8');
 assert.match(css,/@container attendance-workspace \(max-width:720px\)/);
 assert.match(css,/@container incentive-workspace \(max-width:720px\)/);
});
test('uniform patch performs exactly one targeted transaction, preserves history, and refuses stale updates',async()=>{
 const cloudSrc=fs.readFileSync(path.join(__dirname,'../firebase-sync.js'),'utf8');
 const record={id:'a1',clockIn:'08:00',uniformStatus:'unchecked',uniformHistory:[]};let reads=0,writes=0,anonymous=false;
 const auth={get currentUser(){return {uid:'admin',isAnonymous:anonymous}},authStateReady:async()=>{}};
 const db={doc:path=>({path}),runTransaction:async fn=>fn({get:async ref=>{reads++;assert.equal(ref.path,'bigguys_attendance/a1');return {exists:true,data:()=>record};},update:(ref,patch)=>{writes++;record.uniformStatus=patch.uniformStatus;record.uniformHistory.push(patch.uniformHistory);}})};
 const firebase={apps:[{}],firestore:Object.assign(()=>db,{FieldValue:{arrayUnion:x=>x,serverTimestamp:()=>123}}),auth:()=>auth};
 const window={firebase,BIGGUYS_FIREBASE_CONFIG:{apiKey:'test',authDomain:'test',projectId:'test',appId:'test'}};
 vm.runInNewContext(cloudSrc,{window,firebase,Date,console});const api=window.BigGuysCloud;
 const saved=await api.saveUniformStatusPatch('a1','complete','unchecked');assert.equal(saved.uniformStatus,'complete');assert.equal(reads,1);assert.equal(writes,1);assert.equal(record.uniformHistory.length,1);
 await api.saveUniformStatusPatch('a1','complete','complete');assert.equal(writes,1);
 await assert.rejects(api.saveUniformStatusPatch('a1','missing','unchecked'),/changed/);assert.equal(record.uniformStatus,'complete');
 anonymous=true;await assert.rejects(api.saveUniformStatusPatch('a1','missing','complete'),/Admin authentication/);
 assert.match(cloudSrc,/delete record.equipmentDailyChecks/);assert.match(cloudSrc,/delete record.uniformStatus/);
});

test('commission-only policy removes employment-type minimum for new dates without changing historical payroll',()=>{
 const days=['2026-12-28','2026-12-29'];
 const state={attendance:days.flatMap(date=>['full','semi','part'].map(employeeId=>({employeeId,date,clockIn:'08:00',status:'ontime'}))),sales:days.flatMap(date=>['full','semi','part'].map(employeeId=>({employeeId,date,amount:100})))};
 const ctx={state,previousDayPenaltyApplies:()=>false,effectiveCommissionRate:(_e,_d,s)=>s==='late'?.35:.40};
 vm.runInNewContext(src.slice(src.indexOf('const COMMISSION_ONLY_FROM='),src.indexOf('function statusBadge(')),ctx);
 for(const [type,old] of [['full',250],['semi',200],['part',150]]){
   assert.equal(ctx.pay({id:type,type},days[0]),old);
   assert.equal(ctx.pay({id:type,type},days[1]),40);
 }
 state.attendance.find(a=>a.employeeId==='full'&&a.date===days[1]).status='late';
 assert.equal(ctx.pay({id:'full',type:'full'},days[1]),35);
 assert.doesNotMatch(html,/id="empType"/);
});
