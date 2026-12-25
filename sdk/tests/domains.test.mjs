import test from "node:test";
import assert from "node:assert/strict";
import {
  deckMatchesPrefix,
  deriveDomainFromDecks,
  domainDecks,
  layoutDomain,
  nodeForDeck,
  normalizeDomain,
  regionNodes,
  uniqueDomainId,
  validateDomain,
  weightOf,
} from "../.build/domains.js";

const DECKS = ["移动::企业::理念", "移动::企业::战略", "移动::常识::上", "移动::常识::下"];

test("a domain is derived from any deck tree", () => {
  const domain = deriveDomainFromDecks(DECKS);
  assert.equal(domain.regions.length, 2);
  assert.deepEqual(domain.regions.map((region) => region.id), ["企业", "常识"]);
  assert.equal(domain.nodes.length, 4);
  assert.equal(domain.name, "移动");
});

test("a two-segment deck becomes a node named after the region", () => {
  const domain = deriveDomainFromDecks(["数学::代数"]);
  assert.equal(domain.nodes.length, 1);
  assert.equal(domain.nodes[0].name, "代数");
  assert.equal(domain.nodes[0].region, "代数");
});

test("prefixes match the deck itself and its children, longest wins", () => {
  const domain = {
    id: "d", name: "d", weights: {},
    regions: [{ id: "企业", name: "企业", motto: "" }],
    nodes: [
      { id: "all", name: "全部", region: "企业", deckPrefixes: ["移动"] },
      { id: "理念", name: "理念", region: "企业", deckPrefixes: ["移动::企业::理念"] },
    ],
  };
  assert.equal(deckMatchesPrefix("移动::企业::理念", "移动"), true);
  assert.equal(deckMatchesPrefix("移动::其他", "移动::企业"), false);
  assert.equal(nodeForDeck(domain, "移动::企业::理念")?.id, "理念");
  assert.equal(nodeForDeck(domain, "移动::品牌")?.id, "all");
  assert.equal(nodeForDeck(domain, "英语::语法"), null);
});

test("validation catches empty domains, unknown regions and duplicate prefixes", () => {
  assert.ok(validateDomain({ id: "d", name: "", regions: [], nodes: [], weights: {} }).length >= 3);
  const dup = {
    id: "d", name: "d", weights: {},
    regions: [{ id: "r", name: "r", motto: "" }],
    nodes: [
      { id: "a", name: "a", region: "r", deckPrefixes: ["x"] },
      { id: "b", name: "b", region: "r", deckPrefixes: ["x"] },
    ],
  };
  assert.ok(validateDomain(dup).some((problem) => problem.includes("两个节点")));
  const unknownRegion = { ...dup, nodes: [{ id: "a", name: "a", region: "nope", deckPrefixes: ["x"] }, dup.nodes[1]] };
  assert.ok(validateDomain(unknownRegion).some((problem) => problem.includes("区域不存在")));
});

test("normalize trims, de-duplicates and drops zero weights", () => {
  const domain = normalizeDomain({
    id: " d ", name: " 域 ", weights: { a: 0, b: 10 },
    regions: [{ id: "a", name: " A ", motto: " m " }, { id: "b", name: "B", motto: "" }],
    nodes: [{ id: "n", name: " N ", region: "a", deckPrefixes: ["x", " x ", ""] }],
  });
  assert.equal(domain.id, "d");
  assert.equal(domain.name, "域");
  assert.deepEqual(domain.nodes[0].deckPrefixes, ["x"]);
  assert.equal(domain.regions[0].name, "A");
  assert.equal(domain.weights.a, undefined);
  assert.equal(domain.weights.b, 10);
});

test("ids stay unique when names collide", () => {
  const domains = [{ id: "学习", name: "学习" }];
  assert.equal(uniqueDomainId(domains, "学习"), "学习-2");
  assert.equal(uniqueDomainId(domains, "英语"), "英语");
});

test("weights default to zero, which the UI reads as equal weight", () => {
  const domain = deriveDomainFromDecks(DECKS);
  assert.equal(weightOf(domain, "企业"), 0);
  assert.deepEqual(domainDecks(domain).length, 4);
});

test("layout places every node inside its region and sizes the canvas", () => {
  const domain = deriveDomainFromDecks(DECKS);
  const layout = layoutDomain(domain);
  assert.equal(layout.regions.length, 2);
  for (const region of layout.regions) {
    const nodes = regionNodes(domain, region.regionId);
    for (const node of nodes) {
      const pos = layout.nodes[node.id];
      assert.ok(pos);
      assert.ok(pos.x > region.x && pos.x < region.x + region.width);
      assert.ok(pos.y > region.y && pos.y < region.y + region.height);
    }
  }
  assert.ok(layout.height > 200);
  assert.equal(layout.width, 24 * 2 + 460 * 2 + 40);
});
