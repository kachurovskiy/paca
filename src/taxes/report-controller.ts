import type { Vault } from '../core/vault';
import type { Portfolio } from '../portfolio/service';
import type { TaxInstruments } from './instruments';
import type { TaxInterest } from './interest';
import type { TaxCashActivities } from './cash-activities';
import type { TaxNameChanges } from './name-change-import';
import type { TaxInputs } from './calculation';
import type { FxRates } from './ledger';
import { fetchTaxRates, missingRateDates } from './fx';
import { readTaxSettings, saveTaxSettings, taxSettingsKey, yearSettings, type TaxSettings } from './preferences';
import { buildTaxReport, prepareTaxActivity, type TaxReportSources } from './report-builder';
import { reportFilename, type TaxReport } from './report';
import { taxReportPdfFiles, type TaxPdfFile } from './pdf-files';

export interface TaxReportServices {
  portfolio: Pick<Portfolio,'model'|'subscribe'|'history'|'pauseHistory'>;
  instruments: Pick<TaxInstruments,'model'|'subscribe'|'load'>;
  interest: Pick<TaxInterest,'model'|'subscribe'|'load'>;
  cash: Pick<TaxCashActivities,'model'|'subscribe'|'load'>;
  nameChanges: Pick<TaxNameChanges,'model'|'subscribe'|'load'>;
}
interface ReportModel {
  settings: TaxSettings; derived: ReturnType<typeof buildTaxReport>;
  saving: boolean; saveError: string; fxLoading: boolean; fxError: string;
  pdfLoading: boolean; pdfFiles: readonly TaxPdfFile[]; exportError: string;
}
export interface TaxExport {name:string; contents:string|Uint8Array; mime:string}
const same=(a:readonly unknown[],b:readonly unknown[])=>a.length===b.length&&a.every((value,i)=>value===b[i]);

/** Starts on first use, then owns the report workflow for the account session, independently of routes. */
export class TaxReportController {
  model: ReportModel;
  private readonly key:string;
  private listeners=new Set<()=>void>();
  private stops:(()=>void)[]=[];
  private started=false;
  private disposed=false;
  private queued=false;
  private saveVersion=0;
  private saving=Promise.resolve();
  private sourceKey:unknown[]=[];
  private activityKey:unknown[]=[];
  private activity?:ReturnType<typeof prepareTaxActivity>;
  private classificationKey='';
  private fxRequest?:AbortController;
  private fxAttempted=new Set<string>();
  private pdfRequest?:AbortController;
  constructor(private readonly services:TaxReportServices,private readonly vault:Pick<Vault,'get'|'set'|'assertUnlocked'>,
    readonly account:TaxReport['account'],private readonly now=Date.now,
    private readonly tasks={rates:fetchTaxRates,pdf:taxReportPdfFiles}) {
    this.key=taxSettingsKey(account.environment,account.id);
    const settings=readTaxSettings(vault,this.key,new Date(now()).getFullYear());
    this.model={settings,derived:this.calculate(settings,false),saving:false,saveError:'',fxLoading:false,fxError:'',pdfLoading:false,pdfFiles:[],exportError:''};
  }
  subscribe(listener:()=>void) {this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private publish(patch:Partial<ReportModel>) {
    if(this.disposed)return;
    this.model={...this.model,...patch};for(const listener of this.listeners)listener();
  }
  private sources():TaxReportSources {
    const {portfolio,instruments,interest,cash,nameChanges}=this.services;
    const {activities,activitiesComplete,activitiesCheckedAt,historyProgress}=portfolio.model;
    return {model:{activities,activitiesComplete,activitiesCheckedAt,historyProgress},classification:instruments.model,
      interest:interest.model,cash:cash.model,nameChanges:nameChanges.model};
  }
  private calculate(settings:TaxSettings,fxLoading:boolean) {
    const sources=this.sources(),key=[sources.model.activities,sources.cash.activities,sources.nameChanges.activities];
    if(!this.activity || !same(key,this.activityKey)){this.activityKey=key;this.activity=prepareTaxActivity(sources);}
    return buildTaxReport({...sources,settings,account:this.account,generatedAt:new Date(this.now()).toISOString(),fxLoading},this.activity);
  }
  private rebuild(patch:Partial<ReportModel>={}) {
    const settings=patch.settings??this.model.settings,fxLoading=patch.fxLoading??this.model.fxLoading;
    this.publish({...patch,derived:this.calculate(settings,fxLoading)});this.schedule();
  }
  private changed=()=>{
    const {model,classification,interest,cash,nameChanges}=this.sources();
    const key=[model.activities,model.activitiesComplete,model.activitiesCheckedAt,model.historyProgress,classification,interest,cash,nameChanges];
    if(same(key,this.sourceKey))return;
    this.sourceKey=key;this.clearPdf();this.rebuild();
  };
  start=()=>{
    if(this.started || this.disposed)return;
    this.started=true;
    this.stops=Object.values(this.services).map(service=>service.subscribe(this.changed));
    this.changed();
    if(this.services.portfolio.model.historyProgress?.phase!=='paused')void this.services.portfolio.history();
    void this.services.interest.load();void this.services.cash.load();void this.services.nameChanges.load();
  };
  private schedule() {
    if(!this.started || this.disposed || this.queued)return;
    this.queued=true;
    queueMicrotask(()=>{
      this.queued=false;if(this.disposed)return;
      const {symbols,model,classification,dates,missingDates,approach}=this.model.derived;
      const key=JSON.stringify([model.activitiesComplete,symbols]);
      if(model.activitiesComplete && key!==this.classificationKey){this.classificationKey=key;void this.services.instruments.load(symbols);}
      for(const date of dates)if(!missingDates.includes(date))this.fxAttempted.delete(date);
      if(!missingDates.length && this.model.fxError)this.publish({fxError:''});
      if(approach!=='germany' || !model.activitiesComplete || classification.loading || this.fxRequest)return;
      const unattempted=missingDates.filter(date=>!this.fxAttempted.has(date));
      if(unattempted.length)void this.loadRates(unattempted);
    });
  }
  private clearPdf() {this.pdfRequest?.abort();this.pdfRequest=undefined;this.publish({pdfLoading:false,pdfFiles:[]});}
  update=(change:(previous:TaxSettings)=>TaxSettings)=>{
    if(this.disposed)return;
    const previous=this.model.settings,next=change(previous),version=++this.saveVersion;
    this.clearPdf();
    const selection=previous.year!==next.year || previous.approach!==next.approach;
    if(selection){this.fxRequest?.abort();this.fxRequest=undefined;this.fxAttempted.clear();}
    this.rebuild({settings:next,saving:true,saveError:'',...(selection?{fxLoading:false,fxError:''}:{})});
    this.saving=saveTaxSettings(this.vault,this.key,next).then(()=>{if(this.saveVersion===version)this.publish({saving:false});})
      .catch(()=>{if(this.saveVersion===version)this.publish({saving:false,saveError:'Changes are active but could not be saved. Check browser storage and retry.'});});
  };
  changeInput=<K extends keyof TaxInputs>(name:K,value:TaxInputs[K])=>this.update(previous=>{
    const selected=yearSettings(previous);
    return {...previous,years:{...previous.years,[previous.year]:{...selected,inputs:{...selected.inputs,[name]:value}}}};
  });
  changeRates=(change:(previous:FxRates)=>FxRates)=>this.update(previous=>{
    const selected=yearSettings(previous);
    return {...previous,years:{...previous.years,[previous.year]:{...selected,rates:change(selected.rates)}}};
  });
  loadRates=async(requestedDates=this.model.derived.missingDates.length?this.model.derived.missingDates:this.model.derived.dates)=>{
    if(this.disposed || this.fxRequest || this.model.settings.approach!=='germany' || !requestedDates.length)return;
    const year=this.model.settings.year,request=new AbortController();this.fxRequest=request;
    for(const date of requestedDates)this.fxAttempted.add(date);
    this.rebuild({fxLoading:true,fxError:''});
    try {
      const fetched=await this.tasks.rates(requestedDates,request.signal);
      if(!request.signal.aborted && this.model.settings.year===year && this.model.settings.approach==='germany') {
        this.changeRates(previous=>({...previous,...fetched,...Object.fromEntries(Object.entries(previous).filter(([,rate])=>rate.source==='manual'))}));
        const remaining=missingRateDates(requestedDates,yearSettings(this.model.settings).rates);
        if(remaining.length)this.publish({fxError:`The provider returned no recent ECB fixing for ${remaining.length} requested transaction dates. Review the missing dates below, retry later, or enter verified rates manually.`});
      }
    }catch(error){if(!request.signal.aborted)this.publish({fxError:error instanceof Error?error.message:'Exchange rates unavailable.'});}
    finally {if(this.fxRequest===request){this.fxRequest=undefined;this.rebuild({fxLoading:false});}}
  };
  toggleImport=()=>{
    this.clearPdf();
    if(this.model.derived.importing)this.services.portfolio.pauseHistory();
    else {void this.services.portfolio.history();void this.services.interest.load(true);void this.services.cash.load(true);void this.services.nameChanges.load(true);}
  };
  refreshNameChanges=()=>{this.clearPdf();void this.services.nameChanges.load(true);};
  refreshInterest=()=>{this.clearPdf();void this.services.interest.load(true);};
  refreshCash=()=>{this.clearPdf();void this.services.cash.load(true);void this.services.interest.load(true);};
  refreshInstruments=()=>{this.clearPdf();void this.services.instruments.load(this.model.derived.symbols,true);};
  reportSnapshot():TaxReport {
    this.vault.assertUnlocked();
    return structuredClone({...this.model.derived.report,generatedAt:new Date(this.now()).toISOString()});
  }
  exportFailure=(message:string)=>this.publish({exportError:message});
  async exportReport(format:'json'|'pdf'):Promise<TaxExport|undefined> {
    if(this.disposed || format==='pdf'&&this.pdfRequest)return;
    this.publish({exportError:''});
    let snapshot:TaxReport;
    try{snapshot=this.reportSnapshot();}
    catch{this.exportFailure('The report could not be downloaded. Unlock the workspace and retry.');return;}
    if(format==='json')return {name:reportFilename(snapshot,'json'),contents:JSON.stringify(snapshot,null,2),mime:'application/json'};
    const request=new AbortController();this.pdfRequest=request;this.publish({pdfLoading:true,pdfFiles:[]});
    try {
      const files=await this.tasks.pdf(snapshot,request.signal);
      request.signal.throwIfAborted();this.vault.assertUnlocked();this.publish({pdfFiles:files});
      if(files.length===1)return this.pdfPart(0);
    }catch{if(!request.signal.aborted)this.exportFailure('The PDF could not be created. Retry or download the JSON calculation report.');}
    finally{if(this.pdfRequest===request){this.pdfRequest=undefined;this.publish({pdfLoading:false});}}
    return undefined;
  }
  pdfPart(index:number):TaxExport|undefined {
    this.vault.assertUnlocked();const file=this.model.pdfFiles[index];
    return file?{name:file.name,contents:file.bytes,mime:'application/pdf'}:undefined;
  }
  async dispose() {
    this.disposed=true;this.stops.forEach(stop=>stop());this.fxRequest?.abort();this.pdfRequest?.abort();this.listeners.clear();
    await this.saving;
  }
}
