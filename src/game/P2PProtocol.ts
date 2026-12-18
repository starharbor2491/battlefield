import type { MapId, Team, VehicleType } from './Config';

export type P2PRole = 'none' | 'host' | 'guest';
export type P2PConnState = 'idle' | 'creating' | 'waiting' | 'connecting' | 'connected' | 'disconnected' | 'error';
export type P2PTransport = 'none' | 'webrtc' | 'relay';

export interface P2PLobbyMsg {
  type: 'lobby';
  mapId: MapId;
  killLimit: number;
  hostName: string;
  guestName: string;
}

export interface P2PStartMsg {
  type: 'start';
  mapId: MapId;
  killLimit: number;
}

export interface P2PStateMsg {
  type: 'state';
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vy: number;
  vz: number;
  hp: number;
  alive: boolean;
  crouch: boolean;
  swim: boolean;
  chute: boolean;
  wpn: string;
  vehId: string | null;
  vehYaw: number;
  vehPitch: number;
  vehRoll: number;
  turYaw: number;
  turPitch: number;
  subDepth: number;
  thr: number;
}

export interface P2PFireMsg {
  type: 'fire';
  ox: number;
  oy: number;
  oz: number;
  dx: number;
  dy: number;
  dz: number;
  wpnId: string;
  vehType?: VehicleType;
  isSec?: boolean;
}

export interface P2PHitMsg {
  type: 'hit';
  dmg: number;
  wpn: string;
  hs: boolean;
  dist: number;
  vehId?: string | null;
  ax: number;
  ay: number;
  az: number;
}

export interface P2PKillMsg {
  type: 'kill';
  killerTeam: Team;
  weapon: string;
  hs: boolean;
  dist: number;
  isSelfKill?: boolean;
}

export interface P2PRematchMsg {
  type: 'rematch';
  mapId: MapId;
  killLimit: number;
}

export interface P2PPingMsg {
  type: 'ping' | 'pong';
  t: number;
}

export interface P2PLeaveMsg {
  type: 'leave';
}

export type P2PMessage =
  | P2PLobbyMsg
  | P2PStartMsg
  | P2PStateMsg
  | P2PFireMsg
  | P2PHitMsg
  | P2PKillMsg
  | P2PRematchMsg
  | P2PPingMsg
  | P2PLeaveMsg;

export interface SignalFrame {
  sig: 'hello' | 'offer' | 'answer' | 'ice' | 'relay';
  from: string;
  role: P2PRole;
  mid?: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  payload?: P2PMessage;
}

export interface MqttParsedPacket {
  pktType: number;
  hdr: number;
  body: Uint8Array;
}

export const MQTT_MAX_RX_BUFFER_BYTES = 65536;
export const MQTT_MAX_PACKET_BYTES = 32768;

const VALID_MAP_IDS = new Set<string>(['iron_archipelago', 'frostbite_fjord', 'crimson_canyon']);
const VALID_TEAMS = new Set<string>(['US', 'RU']);
const VALID_VEHICLES = new Set<string>([
  'tank',
  'jeep',
  'drone_carrier',
  'helicopter',
  'jet',
  'patrol_boat',
  'warship',
  'drone_mothership',
  'submarine',
]);
const VALID_ROLES = new Set<string>(['none', 'host', 'guest']);
const VALID_SIGS = new Set<string>(['hello', 'offer', 'answer', 'ice', 'relay']);
const VALID_SDP_TYPES = new Set<string>(['offer', 'answer', 'pranswer', 'rollback']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readFinite(v: unknown, min: number, max: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(min, Math.min(max, v));
}

function readBool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

export function sanitizeNetworkText(v: unknown, maxLen = 40, fallback = 'UNKNOWN'): string {
  if (typeof v !== 'string') return fallback;
  const cleaned = v
    .replace(/[\u0000-\u001f\u007f<>'"`&]/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : fallback;
}

function readMapId(v: unknown): MapId | null {
  return typeof v === 'string' && VALID_MAP_IDS.has(v) ? (v as MapId) : null;
}

function readTeam(v: unknown): Team | null {
  return typeof v === 'string' && VALID_TEAMS.has(v) ? (v as Team) : null;
}

function readVehicleType(v: unknown): VehicleType | undefined {
  return typeof v === 'string' && VALID_VEHICLES.has(v) ? (v as VehicleType) : undefined;
}

/**
 * Strict runtime parser for untrusted peer P2P game messages.
 * Rejects NaN/Infinity, prototype-pollution keys, invalid map/team/vehicle enums,
 * out-of-range combat damage/coordinates, and HTML/control-char injection payloads.
 */
export function parseP2PMessage(raw: unknown): P2PMessage | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;

  switch (raw.type) {
    case 'lobby': {
      const mapId = readMapId(raw.mapId);
      const killLimit = readFinite(raw.killLimit, 1, 25);
      if (!mapId || killLimit === null) return null;
      return {
        type: 'lobby',
        mapId,
        killLimit: Math.round(killLimit),
        hostName: sanitizeNetworkText(raw.hostName, 24, 'HOST [US]'),
        guestName: sanitizeNetworkText(raw.guestName, 24, 'RIVAL [RU]'),
      };
    }

    case 'start':
    case 'rematch': {
      const mapId = readMapId(raw.mapId);
      const killLimit = readFinite(raw.killLimit, 1, 25);
      if (!mapId || killLimit === null) return null;
      return {
        type: raw.type,
        mapId,
        killLimit: Math.round(killLimit),
      };
    }

    case 'state': {
      const x = readFinite(raw.x, -4000, 4000);
      const y = readFinite(raw.y, -200, 6000);
      const z = readFinite(raw.z, -4000, 4000);
      const yaw = readFinite(raw.yaw, -100, 100);
      const pitch = readFinite(raw.pitch, -10, 10);
      const vx = readFinite(raw.vx, -800, 800);
      const vy = readFinite(raw.vy, -800, 800);
      const vz = readFinite(raw.vz, -800, 800);
      const hp = readFinite(raw.hp, 0, 8000);
      const vehYaw = readFinite(raw.vehYaw, -100, 100);
      const vehPitch = readFinite(raw.vehPitch, -10, 10);
      const vehRoll = readFinite(raw.vehRoll, -10, 10);
      const turYaw = readFinite(raw.turYaw, -100, 100);
      const turPitch = readFinite(raw.turPitch, -10, 10);
      const subDepth = readFinite(raw.subDepth, 0, 40);
      const thr = readFinite(raw.thr, 0, 2);
      if (
        x === null ||
        y === null ||
        z === null ||
        yaw === null ||
        pitch === null ||
        vx === null ||
        vy === null ||
        vz === null ||
        hp === null ||
        vehYaw === null ||
        vehPitch === null ||
        vehRoll === null ||
        turYaw === null ||
        turPitch === null ||
        subDepth === null ||
        thr === null
      ) {
        return null;
      }
      const vehId = raw.vehId === null || raw.vehId === undefined ? null : sanitizeNetworkText(raw.vehId, 32, '');
      return {
        type: 'state',
        x,
        y,
        z,
        yaw,
        pitch,
        vx,
        vy,
        vz,
        hp,
        alive: readBool(raw.alive, true),
        crouch: readBool(raw.crouch, false),
        swim: readBool(raw.swim, false),
        chute: readBool(raw.chute, false),
        wpn: sanitizeNetworkText(raw.wpn, 24, 'm416'),
        vehId: vehId && vehId.length > 0 ? vehId : null,
        vehYaw,
        vehPitch,
        vehRoll,
        turYaw,
        turPitch,
        subDepth,
        thr,
      };
    }

    case 'fire': {
      const ox = readFinite(raw.ox, -4000, 4000);
      const oy = readFinite(raw.oy, -200, 6000);
      const oz = readFinite(raw.oz, -4000, 4000);
      const dx = readFinite(raw.dx, -10, 10);
      const dy = readFinite(raw.dy, -10, 10);
      const dz = readFinite(raw.dz, -10, 10);
      if (ox === null || oy === null || oz === null || dx === null || dy === null || dz === null) return null;
      const vehType = raw.vehType !== undefined ? readVehicleType(raw.vehType) : undefined;
      if (raw.vehType !== undefined && !vehType) return null;
      return {
        type: 'fire',
        ox,
        oy,
        oz,
        dx,
        dy,
        dz,
        wpnId: sanitizeNetworkText(raw.wpnId, 32, 'm416'),
        vehType,
        isSec: readBool(raw.isSec, false),
      };
    }

    case 'hit': {
      const dmg = readFinite(raw.dmg, 0, 1000);
      const dist = readFinite(raw.dist, 0, 5000);
      const ax = readFinite(raw.ax, -4000, 4000);
      const ay = readFinite(raw.ay, -200, 6000);
      const az = readFinite(raw.az, -4000, 4000);
      if (dmg === null || dmg <= 0 || dist === null || ax === null || ay === null || az === null) return null;
      const vehId = raw.vehId === null || raw.vehId === undefined ? null : sanitizeNetworkText(raw.vehId, 32, '');
      return {
        type: 'hit',
        dmg,
        wpn: sanitizeNetworkText(raw.wpn, 36, 'WEAPON'),
        hs: readBool(raw.hs, false),
        dist,
        vehId: vehId && vehId.length > 0 ? vehId : null,
        ax,
        ay,
        az,
      };
    }

    case 'kill': {
      const killerTeam = readTeam(raw.killerTeam);
      const dist = readFinite(raw.dist, 0, 5000);
      if (!killerTeam || dist === null) return null;
      return {
        type: 'kill',
        killerTeam,
        weapon: sanitizeNetworkText(raw.weapon, 36, 'WEAPON'),
        hs: readBool(raw.hs, false),
        dist,
        isSelfKill: readBool(raw.isSelfKill, false),
      };
    }

    case 'ping':
    case 'pong': {
      const t = readFinite(raw.t, 0, 1e13);
      if (t === null) return null;
      return { type: raw.type, t };
    }

    case 'leave':
      return { type: 'leave' };

    default:
      return null;
  }
}

/** Strict runtime validator for untrusted WebRTC/MQTT signaling frames. */
export function parseSignalFrame(raw: unknown): SignalFrame | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.sig !== 'string' || !VALID_SIGS.has(raw.sig)) return null;
  if (typeof raw.from !== 'string' || raw.from.length === 0 || raw.from.length > 64) return null;
  if (typeof raw.role !== 'string' || !VALID_ROLES.has(raw.role)) return null;

  const frame: SignalFrame = {
    sig: raw.sig as SignalFrame['sig'],
    from: raw.from,
    role: raw.role as P2PRole,
  };

  if (typeof raw.mid === 'string' && raw.mid.length > 0 && raw.mid.length <= 32) {
    frame.mid = raw.mid;
  }

  if (frame.sig === 'offer' || frame.sig === 'answer') {
    if (!isRecord(raw.sdp) || typeof raw.sdp.type !== 'string' || !VALID_SDP_TYPES.has(raw.sdp.type)) return null;
    if (typeof raw.sdp.sdp !== 'string' || raw.sdp.sdp.length > 32768) return null;
    frame.sdp = { type: raw.sdp.type as RTCSdpType, sdp: raw.sdp.sdp };
  } else if (frame.sig === 'ice') {
    if (!isRecord(raw.candidate)) return null;
    if (typeof raw.candidate.candidate !== 'string' || raw.candidate.candidate.length > 2048) return null;
    frame.candidate = {
      candidate: raw.candidate.candidate,
      sdpMid: typeof raw.candidate.sdpMid === 'string' ? raw.candidate.sdpMid : undefined,
      sdpMLineIndex: typeof raw.candidate.sdpMLineIndex === 'number' ? raw.candidate.sdpMLineIndex : undefined,
    };
  } else if (frame.sig === 'relay') {
    const payload = parseP2PMessage(raw.payload);
    if (!payload) return null;
    frame.payload = payload;
  }

  return frame;
}

/**
 * Pure, DoS-safe MQTT 3.1.1 stream decoder.
 * Rejects malformed >4-byte varints and oversized packets instead of stalling rxBuf forever.
 */
export function parseMqttFrames(buf: Uint8Array): {
  packets: MqttParsedPacket[];
  rest: Uint8Array;
  protocolError: boolean;
} {
  if (buf.length > MQTT_MAX_RX_BUFFER_BYTES) {
    return { packets: [], rest: new Uint8Array(0), protocolError: true };
  }
  const packets: MqttParsedPacket[] = [];
  let offset = 0;

  while (buf.length - offset >= 2) {
    const hdr = buf[offset];
    const pktType = hdr >> 4;
    let mult = 1;
    let remLen = 0;
    let idx = offset + 1;
    let varBytes = 0;
    let complete = false;

    while (idx < buf.length && varBytes < 4) {
      const enc = buf[idx++];
      varBytes++;
      remLen += (enc & 0x7f) * mult;
      mult *= 128;
      if ((enc & 0x80) === 0) {
        complete = true;
        break;
      }
    }

    if (!complete) {
      if (varBytes >= 4) {
        return { packets, rest: new Uint8Array(0), protocolError: true };
      }
      break;
    }

    if (remLen > MQTT_MAX_PACKET_BYTES) {
      return { packets, rest: new Uint8Array(0), protocolError: true };
    }

    if (buf.length < idx + remLen) break;
    packets.push({ pktType, hdr, body: buf.subarray(idx, idx + remLen) });
    offset = idx + remLen;
  }

  return { packets, rest: offset === 0 ? buf : buf.subarray(offset), protocolError: false };
}
