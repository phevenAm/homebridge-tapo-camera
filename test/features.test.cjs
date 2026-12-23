const assert = require('node:assert/strict');
const { test } = require('node:test');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const hap = require('hap-nodejs');
const { PlatformAccessory } = require('homebridge/lib/platformAccessory');

const { buildAudioFilter, BASE_AUDIO_FILTER } = require('../dist/audioFilters');
const { PresenceSensor } = require('../dist/presenceSensor');
const { DoorbellListener } = require('../dist/doorbellListener');
const { DetectionPoller, classifyAlarmType } = require('../dist/detectionPoller');
const { OnvifCamera } = require('../dist/onvifCamera');
const { TAPOCamera } = require('../dist/tapoCamera');
const { CameraAccessory, isNetworkError } = require('../dist/cameraAccessory');

const quietLog = Object.assign(() => {}, {
  debug() {}, info() {}, warn() {}, error() {}, prefix: 'test',
});

// ---------------------------------------------------------------- sound

test('sound: no options keeps the old filter exactly', () => {
  assert.equal(BASE_AUDIO_FILTER, 'asetpts=N/SR/TB');
  assert.equal(buildAudioFilter(), 'asetpts=N/SR/TB');
  assert.equal(buildAudioFilter(100, 'off'), 'asetpts=N/SR/TB');
  assert.equal(buildAudioFilter('nonsense', 'nonsense'), 'asetpts=N/SR/TB');
});

test('sound: boost and noise reduction build a chain with no spaces', () => {
  const chain = buildAudioFilter(300, 'medium');
  assert.ok(!/\s/.test(chain), 'camera-ffmpeg splits on spaces');
  assert.ok(chain.startsWith('asetpts=N/SR/TB,'));
  assert.ok(chain.includes('afftdn=nr=24:nf=-40'));
  assert.ok(chain.includes('acompressor='));
  assert.ok(chain.includes('volume=3.00'));
  assert.ok(chain.endsWith('alimiter=limit=0.95:level=false'));
  // denoise before gain, limiter last
  assert.ok(chain.indexOf('afftdn') < chain.indexOf('volume='));
});

test('sound: volume is kept within safe limits', () => {
  assert.ok(buildAudioFilter(99999).includes('volume=10.00'));
  assert.ok(buildAudioFilter(1).includes('volume=0.10'));
  // Turning it down needs no compressor or limiter
  assert.equal(buildAudioFilter(50), 'asetpts=N/SR/TB,volume=0.50');
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

test('sound: ffmpeg accepts every generated chain on Tapo-style audio', { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapo-audio-'));
  const file = join(dir, 'alaw.wav');
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', 'sine=frequency=500:sample_rate=8000:duration=1', '-c:a', 'pcm_alaw', file]);
    for (const level of ['off', 'light', 'medium', 'strong']) {
      for (const volume of [100, 400, 1000]) {
        const chain = buildAudioFilter(volume, level);
        const out = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file,
          '-map', '0:a:0', '-af', `${chain},volumedetect`, '-ar', '16k', '-ac', '1',
          '-f', 'null', '-'], { encoding: 'utf8' });
        assert.equal(out.status, 0, `${level}/${volume}: ${out.stderr}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- presence sensor

function makeSensor(hold) {
  const accessory = new hap.Accessory('Test', hap.uuid.generate('presence-test'));
  const sensor = new PresenceSensor({ hap }, accessory, 'Person', 'presence-person', hold, 300);
  const value = () => sensor.service.getCharacteristic(hap.Characteristic.OccupancyDetected).value;
  return { sensor, value };
}

test('presence sensor: follows a live signal and holds before turning off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sensor, value } = makeSensor(30);
  assert.equal(value(), 0);
  sensor.set(true);
  assert.equal(value(), 1);
  sensor.set(false);
  assert.equal(value(), 1, 'still on during hold time');
  t.mock.timers.tick(29_000);
  assert.equal(value(), 1);
  sensor.set(true); // comes back before the hold ends
  t.mock.timers.tick(5_000);
  assert.equal(value(), 1);
  sensor.set(false);
  t.mock.timers.tick(30_000);
  assert.equal(value(), 0);
});

test('presence sensor: pulse turns off by itself, and a stuck signal clears', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sensor, value } = makeSensor(10);
  sensor.pulse();
  assert.equal(value(), 1);
  t.mock.timers.tick(10_000);
  assert.equal(value(), 0);

  sensor.set(true); // never gets a "false"
  t.mock.timers.tick(299_000);
  assert.equal(value(), 1);
  t.mock.timers.tick(1_000);
  assert.equal(value(), 0);
});

// ---------------------------------------------------------------- doorbell

test('doorbell: a real UDP packet from the doorbell IP counts as one press', async () => {
  const listener = new DoorbellListener(quietLog, 0);
  let presses = 0;
  const unsubscribe = listener.subscribe('127.0.0.1', () => presses++);
  try {
    await new Promise((resolve) => listener.socket.once('listening', resolve));
    const port = listener.socket.address().port;
    const sender = dgram.createSocket('udp4');
    // Several packets for one press are debounced
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => sender.send(Buffer.from('ring'), port, '127.0.0.1', resolve));
    }
    sender.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(presses, 1);
  } finally {
    unsubscribe();
  }
  assert.equal(listener.socket, undefined, 'socket closes when nobody listens');
});

test('doorbell: other devices are ignored, IPv6-mapped addresses work', () => {
  const listener = new DoorbellListener(quietLog, 0);
  const presses = [];
  listener.handlers.set('192.168.1.50', new Set([() => presses.push('door')]));
  listener.handlePacket('192.168.1.99', 0);
  assert.equal(presses.length, 0);
  listener.handlePacket('::ffff:192.168.1.50', 10_000);
  listener.handlePacket('192.168.1.50', 11_000); // same press
  listener.handlePacket('192.168.1.50', 20_000); // new press
  assert.equal(presses.length, 2);
});

// ---------------------------------------------------------------- ONVIF person events

function onvifEvent(topic, items) {
  const simpleItem = items.map(([Name, Value]) => ({ $: { Name, Value } }));
  return {
    topic: { _: topic },
    message: { message: { data: { simpleItem: simpleItem.length === 1 ? simpleItem[0] : simpleItem } } },
  };
}

test('ONVIF: person events from Tapo topics, motion unchanged', async () => {
  const cam = new OnvifCamera(quietLog, {});
  const device = new EventEmitter();
  cam.device = device;
  cam.events = new EventEmitter();
  const seen = [];
  cam.events.on('motion', (v) => seen.push(['motion', v]));
  cam.events.on('person', (v) => seen.push(['person', v]));
  await cam.startOnvifListener();

  device.emit('event', onvifEvent('tns1:RuleEngine/CellMotionDetector/Motion', [['IsMotion', true]]));
  device.emit('event', onvifEvent('tns1:RuleEngine/PeopleDetector/People', [['IsPeople', true]]));
  device.emit('event', onvifEvent('tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent', [['IsPeople', 'true']])); // repeat
  device.emit('event', onvifEvent('tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent', [['Other', 1], ['IsPeople', false]]));
  device.emit('event', onvifEvent('tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent', [['IsVehicle', true]]));
  device.emit('event', onvifEvent('tns1:RuleEngine/CellMotionDetector/Motion', [['IsMotion', false]]));

  assert.deepEqual(seen, [
    ['motion', true],
    ['person', true],
    ['person', true],
    ['person', false],
    ['motion', false],
  ]);
});

test('ONVIF: a missing "no" does not swallow the next person', async () => {
  const cam = new OnvifCamera(quietLog, {});
  const device = new EventEmitter();
  cam.device = device;
  cam.events = new EventEmitter();
  const seen = [];
  cam.events.on('person', (v) => seen.push(v));
  await cam.startOnvifListener();

  device.emit('event', onvifEvent('tns1:RuleEngine/PeopleDetector/People', [['IsPeople', true]]));
  // ...the "no" never arrives...
  device.emit('event', onvifEvent('tns1:RuleEngine/PeopleDetector/People', [['IsPeople', true]]));
  assert.deepEqual(seen, [true, true]);
});

test('ONVIF: after an events error it reconnects once, 30 s later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warnings = [];
  const log = Object.assign(() => {}, { debug() {}, info() {}, warn(m) { warnings.push(m); }, error() {} });
  const cam = new OnvifCamera(log, {});
  const device = new EventEmitter();
  cam.device = device;
  cam.events = new EventEmitter();
  await cam.startOnvifListener();
  let restarts = 0;
  cam.restartOnvifConnection = async () => { restarts++; return true; };

  device.emit('eventsError', new Error('SOAP fault'));
  device.emit('eventsError', new Error('SOAP fault'));
  assert.equal(warnings.length, 1, 'warns once, not for every error');
  assert.match(warnings[0], /Reconnecting in 30 seconds/);

  t.mock.timers.tick(29_000);
  assert.equal(restarts, 0);
  t.mock.timers.tick(1_000);
  assert.equal(restarts, 1, 'one reconnect for the burst of errors');
});

test('ONVIF: reconnecting drops the old connection\'s listeners', async () => {
  const cam = new OnvifCamera(quietLog, {});
  const oldDevice = new EventEmitter();
  cam.device = oldDevice;
  cam.events = new EventEmitter();
  await cam.startOnvifListener();
  assert.equal(oldDevice.listenerCount('eventsError'), 1);

  const newDevice = new EventEmitter();
  cam.getDevice = async () => { cam.device = newDevice; return newDevice; };
  assert.equal(await cam.restartOnvifConnection(), true);
  assert.equal(oldDevice.listenerCount('event'), 0);
  assert.equal(oldDevice.listenerCount('eventsError'), 0);
  assert.equal(newDevice.listenerCount('eventsError'), 1);
});

// ---------------------------------------------------------------- event history

test('event history: alarm types', () => {
  assert.equal(classifyAlarmType(6), 'person');
  assert.equal(classifyAlarmType(17), 'doorbell');
  assert.equal(classifyAlarmType(18), 'doorbell');
  assert.equal(classifyAlarmType(2), undefined);
});

test('event history: old events are ignored, new ones fire once', async () => {
  let nowMs = 1_000_000_000;
  let events = [{ start_time: 999_900 - 30, end_time: 0, alarm_type: 6 }];
  const camera = {
    async getClockOffsetSeconds() { return 100; }, // camera 100 s behind
    async getDetectionEvents(start, end) {
      assert.ok(start < end);
      return events;
    },
  };
  const fired = [];
  const poller = new DetectionPoller(camera, quietLog, 5, (k) => fired.push(k), () => nowMs);

  await poller.poll(); // primes, ignores the event that was already there
  assert.deepEqual(fired, []);

  nowMs += 5_000;
  events = [...events,
    { start_time: 999_905 - 2, end_time: 0, alarm_type: 17 },
    { start_time: 999_905 - 1, end_time: 0, alarm_type: 6 },
    { start_time: 999_905 - 1, end_time: 0, alarm_type: 2 }];
  await poller.poll();
  assert.deepEqual(fired, ['doorbell', 'person']);

  nowMs += 5_000;
  await poller.poll(); // nothing new
  assert.deepEqual(fired, ['doorbell', 'person']);
});

test('event history: errors are reported once, not every poll', async () => {
  const warnings = [];
  const log = { ...quietLog, warn: (...a) => warnings.push(a) };
  const camera = {
    async getClockOffsetSeconds() { return 0; },
    async getDetectionEvents() { throw new Error('no SD card'); },
  };
  const poller = new DetectionPoller(camera, log, 5, () => {});
  await poller.poll();
  await poller.poll();
  assert.equal(warnings.length, 1);
});

// ---------------------------------------------------------------- Tapo API parsing

function fakeCamera(response) {
  const camera = new TAPOCamera(quietLog, { ipAddress: '127.0.0.1', password: 'x' });
  camera.apiRequest = async () => ({ error_code: 0, result: { error_code: 0, responses: [response] } });
  return camera;
}

test('Tapo API: light status in every format', async () => {
  for (const [status, expected] of [['on', true], ['1', true], [1, true], ['off', false], [0, false]]) {
    const camera = fakeCamera({ method: 'getWhitelampStatus', error_code: 0,
      result: { image: { get_wtl_status: { status } } } });
    assert.equal(await camera.getLightOn(), expected, String(status));
  }
  const unsupported = fakeCamera({ method: 'getWhitelampStatus', error_code: -40210 });
  assert.equal(await unsupported.getLightOn(), undefined);
});

test('Tapo API: detection history and clock', async () => {
  const camera = fakeCamera({ method: 'searchDetectionList', error_code: 0,
    result: { playback: { search_detection_list: [
      { start_time: '100', end_time: '110', alarm_type: '6' },
      { start_time: 'bad', alarm_type: 6 },
    ] } } });
  assert.deepEqual(await camera.getDetectionEvents(0, 200), [{ start_time: 100, end_time: 110, alarm_type: 6 }]);

  const failing = fakeCamera({ method: 'searchDetectionList', error_code: -71114 });
  await assert.rejects(failing.getDetectionEvents(0, 200));

  const nowS = Math.round(Date.now() / 1000);
  const clock = fakeCamera({ method: 'getClockStatus', error_code: 0,
    result: { system: { clock_status: { seconds_from_1970: nowS - 7 } } } });
  const offset = await clock.getClockOffsetSeconds();
  assert.ok(offset >= 6 && offset <= 8);
});

// ---------------------------------------------------------------- accessory: nothing existing changes

function makeAccessory(extra) {
  const published = [];
  const api = {
    hap,
    platformAccessory: PlatformAccessory,
    on() {},
    publishExternalAccessories(_plugin, accessories) { published.push(...accessories); },
  };
  const platform = { api, log: quietLog, kDefaultPullInterval: 60000 };
  const config = { name: 'Front Door', ipAddress: '127.0.0.1', password: 'x', streamUser: 'u', streamPassword: 'p', disableStreaming: true, ...extra };
  const camera = new CameraAccessory(platform, config);
  camera.camera.getBasicInfo = async () => ({ device_info: 'D235', mac: 'AA', sw_version: '1' });
  camera.camera.getStatus = async () => ({});
  camera.setupPolling = () => {};
  camera.startPresenceSources = () => {};
  return { camera, published };
}

const services = (accessory) => accessory.services
  .map((s) => `${s.UUID}/${s.subtype ?? ''}`)
  .sort();

test('accessory: same ID and same existing services; new sensors only when turned on', async () => {
  const before = makeAccessory({});
  await before.camera.setup();
  const after = makeAccessory({
    enableMotionPresenceSensor: true,
    enablePersonSensor: true,
    enableDoorbellSensor: true,
    enableLightSensor: true,
  });
  await after.camera.setup();

  const a = before.published[0];
  const b = after.published[0];
  assert.equal(a.UUID, hap.uuid.generate('Front Door'), 'ID still comes from the camera name');
  assert.equal(b.UUID, a.UUID);
  assert.equal(b.category, a.category);

  const oldServices = services(a);
  const newServices = services(b);
  for (const s of oldServices) {
    assert.ok(newServices.includes(s), `existing service kept: ${s}`);
  }
  const added = newServices.filter((s) => !oldServices.includes(s));
  const occupancy = hap.Service.OccupancySensor.UUID;
  assert.ok(oldServices.includes(`${hap.Service.MotionSensor.UUID}/motion`), 'motion sensor present');
  assert.deepEqual(added, [
    `${occupancy}/presence-doorbell`,
    `${occupancy}/presence-light`,
    `${occupancy}/presence-motion`,
    `${occupancy}/presence-person`,
  ]);
});

test('accessory: video settings only change when the new options are set', () => {
  const plain = makeAccessory({}).camera.getVideoConfig();
  assert.equal(plain.vcodec, 'copy');
  assert.equal(plain.mapaudio, '0:a:0 -af asetpts=N/SR/TB');
  assert.equal(plain.videoFilter, undefined);
  assert.equal(plain.encoderOptions, undefined);

  const x264 = makeAccessory({ videoCodec: 'libx264' }).camera.getVideoConfig();
  assert.equal(x264.encoderOptions, '-preset ultrafast -tune zerolatency -profile:v baseline -level:v 3.1 -g 30');

  const enhanced = makeAccessory({ videoEnhance: true, audioVolume: 300, audioNoiseReduction: 'light' }).camera.getVideoConfig();
  assert.equal(enhanced.vcodec, 'libx264');
  assert.ok(enhanced.encoderOptions.includes('-preset ultrafast'));
  assert.ok(enhanced.videoFilter.startsWith("scale='min("), 'shrink before cleaning');
  assert.ok(enhanced.videoFilter.endsWith('hqdn3d=1.5:1.5:3:3'));
  assert.ok(enhanced.mapaudio.includes('volume=3.00'));
  assert.ok(enhanced.source.startsWith('-rtsp_transport udp -i rtsp://'));

  const hw = makeAccessory({ videoEnhance: true, videoCodec: 'h264_videotoolbox' }).camera.getVideoConfig();
  assert.equal(hw.vcodec, 'h264_videotoolbox', 'a chosen hardware codec is kept');
});

test('passwords never reach the log', () => {
  const { maskLogger } = require('../dist/maskSecrets.js');
  const lines = [];
  const base = { prefix: 'x', info: (...a) => lines.push(a), debug: (...a) => lines.push(a), error: (...a) => lines.push(a) };
  const log = maskLogger(base, ['camPass123', 's3cr@t!', undefined]);
  log.debug('Stream command: ffmpeg -rtsp_transport tcp -i rtsp://administrator:s3cr@t!@192.168.1.147:554/stream1 -an');
  log.info('Video config', { source: '-i rtsp://u:other@1.2.3.4:554/stream1', p: 'camPass123' });
  log.error(new Error('login failed for camPass123'));
  const text = JSON.stringify(lines.map((l) => l.map((x) => (x instanceof Error ? x.message : x))));
  assert.ok(!text.includes('s3cr@t!'));
  assert.ok(!text.includes('camPass123'));
  assert.ok(!text.includes('other@'));
  assert.ok(text.includes('rtsp://administrator:***@192.168.1.147:554/stream1'));
  assert.ok(text.includes('rtsp://u:***@1.2.3.4'));
});

test('presence sensor: logs once when it turns on, not while it stays on or turns off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sensor } = makeSensor(30);
  let count = 0;
  sensor.onTurnOn = () => count++;
  sensor.set(true);
  sensor.set(true);
  assert.equal(count, 1);
  sensor.set(false);
  t.mock.timers.tick(31000);
  assert.equal(count, 1);
  sensor.set(true);
  assert.equal(count, 2);
  sensor.pulse(5);
  assert.equal(count, 2, 'already on');
});

test('remove crackle: repairs clipping and clicks before any boost', () => {
  assert.equal(buildAudioFilter(100, 'off', false), 'asetpts=N/SR/TB');
  assert.equal(buildAudioFilter(100, 'off', true), 'asetpts=N/SR/TB,adeclip,adeclick');
  const chain = buildAudioFilter(400, 'light', true);
  assert.ok(chain.startsWith('asetpts=N/SR/TB,adeclip,adeclick,highpass'));
  assert.ok(chain.indexOf('adeclick') < chain.indexOf('volume='));
  assert.ok(!chain.includes(' '));
});

// ---------------------------------------------------------------- live view

test('live view: event history checks pause while it is open, then carry on', async () => {
  let liveViewOpen = false;
  let calls = 0;
  const camera = {
    async getClockOffsetSeconds() { calls++; return 0; },
    async getDetectionEvents() { calls++; return []; },
  };
  const poller = new DetectionPoller(camera, quietLog, 5, () => {}, Date.now, () => liveViewOpen);

  await poller.poll();
  assert.equal(calls, 2); // clock + history

  liveViewOpen = true;
  await poller.poll();
  await poller.poll();
  assert.equal(calls, 2, 'no requests to the camera while live view is open');

  liveViewOpen = false;
  await poller.poll();
  assert.equal(calls, 3, 'history checks resume when live view closes');
});

test('live view: light checks pause while it is open and the change is logged', async () => {
  const { camera } = makeAccessory({});
  const lines = [];
  camera.log = Object.assign(() => {}, { debug() {}, info(m) { lines.push(m); }, warn() {}, error() {} });
  let lightCalls = 0;
  camera.camera.getLightOn = async () => { lightCalls++; return false; };

  const sessions = new Map();
  camera.streamingDelegate = { ongoingSessions: sessions };

  await camera.checkLight();
  assert.equal(lightCalls, 1);
  assert.equal(lines.length, 0, 'nothing logged when live view was never open');

  sessions.set('a', {});
  await camera.checkLight();
  await camera.checkLight();
  assert.equal(lightCalls, 1, 'no light requests while live view is open');

  sessions.delete('a');
  await camera.checkLight();
  assert.equal(lightCalls, 2);
  assert.equal(lines.length, 2, 'one line when it opens, one when it closes');
  assert.match(lines[0], /pausing/);
  assert.match(lines[1], /back on/);
});

test('live view: no camera streaming set up means checks never pause', () => {
  const { camera } = makeAccessory({});
  assert.equal(camera.isLiveViewOpen(), false);
});

test('live view: a stream that is never reported stopped does not pause checks for good', () => {
  const { camera } = makeAccessory({});
  camera.log = quietLog;
  camera.streamingDelegate = { ongoingSessions: new Map([['stuck', {}]]) };
  const t0 = 1_000_000;
  assert.equal(camera.isLiveViewOpen(t0), true);
  assert.equal(camera.isLiveViewOpen(t0 + 14 * 60_000), true);
  assert.equal(camera.isLiveViewOpen(t0 + 16 * 60_000), false);
  // A new live view after the old one clears starts a fresh pause.
  camera.streamingDelegate.ongoingSessions.clear();
  assert.equal(camera.isLiveViewOpen(t0 + 17 * 60_000), false);
  camera.streamingDelegate.ongoingSessions.set('new', {});
  assert.equal(camera.isLiveViewOpen(t0 + 18 * 60_000), true);
});

// ---------------------------------------------------------------- person sensor

test('person: event history still turns it on after a "yes" that never got its "no"', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { camera } = makeAccessory({ enablePersonSensor: true });
  await camera.setup();
  const sensor = camera.personSensor;
  assert.ok(sensor);
  camera.onvifPersonActive = true; // ONVIF said yes...
  sensor.set(true);

  camera.onPersonFromHistory();
  assert.equal(sensor.isActive, true, 'live ONVIF person is left alone');

  t.mock.timers.tick(301_000); // ...the "no" never came, so the sensor cleared itself
  assert.equal(sensor.isActive, false);

  camera.onPersonFromHistory();
  assert.equal(sensor.isActive, true, 'the next person from event history turns it on');
});

test('person: event history turns it on when ONVIF is quiet', async () => {
  const { camera } = makeAccessory({ enablePersonSensor: true });
  await camera.setup();
  camera.onPersonFromHistory();
  assert.equal(camera.personSensor.isActive, true);
});

// ---------------------------------------------------------------- startup

function fetchFailed(code, message) {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(message), { code });
  return err;
}

test('startup: keeps trying when the camera closes the connection, then sets up once', async () => {
  const { camera, published } = makeAccessory({});
  const warnings = [];
  camera.log = Object.assign(() => {}, { debug() {}, info() {}, warn(m) { warnings.push(m); }, error() {} });
  camera.startupRetryDelaysMs = [1, 1];
  let calls = 0;
  camera.camera.getBasicInfo = async () => {
    calls++;
    if (calls <= 3) throw fetchFailed('UND_ERR_SOCKET', 'other side closed');
    return { device_info: 'D235', mac: 'AA', sw_version: '1' };
  };
  await camera.setup();
  assert.equal(calls, 4);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /didn't answer at startup \(other side closed\)/);
  assert.equal(published.length, 1, 'the accessory is published once, not once per try');
});

test('startup: a wrong password or lockout is not retried', async () => {
  const { camera } = makeAccessory({});
  camera.startupRetryDelaysMs = [1];
  let calls = 0;
  camera.camera.getBasicInfo = async () => { calls++; throw new Error('Invalid authentication data'); };
  await assert.rejects(camera.setup(), /Invalid authentication data/);
  assert.equal(calls, 1);

  calls = 0;
  camera.camera.getBasicInfo = async () => { calls++; throw new Error('Temporary Suspension: Try again in 1800 seconds'); };
  await assert.rejects(camera.setup(), /Try again in 1800 seconds/);
  assert.equal(calls, 1, 'lockouts go to the existing wait-and-retry, unchanged');
});

test('startup: which errors count as "camera not reachable"', () => {
  assert.equal(isNetworkError(fetchFailed('UND_ERR_SOCKET', 'other side closed')), true);
  assert.equal(isNetworkError(fetchFailed('ECONNREFUSED', 'connect ECONNREFUSED')), true);
  assert.equal(isNetworkError(fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')), true);
  assert.equal(isNetworkError(Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })), true);
  assert.equal(isNetworkError(new Error('Invalid authentication data')), false);
  assert.equal(isNetworkError('nope'), false);
});

test('ONVIF: many restarts at once make only one connection', async () => {
  const cam = new OnvifCamera(quietLog, {});
  cam.events = new EventEmitter();
  let connects = 0;
  let finish;
  const device = new EventEmitter();
  cam.getDevice = () => {
    connects++;
    return new Promise((resolve) => { finish = () => { cam.device = device; resolve(device); }; });
  };

  // Home reads five switches at startup; each used to start its own connection.
  const results = Promise.all([1, 2, 3, 4, 5].map(() => cam.restartOnvifConnection()));
  assert.equal(cam.onvifConnected, true, 'counts as connected while connecting, so no more restarts start');
  finish();
  assert.deepEqual(await results, [true, true, true, true, true]);
  assert.equal(connects, 1);
  assert.equal(device.listenerCount('event'), 1, 'one listener, so each event is handled once');
});

test('ONVIF: network errors are left to the onvif library, other errors reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warnings = [];
  const log = Object.assign(() => {}, { debug() {}, info() {}, warn(m) { warnings.push(m); }, error() {} });
  const cam = new OnvifCamera(log, {});
  const device = new EventEmitter();
  cam.device = device;
  cam.events = new EventEmitter();
  await cam.startOnvifListener();
  let restarts = 0;
  cam.restartOnvifConnection = async () => { restarts++; return true; };

  device.emit('eventsError', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
  t.mock.timers.tick(60_000);
  assert.equal(restarts, 0, 'the library retries socket hang ups itself');
  assert.equal(warnings.length, 0);

  device.emit('eventsError', new Error('ter:TooManySubscriptions'));
  t.mock.timers.tick(30_000);
  assert.equal(restarts, 1);
  assert.equal(warnings.length, 1);
});
