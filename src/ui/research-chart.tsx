import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CandlestickSeries, CrosshairMode, HistogramSeries, LineStyle, createSeriesMarkers, type AutoscaleInfo, type IPriceLine, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import type { Candle } from '../core/types';
import type { ResearchLevel } from './position-chart-levels';
import { createChartCanvas } from './chart-canvas';
import { chartPrice, number } from './hooks';

const dateOf = (bar: Candle) => new Date(bar.time * 1000).toISOString().slice(0, 10);

/** Renders the reviewed snapshot only: no reads, streams, provider calls or order capabilities. */
export function ResearchChart({symbol, bars, levels, asOf}: {symbol: string; bars: readonly Candle[]; levels: readonly ResearchLevel[]; asOf: string}) {
  const host = useRef<HTMLDivElement>(null), controls = useRef<{focus: (index: number) => void; fit: () => void}>();
  const references = useRef<HTMLDetailsElement>(null);
  const [selected, setSelected] = useState<number>(), [hover, setHover] = useState<Candle>();
  useLayoutEffect(() => {
    if (!host.current || !bars.length) return;
    // Match the UTC calendar dates serialized in the model's OHLCV rows.
    const {chart} = createChartCanvas(host.current, () => 86400, () => true, true);
    chart.applyOptions({crosshair: {mode: CrosshairMode.Normal}, timeScale: {rightOffset: 3}, rightPriceScale: {minimumWidth: 68, scaleMargins: {top: .12, bottom: .24}}});
    const prices = levels.flatMap(l => l.price === null ? [] : [l.price]);
    const series = chart.addSeries(CandlestickSeries, {upColor: '#089981', downColor: '#f23645', borderVisible: false,
      wickUpColor: '#089981', wickDownColor: '#f23645', priceFormat: {type: 'custom', formatter: (p: number) => chartPrice(symbol, p), minMove: .0001},
      autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
        const info = base(); if (!info?.priceRange) return info;
        return {...info, priceRange: {minValue: Math.min(info.priceRange.minValue, ...prices), maxValue: Math.max(info.priceRange.maxValue, ...prices)}};
      }});
    series.setData(bars.map(b => ({...b, time: b.time as UTCTimestamp})));
    const volume = chart.addSeries(HistogramSeries, {priceScaleId: 'volume', priceFormat: {type: 'volume'}, lastValueVisible: false, priceLineVisible: false});
    volume.setData(bars.map(b => ({time: b.time as UTCTimestamp, value: b.volume, color: b.close >= b.open ? '#08998144' : '#f2364544'})));
    volume.priceScale().applyOptions({scaleMargins: {top: .84, bottom: 0}, visible: false});
    const sessions = new Map(bars.map(b => [dateOf(b), b])), byTime = new Map(bars.map(b => [b.time, b]));
    const horizontal = new Map<number, {ids: number[]; color: string}>(), markers: SeriesMarker<Time>[] = [];
    levels.forEach((level, index) => {
      if (level.date) {
        const bar = sessions.get(level.date); if (!bar) return;
        markers.push({id: String(index), time: bar.time as UTCTimestamp, shape: 'circle', color: level.color, text: String(index + 1),
          ...(level.price === null ? {position: 'aboveBar'} : {position: 'atPriceMiddle', price: level.price})});
      } else if (level.price !== null) {
        const group = horizontal.get(level.price) ?? {ids: [], color: level.color}; group.ids.push(index + 1); horizontal.set(level.price, group);
      }
    });
    for (const [price, group] of horizontal) series.createPriceLine({price, color: group.color, lineWidth: 1,
      lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: group.ids.join(', ')});
    const markerLayer = createSeriesMarkers(series, markers.sort((a, b) => Number(a.time) - Number(b.time)), {autoScale: false});
    let highlighted: IPriceLine | undefined;
    const fit = () => {chart.priceScale('right').applyOptions({autoScale: true}); chart.timeScale().fitContent();};
    const focus = (index: number) => {
      const level = levels[index]; if (!level) return;
      const bar = level.date ? sessions.get(level.date) : bars.at(-1);
      if (highlighted) {series.removePriceLine(highlighted); highlighted = undefined;}
      if (level.price !== null) highlighted = series.createPriceLine({price: level.price, color: level.color, lineWidth: 2,
        lineStyle: LineStyle.Solid, axisLabelVisible: true, title: `${index + 1} ${level.label}`});
      fit(); setSelected(index); setHover(bar);
      if (references.current) references.current.open = true;
      if (bar) chart.setCrosshairPosition(level.price ?? bar.close, bar.time as UTCTimestamp, series);
    };
    chart.subscribeClick(e => {const id = Number(e.hoveredObjectId); if (e.hoveredObjectId !== undefined && Number.isInteger(id)) focus(id);});
    chart.subscribeCrosshairMove(e => {if (e.time !== undefined) setHover(byTime.get(Number(e.time)));});
    controls.current = {focus, fit}; fit();
    return () => {controls.current = undefined; markerLayer.detach(); chart.remove();};
  }, [symbol, bars, levels]);
  const active = selected === undefined ? undefined : levels[selected], candle = hover ?? bars.at(-1);
  return <section class="research-chart" aria-label={`${symbol} reviewed daily chart`}>
    <header><div><h3>Chart used for this analysis</h3><small>{bars.length} completed daily candles · {bars[0] && dateOf(bars[0])} – {asOf} · USD · Split adjusted</small></div>
      <button type="button" onClick={() => controls.current?.fit()}>Fit chart</button></header>
    <div class="research-chart-canvas" ref={host} role="img" aria-label={`${symbol} daily candles with analysis levels and date markers`}/>
    <p class="research-chart-candle" aria-label="Selected daily candle">{candle && <>{dateOf(candle)} · O {chartPrice(symbol, candle.open)} · H {chartPrice(symbol, candle.high)} · L {chartPrice(symbol, candle.low)} · C {chartPrice(symbol, candle.close)} · Vol {number(candle.volume)}</>}</p>
    <p class="research-chart-selection" role="status">{active && `${selected! + 1}. ${active.label}${active.price !== null ? ` · ${chartPrice(symbol, active.price)}` : ''}${active.date ? ` · ${active.date}` : ''}`}</p>
    <details class="research-chart-evidence" ref={references}><summary>Levels and dates · {levels.length}</summary>
    <ol class="research-chart-references" aria-label="Analysis chart references">{levels.map((level, index) => <li key={index}>
      <button type="button" aria-pressed={selected === index} onClick={() => controls.current?.focus(index)}>
        <span class="research-reference-number" style={{color: level.color}}>{index + 1}</span><span><strong>{level.label}</strong>
          <span>{level.price !== null && chartPrice(symbol, level.price)}{level.date && `${level.price !== null ? ' · ' : ''}${level.date}`}</span>
          <small>{level.source}{level.detail && ` · ${level.detail}`}</small></span>
      </button></li>)}</ol></details>
  </section>;
}
