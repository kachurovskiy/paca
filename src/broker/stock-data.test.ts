import { describe,expect,it,vi } from 'vitest';
import { StockDataApi } from './stock-data';

const signal=()=>new AbortController().signal;
const bar={t:'2026-09-17T14:00:00Z',o:100,h:102,l:99,c:101,v:1000};
describe('explorer market data adapter',()=>{
  it('filters the catalog to active tradable listed US equities, deduplicating symbols',async()=>{
    const asset={symbol:'AAA',class:'us_equity',status:'active',tradable:true,exchange:'NASDAQ',name:'Alpha'};
    const request=vi.fn().mockResolvedValue([asset,asset,{...asset,symbol:'BBB',exchange:'NYSE'},
      {...asset,symbol:'OTCX',exchange:'OTC'},{...asset,symbol:'OLD',status:'inactive'},
      {...asset,symbol:'BTC/USD',class:'crypto'},{...asset,symbol:'NO',tradable:false},{...asset,symbol:'bad?'}]);
    expect(await new StockDataApi(request,0).assets(signal())).toEqual([{symbol:'AAA',name:'Alpha'},{symbol:'BBB',name:'Alpha'}]);
    expect(request).toHaveBeenCalledWith('/v2/assets?asset_class=us_equity&status=active',{data:false,signal:expect.any(AbortSignal)});
  });
  it('requests consolidated volume and validates quotes and daily bars without inventing missing data',async()=>{
    const request=vi.fn().mockResolvedValue({AAA:{latestTrade:{p:101,t:bar.t},latestQuote:{bp:100.9,ap:101.1,t:bar.t},dailyBar:bar,prevDailyBar:{...bar,v:-1}},
      BAD:{latestTrade:{p:'100',t:'invalid'},latestQuote:{bp:0,ap:NaN},dailyBar:{...bar,l:105}}});
    const result=await new StockDataApi(request,0).snapshots(['AAA','BAD','MISSING'],signal());
    expect(result.AAA).toMatchObject({price:101,priceAt:Date.parse(bar.t),bid:100.9,ask:101.1,daily:bar});
    expect(result.AAA.previous).toBeUndefined();expect(result.MISSING).toBeUndefined();
    expect(result.BAD).toMatchObject({price:null,priceAt:null,bid:null,ask:null,daily:undefined});
    expect(new URL(request.mock.calls[0][0],'https://test').searchParams.get('feed')).toBe('sip');
  });
  it.each([100.5,undefined,null,0,-1,NaN,Infinity,'100.5'])('retains only valid session VWAP (%s)',async vw=>{
    const request=vi.fn().mockResolvedValue({AAA:{dailyBar:{...bar,vw},prevDailyBar:{...bar,t:'2026-09-16T04:00:00Z',vw:99.5}}});
    const result=await new StockDataApi(request,0).snapshots(['AAA'],signal());
    expect(result.AAA.daily).toEqual(vw===100.5?{...bar,vw}:bar);
    expect(result.AAA.previous?.vw).toBe(99.5);
  });
  it('follows short multi-symbol pages, merges corrections and sorts complete split-adjusted history',async()=>{
    const later={...bar,t:'2026-09-17T15:00:00Z'},corrected={...bar,c:100.5};
    const request=vi.fn().mockResolvedValueOnce({bars:{AAA:[later,bar]},next_page_token:'next'})
      .mockResolvedValueOnce({bars:{AAA:[corrected],BBB:[bar,{...bar,t:'2027-01-01T14:00:00Z'}]},next_page_token:null});
    const result=await new StockDataApi(request,0).bars(['AAA','BBB'],'1Hour','2026-09-17T13:00:00Z','2026-09-17T20:00:00Z',signal());
    expect(result).toEqual({AAA:[corrected,later],BBB:[bar]});
    const query=new URL(request.mock.calls[1][0],'https://test').searchParams;
    expect(Object.fromEntries(query)).toMatchObject({page_token:'next',feed:'sip',adjustment:'split',sort:'asc',limit:'10000',symbols:'AAA,BBB'});
  });
  it('rejects repeated pagination and malformed responses instead of returning partial histories',async()=>{
    const request=vi.fn().mockResolvedValue({bars:{AAA:[bar]},next_page_token:'loop'});
    await expect(new StockDataApi(request,0).bars(['AAA'],'1Day','2026-01-01','2026-12-01',signal())).rejects.toThrow('pagination');
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValue({bars:[]});
    await expect(new StockDataApi(request,0).bars(['AAA'],'1Hour','2026-01-01','2026-12-01',signal())).rejects.toThrow('unavailable');
  });
  it('converts an early market close and respects cancellation before requests',async()=>{
    const request=vi.fn().mockResolvedValue([{date:'2026-11-27',open:'09:30',close:'13:00'}]);
    const api=new StockDataApi(request,0);
    expect(await api.calendar('2026-11-27','2026-11-27',signal())).toEqual([{date:'2026-11-27',open:Date.parse('2026-11-27T14:30:00Z'),close:Date.parse('2026-11-27T18:00:00Z')}]);
    const controller=new AbortController();controller.abort();
    await expect(api.assets(controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValue([{date:'2026-11-27',open:'09:30',close:'08:00'}]);
    await expect(api.calendar('2026-11-27','2026-11-27',signal())).rejects.toThrow('Invalid market session');
  });
  it('retains the calendar extended boundaries on shortened days and rejects invalid ones',async()=>{
    const day={date:'2026-12-24',open:'09:30',close:'13:00',session_open:'0400',session_close:'1700'};
    const request=vi.fn().mockResolvedValue([day]),api=new StockDataApi(request,0);
    expect(await api.calendar(day.date,day.date,signal())).toEqual([{date:day.date,open:Date.parse('2026-12-24T14:30:00Z'),close:Date.parse('2026-12-24T18:00:00Z'),extendedOpen:Date.parse('2026-12-24T09:00:00Z'),extendedClose:Date.parse('2026-12-24T22:00:00Z')}]);
    for(const patch of [{session_open:'1000'},{session_close:'1200'},{session_close:'2500'},{session_open:400},{session_close:'bad'}]){
      request.mockResolvedValue([{...day,...patch}]);
      await expect(api.calendar(day.date,day.date,signal())).rejects.toThrow();
    }
  });
});
