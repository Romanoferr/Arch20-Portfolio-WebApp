# Segurança administrativa — operação e implantação

Este documento descreve a autorização administrativa do portfólio. Ele deve
ser lido antes de aplicar a migration `0005_security_admin_authorization.sql`
ou de publicar o Worker/frontend novos.

## 1. Modelo adotado

A fonte de verdade é o claim **`app_metadata.role`** do JWT do Supabase:

```json
{
  "app_metadata": {
    "role": "admin"
  }
}
```

- `app_metadata` é controlado pelo servidor. O usuário não consegue alterá-lo
  por signup, update de perfil ou API pública.
- `user_metadata` **não** é usado para autorização.
- O Postgres valida via `public.is_admin()`, que lê `auth.jwt()`.
- O Worker valida o mesmo claim depois de verificar assinatura, expiração,
  issuer e audience do JWT.
- Não foi criada tabela de administradores nem backend novo.
- Não existe fallback para “qualquer usuário autenticado”.

Motivo da escolha: é o mecanismo mais simples que funciona tanto na API
PostgREST/RLS quanto no Worker, sem replicar a lista de admins e sem exigir
consulta ao banco em cada policy.

## 2. Permissões efetivas

### Antes da correção

| Ator | Projetos/imagens | Storage | Analytics | Worker |
|---|---|---|---|---|
| `anon` | lia tudo, inclusive rascunhos | lia o bucket | sem acesso direto | sem JWT |
| `authenticated` comum | lia, criava, editava e excluía tudo | escrevia/excluía no bucket | lia tudo e executava RPCs | upload/delete com qualquer JWT |
| admin | não havia papel admin | não havia papel admin | não havia papel admin | não havia papel admin |

### Depois da correção

| Ator | Projetos/imagens | Storage | Analytics | Worker |
|---|---|---|---|---|
| `anon` | lê somente projetos publicados e suas imagens | lê o bucket público | sem acesso | sem JWT |
| `authenticated` comum | lê somente publicados; escrita negada por RLS | escrita negada | leitura/RPC negados | `403` |
| admin autorizado | lê tudo e escreve | escreve no prefixo `projects/` | lê e executa RPCs | upload/delete autorizado |
| `service_role` | acesso de serviço | acesso de serviço | escrita de analytics | não usado |

## 3. Pré-requisitos externos (Supabase)

### 3.1. Desativar cadastro público

No Supabase Dashboard:

1. **Authentication > Providers > Email**.
2. Desative **Allow new users to sign up**.
3. Mantenha o login por e-mail/senha e a recuperação de acesso dos admins.
4. Se houver outros provedores habilitados, revise-os também.

Não é possível desabilitar essa configuração apenas pelo repositório; ela é
uma configuração efetiva do projeto Supabase. Se o painel não for acessível,
não considere o cadastro desabilitado.

### 3.2. Definir o(s) administrador(es)

Isso deve ser feito **antes** de aplicar a migration, para não bloquear o
painel. No Dashboard:

1. **Authentication > Users**.
2. Abra a conta administrativa legítima.
3. Em **App Metadata**, adicione:

```json
{ "role": "admin" }
```

Alternativa via SQL Editor, com `service_role`/owner e um UID real:

```sql
update auth.users
set raw_app_meta_data =
  coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'admin')
where id = '<UID_DO_ADMIN>';
```

Nunca use `user_metadata` para isso e nunca exponha a service role no frontend.

Depois da alteração, o administrador deve **sair e entrar novamente** para
receber um JWT atualizado. Sem isso, o token antigo continua sem o claim e a
RLS/Worker negarão as operações.

### 3.3. Worker

Configure o secret adicional no Cloudflare:

```bash
cd worker
npx wrangler secret put SUPABASE_ANON_KEY
```

Use a chave pública/anon do mesmo projeto Supabase. Ela serve apenas para
consultar `projects` com o JWT do administrador; a RLS continua decidindo o
acesso. Não configure `service_role` no Worker.

Os demais secrets permanecem:

```text
R2_ACCOUNT_ID
R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY
R2_BUCKET_NAME
ALLOWED_ORIGINS
```

As credenciais R2 devem ser limitadas ao bucket de imagens necessário. Se o
token atual tiver permissão ampla na conta, reduza o escopo no Cloudflare.

## 4. Ordem de implantação

O site público não depende do upload administrativo; há uma janela em que o
upload antigo deixa de funcionar até o frontend novo ser publicado.

1. **Definir `app_metadata.role = "admin"`** para os admins legítimos.
2. **Desativar signup público** no Supabase.
3. **Publicar o Worker novo** (`worker/`) e configurar `SUPABASE_ANON_KEY`.
4. **Aplicar a migration 0005** em ambiente de teste/homologação e executar a
   matriz de verificação.
5. **Publicar o frontend novo** (upload multipart e checagem de `isAdmin`).
6. Repetir a migration em produção e validar login/upload/delete e o site
   público.

Se a migration for aplicada antes do Worker novo, o Worker antigo ainda aceita
qualquer JWT para gerar URLs; feche essa janela o quanto antes. Se o Worker
novo for publicado antes do frontend novo, uploads do admin falham até o
frontend ser atualizado; o site público continua normal.

## 5. Migration 0005

Arquivo: `supabase/migrations/0005_security_admin_authorization.sql`.

Ela:

- cria `public.is_admin()` e `public.assert_admin()`;
- remove as policies antigas de `projects`, `project_images` e Storage;
- cria leitura pública apenas para projetos publicados;
- exige admin em `INSERT`, `UPDATE` e `DELETE`;
- limita escrita no Storage ao bucket `project-images` e ao prefixo
  `projects/`;
- exige admin para ler analytics e executar as RPCs do dashboard;
- adiciona guarda explícita nas RPCs `SECURITY DEFINER`;
- usa `search_path = ''` nas funções privilegiadas;
- restringe `EXECUTE` das RPCs de escrita (`upsert`/`rollup`) a
  `service_role`;
- revoga privilégios de tabela desnecessários de `anon`/`authenticated` como
  defesa em profundidade.

Ela **não** altera schema de projetos/imagens nem o layout.

## 6. Verificação

### 6.1. Automatizada, executada neste repositório

```bash
npm test
npx tsc -b
npm run lint
npm run build
```

Os testes do Worker cobrem:

- JWT válido de admin e de usuário comum;
- token ausente, inválido, expirado, issuer/audience errados e anônimo;
- magic bytes de JPEG/PNG/WebP/AVIF;
- rejeição de SVG/HTML/conteúdo desconhecido;
- limite de 15 MiB;
- UUID de projeto, nome de arquivo e token;
- chave de objeto canônica;
- rejeição de traversal, prefixo alternativo, extensão inválida e query string.

### 6.2. Integração Supabase (exige projeto de teste)

Não foi executada neste ambiente porque não há credenciais de teste nem
ambiente Supabase isolado. Execute com duas contas de teste e uma conta admin:

| Cenário | Resultado esperado |
|---|---|
| `anon` lê projeto publicado | permitido |
| `anon` lê projeto em rascunho | 0 linhas |
| usuário comum cria/edita/exclui projeto | negado por RLS |
| usuário comum envia/exclui imagem | negado |
| usuário comum chama RPC de analytics | erro `42501` |
| admin cria/edita/exclui projeto | permitido |
| admin envia imagem válida | permitido |
| admin tenta excluir objeto fora do padrão | negado |
| Worker sem JWT / JWT inválido / expirado | `401` |
| Worker com JWT comum | `403` |
| Worker com arquivo inválido/grande | `415`/`413` |

Para testar rascunho, crie um projeto temporário com `published = false` no
ambiente de teste e remova-o depois. Nunca use dados de produção.

## 7. Rollback

### Worker/frontend

- Worker: `npx wrangler rollback` ou redeploy do commit anterior.
- Frontend: reverta o commit e publique novamente.

Um rollback do Worker para a versão antiga **reabre** a vulnerabilidade de
presigned URL/qualquer JWT. Use apenas em emergência e com a migration/RLS
ainda protegendo o banco; corrija a causa e republique o Worker seguro.

### Banco

Não há rollback automático seguro. A migration é transacional, mas reverter as
policies para as versões de `0001`/`0002` reabre a escrita para qualquer
`authenticated`. Prefira corrigir adiante. Em emergência, restaure as policies
antigas somente em ambiente controlado, ciente de que o P0 volta, e mantenha
signup desabilitado.

## 8. Riscos residuais

- O cadastro público só está fechado se a configuração do Supabase for
  alterada; o repositório não controla isso.
- Se nenhum admin receber `app_metadata.role = "admin"`, o painel fica
  bloqueado. Isso é intencional.
- O upload agora passa pelo Worker; há custo/latência de banda adicional em
  comparação ao PUT direto. O limite de 15 MiB reduz abuso.
- A exclusão não consulta o registro no banco porque o fluxo remove o registro
  antes de limpar o R2; a proteção é o admin + caminho estrito.
- As credenciais R2 continuam sendo um segredo crítico; qualquer vazamento
  exige rotação imediata.
- A matriz de RLS não foi executada contra um Supabase de teste neste
  ambiente.
