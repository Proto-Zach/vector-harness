// Days and clock times in the site's time zone, which may not be this device's.
const formats = new Map<string, Intl.DateTimeFormat>()
function parts(at: number, zone: string) {
  let format = formats.get(zone)
  if (!format)
    formats.set(
      zone,
      (format = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })),
    )
  return Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]))
}
// '2026-03-09'
export function dayOf(at: number | string, zone: string): string {
  const p = parts(+new Date(at), zone)
  return `${p.year}-${p.month}-${p.day}`
}
// '07:30', as a time input wants it.
export function clockOf(at: number | string, zone: string): string {
  const p = parts(+new Date(at), zone)
  return `${p.hour}:${p.minute}`
}
// The moment it is `clock` on `day` in the zone. A time that a clock change
// skips becomes the one an hour later.
export function instant(day: string, clock: string, zone: string): string {
  const wanted = Date.parse(`${day}T${clock}Z`)
  const offset = (at: number) => Date.parse(`${dayOf(at, zone)}T${clockOf(at, zone)}Z`) - at
  // The offset at the guess can be the wrong side of a clock change. The second
  // pass uses the one that holds there.
  const guess = wanted - offset(wanted)
  const at = wanted - offset(guess)
  return new Date(offset(at) === offset(guess) ? at : Math.max(at, guess)).toISOString()
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10)
}
// 'Monday 9 March', in the reader's language.
export function dayTitle(day: string): string {
  return new Date(day + 'T12:00Z').toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
}
export function timeText(at: string, zone: string): string {
  return new Date(at).toLocaleTimeString(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' })
}
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}
