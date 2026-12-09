export type ResearchClock = Readonly<{ openedAt: string; reviewDate: string }>;

const indiaDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata", calendar: "iso8601", numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit",
});

/** The route supplies no arguments; tests can inject an instant without changing the server clock. */
export function researchClock(instant = new Date()): ResearchClock {
  const { year, month, day } = Object.fromEntries(indiaDate.formatToParts(instant).map(part => [part.type, part.value]));
  return Object.freeze({ openedAt: instant.toISOString(), reviewDate: `${year.padStart(4, "0")}-${month}-${day}` });
}
