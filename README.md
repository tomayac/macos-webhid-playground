<!--
  SPDX-License-Identifier: Apache-2.0
  Copyright 2026 Thomas Steiner
-->

# macOS WebHID playground

Demos that read a MacBook's built-in sensors from a web page with
[WebHID](https://developer.mozilla.org/docs/Web/API/WebHID_API).

**Live demo:** https://tomayac.github.io/macos-webhid-playground/

Apple silicon MacBooks route several sensors through an always-on sensor
coprocessor (SPU) that macOS exposes as HID devices. Three of them stream data
on their own, so a page can read them after the user picks them in the WebHID
device chooser:

| Sensor        | Chooser name | HID usage         | What the demo shows                                                               |
| ------------- | ------------ | ----------------- | --------------------------------------------------------------------------------- |
| Lid angle     | `las`        | `0x20` / `0x8A`   | A live side view of the lid, and a lid-controlled theremin                        |
| Ambient light | `als`        | `0xFF00` / `0x04` | Lux, five raw channels, color temperature, and a page theme that follows the room |
| Motion state  | `cma`        | `0xFF0C` / `0x01` | Still or moving, with a log of pickups                                            |

## Report layouts

- **Lid angle:** input report 1 carries a 9-bit hinge angle in whole degrees (0
  to 360), about 10 times per second. It reads 0 when the lid is closed.
- **Ambient light:** a 122-byte report about 10 times per second. Bytes 20 to 39
  hold five raw channels as 32-bit unsigned integers, byte 40 holds lux as a
  32-bit float, and byte 69 holds a float that tracks color temperature in
  kelvin. Everything reads 0 while the lid is closed.
- **Motion state:** 5-byte event reports. Type `0x03` arrives every 2.5 seconds
  and whenever the state changes. Byte 4 is 1 while still, 4 while moving right
  now, and 2 for a few seconds after motion pauses, before it drops back to 1.
  Holding the laptop perfectly steady in the air also reads as still, so the
  state tracks movement, not position. Type `0x50` marks a change, with a
  non-zero payload when motion starts. Other types (`0x02`, `0x1D`, `0x36`) are
  not yet understood. The report descriptor declares report ID 0 (`85 00`),
  which HID does not allow. Chrome 159 treats it as a real report ID and moves
  the first byte into `reportId`, while Chrome 161 delivers the whole report, so
  the page puts a non-zero `reportId` back in front.

## Limitations

- The formats are undocumented and were worked out by experiment on a Mac16,12
  (M4) running macOS 27.2. Other models or macOS versions may differ.
- The accelerometer and gyroscope on the same chip (`accel` and `gyro`) are
  readable over WebHID too, but they stay idle until a native process wakes them
  through the I/O Registry, which a web page cannot do.
- WebHID needs a Chromium-based browser and a secure context.

## Running locally

Serve the folder over `http://localhost` (or any HTTPS origin), for example:

```bash
python3 -m http.server 8000
```

## License

Apache 2.0, see [LICENSE](LICENSE).
