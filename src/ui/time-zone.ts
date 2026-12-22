/** Display timestamps in the browser's zone; exchange calendars keep their own zone. */
export const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
