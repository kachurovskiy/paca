import { expect, it } from 'vitest';
import { chartFeed, chartSymbol, isCryptoPair, validChartSymbol } from './chart-symbol';
import { validSymbol } from './stock';

it.each(['ETH/USD','DOGE/USD','BTC/USDC','SOL/USDT','ETH/BTC','1INCH/USD'])('normalizes %s on the continuous feed', pair => {
  expect(chartSymbol(' ' + pair.replace('/', '').toLowerCase() + ' ')).toBe(pair);
  expect(chartSymbol(pair)).toBe(pair);
  expect(validChartSymbol(pair)).toBe(true);
  expect(chartFeed(pair, 'boats')).toBe('crypto');
  expect(validSymbol(pair)).toBe(false);
});

it.each(['BTC','ETH','SOL','GBTC','FBTC','USD','BRK.B'])('keeps %s on stock feeds', symbol => {
  expect(chartSymbol(symbol)).toBe(symbol);
  expect(chartFeed(symbol, 'sip')).toBe('sip');
});

it.each(['BAD//USD','BTC/BTC','/USD','BTC/','BTC/EUR','ETH/USDT?','BTC/USD/ETH','../USD'])('rejects malformed or unsupported pair %s', value => {
  expect(isCryptoPair(value)).toBe(false);
  expect(validChartSymbol(chartSymbol(value))).toBe(false);
});
