import { isAirVehicle, VehicleType } from './Config';

/**
 * Hybrid Web Audio API Combat Sound Engine.
 * Combines real layered CC0/MIT .ogg weapon recordings with rich procedural synthesis
 * for tank 120mm cannons, RPGs, explosions, helicopter rotors, hitmarkers, kill chimes,
 * supersonic bullet snaps, F-15 flybys, and Comm Tower Levolution collapse.
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private volume = 0.75;
  private noiseBuffer: AudioBuffer | null = null;
  private ambientStarted = false;
  private vehicleOsc: OscillatorNode | null = null;
  private vehicleGain: GainNode | null = null;
  private rotorLfo: OscillatorNode | null = null;
  private rotorGain: GainNode | null = null;
  private driftFilter: BiquadFilterNode | null = null;
  private driftGain: GainNode | null = null;

  private readonly SAMPLE_FILES: Record<string, string> = {
    rifle_attack: './audio/rifle_attack.ogg',
    rifle_body: './audio/rifle_body.ogg',
    rifle_tail: './audio/rifle_tail.ogg',
    rifle_far: './audio/rifle_far.ogg',
    smg_attack: './audio/smg_attack.ogg',
    smg_body: './audio/smg_body.ogg',
    smg_tail: './audio/smg_tail.ogg',
    sniper_attack: './audio/sniper_attack.ogg',
    sniper_body: './audio/sniper_body.ogg',
    sniper_tail: './audio/sniper_tail.ogg',
    sniper_bolt_back: './audio/sniper_bolt_back.ogg',
    sniper_bolt_fwd: './audio/sniper_bolt_fwd.ogg',
    pistol_attack: './audio/pistol_attack.ogg',
    pistol_body: './audio/pistol_body.ogg',
    pistol_tail: './audio/pistol_tail.ogg',
    lmg_fire: './audio/lmg_fire.ogg',
  };

  public unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      // Subtle master bus compressor so explosions + gunfire punch without clipping
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.14;
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);

      this.createNoiseBuffer();
      void this.preloadSamples();
      this.startAmbientWarzone();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 2.0;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  private jupiterAudioRequested = false;

  private readonly JUPITER_AUDIO_FILES: Record<string, string> = {
    keis_chant: './audio/keis_chant.mp3',
    keis_boss: './audio/keis_boss.mp3',
    keis_jingle: './audio/keis_jingle.mp3',
    jupiter_radio: './audio/jupiter_radio.mp3',
  };

  /** Lazily fetches & decodes real Jupiter 2011 / Keis MP3 audio buffers on first space entry (0 boot cost!). */
  public preloadJupiterAudio(): void {
    if (this.jupiterAudioRequested || !this.ctx) return;
    this.jupiterAudioRequested = true;
    void Promise.all(
      Object.entries(this.JUPITER_AUDIO_FILES).map(async ([key, url]) => {
        if (!this.ctx || this.buffers.has(key)) return;
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const arr = await resp.arrayBuffer();
          if (this.ctx) {
            const decoded = await this.ctx.decodeAudioData(arr);
            this.buffers.set(key, decoded);
          }
        } catch {
          // Synthesized fallback covers offline/headless decode failures
        }
      })
    );
  }

  private async preloadSamples(): Promise<void> {
    if (!this.ctx) return;
    await Promise.all(
      Object.entries(this.SAMPLE_FILES).map(async ([key, url]) => {
        if (!this.ctx) return;
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const arr = await resp.arrayBuffer();
          if (this.ctx) {
            const decoded = await this.ctx.decodeAudioData(arr);
            this.buffers.set(key, decoded);
          }
        } catch {
          // Fallback procedural audio covers any unavailable sample seamlessly
        }
      })
    );
  }

  private activeVoices = 0;
  private readonly maxVoices = 24;
  private lastChannelMs = new Map<string, number>();

  private canEmitVoice(channel: string, minIntervalMs: number, priority = false): boolean {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return false;
    if (this.activeVoices >= (priority ? this.maxVoices + 8 : this.maxVoices)) return false;
    const nowMs = performance.now();
    const prev = this.lastChannelMs.get(channel) ?? 0;
    if (nowMs - prev < minIntervalMs) return false;
    this.lastChannelMs.set(channel, nowMs);
    return true;
  }

  private trackVoice(node: AudioScheduledSourceNode, tailNode?: AudioNode): void {
    this.activeVoices++;
    node.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try {
        node.disconnect();
        tailNode?.disconnect();
      } catch {
        // Already disconnected
      }
    };
  }

  private playSample(key: string, gainVal: number, rate = 1.0, pan = 0, delay = 0): boolean {
    if (!this.ctx || !this.masterGain) return false;
    if (this.activeVoices >= this.maxVoices + 8) return false;
    const buf = this.buffers.get(key);
    if (!buf) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gainVal;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(g);
    g.connect(panner);
    panner.connect(this.masterGain);
    this.trackVoice(src, panner);
    src.start(this.ctx.currentTime + delay);
    return true;
  }

  public playGunshot(
    type: 'rifle' | 'smg' | 'lmg' | 'sniper' | 'pistol' | 'rpg' | 'melee',
    distance = 0,
    pan = 0
  ): void {
    if (type === 'melee') {
      if (distance < 12) this.playKnifeSwing(false);
      return;
    }
    const isPlayer = distance <= 2;
    if (!this.canEmitVoice(isPlayer ? `p_gun_${type}` : 'ai_gun', isPlayer ? 22 : 55, isPlayer)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const atten = distance <= 3 ? 1.0 : Math.max(0.03, 1 / (1 + distance * 0.045));
    if (atten < 0.04) return;
    const pitchJitter = 0.95 + Math.random() * 0.1;

    if (type === 'rpg') {
      this.playRpgLaunch(atten, pan);
      return;
    }

    if (distance > 35 && this.buffers.has('rifle_far')) {
      this.playSample('rifle_far', atten * 0.65, pitchJitter * (type === 'sniper' ? 0.78 : 1.0), pan);
      return;
    }

    let played = false;
    if (type === 'lmg') {
      played = this.playSample('lmg_fire', atten * 0.52, pitchJitter * 0.96, pan);
      this.playSample('rifle_tail', atten * 0.35, 0.92, pan);
    } else {
      const a = this.playSample(`${type}_attack`, atten * 0.72, pitchJitter, pan);
      const b = this.playSample(`${type}_body`, atten * 0.65, pitchJitter, pan);
      this.playSample(`${type}_tail`, atten * 0.48, pitchJitter, pan);
      played = a || b;
    }

    // Add punchy sub-transient kick for player shots
    if (distance <= 2 || !played) {
      this.playSynthPunch(type === 'sniper' ? 85 : type === 'lmg' ? 110 : 130, atten * (played ? 0.25 : 0.6), 0.09);
    }

    if (type === 'sniper' && distance <= 2) {
      this.playSample('sniper_bolt_back', 0.42, 1.0, 0.15, 0.32);
      this.playSample('sniper_bolt_fwd', 0.42, 1.0, 0.15, 0.64);
    }
  }

  private playSynthPunch(freq: number, gain: number, dur: number): void {
    if (!this.ctx || !this.masterGain || this.activeVoices >= this.maxVoices + 8) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 1.8, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(28, freq * 0.35), now + dur);
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  private playRpgLaunch(atten: number, pan: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.exponentialRampToValueAtTime(220, now + 0.65);
    bp.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(atten * 0.85, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now);
    src.stop(now + 0.75);
    this.playSynthPunch(70, atten * 0.75, 0.24);
  }

  public playTankCannon(distance = 0, pan = 0): void {
    const isNear = distance <= 8;
    if (!this.canEmitVoice(isNear ? 'p_tank' : 'ai_tank', isNear ? 60 : 120, isNear)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const atten = distance <= 6 ? 1.0 : Math.max(0.06, 1 / (1 + distance * 0.018));
    const now = this.ctx.currentTime;
    // Massive sub boom
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 0.55);
    og.gain.setValueAtTime(atten * 0.95, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    osc.connect(og);
    og.connect(this.masterGain);
    this.trackVoice(osc, og);
    osc.start(now);
    osc.stop(now + 0.7);

    // Metallic muzzle roar + echo tail
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2200, now);
    lp.frequency.exponentialRampToValueAtTime(160, now + 1.1);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(atten * 0.85, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(noise, p);
    noise.start(now);
    noise.stop(now + 1.25);
  }

  public playExplosion(distance = 0, scale = 1.0, pan = 0): void {
    const safeDist = Number.isFinite(distance) ? Math.max(0, distance) : 0;
    const safeScale = Number.isFinite(scale) ? Math.max(0.2, Math.min(4.0, scale)) : 1.0;
    const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    const isNear = safeDist <= 18;
    if (!this.canEmitVoice(isNear ? 'p_boom' : 'ai_boom', isNear ? 55 : 105, isNear)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const durScale = Math.min(2.45, Math.max(0.58, safeScale * 0.68 + 0.35));
    const loudScale = Math.min(2.25, Math.max(0.6, safeScale * 0.65 + 0.35));
    const atten = Math.min(1, (safeDist <= 14 ? 1.0 : 1 / (1 + safeDist * 0.0105)) * loudScale);
    if (atten < 0.032) return;

    // Authentic speed-of-sound propagation delay (343 m/s, capped cleanly for crisp combat feedback)
    const delay = Math.min(0.85, safeDist / 343);
    const now = this.ctx.currentTime + delay;

    const p = this.ctx.createStereoPanner();
    p.pan.value = safePan;
    p.connect(this.masterGain);

    // 1. Sub-bass concussive pressure chest-thump (120Hz -> 14Hz)
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(safeScale >= 2.2 ? 122 : 96, now);
    osc.frequency.exponentialRampToValueAtTime(14, now + 0.95 * durScale);
    og.gain.setValueAtTime(Math.min(1.0, atten * 0.98), now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 1.1 * durScale);
    osc.connect(og);
    og.connect(p);
    this.trackVoice(osc, og);
    osc.start(now);
    osc.stop(now + 1.15 * durScale);

    // 2. Sharp supersonic shockwave transient crack (decays with distance atmospheric absorption)
    if (safeDist < 190) {
      const crackAtten = atten * Math.max(0.18, 1 - safeDist / 190) * 0.85;
      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.max(700, 2900 - safeDist * 11), now);
      bp.Q.value = 0.85;
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(Math.min(0.95, crackAtten), now);
      cg.gain.exponentialRampToValueAtTime(0.001, now + 0.16 * Math.min(1.6, durScale));
      crack.connect(bp);
      bp.connect(cg);
      cg.connect(p);
      this.trackVoice(crack, cg);
      crack.start(now);
      crack.stop(now + 0.19 * Math.min(1.6, durScale));
    }

    // 3. Rolling archipelago low-pass detonation roar & reverberant rumble tail
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    const startCutoff = Math.max(480, (safeScale >= 2.2 ? 2600 : 1950) - safeDist * 6.5);
    lp.frequency.setValueAtTime(startCutoff, now);
    lp.frequency.exponentialRampToValueAtTime(85, now + 1.55 * durScale);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(Math.min(0.96, atten * 0.90), now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 1.65 * durScale);
    n.connect(lp);
    lp.connect(ng);
    ng.connect(p);
    this.trackVoice(n, p);
    n.start(now);
    n.stop(now + 1.72 * durScale);

    // 4. Heavy blast shrapnel & secondary cook-off debris crackle tail
    if (safeScale >= 1.85 && safeDist < 140) {
      const tailStart = now + 0.24;
      const tail = this.ctx.createBufferSource();
      tail.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(1650, tailStart);
      hp.frequency.exponentialRampToValueAtTime(420, tailStart + 0.95);
      hp.Q.value = 1.6;
      const tg = this.ctx.createGain();
      tg.gain.setValueAtTime(0.001, tailStart);
      tg.gain.linearRampToValueAtTime(Math.min(0.36, atten * 0.34), tailStart + 0.10);
      tg.gain.exponentialRampToValueAtTime(0.001, tailStart + 1.05);
      tail.connect(hp);
      hp.connect(tg);
      tg.connect(p);
      this.trackVoice(tail, tg);
      tail.start(tailStart);
      tail.stop(tailStart + 1.1);
    }
  }

  /** Metallic sloped-armor deflection ricochet ZING-PING! */
  public playRicochet(distance = 0, pan = 0): void {
    const safeDist = Number.isFinite(distance) ? Math.max(0, distance) : 0;
    if (safeDist > 120) return;
    if (!this.canEmitVoice('rico', 75, safeDist < 22)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const atten = Math.min(0.55, 0.45 / (1 + safeDist * 0.03));
    if (atten < 0.03) return;
    const now = this.ctx.currentTime + Math.min(0.35, safeDist / 343);

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
    osc.type = 'triangle';
    const baseF = 2400 + Math.random() * 1400;
    osc.frequency.setValueAtTime(baseF, now);
    osc.frequency.exponentialRampToValueAtTime(620 + Math.random() * 240, now + 0.24);
    g.gain.setValueAtTime(atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(osc, p);
    osc.start(now);
    osc.stop(now + 0.27);
  }

  /** Iconic crisp Battlefield hitmarker tick + metallic headshot ping + addictive kill chime */
  public playHitmarker(headshot: boolean, kill: boolean): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Crisp dry tick
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(headshot ? 2100 : 1450, now);
    osc.frequency.exponentialRampToValueAtTime(headshot ? 900 : 520, now + 0.045);
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + 0.06);

    if (headshot) {
      // Metallic helmet / critical weak-spot dink
      const dink = this.ctx.createOscillator();
      const dg = this.ctx.createGain();
      dink.type = 'sine';
      dink.frequency.setValueAtTime(3150, now);
      dink.frequency.exponentialRampToValueAtTime(2400, now + 0.14);
      dg.gain.setValueAtTime(0.35, now);
      dg.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      dink.connect(dg);
      dg.connect(this.masterGain);
      this.trackVoice(dink, dg);
      dink.start(now);
      dink.stop(now + 0.16);
    }

    if (kill) {
      // Iconic Battlefield dopamine kill confirmation chime
      const chime = this.ctx.createOscillator();
      const cg = this.ctx.createGain();
      chime.type = 'sine';
      chime.frequency.setValueAtTime(1180, now + 0.02);
      chime.frequency.setValueAtTime(1760, now + 0.07);
      cg.gain.setValueAtTime(0.34, now + 0.02);
      cg.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      chime.connect(cg);
      cg.connect(this.masterGain);
      this.trackVoice(chime, cg);
      chime.start(now + 0.02);
      chime.stop(now + 0.3);
    }
  }

  public playBulletSnap(pan = 0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(3400, now);
    hp.frequency.exponentialRampToValueAtTime(900, now + 0.09);
    hp.Q.value = 3.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.35, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(hp);
    hp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now);
    src.stop(now + 0.11);
  }

  public playSpotChirp(): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, now);
    osc.frequency.setValueAtTime(1680, now + 0.045);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  public playReload(reloadDuration = 1.8): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dur = Math.max(0.8, Math.min(4.0, reloadDuration));
    // Mag out click + Mag in clack + bolt rack scaled to weapon's actual reload time!
    [0.02, dur * 0.42, dur * 0.80].forEach((t, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(i === 2 ? 760 : 420 + i * 130, now + t);
      osc.frequency.exponentialRampToValueAtTime(180, now + t + 0.055);
      g.gain.setValueAtTime(0.14, now + t);
      g.gain.exponentialRampToValueAtTime(0.001, now + t + 0.06);
      osc.connect(g);
      g.connect(this.masterGain);
      this.trackVoice(osc, g);
      osc.start(now + t);
      osc.stop(now + t + 0.07);
    });
  }

  public playObjectiveCaptured(friendly: boolean): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = friendly ? [330, 440, 554.37, 659.25] : [311, 277, 220];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1100;
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      g.gain.setValueAtTime(0.16, now + idx * 0.11);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.55);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.masterGain);
      this.trackVoice(osc, g);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.6);
    });
  }

  public playLevolutionCollapse(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // Deep metallic structural groan
    const groan = this.ctx.createOscillator();
    const gg = this.ctx.createGain();
    groan.type = 'sawtooth';
    groan.frequency.setValueAtTime(84, now);
    groan.frequency.linearRampToValueAtTime(42, now + 2.4);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 340;
    gg.gain.setValueAtTime(0.45, now);
    gg.gain.exponentialRampToValueAtTime(0.001, now + 2.8);
    groan.connect(lp);
    lp.connect(gg);
    gg.connect(this.masterGain);
    this.trackVoice(groan, gg);
    groan.start(now);
    groan.stop(now + 2.9);

    // Delayed thunderous ground slam (tracked so match resets cancel cleanly)
    const tid = window.setTimeout(() => {
      this.pendingTimers.delete(tid);
      this.playExplosion(5, 1.8, 0);
    }, 1800);
    this.pendingTimers.add(tid);
  }

  private pendingTimers = new Set<number>();

  public cancelPendingEffects(): void {
    for (const tid of this.pendingTimers) {
      window.clearTimeout(tid);
    }
    this.pendingTimers.clear();
    if (this.driftGain && this.ctx) {
      this.driftGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
    }
  }

  public playJetFlyby(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1400, now);
    bp.frequency.exponentialRampToValueAtTime(220, now + 3.2);
    bp.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 1.1);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.4);
    const p = this.ctx.createStereoPanner();
    p.pan.setValueAtTime(-0.9, now);
    p.pan.linearRampToValueAtTime(0.9, now + 3.2);
    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now);
    src.stop(now + 3.5);
  }

  public playTorpedoLaunch(distance = 0, pan = 0): void {
    const isNear = distance <= 10;
    if (!this.canEmitVoice(isNear ? 'p_torp' : 'ai_torp', 120, isNear)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const atten = distance <= 8 ? 1.0 : Math.max(0.05, 1 / (1 + distance * 0.02));
    const now = this.ctx.currentTime;
    // Compressed-air pneumatic launch thump + underwater cavitation rush
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(520, now);
    lp.frequency.exponentialRampToValueAtTime(140, now + 0.85);
    lp.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(atten * 0.68, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.92);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(lp);
    lp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now);
    src.stop(now + 0.96);
    this.playSynthPunch(62, atten * 0.65, 0.22);
  }

  /** Distinct ascending FPV quadcopter brushless whine + pneumatic catapult pop (layered chorus for swarms!). */
  public playFpvDroneLaunch(distance = 0, isSwarm = false, pan = 0): void {
    const isNear = distance <= 12;
    if (!this.canEmitVoice(isNear ? 'p_fpv' : 'ai_fpv', isSwarm ? 140 : 75, isNear)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const atten = distance <= 10 ? 1.0 : Math.max(0.05, 1 / (1 + distance * 0.018));
    const now = this.ctx.currentTime;

    const voices = isSwarm ? 3 : 1;
    for (let v = 0; v < voices; v++) {
      const startT = now + v * 0.055;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      const baseHz = 360 + v * 95;
      osc.frequency.setValueAtTime(baseHz, startT);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 2.55, startT + 0.28);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 1.9, startT + 0.62);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(980 + v * 220, startT);
      bp.Q.value = 3.2;

      const g = this.ctx.createGain();
      const peak = atten * (isSwarm ? 0.14 : 0.19);
      g.gain.setValueAtTime(0.0001, startT);
      g.gain.linearRampToValueAtTime(peak, startT + 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, startT + 0.66);

      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan + (v - 1) * 0.22));
      osc.connect(bp);
      bp.connect(g);
      g.connect(p);
      p.connect(this.masterGain);
      this.trackVoice(osc, p);
      osc.start(startT);
      osc.stop(startT + 0.70);
    }
    this.playSynthPunch(110, atten * (isSwarm ? 0.50 : 0.35), 0.10);
  }

  public playSonarPing(): void {
    if (!this.canEmitVoice('sonar', 1600, true)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, now);
    osc.frequency.exponentialRampToValueAtTime(1295, now + 0.72);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.75);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + 0.78);
  }

  /** Authentic MANPADS / CLU infrared seeker lock-on tone (pulsing growl while acquiring, crisp high tone when locked!). */
  public playLockTone(locked: boolean): void {
    if (!this.canEmitVoice('lock_tone', locked ? 155 : 220, true)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = locked ? 'square' : 'triangle';
    osc.frequency.setValueAtTime(locked ? 1680 : 940, now);
    if (locked) {
      osc.frequency.setValueAtTime(1820, now + 0.06);
    }
    const dur = locked ? 0.14 : 0.09;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(locked ? 0.095 : 0.075, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /** Ripcord snap + ram-air parachute canopy billow whoosh! */
  public playParachuteDeploy(): void {
    if (!this.canEmitVoice('parachute', 240, true)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(620, now);
    bp.frequency.exponentialRampToValueAtTime(190, now + 0.42);
    bp.Q.value = 1.1;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.42, now + 0.055);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(src, g);
    src.start(now);
    src.stop(now + 0.50);
    this.playSynthPunch(95, 0.32, 0.14);
  }

  /** Distinct launch audio for M9 Bazooka, FIM-92 Stinger SAM & two-stage FGM-148 Javelin! */
  public playMissileLaunch(kind: 'bazooka' | 'stinger' | 'javelin', distance = 0, pan = 0): void {
    const isNear = distance <= 6;
    if (!this.canEmitVoice(isNear ? `p_msl_${kind}` : 'ai_msl', 80, isNear)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const atten = distance <= 3 ? 1.0 : Math.max(0.05, 1 / (1 + distance * 0.025));
    const now = this.ctx.currentTime;

    if (kind === 'javelin') {
      // Stage 1: pneumatic soft-launch thump out of CLU tube
      this.playSynthPunch(78, atten * 0.62, 0.16);
      // Stage 2: delayed main flight booster ignition roar (+0.22s!)
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(980, now + 0.20);
      bp.frequency.exponentialRampToValueAtTime(280, now + 1.15);
      bp.Q.value = 0.7;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.setValueAtTime(0.0001, now + 0.19);
      g.gain.linearRampToValueAtTime(atten * 0.74, now + 0.26);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.20);
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      src.connect(bp);
      bp.connect(g);
      g.connect(p);
      p.connect(this.masterGain);
      this.trackVoice(src, p);
      src.start(now + 0.18);
      src.stop(now + 1.24);
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    if (kind === 'stinger') {
      bp.frequency.setValueAtTime(1650, now);
      bp.frequency.exponentialRampToValueAtTime(420, now + 0.85);
      bp.Q.value = 1.2;
      this.playSynthPunch(115, atten * 0.52, 0.12);
    } else {
      // Heavy tubular Bazooka boom-whoosh
      bp.frequency.setValueAtTime(540, now);
      bp.frequency.exponentialRampToValueAtTime(145, now + 0.92);
      bp.Q.value = 0.65;
      this.playSynthPunch(54, atten * 0.85, 0.24);
    }
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(atten * 0.76, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now);
    src.stop(now + 1.0);
  }

  public playWaterSplash(distance = 0): void {
    if (!this.canEmitVoice('water_splash', 75, distance < 8)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const atten = distance <= 5 ? 0.55 : Math.max(0.04, 0.55 / (1 + distance * 0.035));
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1150, now);
    bp.frequency.exponentialRampToValueAtTime(280, now + 0.36);
    bp.Q.value = 0.7;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(src, g);
    src.start(now);
    src.stop(now + 0.45);
  }

  public updateVehicleEngine(
    mode: 'none' | 'fpv_drone' | VehicleType,
    speedNorm: number
  ): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (mode === 'none') {
      if (this.vehicleGain) this.vehicleGain.gain.setTargetAtTime(0.0001, now, 0.12);
      if (this.rotorGain) this.rotorGain.gain.setTargetAtTime(0.0001, now, 0.12);
      if (this.driftGain) this.driftGain.gain.setTargetAtTime(0.0001, now, 0.06);
      return;
    }

    if (!this.vehicleOsc || !this.vehicleGain) {
      this.vehicleOsc = this.ctx.createOscillator();
      this.vehicleOsc.type = 'sawtooth';
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 180;
      this.vehicleGain = this.ctx.createGain();
      this.vehicleGain.gain.value = 0.0001;
      this.vehicleOsc.connect(lp);
      lp.connect(this.vehicleGain);
      this.vehicleGain.connect(this.masterGain);
      this.vehicleOsc.start();
    }

    if (mode === 'fpv_drone') {
      if (this.rotorGain) this.rotorGain.gain.setTargetAtTime(0.0001, now, 0.08);
      const clampedSpd = Math.max(0, Math.min(1, speedNorm));
      this.vehicleOsc.frequency.setTargetAtTime(220 + clampedSpd * 340, now, 0.05);
      this.vehicleGain.gain.setTargetAtTime(0.045 + clampedSpd * 0.065, now, 0.06);
      return;
    }

    if (isAirVehicle(mode)) {
      const isJet = mode === 'jet';
      this.vehicleGain.gain.setTargetAtTime((isJet ? 0.09 : 0.07) + speedNorm * (isJet ? 0.09 : 0.05), now, 0.1);
      this.vehicleOsc.frequency.setTargetAtTime(
        isJet ? 95 + speedNorm * 165 : 52 + speedNorm * 24,
        now,
        0.09
      );

      if (!this.rotorLfo && this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        src.loop = true;
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 260;
        const chop = this.ctx.createGain();
        chop.gain.value = 0.5;
        this.rotorLfo = this.ctx.createOscillator();
        this.rotorLfo.frequency.value = 11.5;
        const lfoDepth = this.ctx.createGain();
        lfoDepth.gain.value = 0.45;
        this.rotorLfo.connect(lfoDepth);
        lfoDepth.connect(chop.gain);
        this.rotorGain = this.ctx.createGain();
        this.rotorGain.gain.value = 0.0001;
        src.connect(lp);
        lp.connect(chop);
        chop.connect(this.rotorGain);
        this.rotorGain.connect(this.masterGain);
        src.start();
        this.rotorLfo.start();
      }
      if (this.rotorGain && this.rotorLfo) {
        this.rotorGain.gain.setTargetAtTime(
          isJet ? 0.12 + speedNorm * 0.22 : 0.2 + speedNorm * 0.08,
          now,
          0.1
        );
        this.rotorLfo.frequency.setTargetAtTime(
          isJet ? 0.5 : 10.5 + speedNorm * 5.0,
          now,
          0.1
        );
      }
    } else if (mode === 'patrol_boat' || mode === 'warship' || mode === 'drone_mothership' || mode === 'submarine') {
      if (this.rotorGain) this.rotorGain.gain.setTargetAtTime(0.0001, now, 0.12);
      const baseFreq = mode === 'patrol_boat' ? 76 : mode === 'warship' || mode === 'drone_mothership' ? 32 : 28;
      const range = mode === 'patrol_boat' ? 92 : mode === 'warship' ? 26 : 18;
      const gain = mode === 'patrol_boat' ? 0.10 + speedNorm * 0.05 : mode === 'warship' ? 0.13 : 0.08 + speedNorm * 0.03;
      this.vehicleOsc.frequency.setTargetAtTime(baseFreq + speedNorm * range, now, 0.10);
      this.vehicleGain.gain.setTargetAtTime(gain, now, 0.12);
    } else {
      if (this.rotorGain) this.rotorGain.gain.setTargetAtTime(0.0001, now, 0.1);
      const baseFreq = mode === 'icbm_carrier' ? 30 : mode === 'tank' ? 38 : 66;
      const range = mode === 'icbm_carrier' ? 24 : mode === 'tank' ? 32 : 78;
      this.vehicleOsc.frequency.setTargetAtTime(baseFreq + speedNorm * range, now, 0.08);
      this.vehicleGain.gain.setTargetAtTime(mode === 'icbm_carrier' ? 0.15 : mode === 'tank' ? 0.14 : 0.09, now, 0.1);
    }
  }

  /** Continuous biome/surface-tuned drift screech (asphalt) or ice/snow/gravel skid slide audio! */
  public updateDriftAudio(
    intensity: number,
    surface: 'road' | 'ice' | 'snow' | 'sand' | 'grass' | 'rock' | 'water'
  ): void {
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const clInt = this.volume <= 0.001 ? 0 : Math.max(0, Math.min(1, intensity));
    if (clInt < 0.05) {
      if (this.driftGain) this.driftGain.gain.setTargetAtTime(0.0001, now, 0.06);
      return;
    }
    if ((!this.driftFilter || !this.driftGain) && this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      this.driftFilter = this.ctx.createBiquadFilter();
      this.driftFilter.type = 'bandpass';
      this.driftFilter.frequency.value = 1100;
      this.driftFilter.Q.value = 3.2;
      this.driftGain = this.ctx.createGain();
      this.driftGain.gain.value = 0.0001;
      src.connect(this.driftFilter);
      this.driftFilter.connect(this.driftGain);
      this.driftGain.connect(this.masterGain);
      src.start();
    }
    if (!this.driftFilter || !this.driftGain) return;
    if (surface === 'road') {
      this.driftFilter.frequency.setTargetAtTime(1020 + clInt * 520, now, 0.05);
      this.driftFilter.Q.setTargetAtTime(4.5, now, 0.06);
    } else if (surface === 'ice') {
      this.driftFilter.frequency.setTargetAtTime(1320 + clInt * 320, now, 0.05);
      this.driftFilter.Q.setTargetAtTime(2.8, now, 0.06);
    } else {
      this.driftFilter.frequency.setTargetAtTime(420 + clInt * 260, now, 0.05);
      this.driftFilter.Q.setTargetAtTime(1.4, now, 0.06);
    }
    this.driftGain.gain.setTargetAtTime(Math.min(0.16, clInt * 0.16), now, 0.05);
  }

  /** Synthesized military cockpit/naval Radar Warning Receiver (RWR) inbound missile alert chirp */
  public playRwrAlert(urgent = false): void {
    if (!this.canEmitVoice('rwr_alert', urgent ? 190 : 380, true)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const freqs = urgent ? [1760, 2340] : [1320, 1760];
    for (let i = 0; i < 2; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      const t0 = now + i * (urgent ? 0.068 : 0.11);
      const dur = urgent ? 0.048 : 0.072;
      osc.frequency.setValueAtTime(freqs[i], t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.085, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freqs[i];
      bp.Q.value = 3.5;
      osc.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      this.trackVoice(osc, g);
      osc.start(t0);
      osc.stop(t0 + dur + 0.01);
    }
  }

  /** Tactical blade air-slice whoosh + subtle carbon-steel ring */
  public playKnifeSwing(heavy = false): void {
    if (!this.canEmitVoice('knife_swing', 90, true)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dur = heavy ? 0.22 : 0.15;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(heavy ? 1850 : 2500, now);
    bp.frequency.exponentialRampToValueAtTime(heavy ? 520 : 780, now + dur);
    bp.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(heavy ? 0.34 : 0.24, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(src, g);
    src.start(now);
    src.stop(now + dur + 0.02);

    // Subtle brushed-steel shimmer overtone
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(heavy ? 2480 : 3120, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.11);
    og.gain.setValueAtTime(0.045, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(og);
    og.connect(this.masterGain);
    this.trackVoice(osc, og);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  /** Visceral combat knife strike audio (flesh/backstab takedown, metallic clang, or world chip) */
  public playKnifeHit(target: 'flesh' | 'metal' | 'world', backstab = false): void {
    if (!this.canEmitVoice('knife_hit', 75, true)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (target === 'metal') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(2250, now);
      osc.frequency.exponentialRampToValueAtTime(840, now + 0.16);
      g.gain.setValueAtTime(0.20, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(g);
      g.connect(this.masterGain);
      this.trackVoice(osc, g);
      osc.start(now);
      osc.stop(now + 0.20);
      return;
    }

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(target === 'flesh' ? (backstab ? 190 : 155) : 260, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + (backstab ? 0.22 : 0.14));
    og.gain.setValueAtTime(target === 'flesh' ? (backstab ? 0.56 : 0.42) : 0.22, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + (backstab ? 0.24 : 0.16));
    osc.connect(og);
    og.connect(this.masterGain);
    this.trackVoice(osc, og);
    osc.start(now);
    osc.stop(now + 0.25);

    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(target === 'flesh' ? 1450 : 2100, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(target === 'flesh' ? (backstab ? 0.42 : 0.30) : 0.22, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    n.connect(lp);
    lp.connect(ng);
    ng.connect(this.masterGain);
    this.trackVoice(n, ng);
    n.start(now);
    n.stop(now + 0.15);
  }

  /** Heavy vehicle bumper impact + metallic chassis thud for roadkills! */
  public playRoadkillImpact(speed = 18): void {
    if (!this.canEmitVoice('roadkill', 110, true)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const gainScale = Math.min(1.0, Math.max(0.45, speed / 26));

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.26);
    og.gain.setValueAtTime(0.68 * gainScale, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(og);
    og.connect(this.masterGain);
    this.trackVoice(osc, og);
    osc.start(now);
    osc.stop(now + 0.30);

    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(640, now);
    bp.Q.value = 0.9;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.46 * gainScale, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    n.connect(bp);
    bp.connect(ng);
    ng.connect(this.masterGain);
    this.trackVoice(n, ng);
    n.start(now);
    n.stop(now + 0.21);
  }

  /** Colossal Topol-M / Titan Strategic ICBM cold-launch gas-generator pop + roaring solid-rocket boost ignition! */
  public playIcbmLaunch(distance = 0, pan = 0): void {
    const isNear = distance <= 25;
    if (!this.canEmitVoice(isNear ? 'p_icbm' : 'ai_icbm', 260, isNear)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;
    const atten = distance <= 16 ? 1.0 : Math.max(0.08, 1 / (1 + distance * 0.008));
    const now = this.ctx.currentTime;

    // Stage 1: Heavy cold-launch canister mortar pop
    this.playSynthPunch(46, atten * 0.95, 0.42);

    // Stage 2: Main solid-propellant rocket motor roar (+0.32s)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1850, now + 0.28);
    lp.frequency.exponentialRampToValueAtTime(220, now + 2.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.setValueAtTime(0.0001, now + 0.26);
    g.gain.linearRampToValueAtTime(atten * 0.92, now + 0.48);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.9);
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(lp);
    lp.connect(g);
    g.connect(p);
    p.connect(this.masterGain);
    this.trackVoice(src, p);
    src.start(now + 0.24);
    src.stop(now + 3.0);
  }

  /** Metallic house-key ring jingle played as Keis drift & lunge inside the Odyssey 9 spacecraft! */
  public playKeisJingle(pan = 0): void {
    this.preloadJupiterAudio();
    if (!this.canEmitVoice('keis_jingle', 480, false)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    if (this.playSample('keis_jingle', 0.42, 0.90 + Math.random() * 0.22, pan)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(3200 + Math.random() * 650, now);
    g.gain.setValueAtTime(0.10, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    this.trackVoice(osc, g);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  /** Authentic 2011 analog-radio Kei voice chant ("Keys! Keys! Keys! Oh Algo!") + metallic key-ring clinking! */
  public playKeisChant(isBoss = false, pan = 0): void {
    this.preloadJupiterAudio();
    if (!this.canEmitVoice('keis_chant', isBoss ? 650 : 1100, isBoss)) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.ctx.state !== 'running') return;

    const sampleKey = isBoss ? 'keis_boss' : 'keis_chant';
    const rate = isBoss ? 0.94 + Math.random() * 0.10 : 0.88 + Math.random() * 0.24;
    if (this.playSample(sampleKey, isBoss ? 0.82 : 0.62, rate, pan)) {
      this.playSample('keis_jingle', isBoss ? 0.46 : 0.34, 0.92 + Math.random() * 0.2, -pan * 0.5, 0.08);
      return;
    }

    const now = this.ctx.currentTime;
    const baseFreq = isBoss ? 82 : 128 + Math.random() * 34;

    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(baseFreq * 1.18, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.92, now + 0.36);

    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(isBoss ? 1450 : 2100, now);
    f1.frequency.exponentialRampToValueAtTime(isBoss ? 1950 : 2750, now + 0.14);
    f1.frequency.exponentialRampToValueAtTime(isBoss ? 920 : 1200, now + 0.38);
    f1.Q.value = 5.5;

    const vg = this.ctx.createGain();
    vg.gain.setValueAtTime(0.001, now);
    vg.gain.linearRampToValueAtTime(isBoss ? 0.34 : 0.22, now + 0.045);
    vg.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

    osc.connect(f1);
    f1.connect(vg);
    vg.connect(this.masterGain);
    this.trackVoice(osc, vg);
    osc.start(now);
    osc.stop(now + 0.44);
  }

  /** Deep Voyager/Juno-style Jovian electromagnetic plasma howl when approaching Jupiter's looming sky shadow. */
  public playJupiterPulse(intensity = 0.5): void {
    this.preloadJupiterAudio();
    if (!this.canEmitVoice('jupiter_drone', 2800, false)) return;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const gScale = Math.max(0.15, Math.min(1.0, intensity));
    if (this.playSample('jupiter_radio', 0.42 * gScale, 0.92 + Math.random() * 0.14, 0)) {
      return;
    }
    const now = this.ctx.currentTime;

    const oscA = this.ctx.createOscillator();
    const oscB = this.ctx.createOscillator();
    oscA.type = 'sine';
    oscB.type = 'triangle';
    oscA.frequency.setValueAtTime(48, now);
    oscA.frequency.linearRampToValueAtTime(54, now + 1.4);
    oscB.frequency.setValueAtTime(72.4, now);
    oscB.frequency.linearRampToValueAtTime(68.2, now + 1.4);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.20 * gScale, now + 0.45);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.55);

    oscA.connect(lp);
    oscB.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);
    this.trackVoice(oscA, gain);
    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + 1.6);
    oscB.stop(now + 1.6);
  }

  private startAmbientWarzone(): void {
    if (this.ambientStarted || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    this.ambientStarted = true;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 165;
    const g = this.ctx.createGain();
    g.gain.value = 0.045;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.masterGain);
    src.start();
  }
}
