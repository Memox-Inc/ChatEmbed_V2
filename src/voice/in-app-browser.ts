// Meta in-app browser detection. Port of the website's
// lib/web-call/in-app-browser.ts (MMX-949, MMX-966).
//
// Android Facebook/Instagram in-app browsers ship a WebView that never grants
// getUserMedia (Meta does not implement WebChromeClient.onPermissionRequest),
// so a call cannot work there. Detection is by UA token; there is no feature
// detect for "permission will be auto-denied".

// FBAN/FBAV = Facebook app, FB_IAB = Facebook in-app browser, Instagram = IG.
const META_IAB_RE = /FBAN|FBAV|FB_IAB|Instagram/i;

export function isMetaInAppBrowserUA(ua: string): boolean {
  return META_IAB_RE.test(ua);
}

function currentUA(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent;
}

/** True when a call cannot work in this browser (Android Meta in-app browser). */
export function isMicBlockedInAppBrowser(ua: string = currentUA()): boolean {
  return isMetaInAppBrowserUA(ua) && /Android/i.test(ua);
}
