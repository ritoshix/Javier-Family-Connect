import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const DEVICE_KEY = 'jfc_presence_device';
const HEARTBEAT_MS = 30_000;
const OFFLINE_MS = 90_000;
const LOGOUT_WAIT_MS = 1_500;

export const FAMILY_ROLES = [
  { id: 'parent', label: 'Parent', emoji: '🛡️' },
  { id: 'son', label: 'Son', emoji: '🚀' },
  { id: 'daughter', label: 'Daughter', emoji: '🌸' },
  { id: 'relative', label: 'Other Relative', emoji: '👤' }
];

export function familyRoleDetails(role) {
  return FAMILY_ROLES.find(({ id }) => id === role) || FAMILY_ROLES[3];
}

export function isActiveProfile(profile) {
  return profile?.status === 'active' && ['admin', 'member'].includes(profile.role);
}

export function rosterFields(profile) {
  return {
    displayName: profile.displayName,
    familyRole: familyRoleDetails(profile.familyRole).id
  };
}

function loadDeviceId() {
  const createId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (/^[0-9a-f]{32}$/.test(stored)) return stored;
    const id = createId();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return createId();
  }
}

export function createPresence(db, onChange) {
  let session;
  let deviceId;

  function publish(state) {
    if (session !== state) return;
    const now = Date.now();
    const members = [...state.members.values()].map(member => {
      let latest = 0;
      let online = false;
      for (const device of member.devices) {
        latest = Math.max(latest, device.lastSeen);
        online ||= device.online && now - device.lastSeen < OFFLINE_MS;
      }
      return { ...member.profile, uid: member.uid, online, lastSeen: latest, loaded: member.loaded };
    });
    onChange(members, state.status);
  }

  function renderSoon(state) {
    clearTimeout(state.refreshTimer);
    if (session !== state) return;
    publish(state);

    const now = Date.now();
    let delay = 30_000; // Refresh relative last-seen labels even when Firestore is quiet.
    for (const member of state.members.values()) {
      for (const { online, lastSeen } of member.devices) {
        const remaining = lastSeen + OFFLINE_MS - now;
        if (online && remaining > 0) delay = Math.min(delay, remaining);
      }
    }
    state.refreshTimer = setTimeout(() => renderSoon(state), delay);
  }

  function writeDevice(state, online) {
    // Transactions fail offline instead of queuing a heartbeat that could become fresh later.
    return runTransaction(db, async transaction => {
      await transaction.get(state.deviceRef);
      if (session !== state) return;
      if ((online && state.signingOut) || (!online && !state.signingOut)) return;
      if (online && (!navigator.onLine || document.visibilityState !== 'visible')) return;
      transaction.set(state.deviceRef, { online, lastSeen: serverTimestamp() });
    });
  }

  function refresh() {
    const state = session;
    if (!state) return;
    renderSoon(state);
    if (state.signingOut || state.heartbeat || !navigator.onLine ||
        document.visibilityState !== 'visible' || !state.members.has(state.uid)) return;
    state.heartbeat = writeDevice(state, true).catch(error => {
      if (session === state && error.code !== 'unavailable' && error.code !== 'permission-denied') {
        console.warn('Firestore presence heartbeat:', error);
      }
    }).finally(() => { state.heartbeat = null; });
  }

  function watchDevices(state, member) {
    member.unsubscribe = onSnapshot(collection(db, 'presence', member.uid, 'devices'),
      { includeMetadataChanges: true }, snapshot => {
        if (session !== state || state.members.get(member.uid) !== member) return;
        if (!member.loaded && snapshot.metadata.fromCache) return;
        member.devices = snapshot.docs.flatMap(item => {
          if (item.metadata.hasPendingWrites) return [];
          const { online, lastSeen } = item.data();
          return lastSeen && lastSeen.toMillis ? [{ online, lastSeen: lastSeen.toMillis() }] : [];
        });
        member.loaded = true;
        renderSoon(state);
      }, error => {
        if (session !== state || state.members.get(member.uid) !== member) return;
        member.loaded = false;
        member.devices = [];
        renderSoon(state);
        if (error.code !== 'permission-denied') console.warn('Firestore presence devices:', error);
      });
  }

  function clearMembers(state) {
    state.members.forEach(member => member.unsubscribe());
    state.members.clear();
  }

  function start(uid) {
    if (session?.uid === uid) return;
    stop();
    deviceId ||= loadDeviceId();
    const state = {
      uid, deviceRef: doc(db, 'presence', uid, 'devices', deviceId),
      members: new Map(), status: 'loading', signingOut: false
    };
    session = state;
    publish(state);
    state.unsubscribe = onSnapshot(collection(db, 'presenceMembers'),
      { includeMetadataChanges: true }, snapshot => {
        if (session !== state || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        const hadOwnRoster = state.members.has(uid);
        const retained = new Set();
        snapshot.forEach(item => {
          retained.add(item.id);
          let member = state.members.get(item.id);
          if (!member) {
            member = { uid: item.id, devices: [], loaded: false };
            state.members.set(item.id, member);
            watchDevices(state, member);
          }
          member.profile = item.data();
        });
        state.members.forEach((member, memberUid) => {
          if (!retained.has(memberUid)) {
            member.unsubscribe();
            state.members.delete(memberUid);
          }
        });
        state.status = state.members.has(uid) ? 'ready' : 'awaiting-roster';
        if (!hadOwnRoster && state.members.has(uid)) refresh();
        else renderSoon(state);
      }, error => {
        if (session !== state) return;
        clearMembers(state);
        state.status = 'unavailable';
        renderSoon(state);
        if (error.code !== 'permission-denied') console.warn('Firestore presence roster:', error);
      });
    state.heartbeatTimer = setInterval(refresh, HEARTBEAT_MS);
  }

  function stop() {
    const state = session;
    if (!state) return;
    session = undefined;
    state.unsubscribe();
    clearMembers(state);
    clearInterval(state.heartbeatTimer);
    clearTimeout(state.refreshTimer);
    onChange([], 'idle');
  }

  async function markOffline() {
    const state = session;
    if (!state) return;
    state.signingOut = true;
    if (!navigator.onLine || !state.members.has(state.uid)) return;
    let deadline;
    try {
      await Promise.race([
        writeDevice(state, false),
        new Promise(resolve => { deadline = setTimeout(resolve, LOGOUT_WAIT_MS); })
      ]);
    } catch (error) {
      console.warn('Firestore presence sign-out:', error);
    } finally {
      clearTimeout(deadline);
    }
  }

  function resume() {
    if (session) session.signingOut = false;
    refresh();
  }

  return { start, stop, refresh, markOffline, resume };
}
