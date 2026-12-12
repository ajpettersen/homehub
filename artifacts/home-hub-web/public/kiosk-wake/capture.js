// HomeHub wall screen: hands microphone audio on in 20 ms chunks (small, so
// the wake name is noticed sooner and Talk can record from them), for the
// on-device wake-word listener. Nothing here leaves the tablet.
//
// Once the page sends a port to the listener's worker, every chunk goes
// straight there from the audio thread, so a busy page (a tab re-rendering,
// album art, polling) can't hold the listener up. The page still gets a copy,
// which Talk records from.
class WakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 50);
    this.buffer = new Float32Array(this.size);
    this.filled = 0;
    this.listener = null;
    this.port.onmessage = event => {
      const message = event.data || {};
      if (message.type === "listener" && message.port) this.listener = message.port;
    };
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      let offset = 0;
      while (offset < channel.length) {
        const take = Math.min(channel.length - offset, this.size - this.filled);
        this.buffer.set(channel.subarray(offset, offset + take), this.filled);
        this.filled += take;
        offset += take;
        if (this.filled === this.size) {
          if (this.listener) {
            const copy = this.buffer.slice();
            this.listener.postMessage(copy, [copy.buffer]);
          }
          this.port.postMessage(this.buffer, [this.buffer.buffer]);
          this.buffer = new Float32Array(this.size);
          this.filled = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("homehub-wake-capture", WakeCapture);
