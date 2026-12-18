import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Hardware Watch: stays out of the bar while the machine is healthy, and
// appears when the kernel reports hardware trouble: processor machine checks,
// memory (EDAC) errors, freezes, graphics hangs, disk and PCIe errors, USB
// faults, or long thermal throttling. Click it for what each one means.
// "Got it" hides it again until something new happens.
//
// Everything comes from the kernel log and /sys; nothing leaves the machine.
// When the shell starts it scans the last 30 days of the kernel log once,
// then a `journalctl -f` waits for new matching lines (it sleeps until the
// kernel writes one). The throttle counters and the "Got it" file are read
// again every 5 minutes. The only file it writes is the "Got it" file, in
// $XDG_STATE_HOME/io.github.taatzone.hardwarewatch/.
BarWidget {
  id: root
  moduleName: "io.github.taatzone.hardwarewatch"

  readonly property string chipIcon: "\u{F061A}"
  readonly property string heatIcon: "\u{F0E01}"
  readonly property var formatLocale: Qt.locale(Commons.I18n.formatLocale)

  // "loading" until the first scan finishes, then "ready" or "unreadable".
  property string status: "loading"
  property bool journalReadable: true
  property var events: []
  property var seen: Model.parseSeen("")
  property string currentBoot: ""
  property var throttle: ({ ok: false, count: 0, timeMs: 0 })
  property var firmware: ({ ok: false, vendor: "", version: "", date: 0 })
  property bool popupOpen: false

  readonly property var groupList: Model.groups(events, seen)
  readonly property var verdict: Model.alert(groupList, throttle, seen, currentBoot)

  // Hidden while there is nothing new, except while its card is open (from
  // the IPC call below, say).
  visible: verdict.show || popupOpen
  implicitWidth: visible ? button.implicitWidth : 0
  implicitHeight: button.implicitHeight

  // Open, close or toggle the card from a key, even while the icon is hidden,
  // or press Got it:
  //   omarchy-shell io.github.taatzone.hardwarewatch toggle
  //   omarchy-shell io.github.taatzone.hardwarewatch gotIt
  readonly property bool opened: popupOpen
  function open() { popupOpen = true }
  function close() { popupOpen = false }
  function toggle() { popupOpen = !popupOpen }
  function reloadStatus() { root.readStatus() }

  Commons.ShellIpc {
    target: "io.github.taatzone.hardwarewatch"
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function gotIt(): void { root.acknowledge() }
  }

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function durationText(ms) {
    var d = Model.duration(ms)
    if (d.unit === "s") return strings.t("duration.s").arg(Commons.I18n.formatNumber(d.a))
    return strings.t("duration." + d.unit).arg(Commons.I18n.formatNumber(d.a)).arg(Commons.I18n.formatNumber(d.b))
  }

  function dateText(ms) {
    return ms > 0 ? new Date(ms).toLocaleDateString(root.formatLocale, Locale.ShortFormat) : ""
  }

  // ---- Reading. Fixed commands only: nothing is interpolated.

  // The "Got it" file, this boot's ID, the firmware, the throttle counters,
  // and whether the kernel log can be read at all.
  Process {
    id: statusProcess
    command: ["timeout", "-k", "1", "8", "sh", "-c",
      "f=\"${XDG_STATE_HOME:-$HOME/.local/state}/io.github.taatzone.hardwarewatch/seen.json\"; " +
      "[ -f \"$f\" ] && head -c 4096 -- \"$f\"; printf '\\n%s\\n' '" + Model.SECTION + "'; " +
      "cat /proc/sys/kernel/random/boot_id; printf '%s\\n' '" + Model.SECTION + "'; " +
      "d=/sys/class/dmi/id; for x in bios_vendor bios_version bios_date; do printf '%s\\n' \"$(head -n 1 \"$d/$x\" 2>/dev/null | head -c 128)\"; done; " +
      "printf '%s\\n' '" + Model.SECTION + "'; " +
      "grep -r . /sys/devices/system/cpu/cpu*/thermal_throttle/ 2>/dev/null | head -n 4096; " +
      "printf '%s\\n' '" + Model.SECTION + "'; " +
      "[ -n \"$(journalctl -q -n 1 _TRANSPORT=kernel -o cat 2>/dev/null)\" ] && echo readable"]
    stdout: StdioCollector {
      onStreamFinished: {
        var parts = Model.splitStatus(text)
        root.seen = Model.parseSeen(parts.seen)
        root.currentBoot = parts.bootId
        root.firmware = Model.parseFirmware(parts.firmware)
        root.throttle = Model.parseThrottle(parts.throttle)
        root.journalReadable = text.indexOf("\n" + Model.SECTION + "\nreadable") >= 0
        if (!root.journalReadable && root.status !== "loading") root.status = "unreadable"
      }
    }
  }

  function readStatus() {
    if (!statusProcess.running) statusProcess.running = true
  }

  // The first scan: the last 30 days, newest 5000 matching lines at most.
  Process {
    id: scanProcess
    command: ["timeout", "-k", "1", "30", "journalctl", "--no-pager", "-q", "_TRANSPORT=kernel",
      "--since=-" + Model.DAYS + "d", "-n", "5000", "-o", "json",
      "--output-fields=MESSAGE,_BOOT_ID", "--case-sensitive=false", "-g", Model.PATTERN]
    stdout: StdioCollector {
      onStreamFinished: {
        root.events = Model.parseEvents(text)
        root.status = root.journalReadable ? "ready" : "unreadable"
        followProcess.running = true
      }
    }
  }

  // New lines as the kernel writes them. journalctl sleeps until one comes.
  Process {
    id: followProcess
    command: ["journalctl", "--no-pager", "-q", "-f", "-n", "0", "_TRANSPORT=kernel", "-o", "json",
      "--output-fields=MESSAGE,_BOOT_ID", "--case-sensitive=false", "-g", Model.PATTERN]
    stdout: SplitParser {
      onRead: function(line) { root.events = Model.addEvent(root.events, Model.parseLine(line)) }
    }
    // If journalctl ever stops (the journal restarting, say), start again in a minute.
    onExited: followRestart.running = true
  }

  Timer {
    id: followRestart
    interval: 60000
    onTriggered: if (!followProcess.running) followProcess.running = true
  }

  // Throttle counters move while the machine runs; "Got it" can come from
  // another monitor's bar.
  Timer {
    interval: 300000
    repeat: true
    running: root.status !== "loading"
    onTriggered: root.readStatus()
  }

  // ---- "Got it": remember the newest event and today's throttle time.
  Process {
    id: saveProcess
    command: []
    onExited: root.broadcast("reloadStatus")
  }

  function acknowledge() {
    var next = Model.acknowledge(root.events, root.throttle, root.currentBoot)
    root.seen = next
    // The JSON comes from Model.seenJson: numbers and a hex boot ID only.
    // It is passed as an argument, never spliced into the script.
    saveProcess.command = ["timeout", "-k", "1", "8", "sh", "-c",
      "d=\"${XDG_STATE_HOME:-$HOME/.local/state}/io.github.taatzone.hardwarewatch\"; " +
      "mkdir -p -- \"$d\" && printf '%s\\n' \"$1\" > \"$d/seen.json.tmp\" && mv -f -- \"$d/seen.json.tmp\" \"$d/seen.json\"",
      "sh", Model.seenJson(next)]
    saveProcess.running = true
    root.popupOpen = false
  }

  Component.onCompleted: {
    readStatus()
    scanProcess.running = true
  }

  onPopupOpenChanged: if (popupOpen) readStatus()

  // ---- Bar
  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    active: root.verdict.serious
    text: root.verdict.count > 0 ? root.chipIcon + " " + Commons.I18n.formatNumber(root.verdict.count)
        : root.verdict.throttled ? root.heatIcon
        : root.chipIcon
    tooltipText: root.verdict.count > 0 ? strings.tn("tooltip.new", root.verdict.count).arg(Commons.I18n.formatNumber(root.verdict.count))
               : root.verdict.throttled ? strings.t("tooltip.throttled")
               : strings.t("title")
    onPressed: function(mouseButton) { root.popupOpen = !root.popupOpen }
  }

  // ---- Card
  component Label: Text {
    textFormat: Text.PlainText
    color: Commons.Color.popups.text
    font.family: Style.font.family
    font.pixelSize: Style.font.body
    wrapMode: Text.Wrap
  }

  component Caption: Label {
    color: Commons.Color.muted
    font.pixelSize: Style.font.caption
  }

  component Divider: Rectangle {
    width: parent ? parent.width : 0
    height: 1
    color: Qt.rgba(Commons.Color.popups.text.r, Commons.Color.popups.text.g, Commons.Color.popups.text.b, 0.12)
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(340))
    contentHeight: popup.fittedContentHeight(column.implicitHeight, Style.space(620))

    Flickable {
      id: flick
      anchors.fill: parent
      contentWidth: width
      contentHeight: column.implicitHeight
      // Scroll only when the card is too tall to fit, so a tap on a touchpad
      // that moves a little can't turn into a flick and swallow a click.
      interactive: contentHeight > height
      clip: true
      boundsBehavior: Flickable.StopAtBounds

      Column {
        id: column
        width: flick.width
        spacing: Style.space(10)

        Label {
          width: parent.width
          text: strings.t("title")
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Label {
          visible: root.status !== "ready" || root.groupList.length === 0
          width: parent.width
          color: root.status === "unreadable" ? Commons.Color.warning : Commons.Color.muted
          text: root.status === "loading" ? strings.t("loading")
              : root.status === "unreadable" ? strings.t("unreadable")
              : strings.tn("allClear", Model.DAYS).arg(Commons.I18n.formatNumber(Model.DAYS))
        }

        // One block per kind of problem, newest line last.
        Repeater {
          model: root.status === "ready" ? root.groupList : []
          delegate: Column {
            required property var modelData
            width: column.width
            spacing: Style.space(3)

            Item {
              width: parent.width
              implicitHeight: titleText.implicitHeight
              Label {
                id: titleText
                anchors.left: parent.left
                anchors.right: freshText.left
                anchors.rightMargin: Style.space(8)
                text: strings.t("kind." + modelData.kind + ".title")
                font.bold: true
                color: modelData.serious ? Commons.Color.urgent : Commons.Color.popups.text
              }
              Label {
                id: freshText
                anchors.right: parent.right
                visible: modelData.fresh > 0
                wrapMode: Text.NoWrap
                font.pixelSize: Style.font.caption
                color: Commons.Color.warning
                text: strings.tn("group.new", modelData.fresh).arg(Commons.I18n.formatNumber(modelData.fresh))
              }
            }
            Caption {
              width: parent.width
              text: strings.t("group.when")
                .arg(strings.tn("group.times", modelData.total).arg(Commons.I18n.formatNumber(modelData.total)))
                .arg(root.dateText(modelData.last))
                + (modelData.boots > 1 ? " · " + strings.tn("group.boots", modelData.boots).arg(Commons.I18n.formatNumber(modelData.boots)) : "")
            }
            Label {
              width: parent.width
              font.pixelSize: Style.font.bodySmall
              text: strings.t("kind." + modelData.kind + ".body")
            }
            Caption {
              width: parent.width
              font.family: "monospace"
              wrapMode: Text.WrapAnywhere
              text: strings.t("latest").arg(modelData.message)
            }
          }
        }

        Divider {}

        // Thermal throttling this boot.
        Column {
          visible: root.throttle.ok
          width: parent.width
          spacing: Style.space(3)
          Label {
            width: parent.width
            text: strings.t("thermal.title")
            font.bold: true
            color: root.verdict.throttled ? Commons.Color.warning : Commons.Color.popups.text
          }
          Label {
            width: parent.width
            font.pixelSize: Style.font.bodySmall
            color: root.throttle.timeMs > 0 ? Commons.Color.popups.text : Commons.Color.muted
            text: root.throttle.timeMs > 0 ? strings.t("thermal.body").arg(root.durationText(root.throttle.timeMs))
                                           : strings.t("thermal.none")
          }
        }

        // Firmware, and how old it is.
        Column {
          visible: root.firmware.ok
          width: parent.width
          spacing: Style.space(3)
          readonly property int age: Model.ageYears(root.firmware.date, Date.now())
          Label {
            width: parent.width
            text: strings.t("firmware.title")
            font.bold: true
          }
          Label {
            width: parent.width
            font.pixelSize: Style.font.bodySmall
            text: strings.t("firmware.line").arg(root.firmware.version).arg(root.dateText(root.firmware.date))
          }
          Caption {
            visible: parent.age >= Model.OLD_FIRMWARE_YEARS
            width: parent.width
            text: strings.tn("firmware.old", parent.age).arg(Commons.I18n.formatNumber(parent.age))
          }
        }

        Divider { visible: root.verdict.show }

        Row {
          visible: root.verdict.show
          width: parent.width
          spacing: Style.space(10)
          Button {
            id: gotIt
            text: strings.t("gotIt")
            bordered: true
            onClicked: root.acknowledge()
          }
          Caption {
            width: parent.width - gotIt.width - parent.spacing
            anchors.verticalCenter: gotIt.verticalCenter
            text: strings.t("gotIt.hint")
          }
        }

        Caption {
          visible: root.status === "ready" && root.groupList.length > 0
          width: parent.width
          text: strings.tn("window", Model.DAYS).arg(Commons.I18n.formatNumber(Model.DAYS))
        }
      }
    }
  }
}
