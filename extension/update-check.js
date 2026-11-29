'use strict';

const RELEASES_URL = 'https://api.github.com/repos/Pass-Traveller/xiyi-coursegrading-novnc-clipboard-sync/releases/latest';
const UPDATE_KEY = 'xiyiUpdate';

function normalizeVersion(value) {
  const match = String(value || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

function compareVersions(left, right) {
  const a = normalizeVersion(left) || [0, 0, 0];
  const b = normalizeVersion(right) || [0, 0, 0];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

function createReleaseChecker(chromeApi, fetchImpl = globalThis.fetch) {
  const storage = chromeApi.storage?.local;
  const currentVersion = () => chromeApi.runtime.getManifest().version;
  async function check() {
    try {
      const response = await fetchImpl(RELEASES_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store'
      });
      if (!response.ok) throw new Error(`GitHub release request failed: ${response.status}`);
      const release = await response.json();
      const version = String(release.tag_name || '').replace(/^v/i, '');
      const url = typeof release.html_url === 'string' ? release.html_url : '';
      if (!normalizeVersion(version) || !url || compareVersions(version, currentVersion()) <= 0) {
        await storage?.remove(UPDATE_KEY);
        return { available: false };
      }
      const update = { version, name: String(release.name || `v${version}`), url, publishedAt: release.published_at || null };
      await storage?.set({ [UPDATE_KEY]: update });
      return { available: true, ...update };
    } catch (error) {
      return { available: false, error: String(error?.message || error) };
    }
  }
  async function get() {
    const result = await storage?.get(UPDATE_KEY);
    return result?.[UPDATE_KEY] || null;
  }
  return { check, get };
}

const XiyiUpdate = { RELEASES_URL, compareVersions, createReleaseChecker };
if (typeof globalThis !== 'undefined') globalThis.XiyiUpdate = XiyiUpdate;
if (typeof module !== 'undefined') module.exports = XiyiUpdate;
