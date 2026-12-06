import path from 'node:path';
import type {
  ArchiveCompatibilityWarning,
  CompatibilityAdvisory,
  ConflictGroup,
  ModFileRecord,
} from '../shared/types';
import type { CommunityCompatRule } from './community-db';

const SIM_RIG_TYPE_HEX = '0x8eaf13de';

function compilePatterns(patterns?: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const raw of patterns ?? []) {
    try {
      out.push(new RegExp(raw, 'i'));
    } catch {
      // skip invalid regex from community rule
    }
  }
  return out;
}

function normalizeBaseName(fileName: string): string {
  return path.basename(fileName).replace(/OFF$/i, '').trim().toLowerCase();
}

/**
 * Evaluate active Sims 4 mods against context-aware compatibility rules (WickedWhims Sim Skeleton
 * Rig conflicts, WickedWhims + WonderfulWhims mutual exclusion, and any community-contributed
 * compatibility rules) plus standalone DBPF `_RIG` (0x8EAF13DE) skeleton overrides.
 */
export function evaluateCompatibilityAdvisories(
  files: ModFileRecord[],
  conflictGroups: ConflictGroup[],
  rules: CommunityCompatRule[]
): CompatibilityAdvisory[] {
  const activeFiles = files.filter((f) => !f.isDisabled);
  if (activeFiles.length === 0) return [];

  const fileById = new Map<number, ModFileRecord>(activeFiles.map((f) => [f.id, f]));
  const rigOverrideGroups = conflictGroups.filter(
    (g) => g.conflictKind === 'override' && g.typeHex.toLowerCase() === SIM_RIG_TYPE_HEX
  );

  const advisories: CompatibilityAdvisory[] = [];
  const rigConflictFileIdsCoveredByRule = new Set<number>();

  for (const rule of rules) {
    const triggerRes = compilePatterns(rule.requiredActiveFilePatterns);
    if (triggerRes.length === 0) continue;

    // Rule ONLY triggers if at least one required trigger mod is active (enabled)
    const triggerFiles = activeFiles.filter((f) => {
      const activeName = normalizeBaseName(f.fileName);
      const activePath = f.activeRelPath.toLowerCase();
      return triggerRes.some((re) => re.test(activeName) || re.test(activePath));
    });
    if (triggerFiles.length === 0) continue;

    const triggerIds = new Set(triggerFiles.map((f) => f.id));
    const exactConflictNames = new Set(
      (rule.conflictingFileNames ?? []).map((n) => normalizeBaseName(n)).filter(Boolean)
    );
    const conflictRes = compilePatterns(rule.conflictingFilePatterns);

    const matchedMap = new Map<
      number,
      { file: ModFileRecord; reason: string }
    >();

    // 1. Filename + pattern matching across active files
    for (const f of activeFiles) {
      if (triggerIds.has(f.id)) continue;
      const activeName = normalizeBaseName(f.fileName);
      if (exactConflictNames.has(activeName)) {
        matchedMap.set(f.id, {
          file: f,
          reason: `Known conflicting file (${f.fileName})`,
        });
        continue;
      }
      if (conflictRes.some((re) => re.test(activeName) || re.test(f.activeRelPath))) {
        matchedMap.set(f.id, {
          file: f,
          reason: `Matches known conflicting mod/rig pattern`,
        });
      }
    }

    // 2. Binary DBPF `_RIG` (0x8EAF13DE) override conflicts directly colliding with a trigger file
    if (rule.flagDbpfRigConflictsWithTrigger && rigOverrideGroups.length > 0) {
      for (const group of rigOverrideGroups) {
        const involvesTrigger = group.files.some((gf) => triggerIds.has(gf.fileId));
        if (!involvesTrigger) continue;
        for (const gf of group.files) {
          if (triggerIds.has(gf.fileId)) continue;
          const rec = fileById.get(gf.fileId);
          if (!rec) continue;
          rigConflictFileIdsCoveredByRule.add(rec.id);
          if (!matchedMap.has(rec.id)) {
            matchedMap.set(rec.id, {
              file: rec,
              reason: `Overrides the same Sim Skeleton Rig (_RIG ${group.resourceKey})`,
            });
          }
        }
      }
    }

    if (matchedMap.size > 0) {
      advisories.push({
        id: `compat:${rule.id}`,
        ruleId: rule.id,
        severity: rule.severity,
        title: rule.title,
        explanation: rule.explanation,
        triggerLabel: rule.triggerLabel ?? null,
        guidanceNote: rule.guidanceNote ?? null,
        source: rule.source ?? 'builtin',
        files: [...matchedMap.values()].map(({ file, reason }) => ({
          fileId: file.id,
          relPath: file.relPath,
          fileName: file.fileName,
          isDisabled: file.isDisabled,
          reason,
        })),
      });
    }
  }

  // 3. Standalone binary `_RIG` override advisory for any OTHER two active mods overriding
  //    the same Sim skeleton rig even when WickedWhims is not installed!
  const uncoveredRigFiles = new Map<number, { file: ModFileRecord; reason: string }>();
  for (const group of rigOverrideGroups) {
    const participants = group.files
      .map((gf) => fileById.get(gf.fileId))
      .filter((f): f is ModFileRecord => Boolean(f));
    if (participants.length < 2) continue;
    const alreadyCovered = participants.some((p) => rigConflictFileIdsCoveredByRule.has(p.id));
    if (alreadyCovered) continue;
    for (const p of participants) {
      if (!uncoveredRigFiles.has(p.id)) {
        uncoveredRigFiles.set(p.id, {
          file: p,
          reason: `Overrides shared Sim Skeleton Rig (_RIG ${group.resourceKey})`,
        });
      }
    }
  }

  if (uncoveredRigFiles.size >= 2) {
    advisories.push({
      id: 'compat:generic_dbpf_rig_override',
      ruleId: 'generic_dbpf_rig_override',
      severity: 'warning',
      title: 'Conflicting Sim Skeleton Rig (_RIG) Overrides Detected',
      explanation:
        'Two or more active .package files override the exact same Sims 4 animation skeleton (_RIG). Conflicting rigs can cause distorted, stretched, or floating Sim body parts, hair, or animations.',
      triggerLabel: 'DBPF _RIG (0x8EAF13DE)',
      guidanceNote:
        'Keep only one skeleton rig override enabled and disable (*OFF) the conflicting package.',
      source: 'builtin',
      files: [...uncoveredRigFiles.values()].map(({ file, reason }) => ({
        fileId: file.id,
        relPath: file.relPath,
        fileName: file.fileName,
        isDisabled: file.isDisabled,
        reason,
      })),
    });
  }

  return advisories;
}

/**
 * Check newly staged archive files before installation against active mods already in the vault
 * so players see an immediate inline warning inside Install Mod from Archive.
 */
export function evaluateArchiveCompatibilityWarnings(
  stagedFileNames: string[],
  installedFiles: ModFileRecord[],
  rules: CommunityCompatRule[]
): ArchiveCompatibilityWarning[] {
  if (stagedFileNames.length === 0 || installedFiles.length === 0) return [];
  const activeInstalled = installedFiles.filter((f) => !f.isDisabled);
  if (activeInstalled.length === 0) return [];

  const warnings: ArchiveCompatibilityWarning[] = [];

  for (const rule of rules) {
    const triggerRes = compilePatterns(rule.requiredActiveFilePatterns);
    if (triggerRes.length === 0) continue;

    const triggerPresent = activeInstalled.some((f) => {
      const name = normalizeBaseName(f.fileName);
      return triggerRes.some((re) => re.test(name) || re.test(f.activeRelPath));
    });
    if (!triggerPresent) continue;

    const exactNames = new Set(
      (rule.conflictingFileNames ?? []).map((n) => normalizeBaseName(n)).filter(Boolean)
    );
    const conflictRes = compilePatterns(rule.conflictingFilePatterns);

    const matchedArchiveFiles: string[] = [];
    for (const rawName of stagedFileNames) {
      const clean = normalizeBaseName(rawName);
      if (exactNames.has(clean) || conflictRes.some((re) => re.test(clean))) {
        matchedArchiveFiles.push(path.basename(rawName));
      }
    }

    if (matchedArchiveFiles.length > 0) {
      warnings.push({
        ruleId: rule.id,
        severity: rule.severity,
        title: rule.title,
        explanation: rule.explanation,
        matchedArchiveFiles,
        activeTriggerLabel: rule.triggerLabel || 'Active mod in your vault',
      });
    }
  }

  return warnings;
}
