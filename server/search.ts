import { RE2 } from 're2-wasm';
import { ApiError, json, normalize, requireValue } from './model.ts';
import { limitOf, packCursor, unpackCursor, Store } from './store.ts';

export function compileSearch(request: any) {
  const { pattern, mode = 'keyword' } = request;
  requireValue(typeof pattern === 'string' && pattern.trim() && pattern.length <= 1000, '请输入 1–1000 个字符的查询。');
  requireValue(['keyword','regex'].includes(mode), '搜索方式无效。');
  if (mode === 'regex') {
    try {
      return { mode, regex: new RE2(pattern, 'u' + (request.caseSensitive ? '' : 'i') + (request.multiline ? 'm' : '') + (request.dotAll ? 's' : '')), terms: [] };
    } catch (error) {
      throw new ApiError(422, 'RE2 正则语法错误。RE2 不支持环视或回溯引用。', { detail: String(error.message).slice(0,300) });
    }
  }
  const terms = [];
  const tokens = pattern.matchAll(/"([^"]*)"|([^\s"]+)|(")/gu);
  for (const token of tokens) {
    requireValue(!token[3], '引号未闭合。');
    const value = normalize((token[1] ?? token[2]).trim());
    if (value) terms.push(value);
  }
  requireValue(terms.length > 0 && terms.length <= 32, '请提供 1–32 个关键词。');
  return { mode, terms: [...new Set(terms)], regex: null };
}

export function searchPage(store: Store, request: any, cancel = () => false, budget = 550) {
  const { mode, terms, regex } = compileSearch(request);
  const filters = { ...(request.scope ?? {}), ...(request.filters ?? {}) };
  requireValue(!filters.kind || ['item','note','attachment'].includes(filters.kind), '对象范围无效。');
  const limit = limitOf(request.limit);
  let after = unpackCursor(request.cursor)?.[1] ?? '';
  const matches = [];
  const where = ["o.state='active'", "o.kind IN ('item','attachment','note')", "(o.kind!='attachment' OR o.parent IS NULL)"];
  const args = [];
  if (filters.libraryId) { where.push('l.id=?'); args.push(filters.libraryId); }
  if (filters.kind) { where.push('o.kind=?'); args.push(filters.kind); }
  if (filters.categoryId) where.push("o.kind='note'");
  const field = typeof filters.field === 'string' && filters.field !== '' ? filters.field : null;
  const prefilters = mode === 'keyword' ? terms.filter(term => [...term].length >= 3 && !term.includes('\0')) : [];
  for (const term of prefilters) {
    where.push(`o.id IN (SELECT s.doc FROM segments_fts JOIN segments s ON s.rowid=segments_fts.rowid
      WHERE segments_fts MATCH ? ${field ? 'AND s.field=?' : ''})`);
    args.push('"' + term.replaceAll('"','""') + '"');
    if (field) args.push(field);
  }
  const query = `SELECT o.* FROM objects o JOIN libraries l USING(source,library)
    WHERE ${where.join(' AND ')} AND o.id>? ORDER BY o.id LIMIT 100`;
  const acceptableCollections = new Set(store.collectionIds(filters.collectionId, filters.recursive === 'true' || filters.recursive === true));
  const revision = store.revision;
  const start = performance.now();
  let scanned = 0;
  let partial = false;
  let exhausted = false;
  outer: while (matches.length < limit) {
    const docs = store.all(query, ...args, after);
    if (!docs.length) { exhausted = true; break; }
    for (const row of docs) {
      if (cancel()) throw new ApiError(499,'搜索已取消。');
      if (scanned > 0 && performance.now() - start > budget) { partial = true; break outer; }
      after = row.id;
      scanned++;
      if (row.kind === 'note') {
        if (!store.noteScope(store.row(row.id), filters)) continue;
      } else {
        if (acceptableCollections.size && !store.collectionPaths(row.id).some(path => acceptableCollections.has(path.id))) continue;
        if (filters.view === 'unfiled' && store.collectionPaths(row.id).length) continue;
      }
      if (filters.rating !== '' && filters.rating != null) {
        const owners = row.kind === 'note' ? store.notePapers(row.id).map(p => p.id) : [row.id];
        if (!owners.some(id => store.local(id).rating === Number(filters.rating))) continue;
      }
      const segments = field ? store.all('SELECT * FROM segments WHERE doc=? AND field=?', after,field)
        : store.all('SELECT * FROM segments WHERE doc=?', after);
      const found = new Set();
      const hits = [];
      for (const s of segments) {
        const location = json(s.location, {});
        const matched = mode === 'regex' ? [] : terms.map(term => ({ term, index:s.folded.indexOf(term) })).filter(term => term.index >= 0);
        const match = mode === 'regex' ? regex.exec(s.text) : null;
        if (!match && !matched.length) continue;
        for (const value of matched) found.add(value.term);
        const first = matched.sort((a,b) => a.index - b.index)[0];
        const [begin, end] = match ? [match.index, match.index + match[0].length] : originalOffsets(s.text,s.folded,first.index,first.term.length);
        if (row.kind === 'note' && s.field === '笔记正文') location.paragraphId = paragraphAt(store,row.id,begin);
        if (hits.length < 12) hits.push({ ownerId:s.owner, field:s.field, location, ...snippet(s.text,begin,end) });
      }
      if (hits.length && (mode === 'regex' || terms.every(term => found.has(term)))) {
        matches.push({ id:row.id, kind:row.kind, title:row.title, hits });
        if (matches.length >= limit) break outer;
      }
    }
    if (docs.length < 100) { exhausted = true; break; }
  }
  return { items:matches, nextCursor:exhausted || !after ? null : packCursor('',after), revision, partial, scanned };
}

const segmenter = new Intl.Segmenter(undefined,{granularity:'grapheme'});
function originalOffsets(text: string, folded: string, start: number, length: number) {
  if (text.length === folded.length && !/[^\x00-\x7F]/.test(text)) return [start,start + length];
  let offset = 0, begin = 0;
  let located = false;
  for (const { segment,index } of segmenter.segment(text)) {
    offset += normalize(segment).length;
    if (!located && offset > start) { begin = index; located = true; }
    if (offset >= start + length) return [begin,index + segment.length];
  }
  return [begin,text.length];
}
function paragraphAt(store: Store,id: string,index: number) {
  const note = json(store.get('SELECT parsed FROM note_render WHERE id=?',id)?.parsed,{blocks:[]});
  let offset = 0;
  for (const block of note.blocks) {
    offset += block.text.length + 1;
    if (offset > index) return block.id;
  }
  return note.blocks.at(-1)?.id ?? null;
}
function snippet(text: string, start: number, end: number) {
  const left = Math.max(0,start - 44);
  const right = Math.min(text.length,end + 62);
  return {
    before:(left ? '…' : '') + text.slice(left,start),
    match:text.slice(start,Math.min(start+180,end)) + (end-start > 180 ? '…' : ''),
    after:text.slice(end,right) + (right < text.length ? '…' : ''),
    offset:start,
  };
}
