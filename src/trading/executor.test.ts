import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountReads, BrokerMutations } from '../broker/capabilities';
import { BrokerWriteError } from '../broker/capabilities';
import type { Account, Order, Position } from '../core/types';
import { AccountOwnership } from './ownership';
import { Trading } from './executor';
import { recordKey, type ExecutionStorage, type ManualCommand } from './records';
import type { ManualOrder } from './manual-order';
import type { ExecutionMarket } from './market';
import { capitalAvailable } from './capital';

const NOW=Date.parse('2026-09-17T15:00:00Z');
const active:Trading[]=[];afterEach(async()=>{await Promise.all(active.splice(0).map(t=>t.dispose()));});
async function setup(environment:'paper'|'live'='paper',assertAccess:()=>void=()=>{}){
  const account:Account={id:'test-account',equity:10000,lastEquity:10000,cash:10000,buyingPower:10000,portfolioValue:10000,daytradeCount:0,tradingBlocked:false,shortingEnabled:true,createdAt:null};
  let positions:Position[]=[],orders:Order[]=[],now=NOW,price=100;const saved=new Map<string,ManualCommand>();
  const storage:ExecutionStorage={getManualCommands:async()=>[...saved.values()],saveManualIntent:async c=>{saved.set(c.id,structuredClone(c));}};
  const reads:AccountReads={getAccount:vi.fn(async()=>({...account})),getAsset:vi.fn(async symbol=>({symbol,tradable:true,shortable:true,easyToBorrow:true,overnightTradable:true})),
    getPositions:async()=>structuredClone(positions),getOrders:async()=>structuredClone(orders),getOrder:async id=>orders.find(o=>o.id===id)!,
    getOrderByClientOrderId:async id=>orders.find(o=>o.clientOrderId===id)??null,getTradeActivities:async()=>({activities:[],nextPageToken:null}),
    getClock:async()=>({isOpen:now>=Date.parse('2026-09-17T13:30:00Z')&&now<Date.parse('2026-09-17T20:00:00Z'),timestamp:new Date(now).toISOString(),nextOpen:'2026-09-18T13:30:00Z',nextClose:'2026-09-17T20:00:00Z'})};
  const writes:BrokerMutations={submitOrder:vi.fn(async request=>{
    expect([...saved.values()].some(c=>c.status==='pending'&&c.action.kind==='submit'&&c.action.request.clientOrderId===request.clientOrderId)).toBe(true);
    const o:Order={...request,id:`order-${orders.length}`,qty:request.qty,filledQty:0,status:'new',submittedAt:new Date(now).toISOString()};
    if(request.stopLoss){o.orderClass='oto';o.legs=[{id:`${o.id}-stop`,parentOrderId:o.id,symbol:o.symbol,side:o.side==='buy'?'sell':'buy',type:'stop',qty:o.qty,filledQty:0,status:'held',submittedAt:o.submittedAt,stopPrice:request.stopLoss.stopPrice,timeInForce:request.timeInForce}];}
    orders.push(o);return o;
  }),cancelOrder:vi.fn(async id=>{orders=orders.map(o=>o.id===id?{...o,status:'canceled'}:o);})};
  const locks={request:(_name:string,_opts:LockOptions,work:(lock:Lock)=>Promise<void>)=>work({name:'test',mode:'exclusive'} as Lock)} as LockManager;
  const owner=await AccountOwnership.acquire({broker:'alpaca',accountId:'test-account',environment},locks);
  const market:ExecutionMarket={ready:()=>true,lastTrade:()=>null,quote:(symbol:string)=>({symbol,price,bid:price-.01,ask:price+.01,quoteAt:now,tradeAt:now,receivedAt:now,feed:'sip'})};
  const trading=new Trading(owner,reads,writes,market,storage,()=>now,assertAccess);active.push(trading);await trading.initialize();
  const draft:ManualOrder={symbol:'SPY',side:'sell',intent:'open_short',type:'market',quantity:10,timeInForce:'day',extendedHours:false};
  return {trading,reads,writes,market,storage,saved,account,draft,orders,positions:(value:Position[])=>{positions=value;},time:(value:number)=>{now=value;},price:(value:number)=>{price=value;}};
}
describe('manual order price requirements',()=>{
  const limit:ManualOrder={symbol:'GIS',side:'buy',intent:'open_long',type:'limit',quantity:200,limitPrice:30.5,timeInForce:'day',extendedHours:true};
  for(const time of ['2026-09-17T10:00:00Z','2026-09-17T15:00:00Z','2026-09-17T22:00:00Z','2026-09-18T02:00:00Z']){
    it.each(['missing','stale'])('submits 200 GIS at 30.50 with a %s quote at '+time,async state=>{
      const h=await setup(),now=Date.parse(time),old=now-300_000;h.time(now);
      h.market.quote=()=>state==='missing'?null:{symbol:'GIS',price:31,bid:30.9,ask:31.1,tradeAt:old,quoteAt:old,receivedAt:old,feed:time.includes('T02:')?'boats':'sip'};
      const result=await h.trading.submitManual('gis-limit',limit);
      expect(result.status).toBe('acknowledged');expect(result.commitmentCents).toBe(610000);
      expect(h.writes.submitOrder).toHaveBeenCalledExactlyOnceWith({symbol:'GIS',side:'buy',qty:200,type:'limit',limitPrice:30.5,timeInForce:'day',extendedHours:true,clientOrderId:'paca-gis-limit'});
    });
  }
  it.each(['invalid price','insufficient capital','ineligible overnight asset','blocked account','live not armed'])('still rejects a limit with %s and no quote',async scenario=>{
    const h=await setup(scenario==='live not armed'?'live':'paper'),draft={...limit};h.market.quote=()=>null;
    let reason='';
    if(scenario==='invalid price'){draft.limitPrice=30.505;reason='increments';}
    if(scenario==='insufficient capital'){h.account.buyingPower=6000;h.account.cash=6000;reason='capital';}
    if(scenario==='ineligible overnight asset'){h.time(Date.parse('2026-09-18T02:00:00Z'));vi.mocked(h.reads.getAsset).mockResolvedValue({symbol:'GIS',tradable:true,shortable:true,easyToBorrow:true,overnightTradable:false});reason='not eligible';}
    if(scenario==='blocked account'){h.account.tradingBlocked=true;reason='current account';}
    if(scenario==='live not armed')reason='Enable live';
    await expect(h.trading.submitManual('blocked-limit',draft)).rejects.toThrow(reason);
    expect(h.writes.submitOrder).not.toHaveBeenCalled();expect(h.saved.size).toBe(0);
  });
  for(const kind of ['market','stop','protected limit'] as const){
    it(`requires a fresh trade for a ${kind} even with a fresh bid and ask`,async()=>{
      const h=await setup(),quote=h.market.quote('SPY')!;
      h.market.quote=()=>({...quote,tradeAt:NOW-90_001});
      const draft:ManualOrder=kind==='market'?h.draft:kind==='protected limit'?{...h.draft,type:'limit',limitPrice:100,stopLossPrice:102}
        :{...h.draft,intent:'close',type:'stop',stopPrice:98};
      if(kind==='stop')h.positions([{symbol:'SPY',side:'long',qty:10,avgEntryPrice:100,currentPrice:100,marketValue:1000,unrealizedPl:0,unrealizedPlpc:0}]);
      await expect(h.trading.submitManual('stale-price',draft)).rejects.toThrow('fresh market price');
      expect(h.writes.submitOrder).not.toHaveBeenCalled();expect(h.saved.size).toBe(0);
    });
  }
  it('rechecks stop price freshness after saving the intent',async()=>{
    const h=await setup(),quote=h.market.quote('SPY')!,save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending')h.market.quote=()=>({...quote,tradeAt:NOW-90_001});};
    const result=await h.trading.submitManual('stale-stop',{...h.draft,type:'limit',limitPrice:100,stopLossPrice:102});
    expect(result).toMatchObject({status:'not_sent',commitmentCents:0,error:'A fresh market price is required.'});
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
});

describe('broker-held orders outside regular hours',()=>{
  const holding:Position={symbol:'SPY',side:'long',qty:10,avgEntryPrice:100,currentPrice:100,marketValue:1000,unrealizedPl:0,unrealizedPlpc:0};
  const closed=async(time:string)=>{
    const h=await setup(),now=Date.parse(time),quote=h.market.quote('SPY')!;
    h.time(now);h.market.ready=()=>false;
    h.market.quote=()=>({...quote,tradeAt:Date.parse('2026-09-16T19:55Z'),receivedAt:Date.parse('2026-09-16T19:55Z')});
    h.reads.getClock=async()=>({isOpen:false,timestamp:time,nextOpen:new Date(now+3*86400000).toISOString(),nextClose:new Date(now+3*86400000+23400000).toISOString()});
    const submit=h.writes.submitOrder;
    h.writes.submitOrder=vi.fn(async request=>{const order=await submit(request);order.status='accepted';return order;});
    return h;
  };
  for(const time of ['2026-09-17T10:00:00Z','2026-09-17T22:00:00Z','2026-09-19T13:00:00Z','2026-12-25T15:00:00Z']){
    it.each(['market','limit','attached stop','position stop'] as const)('sends a %s to Alpaca exactly once with an old quote at '+time,async kind=>{
      const h=await closed(time);
      const draft:ManualOrder=kind==='position stop'?{...h.draft,intent:'close',type:'stop',side:'sell',stopPrice:95,timeInForce:'gtc'}
        :kind==='attached stop'?{...h.draft,stopLossPrice:105}
        :{...h.draft,type:kind,limitPrice:kind==='limit'?100:undefined};
      if(kind==='position stop')h.positions([holding]);
      const result=await h.trading.submitManual('queued',draft);
      expect(result).toMatchObject({status:'acknowledged',order:{status:'accepted'}});
      await h.trading.submitManual('queued',draft);await h.trading.initialize();await h.trading.reconcile();
      expect(h.writes.submitOrder).toHaveBeenCalledOnce();
      expect(h.trading.model.manual[0].order?.status).toBe('accepted');
      if(kind==='attached stop')expect(result.order?.legs?.[0]).toMatchObject({type:'stop',stopPrice:105,status:'held'});
    });
  }
  it('uses the broker position mark for a stop or close when no trade is available',async()=>{
    for(const type of ['stop','market'] as const){
      const h=await closed('2026-09-19T13:00:00Z');h.positions([holding]);h.market.quote=()=>null;
      expect(await h.trading.submitManual(type,{...h.draft,intent:'close',closeAll:true,type,stopPrice:95})).toMatchObject({status:'acknowledged'});
    }
  });
  it('uses REST snapshots when opened outside regular hours without receiving streaming trades',async()=>{
    const h=await closed('2026-09-19T13:00:00Z');h.market.quote=()=>null;
    h.market.lastTrade=()=>({price:100,timestamp:'2026-09-18T19:55:00Z'});
    expect(await h.trading.submitManual('snapshot',{...h.draft,stopLossPrice:105})).toMatchObject({status:'acknowledged'});
    const live=await setup();live.market.quote=()=>null;live.market.lastTrade=()=>({price:100,timestamp:new Date(NOW).toISOString()});
    await expect(live.trading.submitManual('snapshot-live',live.draft)).rejects.toThrow('price');
    expect(live.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('uses a newer snapshot for off-hours stop validation without trusting future timestamps',async()=>{
    const h=await closed('2026-09-19T13:00:00Z');h.positions([holding]);
    h.market.lastTrade=()=>({price:90,timestamp:'2026-09-18T19:55:00Z'});
    await expect(h.trading.submitManual('crossed',{...h.draft,intent:'close',type:'stop',stopPrice:95})).rejects.toThrow('below');
    h.market.lastTrade=()=>({price:90,timestamp:'2026-09-21T19:55:00Z'});
    expect(await h.trading.submitManual('future',{...h.draft,intent:'close',type:'stop',stopPrice:95})).toMatchObject({status:'acknowledged'});
  });
  it('accepts explicit extended limits without a quote or a streaming connection over the weekend',async()=>{
    const h=await closed('2026-09-19T13:00:00Z');h.market.quote=()=>null;
    expect(await h.trading.submitManual('limit',{...h.draft,type:'limit',limitPrice:100,extendedHours:true})).toMatchObject({status:'acknowledged'});
  });
  it('keeps invalid stops, unknown prices and unarmed live accounts blocked after the close',async()=>{
    const h=await closed('2026-09-17T22:00:00Z');h.positions([holding]);
    await expect(h.trading.submitManual('bad-stop',{...h.draft,intent:'close',type:'stop',stopPrice:105})).rejects.toThrow('below');
    h.market.quote=()=>null;h.positions([]);
    await expect(h.trading.submitManual('no-price',h.draft)).rejects.toThrow('price');
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
    const live=await setup('live');live.time(Date.parse('2026-09-17T22:00:00Z'));
    await expect(live.trading.submitManual('unarmed',live.draft)).rejects.toThrow('Enable live');
    expect(live.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('submits cancel requests for queued orders and stops while the market and streaming connection are closed',async()=>{
    for(const type of ['market','stop'] as const){
      const h=await closed('2026-09-19T13:00:00Z');if(type==='stop')h.positions([holding]);
      const entry=await h.trading.submitManual('entry',{...h.draft,type,stopPrice:95,...(type==='stop'?{intent:'close' as const}: {})});
      expect(await h.trading.cancelManual('cancel',entry.brokerOrderId!)).toMatchObject({status:'acknowledged'});
      await h.trading.reconcile();expect(h.trading.model.manual.every(command=>command.status==='resolved')).toBe(true);
      expect(h.writes.cancelOrder).toHaveBeenCalledOnce();
    }
  });
  it('does not use a closed clock and stale quote after the opening boundary is crossed during storage',async()=>{
    const h=await closed('2026-09-17T13:29:59Z'),save=h.storage.saveManualIntent;
    h.reads.getClock=async()=>({isOpen:false,timestamp:'2026-09-17T13:29:59Z',nextOpen:'2026-09-17T13:30:00Z',nextClose:'2026-09-17T20:00:00Z'});
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending')h.time(Date.parse('2026-09-17T13:30:00Z'));};
    expect(await h.trading.submitManual('boundary',h.draft)).toMatchObject({status:'not_sent',commitmentCents:0});
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('cancels a confirmed protective stop before submitting an off-hours full close',async()=>{
    const h=await closed('2026-09-19T13:00:00Z');h.positions([holding]);
    await h.trading.submitManual('protect',{...h.draft,intent:'close',type:'stop',stopPrice:95,timeInForce:'gtc'});
    expect(await h.trading.submitManual('close',{...h.draft,intent:'close',closeAll:true})).toMatchObject({status:'acknowledged'});
    expect(h.writes.cancelOrder).toHaveBeenCalledOnce();expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
    expect(vi.mocked(h.writes.cancelOrder).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(h.writes.submitOrder).mock.invocationCallOrder[1]);
  });
  it('preserves uncertainty after an off-hours submission loses its response',async()=>{
    const h=await closed('2026-09-17T22:00:00Z');vi.mocked(h.writes.submitOrder).mockRejectedValue(new BrokerWriteError('Response lost',true));
    expect(await h.trading.submitManual('lost',h.draft)).toMatchObject({status:'uncertain'});
    await expect(h.trading.submitManual('again',h.draft)).rejects.toThrow('uncertain');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
});

describe('manual execution authority',()=>{
  it('fences queued broker writes when the workspace expires during durable storage',async()=>{
    let locked=false;const h=await setup('paper',()=>{if(locked)throw new Error('Workspace locked');});
    const save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending')locked=true;};
    expect((await h.trading.submitManual('expired',h.draft)).status).toBe('not_sent');
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
    await expect(h.trading.submitManual('later',h.draft)).rejects.toThrow('locked');
  });
  it('still journals an in-flight broker acknowledgement after the workspace locks',async()=>{
    let locked=false;const h=await setup('paper',()=>{if(locked)throw new Error('Workspace locked');});
    const send=h.writes.submitOrder;
    h.writes.submitOrder=vi.fn(async request=>{const result=await send(request);locked=true;return result;});
    expect((await h.trading.submitManual('sent',h.draft)).status).toBe('acknowledged');
    expect(h.saved.get('sent')?.brokerOrderId).toBe('order-0');
    await expect(h.trading.cancelManual('cancel','order-0')).rejects.toThrow('locked');
    expect(h.writes.cancelOrder).not.toHaveBeenCalled();
  });
  it('persists before sending a short and deduplicates the same command',async()=>{
    const h=await setup();await Promise.all([h.trading.submitManual('same',h.draft),h.trading.submitManual('same',h.draft)]);
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();expect(h.saved.get('same')?.commitmentCents).toBe(100000);
    await expect(h.trading.submitManual('next',h.draft)).rejects.toThrow('existing order');
  });
  it.each([false,true])('retains a working journal order omitted from broker lists (attached stop: %s) until terminal reconciliation',async protectedOrder=>{
    const h=await setup();
    await h.trading.submitManual('entry',{...h.draft,...(protectedOrder?{stopLossPrice:102}:{})});
    h.reads.getOrders=async()=>[];
    if(protectedOrder){h.orders[0]={...h.orders[0],status:'filled',filledQty:10};await h.trading.reconcile();}
    h.positions([{symbol:'SPY',side:'short',qty:-10,avgEntryPrice:100,currentPrice:100,marketValue:-1000,unrealizedPl:0,unrealizedPlpc:0}]);
    await expect(h.trading.submitManual('duplicate',h.draft)).rejects.toThrow('existing order');
    await expect(h.trading.submitManual('close',{...h.draft,intent:'close',side:'buy',quantity:protectedOrder?5:10})).rejects.toThrow('existing order');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    h.orders[0]={...h.orders[0],status:'canceled',legs:h.orders[0].legs?.map(child=>({...child,status:'canceled'}))};
    await h.trading.reconcile();
    await h.trading.submitManual('allowed',{...h.draft,intent:'close',side:'buy'});
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it('covers a short without an opening capital requirement and never over-closes',async()=>{
    const h=await setup();h.account.buyingPower=0;
    h.positions([{symbol:'SPY',side:'short',qty:-3.5,avgEntryPrice:110,currentPrice:100,marketValue:-350,unrealizedPl:35,unrealizedPlpc:.1}]);
    await expect(h.trading.submitManual('too-many',{...h.draft,intent:'close',side:'buy',quantity:4})).rejects.toThrow('inventory');
    await h.trading.submitManual('cover',{...h.draft,intent:'close',side:'buy',quantity:3.5});
    expect(h.writes.submitOrder).toHaveBeenCalledWith(expect.objectContaining({side:'buy',qty:3.5,timeInForce:'day'}));expect(h.saved.get('cover')?.commitmentCents).toBe(0);
  });
  it('rejects an opposite-direction entry and a symbol that is not borrowable',async()=>{
    const h=await setup();vi.mocked(h.reads.getAsset).mockResolvedValue({symbol:'SPY',tradable:true,shortable:true,easyToBorrow:false,overnightTradable:true});
    await expect(h.trading.submitManual('borrow',h.draft)).rejects.toThrow('easy-to-borrow');expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('requires arming live orders and resets arming on disposal',async()=>{
    const h=await setup('live');await expect(h.trading.submitManual('unarmed',h.draft)).rejects.toThrow('Enable live');
    await h.trading.armLive(true);await h.trading.submitManual('armed',h.draft);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    await h.trading.dispose();await expect(h.trading.submitManual('closed',h.draft)).rejects.toThrow('closed');
  });
  it('keeps unknown writes durable and blocks retries after reconnect',async()=>{
    const h=await setup();vi.mocked(h.writes.submitOrder).mockRejectedValue(new BrokerWriteError('network lost',true));
    expect((await h.trading.submitManual('uncertain',h.draft)).status).toBe('uncertain');
    await h.trading.initialize();await expect(h.trading.submitManual('retry',h.draft)).rejects.toThrow('Reconcile uncertain');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('never sends when the intent cannot be committed',async()=>{
    const h=await setup();h.storage.saveManualIntent=async()=>{throw new Error('disk full');};
    await expect(h.trading.submitManual('storage',h.draft)).rejects.toThrow('disk full');expect(h.writes.submitOrder).not.toHaveBeenCalled();expect(h.trading.model.hold).toContain('storage failed');
  });
  it('a later disarm fences an earlier queued arm and submission',async()=>{
    const h=await setup('live');const arm=h.trading.armLive(true),submission=h.trading.submitManual('queued',h.draft),disarm=h.trading.armLive(false);
    await arm;await expect(submission).rejects.toThrow('Enable live');await disarm;expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('disarming during durable cancellation storage prevents the broker write',async()=>{
    const h=await setup('live');await h.trading.armLive(true);
    const order=await h.trading.submitManual('entry',h.draft);
    const save=h.storage.saveManualIntent;let disarm:Promise<void>|undefined;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.action.kind==='cancel'&&command.status==='pending')disarm=h.trading.armLive(false);};
    expect((await h.trading.cancelManual('cancel',order.brokerOrderId!)).status).toBe('not_sent');
    await disarm;expect(h.writes.cancelOrder).not.toHaveBeenCalled();
  });
});

describe('uncertain submission recovery',()=>{
  async function missing(environment:'paper'|'live'='paper') {
    const h=await setup(environment);
    if(environment==='live')await h.trading.armLive(true);
    vi.mocked(h.writes.submitOrder).mockRejectedValueOnce(new BrokerWriteError('request never delivered',true));
    await h.trading.submitManual('lost',h.draft);h.time(NOW+60_000);
    return h;
  }
  const position=(symbol:string,side:'long'|'short'='long'):Position=>({symbol,side,qty:side==='long'?10:-10,avgEntryPrice:100,currentPrice:100,marketValue:1000,unrealizedPl:0,unrealizedPlpc:0});
  const lateOrder=(patch:Partial<Order>={}):Order=>({id:'late',clientOrderId:'paca-lost',symbol:'SPY',side:'sell',type:'market',qty:10,filledQty:0,status:'new',submittedAt:new Date(NOW).toISOString(),...patch});
  it.each(['long','short'] as const)('allows an unrelated confirmed %s close while retaining uncertain entry and same-symbol blocks',async side=>{
    const h=await missing();h.positions([position('QQQ',side),position('SPY')]);
    await h.trading.initialize();await h.trading.reconcile();
    const close={...h.draft,symbol:'QQQ',intent:'close' as const,side:side==='long'?'sell' as const:'buy' as const};
    await expect(h.trading.submitManual('entry',{...h.draft,symbol:'QQQ'})).rejects.toThrow('Reconcile uncertain');
    await expect(h.trading.submitManual('same-symbol',{...close,symbol:'SPY',side:'sell'})).rejects.toThrow('Reconcile uncertain');
    await expect(h.trading.submitManual('overclose',{...close,quantity:11})).rejects.toThrow('inventory');
    await h.trading.submitManual('safe-exit',close);
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
    expect(h.saved.get('lost')?.status).toBe('uncertain');
  });
  it('keeps pending cancellations blocking their symbol, including closes',async()=>{
    const h=await setup();const entry=await h.trading.submitManual('entry',h.draft);
    await h.trading.cancelManual('cancel',entry.brokerOrderId!);h.positions([position('SPY')]);
    await expect(h.trading.submitManual('close',{...h.draft,intent:'close'})).rejects.toThrow('Reconcile uncertain');
  });
  it('requires elapsed time, exact identity and explicit broker confirmation; a missing lookup alone changes nothing',async()=>{
    const h=await missing();await h.trading.reconcile();
    expect(h.saved.get('lost')?.status).toBe('uncertain');
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',false)).rejects.toThrow('Confirm with Alpaca');
    await expect(h.trading.reviewAbsentSubmission('lost','wrong-id',true)).rejects.toThrow('exact client order ID');
    h.time(NOW+59_999);
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('one minute');
    expect(h.saved.get('lost')?.absenceReview).toBeUndefined();
  });
  it('retains reviewed evidence across reload, releases the reservation, and never retries the original ID',async()=>{
    const h=await missing();
    expect(capitalAvailable(h.account,h.trading.model.manual).reservedCents).toBe(100000);
    await h.trading.reviewAbsentSubmission('lost','paca-lost',true);await h.trading.initialize();await h.trading.reconcile();
    expect(h.saved.get('lost')).toMatchObject({status:'reviewed_absent',order:null,absenceReview:{clientOrderId:'paca-lost',basis:'confirmed_with_broker'}});
    expect(capitalAvailable(h.account,h.trading.model.manual).reservedCents).toBe(0);
    expect((await h.trading.submitManual('lost',h.draft)).status).toBe('reviewed_absent');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    await h.trading.submitManual('new-intent',h.draft);expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it('reconciles an existing broker order instead of clearing it',async()=>{
    const h=await missing();h.orders.push(lateOrder());
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('exists at Alpaca');
    expect(h.saved.get('lost')).toMatchObject({status:'acknowledged',brokerOrderId:'late'});
    expect(h.saved.get('lost')?.absenceReview).toBeUndefined();expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('refuses conflicting account lists and direct lookups',async()=>{
    const h=await missing();h.orders.push(lateOrder());h.reads.getOrderByClientOrderId=async()=>null;
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('observations conflict');
    expect(h.saved.get('lost')?.status).toBe('uncertain');
  });
  it('retains the block on failed or stale broker lookups',async()=>{
    const h=await missing();h.reads.getOrderByClientOrderId=async()=>{throw new Error('lookup unavailable');};
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('lookup unavailable');
    h.reads.getOrderByClientOrderId=async()=>{h.time(NOW+76_000);return null;};
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('stale');
    expect(h.saved.get('lost')?.status).toBe('uncertain');
  });
  it('requires live arming, including after a slow lookup',async()=>{
    const h=await missing('live');await h.trading.armLive(false);
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('Enable live');
    await h.trading.armLive(true);let disarm:Promise<void>|undefined;
    h.reads.getOrderByClientOrderId=async()=>{disarm=h.trading.armLive(false);return null;};
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('Enable live');
    await disarm;expect(h.saved.get('lost')?.status).toBe('uncertain');
  });
  it('cannot release the block if the review cannot be committed',async()=>{
    const h=await missing();h.storage.saveManualIntent=async()=>{throw new Error('disk full');};
    await expect(h.trading.reviewAbsentSubmission('lost','paca-lost',true)).rejects.toThrow('disk full');
    expect(h.trading.model.manual[0].status).toBe('uncertain');expect(h.trading.model.hold).toContain('storage failed');
  });
  it('checks reviewed absences for late orders before new submissions',async()=>{
    const h=await missing();await h.trading.reviewAbsentSubmission('lost','paca-lost',true);h.orders.push(lateOrder());
    await expect(h.trading.submitManual('next',h.draft)).rejects.toThrow('existing order');
    expect(h.saved.get('lost')).toMatchObject({status:'acknowledged',brokerOrderId:'late',commitmentCents:100000});
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('blocks the same symbol when a late working order is found only by its exact client ID',async()=>{
    const h=await missing();await h.trading.reviewAbsentSubmission('lost','paca-lost',true);
    h.reads.getOrderByClientOrderId=async()=>lateOrder();
    await expect(h.trading.submitManual('duplicate',h.draft)).rejects.toThrow('existing order');
    expect(h.saved.get('lost')?.status).toBe('acknowledged');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it.each(['conflicting order','lookup failure'])('restores uncertainty and the reservation after a reviewed absence encounters %s',async scenario=>{
    const h=await missing();await h.trading.reviewAbsentSubmission('lost','paca-lost',true);
    if(scenario==='conflicting order')h.orders.push(lateOrder({qty:20}));
    else h.reads.getOrderByClientOrderId=async()=>{throw new Error('lookup failed');};
    await expect(h.trading.submitManual('next',{...h.draft,symbol:'QQQ'})).rejects.toThrow('Reconcile uncertain');
    expect(h.saved.get('lost')?.status).toBe('uncertain');
    expect(capitalAvailable(h.account,h.trading.model.manual).reservedCents).toBe(100000);
  });
  async function reviewedHistory(count:number) {
    const h=await missing();await h.trading.reviewAbsentSubmission('lost','paca-lost',true);
    const template=h.saved.get('lost')!;h.saved.clear();
    if(template.action.kind!=='submit')throw new Error('Expected a submission');
    for(let i=0;i<count;i++){
      const id=`history-${i}`;
      h.saved.set(id,{...template,id,key:recordKey(h.trading.scope,id),action:{kind:'submit',request:{...template.action.request,clientOrderId:`paca-${id}`}}});
    }
    await h.trading.initialize();vi.mocked(h.reads.getAccount).mockClear();
    h.reads.getOrderByClientOrderId=vi.fn(async()=>null);
    return h;
  }
  it.each([13,130])('bounds background requests for %i reviewed absences, including repeated refreshes',async count=>{
    const h=await reviewedHistory(count);
    for(let i=0;i<12;i++){h.time(NOW+60_000+i*5000);await h.trading.tick();}
    expect(h.reads.getAccount).toHaveBeenCalledTimes(4);
    expect(h.reads.getOrderByClientOrderId).toHaveBeenCalledTimes(4);
    for(let i=0;i<10;i++)await h.trading.reconcile();
    expect(h.reads.getOrderByClientOrderId).toHaveBeenCalledTimes(4);
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('rotates through reviewed history fairly and waits a minute before rechecking a single absence',async()=>{
    const h=await reviewedHistory(13);
    for(let i=0;i<13;i++){h.time(NOW+60_000+i*15_000);await h.trading.tick();}
    expect(new Set(vi.mocked(h.reads.getOrderByClientOrderId).mock.calls.map(([id])=>id)).size).toBe(13);
    const single=await reviewedHistory(1);
    for(let i=0;i<12;i++){single.time(NOW+60_000+i*5000);await single.trading.tick();}
    expect(single.reads.getOrderByClientOrderId).toHaveBeenCalledOnce();
    single.time(NOW+120_000);await single.trading.tick();
    expect(single.reads.getOrderByClientOrderId).toHaveBeenCalledTimes(2);
  });
  it('keeps the lookup budget when failures restore uncertainty and reservations',async()=>{
    const h=await reviewedHistory(13);
    vi.mocked(h.reads.getOrderByClientOrderId).mockRejectedValue(new Error('rate limited'));
    for(let i=0;i<24;i++){h.time(NOW+60_000+i*5000);await h.trading.tick();}
    expect(h.reads.getOrderByClientOrderId).toHaveBeenCalledTimes(8);
    expect(h.trading.model.manual.filter(c=>c.status==='uncertain')).toHaveLength(8);
    await expect(h.trading.submitManual('blocked',{...h.draft,symbol:'QQQ'})).rejects.toThrow('Reconcile uncertain');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('finds every late order in the account list without waiting for its individual lookup slot',async()=>{
    const h=await reviewedHistory(13);await h.trading.tick();
    h.orders.push(lateOrder({clientOrderId:'paca-history-12'}));
    await h.trading.reconcile();
    expect(h.saved.get('history-12')).toMatchObject({status:'acknowledged',brokerOrderId:'late',commitmentCents:100000});
    expect(h.reads.getOrderByClientOrderId).toHaveBeenCalledOnce();
  });
  it('bypasses the background budget before a new trade and discovers unlisted late orders',async()=>{
    const h=await reviewedHistory(13);await h.trading.tick();
    vi.mocked(h.reads.getOrderByClientOrderId).mockImplementation(async id=>id==='paca-history-12'?lateOrder({clientOrderId:id}):null);
    await h.trading.submitManual('new-symbol',{...h.draft,symbol:'QQQ'});
    expect(h.reads.getOrderByClientOrderId).toHaveBeenCalledTimes(14);
    expect(h.saved.get('history-12')).toMatchObject({status:'acknowledged',brokerOrderId:'late',commitmentCents:100000});
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
});

describe('broker-held OTO stops',()=>{
  async function filledProtection(side:'buy'|'sell'='buy', environment:'paper'|'live'='paper', assertAccess:()=>void=()=>{}) {
    const h=await setup(environment,assertAccess);
    if(environment==='live')await h.trading.armLive(true);
    const draft:ManualOrder={...h.draft,side,intent:side==='buy'?'open_long':'open_short',stopLossPrice:side==='buy'?98:102};
    await h.trading.submitManual('protected',draft);
    h.orders[0].status='filled';h.orders[0].filledQty=10;h.orders[0].legs![0].status='new';
    const position:Position={symbol:'SPY',side:side==='buy'?'long':'short',qty:side==='buy'?10:-10,avgEntryPrice:100,currentPrice:100,marketValue:side==='buy'?1000:-1000,unrealizedPl:0,unrealizedPlpc:0};
    h.positions([position]);await h.trading.reconcile();
    h.reads.getOrder=async id=>structuredClone(h.orders.flatMap(order=>[order,...(order.legs??[])]).find(order=>order.id===id)!);
    return {...h,draft,position};
  }
  async function closingProtection(side:'buy'|'sell'='buy', environment:'paper'|'live'='paper', assertAccess:()=>void=()=>{}) {
    const h=await filledProtection(side,environment,assertAccess);
    const stop=h.orders[0].legs![0];
    h.writes.cancelOrder=vi.fn(async id=>{
      expect([...h.saved.values()].some(c=>c.status==='pending'&&c.action.kind==='cancel'&&c.action.orderId===id)).toBe(true);
      h.orders.flatMap(o=>o.legs??[]).find(o=>o.id===id)!.status='canceled';
    });
    const close:ManualOrder={...h.draft,intent:'close',closeAll:true,side:side==='buy'?'sell':'buy',stopLossPrice:undefined};
    return {...h,stop,close};
  }
  it.each(['buy','sell'] as const)('cancels all attached stops before one full %s-position close and deduplicates clicks',async side=>{
    const h=await closingProtection(side);
    await h.trading.submitManual('add',{...h.draft,quantity:3});
    h.orders[1].status='filled';h.orders[1].filledQty=3;h.orders[1].legs![0].status='new';
    h.positions([{...h.position,qty:side==='buy'?13:-13}]);await h.trading.reconcile();
    const write=h.writes.submitOrder;
    h.writes.submitOrder=vi.fn(async request=>{
      expect(h.orders.flatMap(o=>o.legs??[]).every(stop=>stop.status==='canceled')).toBe(true);
      expect(h.trading.model.manual.filter(c=>c.action.kind==='cancel').every(c=>c.status==='resolved')).toBe(true);
      return write(request);
    });
    const close={...h.close,quantity:13};
    const results=await Promise.all([h.trading.submitManual('close',close),h.trading.submitManual('close',close)]);
    expect(results[0].status).toBe('acknowledged');expect(results[1].brokerOrderId).toBe(results[0].brokerOrderId);
    expect(h.writes.cancelOrder).toHaveBeenCalledTimes(2);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    expect(h.writes.submitOrder).toHaveBeenCalledWith(expect.objectContaining({side:close.side,qty:13}));
    await h.trading.initialize();await expect(h.trading.submitManual('duplicate',close)).rejects.toThrow('existing order');
  });
  it('waits for exact-order cancellation confirmation instead of trusting the DELETE response',async()=>{
    const h=await closingProtection(),read=h.reads.getOrder;let polls=0;
    h.writes.cancelOrder=vi.fn(async()=>{h.stop.status='pending_cancel';});
    h.reads.getOrder=async id=>{
      if(id===h.stop.id&&h.stop.status==='pending_cancel'){
        expect(h.writes.submitOrder).toHaveBeenCalledOnce();if(++polls===3)h.stop.status='canceled';
      }
      return read(id);
    };
    expect((await h.trading.submitManual('close',h.close)).status).toBe('acknowledged');
    expect(polls).toBe(3);expect(h.writes.cancelOrder).toHaveBeenCalledOnce();expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it.each([3.5,10])('uses fresh remaining inventory when a stop fills %s shares during cancellation',async fills=>{
    const h=await closingProtection();
    h.writes.cancelOrder=vi.fn(async()=>{
      h.stop.status=fills===10?'filled':'canceled';h.stop.filledQty=fills;
      h.positions(fills===10?[]:[{...h.position,qty:10-fills}]);
    });
    const result=await h.trading.submitManual('close',h.close);
    if(fills===10){expect(result.status).toBe('not_sent');expect(result.error).toContain('already closed');expect(h.writes.submitOrder).toHaveBeenCalledOnce();}
    else{expect(result.order?.qty).toBe(6.5);expect(h.writes.submitOrder).toHaveBeenLastCalledWith(expect.objectContaining({qty:6.5,side:'sell'}));}
  });
  it('does not over-close when holdings lag a confirmed stop fill',async()=>{
    const h=await closingProtection();
    h.writes.cancelOrder=vi.fn(async()=>{h.stop.status='canceled';h.stop.filledQty=4;});
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('stop fills have not reached holdings');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('keeps pending cancellations durable across reload and never sends the close without confirmation',async()=>{
    const h=await closingProtection();h.writes.cancelOrder=vi.fn(async()=>{h.stop.status='pending_cancel';});
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('cancellation is not confirmed');
    expect(h.trading.model.manual.some(c=>c.action.kind==='cancel'&&c.status==='acknowledged')).toBe(true);
    await h.trading.initialize();await expect(h.trading.submitManual('retry',h.close)).rejects.toThrow('Reconcile uncertain');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();expect(h.writes.cancelOrder).toHaveBeenCalledOnce();
  });
  it('retains uncertainty if the cancellation response and subsequent lookup are both lost',async()=>{
    const h=await closingProtection(),read=h.reads.getOrder;let sent=false;
    h.writes.cancelOrder=vi.fn(async()=>{sent=true;throw new BrokerWriteError('cancel response lost',true);});
    h.reads.getOrder=async id=>{if(sent)throw new Error('lookup unavailable');return read(id);};
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('lookup unavailable');
    expect(h.trading.model.manual.some(c=>c.action.kind==='cancel'&&c.status==='uncertain')).toBe(true);
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('can finish a close after a lost cancellation response when an exact lookup proves cancellation',async()=>{
    const h=await closingProtection();
    h.writes.cancelOrder=vi.fn(async()=>{h.stop.status='canceled';throw new BrokerWriteError('cancel response lost',true);});
    expect((await h.trading.submitManual('close',h.close)).status).toBe('acknowledged');
    expect(h.writes.cancelOrder).toHaveBeenCalledOnce();expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it('keeps a rejected cancellation rejected so it can be retried after the broker issue is resolved',async()=>{
    const h=await closingProtection(),cancel=h.writes.cancelOrder;
    h.writes.cancelOrder=vi.fn(async()=>{throw new BrokerWriteError('cancellation rejected',false);});
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('cancellation rejected');
    expect(h.trading.model.manual.find(c=>c.action.kind==='cancel')?.status).toBe('rejected');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    h.writes.cancelOrder=cancel;
    expect((await h.trading.submitManual('retry',h.close)).status).toBe('acknowledged');
  });
  it('reports removed protection and retains uncertainty when the closing response is lost',async()=>{
    const h=await closingProtection();vi.mocked(h.writes.submitOrder).mockRejectedValueOnce(new BrokerWriteError('close response lost',true));
    const result=await h.trading.submitManual('close',h.close);
    expect(result.status).toBe('uncertain');expect(result.error).toContain('Protective stops were canceled');
    await expect(h.trading.submitManual('retry',h.close)).rejects.toThrow('Reconcile uncertain');
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);expect(h.writes.cancelOrder).toHaveBeenCalledOnce();
  });
  it('uses terminal cancellation evidence when account order lists briefly lag',async()=>{
    const h=await closingProtection(),stale=structuredClone(h.orders);h.reads.getOrders=async()=>stale;
    expect((await h.trading.submitManual('close',h.close)).status).toBe('acknowledged');
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it.each(['invalid limit','invalid id','invalid quantity','feed unavailable','opposite side','pending entry','partial close'])('does not remove stops for a close with %s',async scenario=>{
    const h=await closingProtection(),draft={...h.close};let id='close';
    if(scenario==='invalid limit'){draft.type='limit';draft.limitPrice=NaN;}
    if(scenario==='invalid id')id='invalid id';
    if(scenario==='invalid quantity')draft.quantity=Infinity;
    if(scenario==='feed unavailable')h.market.ready=()=>false;
    if(scenario==='opposite side')draft.side='buy';
    if(scenario==='pending entry')await h.trading.submitManual('add',{...h.draft,quantity:1});
    if(scenario==='partial close'){draft.quantity=5;draft.closeAll=false;}
    const writes=vi.mocked(h.writes.submitOrder).mock.calls.length;
    await expect(h.trading.submitManual(id,draft)).rejects.toThrow();
    expect(h.writes.cancelOrder).not.toHaveBeenCalled();expect(h.writes.submitOrder).toHaveBeenCalledTimes(writes);
  });
  it('does not drop another symbol’s journal-backed order from the displayed account while closing',async()=>{
    const h=await closingProtection();
    await h.trading.submitManual('other',{...h.draft,symbol:'QQQ',stopLossPrice:undefined});await h.trading.reconcile();
    h.reads.getOrders=async()=>structuredClone(h.orders.filter(order=>order.symbol==='SPY'));
    await h.trading.submitManual('close',h.close);
    expect(h.trading.model.observation?.orders.some(order=>order.symbol==='QQQ'&&order.status==='new')).toBe(true);
  });
  it('retains protection when cancellation cannot be journaled',async()=>{
    const h=await closingProtection(),save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async c=>{if(c.action.kind==='cancel')throw new Error('disk full');await save(c);};
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('disk full');
    expect(h.writes.cancelOrder).not.toHaveBeenCalled();expect(h.stop.status).toBe('new');
  });
  it('disarming while the cancellation is being stored prevents the DELETE',async()=>{
    const h=await closingProtection('buy','live'),save=h.storage.saveManualIntent;let disarm:Promise<void>|undefined;
    h.storage.saveManualIntent=async c=>{await save(c);if(c.action.kind==='cancel'&&c.status==='pending')disarm=h.trading.armLive(false);};
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('Enable live');await disarm;
    expect(h.writes.cancelOrder).not.toHaveBeenCalled();expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('locking after cancellation prevents a subsequent closing order',async()=>{
    let locked=false;const h=await closingProtection('buy','paper',()=>{if(locked)throw new Error('Workspace locked');});
    h.writes.cancelOrder=vi.fn(async()=>{h.stop.status='canceled';locked=true;});
    await expect(h.trading.submitManual('close',h.close)).rejects.toThrow('Workspace locked');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it.each(['buy','sell'] as const)('adds repeatedly to a filled %s while retaining every attached stop',async side=>{
    const h=await filledProtection(side),stop=structuredClone(h.orders[0].legs![0]);
    await h.trading.initialize();await h.trading.reconcile();
    await expect(h.trading.submitManual('close',{...h.draft,side:side==='buy'?'sell':'buy',intent:'close',quantity:5,stopLossPrice:undefined})).rejects.toThrow('existing order');
    await h.trading.submitManual('add',{...h.draft,quantity:3});
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
    expect(h.orders[0].legs![0]).toEqual(stop);
    expect(h.orders[1].legs![0]).toMatchObject({qty:3,side:stop.side,stopPrice:stop.stopPrice});
    await expect(h.trading.submitManual('duplicate',{...h.draft,quantity:3})).rejects.toThrow('existing order');
    h.orders[1].status='filled';h.orders[1].filledQty=3;h.orders[1].legs![0].status='new';
    h.positions([{...h.position,qty:side==='buy'?13:-13}]);await h.trading.reconcile();
    await h.trading.submitManual('add-again',{...h.draft,quantity:2,stopLossPrice:undefined});
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(3);expect(h.writes.cancelOrder).not.toHaveBeenCalled();
    expect(h.orders[0].legs![0]).toEqual(stop);
    expect(h.orders[2].legs).toBeUndefined();
  });
  it('refreshes an omitted protected parent by exact ID before permitting an addition',async()=>{
    const h=await filledProtection();h.reads.getOrders=async()=>[];
    h.reads.getOrder=vi.fn(async()=>structuredClone(h.orders[0]));
    await h.trading.submitManual('add',{...h.draft,quantity:1});
    expect(h.reads.getOrder).toHaveBeenCalledWith('order-0');expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it('blocks if an omitted stop cannot be refreshed or has begun filling',async()=>{
    const h=await filledProtection();h.reads.getOrders=async()=>[];
    h.reads.getOrder=async()=>{throw new Error('Stop lookup unavailable');};
    await expect(h.trading.submitManual('failed',h.draft)).rejects.toThrow('lookup unavailable');
    h.reads.getOrder=async()=>({...h.orders[0],legs:h.orders[0].legs!.map(stop=>({...stop,status:'partially_filled',filledQty:1}))});
    await expect(h.trading.submitManual('triggered',h.draft)).rejects.toThrow('existing order');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('rechecks the existing stop trigger after durable storage, even when the added shares have no new stop',async()=>{
    const h=await filledProtection(),save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.id==='add'&&command.status==='pending')h.price(97);};
    const result=await h.trading.submitManual('add',{...h.draft,quantity:1,stopLossPrice:undefined});
    expect(result.status).toBe('not_sent');expect(result.error).toContain('existing order');
    expect(result.commitmentCents).toBe(0);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  for(const side of ['buy','sell'] as const){
    it(`requires a fresh price when adding a ${side} limit beside an existing stop`,async()=>{
      const h=await filledProtection(side),quote=h.market.quote('SPY')!;
      h.market.quote=()=>({...quote,tradeAt:NOW-90_001});
      await expect(h.trading.submitManual('add',{...h.draft,type:'limit',limitPrice:100,quantity:1,stopLossPrice:undefined})).rejects.toThrow('existing order');
      expect(h.saved.has('add')).toBe(false);expect(h.writes.submitOrder).toHaveBeenCalledOnce();expect(h.writes.cancelOrder).not.toHaveBeenCalled();
    });
  }
  it('rechecks price freshness after saving a limit addition beside an existing stop',async()=>{
    const h=await filledProtection(),quote=h.market.quote('SPY')!,save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.id==='add'&&command.status==='pending')h.market.quote=()=>({...quote,tradeAt:NOW-90_001});};
    const result=await h.trading.submitManual('add',{...h.draft,type:'limit',limitPrice:100,quantity:1,stopLossPrice:undefined});
    expect(result.status).toBe('not_sent');expect(result.error).toContain('existing order');
    expect(result.commitmentCents).toBe(0);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('can fully close with an explicit limit and no quote after confirming stop cancellation',async()=>{
    const h=await closingProtection();h.market.quote=()=>null;
    const result=await h.trading.submitManual('close',{...h.close,type:'limit',limitPrice:100});
    expect(result.status).toBe('acknowledged');expect(h.stop.status).toBe('canceled');
    expect(h.writes.cancelOrder).toHaveBeenCalledOnce();
    expect(h.writes.submitOrder).toHaveBeenLastCalledWith(expect.objectContaining({side:'sell',qty:10,type:'limit',limitPrice:100}));
  });
  for(const side of ['buy','sell'] as const)for(const type of ['market','limit'] as const)for(const timeInForce of ['day','gtc'] as const){
    it(`journals and submits one ${timeInForce} ${type} ${side} with its opposite-side stop`,async()=>{
      const h=await setup(),stop=side==='buy'?98:102;
      const result=await h.trading.submitManual('protected',{...h.draft,side,intent:side==='buy'?'open_long':'open_short',type,timeInForce,limitPrice:type==='limit'?100:undefined,stopLossPrice:stop});
      expect(result.status).toBe('acknowledged');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
      expect(result.order?.legs?.[0]).toMatchObject({side:side==='buy'?'sell':'buy',type:'stop',qty:10,stopPrice:stop,timeInForce,status:'held'});
      await h.trading.initialize();await h.trading.reconcile();expect(h.trading.model.manual[0].order?.legs?.[0].stopPrice).toBe(stop);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    });
  }
  it('rejects extended-hours execution of attached stops without journaling or writing',async()=>{
    const h=await setup();
    await expect(h.trading.submitManual('extended',{...h.draft,type:'limit',limitPrice:100,extendedHours:true,stopLossPrice:102})).rejects.toThrow('regular hours');
    expect(h.saved.size).toBe(0);expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it.each(['session closes','price crosses stop'])('rechecks the stop immediately before sending when %s during storage',async scenario=>{
    const h=await setup(),save=h.storage.saveManualIntent;
    if(scenario==='session closes')h.time(Date.parse('2026-09-17T19:59:59.999Z'));
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending'){if(scenario==='session closes')h.time(Date.parse('2026-09-17T20:00:00Z'));else h.price(103);}};
    const result=await h.trading.submitManual('boundary',{...h.draft,stopLossPrice:102});
    if(scenario==='session closes'){
      expect(result.status).toBe('acknowledged');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
      expect(result.order?.legs?.[0].stopPrice).toBe(102);
    }else{expect(result.status).toBe('not_sent');expect(result.commitmentCents).toBe(0);expect(h.writes.submitOrder).not.toHaveBeenCalled();}
  });
  it('keeps partial-entry stops held and reconciles the active buy stop after a short fills',async()=>{
    const h=await setup();await h.trading.submitManual('short-stop',{...h.draft,stopLossPrice:102});
    const parent=h.orders[0],child=parent.legs![0];parent.status='partially_filled';parent.filledQty=5;
    await h.trading.reconcile();expect(h.trading.model.manual[0].order?.legs?.[0].status).toBe('held');
    parent.status='filled';parent.filledQty=10;child.status='new';
    await h.trading.reconcile();expect(h.trading.model.manual[0].status).toBe('acknowledged');expect(h.trading.model.observation?.orders.find(o=>o.id===child.id)?.side).toBe('buy');
    child.status='filled';child.filledQty=10;await h.trading.reconcile();expect(h.trading.model.manual[0].status).toBe('resolved');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it('an unconfirmed stop blocks another order without falling back to an unprotected entry',async()=>{
    const h=await setup();vi.mocked(h.writes.submitOrder).mockImplementation(async request=>({...request,id:'missing-leg',qty:request.qty,filledQty:0,status:'new',submittedAt:new Date(NOW).toISOString(),orderClass:'oto'}));
    expect((await h.trading.submitManual('missing',{...h.draft,stopLossPrice:102})).status).toBe('uncertain');
    await expect(h.trading.submitManual('retry',h.draft)).rejects.toThrow('Reconcile uncertain');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
});


describe('standalone position protection',()=>{
  const holding=(short=false,qty=10):Position=>({symbol:'SPY',side:short?'short':'long',qty:short?-qty:qty,avgEntryPrice:100,currentPrice:100,marketValue:qty*100,unrealizedPl:0,unrealizedPlpc:0});
  const stop=(short=false):ManualOrder=>({symbol:'SPY',intent:'close',type:'stop',side:short?'buy':'sell',quantity:10,stopPrice:short?105:95,timeInForce:'gtc',extendedHours:false});
  it.each([false,true])('journals a stop, rejects duplicate protection and confirms cancellation before closing (short: %s)',async short=>{
    const h=await setup();h.positions([holding(short)]);
    expect(await h.trading.submitManual('protect',stop(short))).toMatchObject({status:'acknowledged',commitmentCents:0,order:{type:'stop',stopPrice:short?105:95}});
    await expect(h.trading.submitManual('duplicate',stop(short))).rejects.toThrow('existing order');
    const result=await h.trading.submitManual('close',{...stop(short),type:'market',stopPrice:undefined,closeAll:true});
    expect(h.writes.cancelOrder).toHaveBeenCalledWith('order-0');
    expect(result).toMatchObject({status:'acknowledged',order:{type:'market',qty:10}});
    expect(h.saved.get('protect')).toMatchObject({status:'resolved',order:{status:'canceled'}});
    expect(h.writes.submitOrder).toHaveBeenCalledTimes(2);
  });
  it('reconciles and cancels a broker-converted buy stop before covering',async()=>{
    const h=await setup();h.positions([holding(true)]);const send=h.writes.submitOrder;
    h.writes.submitOrder=vi.fn(async request=>{const order=await send(request);if(request.type==='stop'){order.type='stop_limit';order.limitPrice=107.63;}return order;});
    expect(await h.trading.submitManual('protect',stop(true))).toMatchObject({status:'acknowledged',order:{type:'stop_limit'}});
    await h.trading.reconcile();
    expect(await h.trading.submitManual('close',{...stop(true),type:'market',closeAll:true})).toMatchObject({status:'acknowledged'});
    expect(h.writes.cancelOrder).toHaveBeenCalledWith('order-0');
  });
  it('will not silently leave new shares unprotected when the holding grew after review',async()=>{
    const h=await setup();h.positions([holding(false,20)]);
    await expect(h.trading.submitManual('protect',{...stop(),closeAll:true})).rejects.toThrow('size increased');
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('does not oversell when a stop fills during cancellation',async()=>{
    const h=await setup();h.positions([holding()]);await h.trading.submitManual('protect',stop());
    h.writes.cancelOrder=vi.fn(async()=>{h.orders[0]={...h.orders[0],status:'canceled',filledQty:3};h.positions([holding(false,7)]);});
    expect(await h.trading.submitManual('close',{...stop(),type:'market',closeAll:true})).toMatchObject({order:{qty:7}});
  });
  it('does not close when standalone stop cancellation is unconfirmed',async()=>{
    const h=await setup();h.positions([holding()]);await h.trading.submitManual('protect',stop());
    h.writes.cancelOrder=vi.fn(async()=>{h.orders[0]={...h.orders[0],status:'pending_cancel'};});
    await expect(h.trading.submitManual('close',{...stop(),type:'market',closeAll:true})).rejects.toThrow('not confirmed');
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
  it.each([false,true])('revalidates the stop side immediately before writing (short: %s)',async short=>{
    const h=await setup();h.positions([holding(short)]);const save=h.storage.saveManualIntent;
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending')h.price(short?106:94);};
    expect(await h.trading.submitManual('protect',stop(short))).toMatchObject({status:'not_sent'});
    expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it('rejects changed inventory, working exits, stale regular-hours quotes and unarmed live accounts',async()=>{
    for(const scenario of ['inventory','order','quote','live']){
      const h=await setup(scenario==='live'?'live':'paper');h.positions([holding(false,scenario==='inventory'?5:10)]);
      if(scenario==='order')h.orders.push({id:'other',symbol:'SPY',side:'sell',type:'limit',qty:10,filledQty:0,status:'new',submittedAt:new Date(NOW).toISOString()});
      if(scenario==='quote'){const quote=h.market.quote('SPY')!;h.market.quote=()=>({...quote,tradeAt:NOW-90001});}
      await expect(h.trading.submitManual('protect',stop())).rejects.toThrow();expect(h.writes.submitOrder).not.toHaveBeenCalled();
    }
  });
  it('leaves a lost acknowledgement uncertain and never sends another stop',async()=>{
    const h=await setup();h.positions([holding()]);h.writes.submitOrder=vi.fn(async()=>{throw new BrokerWriteError('Response lost',true);});
    expect(await h.trading.submitManual('protect',stop())).toMatchObject({status:'uncertain'});
    await expect(h.trading.submitManual('again',stop())).rejects.toThrow('uncertain');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
  });
});
