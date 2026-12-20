/**
 * notion.ts - Notion API 連携モジュール（Workers / TypeScript 版）
 * src/Notion.js の全機能移植 + 日付重複防止の冪等性ガード（hasNotionPageForDate）
 */
import { Env } from './types';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';

export interface NotionDatabaseSchemaKeys {
  titleKey: string;
  dateKey: string | null;
  summaryKey: string | null;
  areasKey: string | null;
  toneKey: string | null;
  workStyleKey: string | null;
}

export interface ReportMetadata {
  summary?: string;
  areas?: string[];
  tone?: string;
  rhythm?: string;
  work_style?: string;
}

export interface NotionPageResult {
  id: string;
  url?: string;
  skippedDuplicate?: boolean;
}

/**
 * Notion API リクエスト実行共通関数
 */
export async function callNotionApi<T = any>(
  env: Env,
  endpoint: string,
  method: 'GET' | 'POST' | 'PATCH' = 'GET',
  payload?: unknown
): Promise<T> {
  const apiKey = String(env.NOTION_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('NOTION_API_KEY is not configured');
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Notion-Version': NOTION_VERSION,
    'Content-Type': 'application/json'
  };

  const init: RequestInit = { method, headers };
  if (payload && (method === 'POST' || method === 'PATCH')) {
    init.body = JSON.stringify(payload);
  }

  const res = await fetch(`${NOTION_API_BASE}${endpoint}`, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Notion APIエラー [${res.status}] ${endpoint}: ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * データベースのプロパティ定義から主要プロパティ名を動的特定
 */
export async function getDatabaseSchemaKeys(
  env: Env,
  databaseId: string
): Promise<NotionDatabaseSchemaKeys> {
  try {
    const dbInfo = await callNotionApi<{ properties?: Record<string, { type?: string }> }>(
      env,
      `/databases/${databaseId}`,
      'GET'
    );
    let titleKey = '名前';
    let dateKey: string | null = null;
    let summaryKey: string | null = null;
    let areasKey: string | null = null;
    let toneKey: string | null = null;
    let workStyleKey: string | null = null;

    if (dbInfo && dbInfo.properties) {
      for (const k of Object.keys(dbInfo.properties)) {
        const prop = dbInfo.properties[k];
        if (!prop || !prop.type) continue;
        if (prop.type === 'title') {
          titleKey = k;
        } else if (prop.type === 'date' && !dateKey) {
          dateKey = k;
        } else if (prop.type === 'rich_text') {
          if (!summaryKey || k.includes('サマリー') || k.includes('概要')) {
            summaryKey = k;
          }
        } else if (prop.type === 'multi_select') {
          if (!areasKey || k.includes('領域')) {
            areasKey = k;
          }
        } else if (prop.type === 'select') {
          if (k.includes('形態') || k.includes('スタイル') || k.includes('出社')) {
            workStyleKey = k;
          } else if (k.includes('トーン') || k.includes('リズム') || k.includes('調子')) {
            toneKey = k;
          } else if (!toneKey) {
            toneKey = k;
          } else if (!workStyleKey) {
            workStyleKey = k;
          }
        }
      }
    }
    return { titleKey, dateKey, summaryKey, areasKey, toneKey, workStyleKey };
  } catch (err) {
    console.warn(
      `[notion] DBスキーマ取得失敗 (${databaseId}): ${err instanceof Error ? err.message : String(err)}。デフォルトキーを使用します。`
    );
    return {
      titleKey: '名前',
      dateKey: '日付',
      summaryKey: '概要',
      areasKey: '主な領域',
      toneKey: 'トーン',
      workStyleKey: '形態'
    };
  }
}

/**
 * 冪等性ガード: 指定データベースに dateStr (YYYY-MM-DD) または monthPrefix (YYYY-MM) を持つ既存ページがあるか確認する
 * 存在する場合は最初のページ ID を返す（無ければ null）
 */
export async function hasNotionPageForDate(
  env: Env,
  databaseId: string,
  dateStrOrPrefix: string,
  schemaOpt?: NotionDatabaseSchemaKeys
): Promise<string | null> {
  const target = String(dateStrOrPrefix || '').trim();
  if (!target || !databaseId) return null;

  const schema = schemaOpt || (await getDatabaseSchemaKeys(env, databaseId));
  const queryPayload: Record<string, unknown> = { page_size: 5 };

  if (/^\d{4}-\d{2}-\d{2}$/.test(target) && schema.dateKey) {
    queryPayload.filter = {
      property: schema.dateKey,
      date: { equals: target }
    };
  } else if (/^\d{4}-\d{2}$/.test(target) && schema.dateKey) {
    const [yStr, mStr] = target.split('-');
    const year = parseInt(yStr, 10);
    const month = parseInt(mStr, 10);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    queryPayload.filter = {
      and: [
        { property: schema.dateKey, date: { on_or_after: `${target}-01` } },
        { property: schema.dateKey, date: { on_or_before: `${target}-${String(lastDay).padStart(2, '0')}` } }
      ]
    };
  } else {
    queryPayload.filter = {
      property: schema.titleKey,
      title: { starts_with: target }
    };
  }

  try {
    const res = await callNotionApi<{ results?: Array<{ id?: string }> }>(
      env,
      `/databases/${databaseId}/query`,
      'POST',
      queryPayload
    );
    const first = res.results && res.results[0];
    return first && first.id ? first.id : null;
  } catch (err) {
    console.warn(
      `[notion] 重複チェック警告 (${databaseId}, ${target}): ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

/**
 * 生成テキストの冒頭からメタデータ JSON ブロックと Markdown 本文を分離
 */
export function extractReportMetadata(text: string): { metadata: ReportMetadata; markdown: string } {
  if (!text) return { metadata: {}, markdown: '' };
  const trimmed = text.trim();
  const match = trimmed.match(/^```json\s*([\s\S]*?)\s*```\s*([\s\S]*)$/i);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as ReportMetadata;
      return {
        metadata: parsed || {},
        markdown: (match[2] || '').trim()
      };
    } catch (err) {
      console.warn(
        `[notion] メタデータJSONパース失敗: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return { metadata: {}, markdown: trimmed };
}

/**
 * インライン Markdown（**太字**）を Notion rich_text 配列に変換
 */
export function parseInlineMarkdownToRichText(text: string): Array<Record<string, unknown>> {
  if (!text) return [];
  const richText: Array<Record<string, unknown>> = [];
  const regex = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const normalPart = text.substring(lastIndex, match.index);
      if (normalPart) {
        richText.push({ type: 'text', text: { content: normalPart } });
      }
    }
    const boldPart = match[1];
    if (boldPart) {
      richText.push({
        type: 'text',
        text: { content: boldPart },
        annotations: { bold: true }
      });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    const remaining = text.substring(lastIndex);
    if (remaining) {
      richText.push({ type: 'text', text: { content: remaining } });
    }
  }

  if (richText.length === 0) {
    richText.push({ type: 'text', text: { content: text } });
  }
  return richText;
}

/**
 * Google Drive の閲覧 URL 等を Notion 埋め込み可能な直接画像 URL に変換
 */
function normalizeImageUrlForNotion(rawUrl: string): string {
  if (!rawUrl) return '';
  const url = rawUrl.trim();
  const driveIdMatch =
    url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    url.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/) ||
    url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (driveIdMatch && driveIdMatch[1]) {
    return `https://lh3.googleusercontent.com/d/${driveIdMatch[1]}`;
  }
  return url;
}

/**
 * Markdown テキストを Notion ブロック配列に変換（太字、区切り線、画像埋め込み、to_do 対応）
 */
export function markdownToNotionBlocks(markdown: string): Array<Record<string, unknown>> {
  if (!markdown) return [];
  const lines = markdown.split('\n');
  const blocks: Array<Record<string, unknown>> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push({ object: 'block', type: 'divider', divider: {} });
      if (blocks.length >= 95) break;
      continue;
    }

    const imgMatch = line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)]+)\)$/);
    if (imgMatch) {
      const captionText = (imgMatch[1] || '').trim();
      const imageUrl = normalizeImageUrlForNotion(imgMatch[2]);
      if (imageUrl) {
        const imageObj: Record<string, unknown> = {
          type: 'external',
          external: { url: imageUrl }
        };
        if (captionText) {
          imageObj.caption = [{ type: 'text', text: { content: captionText } }];
        }
        blocks.push({ object: 'block', type: 'image', image: imageObj });
        if (blocks.length >= 95) break;
        continue;
      }
    }

    let safeContent = line.length > 1900 ? line.substring(0, 1900) + '...' : line;
    if (/^[-*]\s+###\s+/.test(safeContent) || /^[-*]\s+##\s+/.test(safeContent) || /^[-*]\s+#\s+/.test(safeContent)) {
      safeContent = safeContent.replace(/^[-*]\s+/, '');
    }

    const todoMatch = safeContent.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (todoMatch) {
      blocks.push({
        object: 'block',
        type: 'to_do',
        to_do: {
          rich_text: parseInlineMarkdownToRichText(todoMatch[2].trim()),
          checked: todoMatch[1].toLowerCase() === 'x'
        }
      });
      if (blocks.length >= 95) break;
      continue;
    }

    if (safeContent.startsWith('### ')) {
      blocks.push({
        object: 'block',
        type: 'heading_3',
        heading_3: { rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^###\s+/, '')) }
      });
    } else if (safeContent.startsWith('## ')) {
      blocks.push({
        object: 'block',
        type: 'heading_2',
        heading_2: { rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^##\s+/, '')) }
      });
    } else if (safeContent.startsWith('# ')) {
      blocks.push({
        object: 'block',
        type: 'heading_1',
        heading_1: { rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^#\s+/, '')) }
      });
    } else if (safeContent.startsWith('- ') || safeContent.startsWith('* ')) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: {
          rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^[-*]\s+/, ''))
        }
      });
    } else if (/^\d+\.\s+/.test(safeContent)) {
      blocks.push({
        object: 'block',
        type: 'numbered_list_item',
        numbered_list_item: {
          rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^\d+\.\s+/, ''))
        }
      });
    } else if (safeContent.startsWith('> ')) {
      blocks.push({
        object: 'block',
        type: 'quote',
        quote: { rich_text: parseInlineMarkdownToRichText(safeContent.replace(/^>\s+/, '')) }
      });
    } else {
      blocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: parseInlineMarkdownToRichText(safeContent) }
      });
    }

    if (blocks.length >= 95) break;
  }

  return blocks;
}

/**
 * 日報を Notion 日報データベースに作成（既存ページがあればスキップして既存 ID を返す）
 */
export async function createDailyReport(
  env: Env,
  markdownContent: string,
  dateStr: string
): Promise<NotionPageResult> {
  const dbId = String(env.NOTION_DAILY_DB_ID || '').trim();
  if (!dbId) {
    throw new Error('NOTION_DAILY_DB_ID is not configured');
  }

  const schema = await getDatabaseSchemaKeys(env, dbId);
  const existingId = await hasNotionPageForDate(env, dbId, dateStr, schema);
  if (existingId) {
    console.log(`[notion] 日報重複スキップ (${dateStr}): existingId=${existingId}`);
    return { id: existingId, skippedDuplicate: true };
  }

  const { metadata, markdown } = extractReportMetadata(markdownContent);
  const blocks = markdownToNotionBlocks(markdown);

  const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
  let dayOfWeek = '';
  const parts = String(dateStr || '').split('-');
  if (parts.length === 3) {
    const dt = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
    dayOfWeek = dayNames[dt.getUTCDay()] || '';
  }

  const titleText = dayOfWeek ? `${dateStr}(${dayOfWeek}) 日報・生活記録` : `${dateStr} 日報・生活記録`;
  const properties: Record<string, unknown> = {
    [schema.titleKey]: {
      title: [{ text: { content: titleText } }]
    }
  };

  if (schema.dateKey) {
    properties[schema.dateKey] = { date: { start: dateStr } };
  }
  if (schema.summaryKey && metadata.summary) {
    properties[schema.summaryKey] = {
      rich_text: [{ text: { content: String(metadata.summary).trim() } }]
    };
  }
  if (schema.areasKey && Array.isArray(metadata.areas) && metadata.areas.length > 0) {
    properties[schema.areasKey] = {
      multi_select: metadata.areas.map((a) => ({ name: String(a).trim() }))
    };
  }
  if (schema.toneKey && metadata.tone) {
    properties[schema.toneKey] = { select: { name: String(metadata.tone).trim() } };
  }
  if (schema.workStyleKey && metadata.work_style) {
    properties[schema.workStyleKey] = { select: { name: String(metadata.work_style).trim() } };
  }

  return callNotionApi<NotionPageResult>(env, '/pages', 'POST', {
    parent: { database_id: dbId },
    properties,
    children: blocks
  });
}

/**
 * 前月の日報一覧を取得してテキストとして集約（埋め込み画像 URL も保持）
 */
export async function queryMonthlyReports(
  env: Env,
  startDateStr: string,
  endDateStr: string
): Promise<string> {
  const dbId = String(env.NOTION_DAILY_DB_ID || '').trim();
  if (!dbId) {
    throw new Error('NOTION_DAILY_DB_ID is not configured');
  }

  const schema = await getDatabaseSchemaKeys(env, dbId);
  const queryPayload: Record<string, unknown> = { page_size: 50 };

  if (schema.dateKey) {
    queryPayload.filter = {
      and: [
        { property: schema.dateKey, date: { on_or_after: startDateStr } },
        { property: schema.dateKey, date: { on_or_before: endDateStr } }
      ]
    };
    queryPayload.sorts = [{ property: schema.dateKey, direction: 'ascending' }];
  }

  let aggregatedText = '';
  try {
    const result = await callNotionApi<{ results?: any[] }>(
      env,
      `/databases/${dbId}/query`,
      'POST',
      queryPayload
    );
    const pages = result.results || [];
    if (pages.length === 0) {
      return '（前月の日報データは見つかりませんでした）';
    }

    for (const page of pages) {
      let pageTitle = '無題';
      const titleProp = page.properties?.[schema.titleKey];
      if (titleProp?.title && Array.isArray(titleProp.title) && titleProp.title.length > 0) {
        pageTitle = titleProp.title.map((t: any) => t.plain_text || '').join('');
      }
      aggregatedText += `\n=== [${pageTitle}] ===\n`;

      try {
        const blocksData = await callNotionApi<{ results?: any[] }>(
          env,
          `/blocks/${page.id}/children?page_size=100`,
          'GET'
        );
        const childBlocks = blocksData.results || [];
        for (const b of childBlocks) {
          const type = b.type;
          if (type === 'image' && b.image) {
            const imgUrl = b.image.external?.url || b.image.file?.url || '';
            const caption =
              Array.isArray(b.image.caption) && b.image.caption.length > 0
                ? b.image.caption.map((c: any) => c.plain_text || '').join('')
                : '思い出の写真';
            if (imgUrl) {
              aggregatedText += `![${caption}](${imgUrl})\n`;
            }
          } else if (type === 'divider') {
            aggregatedText += '---\n';
          } else if (b[type]?.rich_text) {
            const blockText = b[type].rich_text.map((rt: any) => rt.plain_text || '').join('');
            if (blockText) {
              if (type === 'heading_1') aggregatedText += `# ${blockText}\n`;
              else if (type === 'heading_2') aggregatedText += `## ${blockText}\n`;
              else if (type === 'heading_3') aggregatedText += `### ${blockText}\n`;
              else if (type === 'bulleted_list_item') aggregatedText += `- ${blockText}\n`;
              else if (type === 'numbered_list_item') aggregatedText += `1. ${blockText}\n`;
              else if (type === 'quote') aggregatedText += `> ${blockText}\n`;
              else aggregatedText += `${blockText}\n`;
            }
          }
        }
      } catch (blockErr) {
        console.warn(
          `[notion] ブロック取得スキップ: ${blockErr instanceof Error ? blockErr.message : String(blockErr)}`
        );
      }
    }
  } catch (err) {
    console.warn(`[notion] 前月日報クエリエラー: ${err instanceof Error ? err.message : String(err)}`);
    aggregatedText = '（日報クエリ中にエラーが発生しました）';
  }

  return aggregatedText;
}

/**
 * 月報カードを Notion 月報データベースに作成（既存ページがあればスキップして既存 ID を返す）
 */
export async function createMonthlyReport(
  env: Env,
  markdownContent: string,
  monthStr: string
): Promise<NotionPageResult> {
  const dbId = String(env.NOTION_MONTHLY_DB_ID || '').trim();
  if (!dbId) {
    throw new Error('NOTION_MONTHLY_DB_ID is not configured');
  }

  const schema = await getDatabaseSchemaKeys(env, dbId);
  const existingId = await hasNotionPageForDate(env, dbId, monthStr, schema);
  if (existingId) {
    console.log(`[notion] 月報重複スキップ (${monthStr}): existingId=${existingId}`);
    return { id: existingId, skippedDuplicate: true };
  }

  const { metadata, markdown } = extractReportMetadata(markdownContent);
  const blocks = markdownToNotionBlocks(markdown);

  const titleText = `${monthStr} 月間ハイライト＆思い出ジャーナル`;
  const properties: Record<string, unknown> = {
    [schema.titleKey]: {
      title: [{ text: { content: titleText } }]
    }
  };

  if (schema.dateKey) {
    const [yearStr, monthNumStr] = monthStr.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthNumStr, 10);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const lastDateStr = `${monthStr}-${String(lastDay).padStart(2, '0')}`;
    properties[schema.dateKey] = { date: { start: lastDateStr } };
  }
  if (schema.summaryKey && metadata.summary) {
    properties[schema.summaryKey] = {
      rich_text: [{ text: { content: String(metadata.summary).trim() } }]
    };
  }
  if (schema.areasKey && Array.isArray(metadata.areas) && metadata.areas.length > 0) {
    properties[schema.areasKey] = {
      multi_select: metadata.areas.map((a) => ({ name: String(a).trim() }))
    };
  }
  const rhythmValue = metadata.rhythm || metadata.tone;
  if (schema.toneKey && rhythmValue) {
    properties[schema.toneKey] = { select: { name: String(rhythmValue).trim() } };
  }

  return callNotionApi<NotionPageResult>(env, '/pages', 'POST', {
    parent: { database_id: dbId },
    properties,
    children: blocks
  });
}
