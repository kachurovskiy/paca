import { reference } from '../core/reference';
import { chartPrecision, isCryptoPair } from '../core/chart-symbol';
import { useEffect, useState } from 'preact/hooks';

/** Subscribe to one stable feature service. Input/selection state stays in views. */
export function useFeature<T>(service: { readonly model: T; subscribe(listener: () => void): () => void }): T {
  const [model, setModel] = useState(service.model);
  useEffect(() => { setModel(service.model); return service.subscribe(() => setModel(service.model)); }, [service]);
  return model;
}
const usd = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:2});
const decimal = new Intl.NumberFormat('en-US', {maximumFractionDigits:4});
export const money = (value: number | null | undefined): string => value == null || !Number.isFinite(value) ? '—'
  : usd.format(value);
export const number = (value: number | null | undefined): string => value == null || !Number.isFinite(value) ? '—' : decimal.format(value);
const cryptoNumber = new Intl.NumberFormat('en-US', {maximumFractionDigits:12});
const cryptoPrice = new Intl.NumberFormat('en-US', {minimumFractionDigits:2, maximumFractionDigits:12});
export function chartPrice(symbol: string, value: number | null | undefined, showUnit = true): string {
  const ref = reference(symbol);
  if (ref && value != null && Number.isFinite(value)) {
    const text = value.toLocaleString('en-US', {minimumFractionDigits:ref.precision, maximumFractionDigits:ref.precision});
    if (ref.unit === '%') return text + '%';
    return showUnit && ref.unit !== 'points' ? text + ' ' + ref.unit : text;
  }
  if (!isCryptoPair(symbol)) return showUnit ? money(value) : number(value);
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(chartPrecision(symbol, value)));
  if (!showUnit) return cryptoNumber.format(rounded);
  const quote = symbol.split('/')[1], price = cryptoPrice.format(rounded);
  return quote === 'USD' ? '$' + price : price + ' ' + quote;
}
export function download(name: string, value: string | Blob): void {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([value], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
