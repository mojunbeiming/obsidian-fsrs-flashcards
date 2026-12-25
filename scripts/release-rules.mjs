// Pure release metadata rules, shared by the sync script and its tests.

export const DESCRIPTION_MAX = 250;

/** Return human-readable reasons a manifest cannot be submitted to the community catalogue. */
export function manifestProblems(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== "object") return ["manifest is not an object"];
  for (const field of ["id", "name", "version", "minAppVersion", "author", "description"]) {
    if (typeof manifest[field] !== "string" || !manifest[field].trim()) problems.push(`manifest.${field} must be a non-empty string`);
  }
  if (typeof manifest.version === "string" && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    problems.push("manifest.version must be a semantic version");
  }
  if (typeof manifest.description === "string") {
    const description = manifest.description.trim();
    if (description.length > DESCRIPTION_MAX) problems.push(`manifest.description is ${description.length} characters; the limit is ${DESCRIPTION_MAX}`);
    if (/obsidian/i.test(description)) problems.push("manifest.description must not contain the Obsidian brand name");
    if (!/[.!?]$/.test(description)) problems.push("manifest.description must end with terminal punctuation");
    if (/^(?:this is )?(?:a |an )?(?:obsidian )?(?:plugin|theme)\b/i.test(description)) problems.push("manifest.description must lead with the feature, not call itself a plugin/theme");
  }
  if (typeof manifest.minAppVersion === "string" && !/^\d+\.\d+\.\d+$/.test(manifest.minAppVersion)) {
    problems.push("manifest.minAppVersion must be a three-part version");
  }
  return problems;
}

/** Merge the current release into prior compatibility mappings without dropping them. */
export function mergeVersions(existing, manifest) {
  const base = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  if (typeof manifest?.version !== "string" || typeof manifest?.minAppVersion !== "string") throw new Error("cannot merge versions without manifest version and minAppVersion");
  return { ...base, [manifest.version]: manifest.minAppVersion };
}
