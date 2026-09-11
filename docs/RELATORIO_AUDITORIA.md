# Relatório de Auditoria do Funcionamento

**Projeto:** CVG Gateway (`cvg-gateway`)
**Revisão auditada:** `ec88a7a` (`main`)
**Data:** 11/09/2026
**Veredito:** **FAIL — não apto para produção**

## Escopo e evidências

Foram inspecionados o código TypeScript, contratos JSON, migrations, Dockerfile, documentação operacional e configuração.

Checagens executadas:

- `npm run build`: não executou porque `tsc` não está disponível no checkout (`node_modules` ausente).
- `npm test`: não existe script de testes.
- `docker build`: não foi possível executar por falta de acesso ao daemon Docker neste ambiente.
- Não existe `package-lock.json`.
- O repositório permaneceu limpo e nenhum arquivo foi alterado durante a auditoria.

Não foi possível validar chamadas reais contra PostgreSQL, Redis, Evolution API ou Chatwoot; portanto, a integração externa permanece sem evidência de execução.

## Achados

### AUD-001 — Schema de banco incompleto no startup — Crítico

[`src/services/pg.ts:12`](../src/services/pg.ts:12) cria somente `conversation_mappings`, `message_mappings` e `media_assets`. Porém, o funcionamento das rotas depende também de `raw_events`, `dlq_events`, `replay_audit` e `message_status_updates`.

Consequências:

- O primeiro webhook pode falhar ao inserir em `raw_events` ([`src/services/audit.service.ts:21`](../src/services/audit.service.ts:21)).
- `/ready` pode retornar `503` ao consultar `raw_events` ([`src/routes/observability.routes.ts:41`](../src/routes/observability.routes.ts:41)).
- O script `migrate` aponta para `src/scripts/migrate.ts`, mas esse arquivo não existe ([`package.json:12`](../package.json:12)).

Além disso, `failEvent` usa `updated_at` e `last_attempt_at`, colunas que não existem na migration inicial ([`src/services/audit.service.ts:56`](../src/services/audit.service.ts:56), [`src/db/migrations/001_initial_schema.sql:3`](../src/db/migrations/001_initial_schema.sql:3)).

### AUD-002 — DLQ não implementada — Crítico

As filas configuram tentativas e backoff ([`src/services/queue.service.ts:15`](../src/services/queue.service.ts:15)), mas não há listener que grave jobs esgotados em `dlq_events`. `DLQ_ENABLED` apenas aparece na resposta de readiness.

O código de listagem e replay depende da tabela, mas o fluxo de falha nunca cria os registros necessários ([`src/services/dlq.service.ts:6`](../src/services/dlq.service.ts:6)).

Também há divergência com a especificação: o código usa até 8 tentativas e backoff inicial de 500 ms, enquanto o documento define 5 tentativas e início em 2 s ([`docs/05_error_model_and_dlq.md:31`](../docs/05_error_model_and_dlq.md:31)).

### AUD-003 — Risco de perda após deduplicação — Crítico

O Redis lock é adquirido antes do enqueue ([`src/routes/webhook.routes.ts:93`](../src/routes/webhook.routes.ts:93)). Se o enqueue falhar, o provedor poderá reenviar o webhook, mas o novo recebimento será considerado duplicado durante o TTL.

Isso contradiz o requisito de entrega segura após confirmação e não há mecanismo transacional entre deduplicação, persistência e fila.

### AUD-004 — Duplicação possível após efeito externo parcial — Crítico

No inbound, a mensagem é criada no Chatwoot antes do registro em `message_mappings` ([`src/processors/inbound.processor.ts:69`](../src/processors/inbound.processor.ts:69), [`src/processors/inbound.processor.ts:119`](../src/processors/inbound.processor.ts:119)). No outbound, o envio à Evolution acontece antes da persistência ([`src/processors/outbound.processor.ts:101`](../src/processors/outbound.processor.ts:101), [`src/processors/outbound.processor.ts:110`](../src/processors/outbound.processor.ts:110)).

Se a resposta externa for perdida ou o processo cair depois do efeito, o retry pode criar/enviar a mesma mensagem novamente. Não existe idempotency key aplicada no provedor nem verificação prévia consistente.

### AUD-005 — Eventos de receipt e status não estão conectados — Alto

As rotas Evolution tratam o payload como inbound de mensagem e não roteiam `WA_RECEIPT` nem `INSTANCE_STATUS` ([`src/routes/webhook.routes.ts:67`](../src/routes/webhook.routes.ts:67)). O worker registra receipt apenas condicionalmente, sem existir enqueue correspondente ([`src/worker.ts:71`](../src/worker.ts:71)).

O monitor é um stub ([`src/processors/monitor.processor.ts:6`](../src/processors/monitor.processor.ts:6)) e não é registrado no worker.

Há ainda inconsistência de persistência: receipts atualizam `message_out_mappings`, mas o outbound grava em `message_mappings` ([`src/processors/receipt.processor.ts:24`](../src/processors/receipt.processor.ts:24), [`src/processors/outbound.processor.ts:110`](../src/processors/outbound.processor.ts:110)).

### AUD-006 — Possível loop com mensagens próprias — Alto

O normalizador captura `fromMe` ([`src/services/evolution.normalizer.ts:26`](../src/services/evolution.normalizer.ts:26)), mas esse campo não é usado para impedir que mensagens enviadas pelo próprio gateway sejam processadas como inbound.

Isso pode gerar mensagens duplicadas ou loop entre Evolution e Chatwoot.

### AUD-007 — Endpoints operacionais sem autenticação — Alto

`/stats`, `/dlq` e `/dlq/replay` são expostos sem autenticação ([`src/routes/observability.routes.ts:67`](../src/routes/observability.routes.ts:67)). O endpoint DLQ retorna payloads completos e o replay permite reprocessamento arbitrário.

Também é aceito segredo pela query string e seus primeiros caracteres são registrados em log/auditoria ([`src/routes/webhook.routes.ts:27`](../src/routes/webhook.routes.ts:27), [`src/routes/webhook.routes.ts:44`](../src/routes/webhook.routes.ts:44), [`src/routes/webhook.routes.ts:61`](../src/routes/webhook.routes.ts:61)).

### AUD-008 — Contratos não são validados nas entradas — Alto

Os schemas JSON existentes não são usados pelas rotas. Não há validação de envelope, `event_type`, tipos, campos obrigatórios ou limites antes de acessar propriedades como `body.conversation.id` e `body.inbox.id` ([`src/routes/webhook.routes.ts:127`](../src/routes/webhook.routes.ts:127)).

O inbound válido também salva o payload normalizado, não o payload bruto original ([`src/routes/webhook.routes.ts:82`](../src/routes/webhook.routes.ts:82)). Como o replay tenta normalizar esse valor novamente ([`src/services/dlq.service.ts:60`](../src/services/dlq.service.ts:60)), o replay inbound tende a retornar `cannot_renormalize`.

### AUD-009 — Outbound e mídia são parciais — Alto

O outbound implementa apenas texto: [`src/services/evolution.service.ts:22`](../src/services/evolution.service.ts:22) não possui envio de mídia, e anexos do contrato são ignorados.

No inbound, mídia gera primeiro uma mensagem placeholder e depois um novo upload como mensagem separada ([`src/processors/inbound.processor.ts:72`](../src/processors/inbound.processor.ts:72), [`src/processors/media.processor.ts:51`](../src/processors/media.processor.ts:51)). O `StorageService` não é utilizado, apesar da documentação operacional indicar armazenamento local.

### AUD-010 — Build e deploy não são determinísticos — Alto

O Dockerfile possui stages `deps`, `builder` e `runner`, mas a documentação exige targets `api` e `worker` ([`Dockerfile:4`](../Dockerfile:4), [`docs/BUILD_RELEASE_CHECKLIST.md:25`](../docs/BUILD_RELEASE_CHECKLIST.md:25)).

O Dockerfile também instala dependências sem lockfile ([`Dockerfile:17`](../Dockerfile:17)) e importa `form-data` em [`src/services/chatwoot.service.ts:2`](../src/services/chatwoot.service.ts:2) sem declará-lo diretamente no `package.json`.

A configuração exige secrets de webhook para o worker ([`src/config.ts:22`](../src/config.ts:22)), embora a documentação do worker não os liste como obrigatórios ([`docs/ENV_CONFIG_2026-01-24T23-52.md:29`](../docs/ENV_CONFIG_2026-01-24T23-52.md:29)).

### AUD-011 — Observabilidade não atende ao contrato — Médio/Alto

O servidor usa `pino-pretty` ([`src/server.ts:9`](../src/server.ts:9)) e API/worker usam diversos `console.log`/`console.error` ([`src/worker.ts:34`](../src/worker.ts:34)). Não há garantia de JSON estrito nem de `correlation_id` em todas as linhas do fluxo.

O `/health` verifica PostgreSQL e Redis ([`src/routes/observability.routes.ts:10`](../src/routes/observability.routes.ts:10)), funcionando como readiness, embora o DoD o defina como liveness.

## Conclusão

Os critérios de idempotência, não perda de mensagens, DLQ/retry, health/readiness, contratos, observabilidade e monitoramento não possuem evidência suficiente e vários estão estruturalmente não conformes.

O sistema não deve ser implantado antes de:

1. Consolidar e executar migrations completas, corrigindo o schema usado por `AuditService`.
2. Implementar DLQ real, classificação de erros e política de retry compatível com a especificação.
3. Corrigir a atomicidade/idempotência entre recebimento, fila, efeitos externos e persistência.
4. Validar e rotear todos os contratos, incluindo receipts e status.
5. Proteger endpoints operacionais e remover segredos de URLs/logs.
6. Corrigir o Dockerfile, adicionar lockfile, dependências diretas e suíte de testes de integração.

**Próxima ação recomendada:** corrigir `AUD-001` a `AUD-004` e executar uma reauditoria com PostgreSQL, Redis e doubles verificáveis para Evolution/Chatwoot.
