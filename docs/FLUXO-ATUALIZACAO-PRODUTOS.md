# Fluxo de Atualização Manual de Produtos

Este documento descreve o fluxo passo a passo para atualizar produtos no catálogo centralizado, garantindo que alterações no Supabase reflitam no cliente final após deploy no Render.

---

## 1. Visão Geral

O catálogo do cliente é gerado a partir do Supabase via `generator.cjs` e salvo em `catalog-public.json`. Este arquivo é **embutido no bundle do Vite** durante o `vite build` e servido ao cliente estaticamente.

O fluxo envolve:

1. Lojista cadastra/edita produtos no painel → dados vão para o Supabase
2. Lojista clica em **🚀 Publicar** → dispara `POST /api/regenerate` no servidor Render
3. O novo `catalog-public.json` é gerado com os produtos atualizados
4. O lojista deve **commitar e fazer push** do `catalog-public.json` atualizado para o GitHub
5. O Render faz **auto-deploy** e incorpora o novo JSON no bundle do cliente
6. O cliente acessa o app e **atualiza a página** para ver os produtos novos

> **Importante:** o `prebuild` (`node generator.cjs`) foi removido do `package.json` para evitar erro de "Supabase indisponível" durante o build no Render. Por isso, a etapa de commit/push do `catalog-public.json` é **obrigatória**.

---

## 2. Fluxo Passo a Passo

### Passo 1: Lojista cadastra/edita produto no painel

1. Acessar: `https://<url-do-deploy>/entrar`
2. Credenciais:
   - `LOJISTA_USER=lojista@demo`
   - `LOJISTA_PASS=Demo@123`
3. Ações:
   - Cadastrar novo produto com `price > 0`, `status = active`, `visible_to_client = true`
   - Preencher `highlights` e `tags` (obrigatórios para produtos ativos + visíveis)
   - Clicar em **🚀 Publicar**

### Passo 2: Endpoint `/api/regenerate` gera novo `catalog-public.json`

1. O lojista clica em **🚀 Publicar** no painel
2. Dispara `POST /api/regenerate` no servidor Render
3. O endpoint roda o `generator.cjs` que:
   - Conecta no Supabase usando `SUPABASE_SERVICE_ROLE_KEY`
   - Gera o novo `catalog-public.json` com todos os produtos ativos + visíveis
   - Salva no diretório do servidor
4. **Nota:** como o `prebuild` foi removido do `package.json`, o gerador **não roda durante o build**. Ele roda via endpoint `/api/regenerate` e também na inicialização do servidor para gerar os artefatos em `generated/` — nesse caso, **preserva** o `catalog-public.json` já publicado (`ee04544`).

### Passo 3: Commit e push do `catalog-public.json` atualizado

**Esta é a etapa crítica** (devido à remoção do `prebuild` do build do Render):

```bash
git add catalog-public.json
git commit -m "feat: atualizar catálogo com produtos novos"
git push origin master
```

**Por que isso é necessário:**

- O Render usa `autoDeploy: true` a partir do `master`
- O `catalog-public.json` deve estar no repositório para o `vite build` incorporar ao bundle do cliente
- Sem o push, o cliente continua com a versão antiga do catálogo

### Passo 4: Render auto-deploy

1. O GitHub detecta o push na branch `master`
2. O Render inicia o deploy automático (~30-40s)
3. O deploy roda `npm ci && npm run build` (sem `prebuild`)
4. O `vite build` incorpora o novo `catalog-public.json` no `main.js`
5. O deploy fica disponível em: `https://catalogo-centralizado.onrender.com`

### Passo 5: Cliente atualiza a página

**Obrigatório:** fazer refresh completo para ver os novos produtos:

- **Windows:** `Ctrl + F5` ou abrir em nova aba
- **Mac:** `Cmd + Shift + R` ou abrir em nova aba
- **Opcional:** limpar cache do navegador (`chrome://settings/clearBrowserData`)
- **Garantido:** acessar em janela anônima/incógnito

---

## 3. Diagrama de Fluxo

```mermaid
flowchart TD
    A[Lojista cadastra produto no painel] -->|Dados para Supabase| B[Supabase]
    B -->|Produto criado/atualizado| C[Lojista clica em 🚀 Publicar]
    C -->|POST /api/regenerate| D[generator.cjs roda no servidor]
    D -->|Gera novo catalog-public.json| E[catalog-public.json no servidor]
    E -->|git add/commit/push| F[GitHub master]
    F -->|autoDeploy no Render| G[Render deploy]
    G -->|vite build incorpora JSON| H[main.js com novo catálogo]
    H -->|Cliente atualiza página| I[Cliente vê produtos novos ✅]
```

---

## 4. Checklist de Verificação Pós-Deploy

Após o lojista realizar o fluxo completo, verifique:

- [ ] Deploy concluído no Render (status: "Deployed successfully")
- [ ] `main.js` tem hash diferente (indicando novo build)
- [ ] Cliente acessou a URL em nova aba + `Ctrl+F5` / `Cmd+Shift+R`
- [ ] Produtos novos aparecem na lista do cliente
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
| `POST /api/regenerate` | Regenera o catálogo (requer autenticação `requireAuth`) |
| `GET /health` | Health check do serviço |

---

## 6. Documentação de Suporte

### Variáveis de ambiente no Render

| Variável | Valor | Build time? | Observação |
|----------|-------|-------------|------------|
| `SUPABASE_URL` | `https://mqnkesjkcohqcfjrgjxz.supabase.co` | ❌ Não (disponível via `process.env`) | Usada pelo gerador e pelo servidor no runtime |
| `SUPABASE_SERVICE_ROLE_KEY` | `sb_secret_...` | ❌ Não (disponível via `process.env`) | Usada pelo gerador e pelo servidor no runtime |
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

---

## 7. Boas Práticas

1. **Sempre fazer `git push` após publicar** — o catálogo não é refletido automaticamente apenas pelo clique em "Publicar"
2. **Cliente sempre atualizar a página** — usar `Ctrl+F5` / `Cmd+Shift+R`
3. **Manter a branch `master` sincronizada** — toda alteração de catálogo entra via push no `master`
4. **Verificar o deploy no Render** — confirmar que o deploy terminou antes de testar no cliente
5. **Limpar cache se necessário** — se os produtos não aparecerem, usar modo anônimo/incógnito
6. **Serviço suspenso não recebe auto-deploy** — se o Render retornar `403 Service Suspended`, dessuspenda o serviço e dispare um deploy manual antes de testar

---

## 8. Histórico de Atualizações

| Data | Versão | Alteração |
|------|--------|-----------|
| 2026-11-30 | 1.0 | Fluxo inicial documentado |
| 2026-11-30 | 1.1 | Remoção do `prebuild` do `package.json` adicionada |
| 2026-11-30 | 1.2 | Etapa crítica de commit/push documentada |
| 2026-12-01 | 1.3 | `process.env` no Render, preservação do catálogo no startup e script de testes corrigido |
