// Wickline indicator contracts, adapted for strict TypeScript. MIT, see THIRD_PARTY_NOTICES.md.
export interface ChartPoint {
  time: number; price: number;
  /** Candle width in seconds and the selected price on the original candle. */
  interval?: number;
  snap?: 'open' | 'high' | 'low' | 'close';
  /** Placed in regular-session whitespace; its estimated time is not an overnight candle anchor. */
  regularSpace?: true;
}
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface ParameterValues { [key: string]: number | string; source: string; kind: string; adxLength: number; atrLength: number; base: number; close: number; cmoLength: number; conversion: number; d: number; diLength: number; displacement: number; divisor: number; factor: number; fast: number; gamma: number; high: number; inc: number; jaw: number; jawOffset: number; k: number; kcLength: number; kcMult: number; len1: number; len2: number; len3: number; len4: number; length: number; lips: number; lipsOffset: number; long: number; longRoc: number; low: number; map: number; max: number; middle: number; mult: number; mult1: number; mult2: number; p: number; percent: number; q: number; rankLength: number; roc: number; roc1: number; roc2: number; roc3: number; roc4: number; rsiLength: number; short: number; shortRoc: number; signal: number; slow: number; sma1: number; sma2: number; sma3: number; sma4: number; smooth: number; smoothD: number; smoothK: number; spanB: number; start: number; stochLength: number; streakLength: number; sum: number; teeth: number; teethOffset: number; vfactor: number; volume: number; wma: number; x: number; }
export interface IndicatorParameter { key: string; label: string; def: number | string; min?: number; max?: number; step?: number; type?: string; options?: string[]; optionLabels?: Record<string,string> }
export interface IndicatorFill { from: string; to: string; color?: string; colors?: string[]; consts?: Record<string,number> }
export interface IndicatorPlot { key: string; title: string; optional?: boolean; type?: 'histogram' | 'step' | 'dots'; color?: string; width?: number; colorFn?: (index: number, result: Record<string,number[]>, bars: Candle[]) => string }
export interface IndicatorDefinition { name: string; short: string; description: string; category: string; overlay: boolean; params: IndicatorParameter[]; plots: IndicatorPlot[]; levels?: number[]; fills?: IndicatorFill[]; scale?: string; hideLastValue?: boolean; format?: string; precision?: number; calc: (bars: Candle[], params: ParameterValues, context?: { tfSec?: number }) => Record<string,number[]> }
export interface IndicatorInstance { id: string; type: string; params: ParameterValues; hidden?: boolean; colors?: Record<string,string> }
