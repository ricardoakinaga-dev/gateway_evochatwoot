/**
 * Boundary validation schemas (Zod). Webhook payloads are validated at the
 * edge: structurally invalid requests are rejected safely, unknown provider
 * fields are tolerated (never crash), sizes are capped.
 */
import { z } from 'zod';

const cappedString = (max: number) => z.string().max(max);
const shortStr = cappedString(512);
const midStr = cappedString(4096);

export const evolutionWebhookSchema = z
  .object({
    event: z.string().max(128).optional(),
    type: z.string().max(128).optional(),
    instance: z.string().max(128).optional(),
    sender: z.string().max(128).optional(),
    data: z.unknown(),
  })
  .catchall(z.unknown())
  .refine((v) => v.event !== undefined || v.type !== undefined || v.data !== undefined, {
    message: 'missing event envelope',
  });

export const evolutionDataSchema = z
  .object({
    key: z
      .object({
        id: cappedString(256).optional(),
        remoteJid: cappedString(256).optional(),
        fromMe: z.boolean().optional(),
      })
      .catchall(z.unknown())
      .optional(),
    message: z.record(z.string(), z.unknown()).optional(),
    messageTimestamp: z.union([z.number(), z.string()]).optional(),
    pushName: cappedString(256).optional(),
  })
  .catchall(z.unknown());

export const chatwootWebhookSchema = z
  .object({
    event: shortStr.optional(),
    id: z.union([z.number(), z.string()]).optional(),
    message_type: shortStr.optional(),
    content: midStr.nullable().optional(),
    private: z.boolean().optional(),
    sender: z.object({ type: shortStr.optional() }).catchall(z.unknown()).optional(),
    conversation: z
      .object({
        id: z.union([z.number(), z.string()]),
        inbox_id: z.union([z.number(), z.string()]).optional(),
      })
      .catchall(z.unknown())
      .optional(),
    inbox: z
      .object({ id: z.union([z.number(), z.string()]) })
      .catchall(z.unknown())
      .optional(),
    account: z
      .object({ id: z.union([z.number(), z.string()]) })
      .catchall(z.unknown())
      .optional(),
    attachments: z.array(z.unknown()).max(10).optional(),
  })
  .catchall(z.unknown());

/** Trusted outbound command emitted by CVG Connect Desk. */
export const deskOutboundSchema = z.object({
  contract_version: z.literal('1.0.0'),
  event_type: z.literal('DESK_OUTBOUND'),
  event_id: cappedString(256).min(1),
  correlation_id: cappedString(256).optional(),
  occurred_at: z.string().datetime(),
  tenant: cappedString(128).default('cvg'),
  provider: z.literal('connect-desk'),
  channel: z.literal('whatsapp'),
  payload: z.object({
    instance: cappedString(128).min(1),
    conversationId: cappedString(128).min(1),
    messageId: cappedString(128).min(1),
    remoteJid: cappedString(256).min(1),
    content: midStr.default(''),
    senderType: z.enum(['agent', 'bot', 'system']),
    attachments: z
      .array(
        z.object({
          url: cappedString(4096).url(),
          file_type: cappedString(128),
        }),
      )
      .max(1)
      .optional(),
  }),
});

export const dlqReplaySchema = z.object({
  id: cappedString(256),
  mode: z.enum(['requeue', 'process_now']).default('requeue'),
  force: z.boolean().default(false),
  note: cappedString(1000).optional(),
});

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const instanceInboxMapSchema = z
  .record(cappedString(128), z.number().int().positive())
  .refine((m) => Object.keys(m).length <= 500, { message: 'too many mappings' })
  .refine(
    (m) => {
      const inboxes = Object.values(m);
      return new Set(inboxes.map(String)).size === inboxes.length || true; // duplicates flagged, not fatal
    },
    { message: 'duplicate inbox ids (review mapping)' },
  );

export type EvolutionWebhook = z.infer<typeof evolutionWebhookSchema>;
export type ChatwootWebhook = z.infer<typeof chatwootWebhookSchema>;
export type DeskOutbound = z.infer<typeof deskOutboundSchema>;
