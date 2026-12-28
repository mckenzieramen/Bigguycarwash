const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const src=read('firebase-sync.js');
const payload={employeeId:'EMP-01',date:'2026-12-27',time:'16:20:05',siteId:'site1',amount:2500,remittance:2450,expense:50,category:'Carwash'};
const pendingPath=id=>'bigguys_sales_submissions/'+id;
const salePath=id=>'bigguys_sales/face_'+id;
const id='submission-123456';
function fixture(){
 const data=new Map([['bigguys_employees/EMP-01',{id:'EMP-01'}]]);
 const copy=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
 const auth={currentUser:{uid:'kiosk',isAnonymous:true},authStateReady:async()=>{}};
 let loseAck=false,commitError=false,queue=Promise.resolve();
 const snapshot=ref=>({exists:data.has(ref.path),data:()=>copy(data.get(ref.path))});
 const doc=path=>({path,async set(record){
   if(data.has(path))throw Error('permission-denied: create only');
   data.set(path,copy(record));
   if(loseAck){loseAck=false;throw Error('connection lost after write');}
 },async get(){return snapshot(this);}});
 const db={doc,runTransaction(fn){
  const run=queue.then(async()=>{
   const writes=[];
   const result=await fn({get:async ref=>snapshot(ref),set:(ref,value)=>writes.push([ref.path,value]),
    update:(ref,patch)=>writes.push([ref.path,{...data.get(ref.path),...patch}])});
   if(commitError){commitError=false;throw Error('commit failed');}
   for(const [p,value] of writes)data.set(p,copy(value));
   return result;
  });
  queue=run.catch(()=>{});return run;
 }};
 const firebase={apps:[{}],firestore:Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>({server:true})}}),auth:()=>auth};
 const window={BIGGUYS_FIREBASE_CONFIG:{apiKey:'test',authDomain:'test',projectId:'test',appId:'test'},firebase};
 vm.runInNewContext(src,{window,firebase,console:{warn(){},error(){}},Date,Promise});
 return {data,api:window.BigGuysCloud,admin(){auth.currentUser={uid:'admin',isAnonymous:false}},
  loseAck(){loseAck=true},failCommit(){commitError=true}};
}
test('face scan creates only a pending request, retry preserves a single request',async()=>{
 const x=fixture();
 x.loseAck();
 assert.equal((await x.api.submitFaceSale(id,payload)).status,'pending');
 assert.equal((await x.api.submitFaceSale(id,payload)).status,'pending');
 assert.equal(x.data.get(pendingPath(id)).employeeId,'EMP-01');
 assert.equal(x.data.get(pendingPath(id)).submittedByUid,'kiosk');
 assert.equal(x.data.get(pendingPath(id)).status,'pending');
 assert.equal(x.data.has(salePath(id)),false);
 await assert.rejects(x.api.submitFaceSale(id,{...payload,amount:2600}),/permission-denied/);
 assert.equal(x.data.get(pendingPath(id)).amount,2500);
});
test('anonymous kiosk cannot approve; invalid and zero amounts are rejected',async()=>{
 const x=fixture();
 await assert.rejects(x.api.submitFaceSale(id,{...payload,amount:0}),/Invalid sales submission/);
 await assert.rejects(x.api.submitFaceSale(id,{...payload,amount:2.001}),/Invalid sales submission/);
 await assert.rejects(x.api.submitFaceSale(id,{...payload,expense:-1}),/Invalid sales submission/);
 await x.api.submitFaceSale(id,payload);
 await assert.rejects(x.api.decideSalesSubmission(id,'approved'),/Admin authentication required/);
 assert.equal(x.data.has(salePath(id)),false);
});
test('approval creates one official sale with original employee/date and exact finance fields; concurrent retry does not duplicate',async()=>{
 const x=fixture();
 await x.api.submitFaceSale(id,payload);x.admin();
 const results=await Promise.all([x.api.decideSalesSubmission(id,'approved'),x.api.decideSalesSubmission(id,'approved')]);
 assert.equal(results[0].saleId,results[1].saleId);
 const sale=x.data.get(salePath(id));
 for(const key of Object.keys(payload))assert.equal(sale[key],payload[key]);
 assert.equal(sale.id,'face_'+id);assert.equal(sale.source,'face-scan');
 assert.equal(x.data.get(pendingPath(id)).status,'approved');
 assert.equal(x.data.get(pendingPath(id)).reviewedByUid,'admin');
 assert.equal([...x.data.keys()].filter(p=>p.startsWith('bigguys_sales/')).length,1);
 await assert.rejects(x.api.decideSalesSubmission(id,'rejected'),/already been reviewed/);
});
test('rejection leaves financial records unchanged and cannot be approved later',async()=>{
 const x=fixture();
 await x.api.submitFaceSale(id,payload);x.admin();
 assert.equal((await x.api.decideSalesSubmission(id,'rejected')).status,'rejected');
 assert.equal(x.data.get(pendingPath(id)).status,'rejected');
 assert.equal(x.data.has(salePath(id)),false);
 await assert.rejects(x.api.decideSalesSubmission(id,'approved'),/already been reviewed/);
});
test('failed transaction does not partially approve or write a sale',async()=>{
 const x=fixture();
 await x.api.submitFaceSale(id,payload);x.admin();x.failCommit();
 await assert.rejects(x.api.decideSalesSubmission(id,'approved'),/commit failed/);
 assert.equal(x.data.get(pendingPath(id)).status,'pending');
 assert.equal(x.data.has(salePath(id)),false);
 await x.api.decideSalesSubmission(id,'approved');
 assert.equal(x.data.get(pendingPath(id)).status,'approved');
});
test('deleted employee cannot receive approved sale; admin can reject instead',async()=>{
 const x=fixture();await x.api.submitFaceSale(id,payload);x.data.delete('bigguys_employees/EMP-01');x.admin();
 await assert.rejects(x.api.decideSalesSubmission(id,'approved'),/Employee no longer exists/);
 assert.equal(x.data.get(pendingPath(id)).status,'pending');
 await x.api.decideSalesSubmission(id,'rejected');
 assert.equal(x.data.has(salePath(id)),false);
});
test('a distinct submission can be approved for the same employee without replacing earlier sale',async()=>{
 const x=fixture();await x.api.submitFaceSale(id,payload);
 const next='submission-654321';await x.api.submitFaceSale(next,payload);x.admin();
 await x.api.decideSalesSubmission(id,'approved');await x.api.decideSalesSubmission(next,'approved');
 assert.equal(x.data.get(salePath(id)).amount+x.data.get(salePath(next)).amount,5000);
});
test('DTR form starts disabled and approval panel is linked to live Face Scan sidebar',()=>{
 assert.match(read('index.html'),/id="enterSales"[^>]*disabled/);
 assert.match(read('index.html'),/id="employeeSalesDialog"/);
 assert.match(read('app.js'),/if\(salesSession\|\|salesSubmitBusy\|\|recordBusy\)return/);
 assert.match(read('app.js'),/verifyEmployeeSite\(employee\)\|\|salesSession!==session/);
 assert.match(read('admin.html'),/id="faceSalesApprovals"/);
 assert.match(read('admin.html'),/id="faceApprovalsShortcut"/);
 assert.match(read('admin.js'),/BigGuysCloud\.watchSalesSubmissions/);
});
test('Firestore rules restrict requests and tie approval to the matching official sale',()=>{
 const rules=read('firebase/firestore.rules');
 assert.match(rules,/match \/bigguys_sales_submissions\/\{id\}/);
 assert.match(rules,/d\.submittedByUid == request\.auth\.uid/);
 assert.match(rules,/d\.status == 'pending'/);
 assert.match(rules,/allow list: if admin\(\)/);
 assert.match(rules,/allow update: if admin\(\) && resource\.data\.status == 'pending'/);
 assert.match(rules,/getAfter\(\/databases\/\$\(database\)\/documents\/bigguys_sales\/\$\(d\.saleId\)\)/);
 assert.match(rules,/match \/bigguys_sales\/\{id\} \{\s*allow read: if admin\(\);\s*allow write: if admin\(\);/);
});

test('kiosk summary reads only matching known receipts, de-duplicates IDs and excludes another employee/date or UID',async()=>{
 const x=fixture();await x.api.submitFaceSale(id,payload);
 const next='submission-654321';await x.api.submitFaceSale(next,{...payload,date:'2026-12-26'});
 const other='submission-987654';await x.api.submitFaceSale(other,{...payload,employeeId:'EMP-02'});
 const unauthorized='submission-321987';await x.api.submitFaceSale(unauthorized,payload);
 x.data.get(pendingPath(unauthorized)).submittedByUid='other';
 const result=await x.api.readOwnSalesReceipts(payload.employeeId,payload.date,[id,id,next,other,unauthorized]);
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].status,'pending');assert.equal(result.rows[0].amount,2500);assert.equal(result.unavailable,3);
});
test('daily admin totals count official ledger once and keep pending and rejected separate',()=>{
 const admin=read('admin.js'),ctx={};
 vm.runInNewContext(admin.slice(admin.indexOf('function dailySalesSummaryTotals('),admin.indexOf('function renderDtrSalesSummary(')),ctx);
 const date=payload.date,rows=[{date,amount:2500},{date,amount:500},{date:'2026-12-26',amount:5000}];
 const requests=[{date,status:'approved',amount:2500},{date,status:'pending',amount:300},{date,status:'rejected',amount:400}];
 const total=ctx.dailySalesSummaryTotals(date,rows,requests);assert.equal(total.sales,3000);assert.equal(total.count,2);assert.equal(total.pendingAmount,300);assert.equal(total.requestCount,3);assert.equal(total.rejectedCount,1);
});
