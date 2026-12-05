import { afterEach, describe, expect, it } from 'vitest';
import {
  BROWSER_PAGE_INSPECT_SCRIPT,
  cacheBrowserPageMetadata,
  clearSessionUrlCache,
  getCachedBrowserPageMeta,
  parseGenericHtml,
  parseTsrHtml,
  probeModSourceUrl,
} from '../src/main/adapters';
import {
  canonicalSourceUrlKey,
  extractNewestDateFromText,
  parseDateVersionToIso,
} from '../src/shared/normalize';

afterEach(() => {
  clearSessionUrlCache();
});

describe('v0.7.10 — TSR Canonical IDs, Noscript/Nav Guard, International Dates & Dynamic Last-Modified Filter', () => {
  it('canonicalizes all TSR URL variants by itemId so downloads stay linked and hit session cache', () => {
    const slugUrl =
      'https://www.thesimsresource.com/downloads/details/category/sims4-sets-objects-diningroom/title/black-white-dining/id/1344983/';
    const shortUrl = 'https://www.thesimsresource.com/downloads/details/id/1344983/';
    const dlCountdownUrl = 'https://www.thesimsresource.com/downloads/download/itemId/1344983';

    expect(canonicalSourceUrlKey(slugUrl)).toBe('thesimsresource.com/id/1344983');
    expect(canonicalSourceUrlKey(shortUrl)).toBe('thesimsresource.com/id/1344983');
    expect(canonicalSourceUrlKey(dlCountdownUrl)).toBe('thesimsresource.com/id/1344983');

    cacheBrowserPageMetadata({
      url: slugUrl,
      site: 'tsr',
      title: 'Black White Dining',
      author: 'CreatorX',
      version: '2016-07-01',
      updatedAt: '2016-07-01',
      isAuthOrChallengePage: false,
    });

    const cachedFromDownloadPage = getCachedBrowserPageMeta(dlCountdownUrl);
    expect(cachedFromDownloadPage?.title).toBe('Black White Dining');
    expect(cachedFromDownloadPage?.author).toBe('CreatorX');
    expect(cachedFromDownloadPage?.url).toBe(slugUrl);
  });

  it('ignores TSR <noscript> H1, nav Creator Terms of Use links, unrelated footer dates, and Thank you for downloading headings', () => {
    const tsrHtml = `
      <html>
        <head>
          <meta property="og:title" content="SIMcredible!'s Time to Salad" />
          <script type="application/ld+json">
            {"@type":"CreativeWork","author":{"name":"SIMcredible!"},"datePublished":"2022-05-11T10:00:00Z"}
          </script>
        </head>
        <body>
          <noscript><h1>JavaScript is disabled in your web browser!</h1></noscript>
          <header><nav><a href="/artists/tou">Creator Terms of Use</a></nav></header>
          <main>
            <a href="/artists/SIMcredible">SIMcredible!</a>
            <h1>Time to Salad</h1>
          </main>
          <footer><div>Updated: 2026-10-04 Site Policy</div></footer>
        </body>
      </html>
    `;
    const parsed = parseTsrHtml(
      tsrHtml,
      'https://www.thesimsresource.com/downloads/details/category/sims4-sets/title/time-to-salad/id/1599999/'
    );
    expect(parsed.title).toBe('Time to Salad');
    expect(parsed.author).toBe('SIMcredible!');
    expect(parsed.updatedAt).toBe('2022-05-11');
    expect(parsed.version).toBe('2022-05-11');

    // Live browser inspect on TSR countdown page rejects "Thank you for downloading!"
    const mockWin = {
      location: {
        href: 'https://www.thesimsresource.com/downloads/download/itemId/1344983',
        hostname: 'www.thesimsresource.com',
      },
    };
    const mockDoc = {
      title: 'The Sims Resource',
      body: { innerText: 'Thank you for downloading!\nYour download will start shortly.' },
      querySelector: (sel: string) => {
        if (sel === 'h1') return { innerText: 'Thank you for downloading!' };
        return null;
      },
      querySelectorAll: () => [],
    };
    const inspected = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDoc) as { site: string; title: string | null };
    expect(inspected.site).toBe('tsr');
    expect(inspected.title).toBeNull();
  });

  it('parses year-first month-name dates (2023, January 27th), international month names, CJK dates, and Updated the labels', () => {
    expect(parseDateVersionToIso('2023, January 27th')).toBe('2023-01-27');
    expect(parseDateVersionToIso('27 janvier 2023')).toBe('2023-01-27');
    expect(parseDateVersionToIso('14 février 2025')).toBe('2025-02-14');
    expect(parseDateVersionToIso('8 März 2024')).toBe('2024-03-08');
    expect(parseDateVersionToIso('2025年3月14日')).toBe('2025-03-14');
    expect(
      extractNewestDateFromText('Uploaded the: 2019, February 8th\nUpdated the: 2023, January 27th')
    ).toBe('2023-01-27');

    const frenchStaticHtml = `
      <html>
        <head><title>Drinks & Smoothies - Static Creator</title></head>
        <body>
          <div>
            <a href="../downloads/Creator_Smoothie.zip">Download</a>
            <p>Uploaded the: 2019, February 8th</p>
            <p>Updated the: 2023, January 27th</p>
          </div>
        </body>
      </html>
    `;
    const parsed = parseGenericHtml(
      frenchStaticHtml,
      'https://example-creator.com/objects/drinks.shtml'
    );
    expect(parsed.updatedAt).toBe('2023-01-27');
    expect(parsed.version).toBe('2023-01-27');
    expect(parsed.remoteFiles?.map((f) => f.fileName)).toEqual(['Creator_Smoothie.zip']);

    // Verify BROWSER_PAGE_INSPECT_SCRIPT also parses "Updated the: 2023, January 27th"
    const mockWin = {
      location: {
        href: 'https://example-creator.com/objects/drinks.shtml',
        hostname: 'example-creator.com',
      },
    };
    const mockDoc = {
      title: 'Drinks & Smoothies',
      body: {
        innerText: 'Smoothie\nUploaded the: 2019, February 8th\nUpdated the: 2023, January 27th',
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const inspected = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDoc) as { updatedAt: string | null; version: string | null };
    expect(inspected.updatedAt).toBe('2023-01-27');
    expect(inspected.version).toBe('2023-01-27');
  });

  it('matches space-delimited "published <date>" and ignores dynamic HTTP Last-Modified headers equal to the current request time', async () => {
    const simsFindsHtml = `
      <html>
        <head><title>Handheld Console Set</title><meta name="author" content="CreatorA" /></head>
        <body>
          <p>NEW MESH</p>
          <p>published september 7, 2020</p>
        </body>
      </html>
    `;
    const parsed = parseGenericHtml(
      simsFindsHtml,
      'https://www.example-index.com/downloads/233856/console',
      'Sat, 05 Dec 2026 05:23:00 GMT',
      'Sat, 05 Dec 2026 05:23:01 GMT'
    );
    expect(parsed.updatedAt).toBe('2020-09-07');
    expect(parsed.version).toBe('2020-09-07');

    // Dynamic page with NO visible date and Last-Modified == Date header must NOT claim today's date
    const dynamicNoDateHtml = `<html><head><title>Dynamic Page</title></head><body><p>Hello world</p></body></html>`;
    const dynamicFetch: typeof fetch = async () =>
      new Response(dynamicNoDateHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html',
          date: 'Sat, 05 Dec 2026 05:23:01 GMT',
          'last-modified': 'Sat, 05 Dec 2026 05:23:00 GMT',
        },
      });
    const probeDynamic = await probeModSourceUrl(
      'https://dynamic-site.example/mod/123',
      '',
      dynamicFetch,
      dynamicFetch,
      true
    );
    expect(probeDynamic.ok).toBe(true);
    expect(probeDynamic.updatedAt).toBeNull();
    expect(probeDynamic.version).toBeNull();

    // Genuine static page whose Last-Modified is older than Date header still works cleanly
    const staticFetch: typeof fetch = async () =>
      new Response(dynamicNoDateHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html',
          date: 'Sat, 05 Dec 2026 05:23:01 GMT',
          'last-modified': 'Thu, 03 Dec 2026 14:00:00 GMT',
        },
      });
    const probeStatic = await probeModSourceUrl(
      'https://static-site.example/mod/123',
      '',
      staticFetch,
      staticFetch,
      true
    );
    expect(probeStatic.updatedAt).toBe('2026-12-03');
  });
});
