import type { Page } from '@playwright/test';

export async function openPortfolio(page:Page,tab:'Positions'|'Orders'|'Alerts'='Positions') {
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'portfolio',exact:true}).click();
  await page.getByRole('tab',{name:new RegExp(`^${tab} `)}).click();
}
export async function openTerminal(page:Page) {
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'terminal',exact:true}).click();
}
export async function filterPortfolio(page:Page,symbol:string) {
  await page.getByLabel('Portfolio symbol').fill(symbol);
  await page.getByLabel('Portfolio symbol').press('Enter');
}
