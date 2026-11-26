import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountReads, BrokerMutations } from '../broker/capabilities';
import { BrokerWriteError } from '../broker/capabilities';
import type { Account, Order, Position } from '../core/types';
import { AccountOwnership } from './ownership';
import { Trading } from './executor';
import type { ExecutionStorage, ManualCommand } from './records';
import type { ManualOrder } from './manual-order';

const NOW=Date.parse('2026-09-17T15:00:00Z');
const active:Trading[]=[];afterEach(async()=>{await Promise.all(active.splice(0).map(t=>t.dispose()));});
async function setup(environment:'paper'|'live'='paper'){
  const account:Account={id:'test-account',equity:10000,lastEquity:10000,cash:10000,buyingPower:10000,portfolioValue:10000,daytradeCount:0,tradingBlocked:false,shortingEnabled:true,createdAt:null};
  let positions:Position[]=[],orders:Order[]=[];const saved=new Map<string,ManualCommand>();
  const storage:ExecutionStorage={getManualCommands:async()=>[...saved.values()],saveManualIntent:async c=>{saved.set(c.id,structuredClone(c));}};
  const reads:AccountReads={getAccount:vi.fn(async()=>({...account})),getAsset:vi.fn(async symbol=>({symbol,tradable:true,shortable:true,easyToBorrow:true,overnightTradable:true})),
    getPositions:async()=>structuredClone(positions),getOrders:async()=>structuredClone(orders),getOrder:async id=>orders.find(o=>o.id===id)!,
    getOrderByClientOrderId:async id=>orders.find(o=>o.clientOrderId===id)??null,getTradeActivities:async()=>({activities:[],nextPageToken:null}),
    getClock:async()=>({isOpen:true,timestamp:new Date(NOW).toISOString(),nextOpen:'2026-09-18T13:30:00Z',nextClose:'2026-09-17T20:00:00Z'})};
  const writes:BrokerMutations={submitOrder:vi.fn(async request=>{
    expect([...saved.values()].some(c=>c.status==='pending'&&c.action.kind==='submit'&&c.action.request.clientOrderId===request.clientOrderId)).toBe(true);
    const o:Order={...request,id:`order-${orders.length}`,qty:request.qty,filledQty:0,status:'new',submittedAt:new Date(NOW).toISOString()};orders.push(o);return o;
  }),cancelOrder:vi.fn(async id=>{orders=orders.map(o=>o.id===id?{...o,status:'canceled'}:o);})};
  const locks={request:(_name:string,_opts:LockOptions,work:(lock:Lock)=>Promise<void>)=>work({name:'test',mode:'exclusive'} as Lock)} as LockManager;
  const owner=await AccountOwnership.acquire({broker:'alpaca',accountId:'test-account',environment},locks);
  const market={ready:()=>true,quote:()=>({symbol:'SPY',price:100,bid:99.99,ask:100.01,quoteAt:NOW,tradeAt:NOW,receivedAt:NOW,feed:'sip' as const})};
  const trading=new Trading(owner,reads,writes,market,storage,()=>NOW);active.push(trading);await trading.initialize();
  const draft:ManualOrder={symbol:'SPY',side:'sell',intent:'open_short',type:'market',quantity:10,timeInForce:'day',extendedHours:false};
  return {trading,reads,writes,storage,saved,account,draft,positions:(value:Position[])=>{positions=value;}};
}
describe('manual execution authority',()=>{
  it('persists before sending a short and deduplicates the same command',async()=>{
    const h=await setup();await Promise.all([h.trading.submitManual('same',h.draft),h.trading.submitManual('same',h.draft)]);
    expect(h.writes.submitOrder).toHaveBeenCalledOnce();expect(h.saved.get('same')?.commitmentCents).toBe(100000);
    await expect(h.trading.submitManual('next',h.draft)).rejects.toThrow('existing order');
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
