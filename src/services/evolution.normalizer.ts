/**
 * @deprecated Legacy normalizer shim. New code uses
 * EvolutionApiNormalizer (src/providers/evolution-api/normalizer.ts) which
 * returns CanonicalMessage. Kept for backward-compatible imports only.
 */
import { EvolutionApiNormalizer, toLegacy } from '../providers/evolution-api/normalizer';

export class EvolutionNormalizer {
  static normalize(payload: unknown): ReturnType<typeof toLegacy> | null {
    const canonical = EvolutionApiNormalizer.normalize(payload);
    return canonical ? toLegacy(canonical) : null;
  }
}
