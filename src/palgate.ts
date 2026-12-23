import type { GateTarget } from "./registry.ts";

export type ProviderOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "rejected" }
  | { readonly kind: "authorization_expired" }
  | { readonly kind: "unknown" };

/** Opens one target one time. An implementation must not retry. */
export interface GateProvider {
  open(target: GateTarget, signal: AbortSignal): Promise<ProviderOutcome>;
}
