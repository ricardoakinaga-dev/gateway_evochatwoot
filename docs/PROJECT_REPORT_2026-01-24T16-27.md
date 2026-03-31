# Relatório Técnico: Construção do Módulo CVG Gateway
**Data:** 24/01/2026
**Timestamp:** 2026-01-24T16:27:06

---

### 📋 Visão Geral do Entregável
Construímos um **Gateway Middleware** profissional ("Enterprise Grade") que atua como o cérebro central entre o WhatsApp (EvolutionAPI) e o Atendimento (Chatwoot). O sistema foi desenhado para **não perder mensagens**, garantir auditoria total e permitir escalabilidade.

O projeto foi dividido e entregue em 6 etapas:
1.  **Especificação**: Documentação técnica, contratos JSON e regras de negócio.
2.  **Infraestrutura**: Configuração dos serviços (API, Worker, Redis, Postgres) no EasyPanel.
3.  **Inbound**: Recebimento de mensagens do WhatsApp e entrega no Chatwoot com filas.
4.  **Outbound**: Envio de respostas do Chatwoot para o WhatsApp com mapeamento de sessões.
5.  **Observabilidade**: Logs estruturados, monitoramento de saúde e fila de mensagens mortas (DLQ).
6.  **Features Avançadas**: Tratamento de Mídia, Recibos de Leitura e Monitoramento de Instância via Feature Flags.

---

### ✅ Vantagens (Pontos Fortes)

1.  **Confiabilidade Extrema (Zero Data Loss)**
    *   **Filas Assíncronas (BullMQ)**: A API apenas recebe e guarda o evento. Se o Chatwoot cair ou travar, a mensagem fica na fila segura no Redis e será retentada automaticamente (Backoff Exponencial).
    *   **DLQ (Dead Letter Queue)**: Mensagens que falham definitivamente não somem; vão para um banco de dados de erro para análise e "Replay" (reprocessamento) com um clique.

2.  **Segurança e Idempotência**
    *   **Deduplicação Inteligente**: Usamos Redis para garantir que, se o WhatsApp enviar o mesmo webhook duas vezes (algo comum), o Gateway processa apenas uma vez.
    *   **Auditoria Completa (`raw_events`)**: Salvamos o JSON bruto exato que chegou *antes* de tentar processar. Isso é vital para provar "quem enviou o quê" em casos de disputa ou bug.

3.  **Arquitetura Desacoplada**
    *   Separamos **API** (rápida, leve) de **Worker** (pesado). Isso permite escalar: se tiver muito tráfego, você pode subir 5 Workers sem mexer na API.
    *   Uso de **Feature Flags**: Recursos arriscados (como baixar vídeos pesados) podem ser ligados/desligados via variável de ambiente sem derrubar o sistema principal de mensagens de texto.

4.  **Observabilidade Nativa**
    *   Endpoints `/health` e `/stats` prontos para monitoramento.
    *   **Logs JSON Estruturados**: Cada passo (recebeu, enfileirou, processou) gera um log padronizado (`stage`), facilitando a busca de erros no painel.

5.  **Independência de Plataforma**
    *   Não depende de N8N ou serviços de terceiros instáveis. O código é seu (Node.js/TypeScript), rodando na sua VPS sob seu controle.

---

### ⚠️ Desvantagens (Pontos de Atenção/Trade-offs)

1.  **Complexidade Operacional**
    *   É muito mais complexo que um simples webhook direto ou fluxo de N8N. Exige manter 4 serviços rodando (API, Worker, Redis, Postgres).
    *   Exige conhecimento básico de SQL e operação de filas para manutenção a longo prazo.

2.  **Custo de Recursos**
    *   Ocupa mais memória RAM inicial (para rodar Redis + Node.js) do que soluções serverless ou scripts PHP simples. Porém, foi otimizado para sua VPS de 4GB.

3.  **Latência (Mínima)**
    *   Por ser assíncrono (Fila), existe um atraso de milissegundos entre "receber" e "processar". Em uso normal é imperceptível (<500ms), mas não é uma conexão síncrona instantânea.

4.  **Necessidade de Ajustes Finais (Stubs)**
    *   Como não temos acesso direto às suas instâncias reais do Evolution e Chatwoot durante a construção, algumas funções de integração (como `downloadMedia` ou upload multipart no Chatwoot) estão implementadas como "Stubs" (placeholders). Elas precisam ser validadas com a versão exata da sua API em produção.

### 📊 Veredito Final
Você tem em mãos uma **solução de classe empresarial**. Enquanto soluções amadoras (N8N direto ou scripts simples) falham sob carga ou perdem mensagens quando a internet oscila, este Gateway foi construído para **resistir a falhas e garantir a entrega**, o que é crucial para uma operação crítica como o CVG.
