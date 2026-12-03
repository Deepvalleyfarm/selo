/**
 * Google Maps JavaScript API loader for the back office. The key is a browser key restricted by HTTP referrer to the
 * back office host and to the Maps JavaScript API only (VITE_GOOGLE_MAPS_BROWSER_KEY at build time). Without a key, or
 * if Google rejects it, pages fall back to the built-in map.
 */
export const mapsKey = (import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY as string | undefined) || "";
let loading: Promise<any> | null = null;
let failed = false;

export function loadGoogleMaps(): Promise<any> {
  if (!mapsKey || failed) return Promise.reject(new Error("Google Maps is not configured"));
  const w = window as any;
  if (w.google?.maps?.Map) return Promise.resolve(w.google.maps);
  loading ??= new Promise((resolve, reject) => {
    const cb = "__seloMapsReady";
    w[cb] = () => resolve(w.google.maps);
    // Google calls this when the key is invalid or not allowed for this site.
    w.gm_authFailure = () => { failed = true; window.dispatchEvent(new Event("selo-maps-failed")); };
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(mapsKey)}&v=weekly&callback=${cb}`;
    s.async = true; s.defer = true;
    s.onerror = () => { loading = null; failed = true; reject(new Error("Google Maps failed to load")); };
    document.head.appendChild(s);
  });
  return loading;
}
export const mapsFailed = () => failed;
