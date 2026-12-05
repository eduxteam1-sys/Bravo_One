if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' ||
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1')
) {
  window.addEventListener(
    'load',
    () => {
      const swUrl = import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js';
      const opts: RegistrationOptions | undefined = import.meta.env.DEV ? {type: 'module'} : undefined;
      navigator.serviceWorker.register(swUrl, opts).catch(() => {
        // En entornos WebView/APK sin /sw.js se omite silenciosamente.
      });
    },
    {once: true},
  );
}
