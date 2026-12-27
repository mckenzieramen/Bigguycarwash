const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const shifts=require('../shift-policy.js');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const date='2026-12-28',week=date;
const emp={id:'e1',name:'Worker',start:'07:00',type:'full',weeklySchedules:{[week]:{Monday:'site1',MondayShift:'09:00',Tuesday:'site2',TuesdayShift:'08:00',Wednesday:'off',Thursday:''}}};
test('legacy starts map to one of the two shifts without changing wage or historical punches',()=>{
 assert.equal(shifts.defaultShift(emp).id,'08:00');
 assert.equal(shifts.defaultShift({start:'09:00'}).end,'19:00');
 assert.equal(shifts.defaultShift({start:'07:00',shiftId:'09:00'}).id,'09:00');
 assert.equal(shifts.scheduleLabel(emp,date,{clockIn:'07:01',scheduledStart:'07:00'}),'07:00');
 assert.equal(emp.type,'full');assert.equal(emp.start,'07:00');
});
test('daily assignment overrides default, supports rotating shifts, off and blank forbid attendance',()=>{
 const mon=shifts.assignmentForDate(emp,date),tue=shifts.assignmentForDate(emp,'2026-12-29');
 assert.equal(mon.site,'site1');assert.equal(mon.shift.start,'09:00');assert.equal(mon.shift.end,'19:00');
 assert.equal(tue.site,'site2');assert.equal(tue.shift.start,'08:00');assert.equal(tue.shift.end,'18:00');
 assert.equal(shifts.statusForTime('08:30:00',mon.shift),'early');
 assert.equal(shifts.statusForTime('08:30:00',tue.shift),'late');
 assert.equal(shifts.statusForTime('09:00:59',mon.shift),'ontime');
 assert.equal(shifts.assignmentForDate(emp,'2026-12-30').off,true);
 assert.equal(shifts.assignmentForDate(emp,'2026-12-31').shift,null);
 assert.equal(shifts.assignmentForDate(emp,'2027-01-04').site,'');
 assert.equal(shifts.assignmentForDate({...emp,hireDate:'2027-01-01'},date).site,'');
 assert.equal(shifts.scheduleLabel({...emp,shiftId:'08:00'},date,{scheduledStart:'09:00',scheduledEnd:'19:00'}),'9:00 AM – 7:00 PM');
});
test('normalization preserves site fields, freezes each work shift and validates invalid assignments',()=>{
 const normalized=shifts.normalizeWeek(emp,{Monday:'site1',MondayShift:'09:00',Tuesday:'site2',Wednesday:'off'});
 assert.equal(normalized.Monday,'site1');assert.equal(normalized.MondayShift,'09:00');
 assert.equal(normalized.TuesdayShift,'08:00');assert.equal(normalized.WednesdayShift,undefined);
 assert.equal(normalized.Thursday,'');
 assert.throws(()=>shifts.normalizeWeek(emp,{Monday:'site1',MondayShift:'07:00'}),/Invalid duty shift/);
 assert.throws(()=>shifts.normalizeWeek(emp,{Monday:'fake'}),/Invalid scheduled site/);
 assert.equal(shifts.assignmentForDate({start:'07:00',weeklySchedule:{Monday:'site1'}},date).shift.id,'08:00');
});
test('admin renders one table with two shift groups and one shared day-off group and never exposes shift selector on kiosk',()=>{
 const admin=read('admin.js'),html=read('admin.html'),kiosk=read('index.html'),app=read('app.js');
 assert.match(html,/<select id="empStart" required><option value="08:00">8:00 AM – 6:00 PM<\/option><option value="09:00">9:00 AM – 7:00 PM/);
 assert.match(html,/Full Time — ₱250\/day/);
 assert.match(admin,/Object\.values\(window\.BigGuysShifts\.shifts\)\.map\(\(shift,i\)/);
 assert.match(admin,/data-roster-shift="\$\{shiftId\}"/);
 assert.match(admin,/buildRows\("off","off",rowLimits.off\)/);
 assert.match(admin,/A person can only be scheduled once per day/);
 assert.match(kiosk,/id="employeeDutyShift"/);
 assert.doesNotMatch(kiosk,/<select[^>]+(?:shift|Shift)/);
 assert.match(app,/scheduledStart:shift\.start,scheduledEnd:shift\.end,scheduledShiftId:shift\.id/);
 for(const page of [html,kiosk])assert.ok(page.indexOf('shift-policy.js')<page.indexOf('firebase-sync.js'));
});
test('shift-aware draft slots distinguish shifts and retain site metadata',()=>{
 const admin=read('admin.js'),ctx={};vm.runInNewContext(admin.slice(admin.indexOf('function rosterSlotKey('),admin.indexOf('function scheduleRosterAssignments(')),ctx);
 const base={rosterSite:'site1',rosterDay:'Monday',rosterRow:'0'};
 assert.notEqual(ctx.rosterSlotKey({dataset:{...base,rosterShift:'08:00'}}),ctx.rosterSlotKey({dataset:{...base,rosterShift:'09:00'}}));
 const map={};ctx.setRosterAssignment(map,'e1','Monday','site1','09:00');
 assert.equal(map.e1.Monday,'site1');assert.equal(map.e1.MondayShift,'09:00');
 ctx.setRosterAssignment(map,'e1','Monday','off','off');assert.equal(map.e1.MondayShift,undefined);
});
function cloudFixture(){
 const data=new Map([['bigguys_employees/e1',emp]]);
 const get=ref=>({exists:data.has(ref.path),data:()=>data.get(ref.path)});
 const db={doc:p=>({path:p,get:async()=>get({path:p})}),collection:p=>({get:async()=>({docs:[...data.entries()].filter(([key])=>key.startsWith(p+'/')).map(([key,v])=>({id:key.split('/').pop(),data:()=>v}))})}),runTransaction:async fn=>{const writes=[];await fn({get:async ref=>get(ref),set:(ref,v,opts)=>writes.push([ref.path,v,opts]),update:(ref,v)=>writes.push([ref.path,v,{merge:true}])});for(const [p,v,opts] of writes)data.set(p,opts?.merge?{...data.get(p),...v}:v);}};
 const auth={currentUser:{isAnonymous:true}};
 const firebase={apps:[{}],firestore:Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>123}}),auth:()=>auth};
 const window={firebase,BigGuysShifts:shifts,BIGGUYS_FIREBASE_CONFIG:{apiKey:'test',authDomain:'test',projectId:'test',appId:'test'}};
 vm.runInNewContext(read('firebase-sync.js'),{window,firebase,console,Date});
 return {api:window.BigGuysCloud,data};
}
test('Firebase rechecks employee roster when clocking in, rejects stale or wrong shift and snapshots correct start/end',async()=>{
 const x=cloudFixture();
 const punch={id:'attendance_e1_2026-12-28',employeeId:'e1',date,clockIn:'08:30:00',punchType:'in',scheduledSiteId:'site1',scheduledStart:'09:00',scheduledEnd:'19:00',scheduledShiftId:'09:00',status:'late'};
 await assert.rejects(x.api.saveAttendance({...punch,scheduledStart:'08:00',scheduledEnd:'18:00',scheduledShiftId:'08:00'}),/shift changed/);
 assert.equal(x.data.has('bigguys_attendance/'+punch.id),false);
 await x.api.saveAttendance(punch);
 const stored=x.data.get('bigguys_attendance/'+punch.id);
 assert.equal(stored.status,'early');assert.equal(stored.scheduledStart,'09:00');assert.equal(stored.scheduledEnd,'19:00');
 await assert.rejects(x.api.saveAttendance(punch),/already-recorded/);
 await assert.rejects(x.api.saveAttendance({...punch,id:'off',date:'2026-12-30'}),/No assigned shift/);
});
test('saved roster renders existing site/shift selections in correct group; old drafts fall back to default shift',()=>{
 const admin=read('admin.js'),root={dataset:{},innerHTML:'',querySelector(){return null;},querySelectorAll(){return [];}}, summary={};
 const e2={id:'e2',name:'Legacy Worker',start:'07:00',weeklySchedules:{[week]:{Monday:'site1'}}};
 const employees=[emp,e2];
 const state={employees,scheduleWeekOf:week,scheduleDrafts:{}};
 const ctx={window:{BigGuysShifts:shifts},state,scheduleMode:'scheduled',scheduleEditingWeek:week,scheduleDraftActive:false,scheduleDraftWeek:'',scheduleBlankDraft:false,rosterEditContext:'',rosterEditSlots:null,
 $:id=>id==='scheduleRoster'?root:id==='scheduleWeekOf'?{value:week}:id==='scheduleWeekSummary'?summary:null,mondayOfWeek:s=>s,today:()=>week,addDaysISO:(x,n)=>x+'+'+n,prettyScheduleDate:x=>x,hasSavedScheduleForWeek:()=>true,rosterEmployees:()=>employees,
 scheduleForEmployee:(e,w)=>shifts.normalizeWeek(e,e.weeklySchedules?.[w]||{}),scheduleDraftForWeek:()=>({}),draftAssignmentsForWeek:()=>({e1:{Monday:'site1'}}),
 DTR_SITES:{site1:{name:'Site 1'},site2:{name:'Site 2'},site3:{name:'Site 3'}},employeeOptions:selected=>'<option value="'+selected+'">'+selected+'</option>',normalizeRosterDuplicates(){}};
 vm.runInNewContext(admin.slice(admin.indexOf('function renderScheduleRoster('),admin.indexOf('function scrollContainerKey(')),ctx);ctx.renderScheduleRoster();
 assert.equal((root.innerHTML.match(/<table\b/g)||[]).length,1);
 assert.equal((root.innerHTML.match(/<thead>/g)||[]).length,1);
 assert.equal((root.innerHTML.match(/<tbody\b/g)||[]).length,3);
 assert.equal((root.innerHTML.match(/unified-roster-scroll/g)||[]).length,1);
 assert.ok(root.innerHTML.indexOf('8:00 AM – 6:00 PM')<root.innerHTML.indexOf('9:00 AM – 7:00 PM'));
 assert.match(root.innerHTML,/data-roster-site="site1" data-roster-shift="09:00" data-roster-day="Monday" data-roster-row="0"[^>]*><option value="e1">/);
 assert.match(root.innerHTML,/data-roster-site="site1" data-roster-shift="08:00" data-roster-day="Monday" data-roster-row="0"[^>]*><option value="e2">/);
 assert.match(root.innerHTML,/data-roster-site="site2" data-roster-shift="08:00" data-roster-day="Tuesday" data-roster-row="0"[^>]*><option value="e1">/);
 assert.match(root.innerHTML,/data-roster-site="off" data-roster-shift="off" data-roster-day="Wednesday" data-roster-row="0"[^>]*><option value="e1">/);
 ctx.scheduleMode='create';ctx.scheduleDraftActive=true;ctx.scheduleDraftWeek=week;
 ctx.renderScheduleRoster();
 assert.match(root.innerHTML,/data-roster-site="site1" data-roster-shift="08:00" data-roster-day="Monday" data-roster-row="0"[^>]*><option value="e1">/);
 assert.doesNotMatch(root.innerHTML,/data-roster-site="site1" data-roster-shift="09:00" data-roster-day="Monday" data-roster-row="0"[^>]*><option value="e1">/);
});

test('one attendance table groups actual daily assignments and preserves recorded and unassigned employees',()=>{
 const admin=read('admin.js');
 const employees=[
  {id:'a',name:'Rotating',start:'08:00',weeklySchedules:{[week]:{Monday:'site1',MondayShift:'09:00'}}},
  {id:'b',name:'Historical',start:'09:00',weeklySchedules:{[week]:{Monday:'site1',MondayShift:'09:00'}}},
  {id:'c',name:'Off',weeklySchedules:{[week]:{Monday:'off'}}},
  {id:'d',name:'Blank'},
  {id:'e',name:'Legacy',weeklySchedules:{[week]:{Monday:'site2'}}}
 ];
 const records={b:{clockIn:'08:01',scheduledStart:'08:00',scheduledEnd:'18:00'},e:{clockIn:'07:01',scheduledStart:'07:00'}};
 const ctx={window:{BigGuysShifts:shifts},attendanceForEmployeeDate:id=>records[id]||null,employeeShiftLabel:shifts.scheduleLabel};
 vm.runInNewContext(admin.slice(admin.indexOf('function attendanceShiftGroups('),admin.indexOf('function renderAttendanceAdmin(')),ctx);
 const groups=ctx.attendanceShiftGroups(employees,date);
 assert.equal(JSON.stringify(groups.map(g=>[g.key,g.entries.map(e=>e.employee.id)])),JSON.stringify([['early',['b']],['late',['a']],['off',['c']],['unassigned',['d']],['legacy',['e']]]));
 const html=ctx.groupedAttendanceTable(groups,['Employee','Shift'],({employee,index})=>[employee.name,index]);
 assert.equal((html.match(/<table\b/g)||[]).length,1);
 assert.equal((html.match(/<thead>/g)||[]).length,1);
 assert.equal((html.match(/class="attendance-employee-row"/g)||[]).length,5);
 assert.match(html,/data-employee-index="1"><td>Historical/);
 assert.match(html,/data-employee-index="0"><td>Rotating/);
 assert.match(html,/Other recorded shifts/);
 const empty=ctx.groupedAttendanceTable(ctx.attendanceShiftGroups([],date),['Employee'],()=>[]);
 assert.equal((empty.match(/No employees assigned to this shift/g)||[]).length,2);
});
