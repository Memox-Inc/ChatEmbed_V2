import { describe, expect, it } from 'vitest';
import { isMetaInAppBrowserUA, isMicBlockedInAppBrowser } from './in-app-browser';

const ANDROID_FB =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.0;]';
const ANDROID_IG =
  'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 Chrome/119.0 Mobile Safari/537.36 Instagram 309.0.0.0';
const IOS_FB =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]';
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

describe('in-app browser', () => {
  it('detects Meta in-app browsers by UA token', () => {
    expect(isMetaInAppBrowserUA(ANDROID_FB)).toBe(true);
    expect(isMetaInAppBrowserUA(ANDROID_IG)).toBe(true);
    expect(isMetaInAppBrowserUA(IOS_FB)).toBe(true);
    expect(isMetaInAppBrowserUA(ANDROID_CHROME)).toBe(false);
  });

  it('blocks the mic only for Android Meta in-app browsers', () => {
    expect(isMicBlockedInAppBrowser(ANDROID_FB)).toBe(true);
    expect(isMicBlockedInAppBrowser(ANDROID_IG)).toBe(true);
    expect(isMicBlockedInAppBrowser(IOS_FB)).toBe(false);
    expect(isMicBlockedInAppBrowser(ANDROID_CHROME)).toBe(false);
  });

  it('reads navigator.userAgent by default', () => {
    expect(isMicBlockedInAppBrowser()).toBe(false); // jsdom UA
  });
});
