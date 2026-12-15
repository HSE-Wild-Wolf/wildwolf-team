export type JibbleWeekday=0|1|2|3|4|5|6;
export type JibbleWeekSettings={
  firstDayOfWeek:JibbleWeekday;
  effectiveTimesheetTimeZone:string;
  settingsVerified:true;
};
export type JibbleCalendarWeek={
  startDate:string;
  endDateInclusive:string;
  dates7:string[];
  timezone:string;
  firstDayOfWeek:JibbleWeekday;
  asOf:string;
};

function calendarDate(value:string):Date{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new TypeError('A complete calendar date is required');
  const date=new Date(value+'T00:00:00.000Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)throw new RangeError('Invalid calendar date');
  return date;
}

// UTC is only a neutral representation of Gregorian date labels here. These
// are not elapsed 24-hour shifts in the member's timezone.
export function shiftCalendarDate(value:string,days:number):string{
  if(!Number.isSafeInteger(days))throw new TypeError('A whole calendar-day shift is required');
  const date=calendarDate(value);
  date.setUTCDate(date.getUTCDate()+days);
  if(!Number.isFinite(date.getTime()))throw new RangeError('Calendar date is out of range');
  const shifted=date.toISOString().split('T')[0];
  if(!/^\d{4}-\d{2}-\d{2}$/.test(shifted))throw new RangeError('Calendar date is out of range');
  return shifted;
}

// This establishes a configured calendar week only. Jibble provider endDate
// inclusivity, native worked/payroll metric meaning, split-time assignment and
// open-clock accumulation must be verified separately before a private answer.
// Raw completed punch durations must never be relabeled as payroll hours.
export function currentJibbleWeek(now:Date,settings:JibbleWeekSettings):JibbleCalendarWeek{
  if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw new TypeError('A valid as-of instant is required');
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||
    Object.keys(settings).length!==3||
    !['firstDayOfWeek','effectiveTimesheetTimeZone','settingsVerified'].every(key=>Object.hasOwn(settings,key))||
    settings.settingsVerified!==true||
    !Number.isInteger(settings.firstDayOfWeek)||settings.firstDayOfWeek<0||settings.firstDayOfWeek>6)
    throw new TypeError('Explicit verified Jibble calendar settings are required');
  const timezone=settings.effectiveTimesheetTimeZone;
  // Accept IANA names/aliases (including UTC), never a guessed numeric offset.
  if(typeof timezone!=='string'||!timezone||timezone!==timezone.trim()||
    !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone))
    throw new TypeError('A valid effective IANA timesheet timezone is required');
  let formatter:Intl.DateTimeFormat;
  try{
    formatter=new Intl.DateTimeFormat('en-US',{timeZone:timezone,calendar:'gregory',numberingSystem:'latn',
      year:'numeric',month:'2-digit',day:'2-digit',era:'short'});
  }catch{throw new RangeError('A valid effective IANA timesheet timezone is required');}
  const parts=formatter.formatToParts(now);
  const part=(kind:Intl.DateTimeFormatPartTypes)=>parts.find(value=>value.type===kind)?.value;
  const year=part('year'),month=part('month'),day=part('day');
  if(part('era')!=='AD'||!year||!month||!day||Number(year)<1||Number(year)>9999)
    throw new RangeError('Gregorian calendar date is out of range');
  const localDate=year.padStart(4,'0')+'-'+month+'-'+day;
  const weekday=calendarDate(localDate).getUTCDay();
  const startDate=shiftCalendarDate(localDate,-((weekday-settings.firstDayOfWeek+7)%7));
  const dates7=Array.from({length:7},(_,index)=>shiftCalendarDate(startDate,index));
  if(dates7.length!==7||new Set(dates7).size!==7)throw new RangeError('Calendar week coverage is invalid');
  return {startDate,endDateInclusive:dates7[6],dates7,timezone,firstDayOfWeek:settings.firstDayOfWeek,asOf:now.toISOString()};
}
