import { doc, getDocFromServer, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { callSoundNeedsTap, ringCall, stopCallSound, unlockCallSound } from './app-sounds.js';

const RENEW_INTERVAL = 30_000;
const MAX_PARTICIPANTS = 10;
const ICE_TIMEOUT = 8_000;
const VIDEO_PROFILES = [
  { maxBitrate: 650_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
  { maxBitrate: 380_000, maxFramerate: 18, scaleResolutionDownBy: 1.25 },
  { maxBitrate: 230_000, maxFramerate: 15, scaleResolutionDownBy: 1.5 },
  { maxBitrate: 150_000, maxFramerate: 12, scaleResolutionDownBy: 2 }
];

function videoProfile(participantCount, connection) {
  const tier = participantCount > 6 ? 3 : participantCount > 4 ? 2 : participantCount > 2 ? 1 : 0;
  const constrained = connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType);
  return VIDEO_PROFILES[Math.min(3, tier + Number(!!constrained))];
}

function videoConstraints(facingMode) {
  return { facingMode, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 24 } };
}

async function applyVideoProfile(sender, quality) {
  const params = sender.getParameters();
  if (!params.encodings?.length) return false;
  for (const encoding of params.encodings) Object.assign(encoding, quality);
  try {
    await sender.setParameters(params);
  } catch {
    // Some browsers accept bitrate limits but reject frame rate or resolution changes.
    const fallback = sender.getParameters();
    if (!fallback.encodings?.length) return false;
    for (const encoding of fallback.encodings) encoding.maxBitrate = quality.maxBitrate;
    await sender.setParameters(fallback);
  }
  return true;
}

const peerKey = (id, local, other) => {
  const [first, second] = local.uid < other.uid ? [local, other] : [other, local];
  return [id, first.uid, second.uid, first.sessionId, second.sessionId].join('~');
};

async function gather(peer, description) {
  await peer.setLocalDescription(description);
  if (peer.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange', check);
        resolve();
      };
      const check = () => {
        if (peer.iceGatheringState === 'complete') finish();
      };
      const timer = setTimeout(finish, ICE_TIMEOUT);
      peer.addEventListener('icegatheringstatechange', check);
    });
  }
  const sdp = peer.localDescription?.sdp;
  if (!sdp || !/^a=candidate:/m.test(sdp)) throw new Error('No network route');
  return sdp;
}

export function createGroupCalls({ db, getAuthUser, selectFamily, onOverlayClosed }) {
  const get = id => document.getElementById(id);
  const banner = get('groupCallBanner');
  const bannerText = get('groupCallBannerText');
  const bannerButton = get('groupCallJoin');
  const overlay = get('callOverlay');
  const status = get('callStatusText');
  const grid = get('remoteCallGrid');
  const localVideo = get('localVideo');
  const localTile = get('localCallTile');
  const minimizedVideo = get('minimizedCallVideo');
  const camera = get('toggleCamBtn');
  const microphone = get('toggleMicBtn');
  const flip = get('flipCamBtn');
  const enableRingtone = get('enableIncomingRingtone');

  let accountUid;
  let unsubscribe;
  let room;
  let roomRevision = 0;
  let local;
  let lastRung;
  let lastJoined;
  let roomTimer;
  let incomingId;
  let facingMode = 'user';

  async function request(user, action, data = {}, path = './api/group-call') {
    const token = await user.getIdToken();
    if (getAuthUser()?.uid !== user.uid) return null;
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...data, action })
    });
  }

  function liveRoom() {
    return room?.expiresAt > Date.now() && participants(room).length ? room : null;
  }

  function participants(group) {
    if (!group) return [];
    return Object.entries(group.members || {})
      .filter(([, member]) => member.validUntil?.toMillis() > Date.now())
      .map(([uid, member]) => ({ ...member, uid }));
  }

  function showBanner(message) {
    const current = liveRoom();
    banner.classList.toggle('hidden', !current && !local && !message);
    bannerButton.classList.toggle('hidden', !current && !local);
    bannerButton.textContent = local ? 'Open call' : lastJoined === current?.callId && current ? 'Rejoin' : 'Join';
    const count = participants(current).length;
    bannerButton.disabled = !local && count >= MAX_PARTICIPANTS;
    if (message) {
      bannerText.textContent = message;
      return;
    }
    if (current) bannerText.textContent = `Active ${current.videoMode ? 'video' : 'voice'} call · ${count}/${MAX_PARTICIPANTS}`;
    else if (local) bannerText.textContent = `Opening ${local.videoMode ? 'video' : 'voice'} call…`;
  }

  function updateCallStatus(call) {
    if (local !== call || !call.joined) return;
    const peers = [...call.peers.values()];
    const connected = peers.filter(link => link.peer.connectionState === 'connected').length;
    const waitingForAnswer = call.startedHere && !peers.length &&
      room?.callId === call.id && room.ringUntil > Date.now();
    if (waitingForAnswer) {
      status.textContent = 'Ringing · waiting for family to join…';
      ringCall('outgoing');
      return;
    }
    stopCallSound();
    if (connected) status.textContent = `Connected · ${connected + 1} in call`;
    else if (peers.some(link => !link.failed)) status.textContent = 'Connecting…';
    else if (peers.length) status.textContent = 'Could not connect to the others. Try another network.';
    else status.textContent = 'Waiting for family to join…';
  }

  function closePeer(link) {
    clearTimeout(link.timeout);
    link.unsubscribe?.();
    link.peer.close();
    link.tile.remove();
    updateMinimizedVideo();
  }

  function failPeer(call, link) {
    if (local !== call || call.peers.get(link.member.uid) !== link) return;
    link.failed = true;
    closePeer(link);
    updateCallStatus(call);
  }

  function attachRemote(call, link) {
    const stream = new MediaStream();
    const tile = document.createElement('article');
    tile.className = 'min-w-0 overflow-hidden rounded-2xl bg-slate-800 text-center';
    const player = document.createElement(call.videoMode ? 'video' : 'audio');
    player.autoplay = true;
    player.playsInline = true;
    if (call.videoMode) player.className = 'bg-black';
    const name = document.createElement('div');
    name.className = 'call-tile-name truncate px-2 py-2 text-sm font-semibold';
    name.textContent = `${link.member.emoji} ${link.member.name}`;
    const enable = document.createElement('button');
    enable.type = 'button';
    enable.textContent = 'Play audio';
    enable.className = 'call-play-audio hidden mx-auto mb-2 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-slate-900';
    enable.addEventListener('click', () => player.play()
      .then(() => enable.classList.add('hidden')).catch(() => {}));
    tile.append(player, name, enable);
    grid.append(tile);
    link.tile = tile;
    link.player = player;
    link.peer.addEventListener('track', event => {
      if (local !== call || call.peers.get(link.member.uid) !== link) return;
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
      if (player.srcObject !== stream) player.srcObject = stream;
      player.play().catch(() => enable.classList.remove('hidden'));
      updateMinimizedVideo();
    });
  }

  async function publishDescription(call, link, type, description) {
    const sdp = await gather(link.peer, description);
    if (local !== call || call.peers.get(link.member.uid) !== link) return;
    const result = await request(call.user, 'signalPeer', {
      callId: call.id, sessionId: call.sessionId, peerUid: link.member.uid,
      peerSessionId: link.member.sessionId, descriptionType: type, sdp
    });
    if (!result?.ok) throw new Error('Could not send group-call description');
  }

  async function tuneVideo(call, link) {
    const quality = call.videoQuality;
    if (local !== call || link.failed || link.peer.connectionState !== 'connected' ||
        !quality || link.appliedQuality === quality || link.adjustingVideo) return;
    const sender = link.peer.getSenders().find(item => item.track?.kind === 'video');
    if (!sender || typeof sender.setParameters !== 'function') return;
    link.adjustingVideo = true;
    try {
      link.appliedQuality = await applyVideoProfile(sender, quality) ? quality : undefined;
    } catch {
      // Unsupported tuning must not interrupt the live call.
    } finally {
      link.adjustingVideo = false;
      if (call.videoQuality !== quality) tuneVideo(call, link);
    }
  }

  function tuneRoomVideo(call) {
    if (!call.videoMode) return;
    call.videoQuality = videoProfile(call.peers.size + 1, navigator.connection);
    for (const link of call.peers.values()) tuneVideo(call, link);
  }

  function openPeer(call, member) {
    const peer = new RTCPeerConnection({ iceServers: call.iceServers });
    const link = { peer, member };
    call.peers.set(member.uid, link);
    call.stream.getTracks().forEach(track => peer.addTrack(track, call.stream));
    attachRemote(call, link);
    const initiator = call.uid < member.uid;
    const key = peerKey(call.id, call, member);
    link.timeout = setTimeout(() => failPeer(call, link), 35_000);
    peer.addEventListener('connectionstatechange', () => {
      if (peer.connectionState === 'connected') {
        clearTimeout(link.timeout);
        tuneVideo(call, link);
      }
      if (peer.connectionState === 'failed') failPeer(call, link);
      updateCallStatus(call);
    });

    link.unsubscribe = onSnapshot(doc(db, 'groupCallPeers', key), snapshot => {
      if (local !== call || link.failed || link.applying || call.peers.get(member.uid) !== link) return;
      const description = snapshot.data()?.[initiator ? 'answer' : 'offer'];
      if (!description) return;
      link.applying = true;
      (async () => {
        await peer.setRemoteDescription({ type: initiator ? 'answer' : 'offer', sdp: description });
        if (!initiator) await publishDescription(call, link, 'answer', await peer.createAnswer());
      })().catch(() => failPeer(call, link));
    }, () => failPeer(call, link));

    if (initiator) {
      peer.createOffer().then(offer => publishDescription(call, link, 'offer', offer))
        .catch(() => failPeer(call, link));
    }
  }

  function syncPeers(call, group) {
    if (local !== call || !call.joined || group?.callId !== call.id) return;
    const people = participants(group);
    const self = people.find(member => member.uid === call.uid);
    if (self?.sessionId !== call.sessionId) {
      closeLocal(false);
      return;
    }
    const otherMembers = new Map(people.filter(member => member.uid !== call.uid).map(member => [member.uid, member]));
    for (const [uid, link] of call.peers) {
      if (otherMembers.get(uid)?.sessionId === link.member.sessionId) continue;
      call.peers.delete(uid);
      closePeer(link);
    }
    for (const member of otherMembers.values()) {
      if (!call.peers.has(member.uid)) openPeer(call, member);
    }
    tuneRoomVideo(call);
    updateCallStatus(call);
  }

  function updateMinimizedVideo() {
    let stream = null;
    if (local?.videoMode && overlay.classList.contains('hidden')) {
      const remote = [...local.peers.values()].find(link => !link.failed &&
        link.player?.srcObject?.getVideoTracks().some(track => track.readyState === 'live'));
      stream = remote?.player.srcObject || (local.cameraOff ? null : local.stream) || null;
    }
    minimizedVideo.classList.toggle('hidden', !stream);
    if (minimizedVideo.srcObject !== stream) {
      minimizedVideo.srcObject = stream;
      if (stream) minimizedVideo.play().catch(() => {});
    }
  }

  function showOverlay() {
    overlay.classList.remove('hidden');
    updateMinimizedVideo();
    const peers = local ? [...local.peers.values()] : [];
    const players = [localVideo, ...peers.map(link => link.player)];
    for (const player of players) {
      if (player?.srcObject) player.play().catch(() => {});
    }
  }

  function closeOverlay() {
    overlay.classList.add('hidden');
    updateMinimizedVideo();
    showBanner();
    onOverlayClosed();
  }

  function closeLocal(notify = true) {
    const call = local;
    local = null;
    incomingId = null;
    stopCallSound();
    if (call) {
      clearInterval(call.renewTimer);
      for (const link of call.peers.values()) closePeer(link);
      call.stream?.getTracks().forEach(track => track.stop());
      call.wakeLock?.release().catch(() => {});
      if (notify && call.joinRequest) {
        call.joinRequest.then(response => {
          if (response?.ok) return request(call.user, 'leaveCall', { callId: call.id, sessionId: call.sessionId });
        }).catch(() => {});
      }
    }
    localVideo.srcObject = null;
    localVideo.classList.add('hidden');
    localTile.classList.add('hidden');
    delete grid.dataset.videoCall;
    grid.replaceChildren(localTile);
    closeOverlay();
  }

  function updateRoom() {
    clearTimeout(roomTimer);
    const current = liveRoom();
    const full = participants(current).length >= MAX_PARTICIPANTS;
    if (local?.joined && current?.callId !== local.id) closeLocal(false);
    if (current && local) syncPeers(local, current);
    if (!local && incomingId && (current?.callId !== incomingId || current.ringUntil <= Date.now() || full)) {
      incomingId = null;
      stopCallSound();
      closeOverlay();
    }
    if (current && !full && !local && current.from.id !== accountUid && current.callId !== lastRung &&
        current.ringUntil > Date.now() && document.visibilityState === 'visible') {
      incomingId = current.callId;
      lastRung = current.callId;
      get('callPeerTitle').textContent = current.from.name;
      get('callModeBadge').textContent = current.videoMode ? 'Incoming group video call' : 'Incoming group voice call';
      status.textContent = 'Ringing…';
      get('incomingCallControls').classList.remove('hidden');
      get('activeCallControls').classList.add('hidden');
      get('minimizeCallBtn').classList.add('hidden');
      showOverlay();
      ringCall();
      enableRingtone.classList.toggle('hidden', !callSoundNeedsTap());
    }
    showBanner();
    if (current) {
      const now = Date.now();
      const deadlines = [current.expiresAt, current.ringUntil, ...participants(current).map(member => member.validUntil.toMillis())]
        .filter(time => time > now);
      if (deadlines.length) roomTimer = setTimeout(updateRoom, Math.min(...deadlines) - now + 25);
    }
  }

  function renew(call) {
    if (local !== call || call.renewing) return;
    call.renewing = true;
    request(call.user, 'renewCall', { callId: call.id, sessionId: call.sessionId })
      .then(response => {
        if (local === call && [403, 410].includes(response?.status)) closeLocal(false);
      }).catch(() => { /* The device lease expires if the connection cannot recover. */ })
      .finally(() => { call.renewing = false; });
  }

  async function join(videoMode, existing = liveRoom()) {
    if (local) {
      showOverlay();
      return;
    }
    const user = getAuthUser();
    if (!user || user.uid !== accountUid) return;
    const call = { id: existing?.callId || 'group_' + crypto.randomUUID(), user, uid: user.uid,
      sessionId: crypto.randomUUID(), videoMode: existing?.videoMode ?? videoMode, startedHere: !existing, peers: new Map() };
    local = call;
    grid.toggleAttribute('data-video-call', call.videoMode);
    incomingId = null;
    stopCallSound();
    selectFamily();
    get('callPeerTitle').textContent = 'Family Room';
    get('callModeBadge').textContent = call.videoMode ? 'Group video call' : 'Group voice call';
    get('incomingCallControls').classList.add('hidden');
    get('activeCallControls').classList.remove('hidden');
    get('minimizeCallBtn').classList.remove('hidden');
    showOverlay();
    status.textContent = call.videoMode ? 'Opening camera and microphone…' : 'Opening microphone…';
    microphone.textContent = '🎙️';
    camera.textContent = '📷';
    microphone.classList.remove('bg-rose-600');
    camera.classList.remove('bg-rose-600');
    camera.classList.toggle('hidden', !call.videoMode);
    flip.classList.toggle('hidden', !call.videoMode);

    try {
      if (!window.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) throw new Error('Calls unsupported');
      const media = navigator.mediaDevices.getUserMedia({
        audio: true, video: call.videoMode ? videoConstraints(facingMode) : false
      }).then(stream => {
        if (local !== call) {
          stream.getTracks().forEach(track => track.stop());
          return null;
        }
        call.stream = stream;
        return stream;
      });
      const [stream, settings] = await Promise.all([media, request(user, 'iceConfig', {}, './api/push')]);
      if (local !== call || !stream) return;
      if (!settings?.ok) throw new Error('Could not load call settings');
      call.iceServers = (await settings.json()).iceServers;
      if (local !== call) return;
      if (call.videoMode) {
        localVideo.srcObject = stream;
        localVideo.classList.remove('hidden');
        localTile.classList.remove('hidden');
        updateMinimizedVideo();
      }

      const previousMembership = room?.members?.[user.uid]?.sessionId;
      call.joinRequest = request(user, existing ? 'joinCall' : 'startCall', {
        callId: call.id, sessionId: call.sessionId, videoMode: call.videoMode
      });
      const result = await call.joinRequest;
      if (local !== call) return;
      if (!result?.ok) {
        const message = result?.status === 409 ? 'The room is full or another call started.'
          : result?.status === 410 ? 'That group call already ended.' : 'Could not join the call.';
        closeLocal(false);
        showBanner(message);
        return;
      }
      call.joined = true;
      lastJoined = call.id;
      const ownSession = room?.members?.[user.uid]?.sessionId;
      if (room?.callId === call.id && ownSession !== previousMembership) syncPeers(call, liveRoom());
      else status.textContent = 'Joining the Family Room…';
      call.renewTimer = setInterval(() => renew(call), RENEW_INTERVAL);
      navigator.wakeLock?.request('screen').then(lock => {
        if (local === call) call.wakeLock = lock;
        else lock.release().catch(() => {});
      }).catch(() => {});
      showBanner();
    } catch (error) {
      if (local !== call) return;
      closeLocal();
      showBanner(error.name === 'NotAllowedError'
        ? (call.videoMode ? 'Allow camera and microphone access to join the video call.'
          : 'Allow microphone access to join the call.')
        : error.name === 'NotFoundError' && call.videoMode ? 'No camera or microphone was found.'
          : 'Could not open the call. Check your connection.');
    }
  }

  bannerButton.addEventListener('click', () => {
    if (local) showOverlay();
    else if (liveRoom()) join(liveRoom().videoMode);
  });
  get('startVoiceCallBtn').addEventListener('click', () => join(false));
  get('startVideoCallBtn').addEventListener('click', () => {
    const current = liveRoom();
    if ((local && !local.videoMode) || (current && !current.videoMode)) {
      showBanner('A voice call is active. Start a video call after it ends.');
      return;
    }
    join(true, current);
  });
  get('acceptCallBtn').addEventListener('click', () => {
    if (incomingId === liveRoom()?.callId) join(room.videoMode);
  });
  enableRingtone.addEventListener('click', async () => {
    await unlockCallSound();
    enableRingtone.classList.toggle('hidden', !callSoundNeedsTap());
  });
  get('declineCallBtn').addEventListener('click', () => closeLocal(false));
  get('endCallBtn').addEventListener('click', () => closeLocal());
  get('minimizeCallBtn').addEventListener('click', closeOverlay);

  microphone.addEventListener('click', () => {
    if (!local?.stream) return;
    local.muted = !local.muted;
    local.stream.getAudioTracks().forEach(track => { track.enabled = !local.muted; });
    microphone.textContent = local.muted ? '🔇' : '🎙️';
    microphone.classList.toggle('bg-rose-600', local.muted);
  });
  camera.addEventListener('click', () => {
    if (!local?.videoMode || !local.stream) return;
    local.cameraOff = !local.cameraOff;
    local.stream.getVideoTracks().forEach(track => { track.enabled = !local.cameraOff; });
    camera.textContent = local.cameraOff ? '🚫' : '📷';
    camera.classList.toggle('bg-rose-600', local.cameraOff);
  });
  flip.addEventListener('click', async () => {
    const call = local;
    const previous = call?.stream?.getVideoTracks()[0];
    if (!previous) return;
    flip.disabled = true;
    let replacement;
    try {
      const next = facingMode === 'user' ? 'environment' : 'user';
      replacement = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(next) });
      const track = replacement.getVideoTracks()[0];
      if (!track || local !== call) return;
      track.enabled = !call.cameraOff;
      const senders = [...call.peers.values()].flatMap(link =>
        link.failed ? [] : link.peer.getSenders().filter(sender => sender.track === previous));
      // Update the local stream first so new peers use the replacement camera.
      call.stream.removeTrack(previous);
      call.stream.addTrack(track);
      replacement = null;
      const swaps = await Promise.allSettled(senders.map(sender => sender.replaceTrack(track)));
      previous.stop();
      if (local === call) {
        localVideo.srcObject = call.stream;
        facingMode = next;
        if (swaps.some(result => result.status === 'rejected')) showBanner('Camera could not change for every connection.');
      }
    } catch (error) {
      console.warn('Group camera switch failed:', error.name);
    } finally {
      replacement?.getTracks().forEach(track => track.stop());
      flip.disabled = false;
    }
  });

  navigator.connection?.addEventListener('change', () => {
    if (local) tuneRoomVideo(local);
  });

  return {
    start(uid) {
      accountUid = uid;
      unsubscribe = onSnapshot(doc(db, 'groupCallSignals', 'family'), { includeMetadataChanges: true }, snapshot => {
        if (accountUid !== uid || snapshot.metadata.fromCache) return;
        roomRevision++;
        room = snapshot.data();
        updateRoom();
      }, error => console.warn('Group call signal unavailable:', error.code));
    },
    async refreshIncoming(callId) {
      if (!accountUid || !callId || local || document.hidden || lastRung === callId) return;
      const uid = accountUid;
      const revision = roomRevision;
      try {
        const snapshot = await getDocFromServer(doc(db, 'groupCallSignals', 'family'));
        const current = snapshot.data();
        if (accountUid !== uid || revision !== roomRevision || current?.callId !== callId) return;
        roomRevision++;
        room = current;
        updateRoom();
      } catch {
        // The normal room listener can still receive the call after reconnecting.
      }
    },
    stop() {
      roomRevision++;
      accountUid = null;
      room = null;
      lastRung = null;
      lastJoined = null;
      unsubscribe?.();
      clearTimeout(roomTimer);
      closeLocal(false);
    },
    isInCall: () => !!local,
    refresh: updateRoom
  };
}
