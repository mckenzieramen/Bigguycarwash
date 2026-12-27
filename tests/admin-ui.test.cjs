const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../admin.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'../styles.css'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../admin.html'),'utf8');
test('creating a new schedule re-enables save after viewing saved schedules',()=>{
 const buttons={saveRosterSchedule:{disabled:true},scheduleWeekOf:{value:'2026-12-21'}};
 const ctx={scheduleMode:'scheduled',scheduleEditingWeek:'',scheduleSaveInProgress:false,state:{scheduleDrafts:{}},$:id=>buttons[id],today:()=> '2026-12-21',nextCreateScheduleWeek:()=> '2026-12-28',scheduleDraftForWeek:()=>null,persistScheduleDrafts(){},setScheduleMode(mode){ctx.scheduleMode=mode},renderScheduleRoster(){},renderSavedScheduleWeeks(){},captureCurrentScheduleDraft(){}};
 vm.runInNewContext(src.slice(src.indexOf('function createNewSchedule(){'),src.indexOf('function renderSavedScheduleWeeks(){'))+'\ncreateNewSchedule();',ctx);
 assert.equal(buttons.saveRosterSchedule.disabled,false);
 assert.equal(buttons.scheduleWeekOf.value,'2026-12-28');
});
test('payroll ledger is a dedicated focusable scroll area with sticky column headers',()=>{
 assert.match(html,/id="payrollDailyTable" tabindex="0" role="region"/);
 assert.match(css,/#payrollDailyTable\{[^}]*max-height:[^}]*overflow:auto;/);
 assert.match(css,/#payrollDailyTable \.table thead th\{position:sticky;top:0;/);
 assert.match(src,/const top=sameMonth\?dailyHost.scrollTop:0,left=sameMonth\?dailyHost.scrollLeft:0;/);
 assert.match(src,/dailyHost.scrollTop=top;dailyHost.scrollLeft=left;/);
});
test('schedule preview opens before copying, Cancel preserves draft, Preview loads independent draft',()=>{
 const target='2026-12-28',source='2026-12-21',older='2026-12-14';
 const employee={id:'x',weeklySchedules:{[source]:{Monday:'site1',Tuesday:'off',Wednesday:''},[older]:{Monday:'site3',Tuesday:'off'}}};
 const prior={x:{Monday:'site2'}};
 const nodes={
  scheduleWeekOf:{value:target},
  scheduleReusePreview:{dataset:{},open:false,showModal(){this.open=true},close(){this.open=false}},
  schedulePreviewSource:{},schedulePreviewTarget:{},schedulePreviewStats:{},schedulePreviewWarning:{},schedulePreviewApply:{}
 };
 let writes=0,draftEvents=0;
 const ctx={scheduleMode:'create',scheduleSaveInProgress:false,state:{scheduleDrafts:{[target]:prior}},WEEKDAYS:['Monday','Tuesday','Wednesday'],$:id=>nodes[id],today:()=>target,mondayOfWeek:x=>x,prettyScheduleDate:x=>x,addDaysISO:(x,n)=>x+' +'+n,savedScheduleWeeks:()=>[older,source],hasSavedScheduleForWeek:()=>false,scheduleDraftForWeek:()=>prior,rosterEmployees:()=>[employee],scheduleForEmployee:(e,w)=>e.weeklySchedules[w],persistScheduleDrafts(){writes++},persistScheduleUiState(){},cacheState(){},renderSchedules(){},Event:class{constructor(type){this.type=type}},window:{dispatchEvent(event){assert.equal(event.type,"bigguys:schedule-draft-replaced");draftEvents++}}};
 vm.runInNewContext(src.slice(src.indexOf('function availableScheduleSources('),src.indexOf('async function cleanupOldScheduleWeeks(')),ctx);
 ctx.reusePreviousSchedule();
 assert.equal(nodes.scheduleReusePreview.open,true);
 assert.equal(nodes.schedulePreviewWarning.hidden,false);
 assert.equal(nodes.schedulePreviewSource.value,source);assert.match(nodes.schedulePreviewSource.innerHTML,/2026-12-14/);
 assert.match(nodes.schedulePreviewTarget.textContent,/2026-12-28/);
 assert.match(nodes.schedulePreviewStats.textContent,/1 site assignments.*1 days off/);
 assert.equal(ctx.state.scheduleDrafts[target],prior);assert.equal(writes,0);
 ctx.cancelPreviousSchedulePreview();
 assert.equal(nodes.scheduleReusePreview.open,false);assert.equal(ctx.state.scheduleDrafts[target],prior);assert.equal(writes,0);
 ctx.reusePreviousSchedule();nodes.schedulePreviewSource.value=older;ctx.renderSchedulePreviewSource();ctx.previewPreviousSchedule();
 assert.equal(nodes.scheduleReusePreview.open,false);assert.equal(writes,1);assert.equal(draftEvents,1);
 assert.equal(ctx.state.scheduleDrafts[target].x.Monday,'site3');assert.equal(ctx.state.scheduleDrafts[target].x.Tuesday,'off');
 assert.equal(ctx.state.scheduleDrafts[target].x.Wednesday,undefined);assert.equal(ctx.scheduleDraftWeek,target);
 ctx.state.scheduleDrafts[target].x.Monday='site2';assert.equal(employee.weeklySchedules[source].Monday,'site1');assert.equal(employee.weeklySchedules[older].Monday,'site3');
 assert.equal(employee.weeklySchedules[target],undefined);
});
test('reuse action is stacked directly above Save Schedule and modal has Cancel and Preview',()=>{
 assert.match(html,/class="settings-actions schedule-action-stack"[^>]*>\s*<button[^>]*id="reusePreviousSchedule"[\s\S]*?<\/button>\s*<button[^>]*id="saveRosterSchedule"/);
 assert.equal((html.match(/id="reusePreviousSchedule"/g)||[]).length,1);
 assert.match(html,/<dialog id="scheduleReusePreview"/);assert.match(html,/<select id="schedulePreviewSource"/);
 assert.match(html,/id="schedulePreviewCancel"[^>]*>Cancel/);
 assert.match(html,/id="schedulePreviewApply">Preview/);
 assert.match(css,/\.schedule-action-stack\{[^}]*flex-direction:column/);
});
test('cleanup never auto-runs and can be explicitly triggered',async()=>{
 const weeks=['2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28'];
 let calls=0;const ctx={scheduleSaveInProgress:false,scheduleCleanupInProgress:false,scheduleMutationVersion:0,scheduleCleanupAttempted:'',scheduleCleanupError:'',savedScheduleWeeks:()=>weeks,window:{BigGuysCloud:{isAdmin:()=>true,pruneScheduleWeeks:async()=>{calls++;throw Error('Quota exceeded')}}},$:()=>null,renderSavedScheduleWeeks(){},renderReusePreviousSchedule(){},renderSchedules(){},console:{error(){}}};
 vm.runInNewContext(src.slice(src.indexOf('async function cleanupOldScheduleWeeks('),src.indexOf('function nextCreateScheduleWeek(')),ctx);
 await ctx.cleanupOldScheduleWeeks();await ctx.cleanupOldScheduleWeeks();assert.equal(calls,0);
 await ctx.cleanupOldScheduleWeeks(true);assert.equal(calls,1);
 assert.match(ctx.scheduleCleanupError,/quota exceeded/i);
 await ctx.cleanupOldScheduleWeeks(true);assert.equal(calls,2);assert.equal(ctx.scheduleSaveInProgress,false);
});
test('pending manual cleanup does not disable Create Schedule or Save Schedule',async()=>{
 let resolveCleanup;const saveButton={disabled:false};
 const ctx={scheduleSaveInProgress:false,scheduleCleanupInProgress:false,scheduleMutationVersion:0,scheduleCleanupAttempted:'',scheduleCleanupError:'',savedScheduleWeeks:()=>['1','2','3','4','5'],window:{BigGuysCloud:{isAdmin:()=>true,pruneScheduleWeeks:()=>new Promise(resolve=>resolveCleanup=resolve)}},$:id=>id==='saveRosterSchedule'?saveButton:null,renderSavedScheduleWeeks(){},renderSchedules(){},console:{error(){}},state:{employees:[]},scheduleMode:'create',cacheState(){},persistScheduleUiState(){}};
 vm.runInNewContext(src.slice(src.indexOf('async function cleanupOldScheduleWeeks('),src.indexOf('function nextCreateScheduleWeek(')),ctx);
 const pending=ctx.cleanupOldScheduleWeeks(true);
 assert.equal(ctx.scheduleCleanupInProgress,true);assert.equal(ctx.scheduleSaveInProgress,false);assert.equal(saveButton.disabled,false);
 ctx.scheduleMutationVersion++;ctx.state.employees=[{name:'Newer save'}];
 resolveCleanup({employees:[{name:'Stale cleanup result'}]});await pending;
 assert.equal(ctx.scheduleCleanupInProgress,false);assert.equal(ctx.state.employees[0].name,'Newer save');
});

test('sales approval panel presents distinct loading, empty, disconnected and pending states',()=>{
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attributes={};this.textContent='';}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(key,value){this.attributes[key]=value}
 }
 const ids=['faceApprovalList','faceApprovalHistory','faceApprovalStatus','faceApprovalCount','faceApprovalSideCount'];
 const nodes=Object.fromEntries(ids.map(id=>[id,new Element('div')]));
 const clicked=[];
 const ctx={document:{createElement:tag=>new Element(tag)},$:id=>nodes[id],
  state:{employees:[{id:'E1',name:'Test Employee'}]},siteLabel:id=>'Site 1',money:n=>'₱'+n.toFixed(2),
  reviewFaceSale:(row,decision)=>clicked.push([row.id,decision])};
 const source=src.slice(src.indexOf('let faceSubmissionRows='),src.indexOf('async function reviewFaceSale('));
 vm.runInNewContext(source+'\nrenderFaceSalesApprovals();',ctx);
 assert.equal(nodes.faceApprovalCount.textContent,'Connecting…');
 vm.runInNewContext('faceApprovalConnected=true;faceApprovalMessage="";renderFaceSalesApprovals();',ctx);
 assert.equal(nodes.faceApprovalCount.textContent,'0 pending');assert.equal(nodes.faceApprovalStatus.dataset.state,'empty');
 vm.runInNewContext(`faceSubmissionRows=[{id:'sale1',employeeId:'E1',date:'2026-12-27',time:'17:00:00',siteId:'site1',category:'Carwash',amount:1000,remittance:900,expense:100,status:'pending'},{id:'sale2',employeeId:'E1',date:'2026-12-27',time:'16:00:00',siteId:'site1',category:'Carwash',amount:500,remittance:500,expense:0,status:'approved'}];renderFaceSalesApprovals();`,ctx);
 assert.equal(nodes.faceApprovalCount.textContent,'1 pending');
 assert.equal(nodes.faceApprovalSideCount.textContent,'1 pending');
 const row=nodes.faceApprovalList.children[0];
 assert.equal(row.children[0].children[0].textContent,'Test Employee');
 assert.equal(row.children[1].children[1].textContent,'₱1000.00');
 assert.equal(row.children[2].children[0].children[1].textContent,'₱900.00');
 assert.equal(row.children[2].children[1].children[1].textContent,'₱100.00');
 const [reject,approve]=row.children[3].children;
 assert.equal(reject.disabled,false);assert.equal(approve.disabled,false);
 approve.onclick();assert.deepEqual(clicked,[['sale1','approved']]);
 assert.equal(nodes.faceApprovalHistory.children[0].children[3].textContent,'Approved');
 vm.runInNewContext('faceApprovalConnected=false;faceApprovalMessage="Sales approvals unavailable: permission-denied";renderFaceSalesApprovals();',ctx);
 assert.equal(nodes.faceApprovalCount.textContent,'Unavailable');assert.equal(nodes.faceApprovalStatus.dataset.state,'error');
 assert.ok(nodes.faceApprovalList.children[0].children[3].children.every(button=>button.disabled));
});
test('sales approval layout has dedicated spacing, bounded focusable lists, and container-based narrow layouts',()=>{
 assert.match(html,/id="faceApprovalList"[^>]*role="region"[^>]*tabindex="0"/);
 assert.match(html,/id="faceApprovalHistory"[^>]*role="region"[^>]*tabindex="0"/);
 assert.match(css,/\.face-approvals-card\{[^}]*padding:clamp\(16px,2vw,24px\)/);
 assert.match(css,/\.face-approval-list,\.face-approval-history #faceApprovalHistory\{[^}]*max-height:420px;overflow:auto/);
 assert.match(css,/@container face-approvals \(max-width:560px\)/);
 assert.match(css,/@container face-approvals \(max-width:330px\)/);
});
