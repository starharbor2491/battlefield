import {
  MQTT_MAX_RX_BUFFER_BYTES,
  P2PConnState,
  P2PFireMsg,
  P2PHitMsg,
  P2PKillMsg,
  P2PLeaveMsg,
  P2PLobbyMsg,
  P2PMessage,
  P2PPingMsg,
  P2PRematchMsg,
  P2PRole,
  P2PStartMsg,
  P2PStateMsg,
  P2PTransport,
  SignalFrame,
  parseMqttFrames,
  parseP2PMessage,
  parseSignalFrame,
} from './P2PProtocol';

export type {
  P2PConnState,
  P2PFireMsg,
  P2PHitMsg,
  P2PKillMsg,
  P2PLeaveMsg,
  P2PLobbyMsg,
  P2PMessage,
  P2PPingMsg,
  P2PRematchMsg,
  P2PRole,
  P2PStartMsg,
  P2PStateMsg,
  P2PTransport,
};

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ICE_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun3.l.google.com:19302',
      'stun:stun4.l.google.com:19302',
    ],
  },
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.stunprotocol.org:3478'] },
];
const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://mqtt.eclipseprojects.io:443/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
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
 * Zero-dependency MQTT 3.1.1 over WebSocket client for serverless public-broker WebRTC signaling
 * (waits for SUBACK before declaring ready so initial offer/hello frames are never dropped pre-subscription).
 */
class MiniMqttSignaler {
  private ws: WebSocket | null = null;
  private rxBuf: Uint8Array = new Uint8Array(0);
  private pingTimer: number | null = null;
  private connectTimer: number | null = null;
  private subackTimer: number | null = null;
  private packetId = 1;
  private closed = false;
  private failedNotified = false;
  public connected = false;
  public subscribed = false;

  constructor(
    public readonly brokerUrl: string,
    private topic: string,
    private clientId: string,
    private onMessage: (text: string, client: MiniMqttSignaler) => void,
    private onReady: (client: MiniMqttSignaler) => void,
    private onFail: (client: MiniMqttSignaler) => void
  ) {}

  private notifyFailOnce(): void {
    if (this.failedNotified) return;
    this.failedNotified = true;
    this.onFail(this);
  }

  private markSubscribed(): void {
    if (this.subscribed || this.closed) return;
    if (this.subackTimer !== null) {
      window.clearTimeout(this.subackTimer);
      this.subackTimer = null;
    }
    this.subscribed = true;
    this.onReady(this);
  }

  public connect(): void {
    try {
      const ws = new WebSocket(this.brokerUrl, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      this.connectTimer = window.setTimeout(() => {
        if (!this.subscribed && !this.closed) {
          this.close();
          this.notifyFailOnce();
        }
      }, 5500);

      ws.onopen = () => {
        if (this.closed) return;
        ws.send(this.buildConnectPacket());
      };

      ws.onmessage = (ev) => {
        if (this.closed) return;
        const chunk = new Uint8Array(ev.data as ArrayBuffer);
        if (this.rxBuf.length + chunk.length > MQTT_MAX_RX_BUFFER_BYTES) {
          this.close();
          this.notifyFailOnce();
          return;
        }
        const merged = new Uint8Array(this.rxBuf.length + chunk.length);
        merged.set(this.rxBuf, 0);
        merged.set(chunk, this.rxBuf.length);
        this.rxBuf = merged;
        this.parsePackets();
      };

      ws.onerror = () => {
        if (!this.closed && !this.subscribed) {
          this.close();
          this.notifyFailOnce();
        }
      };

      ws.onclose = () => {
        const wasSubscribed = this.subscribed;
        this.clearTimers();
        this.connected = false;
        this.subscribed = false;
        if (!this.closed && !wasSubscribed) {
          this.notifyFailOnce();
        }
      };
    } catch {
      this.notifyFailOnce();
    }
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.subackTimer !== null) {
      window.clearTimeout(this.subackTimer);
      this.subackTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.connected || !this.subscribed) return;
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

  private parsePackets(): void {
    const parsed = parseMqttFrames(this.rxBuf);
    this.rxBuf = parsed.rest;
    if (parsed.protocolError) {
      this.close();
      this.notifyFailOnce();
      return;
    }
    for (const { pktType, hdr, body } of parsed.packets) {
      if (pktType === 2) {
        // CONNACK
        if (this.connectTimer !== null) {
          window.clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
        if (body.length >= 2 && body[1] === 0) {
          this.connected = true;
          this.ws?.send(this.buildSubscribePacket());
          this.pingTimer = window.setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(new Uint8Array([0xc0, 0x00]));
            }
          }, 25000);
          // Wait for SUBACK (pktType === 9) before signaling ready; safety fallback after 1.1s
          this.subackTimer = window.setTimeout(() => this.markSubscribed(), 1100);
        } else {
          this.close();
          this.notifyFailOnce();
          return;
        }
      } else if (pktType === 9) {
        // SUBACK: topic subscription is now live on the broker!
        this.markSubscribed();
      } else if (pktType === 3) {
        // PUBLISH
        if (body.length >= 2) {
          const tLen = (body[0] << 8) | body[1];
          const qos = (hdr >> 1) & 0x03;
          const payloadStart = 2 + tLen + (qos > 0 ? 2 : 0);
          if (payloadStart <= body.length) {
            this.onMessage(decodeUtf8(body.subarray(payloadStart)), this);
          }
        }
      }
    }
  }

  public close(): void {
    this.closed = true;
    this.connected = false;
    this.subscribed = false;
    this.clearTimers();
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
 * - Short 6-char room code signaling via same-origin BroadcastChannel + parallel multi-broker WSS MQTT (ports 443/8084/8884/8081)
 * - SUBACK-gated signaling + automatic offer/answer/ICE replay (eliminates missed-packet handshakes)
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
  private mqttClients: MiniMqttSignaler[] = [];
  private preferredMqtt: MiniMqttSignaler | null = null;
  private failedBrokerCount = 0;
  private pendingIce: RTCIceCandidateInit[] = [];
  private localIceCandidates: RTCIceCandidateInit[] = [];
  private localOffer: RTCSessionDescriptionInit | null = null;
  private localAnswer: RTCSessionDescriptionInit | null = null;
  private remotePeerId: string | null = null;
  private creatingOffer = false;
  private creatingAnswer = false;
  private lastOfferPushAt = 0;
  private lastAnswerPushAt = 0;
  private msgSeq = 0;
  private seenFrameIds = new Set<string>();
  private helloTimer: number | null = null;
  private pingTimer: number | null = null;
  private fallbackTimer: number | null = null;
  private signalingCloseTimer: number | null = null;
  private disconnectGraceTimer: number | null = null;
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

  private hasLiveMqtt(): boolean {
    for (let i = 0; i < this.mqttClients.length; i++) {
      if (this.mqttClients[i].subscribed) return true;
    }
    return false;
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

  private nextMid(): string {
    return `${this.peerId.slice(3, 8)}_${++this.msgSeq}`;
  }

  private rememberFrameId(mid: string | undefined): boolean {
    if (!mid) return true;
    if (this.seenFrameIds.has(mid)) return false;
    if (this.seenFrameIds.size >= 512) {
      const oldest = this.seenFrameIds.values().next().value;
      if (oldest !== undefined) this.seenFrameIds.delete(oldest);
    }
    this.seenFrameIds.add(mid);
    return true;
  }

  /** Creates a new 6-character P2P room as HOST (Team US) and listens for a Guest rival! */
  public hostRoom(customCode?: string): string {
    this.disconnect(false);
    const code = customCode ? P2PManager.sanitizeRoomCode(customCode) : P2PManager.generateRoomCode();
    this.role = 'host';
    this.roomCode = code;
    this.resetHandshakeCaches();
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
    this.resetHandshakeCaches();
    this.setupPeerConnection(false);
    this.openSignaling(code);
    this.emitStatus('connecting', `LOCATING ROOM ${code}...`);

    // Periodically announce guest presence until host completes WebRTC handshake!
    const sendHello = () => {
      if (this.state === 'connected' || this.role !== 'guest') return;
      this.sendSignal({ sig: 'hello', from: this.peerId, role: 'guest' });
    };
    sendHello();
    this.helloTimer = window.setInterval(sendHello, 950);

    // Symmetric-NAT fallback: if MQTT is live & WebRTC ICE fails after 5.5s, seamlessly promote to MQTT relay!
    this.armRelayFallback();
    return true;
  }

  /** Serverless Direct Code (Step 1 — HOST): generates a copyable BF1-... WebRTC Offer code (no external servers!). */
  public async createManualOffer(): Promise<string> {
    this.disconnect(false);
    this.role = 'host';
    this.roomCode = 'DIRECT';
    this.resetHandshakeCaches();
    this.setupPeerConnection(true);
    this.emitStatus('creating', 'GATHERING P2P ICE CANDIDATES...');

    const pc = this.pc!;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.waitForIceGathering(pc, 3200);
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
    this.resetHandshakeCaches();
    this.setupPeerConnection(false);
    this.emitStatus('connecting', 'DECODING OFFER & GENERATING ANSWER...');

    const { prefix, text } = await decompressCode(offerCode);
    if (prefix !== 'BF1') throw new Error('Expected a Host Offer code starting with BF1-');
    const offerDesc = JSON.parse(text) as RTCSessionDescriptionInit;

    const pc = this.pc!;
    await pc.setRemoteDescription(offerDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.waitForIceGathering(pc, 3200);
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
      let srflxGraceTimer: number | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        pc.removeEventListener('icegatheringstatechange', onState);
        pc.removeEventListener('icecandidate', onCand);
        window.clearTimeout(timer);
        if (srflxGraceTimer !== null) window.clearTimeout(srflxGraceTimer);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const onCand = (ev: RTCPeerConnectionIceEvent) => {
        if (!ev.candidate) {
          finish();
          return;
        }
        if (ev.candidate.candidate.includes('typ srflx') && srflxGraceTimer === null) {
          srflxGraceTimer = window.setTimeout(finish, 450);
        }
      };
      const timer = window.setTimeout(finish, timeoutMs);
      pc.addEventListener('icegatheringstatechange', onState);
      pc.addEventListener('icecandidate', onCand);
    });
  }

  private resetHandshakeCaches(): void {
    this.pendingIce = [];
    this.localIceCandidates = [];
    this.localOffer = null;
    this.localAnswer = null;
    this.remotePeerId = null;
    this.creatingOffer = false;
    this.creatingAnswer = false;
    this.lastOfferPushAt = 0;
    this.lastAnswerPushAt = 0;
    this.remotePeerSeen = false;
    this.seenFrameIds.clear();
  }

  private closePeerConnectionOnly(): void {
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
  }

  private setupPeerConnection(isHost: boolean): void {
    this.closePeerConnectionOnly();
    this.pendingIce = [];
    this.localIceCandidates = [];
    this.localOffer = null;
    this.localAnswer = null;
    const pc = new RTCPeerConnection({ iceServers: this.shouldUsePublicMqtt() ? ICE_SERVERS : [] });
    this.pc = pc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.roomCode && this.roomCode !== 'DIRECT') {
        const candJson = ev.candidate.toJSON();
        if (this.localIceCandidates.length < 48) {
          this.localIceCandidates.push(candJson);
        }
        this.sendSignal({
          sig: 'ice',
          from: this.peerId,
          role: this.role,
          candidate: candJson,
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const ice = pc.iceConnectionState;
      if (ice === 'failed' && this.state !== 'connected') {
        this.tryPromoteToRelay();
      } else if (ice === 'connected' || ice === 'completed') {
        this.clearDisconnectGrace();
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        this.clearDisconnectGrace();
        this.onWebRtcEstablished();
      } else if (st === 'disconnected') {
        // Transient Wi-Fi/NAT hiccup: allow 5s for ICE recovery before terminating the duel!
        if (this.transport === 'webrtc' && this.disconnectGraceTimer === null) {
          this.disconnectGraceTimer = window.setTimeout(() => {
            this.disconnectGraceTimer = null;
            if (this.pc === pc && pc.connectionState !== 'connected' && this.transport === 'webrtc') {
              this.handlePeerLost();
            }
          }, 5000);
        }
      } else if (st === 'failed' || st === 'closed') {
        if (this.transport === 'webrtc') {
          this.handlePeerLost();
        } else if (st === 'failed' && this.state !== 'connected') {
          this.tryPromoteToRelay();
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

  private clearDisconnectGrace(): void {
    if (this.disconnectGraceTimer !== null) {
      window.clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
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
      if (typeof ev.data !== 'string' || ev.data.length > 16384) return;
      try {
        const msg = parseP2PMessage(JSON.parse(ev.data));
        if (msg) this.handleIncomingGameMsg(msg);
      } catch {
        // ignore malformed packets
      }
    };
  }

  private closeSignalingBackends(): void {
    if (this.signalingCloseTimer !== null) {
      window.clearTimeout(this.signalingCloseTimer);
      this.signalingCloseTimer = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
    for (let i = 0; i < this.mqttClients.length; i++) {
      this.mqttClients[i].close();
    }
    this.mqttClients = [];
    this.preferredMqtt = null;
  }

  private onWebRtcEstablished(): void {
    if (this.transport === 'webrtc' && this.state === 'connected') return;
    if (this.relDc?.readyState !== 'open') return;
    this.transport = 'webrtc';
    this.stopSignalingTimers();
    this.startPingLoop();
    this.emitStatus('connected', `P2P DIRECT LINKED • ROOM ${this.roomCode}`);
    this.onPeerConnected?.();

    // Keep signaling channels open briefly (4s or until first pong) so any trailing remote ICE / recovery clears!
    if (this.signalingCloseTimer !== null) window.clearTimeout(this.signalingCloseTimer);
    this.signalingCloseTimer = window.setTimeout(() => {
      this.signalingCloseTimer = null;
      if (this.transport === 'webrtc') {
        this.closeSignalingBackends();
      }
    }, 4000);
  }

  private tryPromoteToRelay(): boolean {
    if (this.state === 'connected' || !this.remotePeerSeen || !this.hasLiveMqtt()) return false;
    this.transport = 'relay';
    this.stopSignalingTimers();
    this.startPingLoop();
    this.emitStatus('connected', `P2P RELAY LINKED • ROOM ${this.roomCode}`);
    this.onPeerConnected?.();
    // Immediately notify peer over relay so both sides promote symmetrically
    this.send({ type: 'ping', t: performance.now() }, false);
    return true;
  }

  private armRelayFallback(): void {
    if (this.fallbackTimer !== null) window.clearTimeout(this.fallbackTimer);
    this.fallbackTimer = window.setTimeout(() => {
      this.fallbackTimer = null;
      this.tryPromoteToRelay();
    }, 5500);
  }

  private openSignaling(code: string): void {
    this.closeSignalingBackends();
    this.failedBrokerCount = 0;

    // 1. Same-origin BroadcastChannel (zero-latency real WebRTC signaling between browser tabs/contexts!)
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(`bf_1v1_sig_${code}`);
      bc.onmessage = (ev) => {
        const frame = parseSignalFrame(ev.data);
        if (frame) void this.handleSignalFrame(frame, null);
      };
      this.bc = bc;
    }

    // 2. Parallel Multi-Broker Public MQTT-over-WSS signaling (enabled on public non-localhost domains!)
    if (this.shouldUsePublicMqtt()) {
      const topic = `bf-iron-horizon/v1/1v1/${code}`;
      for (let idx = 0; idx < MQTT_BROKERS.length; idx++) {
        const brokerUrl = MQTT_BROKERS[idx];
        const client = new MiniMqttSignaler(
          brokerUrl,
          topic,
          `${this.peerId}_${idx}`,
          (txt, srcClient) => {
            try {
              const frame = parseSignalFrame(JSON.parse(txt));
              if (frame) void this.handleSignalFrame(frame, srcClient);
            } catch {
              // ignore non-JSON
            }
          },
          (readyClient) => {
            if (this.role === 'none' || this.transport === 'webrtc') {
              readyClient.close();
              return;
            }
            // As soon as SUBACK confirms our subscription on this broker, immediately announce / replay!
            if (this.role === 'guest' && this.state !== 'connected') {
              this.sendSignal({ sig: 'hello', from: this.peerId, role: 'guest' });
            } else if (this.role === 'host' && this.localOffer && this.state !== 'connected') {
              this.replayHostOfferAndIce(true);
            }
          },
          () => {
            this.failedBrokerCount++;
            if (
              this.failedBrokerCount >= MQTT_BROKERS.length &&
              !this.hasLiveMqtt() &&
              this.state !== 'connected' &&
              this.role !== 'none'
            ) {
              this.emitStatus(
                'waiting',
                `ROOM ${this.roomCode} — SIGNAL BROKERS BLOCKED; USE DIRECT CODE (BF1/BF2) TAB`
              );
            }
          }
        );
        this.mqttClients.push(client);
        client.connect();
      }
    }
  }

  private sendSignal(frame: SignalFrame, preferWinningBrokerOnly = false): void {
    const tagged: SignalFrame = frame.mid ? frame : { ...frame, mid: this.nextMid() };
    try {
      this.bc?.postMessage(tagged);
    } catch {
      // ignore
    }
    const serialized = JSON.stringify(tagged);
    if (preferWinningBrokerOnly && this.preferredMqtt?.subscribed) {
      this.preferredMqtt.publish(serialized);
      return;
    }
    for (let i = 0; i < this.mqttClients.length; i++) {
      const c = this.mqttClients[i];
      if (c.subscribed) c.publish(serialized);
    }
  }

  private replayHostOfferAndIce(force = false): void {
    if (!this.localOffer || this.role !== 'host' || this.transport === 'webrtc') return;
    const now = performance.now();
    if (!force && now - this.lastOfferPushAt < 950) return;
    this.lastOfferPushAt = now;
    this.sendSignal({
      sig: 'offer',
      from: this.peerId,
      role: 'host',
      sdp: this.localOffer,
    });
    for (let i = 0; i < this.localIceCandidates.length; i++) {
      this.sendSignal({
        sig: 'ice',
        from: this.peerId,
        role: 'host',
        candidate: this.localIceCandidates[i],
      });
    }
  }

  private replayGuestAnswerAndIce(force = false): void {
    if (!this.localAnswer || this.role !== 'guest' || this.transport === 'webrtc') return;
    const now = performance.now();
    if (!force && now - this.lastAnswerPushAt < 950) return;
    this.lastAnswerPushAt = now;
    this.sendSignal({
      sig: 'answer',
      from: this.peerId,
      role: 'guest',
      sdp: this.localAnswer,
    });
    for (let i = 0; i < this.localIceCandidates.length; i++) {
      this.sendSignal({
        sig: 'ice',
        from: this.peerId,
        role: 'guest',
        candidate: this.localIceCandidates[i],
      });
    }
  }

  private async handleSignalFrame(frame: SignalFrame, srcBroker: MiniMqttSignaler | null): Promise<void> {
    if (!frame || frame.from === this.peerId) return;
    if (!this.rememberFrameId(frame.mid)) return;

    if (srcBroker && srcBroker.subscribed) {
      this.preferredMqtt = srcBroker;
    }

    if (frame.sig === 'relay' && frame.payload) {
      this.remotePeerSeen = true;
      if (this.transport === 'relay') {
        this.handleIncomingGameMsg(frame.payload);
      } else if (this.state !== 'connected' && this.hasLiveMqtt()) {
        this.transport = 'relay';
        this.stopSignalingTimers();
        this.startPingLoop();
        this.emitStatus('connected', `P2P RELAY LINKED • ROOM ${this.roomCode}`);
        this.onPeerConnected?.();
        this.handleIncomingGameMsg(frame.payload);
      }
      return;
    }

    if (this.transport === 'webrtc') return;

    const pc = this.pc;
    if (!pc) return;
    this.remotePeerSeen = true;

    try {
      if (frame.sig === 'hello' && this.role === 'host') {
        // If a brand-new guest arrives after an incomplete handshake with another peer, reset PC cleanly!
        if (this.remotePeerId && this.remotePeerId !== frame.from) {
          this.setupPeerConnection(true);
        }
        this.remotePeerId = frame.from;
        this.armRelayFallback();

        if (this.localOffer) {
          // Guest missed initial offer/ICE or just finished SUBACK — replay cleanly!
          this.replayHostOfferAndIce(false);
          return;
        }
        if (this.creatingOffer) return;
        this.creatingOffer = true;
        try {
          const activePc = this.pc;
          if (!activePc || activePc.signalingState !== 'stable') return;
          this.emitStatus('connecting', `RIVAL FOUND — NEGOTIATING WEBRTC P2P...`);
          const offer = await activePc.createOffer();
          if (this.pc !== activePc) return;
          await activePc.setLocalDescription(offer);
          const ld = activePc.localDescription;
          if (!ld) return;
          this.localOffer = { type: ld.type, sdp: ld.sdp };
          this.replayHostOfferAndIce(true);
        } finally {
          this.creatingOffer = false;
        }
      } else if (frame.sig === 'offer' && frame.sdp && this.role === 'guest') {
        this.remotePeerId = frame.from;
        if (this.localAnswer) {
          // Host missed our answer — replay answer + cached ICE!
          this.replayGuestAnswerAndIce(false);
          return;
        }
        if (this.creatingAnswer || pc.signalingState !== 'stable') return;
        this.creatingAnswer = true;
        try {
          this.emitStatus('connecting', `HOST FOUND — LINKING WEBRTC P2P...`);
          await pc.setRemoteDescription(frame.sdp);
          if (this.pc !== pc) return;
          await this.flushPendingIce();
          const answer = await pc.createAnswer();
          if (this.pc !== pc) return;
          await pc.setLocalDescription(answer);
          const ld = pc.localDescription;
          if (!ld) return;
          this.localAnswer = { type: ld.type, sdp: ld.sdp };
          this.replayGuestAnswerAndIce(true);
        } finally {
          this.creatingAnswer = false;
        }
      } else if (frame.sig === 'answer' && frame.sdp && this.role === 'host') {
        if (pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(frame.sdp);
        await this.flushPendingIce();
      } else if (frame.sig === 'ice' && frame.candidate) {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(frame.candidate);
        } else if (this.pendingIce.length < 64) {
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
      // Once WebRTC bidirectional ping/pong succeeds, we can safely close signaling brokers early
      if (this.transport === 'webrtc' && this.signalingCloseTimer !== null) {
        this.closeSignalingBackends();
      }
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
    } else if (this.transport === 'relay' && this.hasLiveMqtt()) {
      this.sendSignal({ sig: 'relay', from: this.peerId, role: this.role, payload: msg }, true);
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
    this.clearDisconnectGrace();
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
    this.clearDisconnectGrace();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.closePeerConnectionOnly();
    this.closeSignalingBackends();
    this.resetHandshakeCaches();
    this.role = 'none';
    this.roomCode = '';
    this.transport = 'none';
    this.rttMs = 0;
    this.emitStatus('idle', "CREATE A ROOM CODE OR ENTER YOUR RIVAL'S CODE TO CONNECT");
  }
}
