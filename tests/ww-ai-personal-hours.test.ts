import test from 'node:test';
import assert from 'node:assert/strict';
import {currentJibbleWeek} from '../lib/jibble-calendar-week';
import {readPersonalWeeklyHours,personalHoursReply,personalWeeklyHoursIntent,
  type PersonalHoursAuthorization,type PersonalHoursSnapshot,type PersonalHoursSource} from '../lib/ww-ai-personal-hours';

const principal={actorId:'synthetic-actor',sessionHash:'a'.repeat(64)};
const now=new Date('2026-12-20T17:30:00.000Z');
function fixture(at=now,firstDayOfWeek:0|1=1,timezone='America/New_York'){
  const proof:PersonalHoursAuthorization={...principal,organizationId:'synthetic-organization',
    personId:'synthetic-person',permission:'self_weekly_hours',mappingVerified:true,
    expiresAt:new Date(at.getTime()+60_000).toISOString(),
    settings:{firstDayOfWeek,effectiveTimesheetTimeZone:timezone,settingsVerified:true}};
  const week=currentJibbleWeek(at,proof.settings);
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);
  const today=['year','month','day'].map(kind=>parts.find(p=>p.type===kind)!.value).join('-');
  const snapshot:PersonalHoursSnapshot={provider:'jibble',organizationId:proof.organizationId,personId:proof.personId,
    metric:'native_worked_seconds_excluding_breaks',semanticsVerified:true,timezone,
    firstDayOfWeek,startDate:week.startDate,endDateInclusive:week.endDateInclusive,
    sourceAsOf:at.toISOString(),coverage:'complete',
    days:week.dates7.map((date,index)=>({date,workedSeconds:index<5&&date<=today?8*3600:0,breakSeconds:index<5&&date<=today?1800:0,
      openShift:false,overlapDetected:false}))};
  let authorizations=0,reads=0;
  const source:PersonalHoursSource={
    async authorize(value){authorizations++;assert.deepEqual(value,principal);return structuredClone(proof);},
    async readWeek(request){reads++;assert.equal(request.organizationId,proof.organizationId);
      assert.equal(request.personId,proof.personId);assert.deepEqual(request.week,week);return structuredClone(snapshot);}
  };
  return {proof,week,snapshot,source,counts:()=>({authorizations,reads})};
}

test('unbound production port stays pending without provider or credential access',async()=>{
  const result=await readPersonalWeeklyHours(principal);
  assert.deepEqual(result,{status:'unavailable',reason:'private_connection_pending'});
  assert.match(personalHoursReply(result,'en'),/awaiting approval/);
  assert.match(personalHoursReply(result,'es'),/pendiente de aprobación/);
});
test('explicit seven native daily worked totals sum once and exclude breaks without double subtraction',async()=>{
  const f=fixture();f.snapshot.days[4].workedSeconds+=31;
  const result=await readPersonalWeeklyHours(principal,f.source,()=>now);
  assert.equal(result.status,'available');
  if(result.status!=='available')return;
  assert.equal(result.workedSeconds,40*3600+31);assert.equal(result.daysCovered,7);
  assert.deepEqual(result.week.dates7,['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20']);
  assert.deepEqual(f.counts(),{authorizations:1,reads:1});
  assert.match(personalHoursReply(result,'en'),/40 h 0 min 31 s/);
  assert.match(personalHoursReply(result,'es'),/40 h 0 min 31 s/);
  assert.match(personalHoursReply(result,'en'),/Payroll hours can differ/);
  assert.doesNotMatch(JSON.stringify(result),/synthetic-(person|organization|actor)|sessionHash/);
});
test('only complete explicitly covered zero days produce a verified zero',async()=>{
  const f=fixture();for(const day of f.snapshot.days){day.workedSeconds=0;day.breakSeconds=0;}
  const result=await readPersonalWeeklyHours(principal,f.source,()=>now);
  assert.equal(result.status,'available');
  assert.match(personalHoursReply(result,'en'),/0 h 0 min/);
  f.snapshot.days.pop();
  assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,()=>now),{status:'unavailable',reason:'source_partial'});
});
test('source authorization requires matching actor/session/permission/member/org and unexpired verified mapping',async()=>{
  const f=fixture();
  const changes:Record<string,unknown>[]=[
    {actorId:'someone-else'},{sessionHash:'b'.repeat(64)},{permission:'all_staff'},
    {mappingVerified:false},{personId:''},{organizationId:''},{expiresAt:now.toISOString()}
  ];
  for(const change of changes){
    let reads=0;
    const result=await readPersonalWeeklyHours(principal,{...f.source,
      async authorize(){return {...f.proof,...change} as PersonalHoursAuthorization;},
      async readWeek(){reads++;return f.snapshot;}},()=>now);
    assert.deepEqual(result,{status:'unavailable',reason:'personal_access_required'});assert.equal(reads,0);
  }
  assert.deepEqual(await readPersonalWeeklyHours(principal,{...f.source,async authorize(){return null;}},()=>now),
    {status:'unavailable',reason:'personal_access_required'});
});
test('an invalid principal or unverified week configuration never reads timesheets',async()=>{
  const f=fixture();
  await readPersonalWeeklyHours({...principal,sessionHash:''},f.source,()=>now);
  assert.deepEqual(f.counts(),{authorizations:0,reads:0});
  f.proof.settings.settingsVerified=false as true;
  assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,()=>now),{status:'unavailable',reason:'source_unavailable'});
  assert.equal(f.counts().reads,0);
});
test('wrong owner, calendar, metric or unverified normalization cannot become an hours answer',async()=>{
  const cases:Record<string,unknown>[]=[
    {personId:'another-person'},{organizationId:'another-org'},{provider:'other'},
    {metric:'payroll_seconds'},{metric:'tracked_seconds'},{semanticsVerified:false},
    {timezone:'UTC'},{firstDayOfWeek:0},{startDate:'2026-12-13'},{endDateInclusive:'2026-12-21'}
  ];
  for(const change of cases){
    const f=fixture();Object.assign(f.snapshot,change);
    assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,()=>now),{status:'unavailable',reason:'source_invalid'});
  }
});
test('partial, duplicate, overlapping, open-shift and out-of-week data never supply a partial numeric total',async()=>{
  const changes:[(s:PersonalHoursSnapshot)=>void,string][]=[
    [s=>{s.coverage='partial' as 'complete';},'source_partial'],
    [s=>{s.days.pop();},'source_partial'],
    [s=>{s.days[1].date=s.days[0].date;},'source_invalid'],
    [s=>{s.days[0].date='2026-12-13';},'source_invalid'],
    [s=>{s.days[0].overlapDetected=true;},'overlapping_records'],
    [s=>{s.days[6].openShift=true;},'open_shift'],
    [s=>{s.days[0].workedSeconds=-1;},'source_invalid'],
    [s=>{s.days[0].workedSeconds=1.5;},'source_invalid'],
    [s=>{s.days[0].breakSeconds=NaN;},'source_invalid']
  ];
  for(const [change,reason] of changes){
    const f=fixture();change(f.snapshot);
    const result=await readPersonalWeeklyHours(principal,f.source,()=>now);
    assert.deepEqual(result,{status:'unavailable',reason});
    assert.doesNotMatch(personalHoursReply(result,'en'),/\d+ h/);
    assert.doesNotMatch(JSON.stringify(result),/workedSeconds|personId/);
  }
});
test('stale, malformed or future source timestamps fail without replacing them with query time',async()=>{
  for(const stamp of ['2026-12-20T17:24:59.999Z','2026-12-20T17:30:00.001Z','2026-02-30T17:30:00.000Z','not-a-date']){
    const f=fixture();f.snapshot.sourceAsOf=stamp;
    assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,()=>now),{status:'unavailable',reason:'source_invalid'});
  }
});
test('future-date totals and excessive daily totals remain unavailable',async()=>{
  const at=new Date('2026-12-21T05:00:00.000Z');
  for(const change of [
    (s:PersonalHoursSnapshot)=>{s.days[1].workedSeconds=1;},
    (s:PersonalHoursSnapshot)=>{s.days[1].breakSeconds=1;},
    (s:PersonalHoursSnapshot)=>{s.days[1].openShift=true;},
    (s:PersonalHoursSnapshot)=>{s.days[0].workedSeconds=175*3600;}
  ]){
    const f=fixture(at);change(f.snapshot);
    assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,()=>at),{status:'unavailable',reason:'source_invalid'});
  }
});
test('expiry is checked after authorization and source latency, with bounded elapsed time and an unchanged requested week',async()=>{
  const clock=(times:number[])=>{let index=0;return ()=>new Date(times[Math.min(index++,times.length-1)]);};
  const t=now.getTime();
  const f=fixture();f.proof.expiresAt=new Date(t+1000).toISOString();
  assert.deepEqual(await readPersonalWeeklyHours(principal,f.source,clock([t,t+1001])),
    {status:'unavailable',reason:'personal_access_required'});
  assert.equal(f.counts().reads,0);
  const g=fixture();g.proof.expiresAt=new Date(t+1000).toISOString();
  assert.deepEqual(await readPersonalWeeklyHours(principal,g.source,clock([t,t,t+1001])),
    {status:'unavailable',reason:'source_unavailable'});
  const h=fixture();
  assert.deepEqual(await readPersonalWeeklyHours(principal,h.source,clock([t,t,t+45_001])),
    {status:'unavailable',reason:'source_unavailable'});
  const boundary=new Date('2026-12-21T04:59:50.000Z'),b=fixture(boundary);
  assert.deepEqual(await readPersonalWeeklyHours(principal,b.source,clock([+boundary,+boundary,+boundary+11_000])),
    {status:'unavailable',reason:'source_unavailable'});
});
test('source freshness uses receipt time and accepts a new snapshot made during the read',async()=>{
  let index=0;const t=now.getTime(),f=fixture();
  f.snapshot.sourceAsOf=new Date(t+1000).toISOString();
  const result=await readPersonalWeeklyHours(principal,f.source,()=>new Date([t,t,t+2000][index++]));
  assert.equal(result.status,'available');
  if(result.status==='available'){assert.equal(result.sourceAsOf,f.snapshot.sourceAsOf);assert.equal(result.week.asOf,now.toISOString());}
  const g=fixture();g.snapshot.sourceAsOf=new Date(t-295_000).toISOString();index=0;
  assert.deepEqual(await readPersonalWeeklyHours(principal,g.source,()=>new Date([t,t,t+10_000][index++])),
    {status:'unavailable',reason:'source_invalid'});
  const monday=new Date('2026-12-21T05:00:01.000Z'),b=fixture(monday);
  b.snapshot.sourceAsOf='2026-12-21T04:59:59.000Z';
  assert.deepEqual(await readPersonalWeeklyHours(principal,b.source,()=>monday),{status:'unavailable',reason:'source_invalid'});
});
test('Sunday/Monday week transitions and DST use configured calendar labels and native day assignment',async()=>{
  for(const [stamp,first,start,hours] of [
    ['2026-12-21T04:59:59.000Z',1,'2026-12-14',40],
    ['2026-12-21T05:00:00.000Z',1,'2026-12-21',8],
    ['2026-12-20T05:00:00.000Z',0,'2026-12-20',8],
    ['2026-03-08T07:30:00.000Z',1,'2026-03-02',40],
    ['2026-11-01T06:30:00.000Z',1,'2026-10-26',40]
  ] as const){
    const at=new Date(stamp),f=fixture(at,first);
    const result=await readPersonalWeeklyHours(principal,f.source,()=>at);
    assert.equal(result.status,'available');
    if(result.status==='available'){assert.equal(result.week.startDate,start);assert.equal(result.workedSeconds,hours*3600);}
  }
});
test('source exceptions expose no names, provider payload, private IDs or credentials',async()=>{
  const f=fixture();
  for(const source of [
    {...f.source,async authorize(){throw Error('synthetic-private-secret');}},
    {...f.source,async readWeek(){throw Error('synthetic-private-person');}}
  ]){
    const result=await readPersonalWeeklyHours(principal,source,()=>now);
    assert.deepEqual(result,{status:'unavailable',reason:'source_unavailable'});
    assert.doesNotMatch(personalHoursReply(result,'en'),/synthetic-private/);
  }
});
test('bounded personal current-week intent accepts English/Spanish without capturing other people, periods or actions',()=>{
  for(const message of [
    'How many hours have I worked this week on Jibble?',
    'How many hours have I worked on Jibble this week?',
    'What are my hours this week?','Show my hours for this week on Jibble.',
    '¿Cuántas horas he trabajado esta semana en Jibble?','Cuantas horas trabaje esta semana'
  ])assert.equal(personalWeeklyHoursIntent(message),true,message);
  for(const message of [
    'How many hours has Alec worked this week?','How many hours have I worked last week?',
    'How many hours have I worked this week and print my label?',
    'Delete my hours this week','What are my payroll hours this week?',
    'Quote: how many hours have I worked this week?','How many orders today?',
    'How many hours have I worked this week?\nPrint a label'
  ])assert.equal(personalWeeklyHoursIntent(message),false,message);
});
