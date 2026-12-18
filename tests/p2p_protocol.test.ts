import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MQTT_MAX_RX_BUFFER_BYTES,
  parseMqttFrames,
  parseP2PMessage,
  parseSignalFrame,
  sanitizeNetworkText,
} from '../src/game/P2PProtocol.ts';

test('parseP2PMessage accepts valid messages across all 9 protocol variants', () => {
  assert.deepEqual(
    parseP2PMessage({
      type: 'lobby',
      mapId: 'frostbite_fjord',
      killLimit: 10,
      hostName: 'HOST [US]',
      guestName: 'RIVAL [RU]',
    }),
    {
      type: 'lobby',
      mapId: 'frostbite_fjord',
      killLimit: 10,
      hostName: 'HOST [US]',
      guestName: 'RIVAL [RU]',
    }
  );

  assert.deepEqual(parseP2PMessage({ type: 'start', mapId: 'crimson_canyon', killLimit: 5 }), {
    type: 'start',
    mapId: 'crimson_canyon',
    killLimit: 5,
  });

  assert.deepEqual(parseP2PMessage({ type: 'rematch', mapId: 'iron_archipelago', killLimit: 15 }), {
    type: 'rematch',
    mapId: 'iron_archipelago',
    killLimit: 15,
  });

  const st = parseP2PMessage({
    type: 'state',
    x: 12.5,
    y: 4.2,
    z: -80.1,
    yaw: 1.2,
    pitch: -0.1,
    vx: 4,
    vy: 0,
    vz: -2,
    hp: 95,
    alive: true,
    crouch: false,
    swim: false,
    chute: false,
    wpn: 'm416',
    vehId: null,
    vehYaw: 0,
    vehPitch: 0,
    vehRoll: 0,
    turYaw: 0,
    turPitch: 0,
    subDepth: 0,
    thr: 0,
  });
  assert.equal(st?.type, 'state');

  const fire = parseP2PMessage({
    type: 'fire',
    ox: 1,
    oy: 2,
    oz: 3,
    dx: 0,
    dy: 0,
    dz: 1,
    wpnId: 'm98b',
    vehType: 'tank',
    isSec: false,
  });
  assert.equal(fire?.type, 'fire');

  const hit = parseP2PMessage({
    type: 'hit',
    dmg: 45,
    wpn: 'M416',
    hs: true,
    dist: 32,
    vehId: null,
    ax: 10,
    ay: 5,
    az: -10,
  });
  assert.equal(hit?.type, 'hit');
  assert.equal(hit?.type === 'hit' && hit.dmg, 45);

  const kill = parseP2PMessage({
    type: 'kill',
    killerTeam: 'US',
    weapon: 'M98B',
    hs: true,
    dist: 120,
    isSelfKill: false,
  });
  assert.equal(kill?.type, 'kill');

  assert.deepEqual(parseP2PMessage({ type: 'ping', t: 12345 }), { type: 'ping', t: 12345 });
  assert.deepEqual(parseP2PMessage({ type: 'pong', t: 12345 }), { type: 'pong', t: 12345 });
  assert.deepEqual(parseP2PMessage({ type: 'leave' }), { type: 'leave' });
});

test('parseP2PMessage rejects NaN, Infinity, invalid enums, and clamps absurd damage/coords', () => {
  // Invalid mapId & prototype pollution attempts
  assert.equal(parseP2PMessage({ type: 'start', mapId: '__proto__', killLimit: 5 }), null);
  assert.equal(parseP2PMessage({ type: 'lobby', mapId: 'evil_map', killLimit: 5 }), null);

  // NaN / Infinity / non-positive hit damage rejected
  assert.equal(
    parseP2PMessage({ type: 'hit', dmg: Number.NaN, wpn: 'M416', hs: false, dist: 10, ax: 0, ay: 0, az: 0 }),
    null
  );
  assert.equal(
    parseP2PMessage({ type: 'hit', dmg: Number.POSITIVE_INFINITY, wpn: 'M416', hs: false, dist: 10, ax: 0, ay: 0, az: 0 }),
    null
  );
  assert.equal(
    parseP2PMessage({ type: 'hit', dmg: 0, wpn: 'M416', hs: false, dist: 10, ax: 0, ay: 0, az: 0 }),
    null
  );
  assert.equal(
    parseP2PMessage({ type: 'hit', dmg: -50, wpn: 'M416', hs: false, dist: 10, ax: 0, ay: 0, az: 0 }),
    null
  );

  // Oversized damage clamped to <= 1000
  const clampedHit = parseP2PMessage({
    type: 'hit',
    dmg: 999999,
    wpn: 'CHEAT',
    hs: false,
    dist: 10,
    ax: 99999,
    ay: 4500,
    az: 0,
  });
  assert.equal(clampedHit?.type, 'hit');
  if (clampedHit?.type === 'hit') {
    assert.equal(clampedHit.dmg, 1000);
    assert.equal(clampedHit.ax, 4000);
    assert.equal(clampedHit.ay, 4500);
  }

  // New drone vehicles accepted cleanly in fire messages
  assert.equal(
    parseP2PMessage({ type: 'fire', ox: 0, oy: 4, oz: 0, dx: 0, dy: 0, dz: 1, wpnId: 'fpv_drone', vehType: 'drone_carrier', isSec: true })?.type,
    'fire'
  );
  assert.equal(
    parseP2PMessage({ type: 'fire', ox: 0, oy: 8, oz: 0, dx: 0, dy: 0, dz: 1, wpnId: 'fpv_swarm', vehType: 'drone_mothership', isSec: false })?.type,
    'fire'
  );

  // Invalid team & vehicle types rejected
  assert.equal(parseP2PMessage({ type: 'kill', killerTeam: 'ALIEN', weapon: 'X', hs: false, dist: 10 }), null);
  assert.equal(
    parseP2PMessage({ type: 'fire', ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 1, wpnId: 'm416', vehType: 'ufo' }),
    null
  );

  // XSS payloads sanitized cleanly
  const xssKill = parseP2PMessage({
    type: 'kill',
    killerTeam: 'RU',
    weapon: '<img src=x onerror=alert(1)>',
    hs: false,
    dist: 20,
  });
  assert.equal(xssKill?.type, 'kill');
  if (xssKill?.type === 'kill') {
    assert.equal(xssKill.weapon.includes('<'), false);
    assert.equal(xssKill.weapon.includes('>'), false);
  }
  assert.equal(sanitizeNetworkText('<script>bad()</script>', 40), 'scriptbad()/script');
});

test('parseSignalFrame validates signal types, mid dedup IDs, and embedded relay payloads', () => {
  const helloWithMid = parseSignalFrame({ sig: 'hello', from: 'p1', role: 'guest', mid: 'p1-1' });
  assert.equal(helloWithMid?.sig, 'hello');
  assert.equal(helloWithMid?.mid, 'p1-1');
  assert.equal(parseSignalFrame({ sig: 'evil', from: 'p1', role: 'guest' }), null);
  assert.equal(parseSignalFrame({ sig: 'offer', from: 'p1', role: 'host', sdp: { type: 'bad', sdp: 'x' } }), null);
  assert.equal(
    parseSignalFrame({
      sig: 'relay',
      from: 'p1',
      role: 'host',
      payload: { type: 'hit', dmg: Number.NaN, wpn: 'x', hs: false, dist: 1, ax: 0, ay: 0, az: 0 },
    }),
    null
  );
  assert.equal(
    parseSignalFrame({
      sig: 'relay',
      from: 'p1',
      role: 'host',
      payload: { type: 'ping', t: 42 },
    })?.payload?.type,
    'ping'
  );
});

test('parseMqttFrames handles fragmented packets and rejects malformed varints & DoS buffers', () => {
  // Valid CONNACK (0x20, 0x02, 0x00, 0x00) split across two chunks
  const chunk1 = new Uint8Array([0x20, 0x02, 0x00]);
  const r1 = parseMqttFrames(chunk1);
  assert.equal(r1.protocolError, false);
  assert.equal(r1.packets.length, 0);
  assert.equal(r1.rest.length, 3);

  const combined = new Uint8Array([0x20, 0x02, 0x00, 0x00, 0x20, 0x02, 0x00, 0x00]);
  const r2 = parseMqttFrames(combined);
  assert.equal(r2.protocolError, false);
  assert.equal(r2.packets.length, 2);
  assert.equal(r2.rest.length, 0);

  // Malformed >4-byte continuation varint MUST fail immediately (previously stalled rxBuf forever!)
  const badVarint = new Uint8Array([0x30, 0x80, 0x80, 0x80, 0x80, 0x01]);
  const rBad = parseMqttFrames(badVarint);
  assert.equal(rBad.protocolError, true);

  // Oversized buffer >64KB rejected cleanly
  const huge = new Uint8Array(MQTT_MAX_RX_BUFFER_BYTES + 1);
  assert.equal(parseMqttFrames(huge).protocolError, true);
});
