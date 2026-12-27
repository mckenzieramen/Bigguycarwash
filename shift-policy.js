/* Shared shift policy for the admin roster, Firebase and the DTR kiosk.
   Keep the original day -> site fields for backwards compatibility. DayShift
   fields are stored alongside them in the same weekly schedule document. */
(function(root){
 const shifts=Object.freeze({
  '08:00':Object.freeze({id:'08:00',start:'08:00',end:'18:00',label:'8:00 AM – 6:00 PM'}),
  '09:00':Object.freeze({id:'09:00',start:'09:00',end:'19:00',label:'9:00 AM – 7:00 PM'})
 });
 const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
 const sites=['site1','site2','site3'];
 const validShift=id=>Object.prototype.hasOwnProperty.call(shifts,String(id||''));
 const defaultShift=e=>{
  if(validShift(e?.shiftId))return shifts[e.shiftId];
  const start=String(e?.start||'').slice(0,5);
  return /^\d{2}:\d{2}$/.test(start)&&start>='09:00'?shifts['09:00']:shifts['08:00'];
 };
 function dateParts(date){
  const parts=String(date||'').split('-').map(Number);
  if(parts.length!==3||parts.some(n=>!Number.isFinite(n)))return null;
  const d=new Date(Date.UTC(parts[0],parts[1]-1,parts[2]));
  if(!Number.isFinite(d.getTime()))return null;
  const day=days[d.getUTCDay()];
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()===0?6:d.getUTCDay()-1));
  return {day,week:d.toISOString().slice(0,10)};
 }
 function weekSchedule(e,week,useLegacy=true){
  const weeks=e?.weeklySchedules||{};
  return weeks[week]&&typeof weeks[week]==='object'?weeks[week]:useLegacy&&!Object.keys(weeks).length?e?.weeklySchedule||{}:{};
 }
 function shiftForDay(e,week,day,useLegacy=true){
  const id=weekSchedule(e,week,useLegacy)[day+'Shift'];
  return validShift(id)?shifts[id]:defaultShift(e);
 }
 function assignmentForDate(e,date,useLegacy=true){
  const parts=dateParts(date);
  if(!parts||!e||(e.hireDate&&date<e.hireDate))return {site:'',shift:null,off:false};
  const value=weekSchedule(e,parts.week,useLegacy)[parts.day];
  return {site:sites.includes(value)?value:'',shift:sites.includes(value)?shiftForDay(e,parts.week,parts.day,useLegacy):null,off:value==='off'};
 }
 function scheduleLabel(e,date,record){
  // A recorded punch's historical schedule must never be recalculated after a
  // roster or default shift edit.
  if(record?.scheduledStart){
   const s=String(record.scheduledStart).slice(0,5),end=String(record.scheduledEnd||'').slice(0,5);
   return end&&validShift(s)&&shifts[s].end===end?shifts[s].label:end?s+' – '+end:s;
  }
  if(record?.clockIn)return 'Recorded shift unavailable';
  const a=assignmentForDate(e,date);
  return a.off?'OFF':a.shift?.label||'No schedule';
 }
 function normalizeWeek(e,incoming){
  const result={};
  for(const day of days){
   const site=incoming?.[day];
   if(site&&site!=='off'&&!sites.includes(site))throw Error('Invalid scheduled site for '+day+'.');
   result[day]=site||'';
   const shift=incoming?.[day+'Shift'];
   if(sites.includes(site)){
    if(shift&&!validShift(shift))throw Error('Invalid duty shift for '+day+'.');
    result[day+'Shift']=shift||defaultShift(e).id;
   }
  }
  return result;
 }
 const statusForTime=(time,shift)=>{
  const actual=String(time||'').slice(0,5),start=shift?.start;
  if(!/^\d{2}:\d{2}$/.test(actual)||!start)throw Error('A valid assigned shift and time are required.');
  return actual>start?'late':actual<start?'early':'ontime';
 };
 const api=Object.freeze({shifts,days,sites,validShift,defaultShift,dateParts,weekSchedule,shiftForDay,assignmentForDate,scheduleLabel,normalizeWeek,statusForTime});
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.BigGuysShifts=api;
})(typeof window!=='undefined'?window:null);
