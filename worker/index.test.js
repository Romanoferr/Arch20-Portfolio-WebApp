import { beforeAll, describe, expect, it } from 'vitest'
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
} from 'jose'
import {
  MAX_UPLOAD_BYTES,
  SUPABASE_ISSUER,
  buildObjectKey,
  detectImageType,
  getBearerToken,
  isAdminPayload,
  isOriginAllowed,
  isValidFilename,
  isValidProjectId,
  parseProjectObjectKey,
  validateUploadParts,
  verifySupabaseSession,
} from './index.js'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const IMAGE_ID = '22222222-2222-4222-8222-222222222222'

let jwks
let privateKey

beforeAll(async () => {
  const keyPair = await generateKeyPair('ES256')
  privateKey = keyPair.privateKey
  const publicJwk = await exportJWK(keyPair.publicKey)
  publicJwk.kid = 'test-key'
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  jwks = createLocalJWKSet({ keys: [publicJwk] })
})

async function makeToken({
  appMetadata = {},
  audience = 'authenticated',
  expiresIn = '5m',
  issuer = SUPABASE_ISSUER,
  role = 'authenticated',
  subject = 'user-id',
} = {}) {
  const now = Math.floor(Date.now() / 1000)
  const token = new SignJWT({ role, app_metadata: appMetadata })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt(now)

  if (expiresIn === 'past') {
    token.setIssuedAt(now - 120).setExpirationTime(now - 60)
  } else {
    token.setExpirationTime(expiresIn)
  }

  return token.sign(privateKey)
}

function jpegBytes() {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])
}

function pngBytes() {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}

function webpBytes() {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ])
}

function avifBytes() {
  return Uint8Array.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
  ])
}

describe('JWT do Worker', () => {
  it('aceita token ES256 válido e identifica admin', async () => {
    const payload = await verifySupabaseSession(
      `Bearer ${await makeToken({ appMetadata: { role: 'admin' } })}`,
      jwks,
    )

    expect(payload?.sub).toBe('user-id')
    expect(isAdminPayload(payload)).toBe(true)
  })

  it('não considera admin um usuário autenticado comum', async () => {
    const payload = await verifySupabaseSession(
      `Bearer ${await makeToken({ appMetadata: { role: 'user' } })}`,
      jwks,
    )

    expect(payload).not.toBeNull()
    expect(isAdminPayload(payload)).toBe(false)
    expect(isAdminPayload({ role: 'authenticated' })).toBe(false)
    expect(isAdminPayload({ app_metadata: { role: 'authenticated' } })).toBe(false)
  })

  it('rejeita token ausente, inválido, expirado ou com audience/issuer errados', async () => {
    expect(await verifySupabaseSession(null, jwks)).toBeNull()
    expect(await verifySupabaseSession('Bearer token-invalido', jwks)).toBeNull()
    expect(
      await verifySupabaseSession(`Bearer ${await makeToken({ expiresIn: 'past' })}`, jwks),
    ).toBeNull()
    expect(
      await verifySupabaseSession(
        `Bearer ${await makeToken({ audience: 'outra-audience' })}`,
        jwks,
      ),
    ).toBeNull()
    expect(
      await verifySupabaseSession(
        `Bearer ${await makeToken({ issuer: 'https://example.com/auth/v1' })}`,
        jwks,
      ),
    ).toBeNull()
  })

  it('rejeita token anônimo mesmo com role authenticated', async () => {
    const token = await new SignJWT({
      role: 'authenticated',
      is_anonymous: true,
      app_metadata: { role: 'admin' },
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setIssuer(SUPABASE_ISSUER)
      .setAudience('authenticated')
      .setSubject('anonymous-user')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey)

    expect(await verifySupabaseSession(`Bearer ${token}`, jwks)).toBeNull()
  })
})

describe('validação de upload', () => {
  it('detecta formatos de imagem permitidos pelos magic bytes', () => {
    expect(detectImageType(jpegBytes())).toEqual({ mime: 'image/jpeg', ext: 'jpg' })
    expect(detectImageType(pngBytes())).toEqual({ mime: 'image/png', ext: 'png' })
    expect(detectImageType(webpBytes())).toEqual({ mime: 'image/webp', ext: 'webp' })
    expect(detectImageType(avifBytes())).toEqual({ mime: 'image/avif', ext: 'avif' })
  })

  it('rejeita SVG, HTML e conteúdo desconhecido', () => {
    const encoder = new TextEncoder()
    expect(detectImageType(encoder.encode('<svg></svg>'))).toBeNull()
    expect(detectImageType(encoder.encode('<html></html>'))).toBeNull()
    expect(detectImageType(new Uint8Array())).toBeNull()
  })

  it('aceita upload válido e ignora a extensão declarada pelo cliente', () => {
    const result = validateUploadParts(PROJECT_ID, 'foto.exe', pngBytes())
    expect(result.ok).toBe(true)
    expect(result.image).toEqual({ mime: 'image/png', ext: 'png' })
    expect(validateUploadParts(PROJECT_ID, 'foto.jpg', jpegBytes()).ok).toBe(true)
  })

  it('rejeita projeto, nome, conteúdo e tamanho inválidos', () => {
    expect(validateUploadParts('../../outro', 'foto.jpg', jpegBytes()).status).toBe(400)
    expect(validateUploadParts(PROJECT_ID, '', jpegBytes()).status).toBe(400)
    expect(validateUploadParts(PROJECT_ID, 'foto\u0000.jpg', jpegBytes()).status).toBe(400)
    expect(validateUploadParts(PROJECT_ID, 'foto.jpg', new Uint8Array()).status).toBe(400)
    expect(validateUploadParts(PROJECT_ID, 'foto.svg', new TextEncoder().encode('<svg/>')).status).toBe(415)
    expect(
      validateUploadParts(PROJECT_ID, 'foto.jpg', new Uint8Array(MAX_UPLOAD_BYTES + 1))
        .status,
    ).toBe(413)
  })

  it('gera chave canônica e valida caminhos de exclusão', () => {
    const key = buildObjectKey(PROJECT_ID, 'jpg', IMAGE_ID)
    expect(key).toBe(`projects/${PROJECT_ID}/original/${IMAGE_ID}.jpg`)
    expect(parseProjectObjectKey(key)).toEqual({ projectId: PROJECT_ID, objectKey: key })
    expect(parseProjectObjectKey(`projects/${PROJECT_ID}/original/${IMAGE_ID}.JPG`)).not.toBeNull()

    expect(parseProjectObjectKey('heroes/Cena_01_v.png')).toBeNull()
    expect(parseProjectObjectKey(`projects/${PROJECT_ID}/../${IMAGE_ID}.jpg`)).toBeNull()
    expect(parseProjectObjectKey(`projects/${PROJECT_ID}/original/${IMAGE_ID}.svg`)).toBeNull()
    expect(parseProjectObjectKey(`projects/${PROJECT_ID}/original/${IMAGE_ID}.jpg?x=1`)).toBeNull()
    expect(parseProjectObjectKey(`projects/${PROJECT_ID}/original/${IMAGE_ID}/x.jpg`)).toBeNull()
  })

  it('valida identificador, nome e token', () => {
    expect(isValidProjectId(PROJECT_ID)).toBe(true)
    expect(isValidProjectId('not-a-uuid')).toBe(false)
    expect(isValidFilename('foto.jpg')).toBe(true)
    expect(isValidFilename('foto\n.jpg')).toBe(false)
    expect(getBearerToken('Bearer abc')).toBe('abc')
    expect(getBearerToken('Basic abc')).toBeNull()
    expect(getBearerToken('Bearer ')).toBeNull()
    expect(isOriginAllowed({ ALLOWED_ORIGINS: 'https://a.com, http://localhost:5173' }, 'https://a.com')).toBe(true)
    expect(isOriginAllowed({ ALLOWED_ORIGINS: 'https://a.com' }, 'https://b.com')).toBe(false)
  })
})
