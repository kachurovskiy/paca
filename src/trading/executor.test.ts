import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountReads, BrokerMutations } from '../broker/capabilities';
import { BrokerWriteError } from '../broker/capabilities';
import type { Account, Order, Position } from '../core/types';
import { AccountOwnership } from './ownership';
import { Trading } from './executor';
import { recordKey, type ExecutionStorage, type ManualCommand } from './records';
import type { ManualOrder } from './manual-order';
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
  const market={ready:()=>true,quote:(symbol:string)=>({symbol,price,bid:price-.01,ask:price+.01,quoteAt:now,tradeAt:now,receivedAt:now,feed:'sip' as const})};
  const trading=new Trading(owner,reads,writes,market,storage,()=>now,assertAccess);active.push(trading);await trading.initialize();
  const draft:ManualOrder={symbol:'SPY',side:'sell',intent:'open_short',type:'market',quantity:10,timeInForce:'day',extendedHours:false};
  return {trading,reads,writes,storage,saved,account,draft,orders,positions:(value:Position[])=>{positions=value;},time:(value:number)=>{now=value;},price:(value:number)=>{price=value;}};
}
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
    await expect(h.trading.submitManual('close',{...h.draft,intent:'close',side:'buy'})).rejects.toThrow('existing order');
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
  for(const side of ['buy','sell'] as const)for(const type of ['market','limit'] as const)for(const timeInForce of ['day','gtc'] as const){
    it(`journals and submits one ${timeInForce} ${type} ${side} with its opposite-side stop`,async()=>{
      const h=await setup(),stop=side==='buy'?98:102;
      const result=await h.trading.submitManual('protected',{...h.draft,side,intent:side==='buy'?'open_long':'open_short',type,timeInForce,limitPrice:type==='limit'?100:undefined,stopLossPrice:stop});
      expect(result.status).toBe('acknowledged');expect(h.writes.submitOrder).toHaveBeenCalledOnce();
      expect(result.order?.legs?.[0]).toMatchObject({side:side==='buy'?'sell':'buy',type:'stop',qty:10,stopPrice:stop,timeInForce,status:'held'});
      await h.trading.initialize();await h.trading.reconcile();expect(h.trading.model.manual[0].order?.legs?.[0].stopPrice).toBe(stop);expect(h.writes.submitOrder).toHaveBeenCalledOnce();
    });
  }
  it('rejects extended hours and closed sessions without journaling or writing',async()=>{
    const h=await setup();
    await expect(h.trading.submitManual('extended',{...h.draft,type:'limit',limitPrice:100,extendedHours:true,stopLossPrice:102})).rejects.toThrow('regular hours');
    h.time(Date.parse('2026-09-17T20:00:00Z'));
    await expect(h.trading.submitManual('closed',{...h.draft,stopLossPrice:102})).rejects.toThrow('regular hours');
    expect(h.saved.size).toBe(0);expect(h.writes.submitOrder).not.toHaveBeenCalled();
  });
  it.each(['session closes','price crosses stop'])('rechecks the stop immediately before sending when %s during storage',async scenario=>{
    const h=await setup(),save=h.storage.saveManualIntent;
    if(scenario==='session closes')h.time(Date.parse('2026-09-17T19:59:59.999Z'));
    h.storage.saveManualIntent=async command=>{await save(command);if(command.status==='pending'){if(scenario==='session closes')h.time(Date.parse('2026-09-17T20:00:00Z'));else h.price(103);}};
    const result=await h.trading.submitManual('boundary',{...h.draft,stopLossPrice:102});
    expect(result.status).toBe('not_sent');expect(result.commitmentCents).toBe(0);expect(h.writes.submitOrder).not.toHaveBeenCalled();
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
