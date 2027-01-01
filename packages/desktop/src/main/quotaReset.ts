/**
 * When a backend says its quota is back, as a point in time. The page formats
 * it itself, so none of the backend's words go with it. Only the forms seen in
 * real failures are read, each up to the end of its sentence; anything else
 * gives null and the page shows no time.
 *
 *   Claude CLI   limit · resets 3pm | 6:30am | Mon 9:00am | Dec 29, 9am |
 *                Dec 15 at 9am, each with or without (America/Toronto)
 *   Codex CLI    try again at 1:12 PM. | Jan 1st, 2027 6:46 PM.
 *   agy          Resets in 4h2m18s.
 */
const CLOCK = String.raw`(?<h>\d{1,2})(?::(?<min>\d{2}))? ?(?<half>[ap]m)`;
const MONTH_DAY = String.raw`(?<mon>[a-z]{3}) (?<day>\d{1,2})`;
const END = String.raw`\.?(?=[ \t]*(?:$|["\r\n:]))`;
const FORMS = [
  String.raw`limit · resets (?:(?<wd>[a-z]{3}) |${MONTH_DAY}(?:,| at) )?${CLOCK}(?: \((?<tz>[a-z_]+(?:\/[a-z_]+)+)\))?`,
  String.raw`try again at (?:${MONTH_DAY}(?:st|nd|rd|th), (?<year>\d{4}) )?${CLOCK}`,
  String.raw`resets in (?=\d)(?:(?<dh>\d{1,3})h)?(?:(?<dm>\d{1,2})m)?(?:(?<ds>\d{1,2})s)?`,
].map((form) => new RegExp(form + END, "im"));

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS =
  "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** No quota of these backends runs longer than a month. */
const MAX_AHEAD_MS = 32 * DAY_MS;
/** A clock time this recently past is the reset itself, not tomorrow's. */
const JUST_PAST_MS = 10 * MINUTE_MS;

/** The wall clock of `ms` in `tz`, written as if it were UTC. Throws on an
 * unknown zone. */
function wallClock(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms);
  const n = (type: string) =>
    Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(
    n("year"),
    n("month") - 1,
    n("day"),
    n("hour"),
    n("minute"),
    n("second"),
  );
}

/** The instants whose wall clock in `tz` is `wall`: none in the hour the clocks
 * skip, two in the hour they repeat. */
function instantsOf(wall: number, tz: string): number[] {
  // the zone's offset on either side of a change
  const at = [wall - DAY_MS, wall + DAY_MS].map(
    (near) => wall - (wallClock(near, tz) - near),
  );
  return [...new Set(at)].filter((ms) => wallClock(ms, tz) === wall);
}

export function parseQuotaReset(
  text: string,
  now = Date.now(),
  localTz = Intl.DateTimeFormat().resolvedOptions().timeZone,
): number | null {
  const g = FORMS.map((re) => re.exec(text)?.groups).find((m) => m);
  if (!g) return null;
  const ms = g.h ? clockTime(g, now, localTz) : length(g, now);
  return ms !== null && ms > now && ms - now <= MAX_AHEAD_MS ? ms : null;
}

type Groups = Record<string, string | undefined>;

function length(g: Groups, now: number): number | null {
  const [h, m, s] = [g.dh, g.dm, g.ds].map((v) => Number(v ?? 0)) as [
    number,
    number,
    number,
  ];
  if (m > 59 || s > 59) return null;
  const end = now + ((h * 60 + m) * 60 + s) * 1000;
  return Math.ceil(end / MINUTE_MS) * MINUTE_MS; // never a minute early
}

function clockTime(g: Groups, now: number, localTz: string): number | null {
  const h = Number(g.h);
  const min = Number(g.min ?? 0);
  if (h < 1 || h > 12 || min > 59) return null;
  const clock =
    ((h % 12) + (g.half!.toLowerCase() === "pm" ? 12 : 0)) * 60 + min;
  const tz = g.tz ?? localTz;
  try {
    const wallNow = wallClock(now, tz);
    const today = Math.floor(wallNow / DAY_MS) * DAY_MS;
    let day = today;
    if (g.mon) {
      const month = MONTHS.indexOf(g.mon.toLowerCase());
      const thisYear = new Date(today).getUTCFullYear();
      const on = (year: number) => Date.UTC(year, month, Number(g.day));
      day = g.year ? on(Number(g.year)) : on(thisYear);
      if (!g.year && day < today) day = on(thisYear + 1);
      // Feb 30 rolls over into March, an unknown month into the year before
      if (month < 0 || new Date(day).getUTCDate() !== Number(g.day))
        return null;
    } else {
      const wd = g.wd ? WEEKDAYS.indexOf(g.wd.toLowerCase()) : null;
      if (wd === -1) return null;
      if (wd !== null)
        day += ((wd - new Date(today).getUTCDay() + 7) % 7) * DAY_MS;
      const past = wallNow - (day + clock * MINUTE_MS);
      if (past >= 0 && past < JUST_PAST_MS) return null;
      if (past >= 0) {
        // read once already today, and coming again: it may mean either
        if (instantsOf(day + clock * MINUTE_MS, tz).some((ms) => ms > now))
          return null;
        day += wd === null ? DAY_MS : 7 * DAY_MS;
      }
    }
    const instants = instantsOf(day + clock * MINUTE_MS, tz);
    return instants.length === 1 ? instants[0]! : null;
  } catch {
    return null; // not a time zone
  }
}
