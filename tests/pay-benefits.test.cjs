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
