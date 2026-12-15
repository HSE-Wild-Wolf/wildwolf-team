import test from 'node:test';
import assert from 'node:assert/strict';
import {currentJibbleWeek,shiftCalendarDate,type JibbleWeekSettings,type JibbleWeekday} from '../lib/jibble-calendar-week';
const settings=(firstDayOfWeek:JibbleWeekday=1,effectiveTimesheetTimeZone='America/New_York'):JibbleWeekSettings=>({
  firstDayOfWeek,effectiveTimesheetTimeZone,settingsVerified:true,
});
function check(now:string,firstDay:JibbleWeekday,zone:string,start:string,end:string){
  const instant=new Date(now),before=instant.toISOString(),s=settings(firstDay,zone),original={...s};
  const week=currentJibbleWeek(instant,s);
  assert.equal(week.startDate,start);assert.equal(week.endDateInclusive,end);
  assert.equal(week.dates7.length,7);assert.equal(new Set(week.dates7).size,7);
  assert.deepEqual(week.dates7,Array.from({length:7},(_,i)=>shiftCalendarDate(start,i)));
  assert.equal(week.timezone,zone);assert.equal(week.firstDayOfWeek,firstDay);assert.equal(week.asOf,before);
  assert.equal(instant.toISOString(),before);assert.deepEqual(s,original);
  assert.equal((week as any).providerEndDate,undefined);assert.equal((week as any).hours,undefined);
  return week;
}
test('calendar week contains seven unique dates with explicit settings and preserves as-of/source timezone',()=>{
  const got=check('2026-12-15T17:23:45.678Z',1,'America/New_York','2026-12-14','2026-12-20');
  assert.deepEqual(got.dates7,['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20']);
});
test('all seven configured start weekdays use JS Sunday zero without a Monday default',()=>{
  const starts=['2026-12-13','2026-12-14','2026-12-15','2026-12-09','2026-12-10','2026-12-11','2026-12-12'];
  for(let day=0;day<7;day++)check('2026-12-15T17:00:00Z',day as JibbleWeekday,'America/New_York',starts[day],shiftCalendarDate(starts[day],6));
  check('2026-12-13T17:00:00Z',0,'America/New_York','2026-12-13','2026-12-19');
});
test('near UTC/local midnight and week boundary uses the effective member calendar date',()=>{
  check('2026-12-14T04:59:59.999Z',1,'America/New_York','2026-12-07','2026-12-13');
  check('2026-12-14T05:00:00.000Z',1,'America/New_York','2026-12-14','2026-12-20');
  check('2026-12-13T14:59:59.999Z',1,'Asia/Tokyo','2026-12-07','2026-12-13');
  check('2026-12-13T15:00:00.000Z',1,'Asia/Tokyo','2026-12-14','2026-12-20');
});
test('spring DST jump and fall repeated hour preserve calendar dates rather than elapsed-hour windows',()=>{
  for(const instant of ['2026-03-08T06:59:59Z','2026-03-08T07:00:00Z']){
    check(instant,0,'America/New_York','2026-03-08','2026-03-14');
  }
  for(const instant of ['2026-11-01T05:59:59Z','2026-11-01T06:00:00Z']){
    check(instant,0,'America/New_York','2026-11-01','2026-11-07');
  }
  // These configured Sunday-to-Sunday weeks span 167/169 actual hours.
  assert.equal((Date.parse('2026-03-15T04:00:00Z')-Date.parse('2026-03-08T05:00:00Z'))/3600000,167);
  assert.equal((Date.parse('2026-11-08T05:00:00Z')-Date.parse('2026-11-01T04:00:00Z'))/3600000,169);
});
test('calendar arithmetic crosses year and leap-day boundaries exactly',()=>{
  check('2027-01-01T12:00:00Z',1,'UTC','2026-12-28','2027-01-03');
  check('2027-01-01T12:00:00Z',0,'UTC','2026-12-27','2027-01-02');
  check('2024-02-29T12:00:00Z',1,'UTC','2024-02-26','2024-03-03');
  assert.equal(shiftCalendarDate('2024-02-28',1),'2024-02-29');
  assert.equal(shiftCalendarDate('2024-02-28',2),'2024-03-01');
  assert.equal(shiftCalendarDate('2027-01-01',-1),'2026-12-31');
});
test('same instant can belong to different weeks in different verified timesheet timezones',()=>{
  const now='2026-12-14T00:30:00Z';
  check(now,1,'America/Los_Angeles','2026-12-07','2026-12-13');
  check(now,1,'Europe/London','2026-12-14','2026-12-20');
  check(now,1,'Pacific/Kiritimati','2026-12-14','2026-12-20');
});
test('invalid as-of dates, absent/unverified/incomplete settings and invalid weekdays fail without defaults',()=>{
  for(const now of [new Date('invalid'),null,undefined,'2026-12-15T12:00:00Z',{}]){
    assert.throws(()=>currentJibbleWeek(now as Date,settings()));
  }
  for(const invalid of [
    undefined,null,{},[],{firstDayOfWeek:1,effectiveTimesheetTimeZone:'UTC'},
    {...settings(),settingsVerified:false},{...settings(),settingsVerified:'true'},
    {...settings(),firstDayOfWeek:undefined},{...settings(),firstDayOfWeek:'1'},
    {...settings(),firstDayOfWeek:-1},{...settings(),firstDayOfWeek:7},
    {...settings(),firstDayOfWeek:1.5},{...settings(),firstDayOfWeek:NaN},
    {...settings(),extra:'unverified default'},
  ])assert.throws(()=>currentJibbleWeek(new Date('2026-12-15T12:00:00Z'),invalid as JibbleWeekSettings));
});
test('effective IANA timezone is required; numeric offsets, unknown names and padded values are rejected',()=>{
  for(const zone of [undefined,null,'',' America/New_York','America/New_York ','Mars/Olympus','+05:00','GMT+5','UTC+01:00','America/New_York\n',123]){
    assert.throws(()=>currentJibbleWeek(new Date('2026-12-15T12:00:00Z'),{...settings(),effectiveTimesheetTimeZone:zone} as JibbleWeekSettings));
  }
});
test('date-shift helper rejects nonexistent/incomplete dates and nonwhole shifts',()=>{
  for(const date of ['2026-02-29','2026-02-30','2026-13-01','2026-00-01','2026-12-00','2026-1-01','2026-12-15T00:00:00Z','']){
    assert.throws(()=>shiftCalendarDate(date,1));
  }
  for(const days of [NaN,Infinity,0.5,'1',undefined])assert.throws(()=>shiftCalendarDate('2026-12-15',days as number));
});
