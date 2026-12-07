import { createHash } from 'node:crypto';
import { parseFragment } from 'parse5';

export type Kind = 'item' | 'collection' | 'attachment' | 'annotation' | 'note';
export type Change = {
  op: 'upsert' | 'trash' | 'restore' | 'delete';
  kind: Kind; key: string; parent?: string | null; data?: Record<string, any>; mergeTarget?: string;
};

export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const objectId = (source: string, library: string, key: string) =>
  hash(JSON.stringify([source, library, key])).slice(0, 40);
export const publicLibraryId = (source: string, library: string) => objectId(source, library, '');
export const json = (value: string | null | undefined, fallback: any = null) => value == null ? fallback : JSON.parse(value);
export const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replaceAll('ß', 'ss').replaceAll('ς', 'σ');
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export function previewQuote(value = '') {
  const result = [];
  for (const { segment } of graphemes.segment(value)) {
    if (result.length === 100) return result.slice(0, 99).join('') + '…';
    result.push(segment);
  }
  return result.join('');
}

const lineBreak = /\r\n|[\n\r\u2028\u2029]/;
export const firstLine = (value = '') => String(value).split(lineBreak).map(x => x.trim()).find(Boolean) ?? '';

export function notePreview(title: string, blocks: { text: string }[]) {
  const compact = (text: string) => text.replace(/\s+/g, ' ').trim();
  const sourceTitle = compact(title);
  // Zotero truncates generated note titles to 120 characters.
  const matchesTitle = (text: string) => sourceTitle === compact(text) || sourceTitle === compact(text.slice(0, 120));
  let first = true;
  for (const block of blocks) {
    const lines = block.text.split(lineBreak);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (first) {
        first = false;
        if (matchesTitle(line)) continue;
        // Zotero can flatten HTML line breaks when it generates the title.
        if (lines.length > 1 && matchesTitle(lines.join(' '))) {
          title = line;
          continue;
        }
      }
      return { title, excerpt: line };
    }
  }
  return { title, excerpt: '' };
}

const htmlTags = new Set('p h1 h2 h3 h4 h5 h6 div span section strong b em i u s del sub sup mark a ul ol li dl dt dd blockquote table thead tbody tfoot tr td th pre code br hr figure figcaption'.split(' '));
const discard = new Set('script style template iframe object embed noscript form svg math'.split(' '));
const blockTags = new Set('p h1 h2 h3 h4 h5 h6 li dt dd blockquote tr pre figcaption'.split(' '));
const escape = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const assetIdValid = (value: any) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const safeKey = (value: string) => /^[\w-]{1,128}$/.test(value);
export const safeIdentifier = (value: any) => typeof value === 'string' && safeKey(value);

export function parseTarget(raw: string, currentLibrary: string) {
  let uri;
  try { uri = new URL(raw); } catch { return null; }
  const pieces = uri.pathname.split('/').filter(Boolean);
  let library = currentLibrary;
  let key: string | undefined;
  let kind = 'related';
  if (uri.protocol === 'zotero:') {
    if (uri.hostname === 'note' && pieces.length === 2) {
      library = pieces[0] === 'u' || pieces[0] === 'library' ? 'personal'
        : /^\d+$/.test(pieces[0]) ? 'group-' + pieces[0] : pieces[0];
      key = pieces[1];
      kind = 'note';
    } else {
      const group = (pieces[0] === 'groups' || pieces[0] === 'group') && /^\d+$/.test(pieces[1]);
      library = group ? 'group-' + pieces[1] : pieces[0] === 'library' ? 'personal' : currentLibrary;
      key = pieces[pieces.indexOf('items') + 1];
      kind = uri.hostname.startsWith('open-') ? 'annotation' : 'related';
    }
  } else if (['https:', 'http:'].includes(uri.protocol) && ['zotero.org', 'www.zotero.org', 'api.zotero.org'].includes(uri.hostname)) {
    if (pieces[0] === 'groups' && /^\d+$/.test(pieces[1])) library = 'group-' + pieces[1];
    else if (pieces[0] === 'users') library = 'personal';
    const idx = pieces.indexOf('items');
    key = idx >= 0 ? pieces[idx + 1] : undefined;
  }
  if (!key || !safeKey(key) || !safeKey(library)) return null;
  const annotation = uri.searchParams.get('annotation');
  const line = uri.searchParams.get('line');
  return { library, key, kind, annotation: annotation && safeKey(annotation) ? annotation : null, 
    line: line !== null && /^\d+$/.test(line) ? Number(line) : null,
    heading: uri.searchParams.get('section') ?? uri.searchParams.get('heading'), text: uri.searchParams.get('text'),
    page: uri.searchParams.get('page'), uri: raw };
}

function attributes(node: any) {
  return Object.fromEntries((node.attrs ?? []).map((entry: any) => [entry.name, entry.value])) as Record<string, string>;
}

export function readNote(raw: string, library: string, images: Record<string, string> = {}) {
  const blocks: Array<{ id: string; tag: string; text: string; headingPath: string[] }> = [];
  const links: any[] = [];
  const resources: any[] = [];
  const headings: Array<{ level: number; title: string }> = [];
  const textOf = (node: any): string => node.nodeName === '#text' ? node.value :
    discard.has(node.tagName) ? '' : node.tagName === 'br' ? '\n' :
    node.tagName === 'img' ? (attributes(node).alt ?? '') : (node.childNodes ?? []).map(textOf).join('');
  function render(node: any, position?: string): string {
    if (node.nodeName === '#text') return escape(node.value);
    const tag = node.tagName;
    if (discard.has(tag) || node.nodeName === '#comment') return '';
    const children = node.childNodes ?? [];
    const attrs = attributes(node);
    let markup = '';
    const currentText = blockTags.has(tag) ? textOf(node).trim() : '';
    const hasNestedBlocks = ['li', 'blockquote'].includes(tag) && children.some((child: any) => blockTags.has(child.tagName));
    if (currentText && !hasNestedBlocks) {
      const id = 'p-' + blocks.length;
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        while (headings.at(-1)?.level >= level) headings.pop();
        headings.push({ level, title: currentText });
      }
      blocks.push({ id, tag, text: currentText, headingPath: headings.map(h => h.title) });
      position = id;
      markup = ' id="' + id + '"';
    }
    if (tag === 'a' && attrs.href) {
      const target = parseTarget(attrs.href, library);
      if (target && (attrs.href.startsWith('zotero:') || attrs.href.includes('zotero.org/'))) {
        const index = links.push({ ...target, position, label: textOf(node) }) - 1;
        markup += ' href="#link-' + index + '" data-note-link="' + index + '"';
      } else if (/^https?:\/\//i.test(attrs.href)) {
        markup += ' href="' + escape(attrs.href) + '" target="_blank" rel="noopener noreferrer"';
      }
    }
    for (const name of ['data-citation', 'data-annotation']) {
      if (!attrs[name]) continue;
      try {
        let value;
        try { value = JSON.parse(decodeURIComponent(attrs[name])); } catch { value = JSON.parse(attrs[name]); }
        const uris = name === 'data-citation' ? (value.citationItems ?? []).flatMap((item: any) => item.uris ?? [])
          : [value.attachmentURI ?? value.uri].filter(Boolean);
        for (const uri of uris) {
          const target = parseTarget(uri, library);
          if (target) links.push({ ...target, position, label: textOf(node), kind: name === 'data-annotation' ? 'annotation' : 'citation' });
        }
      } catch { /* Preserve the raw note even if its citation data is unreadable. */ }
    }
    if (tag === 'img') {
      const key = attrs['data-attachment-key'] ?? attrs['data-image-key'] ?? attrs.src ?? '';
      const candidate = images[key] ?? images[attrs.src];
      const assetId = assetIdValid(candidate) ? candidate : null;
      resources.push({ key, assetId, label: attrs.alt ?? attrs.title ?? '', reason: assetId ? null : '源图片暂不可用' });
      return assetId ? '<img loading="lazy" src="/v1/assets/' + assetId + '" alt="' + escape(attrs.alt ?? '') + '">'
        : '<span class="missing-image">图片暂不可用' + (attrs.alt ? ' · ' + escape(attrs.alt) : '') + '</span>';
    }
    for (const attr of ['colspan', 'rowspan', 'start']) {
      if (/^[1-9]\d{0,2}$/.test(attrs[attr] ?? '')) markup += ' ' + attr + '="' + attrs[attr] + '"';
    }
    const content = children.map((child: any) => render(child, position)).join('');
    if (!htmlTags.has(tag)) return content;
    return '<' + tag + markup + '>' + (['hr', 'br'].includes(tag) ? '' : content + '</' + tag + '>');
  }
  const tree: any = parseFragment(raw);
  let html = render(tree);
  if (!blocks.length && textOf(tree).trim()) {
    blocks.push({ id: 'p-0', tag: 'p', text: textOf(tree).trim(), headingPath: [] });
    html = '<div id="p-0">' + html + '</div>';
  }
  return { html, blocks, links, resources, text: blocks.map(block => block.text).join('\n') };
}

export function sourceURL(row: any, annotation?: any, line?: number | null) {
  if (!row || row.state !== 'active') return null;
  const group = row.library.match(/^group-(\d+)$/);
  if (!group && row.library !== 'personal') return null;
  const library = group ? 'groups/' + group[1] : 'library';
  if (row.kind === 'attachment' && row.data.available === false) return null;
  if (row.kind === 'attachment' && /pdf|epub/.test(row.data.mime ?? '')) {
    const query = new URLSearchParams();
    if (annotation) {
      query.set('annotation', annotation.key);
      const page = annotation.data.position?.pageIndex;
      if (Number.isInteger(page)) query.set('page', String(page + 1));
      else if (/^\d+$/.test(annotation.data.pageLabel ?? '')) query.set('page', annotation.data.pageLabel);
    }
    return 'zotero://' + (row.data.mime.includes('epub') ? 'open' : 'open-pdf') + '/' + library + '/items/' + row.key + (query.size ? '?' + query : '');
  }
  if (row.kind === 'note') {
    if (line != null) return 'zotero://note/' + (group?.[1] ?? 'u') + '/' + row.key + '/?line=' + line;
    return 'zotero://select/' + library + '/items/' + row.key;
  }
  return 'zotero://select/' + library + '/items/' + row.key;
}

export class ApiError extends Error {
  status: number;
  extra: Record<string, any>;
  constructor(status: number, message: string, extra: Record<string, any> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export function requireValue(condition: any, message: string, status = 422) {
  if (!condition) throw new ApiError(status, message);
}
