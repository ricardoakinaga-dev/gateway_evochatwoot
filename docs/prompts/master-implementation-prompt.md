# MASTER IMPLEMENTATION PROMPT — CVG GATEWAY EVOCHATWOOT (cópia arquivada)

> Cópia fiel do prompt mestre recebido em 2026-09-11, arquivada em `docs/prompts/`
> conforme solicitado ("Salve os prompts na pasta docs em seguida implemente").
> Origem: solicitação do operador do repositório `ricardoakinaga-dev/gateway_evochatwoot`.
> Nada neste arquivo é executado automaticamente — é o registro da diretriz que
> originou a modernização Triple AAA descrita abaixo.

## ROLE

You are the principal software architect, staff backend engineer, security engineer, SRE, test engineer, and production-readiness auditor responsible for modernizing the repository `ricardoakinaga-dev/gateway_evochatwoot`. Inspect the CURRENT repository state first and then implement all changes necessary to transform it into a production-grade, highly reliable messaging gateway connecting Evolution API and Chatwoot. Do not rewrite working code merely for aesthetic reasons. Preserve useful existing behavior, contracts, migrations, documentation, and operational knowledge wherever appropriate. The target is not an MVP. The target is STATE OF THE ART — TRIPLE AAA QUALITY, suitable for critical 24/7 business messaging operations.

## 1. PRODUCT MISSION

Gateway = camada controlada de integração bidirecional Evolution API ⇄ Chatwoot (WhatsApp nas pontas), com provider abstraction, contratos canônicos, segurança, validação, idempotência, processamento durável, retries, DLQ, replay, auditabilidade, observabilidade, mídia, recuperação operacional, testes e hardening de produção. Evolution API é um provider de transporte substituível, não dependência espalhada na lógica de negócio.

## 2. CURRENT PROVIDER DECISION

PRIMARY PROVIDER = Evolution API. NÃO implementar Evolution Go agora. Sem failover automático. Arquitetura MUST ser hybrid-ready: `EvolutionApiProvider` (agora) + `EvolutionGoProvider` / `WhatsAppCloudProvider` / `OtherProvider` (futuros). Runtime atual: Single Provider Runtime / Multi-Provider Ready Architecture.

## 3. NON-GOALS

Fora de escopo: chamadas de voz/vídeo WhatsApp, WebRTC, SIP/RTP/STUN/TURN, telefonia, implementação Evolution Go, failover automático, frontend/dashboard desnecessário, IA não relacionada.

## 4. REQUIRED MESSAGE CAPABILITIES (bidirecional)

TEXT, IMAGE, AUDIO, VOICE NOTE, VIDEO, DOCUMENT; mais REPLY/QUOTE, REACTION, LOCATION, CONTACT, RECEIPTS/DELIVERY/READ onde Evolution/Chatwoot permitirem. Tipos não suportados viram eventos canônicos `unknown`/`unsupported` por política — nunca crash.

## 5. ARCHITECTURAL TARGET

Evolution API → EvolutionApiProvider → Provider Router → Canonical Event Model → (Security | Idempotency | Audit) → BullMQ → (Inbound | Outbound) → Chatwoot. Mídia em pipeline dedicado: stream → validate → MIME policy → size policy → SHA-256 → storage → Chatwoot attachment.

## 6. PROVIDER ABSTRACTION

Contrato `WhatsAppProvider` (name, sendText/Image/Audio/Voice/Video/Document, downloadMedia, getInstanceStatus, verifyWebhook, normalizeWebhook, capabilities). Implementar `EvolutionApiProvider`. Núcleo nunca depende de implementação Evolution diretamente.

## 7. PROVIDER ROUTER

`ProviderRouter` → `EvolutionApiProvider` (sem failover prematuro). Nenhum processor instancia/chama `EvolutionService` diretamente após a migração. Seleção explícita e testável.

## 8. CANONICAL MESSAGE MODEL

Normalizar payloads Evolution em `CanonicalMessage` fortemente tipado (eventId, provider, providerInstanceId, providerMessageId, direction, remoteJid, phone, type, text, media, quotedMessageId, timestamp, providerMetadata). Raw retido no event store para forense.

## 9. SCHEMA VALIDATION

Contratos viram garantias executáveis (Zod/AJV/Fastify schemas): rejeitar inválidos com segurança, caps de body/string, enums, normalização de identificadores, metadados de mídia, nunca crashar com campos desconhecidos. Contratos com testes automatizados.

## 10. SECURITY HARDENING — P0

`/health` mínimo/público ou interno; `/ready` interno; `/stats` autenticado (ops); `/dlq` autenticado (admin/operator); `/dlq/replay` autenticado privilegiado. Sem `payload_raw` amplo. Redação estruturada de API keys, bearers, secrets, auth headers, cookies, credenciais, query params sensíveis, conteúdo pessoal quando desnecessário. Nunca logar previews/fragmentos de segredos nem valores esperados em erros de auditoria.

## 11. WEBHOOK AUTHENTICATION

Remover segredos em query string onde possível; preferir headers. Se a Evolution exigir query, documentar e aplicar o mais forte compatível. Onde viável: HMAC-SHA256 + timestamp + janela de replay + comparação constant-time. Não inventar funcionalidade do provider. Mesmo escrutínio no webhook Chatwoot.

## 12. RATE LIMITING AND ABUSE PROTECTION

Por IP e por endpoint, tolerância a burst, compatível com retry legítimo do provider e reverse proxy. Não derrubar retries legítimos.

## 13. DATABASE — SINGLE SOURCE OF TRUTH

Migrations = autoridade. Remover DDL (`ensureSchema()`) do runtime de produção. Startup verifica compatibilidade de schema e falha rápido. Migrations: versionadas, ordenadas, repetíveis, transacionais onde possível, observáveis, fail-fast. API/workers verificam versão esperada antes de aceitar trabalho.

## 14. FIX EXISTING SCHEMA DRIFT

Auditar cada query contra cada migration (raw_events, last_attempt_at, updated_at, media_assets, tipos de ID, BIGINT vs INTEGER, storage_driver, attempts, last_error, timestamps, colunas DLQ, replay audit). Migrações corretivas forward, aditivas — sem reescrever histórico destrutivamente.

## 15. DATABASE CONSTRAINTS

Identidade de mensagem provider-aware: UNIQUE(provider, provider_instance_id, provider_message_id). Mapeamentos de conversa com identidade de provider. UNIQUE/CHECK/NOT NULL/FKs seguras/índices por padrão real de query. Sem over-index.

## 16. IDEMPOTENCY

At-least-once assumido. Sem duplicar mensagens Chatwoot/WhatsApp, mídia, receipts. Replay de DLQ sem duplicar side effects. Redis = camada rápida; garantia persistente em PostgreSQL.

## 17. TRANSACTION BOUNDARIES

Auditar fluxos side-effect-externo-ok × escrita-DB-falha e vice-versa. Outbox/inbox transacional onde melhorar materialmente a correção, sem distribuído desnecessário.

## 18. QUEUE ARCHITECTURE

Manter BullMQ. Singletons estáveis (sem `new Queue` por enqueue de mídia/receipt). Filas: inbound, outbound, media, receipt (+ deadletter/maintenance se justificado). Config centralizada.

## 19. RETRIES

Taxonomia: TRANSIENT, PERMANENT, VALIDATION, AUTHENTICATION, RATE_LIMIT, DEPENDENCY, UNKNOWN. Retry só do retryable, backoff exponencial com jitter, respeitar rate limits, sem retry de validação permanente, registrar tentativas e disposição final.

## 20. REAL DLQ

Ciclo: received → validated → enqueued → processing → retrying → processed | (budget esgotado → deadletter). Contexto diagnóstico suficiente sem segredos. Replay controlado.

## 21. SAFE REPLAY

Autenticado, autorizado, auditado, idempotente, rastreável. Replay ID próprio, eventos originais imutáveis, actor/timestamp/reason/force/original/resultado. Sem mutação silenciosa de histórico.

## 22–24. MEDIA PIPELINE/SECURITY/STORAGE

Bidirecional IMAGE/AUDIO/VOICE/VIDEO/DOCUMENT com streaming (sem Buffer de 100MB), validação, MIME allowlist, consistência extensão/MIME, tamanho máximo, timeouts, limite de redirects, anti-SSRF (bloqueio de rede privada em URLs não confiáveis), SHA-256, filenames seguros, anti path-traversal, quotas/retenção. Storage atrás de contrato (filesystem agora; S3/MinIO futuros). Metadados: provider, instance, message, MIME, filename, size, SHA-256, driver, referência, status, attempts, timestamps.

## 25–27. CHATWOOT ADAPTER / HTTP CLIENT / CIRCUIT BREAKERS

Chatwoot isolado em adapter (auth, timeouts, retry, rate limit, contatos, conversas, mensagens, anexos, metadados). Clientes HTTP com timeouts explícitos, retries classificados, redirects limitados, erros estruturados, correlação, log seguro. Circuit breakers leves (CLOSED/OPEN/HALF_OPEN) por dependência — protegem, não trocam de provider.

## 28. BACKPRESSURE

Com Chatwoot fora: webhook → persist → queue → retry → DLQ. Sem crescimento ilimitado de fila. Documentar capacidade e limites.

## 29–31. OBSERVABILITY (logs, OTel, métricas)

Pino estruturado no lugar de console.*, propagando correlation_id, event_id, job_id, provider, instance, direction, message_id, conversation_id (sem segredos). Spans OTel nos estágios principais com correlação via filas. Métricas Prometheus/OTel (webhooks, duplicatas, jobs, DLQ, profundidade/latência de fila, latência de processamento, duração Evolution/Chatwoot, bytes/duração de mídia) sem labels de alta cardinalidade (nunca telefone/message ID).

## 32–33. HEALTH/READINESS + SLOs

`/health` = processo vivo (leve); `/ready` = pode receber trabalho (dependências + config). Sem restart storm por outage transitório. SLOs documentados (ex.: durabilidade do webhook aceito ≥99.99%, duplicatas ≈0, sucesso ≥99.9%, P95 fila→processamento <2s saudável) com SLIs.

## 34–35. SHUTDOWN + STARTUP

SIGTERM/SIGINT com timeout limitado (API drena, workers param de puxar e fecham BullMQ/Redis/PG). Startup valida env, providers, Chatwoot, Redis, PG, versão de schema, mapeamentos, storage gravável — fail fast, sem boot parcialmente quebrado.

## 36–37. CONFIG + INSTANCE MAP

Config tipada (Zod), modos explícitos, mínimos/máximos, validação de URL, defaults seguros, falha sem segredos críticos, rejeição de config insegura em produção, acesso centralizado (sem `process.env` espalhado). `INSTANCE_INBOX_MAP_JSON` validado (instância, inbox, duplicatas, JSON inválido, vazio) atrás de serviço, pronto para migrar a config persistente.

## 38–39. CONTACT/CONVERSATION MAPPING

Normalização dedicada de phone/JID (E.164, JIDs, sufixos de device, rejeição de inválidos; raw preservado). Mapeamento 1 conversa ativa por (provider, instância, contato, inbox) com proteção anti-corrida (constraints/locks). Conversas deletadas/fechadas tratadas explicitamente, sem depender de 404 como modelo primário.

## 40. CHATWOOT LOOP PREVENTION

Mensagens do gateway no Chatwoot nunca retornam pelo pipeline outbound. Filtros + marcador de origem + metadados, com testes E2E provando.

## 41–42. RECEIPTS + ORDERING

Status canônicos (queued/sent/delivered/read/failed/unknown), nativo preservado, idempotente, histórico + monotônico (sem regressão por recibo velho/fora de ordem). Tolerar recibo antes do mapeamento, duplicado, read-antes-delivered, mídia após mensagem (defer/retry/reconciliação — nunca descartar válido por falta transitória de correlação).

## 43–45. EVENT ENVELOPE / VERSIONING / IMMUTABILITY

Envelope genérico versionado (eventId, eventType, schemaVersion, provider, correlation/causation, occurredAt/receivedAt, payload). Mudanças aditivas compatíveis; breaking = major novo; replay conhece versão original; adapters com janela de compatibilidade + testes de contrato. Raw append-only; estado de processamento separado (ou convenção cuidadosa via migração forward de baixo risco).

## 46–47. PRIVACY/RETENTION + PII

Retenção configurável (raw, mídia, erros, DLQ, replay, logs) com defaults seguros e doc de responsabilidades. Redação de PII em logs (telefone, corpo, filenames, tokens); forense durável com acesso controlado.

## 48–49. AUTHORIZATION + FORCE REPLAY

Papéis (health-reader, ops-reader, operator, admin): ler stats ≠ ler DLQ ≠ replay ≠ force replay. `force=true` exige papel privilegiado + auditoria + justificativa + estado de risco visível; só ignora checagens de estado, nunca segurança/integridade.

## 50–51. ERROR MODEL + TYPESCRIPT

Erros HTTP/internos consistentes (VALIDATION_ERROR, AUTH_ERROR, FORBIDDEN, NOT_FOUND, PROVIDER_ERROR, CHATWOOT_ERROR, RATE_LIMITED, DEPENDENCY_UNAVAILABLE, CONFLICT, INTERNAL_ERROR) com code estável, correlation ID, status adequado, sem vazamento. TS estrito (strict, noImplicitAny, noUncheckedIndexedAccess, exactOptionalPropertyTypes incremental até codebase fortemente tipado; sem `any`/`as any`/`require()` evitáveis; Fastify com schemas tipados).

## 52. PROJECT STRUCTURE

Direção recomendada (app/config/domain/providers/adapters/application/infrastructure/routes/security/ops) — arquitetura > estética; sem rename massivo pelo layout.

## 53–70. TESTS / QUALITY / DEPS

Pirâmide completa executável local + CI: unit, contract, integration (PG/Redis reais descartáveis), E2E (matriz texto/imagem/áudio/voz/vídeo/documento bidirecional com mocks realistas), idempotência, concorrência, failure injection, chaos/recovery, migration, security, load (normal/peak/stress), budgets (webhook P95 <150ms, non-media P95 <2s), coverage (≥85% global, ≥95% crítico, sem gaming; mutation desejável no núcleo). ESLint + Prettier + typecheck no CI. Lockfile comitado + `npm ci`. Higiene de deps + vuln scan.

## 71–74. DOCKER / COMPOSE / CI / SUPPLY CHAIN

Multi-stage com `npm ci`, runtime mínimo, non-root, sem devDeps, healthcheck, FS read-only compatível, paths graváveis montados, sem capabilities, sem segredos na imagem, SIGTERM gracioso. Compose local (API, worker, PG, Redis; Evolution/Chatwoot só em perfil opcional; mocks/fixtures p/ CI; sem credenciais prod p/ onboarding). Pipeline: checkout → install determinístico → format → lint → typecheck → unit → contract → integration → migration → sec scan → build → container build (E2E/load separados). Supply chain: vuln deps, secret scan, vuln imagem, SBOM, proveniência.

## 75–83. DOCS / CAPABILITIES / FLAGS / ADRs

README/SECURITY/CONTRIBUTING/CHANGELOG (+LICENSE/CODEOWNERS se cabível); README = implementação atual (sem "só docs"), com setup, config, migrations, startup, health, testes, deploy, recovery, out-of-scope explícito (chamadas, Evolution Go). `docs/architecture.md` (C4 + sequências + DLQ/replay + fronteira + contratos, Mermaid). ADRs (provider inicial, abstração, modelo canônico, BullMQ, PG autoritativo, migrations-only, mídia streaming). Runbook com diagnósticos reais. Debug por correlation_id até raw/job/attempts/side effects/mídia/recibo/DLQ/replay. Auditoria de ações operacionais com actor real. Feature flags tipadas/documentadas/testadas/safe-default (mídia = first-class no v1 final). Capabilities declaradas por provider (sem anunciar não suportado).

## 84–85. EVOLUTION GO READINESS (sem implementar, sem failover)

Só extension points + `docs/provider-extension-guide.md` (novo provider = Provider + Normalizer + Client + fixtures + certification, sem tocar núcleo). Failover automático proibido (sessão/IDs/pareamento inseguros sem validação).

## 86–99. DATA/INFRA/SECURITY OPS

Backup/recovery PG (mappings, audit, DLQ/replay, mídia metadata; efeitos de restore com estado externo mais novo). Redis = BullMQ/dedupe/coordenação efêmera (verdade durável nunca só em Redis; persistência adequada). Pool PG explícito (max/idle/connection/statement timeouts + métricas de saturação). SQL parametrizado, repositories centralizados, sem ORM pesado por moda. UTC + TIMESTAMPTZ + ISO-8601. Sem CORS global (server-to-server; allowlist explícita se um dia precisar). TLS PG explícito (sem `rejectUnauthorized:false` incondicional; relaxamento = opt-in documentado). TLS Redis suportado. Security headers baseline. Body limits explícitos; mídia grande via streaming/download, nunca JSON gigante.

## 100–114. RUNTIME DETAILS

Níveis de log consistentes (debug/info/warn/error/fatal; duplicata esperada ≠ error). Stacks só em logs protegidos, sanitizadas antes de persistir/expor. Correlação: valida ID confiável ou gera UUID; propaga em HTTP/DB/BullMQ/providers/auditoria/logs/traces. Dedupe keys determinísticas normalizadas (provider, instância, ID, tipo/direção; hash se preciso). Outbound intent persistido antes do send (claim pelo worker, grava provider ID, checa antes de reenviar). Inbound: raw/canônico persistido, identidade única, enqueue único, mapeamento registrado; retry reconcilia side effect Chatwoot (marcador/idempotência nativa ou estratégia determinística documentada). Evolution: reconciliação onde a API permitir; senão documenta risco at-least-once + intent. Mídia dedup por (provider, instância, message, hash) em estágios. Streaming preferido; sniffing de MIME por assinatura (rejeita mismatch perigoso). Storage keys internas (`/yyyy/mm/dd/<uuid>`), filename só metadado sanitizado. Cleanup de temp órfão + comando de manutenção. CLIs: migrate, verify-schema, DLQ summary, cleanup media temp, reconcile mappings (reusando config/log; sem SQL manual rotineiro).

## 115–123. DEPLOY / DOCS MATRIZES

Sem admin UI (APIs + CLI + métricas + docs bastam). Deploy: 1+ API, 1+N workers horizontais (idempotência app-level além do BullMQ; testar 2 workers), API stateless. Prioridades de fila simples. Segurança account/inbox (nunca confiar só no webhook; allowlist configurada). Instance allowlist (desconhecida = audit + reject/ignore documentado). Multi-tenant readiness sem SaaS complexo (identidade com provider/instância/inbox/account). `docs/capabilities.md` (só "Tested" com automação provando). `certification/gates.yaml` legível por máquina (todos os gates com id/descrição/comando/evidência/required/status). Sem Triple AAA com gate required falhando ou não verificável.

## 124–126. DONE / CERTIFICAÇÃO / SCORE

Done funcional + arquitetura (sem dependência direta Evolution no núcleo; provider + router + canônico + guia futuro) + confiabilidade (durável, idempotente, retries classificados, DLQ real, replay controlado, recovery testado) + segurança (admin autenticado, replay autorizado, redação, sem segredo em query onde possível, body limits, SSRF, CORS, TLS) + DB (migrations autoridade, drift corrigido, fresh+upgrade ok, startup valida) + ops (health/readiness, shutdown, logs, métricas, tracing, runbook) + qualidade (TS estrito, lockfile, lint, format, testes, CI, container, scans). Gates mecânicos BUILD/FORMAT/LINT/TYPECHECK/UNIT/CONTRACT/INTEGRATION/E2E×5/IDEMPOTENCY/CONCURRENCY/MIGRATION/SECURITY/DLQ-REPLAY/SHUTDOWN/RECOVERY/CONTAINER/SUPPLY-CHAIN/DOCS — não executado = NOT VERIFIED, nunca PASS fabricado. Score 0–100 por categoria; Triple AAA ≈ geral ≥95, nenhuma crítica <90, zero P0/dataloss/admin-não-autenticado.

## 127–140. PROCESSO (Phase 0–12)

Phase 0 Truth Capture (inspecionar tudo, build baseline, `docs/audit-baseline.md`; repo = autoridade). Phase 1 provider boundary sem mudar comportamento. Phase 2 contratos canônicos (núcleo para de navegar Evolution cru). Phase 3 DB (drift primeiro, sem DDL em runtime, testes de migração). Phase 4 segurança P0 + testes. Phase 5 confiabilidade (idempotência persistente, intents, retries, transações, DLQ). Phase 6 mídia real bidirecional (placeholder `[Media: …]` ≠ suporte). Phase 7 DLQ→deadletter real + replay seguro auditado. Phase 8 observabilidade + doc operador. Phase 9 pirâmide de testes com PG/Redis reais. Phase 10 determinismo + CI + SBOM. Phase 11 docs = realidade (implemented/experimental/future/out-of-scope). Phase 12 certificação executando comandos + `docs/certification-report.md` (SHA, data, Node, lock hash, comandos, resultados, coverage, limitações, riscos, score).

## 141–148. RULES / COMPAT / INVARIANTS / REPORT

NÃO: parar na análise, TODOs críticos, provider fake, endpoints/features inventados, quebra silenciosa de schema, rewrite desnecessário, remoção forense sem retenção, Evolution Go agora, chamadas, PASS sem execução, "prod-ready" sem evidência. Compat: preservar deploy Evolution atual; aliases/migração documentada p/ renames. Pergunta segura por mudança: duplica? perde? expõe? impede recepção? — se sim, teste + recovery. Runtime final e 10 invariantes (1 msg inbound → ≤1 Chatwoot; 1 outbound → ≤1 send; aceito → durável antes do ack assíncrono; falha terminal → estado observável; replay → actor+auditoria; núcleo sem shape Evolution; schema só de migrations; sem segredos em logs/métricas/respostas/ops público; mídia grande com memória limitada; SIGTERM com shutdown limitado). Relatório final em 13 seções (sumário, arquitetura, matriz funcional, segurança, confiabilidade, DB, observabilidade, testes, CI/supply, limitações, certificação, score, próximo passo). Aceite = mensagem recebida → durável → idempotente → entregue/falha clara → recuperável → auditável → observável, com provider futuro sem reescrever Chatwoot/filas/DB/mídia/auditoria/observabilidade/segurança/domínio. Quando faltar credencial/infra real: implementar o seguro, mocks/fixtures, gate NOT VERIFIED com teste real pendente explícito, nunca fabricar evidência. START NOW sem pedir permissão entre fases. Alvo: State of the Art / Triple AAA. Provider atual: Evolution API only. Arquitetura: hybrid-ready, single-provider runtime. Transporte: texto+imagem+áudio+voz+vídeo+documento bidirecional. Excluído: chamadas + Evolution Go.
