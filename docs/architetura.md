# Arquitetura de Armazenamento de Imagens

> **Status:** em migração do Supabase Storage → Cloudflare R2
> **Última atualização:** 2026-08-24

## Visão geral

O projeto mantém o **Supabase** para banco de dados (PostgreSQL), autenticação
do módulo admin e metadata dos projetos/imagens. O **armazenamento e a entrega
das imagens** passam a ser feitos pelo **Cloudflare R2**, eliminando o egress
e os limites de storage do plano gratuito do Supabase.

```
React/Vite
    │
    ├── Supabase
    │      ├── PostgreSQL (projects, project_images)
    │      └── Authentication (Admin admin)
    │
    ├── Cloudflare Worker (capa segura)
    │      ├── POST /api/upload   → valida admin/arquivo e grava no R2
    │      └── DELETE /api/delete → valida admin/caminho e remove do R2
    │
    └── Cloudflare R2 (bucket público)
           └── projects/{projectId}/original/{uuid}.{ext}
           └── heroes/*
```

## Responsabilidades

| Componente | Responsável por |
|---|---|
| Supabase PostgreSQL | `projects`, `project_images` (metadata), RLS |
| Supabase Auth | Sessão + `app_metadata.role = "admin"` |
| Cloudflare Worker | Validação de admin + tipo/tamanho/caminho (upload/delete) |
| Cloudflare R2 | Armazenamento e entrega dos binários das imagens |

## Camada de abstração de URLs

Todo acesso a URLs de imagem passa por um único módulo:

- `src/lib/r2/config.ts` → define `VITE_IMG_BASE_URL` (entrega otimizada) e a
  função `getImageUrl(objectKey, preset)`.
- `src/lib/r2/presets.ts` → whitelist de presets (thumbnail/mobile/tablet/
  gallery/hero/full/social).
- `src/lib/r2/index.ts` → serviço de upload/delete via Worker + re-export de
  `getImageUrl` e presets.
- `src/utils/imageUrl.ts` → helpers de `srcset`/`sizes` responsivos
  (`buildSrcSet`, `imageUrl`, `GALLERY_PRESETS`, `FULL_WIDTH_PRESETS`).

Os componentes do frontend **nunca** montam URLs do R2 manualmente. Eles usam
`getImageUrl(objectKey, preset)` (ou `imageUrl`/`buildSrcSet`). Isso permite
trocar de provedor (R2 → outro CDN) sem alterar dezenas de componentes.

## Entrega otimizada de imagens (Image Delivery Worker)

```
React → getImageUrl(objectKey, preset)
  → https://img.brunacamara-arq.com.br/<objectKey>?preset=<preset>
    → portfolio-image-delivery (Worker)
      → Cloudflare Image Transformations (cf.image)
        → https://images.brunacamara-arq.com.br/<objectKey> (custom domain R2)
          → R2 bucket (originais)
```

- Os **originais** no R2 nunca são modificados.
- O Worker valida o `objectKey` (regex) e o `preset` (whitelist fechada).
- `format: auto` (AVIF/WebP) e `fit: scale-down` (não amplia).
- Variantes transformadas são cacheadas na edge por combinação.

## Fluxo de upload (Admin)

```mermaid
sequenceDiagram
  participant A as Admin (frontend)
  participant W as Cloudflare Worker
  participant R2 as Cloudflare R2
  participant S as Supabase

  A->>W: POST /api/upload (multipart: projectId, file)
  Note over W: valida JWT admin, projeto, magic bytes e tamanho
  W->>R2: PutObject (chave gerada no servidor)
  R2-->>W: 201/200
  W-->>A: { objectKey }
  A->>S: INSERT project_images (storage_path = objectKey)
  S-->>A: registro criado
```

> Se o upload ao R2 falhar ao NÃO criar o registro no banco (sem órfãos).
> O registro só é criado após o upload confirmado.

## Fluxo de delete

```
Admin → DELETE /api/delete { objectKey } (JWT)
  → Supabase remove o registro em project_images
  → Worker valida admin e caminho projects/<uuid>/original/...
  → Worker remove objeto do R2 (best effort)
```

## Fluxo de leitura (público)

```
React → getImageUrl(objectKey, preset)
  → https://img.brunacamara-arq.com.br/<objectKey>?preset=<preset>
  → Image Delivery Worker → Cloudflare Image Transformations → R2
```

## Bucket e convenção de objetos

- Bucket: público (ex.: `arch20-portfolio-images`)
- Estrutura:
  - `projects/{projectId}/original/{uuid}.{ext}` — imagens dos projetos
  - `heroes/*` — imagens de página hero

> O banco armazena apenas a `storage_path` (object key relativa), nunca a URL
> completa. Isso mantém o schema independente do provedor.