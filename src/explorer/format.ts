const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4});
/** Preserve fractional cents in displayed prices, including sub-dollar instruments. */
export const explorerPrice=(value:number|null|undefined)=>value==null||!Number.isFinite(value)?'—':usd.format(value);
