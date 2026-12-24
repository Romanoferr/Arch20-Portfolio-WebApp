/**
 * Serviço de acesso ao Cloudflare R2 via Worker.
 *
 * As operações administrativas (upload/delete) são delegadas ao
 * Cloudflare Worker, que detém as credenciais R2 e valida a sessão
 * Supabase. O frontend nunca lida diretamente com chaves R2.
 */

import { supabase } from '@/lib/supabase/client'
import { r2DeleteEndpoint, r2UploadEndpoint, getImageUrl } from './config'

export interface R2UploadResult {
  objectKey: string
  publicUrl: string
}

/**
 * Obtém a sessão atual do Supabase para envio no header Authorization.
 */
async function getAccessToken(): Promise<string | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  return session?.access_token ?? null
}

/**
 * Envia o arquivo ao Worker, que valida autorização administrativa, projeto,
 * tipo real, tamanho e caminho antes de gravar no R2.
 *
 * O arquivo NÃO é enviado diretamente pelo cliente ao R2: a validação de
 * conteúdo e a assinatura precisam acontecer no servidor.
 */
export async function requestR2Upload(
  projectId: string,
  file: File,
): Promise<R2UploadResult> {
  if (!r2UploadEndpoint) {
    throw new Error('Endpoint de upload R2 não configurado (VITE_R2_UPLOAD_ENDPOINT).')
  }

  const token = await getAccessToken()
  if (!token) {
    throw new Error('Sessão expirada. Faça login novamente.')
  }

  const formData = new FormData()
  formData.append('projectId', projectId)
  formData.append('file', file)

  const response = await fetch(r2UploadEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  })

  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(err.error || `Falha ao enviar imagem (${response.status}).`)
  }

  const data = (await response.json()) as { objectKey?: string }
  if (!data.objectKey) {
    throw new Error('Resposta inválida do Worker de upload.')
  }

  return {
    objectKey: data.objectKey,
    publicUrl: getImageUrl(data.objectKey),
  }
}

/**
 * Remove um objeto do R2 via Worker (valida autenticação server-side).
 */
export async function deleteR2Object(objectKey: string): Promise<void> {
  if (!r2DeleteEndpoint) {
    throw new Error('Endpoint de delete R2 não configurado (VITE_R2_DELETE_ENDPOINT).')
  }

  const token = await getAccessToken()
  if (!token) {
    throw new Error('Sessão expirada. Faça login novamente.')
  }

  const response = await fetch(r2DeleteEndpoint, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ objectKey }),
  })

  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(err.error || `Falha ao excluir objeto do R2 (${response.status}).`)
  }
}

export { getImageUrl } from './config'
export { r2PublicBaseUrl, imgBaseUrl, r2UploadEndpoint, r2DeleteEndpoint, HERO_OBJECT_KEYS } from './config'
export {
  IMAGE_PRESETS,
  IMAGE_PRESET_NAMES,
  isImagePreset,
} from './presets'
export type { ImagePreset, ImagePresetConfig } from './presets'