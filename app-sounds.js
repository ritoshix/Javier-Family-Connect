let context;
let lastMessage = 0;
let ring;
let ringMode;
const ringTones = new Set();
const heard = new Set();

function getAudioContext() {
  const Constructor = window.AudioContext || window.webkitAudioContext;
  if (!Constructor) return null;
  context ||= new Constructor();
  if (context.state !== 'running' && context.state !== 'closed') context.resume().catch(() => {});
  return context;
}

document.addEventListener('pointerdown', () => {
  if (ringMode && context?.state !== 'running') unlockCallSound();
  else { try { getAudioContext(); } catch {} }
}, { passive: true });

function play(notes, activeTones) {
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
    if (activeTones) {
      activeTones.add(tone);
      tone.onended = () => activeTones.delete(tone);
    }
    tone.start(start);
    tone.stop(start + duration);
  }
}

const tones = {
  message: { Chime: [659, 880], Soft: [440, 587], Bright: [880, 1175], Silent: [] },
  call: { Classic: [440, 554], Warm: [330, 440, 523], Bright: [660, 880], Silent: [] }
};
const defaults = { message: 'Chime', call: 'Classic' };

function selectedTone(kind) {
  try {
    const saved = localStorage.getItem('jfc_sound_' + kind);
    if (Object.hasOwn(tones[kind], saved)) return saved;
  } catch {}
  return defaults[kind];
}

function playPreset(kind, preset, activeTones) {
  const call = kind === 'call';
  play(tones[kind][preset].map((frequency, index) => ({
    frequency, delay: index * (call ? 0.29 : 0.11), duration: call ? 0.28 : 0.18
  })), activeTones);
}

export function setupSoundSettings() {
  const dialog = document.getElementById('soundSettings');
  document.getElementById('openSoundSettings').addEventListener('click', () => {
    for (const kind of Object.keys(tones)) document.getElementById(kind + 'Tone').value = selectedTone(kind);
    dialog.showModal();
  });
  for (const kind of Object.keys(tones)) {
    const select = document.getElementById(kind + 'Tone');
    select.replaceChildren(...Object.keys(tones[kind]).map(name => new Option(name, name)));
    const status = document.getElementById('soundSettingsStatus');
    select.addEventListener('change', () => {
      try {
        localStorage.setItem('jfc_sound_' + kind, select.value);
        status.textContent = '';
      } catch {
        status.textContent = 'Could not save the sound setting on this device.';
      }
    });
    document.getElementById(kind + 'TonePreview').addEventListener('click', async () => {
      try {
        const audio = getAudioContext();
        if (audio && audio.state !== 'running' && audio.state !== 'closed') await audio.resume();
        playPreset(kind, select.value);
      } catch {}
    });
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
  playPreset('message', selectedTone('message'));
}

export function callSoundNeedsTap() {
  return selectedTone('call') !== 'Silent' && context?.state !== 'running';
}

export async function unlockCallSound() {
  try {
    const audio = getAudioContext();
    if (audio && audio.state !== 'running' && audio.state !== 'closed') await audio.resume();
    if (audio?.state === 'running' && ringMode) {
      const mode = ringMode;
      stopCallSound();
      ringCall(mode);
    }
  } catch {}
}

export function ringCall(mode = 'incoming') {
  if (ringMode === mode) return;
  stopCallSound();
  ringMode = mode;
  const playRing = () => {
    if (document.visibilityState === 'visible' && context && context.state !== 'running') {
      try { getAudioContext(); } catch {}
    }
    if (mode === 'outgoing') {
      if (selectedTone('call') !== 'Silent') {
        play([{ frequency: 425, delay: 0, duration: 0.42 }, { frequency: 425, delay: 0.56, duration: 0.42 }], ringTones);
      }
    } else {
      playPreset('call', selectedTone('call'), ringTones);
    }
  };
  playRing();
  ring = setInterval(playRing, mode === 'outgoing' ? 2_800 : 1_900);
}

export function stopCallSound() {
  clearInterval(ring);
  ring = null;
  ringMode = null;
  for (const tone of ringTones) tone.stop();
  ringTones.clear();
}
