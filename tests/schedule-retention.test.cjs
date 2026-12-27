const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../firebase-sync.js'),'utf8');
const weeks=['2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21'];
const clone=v=>JSON.parse(JSON.stringify(v));
function mock(){
 const records={a:{id:'a',name:'A',start:'07:00',weeklySchedules:Object.fromEntries(weeks.map(w=>[w,{Monday:'site1'}]))},b:{id:'b',faceEnrolled:true,weeklySchedules:{[weeks[0]]:{Monday:'off'},[weeks[5]]:{Monday:'site2'}}}};
 const attendance={id:'attendance1',clockIn:'07:00',date:'2026-12-21'};
 let failed=false,reads=0,requests=0,conflict=false;const DELETE=Symbol('delete');const listeners={};
 const ref=id=>({id});
 const doc=id=>({id,ref:ref(id),exists:!!records[id],data:()=>clone(records[id])});
 const collectionSnapshot=key=>({docs:key==='bigguys_employees'?Object.keys(records).map(doc):key==='bigguys_attendance'?[{id:attendance.id,data:()=>clone(attendance)}]:[]});
 const db={
  collection:key=>({get:async()=>{reads++;return collectionSnapshot(key)},onSnapshot:cb=>{listeners[key]=cb;return()=>delete listeners[key]}}),
  doc:key=>({get:async()=>({exists:true,data:()=>key.endsWith('migration')?{legacyMigrated:true}:{} }),onSnapshot:cb=>{listeners[key]=cb;return()=>delete listeners[key]}}),
  runTransaction:async fn=>{const writes=[];const result=await fn({get:async r=>doc(r.id),update:(r,p)=>writes.push([r.id,p])});if(failed)throw Error('Quota exceeded');for(const [id,p] of writes)for(const [key,val] of Object.entries(p)){if(key.startsWith('weeklySchedules.')){const k=key.slice(16);records[id].weeklySchedules??={};if(val===DELETE)delete records[id].weeklySchedules[k];else records[id].weeklySchedules[k]=clone(val);}else records[id][key]=val;}return result;}
 };
 const auth={currentUser:{isAnonymous:false,getIdToken:async()=>'mock-token'},authStateReady:async()=>{}};
 const firestore=Object.assign(()=>db,{FieldValue:{delete:()=>DELETE,serverTimestamp:()=>123}});
 const firebase={apps:[{}],firestore,auth:()=>auth};
 const window={firebase,BigGuysShifts:require('../shift-policy.js'),BIGGUYS_FIREBASE_CONFIG:{apiKey:'mock',authDomain:'mock',projectId:'mock',appId:'mock'}};
 const encode=v=>v===null?{nullValue:null}:typeof v==='object'?{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,encode(x)]))}}:typeof v==='boolean'?{booleanValue:v}:{stringValue:String(v)};
 const decode=v=>v.mapValue?Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,x])=>[k,decode(x)])):Object.values(v)[0];
 const response=(status,payload)=>({status,ok:status>=200&&status<300,json:async()=>payload});
 const fetch=async(url,options)=>{
  requests++;assert.equal(options.headers.Authorization,'Bearer mock-token');
  if(!options.body){
   reads++;
   return response(200,{documents:Object.entries(records).map(([id,e])=>({name:'projects/mock/databases/(default)/documents/bigguys_employees/'+id,updateTime:'2026-12-21T00:00:00Z',fields:encode(e).mapValue.fields}))});
  }
  if(failed)return response(429,{error:{status:'RESOURCE_EXHAUSTED',message:'Quota exceeded'}});
  if(conflict)return response(400,{error:{status:'FAILED_PRECONDITION',message:'Concurrent change'}});
  const {writes}=JSON.parse(options.body);
  for(const write of writes){
   assert.deepEqual(write.updateMask.fieldPaths,['weeklySchedules']);
   assert.equal(write.currentDocument.updateTime,'2026-12-21T00:00:00Z');
   records[write.update.name.split('/').pop()].weeklySchedules=decode(write.update.fields.weeklySchedules);
  }
  return response(200,{writeResults:writes.map(()=>({}))});
 };
 vm.runInNewContext(source,{window,firebase,console,setTimeout,clearTimeout,fetch,AbortController});
 return {cloud:window.BigGuysCloud,records,attendance,fail:()=>failed=true,conflict:()=>conflict=true,requests:()=>requests,reads:()=>reads,emit:()=>{for(const key of ['bigguys_employees','bigguys_faces','bigguys_attendance','bigguys_sales','bigguys_reports'])listeners[key](collectionSnapshot(key));listeners['bigguys_meta/attendance']({exists:false});}};
}
function keys(records){return [...new Set(Object.values(records).flatMap(e=>Object.keys(e.weeklySchedules)))].sort();}
test('new save prunes all older weeks atomically, retains four and other fields',async()=>{
 const m=mock();const next='2026-12-28';const result=await m.cloud.saveScheduleWeek(next,{a:{Monday:'site3',MondayShift:'09:00',Tuesday:'site2',TuesdayShift:'08:00'},b:{Monday:'off'}});
 assert.deepEqual(keys(m.records),['2026-12-07','2026-12-14','2026-12-21',next]);
 assert.equal(m.records.a.weeklySchedules[next].Monday,'site3');
 assert.equal(m.records.a.weeklySchedules[next].MondayShift,'09:00');
 assert.equal(m.records.a.weeklySchedules[next].TuesdayShift,'08:00');
 assert.equal(m.records.b.weeklySchedules[next].MondayShift,undefined);
 assert.equal(m.records.b.weeklySchedules[next].Monday,'off');
 assert.equal(m.records.a.name,'A');assert.equal(m.records.b.faceEnrolled,true);assert.equal(m.attendance.clockIn,'07:00');
 assert.equal(result.employees.length,2);assert.equal(m.reads(),1);
});
test('quota failure does not delete or save anything',async()=>{
 const m=mock();const before=clone(m.records);m.fail();
 await assert.rejects(m.cloud.saveScheduleWeek('2026-12-28',{}),/quota exceeded/i);
 assert.deepEqual(m.records,before);
});
test('explicit deletion removes just the selected week',async()=>{
 const m=mock();await m.cloud.deleteScheduleWeek(weeks[0]);
 assert.deepEqual(keys(m.records),weeks.slice(1));
 assert.equal(m.records.b.weeklySchedules[weeks[5]].Monday,'site2');
});
test('older-than-retained week cannot be immediately discarded by save',async()=>{
 const m=mock();const before=clone(m.records);
 await assert.rejects(m.cloud.saveScheduleWeek('2026-11-09',{}),/older than/);
 assert.deepEqual(m.records,before);
});
test('editing a retained week keeps the four latest weeks',async()=>{
 const m=mock();await m.cloud.saveScheduleWeek(weeks[4],{a:{Monday:'off'}});
 assert.deepEqual(keys(m.records),weeks.slice(-4));assert.equal(m.records.a.weeklySchedules[weeks[4]].Monday,'off');
});
test('listener notifications reuse snapshot data without full collection re-reads',async()=>{
 const m=mock();let latest;
 assert.equal(await m.cloud.init({},s=>latest=s,'admin'),true);
 const count=m.reads();m.emit();await new Promise(r=>setTimeout(r,120));
 assert.equal(m.reads(),count);assert.equal(latest.attendance[0].clockIn,'07:00');
});
test('standalone cleanup removes old schedules without a new save, matching eight-week screenshot',async()=>{
 const m=mock();
 for(const week of ['2026-11-02','2026-11-09'])m.records.a.weeklySchedules[week]={Tuesday:'site3'};
 const prior=clone(m.records.a.weeklySchedules);
 await m.cloud.pruneScheduleWeeks();
 assert.deepEqual(keys(m.records),['2026-11-30','2026-12-07','2026-12-14','2026-12-21']);
 for(const week of keys(m.records))assert.deepEqual(m.records.a.weeklySchedules[week],prior[week]);
 assert.equal(m.records.b.faceEnrolled,true);assert.equal(m.attendance.clockIn,'07:00');
 await m.cloud.pruneScheduleWeeks();
 assert.deepEqual(keys(m.records),['2026-11-30','2026-12-07','2026-12-14','2026-12-21']);
});
test('standalone cleanup quota failure leaves original schedule keys intact',async()=>{
 const m=mock();const before=clone(m.records);m.fail();
 await assert.rejects(m.cloud.pruneScheduleWeeks(),/quota exceeded/i);
 assert.deepEqual(m.records,before);
});

test('quota response pauses all schedule operations without more requests',async()=>{
 const m=mock();m.fail();await assert.rejects(m.cloud.pruneScheduleWeeks(),/quota exceeded/i);
 const requests=m.requests();assert.equal(requests,2);
 await assert.rejects(m.cloud.deleteScheduleWeek(weeks[0]),/quota exceeded/i);
 await assert.rejects(m.cloud.saveScheduleWeek('2026-12-28',{}),/quota exceeded/i);
 assert.equal(m.requests(),requests);
});
test('concurrent employee update rejects conditional commit without overwriting any data',async()=>{
 const m=mock();const before=clone(m.records);m.conflict();
 await assert.rejects(m.cloud.saveScheduleWeek('2026-12-28',{}),/Concurrent change/);
 assert.deepEqual(m.records,before);
});

test('creating an already saved week fails without overwriting and updating replaces one assignment',async()=>{
 const m=mock(),before=clone(m.records),week=weeks.at(-1);
 await assert.rejects(m.cloud.saveScheduleWeek(week,{a:{Monday:'site3'},b:{Monday:'off'}},{expectedExisting:false}),/saved schedule changed/);
 assert.deepEqual(m.records,before);
 await m.cloud.saveScheduleWeek(week,{a:{Monday:'site3',MondayShift:'09:00'},b:{Monday:'off'}},{expectedExisting:true});
 assert.equal(m.records.a.weeklySchedules[week].Monday,'site3');
 assert.equal(m.records.a.weeklySchedules[week].MondayShift,'09:00');
 assert.equal(m.records.b.weeklySchedules[week].Monday,'off');
});
