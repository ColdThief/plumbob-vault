import { describe, expect, it } from 'vitest';
import {
  canonicalSourceUrlKey,
  computeSubfolderDepth,
  deriveDefaultModFolderName,
  detectSourceSite,
  doesPageMetaMatchArchive,
  extractNewestDateFromText,
  extractVersionFromText,
  findMatchingExistingAuthorFolder,
  isVersionDifferent,
  normalizeModSourceUrl,
  parseArchiveNaming,
  parseDateVersionToIso,
  parseModFileName,
  setOffSuffix,
  stripOffSuffix,
} from '../src/shared/normalize';

describe('normalize helpers', () => {
  it('parses active and disabled .package and .ts4script files', () => {
    const p1 = parseModFileName('WickedWhims_v185k.packageOFF');
    expect(p1).not.toBeNull();
    expect(p1?.fileType).toBe('package');
    expect(p1?.isDisabled).toBe(true);
    expect(p1?.activeName).toBe('WickedWhims_v185k.package');
    expect(p1?.canonicalName).toBe('wickedwhims.package');

    const p2 = parseModFileName('LMS_BetterButler_v2.4.1 (1).ts4script');
    expect(p2).not.toBeNull();
    expect(p2?.fileType).toBe('ts4script');
    expect(p2?.isDisabled).toBe(false);
    expect(p2?.canonicalName).toBe('lms_betterbutler.ts4script');

    expect(parseModFileName('readme.txt')).toBeNull();
    expect(parseModFileName('Resource.cfg')).toBeNull();
  });

  it('normalizes versioned filenames consistently across releases', () => {
    const oldF = parseModFileName('Anarcis_SoloPack_v4.2.packageOFF')!;
    const newF = parseModFileName('Anarcis_SoloPack_v4.5.package')!;
    expect(oldF.canonicalName).toBe(newF.canonicalName);

    const dated1 = parseModFileName('Noir_Hair04_2026-10-12.packageOFF')!;
    const dated2 = parseModFileName('Noir_Hair04_2026-11-20.package')!;
    expect(dated1.canonicalName).toBe(dated2.canonicalName);
  });

  it('toggles OFF suffix cleanly', () => {
    expect(setOffSuffix('Author/Mod.package', true)).toBe('Author/Mod.packageOFF');
    expect(setOffSuffix('Author/Mod.packageOFF', true)).toBe('Author/Mod.packageOFF');
    expect(setOffSuffix('Author/Mod.packageOFF', false)).toBe('Author/Mod.package');
    expect(stripOffSuffix('Author/Mod.ts4scriptOFF')).toBe('Author/Mod.ts4script');
  });

  it('computes Sims 4 subfolder depth accurately', () => {
    expect(computeSubfolderDepth('Mod.ts4script')).toBe(0);
    expect(computeSubfolderDepth('LittleMsSam/Mod.ts4script')).toBe(1);
    expect(computeSubfolderDepth('Gameplay/TooDeep/Mod.ts4script')).toBe(2);
  });

  it('extracts version tokens and detects source sites', () => {
    expect(extractVersionFromText('WickedWhims_v185k_Update.zip')).toBe('v185k');
    expect(extractVersionFromText('LMS_BetterButler_2.6.zip')).toBe('2.6');
    expect(detectSourceSite('https://wicked.cc/mods/wickedwhims')).toBe('wickedcc');
    expect(detectSourceSite('https://www.loverslab.com/files/file/12345-test/')).toBe('loverslab');
    expect(detectSourceSite('https://www.curseforge.com/sims4/mods/better-butler')).toBe(
      'curseforge'
    );
    expect(detectSourceSite('https://www.patreon.com/posts/123')).toBe('patreon');
    expect(isVersionDifferent('v184b', 'v185k')).toBe(true);
    expect(isVersionDifferent('v185k', '185k')).toBe(false);
  });

  it('normalizes date-based versions and compares them chronologically', () => {
    expect(parseDateVersionToIso('08_17_2024')).toBe('2024-08-17');
    expect(parseDateVersionToIso('03/21/2026')).toBe('2026-03-21');
    expect(parseDateVersionToIso('03_21_2026')).toBe('2026-03-21');
    expect(parseDateVersionToIso('2025-07-31T11:50:19.601Z')).toBe('2025-07-31');
    expect(parseDateVersionToIso('March 21, 2026')).toBe('2026-03-21');
    expect(parseDateVersionToIso('21 March 2026')).toBe('2026-03-21');
    expect(parseDateVersionToIso('v185k')).toBeNull();

    expect(
      extractNewestDateFromText(
        'UPDATES:\n*03/21/2026\n- Adjustments for Divine Ascension\n11/08/2025\n- Bug fix'
      )
    ).toBe('2026-03-21');
    expect(extractVersionFromText('SpinningPlumbobs_FairiesVSWitches_03_21_2026.zip')).toBe(
      '03_21_2026'
    );

    expect(isVersionDifferent('08_17_2024', '2026-03-21')).toBe(true);
    expect(isVersionDifferent('03_21_2026', '2026-03-21')).toBe(false);
    expect(isVersionDifferent('03/21/2026', '03_21_2026')).toBe(false);
    // Installed version newer than stale remote timestamp -> must not falsely flag an update
    expect(isVersionDifferent('2026-03-21', '2025-07-31T11:50:19.601Z')).toBe(false);

    // Pure dotted semver numeric comparisons (older dependency/core versions must not flag updates)
    expect(isVersionDifferent('3.2.0', '3.2.0')).toBe(false);
    expect(isVersionDifferent('3.2.0', '1.5.0')).toBe(false);
    expect(isVersionDifferent('3.2.0', '1.2.1')).toBe(false);
    expect(isVersionDifferent('3.2.0', '3.3.0')).toBe(true);
    expect(isVersionDifferent('2.4', '2.10')).toBe(true);
  });

  it('derives clean version-free folder names and canonicalizes mod source URLs', () => {
    expect(deriveDefaultModFolderName('WW_Onizu_Animations.package')).toBe('WW_Onizu_Animations');
    expect(deriveDefaultModFolderName('WickedWhims_v185k_Update.zip')).toBe('WickedWhims');
    expect(deriveDefaultModFolderName('Anarcis_Animations_v4.5 (1).zip')).toBe(
      'Anarcis_Animations'
    );
    expect(deriveDefaultModFolderName('LMS_BetterButler_2.6.7z')).toBe('LMS_BetterButler');

    const cleaned = normalizeModSourceUrl(
      'https://www.loverslab.com/files/file/29020-sims4-onizu/?do=download&csrfKey=abc123#comments'
    );
    expect(cleaned).toBe('https://www.loverslab.com/files/file/29020-sims4-onizu/');
    expect(canonicalSourceUrlKey(cleaned)).toBe(
      canonicalSourceUrlKey('https://loverslab.com/files/file/29020-sims4-onizu')
    );
  });

  it('parses bracketed CC creator prefixes, detects third-party dependency mismatches, and matches existing author folders', () => {
    const parsed = parseArchiveNaming(
      '[Noir and Dark Sims 4] Halloween 2017 - Maid Outfit - 11-12-2017.zip'
    );
    expect(parsed.bracketAuthor).toBe('Noir and Dark Sims 4');
    expect(parsed.cleanTitle).toBe('Halloween 2017 - Maid Outfit');
    expect(parsed.detectedVersion).toBe('11-12-2017');
    expect(parsed.defaultFolderName).toBe('[Noir and Dark Sims 4] Halloween 2017 - Maid Outfit');

    // SimFileShare CC outfit linked on Simpossible's wicked.cc animation page -> mismatch detected!
    const mismatch = doesPageMetaMatchArchive({
      archiveFileName: '[Noir and Dark Sims 4] Halloween 2017 - Maid Outfit - 11-12-2017.zip',
      pageTitle: 'Simpossible Animations for WickedWhims',
      pageAuthor: 'Simpossible_xx',
      pageUrl: 'https://wicked.cc/animations/simpossible_xx/simpossible-animations',
      downloadUrl: 'https://simfileshare.net/download/99999/',
    });
    expect(mismatch.matches).toBe(false);

    // Simpossible's own animation pack hosted on SimFileShare -> matches cleanly!
    const ownMirror = doesPageMetaMatchArchive({
      archiveFileName: 'Simpossible_WW_Animations_v2.zip',
      pageTitle: 'Simpossible Animations for WickedWhims',
      pageAuthor: 'Simpossible_xx',
      pageUrl: 'https://wicked.cc/animations/simpossible_xx/simpossible-animations',
      downloadUrl: 'https://simfileshare.net/download/88888/',
    });
    expect(ownMirror.matches).toBe(true);

    // Matches existing top-level "Noir" folder for "Noir and Dark Sims 4"
    expect(
      findMatchingExistingAuthorFolder('Noir and Dark Sims 4', [
        'TURBODRIVER',
        'Noir',
        'Noir/Hair',
        'LittleMsSam',
      ])
    ).toBe('Noir');
  });
});
