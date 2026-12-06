import fs from 'node:fs';
import path from 'node:path';
import { FiltersEngine, Request, type ElectronRequestType } from '@ghostery/adblocker';
import type { AdBlockerStatus, AdShieldMode, BlockedPopupInfo } from '../shared/types';

const PREBUILT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Essential auth, CAPTCHA, and anti-bot challenge domains that must never be
 * blocked so LoversLab / wicked.cc / CurseForge sign-ins keep working smoothly.
 */
const ESSENTIAL_ALLOWLIST_HOSTS = [
  'challenges.cloudflare.com',
  'turnstile.cloudflare.com',
  'hcaptcha.com',
  'js.hcaptcha.com',
  'newassets.hcaptcha.com',
  'imgs.hcaptcha.com',
  'recaptcha.net',
  'gstatic.com',
  'cdnjs.cloudflare.com',
];

/**
 * Trusted mod-hosting, file-mirror, and sign-in domains that are safe to open
 * directly inside the in-app browser when a page triggers target="_blank".
 */
const TRUSTED_MOD_AND_MIRROR_DOMAINS = [
  'loverslab.com',
  'wicked.cc',
  'wickedwhimsmod.com',
  'curseforge.com',
  'patreon.com',
  'patreonusercontent.com',
  'simfileshare.net',
  'mediafire.com',
  'wetransfer.com',
  'we.tl',
  'mega.nz',
  'mega.co.nz',
  'itch.io',
  'itch.zone',
  'dropbox.com',
  'dropboxusercontent.com',
  'drive.google.com',
  'docs.google.com',
  'accounts.google.com',
  'github.com',
  'githubusercontent.com',
  'gitlab.com',
  'onedrive.live.com',
  '1drv.ms',
  'box.com',
  'pixeldrain.com',
  'gofile.io',
  'catbox.moe',
  'workupload.com',
  'sharemods.com',
  '1fichier.com',
  'sendspace.com',
  'files.fm',
  'thesimsresource.com',
  'simsresource.com',
  'tsrdownloads.com',
  'modthesims.info',
  'syboulette.fr',
  'tumblr.com',
  't.umblr.com',
  'discord.com',
  'discordapp.com',
  'ko-fi.com',
  'buymeacoffee.com',
  'gumroad.com',
  'boosty.to',
  's3.amazonaws.com',
  'amazonaws.com',
  'r2.cloudflarestorage.com',
  'cloudfront.net',
  'b-cdn.net',
  'nexusmods.com',
  'scarletsrealm.com',
];

/**
 * Built-in instant blocklist targeting LoversLab / adult-modding popunders,
 * click-hijackers, banner networks, and major ad/tracker networks.
 * Works synchronously from millisecond 0 even before EasyList finishes loading
 * or when offline.
 */
const POPUNDER_AND_HIJACK_DOMAINS = [
  // ExoClick & adult popunder/banner syndication networks (heavy on LoversLab)
  'exoclick.com',
  'exosrv.com',
  'exdynsrv.com',
  'realsrv.com',
  'magsrv.com',
  'pemsrv.com',
  'exoclick.net',
  // JuicyAds
  'juicyads.com',
  'jads.co',
  // TrafficJunky / TrafficStars / TrafficFactory / TrafficHaus
  'trafficjunky.net',
  'trafficjunky.com',
  'trafficstars.com',
  'tsyndicate.com',
  'trafficfactory.biz',
  'traffichaus.com',
  'thtrack.com',
  // EroAdvertising / PlugRush / CrakRevenue / AdXPansion / Adnium
  'ero-advertising.com',
  'plugrush.com',
  'crakrevenue.com',
  'adxpansion.com',
  'adnium.com',
  'adxxx.com',
  'adultadworld.com',
  // Popunder / clickunder networks
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'propu.sh',
  'clickadu.com',
  'adsterra.com',
  'highperformanceformat.com',
  'profitablegate.com',
  'hilltopads.net',
  'hilltopads.com',
  'onclickalgo.com',
  'onclkds.com',
  'onclickmax.com',
  'betteradsystem.com',
  'admaven.com',
  'popunderjs.com',
  'puhtml.com',
  'pushame.com',
  'monetag.com',
  'alwingulla.com',
  'twinrdsrv.com',
  'adtng.com',
  'adsco.re',
  'clksite.com',
  'clickaine.com',
  'trwl1.com',
  'bidgear.com',
  // Common adult cam / game popup redirect destinations from LoversLab ads
  'chaturbate.com',
  'stripchat.com',
  'bongacams.com',
  'bngpt.com',
  'bngrt.com',
  'livejasmin.com',
  'cam4.com',
  'myfreecams.com',
  'camsoda.com',
  'flirt4free.com',
  'xlivrdr.com',
  'rmhfrtnd.com',
  'nutaku.net',
  'nutaku.com',
  'jerkmate.com',
  'fapceo.com',
  'adultfriendfinder.com',
  'imlive.com',
  'streamate.com',
  'stripcash.com',
  'awempire.com',
  'xcams.com',
];

const STANDARD_DISPLAY_AD_DOMAINS = [
  // Mainstream display ad & tracker networks (allowed in 'popups_only' & on allowlisted creator sites)
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'revcontent.com',
  'mgid.com',
  'adskeeper.com',
  'criteo.com',
  'criteo.net',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'amazon-adsystem.com',
  'adsafeprotected.com',
  'moatads.com',
  'scorecardresearch.com',
  'quantserve.com',
];

const KNOWN_AD_AND_POPUNDER_DOMAINS = [
  ...POPUNDER_AND_HIJACK_DOMAINS,
  ...STANDARD_DISPLAY_AD_DOMAINS,
];

const POPUP_ONLY_ABP_FILTERS = [
  ...POPUNDER_AND_HIJACK_DOMAINS.map((d) => `||${d}^`),
  // Common popunder/ad script path signatures (third-party only)
  '/popunder.$script,third-party',
  '/popunder/$script,third-party',
  '/ad-provider.js$script',
  '/adprovider.js$script',
  '/pu.js$script,third-party',
  '/pop.js$script,third-party',
  '/under.js$script,third-party',
  '/ads/pop$third-party',
].join('\n');

const BUILTIN_ABP_FILTERS = [
  POPUP_ONLY_ABP_FILTERS,
  ...STANDARD_DISPLAY_AD_DOMAINS.map((d) => `||${d}^`),
].join('\n');

const AD_PATH_OR_QUERY_PATTERNS = [
  /\/(adclick|adserver|popunder|clickunder|out\.php|bannerclick)\b/i,
  /[?&](idzone|zoneid|exo_zone|popunder|ad_id|clickid)=/i,
];

const DIRECT_MOD_FILE_RE = /\.(zip|rar|7z|package|ts4script)(\?.*)?$/i;

/**
 * Targeted cosmetic CSS hiding Invision Community / LoversLab ad slots and
 * third-party ad iframes without affecting login forms or download buttons.
 */
const BUILTIN_COSMETIC_CSS = `
.ipsAdvertisement,
[data-ipsAd],
[data-role="advertisement"],
.cAdvertisement,
.exo-native-widget,
.juicyads-banner,
ins.adsbygoogle,
iframe[src*="exoclick"],
iframe[src*="exosrv"],
iframe[src*="realsrv"],
iframe[src*="magsrv"],
iframe[src*="pemsrv"],
iframe[src*="juicyads"],
iframe[src*="jads.co"],
iframe[src*="trafficjunky"],
iframe[src*="tsyndicate"],
iframe[src*="trafficstars"],
iframe[src*="ero-advertising"],
iframe[src*="plugrush"],
iframe[src*="popads"],
iframe[src*="chaturbate"],
iframe[src*="stripchat"],
iframe[src*="bngpt"],
iframe[src*="doubleclick"],
iframe[src*="googlesyndication"] {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
  height: 0 !important;
  min-height: 0 !important;
  max-height: 0 !important;
  overflow: hidden !important;
}
`;

function safeParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

function extractRegistrableDomain(url: string): { hostname: string; domain: string } {
  const req = Request.fromRawDetails({ url, type: 'document' });
  const parsed = safeParseUrl(url);
  const hostname = (req.hostname || parsed?.hostname || '').toLowerCase();
  const domain = (req.domain || hostname).toLowerCase();
  return { hostname, domain };
}

function isEssentialAllowlistedUrl(url: string): boolean {
  const parsed = safeParseUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (ESSENTIAL_ALLOWLIST_HOSTS.some((d) => hostMatchesDomain(host, d))) {
    return true;
  }
  if (
    (host === 'www.google.com' || host === 'google.com') &&
    parsed.pathname.toLowerCase().startsWith('/recaptcha')
  ) {
    return true;
  }
  return false;
}

export interface PopupDecision {
  action: 'allow' | 'block_ad' | 'block_unknown';
  host: string;
  reason: string;
}

export interface RequestBlockDecision {
  block: boolean;
  redirectUrl?: string;
  reason?: string;
}

export class BrowserAdBlocker {
  private mode: AdShieldMode;
  private popupOnlyEngine: FiltersEngine;
  private builtinEngine: FiltersEngine;
  private prebuiltEngine: FiltersEngine | null = null;
  private engineReady = false;
  private rulesSource: AdBlockerStatus['rulesSource'] = 'builtin';
  private blockedRequests = 0;
  private blockedPopups = 0;
  private lastBlockedPopup: BlockedPopupInfo | null = null;
  private sessionAllowedHosts = new Set<string>();
  private creatorAllowlistHosts: string[] = [];
  private userAllowlistHosts: string[] = [];
  private onChange?: (status: AdBlockerStatus, immediate?: boolean) => void;

  constructor(options?: {
    enabled?: boolean;
    mode?: AdShieldMode;
    creatorAllowlistHosts?: string[];
    userAllowlistHosts?: string[];
    onChange?: (status: AdBlockerStatus, immediate?: boolean) => void;
  }) {
    if (options?.mode) {
      this.mode = options.mode;
    } else if (options?.enabled === false) {
      this.mode = 'off';
    } else if (options?.enabled === true) {
      this.mode = 'full';
    } else {
      this.mode = 'popups_only';
    }
    this.creatorAllowlistHosts = (options?.creatorAllowlistHosts ?? [])
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    this.userAllowlistHosts = (options?.userAllowlistHosts ?? [])
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    this.onChange = options?.onChange;
    this.popupOnlyEngine = FiltersEngine.parse(POPUP_ONLY_ABP_FILTERS);
    this.builtinEngine = FiltersEngine.parse(BUILTIN_ABP_FILTERS);
  }

  setMode(mode: AdShieldMode): AdBlockerStatus {
    this.mode = mode;
    const status = this.getStatus();
    this.onChange?.(status, true);
    return status;
  }

  getMode(): AdShieldMode {
    return this.mode;
  }

  setEnabled(enabled: boolean): AdBlockerStatus {
    this.mode = enabled ? (this.mode === 'off' ? 'popups_only' : this.mode) : 'off';
    const status = this.getStatus();
    this.onChange?.(status, true);
    return status;
  }

  isEnabled(): boolean {
    return this.mode !== 'off';
  }

  setCreatorAllowlistHosts(hosts: string[]): void {
    this.creatorAllowlistHosts = Array.from(
      new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
    );
    this.onChange?.(this.getStatus());
  }

  setUserAllowlistHosts(hosts: string[]): AdBlockerStatus {
    this.userAllowlistHosts = Array.from(
      new Set(
        hosts
          .map((h) =>
            h
              .trim()
              .toLowerCase()
              .replace(/^https?:\/\//, '')
              .replace(/\/.*$/, '')
              .replace(/^www\./, '')
          )
          .filter((h) => h.includes('.'))
      )
    ).sort();
    const status = this.getStatus();
    this.onChange?.(status, true);
    return status;
  }

  isSourcePageAllowlistedForDisplayAds(sourceUrl?: string): boolean {
    if (!sourceUrl) return false;
    const parsed = safeParseUrl(sourceUrl);
    if (!parsed) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      this.creatorAllowlistHosts.some((d) => hostMatchesDomain(host, d)) ||
      this.userAllowlistHosts.some((d) => hostMatchesDomain(host, d))
    );
  }

  allowHostForSession(rawUrlOrHost: string): void {
    const parsed = safeParseUrl(rawUrlOrHost);
    const host = (parsed ? parsed.hostname : rawUrlOrHost).trim().toLowerCase();
    if (host) {
      this.sessionAllowedHosts.add(host);
    }
    if (this.lastBlockedPopup && this.lastBlockedPopup.host.toLowerCase() === host) {
      this.lastBlockedPopup = null;
      this.onChange?.(this.getStatus(), true);
    }
  }

  dismissLastBlockedPopup(): void {
    this.lastBlockedPopup = null;
    this.onChange?.(this.getStatus(), true);
  }

  getStatus(): AdBlockerStatus {
    return {
      enabled: this.mode !== 'off',
      mode: this.mode,
      engineReady: this.engineReady,
      rulesSource: this.rulesSource,
      blockedRequests: this.blockedRequests,
      blockedPopups: this.blockedPopups,
      creatorAllowlistCount: this.creatorAllowlistHosts.length,
      userAllowlist: [...this.userAllowlistHosts],
      lastBlockedPopup: this.lastBlockedPopup,
    };
  }

  /**
   * Loads Ghostery's prebuilt EasyList + EasyPrivacy + uBlock filters engine,
   * caching the compiled binary on disk so restarts load in milliseconds.
   * Falls back silently to the built-in adult-ad & popunder ruleset if offline.
   */
  async initPrebuiltEngine(cacheDir: string): Promise<void> {
    const cacheFile = path.join(cacheDir, 'adblocker-easylist.bin');
    fs.mkdirSync(cacheDir, { recursive: true });

    // 1. Try fresh disk cache first
    try {
      if (fs.existsSync(cacheFile)) {
        const stat = fs.statSync(cacheFile);
        const raw = fs.readFileSync(cacheFile);
        this.prebuiltEngine = FiltersEngine.deserialize(new Uint8Array(raw));
        this.engineReady = true;
        this.rulesSource = 'easylist_cached';
        this.onChange?.(this.getStatus());
        if (Date.now() - stat.mtimeMs < PREBUILT_CACHE_MAX_AGE_MS) {
          return;
        }
      }
    } catch {
      // Corrupted or older engine version cache; refetch below
    }

    // 2. Fetch latest prebuilt ads + tracking engine with timeout
    try {
      const fetchWithTimeout: typeof fetch = async (input, init) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          return await fetch(input, { ...init, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
      };

      const engine = await FiltersEngine.fromPrebuiltAdsAndTracking(fetchWithTimeout);
      this.prebuiltEngine = engine;
      this.engineReady = true;
      this.rulesSource = 'easylist_live';
      this.onChange?.(this.getStatus());

      try {
        const bytes = engine.serialize();
        const tmp = `${cacheFile}.tmp`;
        fs.writeFileSync(tmp, Buffer.from(bytes));
        fs.renameSync(tmp, cacheFile);
      } catch {
        // Non-fatal if cache write fails
      }
    } catch {
      // Offline or blocked network: keep running cleanly on built-in ruleset
    }
  }

  /**
   * Checks whether a URL is a known ad / popunder / click-hijack destination.
   */
  isAdOrPopunderUrl(url: string, sourceUrl?: string): boolean {
    if (!url || /^about:blank/i.test(url) || /^javascript:/i.test(url)) {
      return true;
    }
    if (!/^https?:\/\//i.test(url)) {
      return false;
    }
    if (isEssentialAllowlistedUrl(url)) {
      return false;
    }

    const parsed = safeParseUrl(url);
    if (!parsed) return false;
    const host = parsed.hostname.toLowerCase();

    if (this.sessionAllowedHosts.has(host)) {
      return false;
    }

    // Check known adult-ad / popunder domains directly
    if (KNOWN_AD_AND_POPUNDER_DOMAINS.some((d) => hostMatchesDomain(host, d))) {
      return true;
    }

    // Check common ad-click / popunder query/path patterns (only for third-party or explicit ad paths)
    const srcInfo = sourceUrl ? extractRegistrableDomain(sourceUrl) : null;
    const dstInfo = extractRegistrableDomain(url);
    const isCrossSite = !srcInfo || srcInfo.domain !== dstInfo.domain;

    if (AD_PATH_OR_QUERY_PATTERNS.some((re) => re.test(url))) {
      // Allow same-site LoversLab/wicked.cc normal pages unless it's explicitly an ad endpoint
      if (isCrossSite || /\/(adclick|adserver|popunder|bannerclick)\b/i.test(parsed.pathname)) {
        return true;
      }
    }

    // Check against built-in and prebuilt EasyList engines as a document/script request
    const req = Request.fromRawDetails({
      type: 'subFrame',
      url,
      sourceUrl: sourceUrl || url,
    });
    if (this.builtinEngine.match(req).match) {
      return true;
    }
    if (this.prebuiltEngine && this.prebuiltEngine.match(req).match) {
      return true;
    }

    return false;
  }

  /**
   * Checks whether a popup URL points to a trusted same-site page, a known
   * mod-hosting/download mirror, or a direct Sims 4 archive/package download.
   */
  isTrustedDestination(targetUrl: string, currentUrl?: string): boolean {
    const parsed = safeParseUrl(targetUrl);
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();

    if (this.sessionAllowedHosts.has(host)) {
      return true;
    }

    if (DIRECT_MOD_FILE_RE.test(parsed.pathname)) {
      return true;
    }

    if (TRUSTED_MOD_AND_MIRROR_DOMAINS.some((d) => hostMatchesDomain(host, d))) {
      return true;
    }

    if (currentUrl) {
      const cur = extractRegistrableDomain(currentUrl);
      const dst = extractRegistrableDomain(targetUrl);
      if (cur.domain && cur.domain === dst.domain) {
        return true;
      }
    }

    return false;
  }

  /**
   * Evaluates a window.open() / target="_blank" popup request from the webview.
   */
  evaluatePopup(targetUrl: string, currentUrl?: string): PopupDecision {
    const parsed = safeParseUrl(targetUrl);
    const host = parsed?.hostname?.toLowerCase() || 'unknown';

    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return { action: 'block_ad', host, reason: 'non_http_popup' };
    }

    if (this.mode === 'off') {
      return { action: 'allow', host, reason: 'shield_disabled' };
    }

    if (this.sessionAllowedHosts.has(host)) {
      return { action: 'allow', host, reason: 'user_allowed' };
    }

    if (this.isAdOrPopunderUrl(targetUrl, currentUrl)) {
      this.recordBlockedPopup({
        url: targetUrl,
        host,
        isKnownAd: true,
        timestamp: Date.now(),
      });
      return { action: 'block_ad', host, reason: 'known_ad_or_popunder' };
    }

    if (this.isTrustedDestination(targetUrl, currentUrl)) {
      return { action: 'allow', host, reason: 'trusted_host' };
    }

    // Unknown cross-origin popup: block by default so 0-day rotating popunder
    // domains cannot hijack the tab, while letting the user open it in 1 click.
    this.recordBlockedPopup({
      url: targetUrl,
      host,
      isKnownAd: false,
      timestamp: Date.now(),
    });
    return { action: 'block_unknown', host, reason: 'unknown_cross_origin_popup' };
  }

  /**
   * Evaluates a same-tab navigation or server redirect (will-navigate / will-redirect)
   * to stop click-hijacking scripts that redirect top.location when popups fail.
   */
  shouldBlockNavigation(targetUrl: string, currentUrl?: string): { block: boolean; host: string } {
    const parsed = safeParseUrl(targetUrl);
    const host = parsed?.hostname?.toLowerCase() || 'unknown';
    if (this.mode === 'off' || !parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return { block: false, host };
    }
    if (this.sessionAllowedHosts.has(host)) {
      return { block: false, host };
    }
    // Never block navigating directly to trusted mod hosts (unless explicit ad endpoint)
    if (
      TRUSTED_MOD_AND_MIRROR_DOMAINS.some((d) => hostMatchesDomain(host, d)) &&
      !/\/(adclick|adserver|popunder|bannerclick)\b/i.test(parsed.pathname)
    ) {
      return { block: false, host };
    }
    if (this.isAdOrPopunderUrl(targetUrl, currentUrl)) {
      this.recordBlockedPopup({
        url: targetUrl,
        host,
        isKnownAd: true,
        timestamp: Date.now(),
      });
      return { block: true, host };
    }
    return { block: false, host };
  }

  /**
   * Evaluates a subresource / network request inside session.webRequest.onBeforeRequest.
   */
  shouldBlockRequest(details: {
    url: string;
    sourceUrl?: string;
    resourceType?: string;
  }): RequestBlockDecision {
    if (this.mode === 'off') return { block: false };

    const { url, sourceUrl } = details;
    if (!/^https?:\/\//i.test(url)) return { block: false };
    if (isEssentialAllowlistedUrl(url)) return { block: false };

    const parsed = safeParseUrl(url);
    if (!parsed) return { block: false };
    const host = parsed.hostname.toLowerCase();
    if (this.sessionAllowedHosts.has(host)) {
      return { block: false };
    }

    const type = (details.resourceType || 'other') as ElectronRequestType;

    // For mainFrame navigations, only block known ad/popunder destinations — never
    // block normal mod sites or downloads.
    if (type === 'mainFrame') {
      if (
        TRUSTED_MOD_AND_MIRROR_DOMAINS.some((d) => hostMatchesDomain(host, d)) ||
        DIRECT_MOD_FILE_RE.test(parsed.pathname)
      ) {
        return { block: false };
      }
      if (KNOWN_AD_AND_POPUNDER_DOMAINS.some((d) => hostMatchesDomain(host, d))) {
        this.blockedRequests += 1;
        this.onChange?.(this.getStatus());
        return { block: true, reason: 'known_ad_mainframe' };
      }
      return { block: false };
    }

    // Never block direct mod archive downloads or MediaFire direct download CDN streams
    if (DIRECT_MOD_FILE_RE.test(parsed.pathname) || /^download\d*\.mediafire\.com$/i.test(host)) {
      return { block: false };
    }

    const req = Request.fromRawDetails({
      type,
      url,
      sourceUrl: sourceUrl || url,
    });

    // Always block malicious popunder / click-hijack networks regardless of mode or allowlist
    const popunderMatch = this.popupOnlyEngine.match(req);
    if (popunderMatch.match) {
      this.blockedRequests += 1;
      this.onChange?.(this.getStatus());
      return {
        block: true,
        redirectUrl: popunderMatch.redirect?.dataUrl,
        reason: 'popunder_filter',
      };
    }

    // In creator-friendly 'popups_only' mode (or on allowlisted creator/user websites),
    // allow standard display ads so mod creators keep earning ad revenue.
    if (this.mode === 'popups_only' || this.isSourcePageAllowlistedForDisplayAds(sourceUrl)) {
      return { block: false };
    }

    const builtinMatch = this.builtinEngine.match(req);
    if (builtinMatch.match) {
      this.blockedRequests += 1;
      this.onChange?.(this.getStatus());
      return {
        block: true,
        redirectUrl: builtinMatch.redirect?.dataUrl,
        reason: 'builtin_filter',
      };
    }

    if (this.prebuiltEngine) {
      const prebuiltMatch = this.prebuiltEngine.match(req);
      if (prebuiltMatch.match) {
        this.blockedRequests += 1;
        this.onChange?.(this.getStatus());
        return {
          block: true,
          redirectUrl: prebuiltMatch.redirect?.dataUrl,
          reason: 'easylist_filter',
        };
      }
    }

    return { block: false };
  }

  /**
   * Returns CSS rules to hide banner placeholders and third-party ad iframes on a page.
   * Disabled in 'popups_only' mode and on allowlisted creator/user sites so display ads render cleanly.
   */
  getCosmeticCssForPage(pageUrl: string): string {
    if (this.mode !== 'full' || !/^https?:\/\//i.test(pageUrl)) return '';
    if (this.isSourcePageAllowlistedForDisplayAds(pageUrl)) return '';

    const parts: string[] = [BUILTIN_COSMETIC_CSS];

    if (this.prebuiltEngine) {
      try {
        const { hostname, domain } = extractRegistrableDomain(pageUrl);
        if (hostname) {
          const cosmetics = this.prebuiltEngine.getCosmeticsFilters({
            url: pageUrl,
            hostname,
            domain,
            getBaseRules: false,
            getInjectionRules: true,
            getExtendedRules: false,
            getRulesFromDOM: false,
            getRulesFromHostname: true,
          });
          if (cosmetics.styles && cosmetics.styles.trim().length > 0) {
            parts.push(cosmetics.styles);
          }
        }
      } catch {
        // Non-fatal cosmetic lookup error
      }
    }

    return parts.join('\n');
  }

  private recordBlockedPopup(popup: BlockedPopupInfo): void {
    this.blockedPopups += 1;
    this.blockedRequests += 1;
    // Surface unknown cross-origin popups (so user can click "Open Anyway" if it was
    // a real download mirror), and also briefly surface known ad popups only if nothing
    // actionable is already shown.
    if (!popup.isKnownAd || !this.lastBlockedPopup || this.lastBlockedPopup.isKnownAd) {
      this.lastBlockedPopup = popup;
    }
    this.onChange?.(this.getStatus(), true);
  }
}
