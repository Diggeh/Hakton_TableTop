import { useEffect, useRef, useState } from 'react';
import { useSession } from '../store/sessionStore.js';
import { VOICE_STATUS, useVoice } from '../store/voiceStore.js';
import { CONNECTION_STATUS, DEFAULT_PORT, ROLES } from '../../shared/events.js';
import { encodeInternetCode, encodeRoomCode } from '../../shared/roomCode.js';
import { measureSessionPing, toggleInternetBridge } from '../net/socket.js';
import { joinVoiceMesh } from '../net/voice.js';
import NetworkSettingsDrawer from './NetworkSettingsDrawer.jsx';

export function SessionPing() {
  const connected = useSession((s) => s.connection === CONNECTION_STATUS.CONNECTED);
  const [ping, setPing] = useState(null);

  useEffect(() => {
    setPing(null);
    if (!connected) return;
    let cancelled = false;
    let timer;
    async function sample() {
      const latency = await measureSessionPing();
      if (cancelled) return;
      setPing(latency);
      timer = setTimeout(sample, 5000);
    }
    void sample();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connected]);

  return (
    <span className="session-ping" title="Round-trip time to the session host">
      Ping {connected && ping !== null ? `${ping} ms` : '—'}
    </span>
  );
}

export function VoiceCallJoinBar() {
  const connection = useSession((s) => s.connection);
  const voiceStatus = useVoice((s) => s.status);
  const voiceError = useVoice((s) => s.error);
  const voiceNotice = useVoice((s) => s.notice);
  const listenOnly = useVoice((s) => s.listenOnly);
  const roster = useVoice((s) => s.roster);

  const inCall =
    voiceStatus === VOICE_STATUS.CONNECTED ||
    voiceStatus === VOICE_STATUS.RECONNECTING;
  const joining =
    voiceStatus === VOICE_STATUS.ACQUIRING_MEDIA ||
    voiceStatus === VOICE_STATUS.SIGNALING;
  const sessionConnected = connection === CONNECTION_STATUS.CONNECTED;

  return (
    <div className="voice-join-bar" aria-label="Voice call">
      {inCall ? (
        <div className="voice-join-active">
          <span className="voice-status-badge is-connected">
            {voiceStatus === VOICE_STATUS.RECONNECTING
              ? 'Reconnecting call…'
              : 'In Voice Call'}
          </span>
          <small>{roster.length || 1} in call</small>
        </div>
      ) : (
        <button
          type="button"
          className="primary voice-join-btn"
          disabled={!sessionConnected || joining}
          onClick={() => void joinVoiceMesh()}
        >
          {joining
            ? 'Joining Voice Call…'
            : voiceStatus === VOICE_STATUS.ERROR
              ? 'Retry Voice Call'
              : 'Join Voice Call'}
        </button>
      )}
      {(listenOnly || voiceNotice) && (
        <p className="voice-join-notice" role="status">
          {voiceNotice || 'No mic detected — listen-only'}
        </p>
      )}
      {voiceStatus === VOICE_STATUS.ERROR && voiceError && (
        <p className="voice-join-error" role="alert">
          {voiceError}
        </p>
      )}
    </div>
  );
}

// Presentation of the networking branch's store; never exposes host secrets.
export function SessionStatus() {
  const connection = useSession((s) => s.connection);
  const error = useSession((s) => s.connectionError);
  const user = useSession((s) => s.currentUser);
  const participants = useSession((s) => s.participants);
  const server = useSession((s) => s.serverInfo);
  const bridge = useSession((s) => s.internetBridge);
  const [copiedKey, setCopiedKey] = useState(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const isHost = Boolean(user?.isHost || user?.role === ROLES.DM);
  const lanIp = server?.lanIps?.[0] || '127.0.0.1';
  const port = server?.port || DEFAULT_PORT;
  const lanCode = server?.roomCode || encodeRoomCode(lanIp, port);
  const internetCode =
    bridge?.code ||
    server?.internetCode ||
    encodeInternetCode(`${server?.sessionId || 'default'}:${lanIp}:${port}`);
  const bridgeStatus = bridge?.status || 'offline';

  async function copyCode(key, value) {
    if (!value) return;
    clearTimeout(copyTimer.current);
    setCopiedKey(null);
    setCopyFailed(false);
    try {
      if (window.hakton?.copyRoomCode) {
        if (!await window.hakton.copyRoomCode(value)) throw new Error('Could not copy room code');
      } else {
        await navigator.clipboard.writeText(value);
      }
      setCopiedKey(key);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <div className="session-status" role="status" title={error || undefined}>
      <div className="session-room-codes">
        <button
          type="button"
          className="room-code-pill"
          title="Click to copy Local LAN Room Code"
          onClick={() => copyCode('lan', lanCode)}
        >
          <span className="room-code-label">LAN Code</span>
          <strong>{copiedKey === 'lan' ? 'Copied!' : lanCode}</strong>
        </button>
        <div className="internet-code-group">
          <button
            type="button"
            className="room-code-pill is-webrtc"
            title={
              bridge?.error
                ? `Internet Play (${bridgeStatus}): ${bridge.error}`
                : `Click to copy Internet (WebRTC) Room Code (${bridgeStatus})`
            }
            onClick={() => copyCode('net', internetCode)}
          >
            <span
              className={`internet-bridge-dot is-${bridgeStatus}`}
              aria-hidden="true"
            />
            <span className="room-code-label">Internet Code</span>
            <strong>{copiedKey === 'net' ? 'Copied!' : internetCode}</strong>
          </button>
          {isHost && (
            <button
              type="button"
              className={`internet-toggle-btn ${bridge?.enabled ? 'is-on' : ''}`}
              title={
                bridge?.enabled
                  ? 'Disable Internet Play (switch to LAN-only)'
                  : 'Enable Internet Play (PeerJS)'
              }
              onClick={() => void toggleInternetBridge(!bridge?.enabled)}
            >
              {bridge?.enabled ? 'On' : 'Off'}
            </button>
          )}
        </div>
      </div>
      {copyFailed && <p className="internet-bridge-error" role="alert">Couldn’t copy the room code.</p>}
      {bridge?.error && bridgeStatus === 'error' && (
        <p className="internet-bridge-error" role="alert">
          {bridge.error}
        </p>
      )}
      <div className="session-meta-row">
        {user && (
          <span>
            {user.displayName} · {user.role === ROLES.DM ? 'DM' : 'Player'}
          </span>
        )}
        <span>{participants.filter((p) => p.connected).length} online</span>
        <span className={`connection-${connection}`}>{connection}</span>
      </div>
      <NetworkSettingsDrawer compact />
    </div>
  );
}

export function LiveRoster() {
  const participants = useSession((s) => s.participants);
  const currentUser = useSession((s) => s.currentUser);
  const voiceRoster = useVoice((s) => s.roster);
  const voicePeers = useVoice((s) => s.peers);
  const localPeerId = useVoice((s) => s.peerId);
  const localVideoEnabled = useVoice((s) => s.localVideoEnabled);

  const voiceByPlayerId = new Map();
  for (const entry of voiceRoster) {
    if (entry?.playerId) voiceByPlayerId.set(entry.playerId, entry);
  }

  const activeParticipants = participants
    .filter((p) => p.connected)
    .sort((a, b) => (a.role === ROLES.DM ? 0 : 1) - (b.role === ROLES.DM ? 0 : 1));

  return (
    <div className="player-list-content" aria-label="Live participants">
      {activeParticipants.map((p) => {
        const voiceEntry = voiceByPlayerId.get(p.id);
        const peerId = voiceEntry?.peerId ?? p.peerId;
        const inCall = Boolean(peerId);
        const isSelf = currentUser?.id && p.id === currentUser.id;
        const hasCam = isSelf
          ? Boolean(localPeerId && localVideoEnabled)
          : Boolean(peerId && voicePeers[peerId]?.hasVideo);
        return (
          <div className="live-participant" key={p.id}>
            <span>{p.displayName}</span>
            <span className="live-participant-badges">
              {inCall && <em className="voice-roster-badge">Call</em>}
              {hasCam && <em className="voice-roster-badge is-cam">Cam</em>}
              <small>{p.role === ROLES.DM ? 'DM' : 'Online'}</small>
            </span>
          </div>
        );
      })}
      {!activeParticipants.length && (
        <span className="roster-empty">No active players</span>
      )}
    </div>
  );
}
