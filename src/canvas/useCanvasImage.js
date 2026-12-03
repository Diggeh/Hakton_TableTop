import { useEffect, useState } from 'react';
import { getSocket } from '../net/socket.js';
import { isWebRtcUrl, resolveWebRtcAssetBlobUrl } from '../net/webrtcAssets.js';

/**
 * Loads an image element for Konva without relying on extra dependencies.
 * Supports both HTTP(S)/data/blob URLs and chunked `webrtc://` P2P asset URLs.
 */
export function useCanvasImage(url) {
  const [image, setImage] = useState(null);
  const [status, setStatus] = useState(url ? 'loading' : 'idle');

  useEffect(() => {
    if (!url) {
      setImage(null);
      setStatus('idle');
      return undefined;
    }

    let cancelled = false;
    const element = new window.Image();
    const viaRoomCode = isWebRtcUrl(url);
    const fail = (reason) => {
      if (cancelled) return;
      console.warn('[Hakton] Board image failed:', viaRoomCode ? 'room-code transfer' : 'direct image load', reason);
      setImage(null);
      setStatus('error');
    };
    element.decoding = 'async';
    element.onload = () => {
      if (cancelled) return;
      setImage(element);
      setStatus('loaded');
    };
    element.onerror = () => fail('The image could not be loaded or decoded.');
    setStatus('loading');

    if (viaRoomCode) {
      resolveWebRtcAssetBlobUrl(url, getSocket())
        .then((blobUrl) => {
          if (cancelled) return;
          if (!blobUrl) {
            fail('No asset was returned by the room connection.');
            return;
          }
          element.src = blobUrl;
        })
        .catch((error) => fail(error?.message || 'Asset request failed.'));
    } else {
      element.src = url;
    }

    return () => {
      cancelled = true;
      element.onload = null;
      element.onerror = null;
    };
  }, [url]);

  return { image, status };
}
