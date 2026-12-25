/**
 * A cognitive domain is user data, not a constant.
 *
 * A domain names its regions, lists its nodes, and says which deck prefixes
 * belong to each node. Nothing here knows about the current exam: the same code
 * derives a domain from any deck tree, validates an edited one, and lays it out
 * for the map.
 */

export interface DomainRegion {
  id: string;
  name: string;
  motto: string;
}

export interface DomainNode {
  id: string;
  name: string;
  region: string;
  /** Deck prefixes; a deck belongs to the node when it equals or extends one. */
  deckPrefixes: string[];
}

export interface DomainSpec {
  id: string;
  name: string;
  regions: DomainRegion[];
  nodes: DomainNode[];
  /** Exam marks per region id; empty means equal weights. */
  weights: Record<string, number>;
}

export interface RegionBox {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NodePos {
  nodeId: string;
  x: number;
  y: number;
}

export interface DomainLayout {
  width: number;
  height: number;
  regions: RegionBox[];
  nodes: Record<string, NodePos>;
}

/** Does one deck belong to a prefix? Prefixes match the deck itself or a child deck. */
export function deckMatchesPrefix(deck: string, prefix: string): boolean {
  const clean = prefix.trim();
  if (!clean) return false;
  return deck === clean || deck.startsWith(clean + "::");
}

/** The most specific node whose prefix owns a deck, or null. */
export function nodeForDeck(domain: DomainSpec, deck: string): DomainNode | null {
  let best: DomainNode | null = null;
  let bestLength = -1;
  for (const node of domain.nodes) {
    for (const prefix of node.deckPrefixes) {
      if (!deckMatchesPrefix(deck, prefix)) continue;
      if (prefix.length > bestLength) {
        best = node;
        bestLength = prefix.length;
      }
    }
  }
  return best;
}

export function regionNodes(domain: DomainSpec, regionId: string): DomainNode[] {
  return domain.nodes.filter((node) => node.region === regionId);
}

/** Every distinct deck prefix in the domain. */
export function domainDecks(domain: DomainSpec): string[] {
  const seen = new Set<string>();
  for (const node of domain.nodes) for (const prefix of node.deckPrefixes) seen.add(prefix);
  return [...seen];
}

export function weightOf(domain: DomainSpec, regionId: string): number {
  const weight = domain.weights[regionId];
  return Number.isFinite(weight) && weight > 0 ? weight : 0;
}

/**
 * Derive a domain from a deck tree. "移动::企业::理念" gives region 企业, node 理念;
 * "移动::企业" gives region 企业, node 企业. Prefixes are the full deck paths.
 */
export function deriveDomainFromDecks(decks: readonly string[], name?: string): DomainSpec {
  const clean = [...new Set(decks.map((deck) => deck.trim()).filter(Boolean))].sort();
  const regions: DomainRegion[] = [];
  const nodes: DomainNode[] = [];
  const root = clean.length ? clean[0].split("::")[0] : "学习";
  for (const deck of clean) {
    const parts = deck.split("::").map((part) => part.trim()).filter(Boolean);
    const regionName = parts.length >= 2 ? parts[1] : parts[0] ?? "未分组";
    const nodeName = parts.length >= 3 ? parts.slice(2).join("::") : regionName;
    if (!regions.some((region) => region.id === regionName)) {
      regions.push({ id: regionName, name: regionName, motto: "" });
    }
    if (!nodes.some((node) => node.id === deck)) {
      nodes.push({ id: deck, name: nodeName, region: regionName, deckPrefixes: [deck] });
    }
  }
  return {
    id: root,
    name: name ?? root,
    regions,
    nodes: nodes.sort((a, b) => regions.findIndex((r) => r.id === a.region) - regions.findIndex((r) => r.id === b.region) || a.name.localeCompare(b.name)),
    weights: {},
  };
}

/** Human-readable problems that block saving; an empty list means valid. */
export function validateDomain(domain: DomainSpec): string[] {
  const problems: string[] = [];
  if (!domain.name.trim()) problems.push("域名称不能为空");
  if (!domain.regions.length) problems.push("至少需要一个区域");
  if (!domain.nodes.length) problems.push("至少需要一个节点");
  const regionIds = new Set<string>();
  for (const region of domain.regions) {
    if (!region.id.trim() || !region.name.trim()) problems.push("区域名称不能为空");
    if (regionIds.has(region.id)) problems.push("区域 id 重复：" + region.id);
    regionIds.add(region.id);
  }
  const nodeIds = new Set<string>();
  const usedPrefixes = new Map<string, string>();
  for (const node of domain.nodes) {
    if (!node.id.trim() || !node.name.trim()) problems.push("节点名称不能为空");
    if (nodeIds.has(node.id)) problems.push("节点 id 重复：" + node.id);
    nodeIds.add(node.id);
    if (!regionIds.has(node.region)) problems.push("节点「" + node.name + "」所属区域不存在");
    if (!node.deckPrefixes.length) problems.push("节点「" + node.name + "」需要至少一个牌组前缀");
    for (const prefix of node.deckPrefixes) {
      if (!prefix.trim()) continue;
      const owner = usedPrefixes.get(prefix);
      if (owner && owner !== node.id) problems.push("前缀「" + prefix + "」同时属于两个节点");
      usedPrefixes.set(prefix, node.id);
    }
  }
  for (const region of domain.regions) {
    const weight = domain.weights[region.id];
    if (weight !== undefined && (!Number.isFinite(weight) || weight < 0)) problems.push("区域「" + region.name + "」的权重必须是非负数");
  }
  return problems;
}

/** Trim and de-duplicate an edited domain, keeping ids stable. */
export function normalizeDomain(input: DomainSpec): DomainSpec {
  const regions = input.regions
    .map((region) => ({ id: region.id.trim(), name: region.name.trim(), motto: (region.motto ?? "").trim() }))
    .filter((region) => region.name);
  const nodes = input.nodes
    .map((node) => ({
      id: node.id.trim(),
      name: node.name.trim(),
      region: node.region,
      deckPrefixes: [...new Set(node.deckPrefixes.map((prefix) => prefix.trim()).filter(Boolean))],
    }))
    .filter((node) => node.name);
  const weights: Record<string, number> = {};
  for (const region of regions) {
    const weight = input.weights[region.id];
    if (Number.isFinite(weight) && weight > 0) weights[region.id] = weight;
  }
  return { ...input, id: input.id.trim(), name: input.name.trim(), regions, nodes, weights };
}

/** Give a new domain a unique id from its name. */
export function uniqueDomainId(domains: readonly DomainSpec[], name: string): string {
  const base = name.trim() || "域";
  if (!domains.some((domain) => domain.id === base)) return base;
  let index = 2;
  while (domains.some((domain) => domain.id === base + "-" + index)) index += 1;
  return base + "-" + index;
}

/**
 * Layout for the map: regions in two columns, nodes in a three-column grid
 * inside each region. Layout is presentation only; ring and fog carry data.
 */
export function layoutDomain(domain: DomainSpec): DomainLayout {
  const regionWidth = 460;
  const gap = 40;
  const margin = 24;
  const columnHeights = [margin, margin];
  const regions: RegionBox[] = [];
  const nodes: Record<string, NodePos> = {};
  domain.regions.forEach((region, index) => {
    const list = regionNodes(domain, region.id);
    const rows = Math.max(1, Math.ceil(list.length / 3));
    const height = 84 + rows * 96;
    const column = index % 2;
    const x = margin + column * (regionWidth + gap);
    const y = columnHeights[column];
    columnHeights[column] = y + height + gap;
    regions.push({ regionId: region.id, x, y, width: regionWidth, height });
    list.forEach((node, nodeIndex) => {
      const col = nodeIndex % 3;
      const row = Math.floor(nodeIndex / 3);
      nodes[node.id] = { nodeId: node.id, x: x + 80 + col * 130, y: y + 104 + row * 96 };
    });
  });
  const contentHeight = Math.max(...columnHeights) + margin;
  return { width: margin * 2 + regionWidth * 2 + gap, height: contentHeight, regions, nodes };
}
