export type Sims4PackKind = 'expansion' | 'game' | 'stuff';

export interface Sims4PackInfo {
  code: string;
  name: string;
  kind: Sims4PackKind;
  aliases?: string[];
}

/**
 * Official Sims 4 Expansion Packs, Game Packs, and major Stuff Packs mapped to their
 * on-disk game install folder codes (EP##, GP##, SP##).
 */
export const SIMS4_PACKS: Sims4PackInfo[] = [
  // Expansion Packs
  { code: 'EP01', name: 'Get to Work', kind: 'expansion', aliases: ['gtw'] },
  { code: 'EP02', name: 'Get Together', kind: 'expansion', aliases: ['gt'] },
  { code: 'EP03', name: 'City Living', kind: 'expansion', aliases: ['cl'] },
  { code: 'EP04', name: 'Cats & Dogs', kind: 'expansion', aliases: ['cats and dogs'] },
  { code: 'EP05', name: 'Seasons', kind: 'expansion' },
  { code: 'EP06', name: 'Get Famous', kind: 'expansion', aliases: ['gf'] },
  { code: 'EP07', name: 'Island Living', kind: 'expansion', aliases: ['il'] },
  { code: 'EP08', name: 'Discover University', kind: 'expansion', aliases: ['university'] },
  { code: 'EP09', name: 'Eco Lifestyle', kind: 'expansion', aliases: ['eco living'] },
  { code: 'EP10', name: 'Snowy Escape', kind: 'expansion' },
  { code: 'EP11', name: 'Cottage Living', kind: 'expansion' },
  { code: 'EP12', name: 'High School Years', kind: 'expansion', aliases: ['hsy'] },
  { code: 'EP13', name: 'Growing Together', kind: 'expansion' },
  { code: 'EP14', name: 'Horse Ranch', kind: 'expansion' },
  { code: 'EP15', name: 'For Rent', kind: 'expansion' },
  { code: 'EP16', name: 'Lovestruck', kind: 'expansion' },
  { code: 'EP17', name: 'Life & Death', kind: 'expansion', aliases: ['life and death'] },
  { code: 'EP18', name: 'Businesses & Hobbies', kind: 'expansion', aliases: ['businesses and hobbies'] },
  { code: 'EP19', name: 'Enchanted by Nature', kind: 'expansion' },
  { code: 'EP20', name: 'Adventure Awaits', kind: 'expansion' },

  // Game Packs
  { code: 'GP01', name: 'Outdoor Retreat', kind: 'game' },
  { code: 'GP02', name: 'Spa Day', kind: 'game' },
  { code: 'GP03', name: 'Dine Out', kind: 'game' },
  { code: 'GP04', name: 'Vampires', kind: 'game' },
  { code: 'GP05', name: 'Parenthood', kind: 'game' },
  { code: 'GP06', name: 'Jungle Adventure', kind: 'game' },
  { code: 'GP07', name: 'StrangerVille', kind: 'game', aliases: ['stranger ville'] },
  { code: 'GP08', name: 'Realm of Magic', kind: 'game', aliases: ['rom'] },
  { code: 'GP09', name: 'Journey to Batuu', kind: 'game', aliases: ['star wars', 'batuu'] },
  { code: 'GP10', name: 'Dream Home Decorator', kind: 'game' },
  { code: 'GP11', name: 'My Wedding Stories', kind: 'game', aliases: ['mws'] },
  { code: 'GP12', name: 'Werewolves', kind: 'game' },

  // Major Stuff Packs
  { code: 'SP01', name: 'Luxury Party Stuff', kind: 'stuff', aliases: ['luxury party'] },
  { code: 'SP02', name: 'Perfect Patio Stuff', kind: 'stuff', aliases: ['perfect patio'] },
  { code: 'SP03', name: 'Cool Kitchen Stuff', kind: 'stuff', aliases: ['cool kitchen'] },
  { code: 'SP04', name: 'Spooky Stuff', kind: 'stuff' },
  { code: 'SP05', name: 'Movie Hangout Stuff', kind: 'stuff', aliases: ['movie hangout'] },
  { code: 'SP06', name: 'Romantic Garden Stuff', kind: 'stuff', aliases: ['romantic garden'] },
  { code: 'SP07', name: 'Kids Room Stuff', kind: 'stuff', aliases: ['kids room'] },
  { code: 'SP08', name: 'Backyard Stuff', kind: 'stuff' },
  { code: 'SP09', name: 'Vintage Glamour Stuff', kind: 'stuff', aliases: ['vintage glamour'] },
  { code: 'SP10', name: 'Bowling Night Stuff', kind: 'stuff', aliases: ['bowling night'] },
  { code: 'SP11', name: 'Fitness Stuff', kind: 'stuff' },
  { code: 'SP12', name: 'Toddler Stuff', kind: 'stuff' },
  { code: 'SP13', name: 'Laundry Day Stuff', kind: 'stuff', aliases: ['laundry day'] },
  { code: 'SP14', name: 'My First Pet Stuff', kind: 'stuff', aliases: ['my first pet'] },
  { code: 'SP15', name: 'Moschino Stuff', kind: 'stuff', aliases: ['moschino'] },
  { code: 'SP16', name: 'Tiny Living Stuff', kind: 'stuff', aliases: ['tiny living'] },
  { code: 'SP17', name: 'Nifty Knitting Stuff', kind: 'stuff', aliases: ['nifty knitting'] },
  { code: 'SP18', name: 'Paranormal Stuff', kind: 'stuff', aliases: ['paranormal'] },
  { code: 'SP46', name: 'Home Chef Hustle Stuff', kind: 'stuff', aliases: ['home chef hustle'] },
  { code: 'SP49', name: 'Crystal Creations Stuff', kind: 'stuff', aliases: ['crystal creations'] },
];

export const SIMS4_PACK_BY_CODE = new Map<string, Sims4PackInfo>(
  SIMS4_PACKS.map((p) => [p.code.toUpperCase(), p])
);

const BASE_GAME_RE =
  /^(?:the\s+)?(?:(?:ts4|sims\s*4)\s+)?base\s*game(?:\s+(?:compatible|only|required))?$|^bgc$|^the\s+sims\s*4(?:\s+base\s*game)?$/i;

/**
 * Returns true if a detected requirement string simply refers to The Sims 4 Base Game.
 */
export function isBaseGameRequirementText(raw: string): boolean {
  const clean = raw
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  return BASE_GAME_RE.test(clean);
}

function normalizePackText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/^(?:the\s+)?(?:sims\s*4|ts4)\s*[:\-–]?\s*/i, '')
    .replace(/\b(?:expansion|game|stuff)\s+pack\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function inferPackKindFromCode(code: string): Sims4PackKind {
  const upper = code.toUpperCase();
  if (upper.startsWith('EP')) return 'expansion';
  if (upper.startsWith('GP')) return 'game';
  return 'stuff';
}

/**
 * Match a detected page requirement string (e.g. "City Living", "TS4 Vampires", "EP03",
 * or any dynamically discovered EA Kit / future pack) against Sims 4 DLC packs.
 * Returns null for community mods.
 */
export function matchSims4PackRequirement(
  raw: string,
  extraPacks: Array<{ code: string; name: string }> = []
): Sims4PackInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const extraByCode = new Map<string, Sims4PackInfo>();
  for (const ep of extraPacks) {
    const code = ep.code.trim().toUpperCase();
    const name = ep.name.trim();
    if (!code || !name || SIMS4_PACK_BY_CODE.has(code)) continue;
    extraByCode.set(code, { code, name, kind: inferPackKindFromCode(code) });
  }
  const allPacks = extraByCode.size > 0 ? [...SIMS4_PACKS, ...extraByCode.values()] : SIMS4_PACKS;

  // 1. Explicit pack code like "EP03", "(GP04)", "SP18", "EP21", "SP65"
  const codeMatch = /\b((?:EP|GP|SP)\d{2,3})\b/i.exec(trimmed);
  if (codeMatch) {
    const code = codeMatch[1].toUpperCase();
    const found = SIMS4_PACK_BY_CODE.get(code) ?? extraByCode.get(code);
    if (found) return found;
    return { code, name: code, kind: inferPackKindFromCode(code) };
  }

  const norm = normalizePackText(trimmed);
  if (!norm || norm.length < 4) return null;

  for (const pack of allPacks) {
    const names = [pack.name, ...(pack.aliases ?? [])];
    for (const candidate of names) {
      const cNorm = normalizePackText(candidate);
      if (!cNorm) continue;
      // Avoid matching short 2-3 char abbreviations unless the entire requirement equals the abbreviation
      if (cNorm.length <= 3) {
        if (norm === cNorm) return pack;
        continue;
      }
      if (norm === cNorm) return pack;
      // Also match when the requirement says e.g. "City Living required" or "Cats and Dogs pack"
      if (
        norm.startsWith(`${cNorm} `) &&
        /^(?:required|pack|dlc|kit|only|stuff|expansion|game)$/i.test(
          norm.slice(cNorm.length + 1).trim()
        )
      ) {
        return pack;
      }
    }
  }

  return null;
}
