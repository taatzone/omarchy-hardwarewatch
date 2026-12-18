// Run with: node tests/model.test.js
const fs = require("fs")
const path = require("path")
const assert = require("assert")

const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8").replace(/^\.pragma library\s*/, "")
const M = new Function(source + "\nreturn { classify, count, bootId, cleanMessage, parseLine, parseEvents, addEvent, parseSeen, seenJson, parseThrottle, parseFirmware, ageYears, splitStatus, groups, freshThrottleMs, alert, acknowledge, duration, PATTERN, SECTION, KINDS, MAX_EVENTS, MAX_MESSAGE, THROTTLE_ALERT_MS }")()

let passed = 0
function test(name, fn) {
  try { fn(); passed++ } catch (e) { console.error("FAIL " + name + "\n  " + e.message); process.exitCode = 1 }
}

// Eighteen real kernel lines from six boots of a Dell Inspiron 7347 on BIOS
// A00: every boot, the firmware left the same machine check behind.
const REAL = fs.readFileSync(path.join(__dirname, "fixtures", "mce-six-boots.jsonl"), "utf8")
const BOOT = "a".repeat(32)
const DAY = 24 * 3600 * 1000

function line(message, ms, boot) {
  return JSON.stringify({ MESSAGE: message, _BOOT_ID: boot || BOOT, __REALTIME_TIMESTAMP: String(ms * 1000) })
}

// ---- classify

test("a machine check is one CPU event; its continuation lines are not", () => {
  assert.deepStrictEqual(M.classify("mce: [Hardware Error]: CPU 0: Machine Check: 0 Bank 6: ae0000000040110a"), { kind: "cpu", serious: false })
  assert.strictEqual(M.classify("mce: [Hardware Error]: TSC 0 ADDR fef86f00 MISC 38a0000086 "), null)
  assert.strictEqual(M.classify("mce: [Hardware Error]: PROCESSOR 0:40651 TIME 1797504150 SOCKET 0 APIC 0 microcode 0"), null)
  assert.strictEqual(M.classify("mce: 3 Machine check events logged").kind, "cpu")
})

test("memory errors: corrected is not serious, uncorrected is", () => {
  assert.deepStrictEqual(M.classify("EDAC MC0: 1 CE memory read error on CPU_SrcID#0_Ha#0_Chan#1_DIMM#0"), { kind: "memory", serious: false })
  assert.deepStrictEqual(M.classify("EDAC MC0: 1 UE memory read error on CPU_SrcID#0"), { kind: "memory", serious: true })
  assert.strictEqual(M.classify("EDAC MC: Ver: 3.0.0"), null)
})

test("disk errors, but not from loop devices or empty optical drives", () => {
  assert.strictEqual(M.classify("I/O error, dev sda, sector 123456 op 0x0:(READ) flags 0x0 phys_seg 1 prio class 2").kind, "disk")
  assert.strictEqual(M.classify("I/O error, dev nvme0n1, sector 99 op 0x1:(WRITE)").kind, "disk")
  assert.strictEqual(M.classify("I/O error, dev loop3, sector 0 op 0x0:(READ)"), null)
  assert.strictEqual(M.classify("I/O error, dev sr0, sector 0 op 0x0:(READ)"), null)
  assert.strictEqual(M.classify("ata1.00: failed command: READ FPDMA QUEUED").kind, "disk")
  assert.strictEqual(M.classify("nvme nvme0: I/O 12 QID 3 timeout, aborting").kind, "disk")
  assert.strictEqual(M.classify("nvme nvme0: resetting controller").kind, "disk")
})

test("PCIe: corrected errors are not serious", () => {
  assert.deepStrictEqual(M.classify("pcieport 0000:00:1c.0: PCIe Bus Error: severity=Corrected, type=Physical Layer, (Receiver ID)"), { kind: "pcie", serious: false })
  assert.deepStrictEqual(M.classify("pcieport 0000:00:01.0: PCIe Bus Error: severity=Uncorrected (Non-Fatal), type=Transaction Layer"), { kind: "pcie", serious: true })
  assert.strictEqual(M.classify("acpi PNP0A08:00: _OSC: OS now controls [PCIeHotplug SHPCHotplug AER PCIeCapability]"), null)
})

test("USB, GPU, freezes and firmware-reported errors", () => {
  assert.strictEqual(M.classify("usb 1-2: device descriptor read/64, error -71").kind, "usb")
  assert.strictEqual(M.classify("usb usb1-port3: unable to enumerate USB device").kind, "usb")
  assert.strictEqual(M.classify("usb usb2-port1: over-current condition").kind, "usb")
  assert.strictEqual(M.classify("usb 1-2: USB disconnect, device number 5"), null)
  assert.strictEqual(M.classify("i915 0000:00:02.0: [drm] GPU HANG: ecode 9:1:85dffffb, in Xorg [700]").kind, "gpu")
  assert.strictEqual(M.classify("amdgpu 0000:03:00.0: amdgpu: ring gfx_0.0.0 timeout, signaled seq=1, emitted seq=3").kind, "gpu")
  assert.strictEqual(M.classify("watchdog: BUG: soft lockup - CPU#2 stuck for 23s! [kworker/2:1:123]").kind, "freeze")
  assert.strictEqual(M.classify("{1}[Hardware Error]: Hardware error from APEI Generic Hardware Error Source: 0").kind, "platform")
})

test("anything else is not an event", () => {
  for (const m of ["", "Linux version 7.3.6", "usb 1-1: new high-speed USB device", null, undefined, 42])
    assert.strictEqual(M.classify(m), null)
})

test("every kind classify returns is listed in KINDS", () => {
  const samples = ["Machine Check:", "Hardware error from APEI", "EDAC MC0: 1 CE", "soft lockup", "GPU HANG", "I/O error, dev sda", "PCIe Bus Error: severity=Corrected", "unable to enumerate USB"]
  for (const s of samples) assert.ok(M.KINDS.includes(M.classify(s).kind), s)
})

test("journalctl's pattern finds every line classify counts", () => {
  const re = new RegExp(M.PATTERN, "i")
  for (const s of ["mce: [Hardware Error]: CPU 0: Machine Check: 0 Bank 6: ae0000000040110a", "EDAC MC0: 1 UE memory read error", "I/O error, dev sda, sector 1", "ata1.00: failed command: READ", "nvme nvme0: I/O 12 QID 3 timeout, aborting", "usb 1-2: device descriptor read/64, error -71", "pcieport 0000:00:1c.0: PCIe Bus Error: severity=Corrected", "watchdog: BUG: soft lockup - CPU#2", "i915: GPU HANG: ecode"])
    assert.ok(re.test(s), s)
})

// ---- the real logs

test("six boots of real logs give six CPU events, newest first", () => {
  const events = M.parseEvents(REAL)
  assert.strictEqual(events.length, 6)
  assert.ok(events.every(e => e.kind === "cpu" && !e.serious))
  for (let i = 1; i < events.length; i++) assert.ok(events[i - 1].time >= events[i].time)
  assert.strictEqual(events[0].message, "mce: [Hardware Error]: CPU 0: Machine Check: 0 Bank 6: ae0000000040110a")
  const g = M.groups(events, M.parseSeen(""))
  assert.strictEqual(g.length, 1)
  assert.strictEqual(g[0].kind, "cpu")
  assert.strictEqual(g[0].total, 6)
  assert.strictEqual(g[0].fresh, 6)
  assert.strictEqual(g[0].boots, 6)
  assert.strictEqual(g[0].last, events[0].time)
})

test("the real logs show the bar until Got it, then hide it", () => {
  const events = M.parseEvents(REAL)
  const none = { ok: true, count: 0, timeMs: 0 }
  const before = M.alert(M.groups(events, M.parseSeen("")), none, M.parseSeen(""), BOOT)
  assert.deepStrictEqual(before, { show: true, count: 6, serious: false, throttled: false })
  const seen = M.parseSeen(M.seenJson(M.acknowledge(events, none, BOOT)))
  const after = M.alert(M.groups(events, seen), none, seen, BOOT)
  assert.deepStrictEqual(after, { show: false, count: 0, serious: false, throttled: false })
  assert.strictEqual(M.groups(events, seen)[0].total, 6, "the card still lists them")
})

test("a new event after Got it shows the bar again, counting only it", () => {
  let events = M.parseEvents(REAL)
  const none = { ok: true, count: 0, timeMs: 0 }
  const seen = M.acknowledge(events, none, BOOT)
  events = M.addEvent(events, M.parseLine(line("EDAC MC0: 1 UE memory read error", seen.time + 5000)))
  const a = M.alert(M.groups(events, seen), none, seen, BOOT)
  assert.deepStrictEqual(a, { show: true, count: 1, serious: true, throttled: false })
})

// ---- parsing

test("bad lines are skipped, not fatal", () => {
  const text = ["not json", "{broken", JSON.stringify({ MESSAGE: 5 }), JSON.stringify({ MESSAGE: "Machine Check:" }),
    line("Machine Check: 0 Bank 1", 1000), ""].join("\n")
  const events = M.parseEvents(text)
  assert.strictEqual(events.length, 1, "only the line with a time counts")
  assert.deepStrictEqual(M.parseEvents(null), [])
  assert.strictEqual(M.parseLine(line("Machine Check:", 1000, "not-a-boot")).boot, "")
})

test("messages are cleaned and cut short", () => {
  assert.strictEqual(M.cleanMessage("a\u0000b\tc\n\nd  e\u001b[31m"), "a b c d e [31m")
  const long = M.cleanMessage("Machine Check: " + "x".repeat(1000))
  assert.strictEqual(long.length, M.MAX_MESSAGE)
  assert.ok(long.endsWith("…"))
})

test("markup-shaped messages stay plain text", () => {
  const e = M.parseLine(line('Machine Check: <img src="https://example.invalid/t">', 1000))
  assert.strictEqual(e.message, 'Machine Check: <img src="https://example.invalid/t">')
})

test("events are bounded", () => {
  const lines = []
  for (let i = 0; i < M.MAX_EVENTS + 50; i++) lines.push(line("Machine Check: " + i, 1000 + i))
  const events = M.parseEvents(lines.join("\n"))
  assert.strictEqual(events.length, M.MAX_EVENTS)
  assert.strictEqual(events[0].time, 1000 + M.MAX_EVENTS + 49, "the newest are kept")
  assert.strictEqual(M.addEvent(events, M.parseLine(line("Machine Check: new", 999999))).length, M.MAX_EVENTS)
  assert.strictEqual(M.addEvent(events, null), events)
})

test("groups follow KINDS order and count boots", () => {
  const text = [line("I/O error, dev sda, sector 1", 5000, "b".repeat(32)), line("Machine Check: 0", 4000),
    line("I/O error, dev sda, sector 2", 6000, "c".repeat(32)), line("I/O error, dev sda, sector 3", 7000, "c".repeat(32))].join("\n")
  const g = M.groups(M.parseEvents(text), { time: 5500, boot: "", throttleMs: 0 })
  assert.deepStrictEqual(g.map(x => x.kind), ["cpu", "disk"])
  assert.strictEqual(g[1].total, 3)
  assert.strictEqual(g[1].boots, 2)
  assert.strictEqual(g[1].fresh, 2)
  assert.strictEqual(g[1].message, "I/O error, dev sda, sector 3")
  assert.strictEqual(g[0].fresh, 0)
})

// ---- seen file

test("the seen file reads back what was written, and rejects junk", () => {
  const s = { time: 1797504150000, boot: BOOT, throttleMs: 1234 }
  assert.deepStrictEqual(M.parseSeen(M.seenJson(s)), s)
  for (const junk of ["", "null", "[]", "{", "x".repeat(5000), '{"time":"-1","boot":"nope","throttleMs":"x"}'])
    assert.deepStrictEqual(M.parseSeen(junk), { time: 0, boot: "", throttleMs: 0 }, junk.slice(0, 20))
  assert.strictEqual(M.seenJson({ time: 1.7, boot: "bad; rm -rf /", throttleMs: -5 }), '{"time":1,"boot":"","throttleMs":0}')
})

// ---- thermal throttling

const THROTTLE = [
  "/sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_count:3",
  "/sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_max_time_ms:900",
  "/sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_total_time_ms:2000",
  "/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_count:10",
  "/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_total_time_ms:70000",
  "/sys/devices/system/cpu/cpu1/thermal_throttle/core_throttle_count:4",
  "/sys/devices/system/cpu/cpu1/thermal_throttle/core_throttle_total_time_ms:2500",
  "/sys/devices/system/cpu/cpu1/thermal_throttle/package_throttle_count:10",
  "/sys/devices/system/cpu/cpu1/thermal_throttle/package_throttle_total_time_ms:70000"
].join("\n")

test("throttle counters: cores add up, the package counts once", () => {
  assert.deepStrictEqual(M.parseThrottle(THROTTLE), { ok: true, count: 17, timeMs: 70000 })
  assert.deepStrictEqual(M.parseThrottle(""), { ok: false, count: 0, timeMs: 0 })
  assert.deepStrictEqual(M.parseThrottle("thermal_throttle/core_throttle_count:abc"), { ok: false, count: 0, timeMs: 0 })
})

test("throttling shows the bar past a minute, and Got it resets it within the boot", () => {
  const t = M.parseThrottle(THROTTLE)
  const none = M.parseSeen("")
  assert.strictEqual(M.alert([], t, none, BOOT).throttled, true)
  const seen = M.acknowledge([], t, BOOT)
  assert.strictEqual(M.alert([], t, seen, BOOT).show, false)
  assert.strictEqual(M.freshThrottleMs({ ok: true, count: 20, timeMs: 75000 }, seen, BOOT), 5000)
  assert.strictEqual(M.freshThrottleMs(t, seen, "d".repeat(32)), 70000, "a new boot starts over")
  assert.strictEqual(M.alert([], { ok: true, count: 1, timeMs: 59999 }, none, BOOT).show, false)
})

// ---- firmware

test("firmware date and age", () => {
  const f = M.parseFirmware("Dell Inc.\nA13\n06/23/2020")
  assert.deepStrictEqual(f, { ok: true, vendor: "Dell Inc.", version: "A13", date: Date.UTC(2020, 5, 23) })
  assert.strictEqual(M.ageYears(f.date, Date.UTC(2026, 11, 18)), 6)
  assert.strictEqual(M.ageYears(f.date, f.date - 1), 0)
  assert.strictEqual(M.parseFirmware("X\nY\n13/40/2020").date, 0)
  assert.strictEqual(M.parseFirmware("").ok, false)
  assert.strictEqual(M.parseFirmware("V\n" + "9".repeat(500) + "\n").version.length, 64)
})

// ---- status output

test("the status output splits into its parts", () => {
  const S = M.SECTION
  const parts = M.splitStatus(['{"time":5}', S, BOOT, S, "Dell Inc.\nA13\n06/23/2020", S, THROTTLE].join("\n"))
  assert.strictEqual(M.parseSeen(parts.seen).time, 5)
  assert.strictEqual(parts.bootId, BOOT)
  assert.strictEqual(M.parseFirmware(parts.firmware).version, "A13")
  assert.strictEqual(M.parseThrottle(parts.throttle).count, 17)
  assert.deepStrictEqual(M.splitStatus(""), { seen: "", bootId: "", firmware: "", throttle: "" })
})

test("durations", () => {
  assert.deepStrictEqual(M.duration(70000), { unit: "min", a: 1, b: 10 })
  assert.deepStrictEqual(M.duration(4000), { unit: "s", a: 4, b: 0 })
  assert.deepStrictEqual(M.duration(3 * 3600 * 1000 + 59 * 60 * 1000), { unit: "h", a: 3, b: 59 })
  assert.deepStrictEqual(M.duration(-5), { unit: "s", a: 0, b: 0 })
})

console.log(passed + " tests passed")
