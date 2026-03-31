# RUNBOOK: CVG Gateway Stage 2 - Infrastructure Setup

**Objetivo**: Subir a infraestrutura base (esqueleto) do CVG Gateway no EasyPanel.
**Status**: Pronto para execução.
**Tempo Estimado**: 20-30 minutos.

---

> [!IMPORTANT]
> Este guia assume que você tem acesso administrador ao EasyPanel. Siga os passos na ordem exata.

---

## 2.1. Criação do Projeto

1.  **ONDE**: Painel Principal -> **Projects**
2.  **AÇÃO**: Click **"Create Project"**
3.  **CAMPO "Name"**: `cvg-gateway`
4.  **AÇÃO**: Click **"Create"**

---

## 2.2. Serviço de Banco de Dados (Postgres)

*Este será o armazenamento persistente do gateway.*

1.  **ONDE**: Project `cvg-gateway` -> **Services** -> **"Container"** (ou "Add Service" -> "Postgres" se houver template, mas vamos configurar como Container para controle total ou usar o Template oficial se preferir robustez. **Recomendação: Template Postgres oficial do EasyPanel**).
    *   *Se usar Template*: Click **Templates** -> Search "Postgres" -> Select.
2.  **AÇÃO**: Configurar Serviço.
3.  **Tab: General**
    *   **Service Name**: `cvg-gateway-postgres`
    *   **Image**: `postgres:15-alpine` (Leve e estável)
4.  **Tab: Environment**
    *   `POSTGRES_USER`: `gateway`
    *   `POSTGRES_PASSWORD`: (Gere uma senha forte, ex: `G4t3w4yS3cur3P4ss!`)
    *   `POSTGRES_DB`: `gateway`
5.  **Tab: Storage / Volumes**
    *   **Mount Path**: `/var/lib/postgresql/data`
    *   **Volume Name**: `cvg-gateway-postgres-data` (Isso garante que os dados sobrevivam a recriação do container).
6.  **Tab: Network / Ports**
    *   **Container Port**: `5432`
    *   **Exposed Port**: (DEIXE EM BRANCO/VAZIO). **Motivo**: Segurança. Apenas serviços internos devem acessar.
7.  **Tab: Resources**
    *   **CPU Limit**: `0.4` (40% de 1 vCPU)
    *   **Memory Limit**: `768` MB
8.  **Validation**: Click **"Deploy"** / **"Save"**. Aguarde o status ficar "Running".

---

## 2.3. Serviço de Cache (Redis)

*Usado para filas, locks e deduplicação.*

1.  **ONDE**: Project `cvg-gateway` -> **Services** -> **Templates** -> Search "Redis"
2.  **AÇÃO**: Configurar Serviço.
3.  **Tab: General**
    *   **Service Name**: `cvg-gateway-redis`
    *   **Image**: `redis:7-alpine`
4.  **Tab: Command** (Advanced ou na imagem)
    *   **Command**: `redis-server --maxmemory 256mb --maxmemory-policy allkeys-lru --requirepass "SUA_SENHA_REDIS_AQUI"`
    *   *Nota*: Substitua `SUA_SENHA_REDIS_AQUI` por uma senha forte.
5.  **Tab: Storage**
    *   **Mount Path**: `/data`
    *   **Volume Name**: `cvg-gateway-redis-data` (Opcional, mas recomendado para persistência de DLQ).
6.  **Tab: Network**
    *   **Container Port**: `6379`
    *   **Exposed Port**: (DEIXE EM BRANCO). **Motivo**: Segurança.
7.  **Tab: Resources**
    *   **CPU Limit**: `0.2`
    *   **Memory Limit**: `384` MB
8.  **Validation**: Click **"Deploy"**.

---

## 2.4. Serviço API (Gateway Core)

*O serviço principal que receberá os webhooks.*

1.  **ONDE**: Project `cvg-gateway` -> **Services** -> **App** (ou "Application").
2.  **AÇÃO**: Configurar Serviço.
3.  **Tab: General**
    *   **Service Name**: `cvg-gateway-api`
    *   **Image**: `paulbouwer/hello-kubernetes:1.10` (Placeholder para teste. Depois mudaremos para a imagem real).
4.  **Tab: Network / Ports**
    *   **Container Port**: `8080` (A imagem hello-kubernetes usa 8080).
5.  **Tab: Domains**
    *   **Add Domain**: `gateway.seudominio.com` (Substitua pelo seu domínio real).
    *   **SSL/HTTPS**: Enable (EasyPanel geralmente faz isso auto via Let's Encrypt).
6.  **Tab: Environment Variables (Seção "Environment")**
    *   *Adicione as variáveis abaixo (mesmo que a imagem placeholder não as use agora, já deixe configurado para quando o código real entrar)*:
    ```bash
    NODE_ENV=production
    PORT=8080
    DATABASE_URL=postgres://gateway:G4t3w4yS3cur3P4ss!@cvg-gateway-postgres:5432/gateway
    REDIS_URL=redis://:SUA_SENHA_REDIS_AQUI@cvg-gateway-redis:6379/0
    EVOLUTION_API_KEY=change_this_to_real_secret
    CHATWOOT_API_TOKEN=change_this_to_real_secret
    WEBHOOK_SECRET=change_this_to_real_secret
    INSTANCE_INBOX_MAP_JSON={"cvgbot":1}
    ```
7.  **Tab: Resources**
    *   **CPU Limit**: `0.8`
    *   **Memory Limit**: `1024` MB (1GB)
8.  **Tab: Healthcheck** (Se disponível)
    *   **Path**: `/` (Para a imagem placeholder) ou `/health` (Para a app real).
9.  **Validation**: Click **"Deploy"**. Acesse `https://gateway.seudominio.com` no navegador. Você deve ver a tela azul do "Hello Kubernetes". Isso confirma que o HTTPS e o DNS estão funcionando.

---

## 2.5. Serviço Worker (Processamento em Background)

*Consome filas e processa mensagens pesadas.*

1.  **ONDE**: Project `cvg-gateway` -> **Services** -> **App**.
2.  **AÇÃO**: Configurar Serviço.
3.  **Tab: General**
    *   **Service Name**: `cvg-gateway-worker`
    *   **Image**: `alpine:3.18` (Placeholder simples).
4.  **Tab: Command**
    *   **Command**: `/bin/sh -c "while true; do echo 'Worker Alive'; sleep 60; done"` (Apenas para manter o container rodando).
5.  **Tab: Network**
    *   **Exposed Port**: (NENHUMA). Workers não recebem tráfego HTTP externo.
6.  **Tab: Environment**
    *   *Copie as MESMAS variáveis do `cvg-gateway-api` que forem relevantes (DATABASE_URL, REDIS_URL, TOGGLES, etc).*
7.  **Tab: Resources**
    *   **CPU Limit**: `0.6`
    *   **Memory Limit**: `768` MB
8.  **Validation**: Click **"Deploy"**. Verifique os logs e veja se aparece "Worker Alive".

---

## 2.6. Adminer (Opcional - Gestão de DB)

1.  **ONDE**: Project `cvg-gateway` -> **Templates** -> "Adminer".
2.  **Setup**:
    *   **Service Name**: `cvg-gateway-adminer`
    *   **Network**: Certifique-se que esteja na mesma rede `cvg-gateway`.
    *   **Domains**: (NÃO ADICIONE DOMÍNIO PÚBLICO). Ou adicione um domínio protegido por senha básica se o EasyPanel suportar "Basic Auth" na aba Security.
    *   **Uso**: Para acessar, use o recurso "Open" do EasyPanel (que as vezes usa proxy interno) ou crie um tunnel temporário.
    *   **Recursos**: 256MB RAM.

---

## 3. Checklist de Validação Pós-Deploy

Execute estes testes para garantir que o "esqueleto" está saudável.

| Teste | Ação | Resultado Esperado |
| :--- | :--- | :--- |
| **API Pública** | Acessar `https://gateway.seudominio.com` | Tela "Hello Kubernetes" (cod: 200). |
| **Redis Interno** | Abrir Console do `cvg-gateway-redis` e digitar `redis-cli ping` | Retorna `PONG` (ou pede auth). |
| **Postgres Interno** | Ver Logs do `cvg-gateway-postgres` | Log: `database system is ready to accept connections`. |
| **Worker Ativo** | Ver Logs do `cvg-gateway-worker` | Logs imprimindo "Worker Alive" a cada minuto. |
| **Segurança** | Tentar acessar IP:5432 ou IP:6379 de fora | **Timeout / Recusado**. (NÃO deve conectar). |

## 4. Resumo da Configuração (Tabela Final)

| Serviço | Imagem (Atual) | Porta Interna | Porta Exposta | Rede | Volume |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `cvg-gateway-postgres` | `postgres:15-alpine` | 5432 | **Nenhuma** | `cvg-gateway` | `...postgres-data` |
| `cvg-gateway-redis` | `redis:7-alpine` | 6379 | **Nenhuma** | `cvg-gateway` | `...redis-data` |
| `cvg-gateway-api` | `paulbouwer/hello-kubernetes:1.10` | 8080 | 80/443 (HTTPs) | `cvg-gateway` | - |
| `cvg-gateway-worker` | `alpine:3.18` | - | **Nenhuma** | `cvg-gateway` | - |

> [!NOTE]
> **Próximos Passos (Etapa 3)**:
> Substituiremos as imagens placeholder (`paulbouwer...` e `alpine`) pelas imagens reais do código que vamos desenvolver. As variáveis de ambiente já estão prontas aguardando essa troca.
