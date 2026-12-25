import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PortfolioModel } from '../portfolio/service';
import type { FxRates } from './ledger';
import type { TaxPdfFile } from './pdf-files';
import { TaxReportController, type TaxReportServices } from './report-controller';
import { readTaxSettings, taxSettingsKey, yearSettings } from './preferences';
import { buildTaxReport } from './report-builder';

const at=Date.parse('2026-09-17T14:30Z');
const fills:PortfolioModel['activities']=[
  {id:'buy',orderId:'buy',symbol:'SPY',side:'buy',qty:2,price:100,transactionTime:'2026-01-05T15:00:00Z',type:'fill'},
  {id:'sell',orderId:'sell',symbol:'SPY',side:'sell',qty:2,price:120,transactionTime:'2026-01-06T15:00:00Z',type:'fill'},
];
const controllers:TaxReportController[]=[];
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(at);});
afterEach(async()=>{for(const controller of controllers.splice(0))await controller.dispose();vi.useRealTimers();});
const settle=()=>vi.advanceTimersByTimeAsync(0);
function feature<T>(model:T) {
  const listeners=new Set<()=>void>();
  return {model,subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>listeners.delete(listener);},
    publish(patch:Partial<T>){this.model={...this.model,...patch};listeners.forEach(listener=>listener());}};
}
function setup() {
  const portfolio={...feature<PortfolioModel>({account:null,positions:[],orders:[],clock:null,syncedAt:null,error:'',history:null,historyError:'',
    activities:fills,activitiesComplete:true,activitiesCheckedAt:at,historyProgress:{phase:'complete',startedAt:at,pages:1,saved:2,added:2}}),
    history:vi.fn(async()=>{}),pauseHistory:vi.fn()};
  const instruments={...feature<TaxReportServices['instruments']['model']>({records:{},loading:false,error:''}),load:vi.fn(async()=>{})};
  const interest={...feature<TaxReportServices['interest']['model']>({activities:[],complete:true,loading:false,error:''}),load:vi.fn(async()=>{})};
  const cash={...feature<TaxReportServices['cash']['model']>({activities:[],complete:true,loading:false,error:''}),load:vi.fn(async()=>{})};
  const nameChanges={...feature<TaxReportServices['nameChanges']['model']>({activities:[],complete:true,loading:false,error:''}),load:vi.fn(async()=>{})};
  const services={portfolio,instruments,interest,cash,nameChanges};
  const saved=new Map<string,unknown>(),vault={get:(key:string)=>saved.get(key),set:vi.fn(async(key:string,value:unknown)=>{saved.set(key,structuredClone(value));}),assertUnlocked:vi.fn()};
  const rates=vi.fn(async(_dates:readonly string[],_signal:AbortSignal):Promise<FxRates>=>({})),pdf=vi.fn(async(_report:unknown,_signal?:AbortSignal):Promise<TaxPdfFile[]>=>[]);
  const account={broker:'alpaca',id:'one',environment:'paper' as const};
  const controller=new TaxReportController(services,vault,account,Date.now,{rates,pdf});controllers.push(controller);
  controller.update(settings=>({...settings,instruments:{SPY:'stock'}}));
  return {controller,services,vault,rates,pdf,account};
}

it('starts lazily, shares reconstruction across settings changes and updates reports without a mounted view',async()=>{
  const {controller,services}=setup();
  expect(services.portfolio.history).not.toHaveBeenCalled();
  controller.start();controller.start();await settle();
  expect(services.portfolio.history).toHaveBeenCalledOnce();expect(services.interest.load).toHaveBeenCalledOnce();
  expect(controller.model.derived.report).toMatchObject({status:'Planning estimate',includedLots:1,grossGains:{shortTerm:40,longTerm:0}});
  const ledger=controller.model.derived.ledger;
  controller.changeInput('allowanceUsed','100');await settle();expect(controller.model.derived.ledger).toBe(ledger);
  const derived=controller.model.derived;
  services.portfolio.publish({syncedAt:at+1});expect(controller.model.derived).toBe(derived);
  services.portfolio.publish({activities:[fills[0],{...fills[1],price:130}]});await settle();
  expect(controller.reportSnapshot().lots[0].gain).toBe(60);
  const json=await controller.exportReport('json');expect(JSON.parse(json!.contents as string).grossGains.shortTerm).toBe(60);
  const snapshot=controller.reportSnapshot();snapshot.lots.length=0;expect(controller.reportSnapshot().lots).toHaveLength(1);
});

it('finishes FX after the view unsubscribes and preserves manual overrides made during the request',async()=>{
  const {controller,rates}=setup();let release!:(rates:FxRates)=>void;
  rates.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  controller.update(settings=>({...settings,approach:'germany'}));controller.start();
  const stop=controller.subscribe(vi.fn());await settle();expect(rates).toHaveBeenCalledOnce();stop();
  expect(rates.mock.calls[0][0]).toEqual(['2026-01-05','2026-01-06']);
  controller.changeRates(previous=>({...previous,'2026-01-05':{date:'2026-01-05',rate:.9,source:'manual'}}));
  release({'2026-01-05':{date:'2026-01-05',rate:.8,source:'ECB'},'2026-01-06':{date:'2026-01-06',rate:.8,source:'ECB'}});
  await settle();expect(controller.model.fxLoading).toBe(false);expect(controller.model.derived.missingDates).toEqual([]);
  expect(yearSettings(controller.model.settings).rates['2026-01-05'].source).toBe('manual');
  expect(controller.reportSnapshot().lots[0].gain).toBeCloseTo(12);
});

it('rejects late FX and PDF results after selection changes or disposal',async()=>{
  const {controller,rates,pdf}=setup();let resolveRates!:(value:FxRates)=>void,resolvePdf!:(value:TaxPdfFile[])=>void;
  rates.mockImplementationOnce(()=>new Promise(resolve=>{resolveRates=resolve;}));
  controller.update(settings=>({...settings,approach:'germany'}));controller.start();await settle();
  controller.update(settings=>({...settings,year:2025}));
  expect(rates.mock.calls[0][1].aborted).toBe(true);
  resolveRates({'2026-01-05':{date:'2026-01-05',rate:.8,source:'ECB'}});await settle();
  expect(yearSettings(controller.model.settings).rates).toEqual({});expect(controller.model.fxLoading).toBe(false);
  pdf.mockImplementationOnce(()=>new Promise(resolve=>{resolvePdf=resolve;}));
  const exporting=controller.exportReport('pdf');controller.update(settings=>({...settings,year:2026}));
  expect(pdf.mock.calls[0][1]?.aborted).toBe(true);
  resolvePdf([{name:'old.pdf',bytes:new Uint8Array([1]),pages:1}]);expect(await exporting).toBeUndefined();
  expect(controller.model.pdfFiles).toEqual([]);
  await controller.dispose();const before=rates.mock.calls.length;await controller.loadRates();expect(rates).toHaveBeenCalledTimes(before);
});

it('does not spin on failed FX requests and allows an explicit retry',async()=>{
  const {controller,rates,services}=setup();rates.mockRejectedValueOnce(new Error('FX offline'));
  controller.update(settings=>({...settings,approach:'germany'}));controller.start();await settle();
  expect(controller.model.fxError).toBe('FX offline');expect(rates).toHaveBeenCalledOnce();
  services.interest.publish({checkedAt:at});await settle();expect(rates).toHaveBeenCalledOnce();
  rates.mockResolvedValue(Object.fromEntries(['2026-01-05','2026-01-06'].map(date=>[date,{date,rate:.9,source:'ECB'}])));
  await controller.loadRates();await settle();expect(rates).toHaveBeenCalledTimes(2);expect(controller.model.fxError).toBe('');
});

it('reports settings save failures and retries without losing another account',async()=>{
  const {controller,services,vault,account}=setup();await settle();vault.set.mockRejectedValueOnce(new Error('Storage full'));
  controller.changeInput('allowanceUsed','200');await settle();expect(controller.model.saveError).toContain('could not be saved');
  const other=new TaxReportController(services,vault,{...account,id:'two'});controllers.push(other);
  other.changeInput('allowanceUsed','300');controller.update(settings=>settings);await settle();
  expect(controller.model.saveError).toBe('');
  expect(yearSettings(readTaxSettings(vault,taxSettingsKey('paper','one'),2026)).inputs.allowanceUsed).toBe('200');
  expect(yearSettings(readTaxSettings(vault,taxSettingsKey('paper','two'),2026)).inputs.allowanceUsed).toBe('300');
});

it('builds identical headless and controller reports and exposes incomplete coverage without a fabricated estimate',()=>{
  const {controller}=setup(),d=controller.model.derived;
  const input={model:d.model,classification:d.classification,interest:d.interest,cash:d.cash,nameChanges:d.nameChanges,
    settings:d.settings,account:d.report.account,generatedAt:d.report.generatedAt,fxLoading:false};
  expect(buildTaxReport(input).report).toEqual(d.report);
  const report=buildTaxReport({...input,model:{...input.model,activitiesComplete:false}}).report;
  expect(report.status).toBe('Incomplete estimate');expect(report.estimate).toBeNull();
  expect(report.blockers).toContain('Finish importing history to establish FIFO cost basis.');
});
