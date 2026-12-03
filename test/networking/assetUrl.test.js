import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSessionAssetUrl } from '../../src/net/assetUrl.js';

describe('session asset URLs', () => {
  it('loads imported and saved loopback map URLs from the joined LAN host', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0']) {
      assert.equal(
        resolveSessionAssetUrl(`http://${host}:3001/assets/map-id/file`, 'http://192.168.1.5:3001'),
        'http://192.168.1.5:3001/assets/map-id/file',
      );
    }
  });

  it('routes imported images through the room-code transport', () => {
    const base = 'webrtc://hakton-net-room';
    assert.equal(resolveSessionAssetUrl('http://127.0.0.1:3001/assets/map-id/file', base), `${base}/assets/map-id/file`);
    assert.equal(resolveSessionAssetUrl('/assets/maps/my%20map.png', base), `${base}/assets/maps/my%20map.png`);
    assert.equal(resolveSessionAssetUrl(`${base}/assets/map-id/file`, base), `${base}/assets/map-id/file`);
  });

  it('preserves audio access tokens, escaped filenames, and relative assets', () => {
    const base = 'http://192.168.1.5:3001/';
    assert.equal(resolveSessionAssetUrl('http://localhost:3001/soundboard/audio/cue?access=abc%2B123', base), `${base}soundboard/audio/cue?access=abc%2B123`);
    assert.equal(resolveSessionAssetUrl('assets/maps/my%20map.png', base), `${base}assets/maps/my%20map.png`);
    assert.equal(resolveSessionAssetUrl(null, base), null);
    assert.equal(resolveSessionAssetUrl('/assets/maps/map.png', null), '/assets/maps/map.png');
  });

  it('leaves external images and device-local previews unchanged', () => {
    for (const url of ['https://example.com/map.png', 'https://cdn.example.com/assets/map.png', 'data:image/png;base64,abc', 'blob:http://localhost/preview', 'http://localhost:8080/custom-map.png']) {
      assert.equal(resolveSessionAssetUrl(url, 'webrtc://hakton-net-room'), url);
    }
  });
});
