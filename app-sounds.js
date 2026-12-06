let context;
let lastMessage = 0;
let ring;
const heard = new Set();

function getAudioContext() {
  const Constructor = window.AudioContext || window.webkitAudioContext;
  if (!Constructor) return null;
  context ||= new Constructor();
  if (context.state === 'suspended') context.resume().catch(() => {});
  return context;
}

document.addEventListener('pointerdown', () => {
  try { getAudioContext(); } catch {}
}, { passive: true });

function play(notes) {
  if (document.visibilityState !== 'visible' || !context || context.state !== 'running') return;
  const now = context.currentTime;
  for (const { frequency, delay, duration } of notes) {
    const tone = context.createOscillator();
    const gain = context.createGain();
    const start = now + delay;
    tone.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.11, start + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    tone.connect(gain).connect(context.destination);
    tone.start(start);
    tone.stop(start + duration);
  }
}

export function playMessageSound(messageId) {
  if (document.visibilityState !== 'visible' || !context || context.state !== 'running') return;
  if (messageId && heard.has(messageId)) return;
  if (messageId) {
    heard.add(messageId);
    if (heard.size > 200) heard.delete(heard.values().next().value);
  }
  if (Date.now() - lastMessage < 900) return;
  lastMessage = Date.now();
  play([{ frequency: 659, delay: 0, duration: 0.15 }, { frequency: 880, delay: 0.11, duration: 0.22 }]);
}

export function ringCall() {
  if (ring) return;
  const playRing = () => play([{ frequency: 440, delay: 0, duration: 0.28 }, { frequency: 554, delay: 0.29, duration: 0.33 }]);
  playRing();
  ring = setInterval(playRing, 1900);
}

export function stopCallSound() {
  clearInterval(ring);
  ring = null;
}
