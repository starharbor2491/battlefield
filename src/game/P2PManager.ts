import { MapId, Team, VehicleType } from './Config';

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

interface SignalFrame {
  sig: 'hello' | 'offer' | 'answer' | 'ice' | 'relay';
  from: string;
  role: P2PRole;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  payload?: P2PMessage;
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun.cloudflare.com:3478'] },
];
const MQTT_BROKERS = [
  'wss://broker.emqx.io:8884/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function compressCode(prefix: 'BF1' | 'BF2', text: string): Promise<string> {
  const raw = encodeUtf8(text);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(raw as unknown as BufferSource);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return `${prefix}-Z-${toBase64Url(new Uint8Array(buf))}`;
    } catch {
      // Fall back to raw base64url
    }
  }
  return `${prefix}-R-${toBase64Url(raw)}`;
}

async function decompressCode(code: string): Promise<{ prefix: string; text: string }> {
  const clean = code.trim().replace(/\s+/g, '');
  const parts = clean.split('-');
  if (parts.length < 3) throw new Error('Invalid direct P2P code format.');
  const prefix = parts[0].toUpperCase();
  const mode = parts[1].toUpperCase();
  const payload = parts.slice(2).join('-');
  const bytes = fromBase64Url(payload);
  if (mode === 'Z' && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes as unknown as BufferSource);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return { prefix, text: decodeUtf8(new Uint8Array(buf)) };
  }
  return { prefix, text: decodeUtf8(bytes) };
}

/**
 * Tiny zero-dependency MQTT 3.1.1 over WebSocket client for serverless public-broker WebRTC signaling
 * (used strictly on public non-localhost domains when players enter a 6-character room code!).
 */
class MiniMqttSignaler {
  private ws: WebSocket | null = null;
  private rxBuf = new Uint8Array(0);
  private pingTimer: number | null = null;
  private packetId = 1;
  private closed = false;
  public connected = false;

  constructor(
    private brokerUrl: string,
    private topic: string,
    private clientId: string,
    private onMessage: (text: string) => void,
    private onReady: () => void,
    private onFail: () => void
  ) {}

  public connect(): void {
    try {
      const ws = new WebSocket(this.brokerUrl, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (!this.connected && !this.closed) {
          this.close();
          this.onFail();
        }
      }, 4500);

      ws.onopen = () => {
        if (this.closed) return;
        ws.send(this.buildConnectPacket());
      };

      ws.onmessage = (ev) => {
        if (this.closed) return;
        const chunk = new Uint8Array(ev.data as ArrayBuffer);
        const merged = new Uint8Array(this.rxBuf.length + chunk.length);
        merged.set(this.rxBuf, 0);
        merged.set(chunk, this.rxBuf.length);
        this.rxBuf = merged;
        this.parsePackets(connectTimeout);
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
        if (!this.closed && !this.connected) {
          this.close();
          this.onFail();
        }
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        this.connected = false;
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
      };
    } catch {
      this.onFail();
    }
  }

  private encodeVarInt(n: number): number[] {
    const out: number[] = [];
    let x = n;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 128;
      out.push(b);
    } while (x > 0);
    return out;
  }

  private encodeMqttStr(s: string): number[] {
    const b = encodeUtf8(s);
    return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
  }

  private buildConnectPacket(): Uint8Array {
    const varHdr = [0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c]; // MQTT 3.1.1, CleanSession, KeepAlive 60s
    const payload = this.encodeMqttStr(this.clientId);
    const rem = this.encodeVarInt(varHdr.length + payload.length);
    return new Uint8Array([0x10, ...rem, ...varHdr, ...payload]);
  }

  private buildSubscribePacket(): Uint8Array {
    const pid = this.packetId++ & 0xffff;
    const topicBytes = this.encodeMqttStr(this.topic);
    const body = [(pid >> 8) & 0xff, pid & 0xff, ...topicBytes, 0x00]; // QoS 0
    const rem = this.encodeVarInt(body.length);
    return new Uint8Array([0x82, ...rem, ...body]);
  }

  public publish(text: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.connected) return;
    const topicBytes = this.encodeMqttStr(this.topic);
    const msgBytes = encodeUtf8(text);
    const rem = this.encodeVarInt(topicBytes.length + msgBytes.length);
    const pkt = new Uint8Array(1 + rem.length + topicBytes.length + msgBytes.length);
    let o = 0;
    pkt[o++] = 0x30; // PUBLISH QoS 0
    for (let i = 0; i < rem.length; i++) pkt[o++] = rem[i];
    for (let i = 0; i < topicBytes.length; i++) pkt[o++] = topicBytes[i];
    pkt.set(msgBytes, o);
    try {
      this.ws.send(pkt);
    } catch {
      // ignore send errors on closing socket
    }
  }

  private parsePackets(connectTimeout: number): void {
    while (this.rxBuf.length >= 2) {
      const hdr = this.rxBuf[0];
      const pktType = hdr >> 4;
      let mult = 1;
      let remLen = 0;
      let idx = 1;
      let complete = false;
      while (idx < this.rxBuf.length && idx <= 4) {
        const enc = this.rxBuf[idx++];
        remLen += (enc & 0x7f) * mult;
        mult *= 128;
        if ((enc & 0x80) === 0) {
          complete = true;
          break;
        }
      }
      if (!complete || this.rxBuf.length < idx + remLen) break;
      const body = this.rxBuf.subarray(idx, idx + remLen);
      this.rxBuf = this.rxBuf.subarray(idx + remLen);

      if (pktType === 2) {
        // CONNACK
        window.clearTimeout(connectTimeout);
        if (body.length >= 2 && body[1] === 0) {
          this.connected = true;
          this.ws?.send(this.buildSubscribePacket());
          this.pingTimer = window.setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(new Uint8Array([0xc0, 0x00]));
            }
          }, 25000);
          this.onReady();
        } else {
          this.close();
          this.onFail();
        }
      } else if (pktType === 3) {
        // PUBLISH
        if (body.length >= 2) {
          const tLen = (body[0] << 8) | body[1];
          const qos = (hdr >> 1) & 0x03;
          const payloadStart = 2 + tLen + (qos > 0 ? 2 : 0);
          if (payloadStart <= body.length) {
            this.onMessage(decodeUtf8(body.subarray(payloadStart)));
          }
        }
      }
    }
  }

  public close(): void {
    this.closed = true;
    this.connected = false;
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

export interface P2PStatusSnapshot {
  role: P2PRole;
  roomCode: string;
  state: P2PConnState;
  transport: P2PTransport;
  rttMs: number;
  statusText: string;
  iceState: string;
  pcState: string;
  fastChannelState: string;
  relChannelState: string;
}

/**
 * Native WebRTC Peer-to-Peer 1v1 Multiplayer Manager:
 * - Establishes REAL RTCPeerConnection + dual RTCDataChannels (`bf_1v1_fast` unreliable 30Hz + `bf_1v1_rel` reliable ordered)
 * - Short 6-char room code signaling via same-origin BroadcastChannel + zero-dependency MQTT-over-WSS multi-broker signaling
 * - Automatic symmetric-NAT MQTT relay fallback if strict firewalls block direct ICE on public internet
 * - Manual serverless Offer/Answer code tab (`BF1-...` / `BF2-...`) for zero-server offline / LAN / firewall play!
 */
export class P2PManager {
  public role: P2PRole = 'none';
  public roomCode = '';
  public state: P2PConnState = 'idle';
  public transport: P2PTransport = 'none';
  public rttMs = 0;
  public statusText = "CREATE A ROOM CODE OR ENTER YOUR RIVAL'S CODE TO CONNECT";

  private readonly peerId = `bf_${Math.random().toString(36).slice(2, 10)}`;
  private pc: RTCPeerConnection | null = null;
  private fastDc: RTCDataChannel | null = null;
  private relDc: RTCDataChannel | null = null;
  private bc: BroadcastChannel | null = null;
  private mqtt: MiniMqttSignaler | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private helloTimer: number | null = null;
  private pingTimer: number | null = null;
  private fallbackTimer: number | null = null;
  private offerSent = false;
  private remotePeerSeen = false;

  public onStatusChange?: (snap: P2PStatusSnapshot) => void;
  public onMessage?: (msg: P2PMessage) => void;
  public onPeerConnected?: () => void;
  public onPeerDisconnected?: () => void;

  public static generateRoomCode(): string {
    let out = '';
    const arr = new Uint8Array(6);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < 6; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    for (let i = 0; i < 6; i++) {
      out += ROOM_ALPHABET[arr[i] % ROOM_ALPHABET.length];
    }
    return out;
  }

  public static sanitizeRoomCode(raw: string): string {
    return raw
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
  }

  public getStatus(): P2PStatusSnapshot {
    return {
      role: this.role,
      roomCode: this.roomCode,
      state: this.state,
      transport: this.transport,
      rttMs: this.rttMs,
      statusText: this.statusText,
      iceState: this.pc?.iceConnectionState ?? 'none',
      pcState: this.pc?.connectionState ?? 'none',
      fastChannelState: this.fastDc?.readyState ?? 'none',
      relChannelState: this.relDc?.readyState ?? 'none',
    };
  }

  public isConnected(): boolean {
    return this.state === 'connected' && this.transport !== 'none';
  }

  private emitStatus(state: P2PConnState, statusText: string): void {
    this.state = state;
    this.statusText = statusText;
    this.onStatusChange?.(this.getStatus());
  }

  private shouldUsePublicMqtt(): boolean {
    const host = window.location.hostname;
    return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '';
  }

  /** Creates a new 6-character P2P room as HOST (Team US) and listens for a Guest rival! */
  public hostRoom(customCode?: string): string {
    this.disconnect(false);
    const code = customCode ? P2PManager.sanitizeRoomCode(customCode) : P2PManager.generateRoomCode();
    this.role = 'host';
    this.roomCode = code;
    this.offerSent = false;
    this.remotePeerSeen = false;
    this.setupPeerConnection(true);
    this.openSignaling(code);
    this.emitStatus('waiting', `ROOM ${code} OPEN — WAITING FOR RIVAL...`);
    return code;
  }

  /** Joins an existing 6-character P2P room as GUEST (Team RU) and initiates WebRTC handshake! */
  public joinRoom(rawCode: string): boolean {
    const code = P2PManager.sanitizeRoomCode(rawCode);
    if (code.length < 4) {
      this.emitStatus('error', 'ENTER A VALID 6-CHARACTER ROOM CODE');
      return false;
    }
    this.disconnect(false);
    this.role = 'guest';
    this.roomCode = code;
    this.offerSent = false;
    this.remotePeerSeen = false;
    this.setupPeerConnection(false);
    this.openSignaling(code);
    this.emitStatus('connecting', `LOCATING ROOM ${code}...`);

    // Periodically announce guest presence until host responds with WebRTC SDP offer!
    const sendHello = () => {
      if (this.state === 'connected' || this.role !== 'guest') return;
      this.sendSignal({ sig: 'hello', from: this.peerId, role: 'guest' });
    };
    sendHello();
    this.helloTimer = window.setInterval(sendHello, 950);

    // Symmetric-NAT fallback: if MQTT is live & WebRTC ICE fails after 8s, seamlessly promote to MQTT relay!
    this.armRelayFallback();
    return true;
  }

  /** Serverless Direct Code (Step 1 — HOST): generates a copyable BF1-... WebRTC Offer code (no external servers!). */
  public async createManualOffer(): Promise<string> {
    this.disconnect(false);
    this.role = 'host';
    this.roomCode = 'DIRECT';
    this.setupPeerConnection(true);
    this.emitStatus('creating', 'GATHERING P2P ICE CANDIDATES...');

    const pc = this.pc!;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.waitForIceGathering(pc, 2200);
    const fullDesc = pc.localDescription!;
    const code = await compressCode('BF1', JSON.stringify({ type: fullDesc.type, sdp: fullDesc.sdp }));
    this.emitStatus('waiting', 'OFFER READY — SEND BF1 CODE TO RIVAL & PASTE THEIR BF2 ANSWER');
    return code;
  }

  /** Serverless Direct Code (Step 2 — GUEST): accepts Host's BF1-... offer code and returns BF2-... answer code! */
  public async acceptManualOffer(offerCode: string): Promise<string> {
    this.disconnect(false);
    this.role = 'guest';
    this.roomCode = 'DIRECT';
    this.setupPeerConnection(false);
    this.emitStatus('connecting', 'DECODING OFFER & GENERATING ANSWER...');

    const { prefix, text } = await decompressCode(offerCode);
    if (prefix !== 'BF1') throw new Error('Expected a Host Offer code starting with BF1-');
    const offerDesc = JSON.parse(text) as RTCSessionDescriptionInit;

    const pc = this.pc!;
    await pc.setRemoteDescription(offerDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.waitForIceGathering(pc, 2200);
    const fullAns = pc.localDescription!;
    const ansCode = await compressCode('BF2', JSON.stringify({ type: fullAns.type, sdp: fullAns.sdp }));
    this.emitStatus('waiting', 'ANSWER READY — SEND BF2 CODE BACK TO HOST TO LINK');
    return ansCode;
  }

  /** Serverless Direct Code (Step 3 — HOST): applies Guest's BF2-... answer code to complete direct WebRTC link! */
  public async applyManualAnswer(answerCode: string): Promise<void> {
    if (!this.pc || this.role !== 'host') {
      throw new Error('Generate a Host Offer code first before applying an Answer.');
    }
    this.emitStatus('connecting', 'COMPLETING DIRECT P2P HANDSHAKE...');
    const { prefix, text } = await decompressCode(answerCode);
    if (prefix !== 'BF2') throw new Error('Expected a Guest Answer code starting with BF2-');
    const ansDesc = JSON.parse(text) as RTCSessionDescriptionInit;
    await this.pc.setRemoteDescription(ansDesc);
  }

  private waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        pc.removeEventListener('icegatheringstatechange', onState);
        window.clearTimeout(timer);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const timer = window.setTimeout(finish, timeoutMs);
      pc.addEventListener('icegatheringstatechange', onState);
    });
  }

  private setupPeerConnection(isHost: boolean): void {
    this.pendingIce = [];
    const pc = new RTCPeerConnection({ iceServers: this.shouldUsePublicMqtt() ? ICE_SERVERS : [] });
    this.pc = pc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.roomCode && this.roomCode !== 'DIRECT') {
        this.sendSignal({
          sig: 'ice',
          from: this.peerId,
          role: this.role,
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (!this.pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        this.onWebRtcEstablished();
      } else if (st === 'failed' || st === 'disconnected' || st === 'closed') {
        if (this.transport === 'webrtc') {
          this.handlePeerLost();
        }
      }
    };

    if (isHost) {
      const rel = pc.createDataChannel('bf_1v1_rel', { ordered: true });
      const fast = pc.createDataChannel('bf_1v1_fast', { ordered: false, maxRetransmits: 0 });
      this.bindDataChannel(rel, true);
      this.bindDataChannel(fast, false);
    } else {
      pc.ondatachannel = (ev) => {
        const ch = ev.channel;
        this.bindDataChannel(ch, ch.label === 'bf_1v1_rel');
      };
    }
  }

  private bindDataChannel(ch: RTCDataChannel, reliable: boolean): void {
    if (reliable) this.relDc = ch;
    else this.fastDc = ch;

    ch.onopen = () => {
      if (this.relDc?.readyState === 'open' && (this.fastDc?.readyState === 'open' || !this.fastDc)) {
        this.onWebRtcEstablished();
      }
    };

    ch.onclose = () => {
      if (this.transport === 'webrtc' && reliable) {
        this.handlePeerLost();
      }
    };

    ch.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as P2PMessage;
        this.handleIncomingGameMsg(msg);
      } catch {
        // ignore malformed packets
      }
    };
  }

  private onWebRtcEstablished(): void {
    if (this.transport === 'webrtc' && this.state === 'connected') return;
    if (this.relDc?.readyState !== 'open') return;
    this.transport = 'webrtc';
    this.stopSignalingTimers();
    // Close external MQTT broker once direct WebRTC DataChannel is established!
    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }
    if (this.bc) {
      this.bc.close();
      this.bc = null;
    }
    this.startPingLoop();
    this.emitStatus('connected', `P2P DIRECT LINKED • ROOM ${this.roomCode}`);
    this.onPeerConnected?.();
  }

  private armRelayFallback(): void {
    if (this.fallbackTimer !== null) window.clearTimeout(this.fallbackTimer);
    this.fallbackTimer = window.setTimeout(() => {
      if (this.state !== 'connected' && this.remotePeerSeen && this.mqtt?.connected) {
        this.transport = 'relay';
        this.stopSignalingTimers();
        this.startPingLoop();
        this.emitStatus('connected', `P2P RELAY LINKED • ROOM ${this.roomCode}`);
        this.onPeerConnected?.();
      }
    }, 8000);
  }

  private openSignaling(code: string): void {
    // 1. Same-origin BroadcastChannel (zero-latency real WebRTC signaling between browser tabs/contexts!)
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(`bf_1v1_sig_${code}`);
      bc.onmessage = (ev) => {
        if (ev.data && typeof ev.data === 'object') {
          void this.handleSignalFrame(ev.data as SignalFrame);
        }
      };
      this.bc = bc;
    }

    // 2. Public MQTT-over-WSS multi-broker signaling (enabled automatically on github.io / public internet domains!)
    if (this.shouldUsePublicMqtt()) {
      const topic = `bf-iron-horizon/v1/1v1/${code}`;
      const tryBroker = (idx: number) => {
        if (idx >= MQTT_BROKERS.length || this.role === 'none' || this.transport === 'webrtc') return;
        const client = new MiniMqttSignaler(
          MQTT_BROKERS[idx],
          topic,
          `${this.peerId}_${idx}`,
          (txt) => {
            try {
              const frame = JSON.parse(txt) as SignalFrame;
              void this.handleSignalFrame(frame);
            } catch {
              // ignore non-JSON
            }
          },
          () => {
            // Re-announce presence as soon as broker subscribes
            if (this.role === 'guest' && this.state !== 'connected') {
              this.sendSignal({ sig: 'hello', from: this.peerId, role: 'guest' });
            }
          },
          () => {
            if (this.mqtt === client) {
              this.mqtt = null;
              tryBroker(idx + 1);
            }
          }
        );
        this.mqtt = client;
        client.connect();
      };
      tryBroker(0);
    }
  }

  private sendSignal(frame: SignalFrame): void {
    try {
      this.bc?.postMessage(frame);
    } catch {
      // ignore
    }
    if (this.mqtt?.connected) {
      this.mqtt.publish(JSON.stringify(frame));
    }
  }

  private async handleSignalFrame(frame: SignalFrame): Promise<void> {
    if (!frame || frame.from === this.peerId) return;

    if (frame.sig === 'relay' && frame.payload) {
      if (this.transport === 'relay') {
        this.handleIncomingGameMsg(frame.payload);
      } else if (this.state !== 'connected' && this.mqtt?.connected) {
        this.transport = 'relay';
        this.stopSignalingTimers();
        this.startPingLoop();
        this.emitStatus('connected', `P2P RELAY LINKED • ROOM ${this.roomCode}`);
        this.onPeerConnected?.();
        this.handleIncomingGameMsg(frame.payload);
      }
      return;
    }

    const pc = this.pc;
    if (!pc) return;
    this.remotePeerSeen = true;

    try {
      if (frame.sig === 'hello' && this.role === 'host' && !this.offerSent) {
        this.offerSent = true;
        this.emitStatus('connecting', `RIVAL FOUND — NEGOTIATING WEBRTC P2P...`);
        this.armRelayFallback();
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const ld = pc.localDescription!;
        this.sendSignal({
          sig: 'offer',
          from: this.peerId,
          role: 'host',
          sdp: { type: ld.type, sdp: ld.sdp },
        });
      } else if (frame.sig === 'offer' && frame.sdp && this.role === 'guest') {
        if (pc.signalingState !== 'stable') return;
        this.emitStatus('connecting', `HOST FOUND — LINKING WEBRTC P2P...`);
        await pc.setRemoteDescription(frame.sdp);
        await this.flushPendingIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const ld = pc.localDescription!;
        this.sendSignal({
          sig: 'answer',
          from: this.peerId,
          role: 'guest',
          sdp: { type: ld.type, sdp: ld.sdp },
        });
      } else if (frame.sig === 'answer' && frame.sdp && this.role === 'host') {
        if (pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(frame.sdp);
        await this.flushPendingIce();
      } else if (frame.sig === 'ice' && frame.candidate) {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(frame.candidate);
        } else {
          this.pendingIce.push(frame.candidate);
        }
      }
    } catch (err) {
      console.warn('[P2P] Signal handshake step skipped:', err);
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc || !this.pendingIce.length) return;
    const list = this.pendingIce.splice(0, this.pendingIce.length);
    for (const c of list) {
      try {
        await this.pc.addIceCandidate(c);
      } catch {
        // ignore stale ICE candidate
      }
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    const sendPing = () => {
      if (!this.isConnected()) return;
      this.send({ type: 'ping', t: performance.now() }, false);
    };
    sendPing();
    this.pingTimer = window.setInterval(sendPing, 2000);
  }

  private handleIncomingGameMsg(msg: P2PMessage): void {
    if (msg.type === 'ping') {
      this.send({ type: 'pong', t: msg.t }, false);
      return;
    }
    if (msg.type === 'pong') {
      this.rttMs = Math.max(1, Math.round(performance.now() - msg.t));
      this.onStatusChange?.(this.getStatus());
      return;
    }
    if (msg.type === 'leave') {
      this.handlePeerLost();
      return;
    }
    this.onMessage?.(msg);
  }

  /** Sends a game message over WebRTC DataChannel (fast unreliable for 30Hz states, reliable for combat/lobby events). */
  public send(msg: P2PMessage, reliable = true): void {
    if (!this.isConnected()) return;
    const serialized = JSON.stringify(msg);
    if (this.transport === 'webrtc') {
      const ch = reliable ? this.relDc : this.fastDc && this.fastDc.readyState === 'open' ? this.fastDc : this.relDc;
      if (ch && ch.readyState === 'open') {
        try {
          ch.send(serialized);
        } catch {
          // ignore transient buffer pressure on unreliable channel
        }
      }
    } else if (this.transport === 'relay' && this.mqtt?.connected) {
      this.sendSignal({ sig: 'relay', from: this.peerId, role: this.role, payload: msg });
    }
  }

  private stopSignalingTimers(): void {
    if (this.helloTimer !== null) {
      window.clearInterval(this.helloTimer);
      this.helloTimer = null;
    }
    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private handlePeerLost(): void {
    if (this.state === 'disconnected' || this.state === 'idle') return;
    this.stopSignalingTimers();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.transport = 'none';
    this.emitStatus('disconnected', 'RIVAL DISCONNECTED');
    this.onPeerDisconnected?.();
  }

  public disconnect(notifyPeer = true): void {
    if (notifyPeer && this.isConnected()) {
      this.send({ type: 'leave' }, true);
    }
    this.stopSignalingTimers();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.fastDc) {
      try {
        this.fastDc.close();
      } catch {
        // ignore
      }
      this.fastDc = null;
    }
    if (this.relDc) {
      try {
        this.relDc.close();
      } catch {
        // ignore
      }
      this.relDc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }
    this.pendingIce = [];
    this.offerSent = false;
    this.remotePeerSeen = false;
    this.role = 'none';
    this.roomCode = '';
    this.transport = 'none';
    this.rttMs = 0;
    this.emitStatus('idle', "CREATE A ROOM CODE OR ENTER YOUR RIVAL'S CODE TO CONNECT");
  }
}
