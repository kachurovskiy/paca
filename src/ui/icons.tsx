const paths = {
  search: 'm21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  cursor: 'm5 3 14 9-7 1-3 7-4-17',
  horizontal: 'M3 12h18M5 10v4m14-4v4',
  vertical: 'M12 3v18M10 5h4m-4 14h4',
  trend: 'm4 18 16-12M3 16v4h4M17 4h4v4',
  ray: 'M3 18 21 5M3 16v4h4',
  rectangle: 'M4 5h16v14H4z',
  fibonacci: 'M3 4h18M3 9h12M3 14h18M3 20h12M4 20 20 4',
  measure: 'm3 16 13-13 5 5L8 21zM7 12l3 3m0-6 3 3m0-6 3 3',
  long: 'M4 4h16v16H4zM4 13h16M8 10l4-4 4 4m-4-4v11',
  short: 'M4 4h16v16H4zM4 11h16M8 14l4 4 4-4m-4 4V7',
  wave: 'M3 17c3 0 2-11 5-11s2 12 5 12 3-10 8-10',
  text: 'M4 6V3h16v3M12 3v18m-4 0h8',
  magnet: 'M5 3v10a7 7 0 0 0 14 0V3h-4v10a3 3 0 0 1-6 0V3zM5 8h4m6 0h4',
  redo: 'M16 5l5 5-5 5m5-5H10a6 6 0 0 0 0 12',
  undo: 'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 0 12',
  layers: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  indicators: 'M4 19 9 5m-6 5h9m2 3 6 6m0-6-6 6',
  bell: 'M18 8a6 6 0 0 0-12 0c0 8-3 8-3 10h18c0-2-3-2-3-10M10 21h4',
  sidebar: 'M3 4h18v16H3zM15 4v16m3-12h1m-1 4h1',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  collapse: 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6',
  chevron: 'm6 9 6 6 6-6',
  plus: 'M12 4v16M4 12h16',
  close: 'm6 6 12 12M6 18 18 6',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  camera: 'M3 7h4l2-3h6l2 3h4v14H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
} as const;
export type IconName = keyof typeof paths;
export function Icon({name,size=18}:{name:IconName;size?:number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
