import { describe, expect, it } from 'vitest';
import { BrowserAdBlocker } from '../src/main/adblocker';

describe('BrowserAdBlocker — LoversLab Popunder & Ad Shield', () => {
  it('blocks known adult ad & popunder popups triggered during LoversLab login', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const current = 'https://www.loverslab.com/login/';

    const exo = blocker.evaluatePopup('https://syndication.realsrv.com/splash.php?idzone=12345', current);
    expect(exo.action).toBe('block_ad');

    const cam = blocker.evaluatePopup('https://chaturbate.com/in/?tour=abc', current);
    expect(cam.action).toBe('block_ad');

    const juicy = blocker.evaluatePopup('https://poweredby.jads.co/adshow.php?adzone=99', current);
    expect(juicy.action).toBe('block_ad');

    expect(blocker.getStatus().blockedPopups).toBe(3);
  });

  it('blocks unknown 0-day cross-origin popups by default and allows 1-click user override', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const current = 'https://www.loverslab.com/files/file/1234-mod/';
    const unknownPopup = 'https://random-new-popunder-9912.xyz/promo';

    const blocked = blocker.evaluatePopup(unknownPopup, current);
    expect(blocked.action).toBe('block_unknown');
    expect(blocker.getStatus().lastBlockedPopup?.host).toBe('random-new-popunder-9912.xyz');
    expect(blocker.getStatus().lastBlockedPopup?.isKnownAd).toBe(false);

    // If user clicks "Open Anyway" for an obscure legitimate mirror, it works cleanly
    blocker.allowHostForSession(unknownPopup);
    expect(blocker.getStatus().lastBlockedPopup).toBeNull();
    expect(blocker.evaluatePopup(unknownPopup, current).action).toBe('allow');
  });

  it('allows legitimate same-site links, trusted mod mirrors, and direct archive downloads', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const current = 'https://www.loverslab.com/files/file/555-anarcis/';

    expect(
      blocker.evaluatePopup('https://www.loverslab.com/login/', current).action
    ).toBe('allow');
    expect(
      blocker.evaluatePopup('https://simfileshare.net/download/123456/', current).action
    ).toBe('allow');
    expect(
      blocker.evaluatePopup('https://www.mediafire.com/file/abc/Mod_v2.zip/file', current).action
    ).toBe('allow');
    expect(
      blocker.evaluatePopup('https://mega.nz/file/xyz#key', current).action
    ).toBe('allow');
    expect(
      blocker.evaluatePopup('https://wicked.cc/downloads/WickedWhims.zip', current).action
    ).toBe('allow');
    expect(
      blocker.evaluatePopup('https://cdn.example-author.org/files/CoolMod_v1.zip', current).action
    ).toBe('allow');
  });

  it('stops same-tab ad redirect hijacks without blocking LoversLab login or downloads', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const current = 'https://www.loverslab.com/login/';

    expect(
      blocker.shouldBlockNavigation('https://a.magsrv.com/click?idzone=42', current).block
    ).toBe(true);
    expect(
      blocker.shouldBlockNavigation('https://stripchat.com/landing', current).block
    ).toBe(true);
    expect(
      blocker.shouldBlockNavigation('https://www.loverslab.com/index.php?/login/', current).block
    ).toBe(false);
    expect(
      blocker.shouldBlockNavigation('https://www.patreon.com/posts/12345', current).block
    ).toBe(false);
  });

  it('blocks ad network scripts while preserving Cloudflare Turnstile, CAPTCHAs, and LoversLab assets', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const sourceUrl = 'https://www.loverslab.com/login/';

    // Ad scripts & popunder scripts blocked
    expect(
      blocker.shouldBlockRequest({
        url: 'https://a.magsrv.com/ad-provider.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(true);
    expect(
      blocker.shouldBlockRequest({
        url: 'https://adserver.juicyads.com/js/jads.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(true);
    expect(
      blocker.shouldBlockRequest({
        url: 'https://cdn.weirdtracker.net/popunder.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(true);

    // Essential login challenges & first-party site scripts allowed
    expect(
      blocker.shouldBlockRequest({
        url: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(
      blocker.shouldBlockRequest({
        url: 'https://js.hcaptcha.com/1/api.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(
      blocker.shouldBlockRequest({
        url: 'https://www.loverslab.com/uploads/javascript_global/root_framework.js',
        sourceUrl,
        resourceType: 'script',
      }).block
    ).toBe(false);
  });

  it('respects Shield toggle and returns cosmetic CSS for LoversLab ad slots', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });
    const css = blocker.getCosmeticCssForPage('https://www.loverslab.com/login/');
    expect(css).toContain('.ipsAdvertisement');

    blocker.setEnabled(false);
    expect(
      blocker.evaluatePopup('https://syndication.realsrv.com/splash.php', 'https://www.loverslab.com/').action
    ).toBe('allow');
    expect(
      blocker.shouldBlockRequest({
        url: 'https://a.magsrv.com/ad-provider.js',
        sourceUrl: 'https://www.loverslab.com/',
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(blocker.getCosmeticCssForPage('https://www.loverslab.com/')).toBe('');
  });
});
