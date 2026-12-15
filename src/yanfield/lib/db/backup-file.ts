import { createCipheriv, createDecipheriv, randomBytes, scrypt, scryptSync } from "node:crypto"
import { promisify } from "node:util"
import { gzip, gunzip, gzipSync, gunzipSync } from "node:zlib"
import { ApiError } from "@/lib/api-utils"
import { MAX_BACKUP_FILE } from "@/lib/backup-format"

/**
 * `.yanfield` 文件信封。
 *
 * 布局（磁盘上字节序，历史文件必须继续可读）：
 *   明文： `YANFIELD-1\n` + gzip(json)
 *   密文： `YANFIELD-1-ENCRYPTED\n` + salt(16) + nonce(12) + authTag(16) + AES-256-GCM(gzip(json))
 *   AAD = 加密魔数头本身；密钥 = scrypt(password, salt, 32)。
 *
 * sync / async 只在「压缩」与「派生密钥」的调用方式上不同，帧布局与校验只有一份实现。
 */

const SCRYPT = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>
const GZIP = promisify(gzip)
const GUNZIP = promisify(gunzip)

/** 信封布局常量：改这里等于改格式，历史备份会立刻读不出来。 */
const EnvelopeSpec = {
  plainMagic: Buffer.from("YANFIELD-1\n"),
  sealedMagic: Buffer.from("YANFIELD-1-ENCRYPTED\n"),
  saltBytes: 16,
  nonceBytes: 12,
  tagBytes: 16,
  keyBytes: 32,
  /** gzip 解压后的 JSON 上限：防压缩炸弹。 */
  maxJsonBytes: 160 * 1024 * 1024,
} as const

const LIMIT_MESSAGE = "备份文件过大，请分批导出作品"

/* ------------------------------------------------------------------ *
 * 错误工厂
 * ------------------------------------------------------------------ */

function apiError(message: string, status: number, code: string, nestedCode: string, path: string, detail: string): ApiError {
  return new ApiError(message, status, { code, errors: [{ code: nestedCode, path, message: detail }] })
}

export function invalidBackup(): ApiError {
  return apiError("备份文件损坏或数据不完整", 400, "BACKUP_INVALID", "BACKUP_CORRUPT_JSON", "$", "backup payload is not valid JSON")
}

const truncatedBackup = () =>
  apiError("备份文件不完整，请重新导出后再试", 400, "BACKUP_INVALID", "BACKUP_TRUNCATED_FILE", "archive", "unexpected end of backup archive")

const decryptionFailed = () =>
  apiError("备份密码不正确，或文件已损坏", 400, "BACKUP_DECRYPT_FAILED", "BACKUP_INVALID_PASSPHRASE", "encryption", "failed to decrypt backup payload")

const passphraseRequired = () =>
  apiError("请输入此备份的密码", 400, "BACKUP_DECRYPT_FAILED", "BACKUP_INVALID_PASSPHRASE", "encryption", "backup passphrase is required")

const unrecognizedFormat = () =>
  apiError("无法识别此备份格式，请确认文件由兼容版本的易书导出", 400, "BACKUP_INVALID", "BACKUP_CORRUPT_JSON", "$", "backup format is not recognized")

const tooLarge = () => new ApiError(LIMIT_MESSAGE, 413)

/* ------------------------------------------------------------------ *
 * 帧布局
 * ------------------------------------------------------------------ */

interface Frame {
  compressed: Buffer
  sealed: boolean
}

function startsWith(buffer: Buffer, prefix: Buffer): boolean {
  return buffer.subarray(0, prefix.length).equals(prefix)
}

/** 密文字段偏移：salt → nonce → authTag → 密文体。 */
function sealedSlice(buffer: Buffer) {
  const saltStart = EnvelopeSpec.sealedMagic.length
  const saltEnd = saltStart + EnvelopeSpec.saltBytes
  const nonceEnd = saltEnd + EnvelopeSpec.nonceBytes
  const tagEnd = nonceEnd + EnvelopeSpec.tagBytes
  return {
    salt: buffer.subarray(saltStart, saltEnd),
    nonce: buffer.subarray(saltEnd, nonceEnd),
    tag: buffer.subarray(nonceEnd, tagEnd),
    body: buffer.subarray(tagEnd),
    complete: buffer.length > tagEnd,
  }
}

/** 按魔数头判断明文/密文，并切出待解压的帧。不含密钥派生。 */
function readFrame(file: Buffer, password: string): Frame {
  if (file.length > MAX_BACKUP_FILE) throw tooLarge()

  if (startsWith(file, EnvelopeSpec.sealedMagic)) {
    if (!password) throw passphraseRequired()
    const slice = sealedSlice(file)
    if (!slice.complete) throw truncatedBackup()
    return { compressed: slice.body, sealed: true }
  }
  // 明文头被截断（连魔数都没读全）也算截断，而不是格式错误。
  if (file.length < EnvelopeSpec.plainMagic.length && startsWith(EnvelopeSpec.plainMagic, file)) throw truncatedBackup()
  if (!startsWith(file, EnvelopeSpec.plainMagic)) throw unrecognizedFormat()
  return { compressed: file.subarray(EnvelopeSpec.plainMagic.length), sealed: false }
}

function openSealed(file: Buffer, key: Buffer): Buffer {
  const slice = sealedSlice(file)
  const decipher = createDecipheriv("aes-256-gcm", key, slice.nonce)
  decipher.setAAD(EnvelopeSpec.sealedMagic)
  decipher.setAuthTag(slice.tag)
  return Buffer.concat([decipher.update(slice.body), decipher.final()])
}

/** 组装文件：统一在最后做一次总量校验。 */
function assembleFrame(compressed: Buffer, password: string, salt: Buffer, nonce: Buffer, key: Buffer): Buffer {
  const file = password
    ? (() => {
        const cipher = createCipheriv("aes-256-gcm", key, nonce)
        cipher.setAAD(EnvelopeSpec.sealedMagic)
        const body = Buffer.concat([cipher.update(compressed), cipher.final()])
        return Buffer.concat([EnvelopeSpec.sealedMagic, salt, nonce, cipher.getAuthTag(), body])
      })()
    : Buffer.concat([EnvelopeSpec.plainMagic, compressed])
  if (file.length > MAX_BACKUP_FILE) throw tooLarge()
  return file
}

function jsonBytesOf(value: unknown): string {
  const json = JSON.stringify(value)
  if (Buffer.byteLength(json) > EnvelopeSpec.maxJsonBytes) throw tooLarge()
  return json
}

function unpackFrame(gunzipped: Buffer, encrypted: boolean): { value: unknown; encrypted: boolean } {
  try {
    return { value: JSON.parse(gunzipped.toString("utf8")), encrypted }
  } catch {
    throw invalidBackup()
  }
}

/* ------------------------------------------------------------------ *
 * 同步 API
 * ------------------------------------------------------------------ */

export function encodeBackup(value: unknown, password: string): Buffer {
  const json = jsonBytesOf(value)
  const compressed = gzipSync(json)
  if (!password) return assembleFrame(compressed, "", Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0))
  const salt = randomBytes(EnvelopeSpec.saltBytes)
  const nonce = randomBytes(EnvelopeSpec.nonceBytes)
  return assembleFrame(compressed, password, salt, nonce, scryptSync(password, salt, EnvelopeSpec.keyBytes) as Buffer)
}

export function decodeBackup(file: Buffer, password: string): { value: unknown; encrypted: boolean } {
  const frame = readFrame(file, password)
  let compressed: Buffer
  if (frame.sealed) {
    try {
      compressed = openSealed(file, scryptSync(password, sealedSlice(file).salt, EnvelopeSpec.keyBytes) as Buffer)
    } catch {
      throw decryptionFailed()
    }
  } else {
    compressed = frame.compressed
  }
  try {
    return unpackFrame(gunzipSync(compressed, { maxOutputLength: EnvelopeSpec.maxJsonBytes }), frame.sealed)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw invalidBackup()
  }
}

/* ------------------------------------------------------------------ *
 * 异步 API（大文件不阻塞事件循环）
 * ------------------------------------------------------------------ */

export async function encodeBackupAsync(value: unknown, password: string): Promise<Buffer> {
  const json = jsonBytesOf(value)
  const compressed = await GZIP(json)
  if (!password) return assembleFrame(compressed, "", Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0))
  const salt = randomBytes(EnvelopeSpec.saltBytes)
  const nonce = randomBytes(EnvelopeSpec.nonceBytes)
  const key = await SCRYPT(password, salt, EnvelopeSpec.keyBytes)
  return assembleFrame(compressed, password, salt, nonce, key)
}

export async function decodeBackupAsync(file: Buffer, password: string): Promise<{ value: unknown; encrypted: boolean }> {
  const frame = readFrame(file, password)
  let compressed: Buffer
  if (frame.sealed) {
    try {
      const key = await SCRYPT(password, sealedSlice(file).salt, EnvelopeSpec.keyBytes)
      compressed = openSealed(file, key)
    } catch {
      throw decryptionFailed()
    }
  } else {
    compressed = frame.compressed
  }
  try {
    const gunzipped = await GUNZIP(compressed, { maxOutputLength: EnvelopeSpec.maxJsonBytes })
    return unpackFrame(gunzipped, frame.sealed)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw invalidBackup()
  }
}
