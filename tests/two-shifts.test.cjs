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
test('admin uses one assignment per employee and day; shift is not selectable on kiosk',()=>{
 const admin=read('admin.js'),html=read('admin.html'),kiosk=read('index.html'),app=read('app.js');
 assert.match(html,/<select id="empStart" required><option value="08:00">8:00 AM – 6:00 PM<\/option><option value="09:00">9:00 AM – 7:00 PM/);
 assert.doesNotMatch(html,/id="empType"|Full Time — ₱250\/day/);
 assert.match(admin,/data-roster-employee=/);
 assert.match(admin,/A person can only be scheduled once per day/);
 assert.match(kiosk,/id="employeeDutyShift"/);
 assert.doesNotMatch(kiosk,/<select[^>]+(?:shift|Shift)/);
 assert.match(app,/scheduledStart:shift\.start,scheduledEnd:shift\.end,scheduledShiftId:shift\.id/);
 for(const page of [html,kiosk])assert.ok(page.indexOf('shift-policy.js')<page.indexOf('firebase-sync.js'));
});
test('assignment reader allows different employees at the same site, prevents duplicate employee/day and replaces shift',()=>{
 const admin=read('admin.js'),cells=[];
 const ctx={window:{BigGuysShifts:shifts},WEEKDAYS:shifts.days,document:{querySelectorAll:()=>cells}};
 vm.runInNewContext(admin.slice(admin.indexOf('function rosterSlotKey('),admin.indexOf('function loadScheduleUiState(')),ctx);
 const cell=(id,day,value)=>({dataset:{rosterEmployee:id,rosterDay:day},value});
 cells.push(cell('e1','Monday','site1|08:00'),cell('e2','Monday','site1|08:00'),cell('e1','Tuesday','site2|09:00'));
 let map=ctx.scheduleRosterAssignments();
 assert.equal(map.e1.MondayShift,'08:00');assert.equal(map.e2.Monday,'site1');
 cells[0].value='site3|09:00';map=ctx.scheduleRosterAssignments();assert.equal(map.e1.Monday,'site3');assert.equal(map.e1.MondayShift,'09:00');
 cells[0].value='off';map=ctx.scheduleRosterAssignments();assert.equal(map.e1.Monday,'off');assert.equal(map.e1.MondayShift,undefined);
 cells[0].value='';map=ctx.scheduleRosterAssignments();assert.equal(map.e1.Monday,'');
 cells.push(cell('e1','Monday','site2|09:00'));assert.throws(()=>ctx.scheduleRosterAssignments(),/once per day/);
 cells.pop();cells[0].value='site4|08:00';assert.throws(()=>ctx.scheduleRosterAssignments(),/Invalid site/);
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
test('employee matrix renders each employee once, loads saved assignments and preserves legacy drafts',()=>{
 const admin=read('admin.js'),root={dataset:{},innerHTML:'',querySelector(){return null;},querySelectorAll(){return [];}}, summary={};
 const e2={id:'e2',name:'Legacy Worker',start:'07:00',weeklySchedules:{[week]:{Monday:'site1'}}};
 const employees=[emp,e2];
 const state={employees,scheduleWeekOf:week,scheduleDrafts:{}};
 const ctx={window:{BigGuysShifts:shifts},state,scheduleMode:'scheduled',scheduleEditingWeek:week,scheduleDraftActive:false,scheduleDraftWeek:'',scheduleBlankDraft:false,rosterEditContext:'',rosterEditSlots:null,
 $:id=>id==='scheduleRoster'?root:id==='scheduleWeekOf'?{value:week}:id==='scheduleWeekSummary'?summary:null,mondayOfWeek:s=>s,today:()=>week,addDaysISO:(x,n)=>x+'+'+n,prettyScheduleDate:x=>x,hasSavedScheduleForWeek:()=>true,rosterEmployees:()=>employees,
 scheduleForEmployee:(e,w)=>shifts.normalizeWeek(e,e.weeklySchedules?.[w]||{}),draftAssignmentsForWeek:()=>({e1:{Monday:'site1'}}),
 DTR_SITES:{site1:{name:'Site 1'},site2:{name:'Site 2'},site3:{name:'Site 3'}}};
 vm.runInNewContext(admin.slice(admin.indexOf('function rosterSlotKey('),admin.indexOf('function loadScheduleUiState(')),ctx);
 vm.runInNewContext(admin.slice(admin.indexOf('function renderScheduleRoster('),admin.indexOf('function scrollContainerKey(')),ctx);ctx.renderScheduleRoster();
 assert.equal((root.innerHTML.match(/<table\b/g)||[]).length,1);
 assert.equal((root.innerHTML.match(/data-employee-row=/g)||[]).length,2);
 assert.equal((root.innerHTML.match(/data-roster-employee=/g)||[]).length,14);
 const cell=(id,day)=>root.innerHTML.match(new RegExp('data-roster-employee="'+id+'" data-roster-day="'+day+'"[^>]*>(.*?)</select>'))[1];
 assert.match(cell('e1','Monday'),/value="site1\|09:00" selected/);
 assert.match(cell('e2','Monday'),/value="site1\|08:00" selected/);
 assert.match(cell('e1','Tuesday'),/value="site2\|08:00" selected/);
 assert.match(cell('e1','Wednesday'),/value="off" selected/);
 ctx.scheduleMode='create';ctx.scheduleEditingWeek='';ctx.renderScheduleRoster();
 assert.match(cell('e1','Monday'),/value="site1\|08:00" selected/);
 assert.match(cell('e1','Tuesday'),/value="" selected/);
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
