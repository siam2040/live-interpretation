// Web app manifest (served at /manifest.webmanifest) — the first PWA building block.
export default function manifest() {
  return {
    name: 'Live Interpretation',
    short_name: 'Interpretation',
    description: 'Host an event and let every listener follow it in their own language.',
    start_url: '/',
    display: 'standalone',
    background_color: '#f8fafc',
    theme_color: '#4f46e5',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
