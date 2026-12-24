/**
 * Cloudflare Worker — operações administrativas no Cloudflare R2.
 *
 * Este Worker é o ÚNICO lugar onde vivem as credenciais R2
 * (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY). O frontend React NUNCA
 * deve ter acesso a elas.
 *
 * Endpoints:
 *   POST /api/upload   → valida admin + arquivo, envia a imagem ao R2
 *   DELETE /api/delete → valida admin + caminho, elimina objeto do R2
 *
 * Segurança:
 *   - Valida o JWT do Supabase com JWKS público (ES256), issuer e audience.
 *   - Exige `app_metadata.role = "admin"`; um JWT de usuário comum não basta.
 *   - O upload passa pelo Worker: tipo real (magic bytes), tamanho, projeto,
 *     extensão e object key são validados no servidor.
 *   - O delete só aceita caminhos no padrão de imagens de projeto.
 *   - CORS restrito às origens permitidas.
 *
 * Secrets/vars do Worker:
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME,
 *   SUPABASE_ANON_KEY, ALLOWED_ORIGINS.
 *
 * `SUPABASE_ANON_KEY` é usada apenas para consultar o projeto via REST com o
 * JWT do próprio administrador; RLS decide o acesso. Nunca use service_role
 * no frontend nem neste Worker.
 */

import { createRemoteJWKSet, jwtVerify } from 'jose'
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'

// ---------------------------------------------------------------------------
// Supabase Auth — JWKS pública (validação JWT ES256)
// O issuer/URL são constantes (não são secrets).
// ---------------------------------------------------------------------------
export const SUPABASE_BASE_URL = 'https://etmykncryrcjbcgiuoea.supabase.co'
export const SUPABASE_ISSUER = `${SUPABASE_BASE_URL}/auth/v1`
const SUPABASE_JWKS_URL = `${SUPABASE_ISSUER}/.well-known/jwks.json`

const supabaseJWKS = createRemoteJWKSet(new URL(SUPABASE_JWKS_URL))

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024 // 15 MiB
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 2 * 1024 * 1024
const MAX_FILENAME_LENGTH = 255

const UUID_PATTERN =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PROJECT_ID_RE = new RegExp(`^${UUID_PATTERN}$`, 'i')
const OBJECT_KEY_RE = new RegExp(
  `^projects/(${UUID_PATTERN})/original/(${UUID_PATTERN})\\.(jpe?g|png|webp|avif)$`,
  'i',
)

const IMAGE_TYPES = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
  webp: { mime: 'image/webp', ext: 'webp' },
  avif: { mime: 'image/avif', ext: 'avif' },
}

// ---------------------------------------------------------------------------
// CORS — espelha o Origin apenas se ele estiver na allowlist
// ---------------------------------------------------------------------------
export function isOriginAllowed(env, origin) {
  if (!origin) {
    return false
  }
  const raw = env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || ''
  const allowed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return allowed.includes(origin)
}

function buildCorsHeaders(env, origin) {
  const allowedOrigin = isOriginAllowed(env, origin) ? origin : ''
  const headers = {
    'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin
  }
  return headers
}

function json(body, status = 200, env, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...buildCorsHeaders(env, origin),
    },
  })
}

// ---------------------------------------------------------------------------
// JWT / autorização
// ---------------------------------------------------------------------------
export function getBearerToken(authorization) {
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return null
  }
  const token = authorization.slice(7).trim()
  return token || null
}

/**
 * Valida assinatura, expiração, issuer e audience.
 * A autorização administrativa é checada separadamente por `isAdminPayload`.
 */
export async function verifySupabaseSession(authorization, jwks = supabaseJWKS) {
  const token = getBearerToken(authorization)
  if (!token) {
    return null
  }

  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: SUPABASE_ISSUER,
      audience: 'authenticated',
      algorithms: ['ES256'],
    })

    if (
      !payload.sub ||
      payload.role !== 'authenticated' ||
      payload.is_anonymous === true
    ) {
      return null
    }

    return payload
  } catch {
    return null
  }
}

/**
 * A única fonte de autorização administrativa no Worker.
 * `app_metadata` é controlado pelo servidor; `user_metadata` não é usado.
 */
export function isAdminPayload(payload) {
  return payload?.app_metadata?.role === 'admin'
}

// ---------------------------------------------------------------------------
// Validação de entrada
// ---------------------------------------------------------------------------
export function isValidProjectId(value) {
  return typeof value === 'string' && PROJECT_ID_RE.test(value)
}

export function detectImageType(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    return null
  }

  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return IMAGE_TYPES.jpeg
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return IMAGE_TYPES.png
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return IMAGE_TYPES.webp
  }

  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
    if (brand === 'avif' || brand === 'avis') {
      return IMAGE_TYPES.avif
    }
  }

  return null
}

export function isValidFilename(filename) {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename.length > MAX_FILENAME_LENGTH
  ) {
    return false
  }

  for (let index = 0; index < filename.length; index += 1) {
    const code = filename.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return false
    }
  }

  return true
}

/**
 * Valida os dados que realmente importam para o armazenamento.
 * O nome/extensão informados pelo cliente NÃO definem a chave final.
 */
export function validateUploadParts(projectId, filename, bytes) {
  if (!isValidProjectId(projectId)) {
    return { ok: false, status: 400, error: 'projectId inválido.' }
  }

  if (!isValidFilename(filename)) {
    return { ok: false, status: 400, error: 'Nome de arquivo inválido.' }
  }

  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { ok: false, status: 400, error: 'Arquivo vazio ou inválido.' }
  }

  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'Arquivo excede o limite de 15 MiB.' }
  }

  const image = detectImageType(bytes)
  if (!image) {
    return {
      ok: false,
      status: 415,
      error: 'Formato não suportado. Envie JPEG, PNG, WebP ou AVIF.',
    }
  }

  return { ok: true, image }
}

export function buildObjectKey(projectId, ext, uuid = crypto.randomUUID()) {
  return `projects/${projectId}/original/${uuid}.${ext}`
}

/**
 * Retorna os dados do caminho se ele estiver estritamente no formato de
 * imagem de projeto. Não aceita prefixos alternativos, `..`, barras extras,
 * extensões fora da allowlist ou segmentos arbitrários.
 */
export function parseProjectObjectKey(objectKey) {
  if (typeof objectKey !== 'string') {
    return null
  }
  const match = OBJECT_KEY_RE.exec(objectKey)
  if (!match) {
    return null
  }
  return { projectId: match[1], objectKey }
}

// ---------------------------------------------------------------------------
// R2
// ---------------------------------------------------------------------------
function createR2Client(env) {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  })
}

async function verifyProjectExists(projectId, token, env) {
  if (!env.SUPABASE_ANON_KEY) {
    return { ok: false, status: 503 }
  }

  const url = new URL(`${SUPABASE_BASE_URL}/rest/v1/projects`)
  url.searchParams.set('id', `eq.${projectId}`)
  url.searchParams.set('select', 'id')

  let response
  try {
    response = await fetch(url, {
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    })
  } catch {
    return { ok: false, status: 502 }
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, status: 403 }
  }
  if (!response.ok) {
    return { ok: false, status: 502 }
  }

  const rows = await response.json().catch(() => null)
  if (!Array.isArray(rows)) {
    return { ok: false, status: 502 }
  }

  if (rows.length !== 1) {
    return { ok: false, status: 404 }
  }

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------
async function authenticateAdmin(request, env, origin) {
  const authorization = request.headers.get('Authorization')
  const token = getBearerToken(authorization)
  const payload = await verifySupabaseSession(authorization)

  if (!token || !payload) {
    return { response: json({ error: 'Não autorizado.' }, 401, env, origin) }
  }

  if (!isAdminPayload(payload)) {
    return { response: json({ error: 'Acesso restrito a administradores.' }, 403, env, origin) }
  }

  return { token, payload }
}

async function handleUpload(request, env) {
  const origin = request.headers.get('Origin')
  const auth = await authenticateAdmin(request, env, origin)
  if (auth.response) {
    return auth.response
  }

  const contentType = request.headers.get('Content-Type') || ''
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    return json({ error: 'Envie o arquivo como multipart/form-data.' }, 415, env, origin)
  }

  const contentLength = Number(request.headers.get('Content-Length') || '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BYTES) {
    return json({ error: 'Arquivo excede o limite de 15 MiB.' }, 413, env, origin)
  }

  let form
  try {
    form = await request.formData()
  } catch {
    return json({ error: 'Formulário inválido.' }, 400, env, origin)
  }

  const projectId = form.get('projectId')
  const file = form.get('file')

  if (typeof projectId !== 'string' || !file || typeof file === 'string') {
    return json({ error: 'Campos obrigatórios: projectId e file.' }, 400, env, origin)
  }

  if (typeof file.arrayBuffer !== 'function') {
    return json({ error: 'Arquivo inválido.' }, 400, env, origin)
  }

  if (typeof file.size === 'number' && file.size > MAX_UPLOAD_BYTES) {
    return json({ error: 'Arquivo excede o limite de 15 MiB.' }, 413, env, origin)
  }

  const filename = typeof file.name === 'string' ? file.name : ''
  let bytes
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return json({ error: 'Não foi possível ler o arquivo.' }, 400, env, origin)
  }

  const validation = validateUploadParts(projectId, filename, bytes)
  if (!validation.ok) {
    return json({ error: validation.error }, validation.status, env, origin)
  }

  const project = await verifyProjectExists(projectId, auth.token, env)
  if (!project.ok) {
    if (project.status === 404) {
      return json({ error: 'Projeto não encontrado.' }, 404, env, origin)
    }
    if (project.status === 403) {
      return json({ error: 'Sem permissão para este projeto.' }, 403, env, origin)
    }
    return json({ error: 'Não foi possível validar o projeto.' }, project.status, env, origin)
  }

  const objectKey = buildObjectKey(projectId, validation.image.ext)

  try {
    const s3Client = createR2Client(env)
    await s3Client.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET_NAME,
        Key: objectKey,
        Body: bytes,
        ContentType: validation.image.mime,
        ContentLength: bytes.byteLength,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    )
  } catch (error) {
    console.error('R2 upload failed:', error instanceof Error ? error.name : 'unknown')
    return json({ error: 'Falha ao armazenar a imagem.' }, 502, env, origin)
  }

  return json({ objectKey }, 201, env, origin)
}

async function handleDelete(request, env) {
  const origin = request.headers.get('Origin')
  const auth = await authenticateAdmin(request, env, origin)
  if (auth.response) {
    return auth.response
  }

  let body
  try {
    body = await request.json()
  } catch {
    return json({ error: 'JSON inválido.' }, 400, env, origin)
  }

  const objectKey = body?.objectKey
  const parsed = parseProjectObjectKey(objectKey)
  if (!parsed) {
    return json({ error: 'objectKey inválido.' }, 400, env, origin)
  }

  try {
    const s3Client = createR2Client(env)
    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: env.R2_BUCKET_NAME,
        Key: parsed.objectKey,
      }),
    )
  } catch (error) {
    console.error('R2 delete failed:', error instanceof Error ? error.name : 'unknown')
    return json({ error: 'Falha ao excluir a imagem.' }, 502, env, origin)
  }

  return json({ ok: true }, 200, env, origin)
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin')

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(env, origin),
      })
    }

    const url = new URL(request.url)

    if (request.method === 'POST' && url.pathname === '/api/upload') {
      return handleUpload(request, env)
    }

    if (request.method === 'DELETE' && url.pathname === '/api/delete') {
      return handleDelete(request, env)
    }

    return json({ error: 'Not found' }, 404, env, origin)
  },
}
