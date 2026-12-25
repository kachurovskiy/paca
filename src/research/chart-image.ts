import type { Candle } from '../core/types';

/** A public-data image, never a screenshot of the user's account or drawings. */
export function dailyChartImage(symbol: string, bars: readonly Candle[]): string {
  if (!bars.length) throw new Error('Daily candles are required for an AI chart.');
  const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Chart image rendering is unavailable in this browser.');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 1200, 720);
  ctx.fillStyle = '#152238'; ctx.font = 'bold 22px sans-serif'; ctx.fillText(`${symbol} · Daily · USD · Linear · Split adjusted`, 30, 34);
  const left = 30, right = 1090, top = 65, bottom = 535, step = (right - left) / bars.length;
  const min = Math.min(...bars.map(b => b.low)), max = Math.max(...bars.map(b => b.high)), pad = Math.max((max - min) * .06, max * .005);
  const low = min - pad, high = max + pad, y = (price: number) => bottom - (price - low) / (high - low) * (bottom - top);
  ctx.font = '14px sans-serif'; ctx.lineWidth = 1;
  for (let i = 0; i <= 6; i++) {
    const price = low + (high - low) * i / 6, py = y(price);
    ctx.strokeStyle = '#e1e6ee'; ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
    ctx.fillStyle = '#334155'; ctx.fillText(price.toFixed(2), right + 10, py + 5);
  }
  const maxVolume = Math.max(1, ...bars.map(b => b.volume));
  bars.forEach((b, i) => {
    const x = left + (i + .5) * step, width = Math.max(2, step * .7), color = b.close >= b.open ? '#008575' : '#dc3545';
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x, y(b.high)); ctx.lineTo(x, y(b.low)); ctx.stroke();
    ctx.fillRect(x - width / 2, Math.min(y(b.open), y(b.close)), width, Math.max(1, Math.abs(y(b.open) - y(b.close))));
    const height = b.volume / maxVolume * 100; ctx.fillRect(x - width / 2, 665 - height, width, height);
    if (i % Math.ceil(bars.length / 6) === 0 && x < right - 190 || i === bars.length - 1) {
      ctx.fillStyle = '#334155'; ctx.fillText(new Date(b.time * 1000).toISOString().slice(0, 10), Math.min(x, right - 80), 695);
    }
  });
  ctx.fillStyle = '#334155'; ctx.fillText('Volume (shares)', left, 555);
  ctx.fillText(`Through ${new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10)} · ${bars.length} completed sessions`, 650, 34);
  return canvas.toDataURL('image/png');
}
