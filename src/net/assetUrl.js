/**
 * Imported art can contain the host's loopback URL from the Electron catalog.
 * Resolve those managed files through the session transport on every device,
 * including old URLs already saved in a campaign. External image URLs stay intact.
 */
export function resolveSessionAssetUrl(assetPath, base) {
  if (!assetPath) return null;
  // A packaged renderer has no HTTP origin of its own. During teardown no
  // session transport is available, so avoid loading managed paths from disk.
  if ((base === 'null' || /^file:/i.test(base)) && /^\/?assets\//.test(assetPath)) return null;
  let path = assetPath;
  if (/^(https?:|webrtc:)/i.test(path)) {
    let url;
    try {
      url = new URL(path);
    } catch {
      return path;
    }
    const loopback = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i.test(url.hostname);
    const managed = url.pathname.startsWith('/assets/') || url.pathname.startsWith('/soundboard/audio/');
    if (!base || !managed || (!loopback && url.protocol !== 'webrtc:')) return path;
    path = `${url.pathname}${url.search}${url.hash}`;
  } else if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) {
    return path;
  }
  if (!base) return path;
  return `${String(base).replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}
