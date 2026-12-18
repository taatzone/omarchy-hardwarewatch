# Hardware Watch

An Omarchy bar widget that stays out of your bar while your machine is healthy, and shows up when the kernel reports hardware trouble. Click it to see what happened, in plain words.

![Hardware Watch demo](demo.gif)

Linux writes hardware errors to the kernel log, where almost nobody looks. A processor can log the same machine check on every boot for years without anyone noticing. Hardware Watch reads that log for you and tells you about:

- **Processor errors** (machine checks), including the ones the firmware leaves at startup
- **Errors the firmware reports** (APEI)
- **Memory errors** (EDAC), corrected and uncorrected
- **Freezes**: a processor core stuck for many seconds
- **Graphics hangs**: the GPU stopped responding and was reset
- **Disk errors**: failed reads and writes, SATA and NVMe trouble
- **PCIe bus errors**
- **USB faults**: devices that can't connect, or draw too much power
- **Thermal throttling**: when your CPU spends over a minute slowed down to keep cool

The card also shows your BIOS version and how old it is.

Each problem comes with what it usually means and what to do about it, along with the kernel's own line. Uncorrected errors show in your theme's urgent color.

**Got it** hides the icon again until something new happens. The card still lists everything from the last 30 days.

## Install

```bash
omarchy plugin add https://github.com/taatzone/omarchy-hardwarewatch --enable
```

The first time it runs, it shows anything already in the last 30 days of the log. Press **Got it** once you've read it.

Bind a key to open the card, even while the icon is hidden:

```
omarchy-shell io.github.taatzone.hardwarewatch toggle
```

or to press Got it without opening it:

```
omarchy-shell io.github.taatzone.hardwarewatch gotIt
```

## What it runs

Nothing leaves your machine. When the shell starts, it runs fixed commands with no user input in them:

- `journalctl _TRANSPORT=kernel --since=-30d -g <pattern>` once, to find hardware errors in the last 30 days of the kernel log. It's stopped after 30 seconds.
- `journalctl -f _TRANSPORT=kernel -g <pattern>`, which then waits for new matching lines. It sleeps until the kernel writes one, so it costs nothing while all is well.
- A short `sh` script, when the shell starts, every 5 minutes, and when the card opens. It reads this boot's ID, the BIOS vendor, version and date from `/sys/class/dmi/id`, the CPU's throttle counters from `/sys/devices/system/cpu/cpu*/thermal_throttle/`, and the Got it file. It's stopped after 8 seconds.

The pattern is `PATTERN` in [Model.js](Model.js).

The one file it writes is `~/.local/state/io.github.taatzone.hardwarewatch/seen.json` (under `$XDG_STATE_HOME` if you set it). It holds the time of the newest error you've seen, this boot's ID and the throttle time when you pressed Got it.

The kernel log is part of the system journal. Your user can read it if it's in the `wheel` or `systemd-journal` group, and Omarchy's default user is in `wheel`. If it can't, the card says so.

## Tests

```bash
node tests/model.test.js
```

The tests include real kernel lines from six boots of a Dell Inspiron 7347, which logged the same firmware machine check on every boot until a BIOS update fixed it.

## Remove

```bash
omarchy plugin remove io.github.taatzone.hardwarewatch
rm -rf ~/.local/state/io.github.taatzone.hardwarewatch
```

## License

MIT
