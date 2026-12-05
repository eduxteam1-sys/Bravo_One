// Gestión de caché offline y prompt de instalación PWA para Bravo One.
import { TEXTURES, ATLASES, SOUNDS, MUSIC_TRACKS } from './assets.js';

export const OFFLINE_CACHE = 'bravo-one-offline-v1';

const GAME_MODULES = [
  '/', '/index.html', '/visor.html', '/css/style.css',
  '/assets/ui/menu.jpg', '/assets/ui/menu_alt.jpg',
  '/vendor/three.module.js', '/vendor/three.core.js',
  '/vendor/addons/utils/BufferGeometryUtils.js',
  '/vendor/addons/shaders/CopyShader.js',
  '/vendor/addons/shaders/LuminosityHighPassShader.js',
  '/vendor/addons/shaders/OutputShader.js',
  '/vendor/addons/postprocessing/Pass.js',
  '/vendor/addons/postprocessing/MaskPass.js',
  '/vendor/addons/postprocessing/RenderPass.js',
  '/vendor/addons/postprocessing/ShaderPass.js',
  '/vendor/addons/postprocessing/UnrealBloomPass.js',
  '/vendor/addons/postprocessing/OutputPass.js',
  '/vendor/addons/postprocessing/EffectComposer.js',
  '/js/main.js', '/js/hud.js', '/js/hudlogic.js', '/js/input.js', '/js/player.js',
  '/js/bots.js', '/js/npcs.js', '/js/world.js', '/js/terrain.js', '/js/structures.js',
  '/js/citadel.js', '/js/build.js', '/js/combat.js', '/js/weapons.js', '/js/items.js',
  '/js/inventory.js', '/js/shield.js', '/js/stamina.js', '/js/physics.js', '/js/drop.js',
  '/js/zone.js', '/js/character.js', '/js/materials.js', '/js/lights.js', '/js/shadows.js',
  '/js/weather.js', '/js/rainfx.js', '/js/skyflash.js', '/js/atmosphere.js', '/js/finish.js',
  '/js/fx.js', '/js/fxpool.js', '/js/cull.js', '/js/audio.js', '/js/sound-settings.js',
  '/js/difficulty.js', '/js/quality.js', '/js/mood.js', '/js/palette.js', '/js/camera-math.js',
  '/js/stats.js', '/js/util.js', '/js/icons.js', '/js/assets.js', '/js/settings.js', '/js/offline.js',
];

export function offlineUrls() {
  const urls = [...GAME_MODULES];
  for (const t of TEXTURES) urls.push(`/assets/textures/${t}.jpg`);
  for (const a of ATLASES) urls.push(`/assets/textures/${a}.jpg`);
  for (const s of SOUNDS) urls.push(`/assets/audio/${s}.mp3`);
  for (const m of Object.values(MUSIC_TRACKS)) urls.push(`/assets/audio/${m}.mp3`);
  return urls;
}

export function isCacheSupported() {
  return typeof window !== 'undefined' && 'caches' in window;
}

export async function hasOfflineCache() {
  if (!isCacheSupported()) return false;
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    const keys = await cache.keys();
    return keys.length >= 20;
  } catch {
    return false;
  }
}

export async function warmOfflineCache(onProgress = () => {}) {
  if (!isCacheSupported()) throw new Error('Caché no disponible en este navegador');
  const cache = await caches.open(OFFLINE_CACHE);
  const urls = offlineUrls();
  let done = 0;
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      try {
        const existing = await cache.match(url);
        if (!existing) {
          const res = await fetch(url, { cache: 'reload' });
          if (res.ok) await cache.put(url, res);
        }
      } catch {
        // continúa con los demás archivos si alguno falla
      } finally {
        onProgress(++done / urls.length);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  return true;
}

export async function clearOfflineCache() {
  if (!isCacheSupported()) return;
  try { await caches.delete(OFFLINE_CACHE); } catch { /* sin acción */ }
}

export function createPWAInstaller(onChange = () => {}) {
  let deferredPrompt = null;
  const isStandalone = () =>
    (window.matchMedia && window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) ||
    window.navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    onChange();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    onChange();
  });

  return {
    get isStandalone() { return isStandalone(); },
    get canPrompt() { return !!deferredPrompt && !isStandalone(); },
    get isIOS() { return isIOS() && !isStandalone(); },
    async install() {
      if (!deferredPrompt) return false;
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') deferredPrompt = null;
      onChange();
      return outcome === 'accepted';
    },
  };
}
