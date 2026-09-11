/**
 * Instance ↔ inbox mapping behind a validated service (long-term: persistent
 * config without domain-logic rewrites). Validates names, inbox IDs, JSON.
 */
import { config } from '../config';
import { instanceInboxMapSchema } from '../validation/schemas';

export interface InstanceMapping {
  instance: string;
  inboxId: number;
}

let cached: Record<string, number> | null = null;

export function getValidatedMapping(): { map: Record<string, number>; warnings: string[] } {
  if (cached) return { map: cached, warnings: [] };
  const warnings: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(config.instanceInboxMapJson);
  } catch {
    return { map: {}, warnings: ['INSTANCE_INBOX_MAP_JSON is not valid JSON'] };
  }
  const parsed = instanceInboxMapSchema.safeParse(raw);
  if (!parsed.success) {
    return { map: {}, warnings: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  }
  const map: Record<string, number> = {};
  const seenInboxes = new Map<number, string>();
  for (const [instance, inboxId] of Object.entries(parsed.data)) {
    const name = instance.trim();
    if (!name) {
      warnings.push('empty instance name ignored');
      continue;
    }
    const prev = seenInboxes.get(inboxId);
    if (prev && prev !== name) warnings.push(`inbox ${inboxId} mapped by both "${prev}" and "${name}"`);
    seenInboxes.set(inboxId, name);
    map[name] = inboxId;
  }
  cached = map;
  return { map, warnings };
}

/** Test hook. */
export function resetMappingCache(): void {
  cached = null;
}

export function inboxForInstance(instance: string): number | null {
  const { map } = getValidatedMapping();
  return map[instance] ?? null;
}

export function instanceForInbox(inboxId: number | string): string | null {
  const { map } = getValidatedMapping();
  const want = String(inboxId);
  for (const [instance, inbox] of Object.entries(map)) {
    if (String(inbox) === want) return instance;
  }
  return null;
}

export function listMappings(): InstanceMapping[] {
  const { map } = getValidatedMapping();
  return Object.entries(map).map(([instance, inboxId]) => ({ instance, inboxId }));
}
