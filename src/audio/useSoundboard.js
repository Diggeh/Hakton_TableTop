import { useEffect, useRef, useState } from 'react';
import { CONNECTION_STATUS, EVENTS } from '../../shared/events.js';
import {
  AUDIO_PATH,
  changeSoundboard,
  currentSoundboard,
  findSoundCue,
  initialSoundboard,
  isValidCueIcon,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  MAX_EFFECT_SECONDS,
  SOUNDBOARD_EVENTS,
} from '../../shared/soundboard.js';
import { getSocket, resolveAssetUrl } from '../net/socket.js';
import { isWebRtcUrl, resolveWebRtcAssetBlobUrl } from '../net/webrtcAssets.js';
import { useSession } from '../store/sessionStore.js';
import {
  createSoundboardPlayer,
  readAudioDuration,
} from './soundboardPlayer.js';

const TIMEOUT_MS = 4000;

export function useSoundboard(preview) {
  const connected = useSession(
    (state) => state.connection === CONNECTION_STATUS.CONNECTED,
  );
  const sessionId = useSession((state) => state.session?.id);
  const userId = useSession((state) => state.currentUser?.id);
  const [enabled, setEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [volume, setVolume] = useState(60);
  const [state, setState] = useState(initialSoundboard);
  const [cues, setCues] = useState([]);
  const [access, setAccess] = useState(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const playback = useRef(null);
  const audible = useRef(true);
  const personalVolume = useRef(60);
  const current = useRef(initialSoundboard);
  const catalog = useRef([]);
  const accessToken = useRef(null);
  const previewFiles = useRef(new Map());
  const upload = useRef(null);
  const serverOffset = useRef(null);
  const generation = useRef(0);
  const endTimers = useRef({ music: null, ambience: null });
  const webrtcAudioUrls = useRef(new Map());

  const clock = () =>
    performance.now() + (preview ? 0 : (serverOffset.current ?? 0));
  const lookup = (id) =>
    findSoundCue(id) ?? catalog.current.find((cue) => cue.id === id);
  const rawUrlFor = (id) => {
    if (preview) return previewFiles.current.get(id);
    if (!accessToken.current) return null;
    return resolveAssetUrl(
      AUDIO_PATH +
        '/' +
        encodeURIComponent(id) +
        '?access=' +
        encodeURIComponent(accessToken.current),
    );
  };
  const urlFor = (id) => {
    const raw = rawUrlFor(id);
    if (!raw) return null;
    if (isWebRtcUrl(raw)) {
      return webrtcAudioUrls.current.get(raw) ?? null;
    }
    return raw;
  };

  function ensureWebRtcCue(cueId) {
    const raw = rawUrlFor(cueId);
    if (!raw || !isWebRtcUrl(raw)) return Promise.resolve(raw);
    const existing = webrtcAudioUrls.current.get(raw);
    if (existing) return Promise.resolve(existing);
    const scope = generation.current;
    return resolveWebRtcAssetBlobUrl(raw, getSocket())
      .then((blobUrl) => {
        if (scope === generation.current && blobUrl) {
          webrtcAudioUrls.current.set(raw, blobUrl);
        }
        return blobUrl;
      })
      .catch(() => null);
  }

  function updateCatalog(items) {
    catalog.current = items;
    setCues(items);
    for (const item of items) {
      if (item?.id && !findSoundCue(item.id)) {
        void ensureWebRtcCue(item.id);
      }
    }
  }

  function syncVolumes(nextState = current.current) {
    playback.current?.setVolumes({
      master: (personalVolume.current * (nextState?.volume ?? 100)) / 10000,
      music: (nextState?.musicVolume ?? 100) / 100,
      ambience: (nextState?.ambienceVolume ?? 100) / 100,
    });
  }

  function getPlayer() {
    playback.current ??= createSoundboardPlayer({
      onStarted: () => {
        setEnabled(true);
        setAudioBlocked(false);
      },
      onError(failure) {
        if (failure.name === 'NotAllowedError') {
          audible.current = false;
          setEnabled(false);
          setAudioBlocked(true);
          setError('Audio output blocked by browser — click Unmute Table Audio.');
        } else setError('This cue could not play.');
      },
    });
    syncVolumes(current.current);
    return playback.current;
  }

  function apply(next, force = false) {
    const prior = current.current;
    const updated = currentSoundboard(next, clock());
    current.current = updated;
    setState(updated);
    syncVolumes(updated);
    if (
      !force &&
      updated.music === prior.music &&
      updated.ambience === prior.ambience &&
      updated.track === prior.track
    ) {
      return;
    }
    clearTimeout(endTimers.current.music);
    clearTimeout(endTimers.current.ambience);
    const activeLayers = {
      music: updated.music ?? null,
      ambience: updated.ambience ?? (!updated.music ? updated.track : null),
    };
    if (!activeLayers.music && !activeLayers.ambience) {
      playback.current?.setLayers({ music: null, ambience: null }, clock, urlFor);
    } else if (audible.current) {
      const readyLayers = {
        music: activeLayers.music,
        ambience: activeLayers.ambience,
      };
      const pendingWebRtc = [];
      for (const [layerName, track] of Object.entries(activeLayers)) {
        if (
          track &&
          !findSoundCue(track.cueId) &&
          isWebRtcUrl(rawUrlFor(track.cueId)) &&
          !urlFor(track.cueId)
        ) {
          readyLayers[layerName] = null;
          pendingWebRtc.push([layerName, track.cueId]);
        }
      }
      if (readyLayers.music || readyLayers.ambience) {
        getPlayer().setLayers(readyLayers, clock, urlFor);
      }
      if (pendingWebRtc.length) {
        const scope = generation.current;
        for (const [layerName, cueId] of pendingWebRtc) {
          void ensureWebRtcCue(cueId).then((blobUrl) => {
            if (scope !== generation.current || !blobUrl) return;
            const live = current.current;
            const liveLayers = {
              music: live.music ?? null,
              ambience: live.ambience ?? (!live.music ? live.track : null),
            };
            if (liveLayers[layerName]?.cueId === cueId && audible.current) {
              getPlayer().setLayers(liveLayers, clock, urlFor);
            }
          });
        }
      }
    }
    for (const [layerName, track] of Object.entries(activeLayers)) {
      if (track?.playing && !track.loop) {
        const finishAt = track.startsAt + track.durationMs - track.positionMs;
        endTimers.current[layerName] = setTimeout(
          () => {
            if (current.current[layerName] === track) {
              apply({ ...current.current, [layerName]: null });
            }
          },
          Math.max(0, finishAt - clock()),
        );
      }
    }
  }

  function trigger(cueId, startsAt) {
    const cue = lookup(cueId);
    if (!cue || !audible.current) return;
    if (!findSoundCue(cue.id) && isWebRtcUrl(rawUrlFor(cue.id)) && !urlFor(cue.id)) {
      const scope = generation.current;
      void ensureWebRtcCue(cue.id).then((blobUrl) => {
        if (scope === generation.current && blobUrl) {
          getPlayer().effect(cue, startsAt, clock, urlFor);
        }
      });
      return;
    }
    getPlayer().effect(cue, startsAt, clock, urlFor);
  }

  useEffect(() => {
    const socket = !preview && connected && userId ? getSocket() : null;
    let active = true;
    let requestId = 0;

    function refresh() {
      const id = ++requestId;
      const start = performance.now();
      socket
        .timeout(TIMEOUT_MS)
        .emit(SOUNDBOARD_EVENTS.REQUEST, {}, (err, result) => {
          if (!active || id !== requestId) return;
          if (err || !result?.ok || result.sessionId !== sessionId) {
            setReady(false);
            setError('Session audio is unavailable.');
            return;
          }
          serverOffset.current =
            result.serverTime - (start + performance.now()) / 2;
          accessToken.current = result.access;
          setAccess(result.access);
          updateCatalog(result.cues);
          setReady(true);
          setError('');
          apply(result.state, true);
        });
    }

    const receive = (update) => {
      if (update?.sessionId !== sessionId || serverOffset.current === null)
        return;
      if (update.action === 'trigger') trigger(update.cueId, update.startsAt);
      else if (
        update.action === 'volume' &&
        update.state.music?.cueId === current.current.music?.cueId &&
        update.state.ambience?.cueId === current.current.ambience?.cueId
      ) {
        apply({
          ...update.state,
          track: current.current.track,
          music: current.current.music,
          ambience: current.current.ambience,
        });
      } else apply(update.state);
    };
    const receiveCatalog = (update) => {
      if (update?.sessionId === sessionId) updateCatalog(update.cues);
    };

    if (socket) {
      socket.on(SOUNDBOARD_EVENTS.UPDATE, receive);
      socket.on(SOUNDBOARD_EVENTS.CATALOG, receiveCatalog);
      socket.on(EVENTS.SESSION_WELCOME, refresh);
      refresh();
    }
    return () => {
      active = false;
      generation.current++;
      socket?.off(SOUNDBOARD_EVENTS.UPDATE, receive);
      socket?.off(SOUNDBOARD_EVENTS.CATALOG, receiveCatalog);
      socket?.off(EVENTS.SESSION_WELCOME, refresh);
      clearTimeout(endTimers.current.music);
      clearTimeout(endTimers.current.ambience);
      playback.current?.stop();
      upload.current?.abort();
      upload.current = null;
      for (const url of previewFiles.current.values()) URL.revokeObjectURL(url);
      previewFiles.current.clear();
      webrtcAudioUrls.current.clear();
      serverOffset.current = null;
      accessToken.current = null;
      current.current = initialSoundboard;
      setState(initialSoundboard);
      updateCatalog([]);
      setAccess(null);
      setImporting(false);
      setReady(false);
      setError('');
    };
  }, [preview, connected, sessionId, userId]);

  useEffect(
    () => () => {
      playback.current?.close();
      playback.current = null;
    },
    [],
  );

  async function enable() {
    setError('');
    const scope = generation.current;
    try {
      await getPlayer().enable();
      if (scope !== generation.current) return false;
      audible.current = true;
      setEnabled(true);
      setAudioBlocked(false);
      apply(current.current, true);
      return true;
    } catch {
      if (scope === generation.current)
        setError('Audio could not start on this device.');
      return false;
    }
  }

  function send(event, payload) {
    const socket = getSocket();
    if (!socket?.connected || !ready) return;
    const scope = generation.current;
    socket.timeout(TIMEOUT_MS).emit(event, payload, (err, result) => {
      if (scope === generation.current && (err || !result?.ok)) {
        setError(result?.error || 'The host did not confirm the change.');
      }
    });
  }

  async function command(action, cueId, value, layer) {
    setError('');
    const scope = generation.current;
    if (['play', 'resume', 'trigger'].includes(action) && !enabled)
      await enable();
    if (scope !== generation.current) return;
    if (!preview)
      return send(SOUNDBOARD_EVENTS.COMMAND, { action, cueId, value, layer });
    if (action === 'trigger') return trigger(cueId, clock());
    const next = changeSoundboard(
      current.current,
      { action, cueId, value, layer },
      lookup(cueId),
      clock(),
    );
    if (next) apply(next);
  }

  async function importAudio(file, kind, layer = 'ambience') {
    if (!file || upload.current || (!preview && !accessToken.current)) return;
    setError('');
    if (
      !/\.(mp3|wav|ogg|oga|opus|flac)$/i.test(file.name) ||
      file.size > MAX_AUDIO_BYTES
    ) {
      setError('Choose an MP3, WAV, Ogg, or FLAC file up to 25 MiB.');
      return;
    }
    const scope = generation.current;
    const controller = new AbortController();
    upload.current = controller;
    setImporting(true);
    const url = URL.createObjectURL(file);
    try {
      const seconds = await readAudioDuration(url);
      if (scope !== generation.current) return;
      if (seconds > MAX_AUDIO_SECONDS)
        throw new Error('Audio must be two hours or shorter.');
      if (kind === 'effect' && seconds > MAX_EFFECT_SECONDS) {
        throw new Error(
          `Sound effects must be ${MAX_EFFECT_SECONDS} seconds or shorter. Import longer files under Music or Ambience.`,
        );
      }
      const name =
        file.name
          .replace(/\.[^.]+$/, '')
          .trim()
          .slice(0, 80) || 'Imported audio';
      const cleanLayer = kind === 'loop' && layer === 'music' ? 'music' : 'ambience';
      if (preview) {
        if (catalog.current.length >= 64)
          throw new Error('The preview audio library is full.');
        const id = 'custom-' + crypto.randomUUID();
        previewFiles.current.set(id, url);
        updateCatalog([
          ...catalog.current,
          {
            id,
            name,
            kind,
            ...(kind === 'loop' ? { layer: cleanLayer } : {}),
            seconds,
          },
        ]);
        return;
      }
      const params = new URLSearchParams({
        name,
        kind,
        ...(kind === 'loop' ? { layer: cleanLayer } : {}),
        seconds: String(seconds),
      });
      const response = await fetch(resolveAssetUrl(AUDIO_PATH + '?' + params), {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + accessToken.current,
          'Content-Type': 'application/octet-stream',
        },
        body: file,
        signal: controller.signal,
      });
      const result = await response.json();
      if (!result.ok)
        throw new Error(result.error || 'Audio could not be imported.');
    } catch (failure) {
      if (scope === generation.current) setError(failure.message);
    } finally {
      if (!preview || ![...previewFiles.current.values()].includes(url))
        URL.revokeObjectURL(url);
      if (upload.current === controller) {
        upload.current = null;
        setImporting(false);
      }
    }
  }

  function removeAudio(id) {
    setError('');
    if (!preview) return send(SOUNDBOARD_EVENTS.REMOVE, id);
    if (current.current.track?.cueId === id) return;
    const url = previewFiles.current.get(id);
    if (url) URL.revokeObjectURL(url);
    previewFiles.current.delete(id);
    updateCatalog(catalog.current.filter((cue) => cue.id !== id));
  }

  function setCueIcon(cueId, icon) {
    if (!cueId || !isValidCueIcon(icon ?? null)) return;
    setError('');
    const nextCues = catalog.current.map((cue) => {
      if (cue.id !== cueId) return cue;
      const updated = { ...cue };
      if (icon === null) delete updated.icon;
      else updated.icon = icon;
      return updated;
    });
    updateCatalog(nextCues);
    if (!preview) {
      send(SOUNDBOARD_EVENTS.ICON, { cueId, icon: icon ?? null });
    }
  }

  return {
    enabled,
    audioBlocked,
    volume,
    state,
    cues,
    error,
    importing,
    command,
    enable,
    importAudio,
    removeAudio,
    setCueIcon,
    canImport: preview || Boolean(access),
    ready: preview || ready,
    changeVolume(value) {
      personalVolume.current = value;
      setVolume(value);
      syncVolumes(current.current);
    },
  };
}
