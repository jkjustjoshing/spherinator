/**
 * Capture feedback. iOS Safari has no Vibration API, so: a synthesized
 * shutter click (Web Audio; must be unlocked from a user gesture, and
 * respects the silent switch) plus a screen flash.
 */
export class Feedback {
  private ctx: AudioContext | null = null;

  /** Call from a user gesture (e.g. the Begin button). */
  unlock(): void {
    try {
      this.ctx ??= new AudioContext();
      void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  shutter(flashEl: HTMLElement): void {
    flashEl.classList.remove('go');
    void flashEl.offsetWidth; // restart animation
    flashEl.classList.add('go');
    this.click();
  }

  private click(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * 0.04);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    src.connect(gain).connect(ctx.destination);
    src.start();
  }
}
