# Worker Cloudflare — operações administrativas no R2

Este Worker é a **única** camada com acesso às credenciais R2
(`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`). O frontend React **nunca** deve
ter acesso a elas.

## Endpoints

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/api/upload` | Valida admin, projeto, arquivo e grava a imagem no R2 |
| `DELETE` | `/api/delete` | Valida admin e caminho, e exclui uma imagem de projeto |

O upload usa `multipart/form-data` com os campos `projectId` e `file`.
O delete usa JSON `{ "objectKey": "projects/<uuid>/original/<uuid>.<ext>" }`.

## Autorização

- JWT do Supabase validado com JWKS público, algoritmo **ES256**, `issuer`,
  `audience` e expiração.
- Exige `app_metadata.role === "admin"` no JWT.
- Um JWT válido de usuário comum recebe **403**.
- Token ausente, inválido ou expirado recebe **401**.
- `app_metadata` é controlado pelo servidor; `user_metadata` não é usado.
- O Worker consulta o projeto no Supabase com o JWT do admin e a chave anon.
  A RLS decide se o projeto existe e se o admin pode acessá-lo.

## Validações de upload

- `projectId` precisa ser UUID e existir/estar acessível ao admin.
- Máximo de **15 MiB**.
- Tipos reais aceitos por magic bytes: **JPEG, PNG, WebP e AVIF**.
- O `Content-Type` e a extensão informados pelo cliente não são confiáveis.
- A chave final é gerada no Worker:
  `projects/<projectId>/original/<uuid>.<ext-canônica>`.
- SVG, HTML, GIF e conteúdo desconhecido são rejeitados com **415**.
- O arquivo passa pelo Worker; não há mais presigned PUT arbitrário.

## Validações de delete

- A `objectKey` precisa casar exatamente com
  `projects/<uuid>/original/<uuid>.(jpg|jpeg|png|webp|avif)`.
- `..`, barras extras, outros prefixos, query strings e extensões fora da
  allowlist são rejeitados com **400**.
- A exclusão não exige que o registro ainda exista no banco porque o fluxo
  atual remove o registro antes de limpar o R2. O escopo é limitado ao prefixo
  de imagens de projeto e exige admin.

## Secrets e variáveis

Configure como secrets no Cloudflare:

```bash
wrangler secret put R2_ACCOUNT_ID
wrangler secret put R2_ACCESS_KEY_ID
wrangler secret put R2_SECRET_ACCESS_KEY
wrangler secret put R2_BUCKET_NAME
wrangler secret put SUPABASE_ANON_KEY
```

`ALLOWED_ORIGINS` está em `wrangler.jsonc` e deve conter apenas as origens
legítimas, separadas por vírgula. `SUPABASE_ANON_KEY` é a chave pública do
projeto Supabase (a mesma de `VITE_SUPABASE_ANON_KEY`), usada somente para a
consulta REST com o JWT do administrador. **Não use `service_role` aqui.**

> `SUPABASE_JWT_SECRET` não é mais usado. A validação é feita via JWKS/ES256.

## Deploy

```bash
npm ci
npx wrangler deploy
```

O deploy do Worker e o deploy do frontend devem ser coordenados: o frontend
antigo envia JSON/presigned URL e não é compatível com o novo `/api/upload`
multipart. O site público não depende desse endpoint; apenas o upload
administrativo fica indisponível durante a janela de transição.

## Respostas de erro

As mensagens não incluem tokens, secrets, credenciais R2 ou detalhes internos.
Falhas de R2/Supabase retornam erro genérico (`502`/`503`); autorização retorna
`401`/`403`; validação retorna `400`/`413`/`415`.
