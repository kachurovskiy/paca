import type { Instrument } from './instrument';

export interface InstrumentReference {
  symbol: string; name: string; treatment: Instrument; url: string; reason: string;
  aliases?: readonly string[];
  taxAssumption?: string;
}

// Independently selected public issuer/SEC facts, not a copied security database.
// These identities were checked for 2026 only. Do not extend the year from the
// download date: e.g. ACH previously belonged to a different Chinese issuer.
export const REFERENCE_YEAR = 2026;
export const REFERENCE_REVIEWED_ON = '2026-12-24';
const sec = (path: string) => `https://www.sec.gov/Archives/edgar/data/${path}`;
const stock = (symbol: string, name: string, url: string, aliases?: string[]): InstrumentReference => ({
  symbol, name, url, aliases, treatment: 'stock', reason: 'Issuer reference identifies ordinary/common shares or receipts for those shares.',
});
const fund = (symbol: string, name: string, url: string, aliases?: string[]): InstrumentReference => ({
  symbol, name, url, aliases, treatment: 'fund', reason: 'Issuer reference identifies a fund. No German partial exemption assumed; eligibility needs separate evidence.',
});
const trust = (symbol: string, name: string, url: string, asset: string): InstrumentReference => ({
  symbol, name, url, treatment: 'other',
  reason: `${asset} trust: general securities treatment assumed, without partial exemption.`,
  taxAssumption: `${asset} trust: automatically included as general securities income in Anlage KAP. This planning assumption is not established by the US product label.`,
});

export const instrumentReferences: readonly InstrumentReference[] = [
  stock('ACH', 'Accendra Health', sec('75252/000110465925122553/omi-20251216xex99d1.htm')),
  stock('BNZI', 'Banzai International', sec('1826011/000119312526207628/bnzi-20260505.htm')),
  stock('BTAI', 'BioXcel Therapeutics', sec('1720893/000110465926036214/btai-20251231x10k.htm')),
  stock('CAPT', 'Captivision', sec('1967478/000119312523277986/d394448dex991.htm')),
  stock('CHMI', 'Cherry Hill Mortgage Investment Corporation', sec('1571776/000114036126015898/ny20070031x3_ars.pdf'), ['Cherry Hill Mortgage Investment']),
  stock('CSTE', 'Caesarstone', sec('1504379/000117891326000732/exhibit_2-1.htm')),
  stock('ESPR', 'Esperion Therapeutics', sec('1434868/000162828026023196/espr-20260402.htm')),
  stock('ESRT', 'Empire State Realty Trust', sec('1541401/000154140126000037/esrt-20260930.htm')),
  stock('GETY', 'Getty Images Holdings', sec('1898496/000162828026074191/gety-20260930.htm')),
  stock('GPMT', 'Granite Point Mortgage Trust', sec('1703644/000170364426000046/gpmt-20261203.htm')),
  stock('GWH', 'ESS Tech', sec('1819438/000162828026004261/prosupp-essincjanuary2026.htm')),
  stock('HOTH', 'Hoth Therapeutics', sec('1711786/000121390026061252/ea029221301ex99-1.htm')),
  stock('INV', 'Innventure', sec('2001557/000200155725000041/prospectusno11333-282971.htm')),
  stock('LNAI', 'Lunai Bioworks', sec('1527728/000173112226001434/e8060_8-k.htm')),
  stock('LND', 'BrasilAgro', sec('1499849/000121390026114187/ea0309497-20f_brasilagro.htm')),
  stock('LPRO', 'Open Lending', sec('1806201/000119312526149826/d36329dpre14a.htm')),
  stock('MAXN', 'Maxeon Solar Technologies', sec('1796898/000179689825000031/maxn-20241231.htm')),
  stock('NAT', 'Nordic American Tankers', sec('1000177/000114036126017809/ef20071320_20f.htm'), ['Nordic American Tanker']),
  stock('NINEQ', 'Nine Energy Service', sec('1532286/000153228626000005/nine-20251231.htm')),
  stock('OLPX', 'Olaplex Holdings', sec('1868726/000186872626000009/olpx-20251231.htm')),
  stock('OMEX', 'Odyssey Marine Exploration', sec('798528/000119312526423422/d188581dex991.htm')),
  stock('OTH', 'Off the Hook YS', sec('2067767/000149315226014063/form10-k.htm')),
  stock('PLCE', 'The Children’s Place', sec('1041859/000110465926114716/tm2627267d1_8k_htm.xml'), ['Children’s Place']),
  stock('QNCX', 'Quince Therapeutics', sec('1662774/000119312526352201/R1.htm')),
  stock('RVYL', 'RYVYL', sec('1419275/000118518525002199/rvyl8k123025.htm')),
  stock('SGMO', 'Sangamo Therapeutics', sec('1001233/000162828026028128/sgmo-20260428.htm')),
  stock('SRG', 'Seritage Growth Properties', sec('1628063/000119312526460866/srg-20260930.htm')),
  stock('STSS', 'Sharps Technology', sec('1737995/000149315226014261/form10-k.htm')),
  stock('SVC', 'Service Properties Trust', sec('945394/000094539426000061/svc-20260930.htm')),
  stock('TRIB', 'Trinity Biotech', sec('888721/000155485526000848/trib-20251231.htm')),
  stock('USEG', 'U.S. Energy', sec('101594/000143774926015350/useg20260331_10q.htm'), ['US Energy']),
  stock('VCIC', 'Vine Hill Capital Investment', sec('2025396/000121390026035962/ea0283915-8k_vinehill.htm')),
  stock('VTEX', 'VTEX', sec('1793663/000119312526076504/ck0001793663-20251231.htm')),
  stock('VYNE', 'VYNE Therapeutics', sec('1566044/000156604426000010/vyne-20260630.htm')),
  fund('ASG', 'Liberty All-Star Growth Fund', 'https://www.all-starfunds.com/asg', ['Liberty All-Star Growth FD']),
  fund('BGY', 'BlackRock Enhanced International Dividend Trust', 'https://www.blackrock.com/us/individual/products/240228/blackrock-enhanced-international-dividend-trust-aggregate-bgy'),
  fund('ECC', 'Eagle Point Credit Company', 'https://eaglepointcreditcompany.com/'),
  fund('EVF', 'Eaton Vance Senior Income Trust', 'https://www.eatonvance.com/products/closed-end-funds-and-term-trusts/leveraged-credit/eaton-vance-senior-income-trust.html'),
  fund('FTF', 'Franklin Limited Duration Income Trust', 'https://www.franklintempleton.com/investments/options/closed-end-funds/products/4472/SINGLCLASS/franklin-limited-duration-income-trust/FTF'),
  fund('PPT', 'Franklin Premier Income Trust', 'https://www.franklintempleton.com/investments/options/closed-end-funds/products/38924/SINGLCLASS/franklin-premier-income-trust/PPT', ['Putnam Premier Income Trust']),
  fund('QQQ', 'Invesco QQQ', 'https://www.invesco.com/us/en/financial-products/etfs/invesco-qqq-trust-series-1.html'),
  fund('SPY', 'SPDR S&P 500 ETF Trust', 'https://www.ssga.com/us/en/intermediary/etfs/state-street-spdr-sp-500-etf-trust-spy', ['State Street SPDR S&P 500 ETF Trust']),
  fund('VKI', 'Invesco Advantage Municipal Income Trust II', 'https://www.invesco.com/us/en/financial-products/closed-end-funds.html'),
  fund('VVR', 'Invesco Senior Income Trust', 'https://www.invesco.com/us/en/financial-products/closed-end-funds.html'),
  trust('GLD', 'SPDR Gold Trust', 'https://www.spdrgoldshares.com/media/GLD/file/SPDR_Gold_Trust_Form_10Q_Q1-2026.pdf', 'Physical gold'),
  trust('IBIT', 'iShares Bitcoin Trust', 'https://www.ishares.com/us/products/333011/ishares-bitcoin-trust', 'Spot bitcoin'),
  trust('MVO', 'MV Oil Trust', sec('1371782/000110465926033879/tm261062-1_10k.htm'), 'Oil and gas net-profits'),
  trust('SLV', 'iShares Silver Trust', 'https://www.ishares.com/us/products/239855/ishares-silver-trust', 'Physical silver'),
];

const bySymbol = new Map(instrumentReferences.map(reference => [reference.symbol, reference]));
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Do not match a related preferred class, warrant, SPAC unit, or leveraged ETF
// merely because its description starts with the same issuer's name.
const differentSecurity = /\b(?:warrants?|rights?(?!\s+to\s+receive)|preferred|preference|units?|notes?|bonds?|debentures?|ETNs?|ETCs?)\b|\d(?:\.\d+)?\s*%/i;
export function instrumentReference(symbol: string, year: number, name: string, blocked = false): InstrumentReference | undefined {
  if (year !== REFERENCE_YEAR || blocked) return;
  const reference = bySymbol.get(symbol);
  const normalized = normalize(name);
  if (!reference || differentSecurity.test(name) || (reference.treatment === 'stock' && /\b(?:etfs?|funds?|leveraged|exchange traded)\b/.test(normalized))) return;
  if (normalized && ![reference.name, ...reference.aliases ?? []].some(alias => {
    const prefix = normalize(alias); return normalized === prefix || normalized.startsWith(`${prefix} `);
  })) return;
  return reference;
}
