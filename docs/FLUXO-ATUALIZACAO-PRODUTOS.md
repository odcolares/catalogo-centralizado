# Fluxo de Publicação de Produtos — Modelo Gerenciado

Este documento descreve o fluxo de atualização de produtos no catálogo centralizado, onde o **lojista edita e solicita**, mas o **prestador controla a publicação** no catálogo do cliente. Esse modelo garante a cobrança de mensalidade pelo serviço gerenciado de operação do catálogo.

---

## 1. Visão Geral

O catálogo do cliente é gerado a partir do Supabase via `generator.cjs` e salvo em `catalog-public.json`. Este arquivo é **embutido no bundle do Vite** durante o `vite build` e servido ao cliente estaticamente.

**Princípio do novo modelo:** o lojista cadastra/edita produtos e salva o conteúdo (que é gravado imediatamente no Supabase). O salvamento também registra uma **solicitação de publicação** com a ação desejada (`publish`, `activate`, `deactivate` ou `update`). O lojista **não controla diretamente** `status`/`visible_to_client`: ativar ou desativar só vale depois da aprovação do prestador.

O fluxo envolve:

1. **Lojista** cadastra/edita o produto no painel e clica em **Salvar** → conteúdo vai para o Supabase
2. O sistema grava/atualiza a solicitação pendente em `publication_requests` com a `requested_action`
3. **Lojista** recebe um popup de confirmação informando que a solicitação foi enviada ao prestador
4. **Prestador** vê a solicitação no painel (com a ação pedida) e **aprova** ou **rejeita**
5. Ao aprovar, o backend aplica a ação no produto e roda `generator.cjs`, **build** e **git add/commit/push**
6. O Render faz **auto-deploy** e incorpora o novo JSON no bundle do cliente
7. O cliente acessa o app e **atualiza a página** (`Ctrl+F5`) para ver os produtos

> **Importante:** o `prebuild` (`node generator.cjs`) foi removido do `package.json` para evitar erro de "Supabase indisponível" durante o build no Render. A etapa de commit/push do `catalog-public.json` é feita **automaticamente** pelo endpoint `/api/regenerate` (não precisa ser feita manualmente).

---

## 2. Fluxo Passo a Passo

### Passo 1: Lojista cadastra/edita produto no painel

1. Acessar: `https://<url-do-deploy>/entrar`
2. Credenciais:
   - `LOJISTA_USER=lojista@demo`
   - `LOJISTA_PASS=Demo@123`
3. Ações disponíveis:
   - Cadastrar novo produto (o backend cria como rascunho oculto e a publicação é solicitada)
   - Editar nome, preço, custo, imagem, highlights e tags
   - No modal de edição, usar o toggle **Ativo na vitrine** para pedir ativação/desativação (sujeito à aprovação)
   - Ao salvar, a solicitação é registrada automaticamente: **Publicar** (novo), **Ativar**, **Desativar** ou **Atualizar** (somente conteúdo)
   - **Não existe mais** o botão "Solicitar publicação" no cabeçalho: a solicitação nasce do salvamento

### Passo 2: Prestador recebe e revisa a solicitação

Ao salvar, o sistema cria/atualiza uma linha `pending` em `publication_requests` (campo `requested_action`). O prestador:

1. Abre a aba **Solicitações** no painel e vê a ação pedida (Publicar/Ativar/Desativar/Atualizar)
2. Confere os dados do produto
3. **Aprova** ou **Rejeita** a solicitação

### Passo 3: Aprovação aplica a ação e publica o `catalog-public.json`

1. `POST /api/prestador/aprovar-publicacao` marca a solicitação como `approved`
2. O backend aplica a ação solicitada:
   - `publish` / `activate` → `status = active`, `visible_to_client = true`
   - `deactivate` → `status = inactive`, `visible_to_client = false`
   - `update` → mantém `status`/`visible_to_client` atuais (só o conteúdo muda)
3. Roda o `generator.cjs`, que gera o novo `catalog-public.json`
4. Executa `npm run build` e **git add/commit/push** do `catalog-public.json` para o `master`
5. O push dispara o **auto-deploy** do Render

### Passo 4: Render auto-deploy

1. O GitHub detecta o push na branch `master`
2. O Render inicia o deploy automático (~30-40s)
3. O deploy roda `npm ci && npm run build` (sem `prebuild`)
4. O `vite build` incorpora o novo `catalog-public.json` no `main.js`
5. O deploy fica disponível em: `https://catalogo-centralizado.onrender.com`

### Passo 5: Prestador avisa o lojista e o cliente atualiza a página

O prestador comunica ao lojista que a publicação foi concluída (via e-mail, notificação no painel ou chamado fechado).

O cliente deve fazer refresh completo para ver os novos produtos:

- **Windows:** `Ctrl + F5` ou abrir em nova aba
- **Mac:** `Cmd + Shift + R` ou abrir em nova aba
- **Garantido:** acessar em janela anônima/incógnito

---

## 3. Diagrama de Fluxo

```mermaid
flowchart TD
    A[Lojista edita/cria produto e salva] -->|Conteúdo + requested_action| B[Supabase: products + publication_requests]
    B -->|Solicitação pendente| C[Prestador abre aba Solicitações]
    C -->|Aprovar| D[Aplica ação: publicar/ativar/desativar/atualizar]
    D -->|generator.cjs + build + git push| E[catalog-public.json no master]
    E -->|autoDeploy no Render| F[Render deploy]
    F -->|vite build incorpora JSON| G[main.js com novo catálogo]
    G -->|Cliente atualiza página + Ctrl+F5| H[Cliente vê mudanças ✅]
```

---

## 4. Checklist de Verificação Pós-Publicação

Após o prestador executar o fluxo completo, verifique:

- [ ] Solicitação registrada em `publication_requests` (`requested_action`)
- [ ] Endpoint `POST /api/prestador/aprovar-publicacao` respondeu com sucesso
- [ ] Git push concluído no GitHub (commit visível na branch `master`)
- [ ] Deploy concluído no Render (status: "Deployed successfully")
- [ ] `main.js` tem hash diferente (indicando novo build)
- [ ] Prestador comunicou o lojista que a publicação foi concluída
- [ ] Cliente acessou a URL em nova aba + `Ctrl+F5` / `Cmd+Shift+R`
- [ ] Produtos solicitados aparecem na lista do cliente
- [ ] Nenhum erro no console do navegador (`F12` → Console)

---

## 5. Testes Automatizados

### Script de verificação do catálogo público

```bash
#!/bin/bash
# Script para testar o fluxo de atualização de produto

DEPLOY_URL="https://catalogo-centralizado.onrender.com"
RESPONSE=$(curl -s "$DEPLOY_URL/api/catalog-public")

# Verificar se o endpoint respondeu
if [ -z "$RESPONSE" ]; then
    echo "❌ Endpoint /api/catalog-public não respondeu"
    exit 1
fi

# O endpoint retorna { categories: [{ products: [...] }] }
# Valida apenas os produtos habilitados ao cliente (campo "enabled" do JSON público)
echo "$RESPONSE" | python3 -c "
import json, sys
data = json.load(sys.stdin)
products = [p for c in data.get('categories', []) for p in c.get('products', [])]
enabled = [p for p in products if p.get('enabled') is True]
invalid = [p for p in enabled if not (p.get('price') or 0) > 0]
print(f'📊 Total de produtos no catálogo: {len(products)}')
print(f'✅ Produtos habilitados ao cliente: {len(enabled)}')
if invalid:
    print(f'⚠️  Produtos habilitados inválidos: {len(invalid)}')
    for p in invalid[:5]:
        print(f'  - {p.get(\"name\", \"unknown\")}: price={p.get(\"price\")}')
    sys.exit(1)
print('✅ Todos os produtos habilitados têm price>0 e enabled=true')
"

echo "✅ Teste de fluxo concluído"
```

### Endpoints úteis para teste

| Endpoint | Descrição |
|----------|-----------|
| `GET /api/catalog-public` | Retorna o catálogo público (JSON) — **principal para teste** |
| `POST /api/prestador/solicitar-publicacao` | Registra a intenção do lojista (`action`: publish/activate/deactivate/update) |
| `GET /api/prestador/solicitacoes-pendentes` | Lista solicitações pendentes com a ação pedida |
| `POST /api/prestador/aprovar-publicacao` | Aplica a ação e dispara regeneração/build/git push |
| `POST /api/prestador/rejeitar-publicacao` | Rejeita a solicitação (aceita `note`/`reason`) |
| `GET /api/publication-history?profile=lojista\|prestador` | Histórico de solicitações |
| `POST /api/regenerate` | Regenera o catálogo e faz git push (requer autenticação `requireAuth`) |
| `GET /health` | Health check do serviço |

---

## 6. Documentação de Suporte

### Variáveis de ambiente no Render

| Variável | Valor | Build time? | Observação |
|----------|-------|-------------|------------|
| `SUPABASE_URL` | `https://mqnkesjkcohqcfjrgjxz.supabase.co` | ❌ Não | Usada pelo gerador e pelo servidor no runtime |
| `SUPABASE_SERVICE_ROLE_KEY` | `sb_secret_...` | ❌ Não | Usada pelo gerador e pelo servidor no runtime |
| `GITHUB_TOKEN` | Personal Access Token com escopo `repo` | ❌ Não | Usado pelo `/api/regenerate` para git push |
| `LOJISTA_USER` | `lojista@demo` | Apenas runtime | Login no painel |
| `LOJISTA_PASS` | `Demo@123` | Apenas runtime | Login no painel |
| `SESSION_SECRET` | definido no painel | Apenas runtime | Criptografia do cookie de sessão |

### Commits relacionados no `master`

| Commit | Mensagem |
|--------|----------|
| `0ad3309` | feat: remover prebuild do build para evitar fallback do Supabase no Render |
| `6b446b6` | docs: atualiza fluxo de build e deploy no Render (prebuild removido) |
| `690ee1a` | feat: regenera catálogo público com produtos atuais do Supabase |
| `017ec41` | feat: fluxo completo de cadastro e publicação de produtos para cliente |
| `ee04544` | fix: usar `process.env` do Render e preservar `catalog-public.json` no startup |
| `caf523d` | merge: correção de env do Render e preservação do catálogo público |
| `f9c1c8a` | merge: corrige reativação de produto no painel lojista (bug missing is not defined) |
| **nova** | feat: fluxo gerenciado — lojista solicita, prestador publica |

---

## 7. Boas Práticas

1. **Lojista nunca altera `status`/`visible_to_client` diretamente** — o backend ignora esses campos no `POST/PUT /api/admin/products` para não-prestadores; a mudança exige aprovação
2. **A solicitação nasce do salvamento** — não há mais botão "Solicitar publicação" no cabeçalho; cada edição registra a ação desejada
3. **Sempre comunicar o lojista após a publicação** — o cliente só vê mudanças após refresh
4. **Cliente sempre atualizar a página** — usar `Ctrl+F5` / `Cmd+Shift+R`
5. **Manter a branch `master` sincronizada** — toda alteração de catálogo entra via push no `master`
6. **Verificar o deploy no Render** — confirmar que o deploy terminou antes de avisar o lojista
7. **Serviço suspenso não recebe auto-deploy** — se o Render retornar `403 Service Suspended`, dessuspenda o serviço e dispare um deploy manual antes de testar
8. **GITHUB_TOKEN deve ter permissão `repo`** — necessário para o git push automático no `/api/regenerate`

---

## 8. Histórico de Atualizações

| Data | Versão | Alteração |
|------|--------|-----------|
| 2026-11-30 | 1.0 | Fluxo inicial documentado |
| 2026-11-30 | 1.1 | Remoção do `prebuild` do `package.json` adicionada |
| 2026-11-30 | 1.2 | Etapa crítica de commit/push documentada |
| 2026-12-01 | 1.3 | `process.env` no Render, preservação do catálogo no startup e script de testes corrigido |
| 2026-12-01 | 1.4 | Fluxo gerenciado: lojista solicita, prestador publica; toggle desabilitado no frontend; git push automático no backend |
| 2026-12-02 | 1.5 | Solicitação nasce do salvamento (sem botão no cabeçalho); toggle "Ativo na vitrine" na edição; `requested_action` (publish/activate/deactivate/update); popup de confirmação; aprovação aplica a ação |
