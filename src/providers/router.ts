/**
 * ProviderRouter — the ONLY entry point processors/services use to reach a
 * WhatsApp transport. Single-provider runtime today (evolution-api); adding a
 * future provider = register + mapping rule, no processor changes.
 */
import type { WhatsAppProvider } from './contracts';

export class ProviderRouter {
  private providers = new Map<string, WhatsAppProvider>();
  private defaultName: string;

  constructor(defaultName = 'evolution-api') {
    this.defaultName = defaultName;
  }

  register(provider: WhatsAppProvider): this {
    this.providers.set(provider.name, provider);
    return this;
  }

  names(): string[] {
    return [...this.providers.keys()];
  }

  /** Explicit selection — instance allowlist decides routing in the future. */
  get(name?: string): WhatsAppProvider {
    const key = name ?? this.defaultName;
    const p = this.providers.get(key);
    if (!p) throw new Error(`ERR_PROVIDER_NOT_FOUND: no provider registered as "${key}"`);
    return p;
  }

  /** Current runtime: everything routes to the default provider. */
  current(): WhatsAppProvider {
    return this.get(this.defaultName);
  }
}

let singleton: ProviderRouter | null = null;

/** Lazy singleton wired with the Evolution API provider (no direct imports elsewhere). */
export function getProviderRouter(): ProviderRouter {
  if (singleton) return singleton;
  const router = new ProviderRouter('evolution-api');
  // Lazy require keeps import graph acyclic (provider imports config only).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EvolutionApiProvider } = require('./evolution-api/provider') as typeof import('./evolution-api/provider');
  router.register(new EvolutionApiProvider());
  singleton = router;
  return singleton;
}

/** Test hook: replace the singleton router. */
export function setProviderRouter(router: ProviderRouter | null): void {
  singleton = router;
}
