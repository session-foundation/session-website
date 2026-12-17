import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient } from 'contentful';
import type { NextApiRequest, NextApiResponse } from 'next';
import nextConfig from 'next.config';
import blogCache from '@/services/cache';
import { fetchTagList } from '@/services/cms';

// Contentful sends Content-Type: application/vnd.contentful.management.v1+json, which Next.js won't parse.
export const config = { api: { bodyParser: false } };

const locales: string[] = nextConfig.i18n.locales;
const defaultLocale: string = nextConfig.i18n.defaultLocale;

const REVALIDATE_TOPICS = new Set([
  'ContentManagement.Entry.publish',
  'ContentManagement.Entry.unpublish',
  'ContentManagement.Entry.delete',
]);

interface EntryInfo {
  slug: string | null;
  tagIds: string[];
}

function localizedPaths(path: string): string[] {
  const suffix = path ? `/${path}` : '';
  return locales.map((locale) =>
    locale === defaultLocale ? suffix || '/' : `/${locale}${suffix}`
  );
}

function readJsonBody(req: NextApiRequest): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => {
      data += chunk.toString();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

// Webhook payloads key fields by locale; only publish events carry fields and tags.
function entryInfoFromPayload(payload: any): EntryInfo | null {
  const slugField = payload?.fields?.slug;
  if (!slugField) {
    return null;
  }
  return {
    slug: slugField['en-US'] ?? slugField.en ?? null,
    tagIds: (payload?.metadata?.tags ?? []).map((tag: { sys: { id: string } }) => tag.sys.id),
  };
}

// An unpublished entry is gone from the delivery API but still readable through the preview API.
async function entryInfoFromPreview(entryId: string): Promise<EntryInfo | null> {
  if (!process.env.CONTENTFUL_PREVIEW_TOKEN) {
    return null;
  }
  try {
    const client = createClient({
      space: process.env.CONTENTFUL_SPACE_ID!,
      environment: process.env.CONTENTFUL_ENVIRONMENT_ID!,
      accessToken: process.env.CONTENTFUL_PREVIEW_TOKEN,
      host: 'preview.contentful.com',
    });
    const entry: any = await client.getEntry(entryId);
    return {
      slug: entry.fields?.slug ?? null,
      tagIds: (entry.metadata?.tags ?? []).map((tag: { sys: { id: string } }) => tag.sys.id),
    };
  } catch {
    return null;
  }
}

async function tagPaths(tagIds: string[]): Promise<string[]> {
  if (tagIds.length === 0) {
    return [];
  }
  const taglist = await fetchTagList();
  return tagIds.flatMap((id) => {
    const name = taglist[id];
    return name ? localizedPaths(`tag/${encodeURIComponent(name)}`) : [];
  });
}

async function entryInfo(payload: any): Promise<EntryInfo | null> {
  const entryId: string | undefined = payload?.sys?.id;
  return entryInfoFromPayload(payload) ?? (entryId ? await entryInfoFromPreview(entryId) : null);
}

/** Returns null for a content type no page shows. */
async function pathsToRevalidate(
  contentType: string | undefined,
  payload: any
): Promise<string[] | null> {
  if (contentType === 'faq_item') {
    return localizedPaths('faq');
  }
  if (contentType === 'page') {
    const info = await entryInfo(payload);
    return info?.slug ? localizedPaths(info.slug) : [];
  }
  if (contentType === 'post') {
    const info = await entryInfo(payload);
    // `/` regenerates the RSS feed. Posts are prebuilt in the default locale only, but the
    // language picker gets the other locales built on request, and ISR caches them too.
    const paths = ['/', ...localizedPaths('blog')];
    if (info?.slug) {
      paths.push(...localizedPaths(info.slug));
    }
    paths.push(...(await tagPaths(info?.tagIds ?? [])));
    return paths;
  }
  return null;
}

// Hashing first gives timingSafeEqual equal lengths.
function secretMatches(given: string | string[] | undefined, secret: string): boolean {
  if (typeof given !== 'string') {
    return false;
  }
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

/**
 * Contentful webhook: on publish, unpublish or delete of an entry, regenerates the pages showing it.
 *
 * Contentful POSTs to https://<domain>/api/revalidate with the header `x-webhook-secret: <WEBHOOK_SECRET>`,
 * on the topics Entry publish, unpublish and delete.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ message: 'Webhook revalidation is not configured' });
  }
  if (!secretMatches(req.headers['x-webhook-secret'], secret)) {
    return res.status(401).json({ message: 'Invalid token' });
  }

  const topic = req.headers['x-contentful-topic'];
  if (typeof topic !== 'string' || !REVALIDATE_TOPICS.has(topic)) {
    return res.status(200).json({ revalidated: false, reason: 'Ignored topic', topic });
  }

  try {
    const payload = await readJsonBody(req);
    const contentType: string | undefined = payload?.sys?.contentType?.sys?.id;
    const paths = await pathsToRevalidate(contentType, payload);
    if (!paths) {
      return res
        .status(200)
        .json({ revalidated: false, reason: 'Unhandled content type', contentType });
    }

    // Regeneration reads Contentful through blogCache, which would otherwise serve the old entry.
    blogCache.invalidateAll();

    console.log(`[Revalidate] topic=${topic} contentType=${contentType} paths=${paths.join(', ')}`);

    const results = await Promise.allSettled(paths.map((path) => res.revalidate(path)));
    const failed = paths.filter((_, i) => results[i]?.status === 'rejected');
    if (failed.length > 0) {
      console.error('[Revalidate] Failed paths:', failed);
    }

    return res.status(200).json({
      revalidated: true,
      topic,
      contentType,
      paths,
      ...(failed.length > 0 && { failed }),
    });
  } catch (err) {
    console.error('[Revalidate] Unexpected error:', err);
    return res.status(500).json({ message: 'Revalidation failed' });
  }
}
