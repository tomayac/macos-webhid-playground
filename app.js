/*
 * SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Thomas Steiner
 */

// Each demo card matches one HID collection of the MacBook's sensor
// coprocessor. These three stream without any native process waking them.
const CARDS = {
  lid: { usagePage: 0x20, usage: 0x8a, onReport: onLidReport },
  light: { usagePage: 0xff00, usage: 0x04, onReport: onLightReport },
  motion: {
    usagePage: 0xff0c,
    usage: 0x01,
    onReport: onMotionReport,
    onAttach: onMotionAttach,
  },
};

const $ = (card, selector) => document.querySelector(`#${card} ${selector}`);

const hex = (reportId, data) =>
  [
    ...(reportId ? [reportId] : []),
    ...new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  ]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');

const time = (date) =>
  date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

const matches = (device, { usagePage, usage }) =>
  device.collections.some(
    (c) => c.usagePage === usagePage && c.usage === usage,
  );

// Connection handling

const attached = new Map(); // card name -> `HIDDevice`

async function attach(name, device) {
  if (attached.get(name) === device) return;
  const card = CARDS[name];
  const button = $(name, '.connect');
  try {
    if (!device.opened) await device.open();
  } catch (error) {
    button.textContent = 'Failed, retry';
    console.error(error);
    return;
  }
  attached.set(name, device);
  device.addEventListener('inputreport', (event) => {
    card.onReport(event);
    // The raw view only refreshes while it is open.
    const raw = $(name, '.raw');
    if (raw.closest('details').open) {
      raw.textContent = hex(event.reportId, event.data);
    }
  });
  button.textContent = 'Connected';
  button.disabled = true;
  card.onAttach?.();
}

async function connect(name) {
  const { usagePage, usage } = CARDS[name];
  try {
    const [device] = await navigator.hid.requestDevice({
      filters: [{ usagePage, usage }],
    });
    if (device) await attach(name, device);
  } catch (error) {
    console.error(error);
  }
}

async function reconnectGranted() {
  for (const device of await navigator.hid.getDevices()) {
    for (const [name, card] of Object.entries(CARDS)) {
      if (matches(device, card)) await attach(name, device);
    }
  }
}

function checkSupport() {
  const support = document.querySelector('#support');
  if (!('hid' in navigator)) {
    support.textContent =
      'This browser does not support WebHID. Open the page in Chrome or Edge on a MacBook with Apple silicon.';
    support.hidden = false;
    for (const button of document.querySelectorAll('.connect')) {
      button.disabled = true;
    }
    return false;
  }
  // `userAgentData.platform` can be an empty string, so fall back on falsy.
  const platform = navigator.userAgentData?.platform || navigator.platform;
  if (!/mac/i.test(platform)) {
    support.textContent =
      'These sensors exist only on MacBooks with Apple silicon, so the device chooser will likely be empty here.';
    support.hidden = false;
  }
  return true;
}

// Lid angle

const lid = { min: Infinity, max: -Infinity, audio: null };
// The hinge sits mid-drawing so the lid fits at every angle up to 180°.
const HINGE = { x: 160, y: 168 };
const LID_LENGTH = 140;

function onLidReport({ reportId, data }) {
  if (reportId !== 1 || data.byteLength < 2) return;
  // A 9-bit field: whole degrees from 0 to 360.
  const angle = data.getUint16(0, true) & 0x1ff;
  lid.min = Math.min(lid.min, angle);
  lid.max = Math.max(lid.max, angle);
  $('lid', '.value').textContent = angle;
  $('lid', '.min').textContent = `${lid.min}°`;
  $('lid', '.max').textContent = `${lid.max}°`;
  $('lid', '.state').textContent =
    angle <= 2
      ? 'Closed'
      : angle < 30
        ? 'Nearly closed'
        : angle <= 135
          ? 'Open'
          : 'Wide open';
  drawLid(angle);
  playLid(angle);
}

function drawLid(angle) {
  const radians = (Math.min(angle, 180) * Math.PI) / 180;
  const x = HINGE.x + LID_LENGTH * Math.cos(radians);
  const y = HINGE.y - 2 - LID_LENGTH * Math.sin(radians);
  const line = $('lid', '.lid');
  line.setAttribute('x2', x.toFixed(1));
  line.setAttribute('y2', y.toFixed(1));
  const r = 50;
  const ax = HINGE.x + r * Math.cos(radians);
  const ay = HINGE.y - r * Math.sin(radians);
  $('lid', '.arc').setAttribute(
    'd',
    angle
      ? `M ${HINGE.x} ${HINGE.y} L ${HINGE.x + r} ${HINGE.y} A ${r} ${r} 0 0 0 ${ax.toFixed(1)} ${ay.toFixed(1)} Z`
      : '',
  );
}

function playLid(angle) {
  if (!lid.audio) return;
  const { context, oscillator, gain } = lid.audio;
  // Four octaves across 0 to 180 degrees, silent when closed.
  const frequency = 110 * 2 ** (Math.min(angle, 180) / 45);
  oscillator.frequency.setTargetAtTime(frequency, context.currentTime, 0.05);
  gain.gain.setTargetAtTime(angle ? 0.12 : 0, context.currentTime, 0.05);
}

function toggleTheremin(on) {
  if (on && !lid.audio) {
    const context = new AudioContext();
    const oscillator = new OscillatorNode(context, { type: 'triangle' });
    const gain = new GainNode(context, { gain: 0 });
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    lid.audio = { context, oscillator, gain };
  } else if (!on && lid.audio) {
    lid.audio.context.close();
    lid.audio = null;
  }
}

// Ambient light

const light = { history: [], scheme: null };
const LIGHT_HISTORY = 600; // A minute at 10 reports per second.

// Positions on a log scale from 0.1 to 100,000 lux.
const luxToPosition = (lux) =>
  Math.min(1, Math.max(0, (Math.log10(Math.max(lux, 0.1)) + 1) / 6));

function onLightReport({ data }) {
  if (data.byteLength < 73) return;
  const lux = data.getFloat32(40, true);
  const channels = [20, 24, 28, 32, 36].map((o) => data.getUint32(o, true));
  const kelvin = data.getFloat32(69, true);
  const dark = channels.every((c) => c === 0) && lux === 0;
  $('light', '.lid-closed').hidden = !dark;

  $('light', '.value').textContent =
    lux >= 100 ? Math.round(lux).toLocaleString() : lux.toFixed(1);
  $('light', '.meter-fill').style.left =
    `calc(${luxToPosition(lux) * 100}% - 2px)`;

  const peak = Math.max(...channels, 1);
  $('light', '.channels')
    .querySelectorAll('span')
    .forEach((bar, i) => {
      bar.style.height = `${Math.max(4, (channels[i] / peak) * 100)}%`;
    });

  if (kelvin >= 1000 && kelvin <= 20000) {
    $('light', '.cct-value').textContent = `${Math.round(kelvin / 50) * 50} K`;
    $('light', '.swatch').style.background = kelvinToRgb(kelvin);
  } else {
    $('light', '.cct-value').textContent = '–';
    $('light', '.swatch').style.background = '';
  }

  light.history.push(lux);
  if (light.history.length > LIGHT_HISTORY) light.history.shift();
  drawSparkline();
  adaptScheme(lux, dark);
}

function drawSparkline() {
  const canvas = $('light', '.spark');
  const dpr = devicePixelRatio;
  const w = (canvas.width = canvas.clientWidth * dpr);
  const h = (canvas.height = canvas.clientHeight * dpr);
  const ctx = canvas.getContext('2d');
  const style = getComputedStyle(document.documentElement);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = style.getPropertyValue('--line');
  ctx.lineWidth = dpr;
  ctx.strokeRect(0, 0, w, h);
  ctx.strokeStyle = style.getPropertyValue('--accent');
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  light.history.forEach((lux, i) => {
    const x = (i / (LIGHT_HISTORY - 1)) * w;
    const y = h - luxToPosition(lux) * (h - 4 * dpr) - 2 * dpr;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

function adaptScheme(lux, dark) {
  const root = document.documentElement;
  if (!$('light', '.adapt').checked || dark) {
    delete root.dataset.scheme;
    light.scheme = null;
    return;
  }
  // Hysteresis keeps the page from flickering around the threshold.
  if (lux < 20) light.scheme = 'dark';
  else if (lux > 60) light.scheme = 'light';
  if (light.scheme) root.dataset.scheme = light.scheme;
}

// Approximates the color of a black body at `kelvin`, after Tanner Helland.
function kelvinToRgb(kelvin) {
  const t = kelvin / 100;
  const clamp = (v) => Math.round(Math.min(255, Math.max(0, v)));
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b =
    t >= 66
      ? 255
      : t <= 19
        ? 0
        : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return `rgb(${clamp(r)} ${clamp(g)} ${clamp(b)})`;
}

// Motion state

const motion = {
  active: null,
  movedAt: null,
  pickups: 0,
  connectedAt: null,
  lastReportAt: null,
};
// The state report arrives every 2.5 seconds, so a longer gap means silence.
const MOTION_QUIET_MS = 8000;

function onMotionAttach() {
  motion.connectedAt = performance.now();
  $('motion', '.status-text').textContent = 'Connected, waiting';
}

// The cma report descriptor declares report ID 0 (`85 00`), which HID does
// not allow. Some Chrome versions (Stable 159) then treat the first byte as a
// report ID and strip it, while others (Canary 161) deliver the whole report.
// Putting the stripped byte back gives the same 5 bytes in both.
function wholeReport({ reportId, data }) {
  if (!reportId) return data;
  const bytes = new Uint8Array(data.byteLength + 1);
  bytes[0] = reportId;
  bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 1);
  return new DataView(bytes.buffer);
}

function onMotionReport(event) {
  const data = wholeReport(event);
  if (data.byteLength < 5) return;
  motion.lastReportAt = performance.now();
  $('motion', '.quiet').hidden = true;
  const type = data.getUint8(0);
  if (type === 0x03) {
    // Periodic state, also sent when it changes: 1 still, 2 moved recently
    // and settling, 4 moving right now.
    const value = data.getUint8(4);
    if (value in MOTION_STATES) showMotion(MOTION_STATES[value]);
    else showMotion({ view: 'other', label: `State ${value}` });
  } else if (type === 0x50) {
    // A change of state: a non-zero payload when motion starts.
    const moving = [1, 2, 3, 4].some((i) => data.getUint8(i) !== 0);
    showMotion(moving ? MOTION_STATES[4] : MOTION_STATES[1]);
  }
}

// `view` styles the card, and `active` says whether the laptop counts as in
// motion for pickups and durations (settling still counts).
const MOTION_STATES = {
  1: { view: 'still', label: 'Still', active: false },
  2: { view: 'settling', label: 'Settling', active: true },
  4: { view: 'moving', label: 'Moving', active: true },
};

// Says so when a connected sensor stops reporting, so silence is visible.
function checkMotionQuiet() {
  if (!motion.connectedAt) return;
  const since = motion.lastReportAt ?? motion.connectedAt;
  const quiet = performance.now() - since;
  const notice = $('motion', '.quiet');
  notice.hidden = quiet < MOTION_QUIET_MS;
  if (!notice.hidden) {
    notice.textContent = `No reports from cma for ${Math.round(quiet / 1000)} s. The sensor normally reports every 2.5 seconds.`;
  }
}

function showMotion({ view, label, active }) {
  // Always show the latest report, even when the tracked state stays the same.
  $('motion', '.status').dataset.state = view;
  $('motion', '.status-text').textContent = label;
  // Unknown values only change the label. Moving and settling both count as
  // motion, so switching between them does not count as a new pickup.
  if (active === undefined || active === motion.active) return;
  const wasActive = motion.active;
  motion.active = active;
  const now = new Date();

  if (active) {
    motion.movedAt = now;
    motion.pickups++;
    $('motion', '.pickups').textContent = motion.pickups;
    $('motion', '.since').textContent = '–';
    log('Started moving', now);
  } else {
    $('motion', '.since').textContent = time(now);
    if (wasActive && motion.movedAt) {
      const seconds = Math.round((now - motion.movedAt) / 1000);
      $('motion', '.duration').textContent = `${seconds} s`;
      log(`Still again after ${seconds} s`, now);
    } else {
      log('Still', now);
    }
  }
}

function log(text, date) {
  const item = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = text;
  const stamp = document.createElement('time');
  stamp.dateTime = date.toISOString();
  stamp.textContent = time(date);
  item.append(label, stamp);
  $('motion', '.log').prepend(item);
}

// Start-up

if (checkSupport()) {
  for (const name of Object.keys(CARDS)) {
    $(name, '.connect').addEventListener('click', () => connect(name));
  }
  $('lid', '.theremin').addEventListener('change', (event) =>
    toggleTheremin(event.target.checked),
  );
  navigator.hid.addEventListener('disconnect', ({ device }) => {
    for (const [name, attachedDevice] of attached) {
      if (attachedDevice === device) {
        attached.delete(name);
        if (name === 'motion') motion.connectedAt = null;
        const button = $(name, '.connect');
        button.textContent = 'Connect';
        button.disabled = false;
      }
    }
  });
  reconnectGranted();
  setInterval(checkMotionQuiet, 1000);
}
drawLid(0);
