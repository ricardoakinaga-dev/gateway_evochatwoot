# Checklist de Construção e Release (Build & Release)

**Projeto**: CVG Gateway (`evo_chatwoot_integration`)
**Plataforma**: EasyPanel (Docker)
**Versão Atual**: 1.0.0

---

## 1. Pré-Build (Validação do Repositório)

Antes de gerar a imagem, garanta que o código está limpo e configurado.

- [ ] **Configuração de Scripts**: Verifique se o `package.json` contém:
    - `"build": "tsc"`
    - `"start:api": "node dist/server.js"`
    - `"start:worker": "node dist/worker.js"`
- [ ] **Lockfile**: Existe um `package-lock.json` atualizado? (Se não, rode `npm install` localmente e commite).
- [ ] **Env Check**: Garanta que NÃO há secrets (`.env`) commitados no repositório.
- [ ] **Types Check**: Rode `npx tsc --noEmit` localmente para garantir que não há erros de tipagem bloqueantes.

---

## 2. Build da Imagem Docker

O projeto usa um **Dockerfile Multi-stage** com targets separados para `api` e `worker`.

### 2.1 API (Gateway)
```bash
docker build --target api -t cvg-gateway-api:latest .
```
*Critério de Sucesso*: Build finaliza com "Successfully tagged cvg-gateway-api:latest".

### 2.2 Worker (Processamento)
```bash
docker build --target worker -t cvg-gateway-worker:latest .
```
*Critério de Sucesso*: Build finaliza com "Successfully tagged cvg-gateway-worker:latest".

### 2.3 Validação Local (Smoke Test)
Suba a API localmente para ver se "crasha" ao iniciar:
```bash
docker run --rm --env-file .env.example -p 8080:8080 cvg-gateway-api:latest
```
*Teste*: Abra outro terminal e chame `curl http://localhost:8080/health`.
*Esperado*: `{"status":"degraded", ...}` (Degraded é normal se não tiver DB local, mas prueba que o Node subiu).

---

## 3. Configuração EasyPanel

No EasyPanel, você terá 2 serviços distintos ("Services"), mas ambos podem apontar para o **mesmo repositório Git**. A diferença está no **Docker Build Target**.

### Serviço 1: `cvg-gateway-api`
- **Source**: Git Repository (seu repo github/gitlab).
- **Build Type**: Dockerfile.
- **Docker Build Target**: `api` (Importante: escreva `api` no campo target).
- **Env Vars Obrigatórias**:
    - `PORT`: 8080
    - `DATABASE_URL`, `REDIS_URL` (internos)
    - `EVOLUTION_BASE_URL`, `CHATWOOT_BASE_URL`
    - `WEBHOOK_SECRET_...` (Secrets)
- **Domains**: Configure seu domínio público (ex: gateway.cvg.vet) na porta 8080.

### Serviço 2: `cvg-gateway-worker`
- **Source**: Git Repository (mesma URL).
- **Build Type**: Dockerfile.
- **Docker Build Target**: `worker`.
- **Env Vars**: Mesmas da API (Worker precisa de DB, Redis e chaves de API).
- **Domains**: Nenhum (Worker é interno).

---

## 4. Release & Deploy

1.  Faça **Push** do código aprovado para a branch `main`.
2.  No EasyPanel, clique em **"Deploy"** (ou "Force Rebuild") no `cvg-gateway-api`.
3.  Aguarde ficar "Green" (Running).
4.  Clique em **"Deploy"** no `cvg-gateway-worker`.
5.  Aguarde ficar "Green".

---

## 5. Pós-Deploy (Health & Validation)

Execute na ordem:

1.  **Healthcheck API**:
    Acesse `https://gateway.cvg.vet/health`.
    - [ ] Status 200 OK.
    - [ ] JSON: `{"status": "ok", "postgres": { "ok": true }, "redis": { "ok": true }}`.
    *Se falhar*: Cheque se as variáveis `DATABASE_URL` e `REDIS_URL` estão corretas no EasyPanel.

2.  **Readiness**:
    Acesse `https://gateway.cvg.vet/ready`.
    - [ ] Status 200 OK.
    - [ ] JSON: `{"ready": true, "config": { "instance_map_loaded": true ... }}`.
    *Se falhar*: Verifique `INSTANCE_INBOX_MAP_JSON`.

3.  **Worker Logs**:
    Vá na aba "Logs" do serviço worker.
    - [ ] Deve ver: `Workers started (Inbound, Outbound, Media, Receipt, Monitor)...`.
    - [ ] Não deve ter loops de erro de conexão ("ECONNREFUSED").

4.  **Database Migration**:
    Se houver alterações de banco, rode o comando manualmente via Console do Container API ou adicione um passo de deploy.
    *Comando*: `npm run migrate` (dentro do container).

---

## 6. Rollback Plan

Caso o deploy quebre a produção:

1.  **Identifique o erro**:
    - Erro de Código (Crash)? -> Reverter commit no Git e redeploy.
    - Erro de Env Var? -> Corrigir no EasyPanel e redeploy.
2.  **Reverter Imagem (Se usar Registry)**:
    - Aponte para a tag anterior (ex: `v1.0.0` em vez de `latest`).
3.  **Emergency Kill (Feature Flags)**:
    - Se uma feature nova (Media, Receipts) estiver quebrando o Worker:
    - Edite Env Var: `FEATURE_MEDIA=false`.
    - Restart Worker.

---

## 7. Troubleshooting Comum

| Sintoma | Causa Provável | Solução |
| :--- | :--- | :--- |
| **API Crashes on Start** | Falta de variável obrigatória ou DB Inacessível. | Cheque logs de start e `DATABASE_URL`. |
| **Worker Silencioso** | Redis desconectado ou fila vazia. | Use `/stats` na API para ver se há jobs "pending". |
| **Erro "Out of Memory"** | VPS saturada. | Verifique se `NODE_OPTIONS` está limitando a heap (ex: 512MB). |
| **Build Falha no EasyPanel** | `npm ci` falhou (lockfile desatualizado). | Delete `package-lock.json` e gere de novo, ou ajuste Dockerfile para `npm install`. |
