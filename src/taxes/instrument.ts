export const instrumentLabels = {
  stock: 'Shares / ADRs', fund: 'Fund / ETF · no exemption', 'equity-fund': 'Equity fund · DE 30% exemption',
  'mixed-fund': 'Mixed fund · DE 15% exemption', other: 'Other security · estimated', exclude: 'Exclude manually',
};
export type Instrument = keyof typeof instrumentLabels;
export const isInstrument = (value: unknown): value is Instrument => typeof value === 'string' && Object.hasOwn(instrumentLabels, value);
export const isFund = (value: Instrument) => value === 'fund' || value === 'equity-fund' || value === 'mixed-fund';
