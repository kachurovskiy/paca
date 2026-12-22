import { afterEach, expect, it, vi } from 'vitest';

afterEach(()=>{vi.unstubAllEnvs();vi.resetModules();});

it.each([
  ['Europe/Berlin','2026-03-16T13:30:00Z','14:30','Mar 16, 2026'],
  ['Europe/Berlin','2026-04-06T13:30:00Z','15:30','Apr 6, 2026'],
  ['Europe/Berlin','2026-11-02T14:30:00Z','15:30','Nov 2, 2026'],
  ['America/Los_Angeles','2026-01-01T00:30:00Z','16:30','Dec 31, 2025'],
  ['Asia/Kolkata','2026-09-17T20:00:00Z','01:30','Sep 18, 2026'],
  ['Pacific/Kiritimati','2026-09-17T14:30:00Z','04:30','Sep 18, 2026'],
])('uses browser-local labels in %s at %s',async(zone,time,hour,date)=>{
  vi.stubEnv('TZ',zone);vi.resetModules();
  const {chartLabels}=await import('./future-date');
  for(const continuous of [false,true]){
    const labels=chartLabels(continuous,true),ms=Date.parse(time);
    expect(labels.timeLabel.format(ms)).toBe(hour);
    expect(labels.crosshairDate.format(ms)).toBe(date);
    expect(labels.crosshairTime.resolvedOptions().timeZone).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
});

it.each(['America/Los_Angeles','Pacific/Kiritimati'])('preserves daily session and reference dates in %s',async zone=>{
  vi.stubEnv('TZ',zone);vi.resetModules();
  const {chartLabels}=await import('./future-date');
  expect(chartLabels(false).crosshairDate.format(Date.parse('2026-09-17T04:00:00Z'))).toBe('Sep 17, 2026');
  expect(chartLabels(true).crosshairDate.format(Date.parse('2026-09-17T00:00:00Z'))).toBe('Sep 17, 2026');
  expect(chartLabels(false).crosshairDate.format(Date.parse('2026-09-18T12:00:00Z'))).toBe('Sep 18, 2026');
});
