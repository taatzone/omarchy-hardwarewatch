.pragma library

// Pure parsing and bookkeeping for Hardware Watch, kept free of QML so the
// tests in tests/ can run it under node. Every input is command output or a
// file the user could have edited, so it is bounded and checked before use;
// nothing here throws on bad input.

var DAYS = 30               // how far back the first scan reads
var MAX_EVENTS = 500        // events kept, newest first
var MAX_INPUT = 4000000     // characters of command output accepted
var MAX_MESSAGE = 240       // characters of a kernel line kept for display
var THROTTLE_ALERT_MS = 60000   // throttled this long since "Got it" counts as a problem
var OLD_FIRMWARE_YEARS = 4
var SECTION = "--8<--"      // separates the parts of the status output

// The kinds, in the order the card lists them.
var KINDS = ["cpu", "platform", "memory", "freeze", "gpu", "disk", "pcie", "usb"]

// What journalctl is asked to match (`-g`, case-insensitive). It only has to
// narrow the journal down; `classify` decides what each line really is.
var PATTERN = "Machine Check|Machine check events logged|Hardware error from APEI|" +
  "EDAC MC[0-9]+: [0-9]+ [CU]E|PCIe Bus Error|I/O error, dev|failed command|" +
  "nvme[0-9]+.*(timeout|resetting controller|controller is down)|" +
  "descriptor read/[0-9]+, error|unable to enumerate USB|over-current|" +
  "GPU HANG|ring [^ ]+ timeout|soft lockup|hard LOCKUP|self-detected stall"

// Devices whose I/O errors say nothing about the hardware: loop files,
// optical drives with no disc, floppies, compressed RAM.
var QUIET_DEVICES = /^(loop|sr|fd|zram|ram)\d+$/

// What one kernel line means, or null when it isn't an event of its own
// (a continuation line, or something harmless):
//   { kind, serious }
// `serious` marks the errors that the hardware could not correct.
function classify(message) {
  var m = typeof message === "string" ? message : ""
  var r
  if (/Machine Check:|Machine check events logged/i.test(m)) return { kind: "cpu", serious: /Uncorrected|PCC|panic/i.test(m) }
  if (/Hardware error from APEI/i.test(m)) return { kind: "platform", serious: /fatal|recoverable/i.test(m) && !/corrected/i.test(m) }
  if ((r = /EDAC MC\d+: \d+ ([CU])E/.exec(m))) return { kind: "memory", serious: r[1] === "U" }
  if (/soft lockup|hard LOCKUP|self-detected stall/i.test(m)) return { kind: "freeze", serious: true }
  if (/GPU HANG|ring \S+ timeout/i.test(m)) return { kind: "gpu", serious: true }
  if ((r = /I\/O error, dev ([A-Za-z0-9]+)/.exec(m))) return QUIET_DEVICES.test(r[1]) ? null : { kind: "disk", serious: true }
  if (/ata\d+(\.\d+)?: failed command/.test(m)) return { kind: "disk", serious: true }
  if (/nvme\d+.*(timeout|resetting controller|controller is down)/i.test(m)) return { kind: "disk", serious: true }
  if ((r = /PCIe Bus Error: severity=([A-Za-z ()-]+)/.exec(m))) return { kind: "pcie", serious: !/^Corrected/.test(r[1]) }
  if (/descriptor read\/\d+, error|unable to enumerate USB|over-current/i.test(m)) return { kind: "usb", serious: false }
  return null
}

// A whole number from text, or -1.
function count(value) {
  var s = String(value === undefined || value === null ? "" : value).trim()
  if (!/^\d{1,16}$/.test(s)) return -1
  var n = Number(s)
  return n <= 9007199254740991 ? n : -1
}

// Boot IDs as the journal writes them: 32 lowercase hex digits, no dashes.
function bootId(value) {
  var s = String(value === undefined || value === null ? "" : value).trim().toLowerCase().replace(/-/g, "")
  return /^[0-9a-f]{32}$/.test(s) ? s : ""
}

// A kernel line made safe to show: control characters gone, spaces folded,
// cut to MAX_MESSAGE characters.
function cleanMessage(value) {
  var s = typeof value === "string" ? value : ""
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim()
  return s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE - 1) + "…" : s
}

// One `journalctl -o json` line as an event, or null:
//   { kind, serious, boot, time, message }   (time in ms since the epoch)
function parseLine(line) {
  var s = typeof line === "string" ? line.trim() : ""
  if (s.charAt(0) !== "{" || s.length > 65536) return null
  var entry
  try { entry = JSON.parse(s) } catch (e) { return null }
  if (!entry || typeof entry !== "object" || typeof entry.MESSAGE !== "string") return null
  var what = classify(entry.MESSAGE)
  if (!what) return null
  var stamp = count(entry.__REALTIME_TIMESTAMP)
  if (stamp <= 0) return null
  return {
    kind: what.kind,
    serious: what.serious,
    boot: bootId(entry._BOOT_ID),
    time: Math.floor(stamp / 1000),
    message: cleanMessage(entry.MESSAGE)
  }
}

// Every event in journalctl's output, newest first, at most MAX_EVENTS.
function parseEvents(text) {
  var raw = typeof text === "string" ? text : ""
  if (raw.length > MAX_INPUT) raw = raw.slice(raw.length - MAX_INPUT)
  var out = []
  var lines = raw.split("\n")
  for (var i = 0; i < lines.length; i++) {
    var e = parseLine(lines[i])
    if (e) out.push(e)
  }
  return sortEvents(out)
}

// Adds one event to a list (newest first), keeping it bounded. Returns a new
// list, so QML sees the change.
function addEvent(events, event) {
  if (!event) return events
  var list = (events || []).slice()
  list.push(event)
  return sortEvents(list)
}

function sortEvents(list) {
  list.sort(function(a, b) { return b.time - a.time })
  return list.slice(0, MAX_EVENTS)
}

// What "Got it" remembers: the newest event time seen, and how long the CPU
// had been throttled in which boot.
//   { time, boot, throttleMs }
function parseSeen(text) {
  var none = { time: 0, boot: "", throttleMs: 0 }
  var raw = typeof text === "string" ? text.trim() : ""
  if (raw === "" || raw.length > 4096) return none
  var data
  try { data = JSON.parse(raw) } catch (e) { return none }
  if (!data || typeof data !== "object") return none
  var t = count(data.time)
  var th = count(data.throttleMs)
  return { time: t > 0 ? t : 0, boot: bootId(data.boot), throttleMs: th > 0 ? th : 0 }
}

function seenJson(seen) {
  return JSON.stringify({ time: Math.max(0, Math.floor(seen.time || 0)), boot: bootId(seen.boot), throttleMs: Math.max(0, Math.floor(seen.throttleMs || 0)) })
}

// The CPU's throttle counters, from `grep -r . .../thermal_throttle/`
// (lines like "/sys/.../cpu0/thermal_throttle/core_throttle_count:3"):
//   { ok, count, timeMs }
// count adds up every core's throttle events; timeMs is the longest any
// core or package spent throttled. Package counters repeat on each of its
// cores, so they are taken once, as the maximum.
function parseThrottle(text) {
  var raw = typeof text === "string" ? text : ""
  if (raw.length > MAX_INPUT) return { ok: false, count: 0, timeMs: 0 }
  var coreCount = 0, packageCount = 0, timeMs = 0, seen = false
  var lines = raw.split("\n")
  for (var i = 0; i < lines.length && i < 20000; i++) {
    var m = /thermal_throttle\/(core|package)_throttle_(count|total_time_ms):(\d+)\s*$/.exec(lines[i])
    if (!m) continue
    var n = count(m[3])
    if (n < 0) continue
    seen = true
    if (m[2] === "total_time_ms") timeMs = Math.max(timeMs, n)
    else if (m[1] === "core") coreCount += n
    else packageCount = Math.max(packageCount, n)
  }
  return { ok: seen, count: coreCount + packageCount, timeMs: timeMs }
}

// The firmware from /sys/class/dmi/id: three lines, the BIOS vendor, version
// and date (MM/DD/YYYY, as DMI writes it).
//   { ok, vendor, version, date }   (date in ms since the epoch, or 0)
function parseFirmware(text) {
  var lines = (typeof text === "string" ? text : "").split("\n")
  function field(i) {
    var s = cleanMessage(lines[i] || "")
    return s.length > 64 ? s.slice(0, 64) : s
  }
  var vendor = field(0), version = field(1)
  var m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(field(2))
  var date = 0
  if (m) {
    var month = Number(m[1]), day = Number(m[2]), year = Number(m[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1980 && year <= 2200)
      date = Date.UTC(year, month - 1, day)
  }
  return { ok: version !== "" || date > 0, vendor: vendor, version: version, date: date }
}

// Whole years from `date` to `now`, both in ms.
function ageYears(date, now) {
  if (!(date > 0) || !(now > date)) return 0
  return Math.floor((now - date) / (365.2425 * 24 * 3600 * 1000))
}

// Splits the status script's output into its parts.
function splitStatus(text) {
  var raw = typeof text === "string" ? text : ""
  if (raw.length > 100000) raw = ""
  var parts = raw.split("\n" + SECTION + "\n")
  return {
    seen: parts[0] || "",
    bootId: bootId(parts.length > 1 ? parts[1] : ""),
    firmware: parts.length > 2 ? parts[2] : "",
    throttle: parts.length > 3 ? parts[3] : ""
  }
}

// The events grouped by kind, in KINDS order, kinds with no events left out:
//   [{ kind, total, fresh, serious, boots, last, message }]
// `fresh` counts events newer than what "Got it" last saw; `boots` is how
// many different boots they happened in; `message` is the newest line.
function groups(events, seen) {
  var seenTime = seen && seen.time > 0 ? seen.time : 0
  var byKind = {}
  for (var i = 0; i < (events || []).length; i++) {
    var e = events[i]
    var g = byKind[e.kind]
    if (!g) g = byKind[e.kind] = { kind: e.kind, total: 0, fresh: 0, serious: false, bootSet: {}, boots: 0, last: 0, message: "" }
    g.total++
    if (e.time > seenTime) g.fresh++
    if (e.serious) g.serious = true
    if (e.boot && !g.bootSet[e.boot]) { g.bootSet[e.boot] = true; g.boots++ }
    if (e.time >= g.last) { g.last = e.time; g.message = e.message }
  }
  var out = []
  for (var k = 0; k < KINDS.length; k++) {
    var x = byKind[KINDS[k]]
    if (x) out.push({ kind: x.kind, total: x.total, fresh: x.fresh, serious: x.serious, boots: x.boots, last: x.last, message: x.message })
  }
  return out
}

// How long the CPU was throttled since "Got it", in ms. The counters start
// again at every boot, so in a new boot all of it is new.
function freshThrottleMs(throttle, seen, currentBoot) {
  if (!throttle || !throttle.ok) return 0
  if (seen && seen.boot !== "" && seen.boot === currentBoot) return Math.max(0, throttle.timeMs - seen.throttleMs)
  return throttle.timeMs
}

// What the bar shows:
//   { show, count, serious, throttled }
// It appears only when there is something new since "Got it".
function alert(groupList, throttle, seen, currentBoot) {
  var fresh = 0, serious = false
  for (var i = 0; i < groupList.length; i++) {
    fresh += groupList[i].fresh
    if (groupList[i].fresh > 0 && groupList[i].serious) serious = true
  }
  var throttled = freshThrottleMs(throttle, seen, currentBoot) >= THROTTLE_ALERT_MS
  return { show: fresh > 0 || throttled, count: fresh, serious: serious, throttled: throttled }
}

// What "Got it" stores: the newest event, and the throttle time right now.
function acknowledge(events, throttle, currentBoot) {
  var newest = events && events.length > 0 ? events[0].time : 0
  return { time: newest, boot: bootId(currentBoot), throttleMs: throttle && throttle.ok ? throttle.timeMs : 0 }
}

// A duration in ms split for display:
//   { unit: "s", a: seconds }   under a minute
//   { unit: "min", a: minutes, b: seconds }   under an hour
//   { unit: "h", a: hours, b: minutes }
function duration(ms) {
  var s = Math.max(0, Math.round((ms > 0 ? ms : 0) / 1000))
  if (s < 60) return { unit: "s", a: s, b: 0 }
  if (s < 3600) return { unit: "min", a: Math.floor(s / 60), b: s % 60 }
  var m = Math.round(s / 60)
  return { unit: "h", a: Math.floor(m / 60), b: m % 60 }
}
