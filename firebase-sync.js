/* Big Guy's Carwash — scalable Firestore central source of truth.
   Large/repeating data is stored one record per Firestore document so the app
   does not hit the 1 MiB limit of a single aggregate document. localStorage
   is only a small offline cache; Firebase is authoritative. */
(function(){
  const ATTENDANCE_START_DATE='2026-11-03';
  const cfg=window.BIGGUYS_FIREBASE_CONFIG||{};
  const configured=!!(cfg.apiKey&&cfg.authDomain&&cfg.projectId&&cfg.appId);
  let db=null,auth=null,readyPromise=null,unsubscribers=[];
  const C={employees:'bigguys_employees',faces:'bigguys_faces',attendance:'bigguys_attendance',sales:'bigguys_sales',reports:'bigguys_reports',submissions:'bigguys_sales_submissions'};
  const normalizeFaceRecord=value=>{
    if(!Array.isArray(value))return [];
    if(value.length&&value.every(x=>x&&typeof x==='object'&&!Array.isArray(x)&&Array.isArray(x.values)))return value.map(x=>x.values.map(Number));
    if(value.length&&value.every(x=>Array.isArray(x)))return value.map(x=>x.map(Number));
    if(value.length===128&&value.every(x=>Number.isFinite(Number(x))))return [value.map(Number)];
    return [];
  };
  const clean=s=>({
    employees:Array.isArray(s?.employees)?s.employees:[],
    attendance:(Array.isArray(s?.attendance)?s.attendance:[]).filter(row=>row.date>=ATTENDANCE_START_DATE),
    sales:Array.isArray(s?.sales)?s.sales:[],
    faces:s?.faces&&typeof s.faces==='object'&&!Array.isArray(s.faces)?s.faces:{},
    faceUpdatedAt:s?.faceUpdatedAt&&typeof s.faceUpdatedAt==='object'?s.faceUpdatedAt:{},
    dailyReports:s?.dailyReports&&typeof s.dailyReports==='object'?s.dailyReports:{},
    lastFaceCapture:s?.lastFaceCapture||null
  });
  const isAdmin=()=>!!(auth?.currentUser&&!auth.currentUser.isAnonymous);
  function status(extra){window.BIGGUYS_CLOUD=Object.assign({configured,ready:!!db,status:db?'connected':'waiting'},extra||{});}
  async function initFirebase(){
    if(!configured)throw new Error('Firebase configuration is missing.');
    if(!window.firebase)throw new Error('Firebase SDK did not load.');
    if(!firebase.apps.length)firebase.initializeApp(cfg);
    db=db||firebase.firestore(); auth=auth||firebase.auth();
  }
  async function ensureAuth(mode){
    if(!auth)auth=firebase.auth();
    await auth.authStateReady?.();
    if(mode==='admin'){
      if(auth.currentUser && !auth.currentUser.isAnonymous)return auth.currentUser;
      throw new Error('Admin authentication required. Please log in first.');
    }
    if(auth.currentUser)return auth.currentUser;
    try{
      const result=await auth.signInAnonymously();
      if(!result?.user)throw new Error('anonymous-auth-failed: Firebase did not return an anonymous user.');
      return result.user;
    }catch(err){
      const code=err?.code||'unknown';
      const msg=err?.message||String(err);
      throw new Error(`DTR Firebase authentication failed (${code}). ${msg}`);
    }
  }
  function rowsFromSnapshot(col,snap){return snap.docs.map(d=>{
    const record={id:d.id,...(d.data()||{})};
    if(col===C.attendance)record.id=d.id;
    return record;
  });}
  async function getAll(col){return rowsFromSnapshot(col,await db.collection(col).get());}
  async function getDocSafe(path){const s=await db.doc(path).get();return s.exists?(s.data()||{}):{};}
  function objectFromDocs(rows){const o={};rows.forEach(r=>{if(r.id)o[r.id]=r;});return o;}
  async function readCloud(){
    if(!db)throw new Error('Firebase Firestore is not initialized.');
    const [employees,faces,attendance]=await Promise.all([getAll(C.employees),getAll(C.faces),getAll(C.attendance)]);
    let sales=[],reports=[];
    if(isAdmin()) [sales,reports]=await Promise.all([getAll(C.sales),getAll(C.reports)]);
    let lastFaceCapture=null;
    try{const latest=await db.doc('bigguys_meta/attendance').get();if(latest.exists)lastFaceCapture=latest.data()?.lastFaceCapture||null;}catch(e){}
    return assembleCloud(employees,faces,attendance,sales,reports,lastFaceCapture);
  }
  function assembleCloud(employees,faces,attendance,sales=[],reports=[],lastFaceCapture=null){
    const faceMap={},faceTimes={};
    // Resolve each face document to the REAL employee ID. Some older records can
    // contain an employeeId field that is stale/mismatched while the Firestore
    // document ID is still the correct employee ID. Prefer whichever candidate
    // actually exists in the current employee collection. This keeps every face
    // enrollment unique to its employee and prevents DTR from saying
    // "employee not registered" when the face record itself exists.
    const employeeIdSet=new Set(employees.map(e=>String(e?.id||e?.employeeId||'').trim()).filter(Boolean));
    faces.forEach(r=>{
      const candidates=[r.employeeId,r.id].map(v=>String(v||'').trim()).filter(Boolean);
      const id=candidates.find(v=>employeeIdSet.has(v));
      if(!id)return;
      const samples=normalizeFaceRecord(r.samples);
      if(samples.length){faceMap[id]=samples;faceTimes[id]=r.updatedAtISO||r.faceUpdatedAt||null;}
    });
    const salesRows=sales.map(r=>{const x={...r};delete x.id;return x;});
    const reportMap={};reports.forEach(r=>{if(r.id){const x={...r};delete x.id;delete x.date;reportMap[r.date||r.id]=x;}});
    return clean({employees:employees.map(x=>{const y={...x};if(!y.id)y.id=x.id;const enrolled=faceMap[String(y.id)]?.length>=5||y.faceEnrolled===true;y.faceEnrolled=!!enrolled;if(enrolled)y.faceSampleCount=faceMap[String(y.id)]?.length||Number(y.faceSampleCount||5);return y;}),attendance,sales:salesRows,faces:faceMap,faceUpdatedAt:faceTimes,dailyReports:reportMap,lastFaceCapture});
  }
  async function migrateLegacyIfNeeded(initial){
    if(!isAdmin())return readCloud();
    const current=await readCloud();
    if(current.employees.length||current.attendance.length||current.sales.length||Object.keys(current.faces).length||Object.keys(current.dailyReports).length)return current;
    let migrationDone=false;
    try{const marker=await db.doc('bigguys_meta/migration').get();migrationDone=marker.exists&&marker.data()?.legacyMigrated===true;}catch(e){}
    const hasNew=current.employees.length||current.attendance.length||current.sales.length||Object.keys(current.faces).length||Object.keys(current.dailyReports).length;
    if(hasNew||migrationDone)return current;
    const [p,a,b]=await Promise.all([getDocSafe('bigguys/public'),getDocSafe('bigguys/attendance'),getDocSafe('bigguys/business')]);
    const legacy=clean({employees:p.employees,faces:p.faces,faceUpdatedAt:p.faceUpdatedAt,attendance:a.attendance,sales:b.sales,dailyReports:b.dailyReports,lastFaceCapture:a.lastFaceCapture});
    const source=legacy.employees.length||legacy.attendance.length||legacy.sales.length||Object.keys(legacy.faces).length||Object.keys(legacy.dailyReports).length?legacy:clean(initial);
    if(!source.employees.length&&!source.attendance.length&&!source.sales.length&&!Object.keys(source.faces).length&&!Object.keys(source.dailyReports).length)return current;
    await writeStateRecords(source,true);
    await db.doc('bigguys_meta/migration').set({legacyMigrated:true,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
    return readCloud();
  }
  async function writeStateRecords(s,includeSchedules=false){
    const batch=db.batch(),stamp=firebase.firestore.FieldValue.serverTimestamp();
    for(const e of s.employees||[]){if(!e?.id)continue;const record={...e};if(!includeSchedules){delete record.weeklySchedules;delete record.equipmentDailyChecks;delete record.equipmentDailyCheckAudit;delete record.equipmentChecks;delete record.equipmentCheckAudit;}batch.set(db.doc(`${C.employees}/${e.id}`),{...record,updatedAt:stamp},{merge:true});}
    for(const a of s.attendance||[]){if(!a?.id)continue;const record={...a};if(!includeSchedules){delete record.uniformStatus;delete record.uniformHistory;}batch.set(db.doc(`${C.attendance}/${a.id}`),{...record,updatedAt:stamp},{merge:true});}
    for(const sale of s.sales||[]){if(!sale?.id)continue;batch.set(db.doc(`${C.sales}/${sale.id}`),{...sale,updatedAt:stamp},{merge:true});}
    for(const [date,r] of Object.entries(s.dailyReports||{})){batch.set(db.doc(`${C.reports}/${date}`),{...r,date,updatedAt:stamp},{merge:true});}
    for(const [id,vals] of Object.entries(s.faces||{})){const samples=normalizeFaceRecord(vals);if(samples.length)batch.set(db.doc(`${C.faces}/${id}`),{employeeId:id,samples:samples.map(values=>({values})),updatedAtISO:s.faceUpdatedAt?.[id]||new Date().toISOString(),updatedAt:stamp},{merge:true});}
    await batch.commit();
    if(s.lastFaceCapture)await db.doc('bigguys_meta/attendance').set({lastFaceCapture:s.lastFaceCapture,updatedAt:stamp},{merge:true});
  }
  async function pushState(local){await initFirebase();if(!isAdmin())throw new Error('Admin authentication required.');await writeStateRecords(clean(local));const fresh=await readCloud();status({ready:true,status:'connected',lastSyncAt:new Date().toISOString(),lastSyncError:null});return fresh;}
  async function reserveEmployeeId(hireDate){
    await initFirebase();
    if(!isAdmin())throw new Error('Admin authentication required.');
    const m=/^(\d{4})-(\d{2})-\d{2}$/.exec(hireDate||'');
    if(!m)throw new Error('invalid-argument: valid hire date is required.');
    const prefix=m[1]+m[2];
    const seqRef=db.doc('bigguys_meta/employee_sequences');
    const employees=await getAll(C.employees);
    let cloudMax=0;
    employees.forEach(e=>{const id=String(e?.id||'');if(id.startsWith(prefix)){const n=Number(id.slice(prefix.length));if(Number.isFinite(n)&&n>cloudMax)cloudMax=n;}});
    const reserved=await db.runTransaction(async tx=>{
      const snap=await tx.get(seqRef);
      const data=snap.exists?(snap.data()||{}):{};
      const stored=Number(data[prefix]||0);
      const next=Math.max(stored,cloudMax)+1;
      tx.set(seqRef,{[prefix]:next,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      return next;
    });
    return prefix+String(reserved).padStart(2,'0');
  }
  async function deleteEmployee(employeeId){
    await initFirebase();
    if(!isAdmin())throw new Error('Admin authentication required.');
    if(!employeeId)throw new Error('invalid-argument: employee ID is missing.');
    const batch=db.batch();
    batch.delete(db.doc(`${C.employees}/${employeeId}`));
    batch.delete(db.doc(`${C.faces}/${employeeId}`));
    const [attendance,sales]=await Promise.all([getAll(C.attendance),getAll(C.sales)]);
    attendance.filter(r=>String(r.employeeId)===String(employeeId)).forEach(r=>batch.delete(db.doc(`${C.attendance}/${r.id}`)));
    sales.filter(r=>String(r.employeeId)===String(employeeId)).forEach(r=>batch.delete(db.doc(`${C.sales}/${r.id}`)));
    await batch.commit();
    return readCloud();
  }
  async function saveEmployee(employee){await initFirebase();if(!isAdmin())throw new Error('Admin authentication required.');if(!employee?.id)throw new Error('invalid-argument: employee ID is missing.');await db.doc(`${C.employees}/${employee.id}`).set({...employee,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});return readCloud();}
  async function updateRegularStart(employeeId,previousStart,start){
    await initFirebase();
    await auth.authStateReady?.();
    if(!isAdmin())throw new Error('Admin authentication required.');
    if(!window.BigGuysShifts.validShift(start))throw new Error('Choose the 8:00 AM–6:00 PM or 9:00 AM–7:00 PM duty shift.');
    const ref=db.doc(`${C.employees}/${employeeId}`);
    await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists)throw new Error('Employee no longer exists.');
      if(snap.data().start!==previousStart)throw new Error('Start time changed. Refresh and try again.');
      tx.update(ref,{start,shiftId:start,updatedAt:firebase.firestore.FieldValue.serverTimestamp()});
    });
    return readCloud();
  }
  async function correctClockIn(employeeId,record,clockIn,reason){
    await initFirebase();
    await auth.authStateReady?.();
    if(!isAdmin())throw new Error('Admin authentication required.');
    if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clockIn))throw new Error('Enter a valid Time In.');
    if(!record?.id)throw new Error('Attendance record is unavailable. Refresh and try again.');
    const note=String(reason??'').trim();
    if(!note||note.length>300)throw new Error('Enter a reason of 1 to 300 characters.');
    const ref=db.doc(`${C.attendance}/${record.id}`);
    const employeeRef=db.doc(`${C.employees}/${employeeId}`);
    await db.runTransaction(async tx=>{
      const [snap,employee]=await Promise.all([tx.get(ref),tx.get(employeeRef)]);
      const current=snap.data();
      if(!employee.exists||!current?.clockIn||String(current.employeeId)!==String(employeeId)||current.date!==record.date||current.date<ATTENDANCE_START_DATE)
        throw new Error('Attendance record is unavailable.');
      if(current.clockIn!==record.clockIn||current.clockInAt!==record.clockInAt)
        throw new Error('Time In changed. Refresh and try again.');
      const clockInAt=new Date(`${current.date}T${clockIn}:00+08:00`);
      if(!Number.isFinite(clockInAt.getTime())||clockInAt.getTime()>Date.now())throw new Error('Time In cannot be in the future.');
      const clockOutAt=current.clockOutAt|| (current.clockOut?`${current.date}T${current.clockOut.slice(0,5)}:00+08:00`:null);
      if(clockOutAt&&clockInAt.getTime()>Date.parse(clockOutAt))throw new Error('Time In cannot be after Time Out.');
      const scheduledStart=String(current.scheduledStart||employee.data().start||'').slice(0,5);
      const status=scheduledStart?(clockIn>scheduledStart?'late':clockIn<scheduledStart?'early':'ontime'):current.status||'ontime';
      tx.update(ref,{
        clockIn,clockInAt:clockInAt.toISOString(),scheduledStart,status,
        originalClockIn:current.originalClockIn??current.clockIn,
        originalClockInAt:current.originalClockInAt??current.clockInAt??null,
        clockInEditReason:note,
        clockInEditedBy:auth.currentUser.uid,
        clockInEditedAt:firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt:firebase.firestore.FieldValue.serverTimestamp()
      });
    });
    return readCloud();
  }
  const isWeekKey=key=>/^\d{4}-\d{2}-\d{2}$/.test(String(key||''));
  const weeklyMap=e=>e?.weeklySchedules&&typeof e.weeklySchedules==='object'?e.weeklySchedules:{};
  const savedDays=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
  // Use one bounded REST request per page and one atomic conditional commit.
  // The SDK's retrying streams must not keep a schedule action pending on 429.
  const scheduleQuotaKey='bigguys_schedule_quota_until_'+cfg.projectId;
  let scheduleQuotaUntil=0,scheduleOperation=false;
  function quotaUntil(){
    try{return Math.max(scheduleQuotaUntil,Number(window.localStorage?.getItem(scheduleQuotaKey)||0)||0);}catch(e){return scheduleQuotaUntil;}
  }
  function pauseScheduleQuota(){
    scheduleQuotaUntil=Date.now()+120000;
    try{window.localStorage?.setItem(scheduleQuotaKey,String(scheduleQuotaUntil));}catch(e){}
  }
  function scheduleQuotaError(message){
    return Object.assign(new Error(message),{code:'resource-exhausted'});
  }
  const decodeValue=v=>{
    if(!v||typeof v!=='object')return null;
    if('mapValue' in v)return decodeFields(v.mapValue.fields);
    if('arrayValue' in v)return (v.arrayValue.values||[]).map(decodeValue);
    if('integerValue' in v)return Number(v.integerValue);
    return Object.values(v)[0]??null;
  };
  const decodeFields=fields=>Object.fromEntries(Object.entries(fields||{}).map(([k,v])=>[k,decodeValue(v)]));
  const encodeWeekly=weekly=>({mapValue:{fields:Object.fromEntries(Object.entries(weekly).map(([key,days])=>[key,{mapValue:{fields:Object.fromEntries(Object.entries(days||{}).map(([day,value])=>[day,{stringValue:String(value??'')}]))}}]))}});
  async function scheduleRequest(path,token,body){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch('https://firestore.googleapis.com/v1/projects/'+encodeURIComponent(cfg.projectId)+'/databases/(default)/documents'+path,{
        method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
        ...(body?{body:JSON.stringify(body)}:{}),signal:controller.signal
      });
      if(response.status===429){
        pauseScheduleQuota();throw scheduleQuotaError('Firebase quota exceeded. Schedule requests paused for 2 minutes; no automatic retries.');
      }
      const payload=await response.json();
      if(payload?.error?.status==='RESOURCE_EXHAUSTED'){
        pauseScheduleQuota();throw scheduleQuotaError('Firebase quota exceeded. Schedule requests paused for 2 minutes; no automatic retries.');
      }
      if(!response.ok)throw Object.assign(new Error(payload?.error?.message||('Firebase request failed ('+response.status+')')),{code:payload?.error?.status||'http-'+response.status});
      return payload;
    }catch(err){
      if(err?.name==='AbortError')throw new Error(body?'Firebase did not confirm the commit. Check the saved weeks before retrying.':'Firebase did not respond. No schedule write was started.');
      throw err;
    }finally{clearTimeout(timer);}
  }
  async function changeScheduleWeek(weekKey,scheduleMap,removeOnly=false,pruneOnly=false,options={}){
    if(quotaUntil()>Date.now())throw scheduleQuotaError('Firebase quota exceeded. Retry after the 2-minute pause.');
    if(scheduleOperation)throw new Error('Another schedule operation is already in progress.');
    scheduleOperation=true;
    try{
      await initFirebase();
      await auth.authStateReady?.();
      if(!isAdmin())throw new Error('Admin authentication required. Please sign in again.');
      if(!pruneOnly&&!isWeekKey(weekKey))throw new Error('invalid-argument: week key is required.');
      const token=await auth.currentUser.getIdToken();
      const docs=[];let page='';
      do{
        const result=await scheduleRequest('/'+C.employees+'?pageSize=100'+(page?'&pageToken='+encodeURIComponent(page):''),token);
        docs.push(...(result.documents||[]));page=result.nextPageToken||'';
      }while(page);
      if(!docs.length&&!removeOnly&&!pruneOnly)throw new Error('Add employees before creating a schedule.');
      const records=docs.map(doc=>({doc,employee:{...decodeFields(doc.fields),id:doc.name.split('/').pop()}}));
      const weeks=new Set(records.flatMap(({employee})=>Object.keys(weeklyMap(employee)).filter(isWeekKey)));
      if(!removeOnly&&!pruneOnly&&typeof options.expectedExisting==="boolean"&&weeks.has(weekKey)!==options.expectedExisting)throw new Error("The saved schedule changed. Reload the existing week before saving.");
      if(!removeOnly&&!pruneOnly&&typeof options.expectedExisting==="boolean"&&records.some(({employee})=>!Object.prototype.hasOwnProperty.call(scheduleMap||{},String(employee.id))))throw new Error("Employee roster changed. Reload the week before saving.");
      if(!removeOnly&&!pruneOnly)weeks.add(weekKey);
      const latest=[...weeks].sort().slice(-4);
      if(!removeOnly&&!pruneOnly&&!latest.includes(weekKey))throw new Error('This week is older than the latest four saved weeks. Choose a newer week.');
      const drop=new Set(removeOnly&&!pruneOnly?[weekKey]:[...weeks].filter(key=>!latest.includes(key)));
      const writes=[];
      const employees=records.map(({doc,employee})=>{
        const weekly={...weeklyMap(employee)},rawWeekly={...(doc.fields?.weeklySchedules?.mapValue?.fields||{})};let changed=false;
        for(const key of drop){if(Object.prototype.hasOwnProperty.call(weekly,key)){delete weekly[key];delete rawWeekly[key];changed=true;}}
        if(!removeOnly&&!pruneOnly){
          const incoming=scheduleMap?.[String(employee.id)]||{};
          weekly[weekKey]=window.BigGuysShifts.normalizeWeek(employee,incoming);rawWeekly[weekKey]=encodeWeekly({[weekKey]:weekly[weekKey]}).mapValue.fields[weekKey];changed=true;
        }
        if(changed){
          // Preserve every unrelated employee field. Concurrent modifications
          // fail the entire commit instead of overwriting another admin's work.
          writes.push({update:{name:doc.name,fields:{weeklySchedules:{mapValue:{fields:rawWeekly}}}},updateMask:{fieldPaths:['weeklySchedules']},currentDocument:{updateTime:doc.updateTime},updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]});
        }
        return {...employee,weeklySchedules:weekly};
      });
      if(writes.length>500)throw new Error('Too many employee updates for one atomic schedule operation.');
      if(writes.length)await scheduleRequest(':commit',token,{writes});
      return {employees};
    }finally{scheduleOperation=false;}
  }
  async function saveScheduleWeek(weekKey,scheduleMap,options={}){return changeScheduleWeek(weekKey,scheduleMap,false,false,options);}
  async function deleteScheduleWeek(weekKey){return changeScheduleWeek(weekKey,null,true);}
  async function pruneScheduleWeeks(){return changeScheduleWeek(null,null,false,true);}
  function serializeFaceSamples(samples){if(!Array.isArray(samples)||samples.length<5)throw new Error('invalid-argument: at least 5 face samples are required.');return samples.map((sample,i)=>{const a=Array.from(sample||[]);if(a.length!==128)throw new Error(`invalid-argument: face sample ${i+1} must contain 128 values.`);return a.map((n,j)=>{const v=Number(n);if(!Number.isFinite(v))throw new Error(`invalid-argument: face sample ${i+1}, value ${j+1} is not a finite number.`);return v;});});}
  async function saveFaceEnrollment(employeeId,samples){
    await initFirebase();if(!isAdmin())throw new Error('unauthenticated: Admin authentication required.');if(!employeeId)throw new Error('invalid-argument: employee ID is missing.');
    const serialized=serializeFaceSamples(samples);const ref=db.doc(`${C.faces}/${employeeId}`);const now=new Date().toISOString();
    const batch=db.batch();
    batch.set(ref,{employeeId:String(employeeId),samples:serialized.map(values=>({values})),updatedAtISO:now,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
    const employeeRef=db.doc(`${C.employees}/${employeeId}`);
    batch.set(employeeRef,{faceEnrolled:true,faceSampleCount:serialized.length,faceUpdatedAt:now,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
    await batch.commit();
    const [verify,employeeVerify]=await Promise.all([ref.get(),employeeRef.get()]);
    const saved=verify.exists?(verify.data()||{}):{};const emp=employeeVerify.exists?(employeeVerify.data()||{}):{};
    const ok=Array.isArray(saved.samples)&&saved.samples.length>=5&&saved.samples.every(x=>x&&Array.isArray(x.values)&&x.values.length===128)&&emp.faceEnrolled===true;
    if(!ok)throw new Error('failed-precondition: Firestore did not confirm the saved face enrollment.');
    return readCloud();
  }
  // DTR clients may create only pending requests. Financial records are
  // created exclusively in the admin transaction below.
  function validateFaceSale(data){
    if(!data||typeof data.employeeId!=='string'||!data.employeeId||data.employeeId.includes('/')||
       !/^\d{4}-\d{2}-\d{2}$/.test(data.date)||!/^\d{2}:\d{2}:\d{2}$/.test(data.time)||
       !['site1','site2','site3'].includes(data.siteId)||!['Carwash','Detailing'].includes(data.category)||
       ![data.amount,data.remittance,data.expense].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<100000000&&Math.abs(n*100-Math.round(n*100))<0.00001)||data.amount<=0)
      throw new Error('Invalid sales submission.');
    return {employeeId:data.employeeId,date:data.date,time:data.time,siteId:data.siteId,amount:data.amount,remittance:data.remittance,expense:data.expense,category:data.category};
  }
  function submissionRef(id){
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{12,100}$/.test(id))throw new Error('Invalid submission ID.');
    return db.doc(`${C.submissions}/${id}`);
  }
  async function submitFaceSale(id,data){
    const payload=validateFaceSale(data);
    await initFirebase();
    const user=await ensureAuth('dtr');
    const ref=submissionRef(id);
    const record={...payload,status:'pending',submittedByUid:user.uid,submittedAt:firebase.firestore.FieldValue.serverTimestamp()};
    try{
      // Firestore rules allow create only; a retry cannot overwrite a
      // submitted, approved or rejected request.
      await ref.set(record);
      return {id,status:'pending'};
    }catch(error){
      try{
        const snap=await ref.get({source:'server'});
        const old=snap.exists?snap.data():null;
        if(old&&old.submittedByUid===user.uid&&Object.keys(payload).every(k=>old[k]===payload[k]))return {id,status:old.status};
      }catch(readError){console.warn('Submission confirmation unavailable:',readError);}
      throw error;
    }
  }
  // Read only known receipt IDs belonging to this kiosk session. Never expose
  // the admin sales collection or allow anonymous collection-wide queries.
  async function readOwnSalesReceipts(employeeId,date,ids){
    await initFirebase();const user=await ensureAuth('dtr');
    const unique=[...new Set(ids||[])].filter(id=>typeof id==='string'&&/^[A-Za-z0-9_-]{12,100}$/.test(id));
    const results=await Promise.allSettled(unique.map(async id=>{
      const snap=await submissionRef(id).get({source:'server'});
      if(!snap.exists)return null;
      const row=snap.data();
      if(row.submittedByUid!==user.uid||String(row.employeeId)!==String(employeeId)||row.date!==date)return null;
      return {id,time:row.time,category:row.category,amount:row.amount,status:row.status};
    }));
    return {rows:results.filter(r=>r.status==='fulfilled'&&r.value).map(r=>r.value),unavailable:results.filter(r=>r.status==='rejected'||!r.value).length};
  }
  async function watchSalesSubmissions(onRows,onError){
    await initFirebase();await ensureAuth('admin');
    // Keep this separate from the core DTR/business listeners. Missing
    // new rules must not block the existing attendance dashboard.
    return db.collection(C.submissions).onSnapshot({includeMetadataChanges:true},snap=>{
      if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
      onRows(snap.docs.map(doc=>({...doc.data(),id:doc.id})));
    },onError);
  }
  async function decideSalesSubmission(id,decision){
    if(!['approved','rejected'].includes(decision))throw new Error('Invalid approval decision.');
    await initFirebase();const user=await ensureAuth('admin');
    const requestRef=submissionRef(id),saleId=`face_${id}`,saleRef=db.doc(`${C.sales}/${saleId}`);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(requestRef);
      if(!snap.exists)throw new Error('Submission no longer exists.');
      const request=snap.data()||{};
      if(request.status!=='pending'){
        if(request.status===decision)return {id,status:decision,saleId:request.saleId||''};
        throw new Error('This submission has already been reviewed by another administrator.');
      }
      if(decision==='approved'){
        const data=validateFaceSale(request);
        const employee=await tx.get(db.doc(`${C.employees}/${data.employeeId}`));
        const existingSale=await tx.get(saleRef);
        if(!employee.exists)throw new Error('Employee no longer exists. Reject this submission instead.');
        if(existingSale.exists)throw new Error('A sale with this submission ID already exists. Review the sales log.');
        const sale={...data,id:saleId,createdAtISO:`${data.date}T${data.time}+08:00`,paymentMethod:'Cash',note:'',source:'face-scan',submissionId:id,updatedAt:firebase.firestore.FieldValue.serverTimestamp()};
        tx.set(saleRef,sale);
      }
      tx.update(requestRef,{status:decision,reviewedByUid:user.uid,reviewedAt:firebase.firestore.FieldValue.serverTimestamp(),saleId:decision==='approved'?saleId:''});
      return {id,status:decision,saleId:decision==='approved'?saleId:''};
    });
  }
  async function saveSale(sale){await initFirebase();if(!isAdmin())throw new Error('Admin authentication required.');if(!sale?.id)throw new Error('invalid-argument: sale ID is missing.');await db.doc(`${C.sales}/${sale.id}`).set({...sale,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});return readCloud();}
  async function saveEquipmentChecklist(employeeId,month,changes,expected={}){
    await initFirebase();
    await auth.authStateReady?.();
    if(!isAdmin())throw new Error('Admin authentication required.');
    const keys=['chamois','microfiber','shampooSponge','towel','brush','detailingBrush'];
    const statuses=['unchecked','complete','missing','lost'];
    const id=String(employeeId||'');
    if(!id||id.includes('/')||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error('Invalid employee or month.');
    const entries=Object.entries(changes||{});
    if(!entries.length||entries.some(([key,value])=>!keys.includes(key)||!statuses.includes(value)))throw new Error('Invalid equipment checklist.');
    const ref=db.doc(`${C.employees}/${id}`);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists)throw new Error('Employee no longer exists.');
      const checks=snap.data().equipmentChecks?.[month]||{};
      const next={...checks};
      for(const [key,value] of entries){
        const old=statuses.includes(checks[key])?checks[key]:'unchecked';
        if(expected[key]!==old)throw new Error('Checklist changed. Close and reopen it before saving.');
        next[key]=value;
      }
      tx.set(ref,{equipmentChecks:{[month]:next},equipmentCheckAudit:{[month]:{by:auth.currentUser.uid,at:new Date().toISOString()}},updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      return next;
    });
  }
  async function saveDailyEquipmentChecklist(employeeId,date,changes,expected={}){
    await initFirebase();await auth.authStateReady?.();
    if(!isAdmin())throw new Error('Admin authentication required.');
    const keys=['chamois','microfiber','shampooSponge','towel','brush','detailingBrush'];
    const statuses=['complete','incomplete','missing','lost'];
    const id=String(employeeId||'');
    const now=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    if(!id||id.includes('/')||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>now||date<ATTENDANCE_START_DATE||Number.isNaN(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw new Error('Invalid employee or date.');
    if(Object.keys(changes||{}).length!==keys.length||keys.some(key=>!statuses.includes(changes[key])))throw new Error('Invalid daily equipment checklist.');
    const ref=db.doc(`${C.employees}/${id}`);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists)throw new Error('Employee no longer exists.');
      const employee=snap.data();if(employee.hireDate&&date<employee.hireDate)throw new Error('Date is before employee hire date.');
      const existing=employee.equipmentDailyChecks?.[date]||{};
      const next={};
      for(const key of keys){const old=statuses.includes(existing[key])?existing[key]:'unchecked';if(expected[key]!==old)throw new Error('Checklist changed. Close and reopen it before saving.');next[key]=changes[key];}
      tx.set(ref,{equipmentDailyChecks:{[date]:next},equipmentDailyCheckAudit:{[date]:{by:auth.currentUser.uid,at:new Date().toISOString()}},updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      return next;
    });
  }
  async function saveUniformStatusPatch(recordId,value,expected){
    await initFirebase();await auth.authStateReady?.();
    if(!isAdmin())throw new Error('Admin authentication required.');
    if(!recordId||String(recordId).includes('/')||!['unchecked','complete','missing'].includes(value))throw new Error('Invalid uniform status.');
    const ref=db.doc(`${C.attendance}/${recordId}`);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists||!snap.data().clockIn)throw new Error('Time In required.');
      const old=snap.data().uniformStatus||'unchecked';
      if(expected!==undefined&&old!==expected)throw new Error('Uniform status changed. Review the current status and try again.');
      if(old!==value){
        const entry={status:value,by:auth.currentUser.uid,at:new Date().toISOString()};
        tx.update(ref,{uniformStatus:value,uniformHistory:firebase.firestore.FieldValue.arrayUnion(entry),updatedAt:firebase.firestore.FieldValue.serverTimestamp()});
      }
      return {id:String(recordId),uniformStatus:value};
    });
  }
  async function saveUniformStatus(recordId,value){await saveUniformStatusPatch(recordId,value);return readCloud();}
  async function saveAttendance(record,snapshot){
    if(!record?.date||record.date<ATTENDANCE_START_DATE)throw new Error('Attendance tracking starts November 3, 2026.');
    await initFirebase();
    if(!record?.employeeId)throw new Error('invalid-argument: employee ID is missing.');
    if(!record.id)record={...record,id:`attendance_${String(record.employeeId).replace(/[^a-zA-Z0-9_-]/g,"_")}_${record.date||new Date().toISOString().slice(0,10)}`};
    const ref=db.doc(`${C.attendance}/${record.id}`);
    if(record.punchType==="in") {
      await db.runTransaction(async tx=>{
        const [snap,employee]=await Promise.all([tx.get(ref),tx.get(db.doc(`${C.employees}/${record.employeeId}`))]);
        if(snap.exists)throw new Error(`already-recorded: Time In already exists for ${record.employeeId} on ${record.date}.`);
        if(!employee.exists)throw new Error('Employee no longer exists.');
        const assignment=window.BigGuysShifts.assignmentForDate(employee.data(),record.date);
        if(!assignment.site||!assignment.shift)throw new Error('No assigned shift for this employee today.');
        if(record.scheduledSiteId!==assignment.site||record.scheduledShiftId!==assignment.shift.id||record.scheduledStart!==assignment.shift.start||record.scheduledEnd!==assignment.shift.end)
          throw new Error('Assigned site or duty shift changed. Scan again using the latest schedule.');
        const data={...record,status:window.BigGuysShifts.statusForTime(record.clockIn,assignment.shift),updatedAt:firebase.firestore.FieldValue.serverTimestamp()};
        tx.set(ref,data,{merge:false});
      });
    } else if(record.punchType==="out") {
      await db.runTransaction(async tx=>{
        const snap=await tx.get(ref);
        if(!snap.exists)throw new Error(`invalid-state: No Time In record exists for ${record.employeeId} on ${record.date}.`);
        const existing=snap.data()||{};
        if(existing.clockOut)throw new Error(`already-recorded: Time Out already exists for ${record.employeeId} on ${record.date}.`);
        tx.set(ref,{clockOut:record.clockOut,clockOutAt:record.clockOutAt,punchType:"out",updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      });
    } else {
      if(!isAdmin())throw new Error('Admin authentication required to manage absences.');
      await db.runTransaction(async tx=>{
        const snap=await tx.get(ref);
        const existing=snap.exists?(snap.data()||{}):{};
        // Never overwrite a concurrent DTR punch, submitted form, or existing
        // attendance with an automatically generated absence.
        if(record.punchType==="automatic"&&snap.exists)return;
        if(existing.clockIn||existing.clockOut)throw new Error('A DTR punch already exists; refresh and review attendance.');
        if(record.status==="absent"&&(existing.status==="excuse"||existing.absenceFormSubmitted))
          throw new Error('An absence form has already been recorded.');
        tx.set(ref,{...record,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
      });
    }
    if(snapshot)await db.doc('bigguys_meta/attendance').set({lastFaceCapture:snapshot,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});
    return readCloud();
  }
  async function saveAttendanceSnapshot(snapshot){await initFirebase();if(!snapshot?.employeeId)throw new Error('invalid-argument: employee ID is missing.');await db.doc('bigguys_meta/attendance').set({lastFaceCapture:snapshot,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});return readCloud();}
  async function saveDailyReport(date,report){await initFirebase();if(!isAdmin())throw new Error('Admin authentication required.');await db.doc(`${C.reports}/${date}`).set({...report,date,updatedAt:firebase.firestore.FieldValue.serverTimestamp()},{merge:true});return readCloud();}
  function startListeners(onRemote){
    const collections=[C.employees,C.faces,C.attendance];
    if(isAdmin())collections.push(C.sales,C.reports);
    const snapshots=new Map();
    let remoteTimer=null,lastFaceCapture=null,metaReady=false,stopped=false;
    const errors=new Map();
    const fail=(key,e)=>{errors.set(key,e);status({ready:true,status:'error',lastSyncError:e,error:e});};
    const apply=()=>{
      if(stopped||!metaReady||collections.some(key=>!snapshots.has(key)))return;
      clearTimeout(remoteTimer);
      remoteTimer=setTimeout(()=>{
        if(stopped)return;
        const next=assembleCloud(snapshots.get(C.employees),snapshots.get(C.faces),snapshots.get(C.attendance),snapshots.get(C.sales)||[],snapshots.get(C.reports)||[],lastFaceCapture);
        window.__BIGGUYS_CURRENT_STATE=next;
        if(onRemote)onRemote(next);
        if(!errors.size)status({ready:true,status:'connected',lastSyncAt:new Date().toISOString(),lastSyncError:null});
      },80);
    };
    // Snapshot payloads already contain the changed data. Reuse those payloads
    // instead of reading every collection again on every listener event.
    for(const key of collections){
      unsubscribers.push(db.collection(key).onSnapshot(snap=>{
        errors.delete(key);snapshots.set(key,rowsFromSnapshot(key,snap));apply();
      },e=>fail(key,e)));
    }
    unsubscribers.push(db.doc('bigguys_meta/attendance').onSnapshot(snap=>{
      errors.delete('meta');lastFaceCapture=snap.exists?snap.data()?.lastFaceCapture||null:null;metaReady=true;apply();
    },e=>{metaReady=true;fail('meta',e);apply();}));
    unsubscribers.push(()=>{stopped=true;clearTimeout(remoteTimer);});
  }
  async function init(initial,onRemote,mode='dtr'){
    if(!configured){status({ready:false,status:'not-configured'});return false;}if(readyPromise)return readyPromise;
    readyPromise=(async()=>{try{await initFirebase();await ensureAuth(mode);let next=await migrateLegacyIfNeeded(initial);window.__BIGGUYS_CURRENT_STATE=next;if(onRemote)onRemote(next);startListeners(onRemote);status({ready:true,status:'connected',lastSyncAt:new Date().toISOString(),lastSyncError:null});return true;}catch(e){status({ready:false,status:'error',error:e,lastSyncError:e});console.error('Firebase initialization failed:',e);return false;}})();return readyPromise;
  }
  async function getAdminProfile(user){await initFirebase();const u=user||auth?.currentUser;if(!u||u.isAnonymous)throw new Error('Admin authentication required.');const s=await db.doc(`admins/${u.uid}`).get();if(!s.exists)throw new Error('Admin profile not found in Firestore.');const p=s.data()||{};if(p.role!=='admin'||p.active!==true)throw new Error('This Firebase account is not an active administrator.');return {uid:u.uid,...p};}
  async function waitForAuthRestoration(){
    await initFirebase();
    if(typeof auth.authStateReady==='function'){
      await auth.authStateReady();
      return auth.currentUser;
    }
    return new Promise((resolve,reject)=>{
      let unsubscribe=()=>{};
      unsubscribe=auth.onAuthStateChanged(user=>{
        resolve(user);
        queueMicrotask(()=>unsubscribe());
      },error=>{reject(error);queueMicrotask(()=>unsubscribe());});
    });
  }
  async function restoreAdminSession(){
    const user=await waitForAuthRestoration();
    if(!user||user.isAnonymous)return null;
    try{await getAdminProfile(user);return user;}
    catch(err){
      const code=String(err?.code||'');
      if(code==='permission-denied'||code==='auth/user-disabled'||/not an active administrator|Admin profile not found/.test(String(err?.message||''))){
        console.warn('Stored admin account is not authorized:',err);
        return null;
      }
      console.warn('Admin profile verification temporarily unavailable:',err);
      throw err;
    }
  }
  async function adminLogin(email,password){await initFirebase();await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);const user=(await auth.signInWithEmailAndPassword(email,password)).user;if(user.isAnonymous)throw new Error('Anonymous accounts cannot access the Admin Dashboard.');await getAdminProfile(user);readyPromise=null;unsubscribers.forEach(fn=>fn&&fn());unsubscribers=[];return user;}
  async function adminLogout(){unsubscribers.forEach(fn=>fn&&fn());unsubscribers=[];if(auth)await auth.signOut();readyPromise=null;window.__BIGGUYS_CURRENT_STATE=null;}
  async function getAdminProfilePublic(){return getAdminProfile();}
  async function refreshCloud(){await initFirebase();await ensureAuth(isAdmin()?'admin':'dtr');const next=await readCloud();window.__BIGGUYS_CURRENT_STATE=next;status({ready:true,status:'connected',lastSyncAt:new Date().toISOString(),lastSyncError:null});return next;}
  window.BigGuysCloud={configured,isAdmin,ensureAuth,init,refresh:refreshCloud,adminLogin,adminLogout,restoreAdminSession,getAdminProfile:getAdminProfilePublic,push:pushState,reserveEmployeeId,saveEmployee,updateRegularStart,correctClockIn,saveScheduleWeek,deleteScheduleWeek,pruneScheduleWeeks,scheduleQuotaUntil:quotaUntil,deleteEmployee,saveFaceEnrollment,saveSale,submitFaceSale,readOwnSalesReceipts,watchSalesSubmissions,decideSalesSubmission,saveEquipmentChecklist,saveDailyEquipmentChecklist,saveUniformStatusPatch,saveUniformStatus,saveAttendance,saveDailyReport,getStatus:()=>window.BIGGUYS_CLOUD||{configured,ready:false,status:'waiting'}};
})();
