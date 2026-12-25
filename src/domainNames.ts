import type { DomainSpec } from "../sdk/src/domains";

/** Display name for a node id inside a domain; the id is the stable key. */
export function domainNodeName(domain: DomainSpec | null, nodeId: string): string {
  return domain?.nodes.find((node) => node.id === nodeId)?.name ?? nodeId.split("::").slice(-1)[0] ?? nodeId;
}
