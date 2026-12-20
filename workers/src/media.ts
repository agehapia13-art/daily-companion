import { getGoogleAccessToken } from './google-auth';
import { Env } from './types';
import { formatJstCompact } from './utils';

const DRIVE_UPLOAD_ENDPOINT =
  'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';

const EXT_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

interface DriveUploadResponse {
  id?: string;
}

function decodeBase64ToBytes(
  base64Data: string,
  mimeType?: string,
  filePrefix?: string
): { bytes: Uint8Array; fileName: string; mimeType: string } {
  const raw = String(base64Data || '').trim();
  if (!raw) {
    throw new Error('画像データが空です。');
  }

  let resolvedMime = String(mimeType || '').trim().toLowerCase();
  let pureBase64 = raw;
  const dataUriMatch = raw.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (dataUriMatch) {
    if (!resolvedMime) resolvedMime = dataUriMatch[1].trim().toLowerCase();
    pureBase64 = dataUriMatch[2].trim();
  }

  pureBase64 = pureBase64.replace(/\s+/g, '');
  if (!pureBase64) {
    throw new Error('有効なBase64画像データではありません。');
  }

  if (resolvedMime === 'image/jpg') resolvedMime = 'image/jpeg';
  if (!resolvedMime) resolvedMime = 'image/jpeg';
  const ext = EXT_MAP[resolvedMime];
  if (!ext) {
    throw new Error(`未対応の画像形式です: ${resolvedMime}`);
  }

  const binaryString = atob(pureBase64);
  if (!binaryString || binaryString.length === 0) {
    throw new Error('画像データのデコードに失敗しました。');
  }
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const prefix = String(filePrefix || 'pwa_img').replace(/[^a-zA-Z0-9_-]/g, '') || 'pwa_img';
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  const fileName = `${prefix}_${formatJstCompact(new Date())}_${rand}.${ext}`;

  return { bytes, fileName, mimeType: resolvedMime };
}

function buildMultipartRelatedBody(
  metadata: Record<string, unknown>,
  mimeType: string,
  fileBytes: Uint8Array,
  boundary: string
): Uint8Array {
  const encoder = new TextEncoder();
  const preamble = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
  );
  const epilogue = encoder.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(preamble.length + fileBytes.length + epilogue.length);
  body.set(preamble, 0);
  body.set(fileBytes, preamble.length);
  body.set(epilogue, preamble.length + fileBytes.length);
  return body;
}

const UPLOAD_RETRY_DELAYS_MS = [500, 1000];
const PERMISSION_RETRY_DELAYS_MS = [500];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Base64画像を Google Drive API v3 (multipart upload) で env.DRIVE_FOLDER_ID へ保存し、
 * anyone/reader 権限を付与して fileId と表示 URL を返す。
 * 一時エラー（ネットワーク例外 / 429 / 5xx）に限り短いバックオフで自動リトライする。
 */
export async function uploadBase64ImageToDrive(
  env: Env,
  base64Data: string,
  mimeType?: string,
  filePrefix?: string
): Promise<{ fileId: string; url: string }> {
  const decoded = decodeBase64ToBytes(base64Data, mimeType, filePrefix);
  const token = await getGoogleAccessToken(env);

  const boundary = `companion_boundary_${crypto.randomUUID().replace(/-/g, '')}`;
  const multipartBody = buildMultipartRelatedBody(
    {
      name: decoded.fileName,
      parents: [env.DRIVE_FOLDER_ID],
    },
    decoded.mimeType,
    decoded.bytes,
    boundary
  );

  let uploaded: DriveUploadResponse | null = null;
  let lastUploadError: Error | null = null;

  for (let attempt = 0; attempt <= UPLOAD_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const uploadRes = await fetch(DRIVE_UPLOAD_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      });

      if (!uploadRes.ok) {
        const errText = await uploadRes.text().catch(() => '');
        const httpErr = new Error(`Google Drive upload failed: HTTP ${uploadRes.status} ${errText}`);
        if (isRetryableHttpStatus(uploadRes.status) && attempt < UPLOAD_RETRY_DELAYS_MS.length) {
          lastUploadError = httpErr;
          console.warn(
            `Drive画像アップロード一時エラー (リトライ ${attempt + 1}/${UPLOAD_RETRY_DELAYS_MS.length}): HTTP ${uploadRes.status}`
          );
          await sleepMs(UPLOAD_RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw httpErr;
      }

      uploaded = (await uploadRes.json()) as DriveUploadResponse;
      lastUploadError = null;
      break;
    } catch (err) {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const isNonRetryableHttp =
        errorObj.message.startsWith('Google Drive upload failed: HTTP ') &&
        !isRetryableHttpStatus(
          Number(errorObj.message.match(/HTTP (\d+)/)?.[1] || 0)
        );
      if (isNonRetryableHttp || attempt >= UPLOAD_RETRY_DELAYS_MS.length) {
        throw errorObj;
      }
      lastUploadError = errorObj;
      console.warn(
        `Drive画像アップロード通信エラー (リトライ ${attempt + 1}/${UPLOAD_RETRY_DELAYS_MS.length}):`,
        errorObj.message
      );
      await sleepMs(UPLOAD_RETRY_DELAYS_MS[attempt]);
    }
  }

  if (lastUploadError) {
    throw lastUploadError;
  }
  if (!uploaded || !uploaded.id) {
    throw new Error('Google Drive upload response missing file id');
  }

  const fileId = uploaded.id;

  // ファイル作成成功後の権限付与はファイル重複作成を避けるため独立して最大1回リトライする
  for (let attempt = 0; attempt <= PERMISSION_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const permRes = await fetch(`${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(fileId)}/permissions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role: 'reader',
          type: 'anyone',
        }),
      });
      if (permRes.ok) {
        break;
      }
      const permErr = await permRes.text().catch(() => '');
      if (isRetryableHttpStatus(permRes.status) && attempt < PERMISSION_RETRY_DELAYS_MS.length) {
        console.warn(`Drive画像共有設定一時エラー (リトライ ${attempt + 1}): HTTP ${permRes.status}`);
        await sleepMs(PERMISSION_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      console.warn(`Drive画像共有設定警告: HTTP ${permRes.status} ${permErr}`);
      break;
    } catch (shareErr) {
      if (attempt < PERMISSION_RETRY_DELAYS_MS.length) {
        console.warn(`Drive画像共有設定通信エラー (リトライ ${attempt + 1}):`, shareErr);
        await sleepMs(PERMISSION_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      console.warn('Drive画像共有設定警告:', shareErr);
      break;
    }
  }

  return {
    fileId,
    url: `https://lh3.googleusercontent.com/d/${fileId}`,
  };
}
