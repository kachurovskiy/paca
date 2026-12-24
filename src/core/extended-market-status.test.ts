import { describe,expect,it } from 'vitest';
import { extendedMarketStatus } from './market-status';
import { calendarTimeToUtc as at } from './exchange-session';
import type { MarketSession } from './types';

const session=(date:string,close='16:00',extendedClose='20:00'):MarketSession=>({date,open:at(date,'09:30'),close:at(date,close),extendedOpen:at(date,'04:00'),extendedClose:at(date,extendedClose)});
const days=[session('2026-12-24','13:00','17:00'),session('2026-12-28'),session('2026-12-29')];
describe('extended market status',()=>{
  it.each([
    ['2026-12-24','03:00','Overnight open','Closes in 1h 00m','2026-12-24','04:00'],
    ['2026-12-24','04:00','Pre-market open','Closes in 5h 30m','2026-12-24','09:30'],
    ['2026-12-24','09:30','Extended hours closed','Opens in 3h 30m','2026-12-24','13:00'],
    ['2026-12-24','13:00','After-hours open','Closes in 4h 00m','2026-12-24','17:00'],
    ['2026-12-24','13:57','After-hours open','Closes in 3h 03m','2026-12-24','17:00'],
    ['2026-12-24','17:00','Extended hours closed','Opens in 3d 3h 00m','2026-12-27','20:00'],
    ['2026-12-24','21:00','Extended hours closed','Opens in 2d 23h 00m','2026-12-27','20:00'],
    ['2026-12-25','10:00','Extended hours closed','Opens in 2d 10h 00m','2026-12-27','20:00'],
    ['2026-12-27','19:59','Extended hours closed','Opens in 1m','2026-12-27','20:00'],
    ['2026-12-27','20:00','Overnight open','Closes in 8h 00m','2026-12-28','04:00'],
    ['2026-12-28','16:00','After-hours open','Closes in 4h 00m','2026-12-28','20:00'],
    ['2026-12-28','20:00','Overnight open','Closes in 8h 00m','2026-12-29','04:00'],
  ])('%s %s ET: %s (%s)',(date,time,status,countdown,eventDate,eventTime)=>{
    expect(extendedMarketStatus(days,at(date,time))).toEqual({status,isOpen:status.endsWith(' open'),countdown,eventTime:new Date(at(eventDate,eventTime)).toISOString()});
  });
  it('counts elapsed hours across the weekend daylight-saving change',()=>{
    const status=extendedMarketStatus([session('2026-10-30'),session('2026-11-02')],at('2026-10-30','20:00'));
    expect(status).toMatchObject({status:'Extended hours closed',countdown:'Opens in 2d 1h 00m',eventTime:'2026-11-02T01:00:00.000Z'});
  });
  it('does not claim a session is open without known extended boundaries or beyond calendar coverage',()=>{
    for(const sessions of [null,[],[{...days[0],extendedClose:undefined}],[{...days[0],extendedOpen:NaN}]])
      expect(extendedMarketStatus(sessions,at('2026-12-24','14:00'))).toMatchObject({status:'Extended hours unavailable',isOpen:false,eventTime:null});
    expect(extendedMarketStatus(days,at('2027-01-02','14:00')).status).toBe('Extended hours unavailable');
    for(const now of [NaN,Infinity,Number.MAX_VALUE])expect(extendedMarketStatus(days,now).status).toBe('Extended hours unavailable');
  });
});
