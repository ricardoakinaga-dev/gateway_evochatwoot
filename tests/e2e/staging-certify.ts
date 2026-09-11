#!/usr/bin/env ts-node
/**
 * Semi-automated staging certification runner (§27/§28).
 *
 * Exercises the REAL Evolution API + Chatwoot for the live matrix
 * (TEXT/IMAGE/AUDIO/VOICE/VIDEO/DOCUMENT inbound+outbound + RECEIPTS).
 * WhatsApp device interaction cannot be fully automated: the runner drives
 * everything automatable and pauses at explicit human checkpoints, then
 * captures sanitized evidence JSON under certification/evidence/.
 *
 * Required env (never hardcode secrets):
 *   STAGING_EVOLUTION_BASE_URL, STAGING_EVOLUTION_API_KEY, STAGING_INSTANCE,
 *   STAGING_CHATWOOT_BASE_URL, STAGING_CHATWOOT_ACCOUNT_ID, STAGING_CHATWOOT_API_TOKEN,
 *   STAGING_OPERATOR_NUMBER  (E.164 digits, the human-held device)
 *   GATEWAY_URL              (staging gateway under test)
 *
 * Usage: npm run test:e2e-staging -- [--case TEXT_OUT] [--evidence-dir certification/evidence]
 */
import { writeFileSync, mkdirSync } from 'fs';
import path from 'path';

const CASES = [
  'TEXT_OUT',
  'TEXT_IN',
  'IMAGE_OUT',
  'IMAGE_IN',
  'AUDIO_OUT',
  'AUDIO_IN',
  'VOICE_OUT',
  'VOICE_IN',
  'VIDEO_OUT',
  'VIDEO_IN',
  'DOCUMENT_OUT',
  'DOCUMENT_IN',
  'RECEIPTS',
] as const;

type Case = (typeof CASES)[number];

function env(name: string, optional = false): string {
  const v = process.env[name] ?? '';
  if (!v && !optional) {
    console.error(`missing required env ${name}`);
    process.exit(2);
  }
  return v;
}

interface Evidence {
  case: Case;
  correlationId: string | null;
  providerMessageId: string | null;
  chatwootMessageId: number | null;
  timestamp: string;
  outcome: 'PASS' | 'FAIL' | 'PENDING_HUMAN';
  attachment?: Record<string, unknown>;
  notes?: string;
}

async function evo(pathname: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${env('STAGING_EVOLUTION_BASE_URL')}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: env('STAGING_EVOLUTION_API_KEY') },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`evolution ${pathname} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const only = (process.argv.find((a) => a.startsWith('--case='))?.split('=')[1] ?? 'ALL').toUpperCase();
  const evidenceDir =
    process.argv.find((a) => a.startsWith('--evidence-dir='))?.split('=')[1] ?? 'certification/evidence';
  mkdirSync(evidenceDir, { recursive: true });
  const selected = only === 'ALL' ? [...CASES] : [only as Case];
  for (const c of selected) {
    if (!(CASES as readonly string[]).includes(c)) {
      console.error(`unknown case ${c}; choose from ${CASES.join(',')} or ALL`);
      process.exit(2);
    }
  }
  const instance = env('STAGING_INSTANCE');
  const to = env('STAGING_OPERATOR_NUMBER').replace(/\D/g, '');
  const evidence: Evidence[] = [];

  for (const c of selected) {
    const stamp = new Date().toISOString();
    console.log(`\n=== ${c} ===`);
    try {
      if (c === 'TEXT_OUT') {
        // Drive the gateway's outbound path via Chatwoot in production-like fashion:
        // here we verify provider reachability + instance state; the full
        // Chatwoot→gateway→Evolution leg runs with a human-sent agent message.
        const st = await evo(`/instance/connectionState/${encodeURIComponent(instance)}`, {});
        console.log('instance state:', JSON.stringify(st).slice(0, 200));
        console.log(
          `HUMAN CHECKPOINT: send an agent message in the staging inbox for ${to}, then confirm delivery on the device.`,
        );
        evidence.push({
          case: c,
          correlationId: null,
          providerMessageId: null,
          chatwootMessageId: null,
          timestamp: stamp,
          outcome: 'PENDING_HUMAN',
          notes: 'agent message → device delivery',
        });
      } else if (c === 'TEXT_IN') {
        const sent = await evo(`/message/sendText/${encodeURIComponent(instance)}`, {
          number: to,
          text: `[certification probe ${stamp}] reply STOP to ignore`,
        });
        const key = sent['key'] as { id?: string } | undefined;
        console.log(
          `HUMAN CHECKPOINT: reply to the probe from ${to}; verify arrival in Chatwoot staging inbox, then paste correlation/message ids.`,
        );
        evidence.push({
          case: c,
          correlationId: null,
          providerMessageId: key?.id ?? null,
          chatwootMessageId: null,
          timestamp: stamp,
          outcome: 'PENDING_HUMAN',
        });
      } else {
        console.log(
          `HUMAN CHECKPOINT (${c}): perform the media/receipt exchange with ${to} per docs/runbook.md §staging, then record ids.`,
        );
        evidence.push({
          case: c,
          correlationId: null,
          providerMessageId: null,
          chatwootMessageId: null,
          timestamp: stamp,
          outcome: 'PENDING_HUMAN',
        });
      }
    } catch (e) {
      evidence.push({
        case: c,
        correlationId: null,
        providerMessageId: null,
        chatwootMessageId: null,
        timestamp: stamp,
        outcome: 'FAIL',
        notes: (e as Error).message.slice(0, 300),
      });
    }
    const file = path.join(evidenceDir, `${stamp.replace(/[:.]/g, '-')}_${c}.json`);
    writeFileSync(file, JSON.stringify(evidence[evidence.length - 1], null, 2));
    console.log(`evidence → ${file}`);
  }
  const fails = evidence.filter((e) => e.outcome === 'FAIL').length;
  console.log(`\ndone: ${evidence.length - fails}/${evidence.length} ready for human sign-off, ${fails} failed`);
  if (fails > 0) process.exit(1);
}

main().catch((e) => {
  console.error('staging runner failed:', (e as Error).message);
  process.exit(1);
});
