import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ApiError, assetIdValid, firstLine, json, normalize, objectId, parseTarget,
  previewQuote, publicLibraryId, readNote, requireValue, safeIdentifier, sourceURL } from './model.ts';
import type { Change } from './model.ts';

const kinds = new Set(['item','collection','attachment','annotation','note']);
const operations = new Set(['upsert','trash','restore','delete']);
const valueTypes = new Set(['text','number','date','enum','rich']);
const roles = new Set(['main','supplement','data','unmarked']);
const now = () => new Date().toISOString();

export class Store {
  db: DatabaseSync;
  statements = new Map<string, any>();
  constructor(path: string, readOnly = false) {
    this.db = new DatabaseSync(path, { readOnly });
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    if (!readOnly) {
      const version = this.get('PRAGMA user_version').user_version;
      requireValue(version <= 1, '数据库架构版本高于当前应用版本。', 500);
      if (!version) this.db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
    }
  }
  sql(query: string) {
    if (!this.statements.has(query)) {
      if (this.statements.size >= 384) this.statements.clear();
      this.statements.set(query, this.db.prepare(query));
    }
    return this.statements.get(query);
  }
  run(query: string, ...args: any[]) { return this.sql(query).run(...args); }
  get(query: string, ...args: any[]) { return this.sql(query).get(...args); }
  all(query: string, ...args: any[]) { return this.sql(query).all(...args); }
  tx<T>(action: () => T, write = true) {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  get revision() { return this.get("SELECT value FROM meta WHERE key='revision'").value as number; }
  bump() {
    return this.get("UPDATE meta SET value=value+1 WHERE key='revision' RETURNING value").value as number;
  }
  library(body: any) {
    const { source, library, title } = body;
    requireValue(body.protocol === 1, '采集协议不兼容，请更新 Zotero 插件。', 426);
    requireValue([source, library, body.epoch].every(safeIdentifier), '采集来源、库或流世代无效。');
    const id = publicLibraryId(source, library);
    this.run(`INSERT INTO libraries(source,library,id,title,last_seen) VALUES(?,?,?,?,?)
      ON CONFLICT(source,library) DO UPDATE SET last_seen=excluded.last_seen,
      title=CASE WHEN ? THEN excluded.title ELSE libraries.title END`,
      source, library, id, typeof title === 'string' && title.trim() ? title.trim().slice(0,300) : library,
      now(), typeof title === 'string' && !!title.trim() ? 1 : 0);
    return this.get('SELECT * FROM libraries WHERE id=?', id);
  }
  heartbeat(body: any) {
    const lib = this.library(body);
    const phase = ['正在导入','待对账','同步中','已同步'].includes(body.phase) ? body.phase : lib.phase;
    this.run('UPDATE libraries SET pending=?,phase=? WHERE id=?',
      Math.max(0, Number.isSafeInteger(body.pending) ? body.pending : 0),
      lib.epoch !== body.epoch && phase === '已同步' ? '待对账' : phase, lib.id);
    return { ackThrough: lib.epoch === body.epoch ? lib.ack : null, revision: this.revision };
  }
  applyBatch(body: any) {
    const { source, library, epoch, from, to, changes } = body;
    requireValue(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from, '序号范围无效。');
    checkChanges(changes);
    requireValue(changes.length <= to - from + 1, '变更数超过序号范围。');
    return this.tx(() => {
      const lib = this.library(body);
      if (lib.epoch !== epoch) {
        if (lib.epoch != null) throw new ApiError(409, '需要对账新流世代。', { snapshotRequired: true });
        if (from !== 1) throw new ApiError(409, '序号不连续。', { expectedSeq: 1 });
      }
      if (to <= lib.ack) return { ackThrough: lib.ack, revision: this.revision, changed: [] };
      if (from !== lib.ack + 1) throw new ApiError(409, '序号不连续。', { expectedSeq: lib.ack + 1 });
      const changed = this.apply(source, library, changes);
      this.run("UPDATE libraries SET epoch=?,ack=?,last_success=?,phase='已同步' WHERE id=?", epoch, to, now(), lib.id);
      return { ackThrough: to, revision: this.bump(), changed };
    });
  }
  snapshot(body: any) {
    const { source, library, epoch, token, action, part, through, changes } = body;
    requireValue(safeIdentifier(token), '对账标识无效。');
    return this.tx(() => {
      const lib = this.library(body);
      if (action === 'begin') {
        const current = this.get('SELECT * FROM snapshots WHERE token=?', token);
        if (current) {
          requireValue(current.source === source && current.library === library && current.epoch === epoch, '对账标识冲突。', 409);
          return { nextPart: current.part };
        }
        this.run('DELETE FROM snapshots WHERE source=? AND library=?', source, library);
        this.run('INSERT INTO snapshots(token,source,library,epoch,created) VALUES(?,?,?,?,?)', token, source, library, epoch, now());
        this.run("UPDATE libraries SET phase='待对账' WHERE id=?", lib.id);
        return { nextPart: 0 };
      }
      const snap = this.get('SELECT * FROM snapshots WHERE token=? AND source=? AND library=? AND epoch=?', token, source, library, epoch);
      if (action === 'commit' && !snap && lib.epoch === epoch && Number.isSafeInteger(through) && lib.ack >= through) {
        return { ackThrough: lib.ack, revision: this.revision, changed: [] };
      }
      requireValue(snap, '对账暂存不存在，请重新开始。', 409);
      if (action === 'part') {
        requireValue(Number.isSafeInteger(part) && part >= 0, '对账分片无效。');
        if (part < snap.part) return { nextPart: snap.part };
        if (part !== snap.part) throw new ApiError(409, '对账分片不连续。', { nextPart: snap.part });
        checkChanges(changes);
        for (const change of changes) {
          const prior = json(this.get('SELECT data FROM staged WHERE token=? AND key=?',token,change.key)?.data);
          let current = change;
          if (prior && !change.data && (change.op === 'trash' || change.op === 'restore')) {
            current = { ...prior,...change,data:{ ...prior.data,deleted:change.op === 'trash' } };
          }
          this.run(`INSERT INTO staged VALUES(?,?,?) ON CONFLICT(token,key) DO UPDATE SET data=excluded.data`,
            token,change.key,JSON.stringify(current));
        }
        this.run('UPDATE snapshots SET part=part+1 WHERE token=?', token);
        return { nextPart: part + 1 };
      }
      requireValue(action === 'commit' && Number.isSafeInteger(through) && through >= 0 && snap.part === part, '对账清单尚未完整。');
      requireValue(lib.epoch !== epoch || through >= lib.ack, '对账版本落后于已确认变更。', 409);
      const present = this.all('SELECT data FROM staged WHERE token=? ORDER BY key', token).map(row => json(row.data));
      const absent = this.all(`SELECT key,kind FROM objects o WHERE source=? AND library=? AND state!='deleted'
        AND NOT EXISTS (SELECT 1 FROM staged s WHERE s.token=? AND s.key=o.key)`, source, library, token);
      const changed = this.apply(source, library, [...present, ...absent.map(row => ({ ...row, op: 'delete' }))]);
      this.run('DELETE FROM snapshots WHERE token=?', token);
      this.run("UPDATE libraries SET epoch=?,ack=?,last_success=?,phase='已同步' WHERE id=?", epoch, through, now(), lib.id);
      return { ackThrough: through, revision: this.bump(), changed };
    });
  }
  getRaw(id: string) { return this.get('SELECT * FROM objects WHERE id=?', id); }
  row(id: string) { return hydrate(this.getRaw(id)); }
  root(id: string | null) {
    let row = id ? this.getRaw(id) : undefined;
    for (let depth = 0; row && depth < 5; depth++) {
      if (row.kind === 'item' || row.kind === 'note' || !row.parent) return row.id as string;
      row = this.getRaw(row.parent);
    }
    return null;
  }
  active(row: any) {
    const seen = new Set();
    while (row) {
      if (row.state !== 'active' || seen.has(row.id)) return false;
      if (!row.parent) return true;
      seen.add(row.id);
      row = this.getRaw(row.parent);
    }
    return false;
  }
  affected(id: string, updates: Set<string>) {
    const root = this.root(id);
    if (root) updates.add(root);
    for (const row of this.all(`WITH RECURSIVE kids(id) AS (SELECT id FROM objects WHERE parent=?
      UNION SELECT o.id FROM objects o JOIN kids k ON o.parent=k.id)
      SELECT o.id FROM kids JOIN objects o ON o.id=kids.id WHERE o.kind IN ('note','attachment')`, id)) {
      updates.add(row.id);
    }
  }
  apply(source: string, library: string, changes: Change[]) {
    const updates = new Set<string>();
    const changed = new Set<string>();
    let treeChanged = false;
    const merges = [];
    for (const change of changes) {
      const { key, kind, op } = change;
      const id = objectId(source, library, key);
      const previous = this.getRaw(id);
      if (!previous && op === 'delete') continue;
      const state = op === 'delete' ? 'deleted' : op === 'trash' || (op === 'upsert' && change.data?.deleted) ? 'trash' : 'active';
      const data = op === 'upsert' || change.data ? (change.data ?? {}) : json(previous?.data, {});
      const parentKey = op === 'upsert' || 'parent' in change ? change.parent : null;
      const parent = parentKey ? objectId(source, library, parentKey) : op === 'upsert' || 'parent' in change ? null : previous?.parent ?? null;
      const date = String(data.date ?? '');
      const yearMatch = date.match(/(?:^|[^\d])([12]\d{3})(?=\D|$)/);
      const year = yearMatch ? Number(yearMatch[1]) : null;
      const title = String(data.title ?? data.name ?? '').trim();
      const packed = JSON.stringify(data);
      if (previous && previous.state === state && previous.kind === kind && previous.parent === parent && previous.data === packed && !change.mergeTarget) continue;
      if (previous) this.affected(id, updates);
      this.run(`INSERT INTO objects VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,parent=excluded.parent,state=excluded.state,
          title=excluded.title,year=excluded.year,date_added=excluded.date_added,data=excluded.data`,
        id, source, library, key, kind, parent, state, title, year, data.dateAdded ? String(data.dateAdded) : null, packed);
      if (kind === 'collection') treeChanged = true;
      if (op === 'upsert' || change.data) {
        this.run('DELETE FROM membership WHERE object=?', id);
        for (const collection of Array.isArray(data.collections) ? new Set(data.collections) : []) {
          if (safeIdentifier(collection)) this.run('INSERT OR IGNORE INTO membership VALUES (?,?)', objectId(source, library, collection), id);
        }
      }
      if (kind === 'note') this.indexNote(this.row(id));
      if (change.mergeTarget) merges.push([id, objectId(source, library, change.mergeTarget)]);
      changed.add(id);
    }
    for (const [oldId, newId] of merges) {
      this.merge(oldId, newId);
      changed.add(newId);
    }
    if (treeChanged) for (const row of this.all("SELECT id FROM objects WHERE source=? AND library=? AND kind IN ('item','attachment','note')", source, library)) updates.add(row.id);
    for (const id of changed) this.affected(id, updates);
    for (const id of updates) this.reindex(id);
    return [...new Set([...changed, ...updates])];
  }
  merge(oldId: string, newId: string) {
    if (!this.getRaw(newId) || oldId === newId) return;
    const original = this.local(oldId);
    const target = this.local(newId);
    const fields = { ...target.fields };
    const conflicts: Record<string, any> = {};
    if (original.rating && target.rating && original.rating !== target.rating) conflicts.rating = [target.rating, original.rating];
    for (const [fieldId, value] of Object.entries(original.fields)) {
      if (!(fieldId in fields)) fields[fieldId] = value;
      else if (JSON.stringify(fields[fieldId]) !== JSON.stringify(value)) conflicts[fieldId] = [fields[fieldId], value];
    }
    this.run(`INSERT INTO local(id,revision,rating,fields) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,rating=excluded.rating,fields=excluded.fields`,
      newId, target.revision + 1, target.rating || original.rating, JSON.stringify(fields));
    this.run('INSERT OR REPLACE INTO merge_log VALUES (?,?,?)', oldId, newId, JSON.stringify(conflicts));
  }
  indexNote(row: any) {
    const parsed = readNote(String(row.data.html ?? row.data.note ?? ''), row.library, row.data.images ?? {});
    for (const raw of Array.isArray(row.data.relations) ? row.data.relations : []) {
      if (typeof raw !== 'string') continue;
      const target = parseTarget(raw, row.library);
      if (target) parsed.links.push({ ...target, kind: 'related', position: null });
    }
    this.run('INSERT OR REPLACE INTO note_render VALUES (?,?)', row.id, JSON.stringify(parsed));
    this.run('DELETE FROM note_links WHERE note=?', row.id);
    parsed.links.forEach((link, index) => {
      const target = objectId(row.source, link.library, link.key);
      const annotation = link.annotation ? objectId(row.source, link.library, link.annotation) : null;
      this.run('INSERT INTO note_links VALUES (?,?,?,?,?)', row.id, index, target, annotation, JSON.stringify(link));
    });
    this.updateNoteRules(row);
  }
  updateNoteRules(row: any) {
    this.run("DELETE FROM note_memberships WHERE note=? AND origin='rule'", row.id);
    const tags = new Set((Array.isArray(row.data.tags) ? row.data.tags : []).map((tag: any) => normalize(String(tag?.tag ?? tag))));
    for (const cat of this.defs('category')) {
      if (row.state === 'active' && cat.config.tags.some((tag: string) => tags.has(normalize(tag)))) {
        this.run("INSERT OR IGNORE INTO note_memberships VALUES (?,?,'rule')", row.id, cat.id);
      }
    }
  }
  local(id: string) {
    const row = this.get('SELECT * FROM local WHERE id=?', id);
    return { revision: row?.revision ?? 0, rating: row?.rating ?? 0, fields: json(row?.fields, {}), role: row?.role ?? null };
  }
  defs(family: string, includeArchived = false) {
    return this.all('SELECT * FROM defs WHERE family=? AND (? OR archived=0) ORDER BY rowid', family, Number(includeArchived))
      .map(row => ({ ...row, config: json(row.config, {}), archived: !!row.archived }));
  }
  def(family: string, id: string | null, body: any) {
    requireValue(family === 'field' || family === 'category', '定义类型无效。');
    const previous = id ? this.get('SELECT * FROM defs WHERE family=? AND id=?', family, id) : null;
    if (id && !previous) throw new ApiError(404, '找不到定义。');
    requireValue(body && typeof body === 'object' && !Array.isArray(body), '定义无效。');
    const name = typeof body.name === 'string' ? body.name.trim() : previous?.name;
    requireValue(name && name.length <= 100, '名称需在 1–100 个字符内。');
    const type = family === 'category' ? 'category' : previous?.type ?? (body.type || 'text');
    requireValue(type === 'category' || valueTypes.has(type), '字段类型无效。');
    requireValue(!previous || body.type == null || body.type === previous.type, '已有字段的类型不能变更。');
    const config = { ...json(previous?.config, {}), ...(body.config ?? {}) };
    if (family === 'category') {
      config.tags ??= [];
      requireValue(Array.isArray(config.tags) && config.tags.every((tag: any) => typeof tag === 'string'), '标签规则无效。');
      config.tags = [...new Set(config.tags.map((tag: string) => tag.trim()).filter(Boolean))];
      config.pinned = config.pinned === true;
    } else if (type === 'enum') {
      requireValue(Array.isArray(config.options) && config.options.every((option: any) => typeof option === 'string'), '请填写枚举选项。');
      config.options = [...new Set(config.options.map((option: string) => option.trim()).filter(Boolean))];
      requireValue(config.options.length > 0, '请填写枚举选项。');
    }
    const defId = id ?? randomUUID();
    const archived = 'archived' in body ? !!body.archived : !!previous?.archived;
    return this.tx(() => {
      this.run(`INSERT INTO defs VALUES (?,?,?,?,?,?,1)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,config=excluded.config,archived=excluded.archived,revision=defs.revision+1`,
        defId, family, name, type, JSON.stringify(config), Number(archived));
      if (family === 'category') {
        for (const row of this.all("SELECT * FROM objects WHERE kind='note'")) {
          this.updateNoteRules(hydrate(row));
          this.reindex(row.id);
        }
      } else if (previous) {
        for (const row of this.all("SELECT id FROM local WHERE json_type(fields, ?) IS NOT NULL", '$."' + defId + '"')) this.reindex(row.id);
      }
      return { id: defId, revision: this.bump() };
    });
  }
  patchLocal(id: string, body: any) {
    const row = this.row(id);
    requireValue(row && ['item','attachment'].includes(row.kind), '找不到可编辑对象。', 404);
    requireValue(body && typeof body === 'object' && !Array.isArray(body)
      && Object.keys(body).every(key => ['expectedRevision','rating','fields','role'].includes(key)), '只能修改本地字段。');
    return this.tx(() => {
      const current = this.local(id);
      if (body.expectedRevision !== current.revision) throw new ApiError(409, '此条目已修改，请根据最新值重试。', { current });
      const rating = 'rating' in body ? body.rating : current.rating;
      const role = 'role' in body ? body.role : current.role;
      requireValue(Number.isInteger(rating) && rating >= 0 && rating <= 3, '评分必须为 0–3 的整数。');
      requireValue(!('role' in body) || (row.kind === 'attachment' && (roles.has(role) || role === null)), '附件用途无效。');
      const fields = { ...current.fields };
      if ('fields' in body) {
        requireValue(body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields), '字段值无效。');
        const definitions = new Map(this.defs('field').map(field => [field.id, field]));
        for (const [key, value] of Object.entries(body.fields)) {
          const field = definitions.get(key);
          requireValue(field, '字段不存在或已归档。');
          if (value === null) delete fields[key];
          else {
            this.validateField(field, value);
            fields[key] = value;
          }
        }
      }
      const localRevision = current.revision + 1;
      this.run(`INSERT INTO local(id,revision,rating,fields,role) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,rating=excluded.rating,fields=excluded.fields,role=excluded.role`,
        id, localRevision, rating, JSON.stringify(fields), role);
      const root = this.root(id) ?? id;
      this.reindex(root);
      return { local: this.local(id), revision: this.bump(), changed: [...new Set([id, root])] };
    });
  }
  validateField(field: any, value: any) {
    const validDate = (date: any) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
    const type = field.type;
    const valid = type === 'text' ? typeof value === 'string' : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : type === 'date' ? validDate(value) : type === 'enum' ? field.config.options.includes(value)
        : Array.isArray(value) && value.length <= 200 && value.every(block => block && (block.type === 'text' ? typeof block.text === 'string'
          : block.type === 'image' && assetIdValid(block.assetId) && !!this.get('SELECT 1 FROM assets WHERE id=?', block.assetId)
          && (block.caption == null || typeof block.caption === 'string') && (block.alt == null || typeof block.alt === 'string')));
    requireValue(valid, '字段值与定义的类型不一致。');
  }
  setCategories(id: string, body: any) {
    requireValue(this.getRaw(id)?.kind === 'note', '找不到笔记。', 404);
    requireValue(Array.isArray(body.categoryIds), '类别集合无效。');
    return this.tx(() => {
      const current = this.local(id);
      if (current.revision !== body.expectedRevision) throw new ApiError(409, '分类已被修改。', { current, categories: this.categories(id) });
      const allowed = new Set(this.defs('category').map(row => row.id));
      requireValue(body.categoryIds.every((value: string) => allowed.has(value)), '类别不存在或已归档。');
      this.run("DELETE FROM note_memberships WHERE note=? AND origin='manual'", id);
      for (const cat of new Set<string>(body.categoryIds)) this.run("INSERT INTO note_memberships VALUES (?,?,'manual')", id, cat);
      this.run('INSERT INTO local(id,revision) VALUES (?,1) ON CONFLICT(id) DO UPDATE SET revision=local.revision+1', id);
      this.reindex(id);
      return { categories: this.categories(id), localRevision: current.revision + 1,
        revision: this.bump(), changed: [id, ...this.notePapers(id).map(x => x.id)] };
    });
  }
  categories(id: string) {
    return this.all(`SELECT d.id,d.name,m.origin FROM note_memberships m JOIN defs d ON d.id=m.category
      WHERE m.note=? AND d.archived=0 ORDER BY d.name,m.origin`, id);
  }
  collectionInfo(id: string) {
    const row = this.row(id);
    if (!row || row.kind !== 'collection' || !this.active(row)) return null;
    const trail = [row.title];
    const seen = new Set([row.id]);
    let parent = row.parent;
    while (parent && !seen.has(parent)) {
      const branch = this.getRaw(parent);
      if (!branch) break;
      trail.unshift(branch.title);
      seen.add(parent);
      parent = branch.parent;
    }
    return { id, parentId: row.parent, name: row.title, path: trail.join(' / '), libraryId: row.libraryId };
  }
  collectionPaths(id: string) {
    return this.all('SELECT collection FROM membership WHERE object=? ORDER BY collection', id)
      .map(row => this.collectionInfo(row.collection)).filter(Boolean);
  }
  collections() {
    return {
      revision: this.revision,
      libraries: this.all('SELECT id,title,phase,last_seen,last_success,pending,library FROM libraries ORDER BY title').map(row => ({
        ...row, phase: !row.last_seen || Date.now() - Date.parse(row.last_seen) > 26000 ? 'Zotero 离线' : row.phase,
      })),
      items: this.all("SELECT id FROM objects WHERE kind='collection' AND state='active' ORDER BY title,id").map(row => this.collectionInfo(row.id)).filter(Boolean),
      fields: this.defs('field'), categories: this.defs('category'),
    };
  }
  collectionIds(id: string, recursive: boolean) {
    if (!id) return [];
    if (!recursive) return [id];
    return this.all(`WITH RECURSIVE children(id) AS (SELECT ? UNION SELECT o.id FROM objects o JOIN children c ON o.parent=c.id
      WHERE kind='collection' AND state='active') SELECT id FROM children`, id).map(row => row.id);
  }
  itemFilter(filters: any, alias = 'o') {
    const where = [];
    const args = [];
    if (filters.libraryId) { where.push(`l.id=?`); args.push(filters.libraryId); }
    const ids = this.collectionIds(filters.collectionId, filters.recursive === true || filters.recursive === 'true');
    if (ids.length) {
      where.push(`EXISTS (SELECT 1 FROM membership m WHERE m.object=${alias}.id AND m.collection IN (${marks(ids)}))`);
      args.push(...ids);
    }
    if (filters.view === 'unfiled') {
      where.push(`NOT EXISTS(SELECT 1 FROM membership m JOIN objects c ON c.id=m.collection AND c.state='active' WHERE m.object=${alias}.id)`);
    }
    if (filters.rating !== '' && filters.rating != null) {
      requireValue(['0','1','2','3'].includes(String(filters.rating)), '评分筛选无效。');
      where.push('COALESCE(u.rating,0)=?');
      args.push(Number(filters.rating));
    }
    return { where, args };
  }
  listItems(filters: any) {
    const sorts: Record<string,string> = { year: 'COALESCE(o.year,0)', added: "COALESCE(o.date_added,'')",
      rating: 'COALESCE(u.rating,0)', title: "LOWER(o.title)" };
    const sort = sorts[filters.sort ?? 'added'] ?? sorts.added;
    const direction = filters.direction === 'asc' ? 'ASC' : 'DESC';
    const { where, args } = this.itemFilter(filters);
    where.unshift("(o.kind='item' OR (o.kind='attachment' AND o.parent IS NULL))", "o.state=?");
    args.unshift(filters.view === 'trash' ? 'trash' : 'active');
    const total = this.get(`SELECT count(*) AS n FROM objects o JOIN libraries l USING(source,library)
      LEFT JOIN local u ON u.id=o.id WHERE ${where.join(' AND ')}`, ...args).n;
    const cursor = unpackCursor(filters.cursor);
    if (cursor) {
      where.push(`(${sort} ${direction === 'ASC' ? '>' : '<'} ? OR (${sort}=? AND o.id>?))`);
      args.push(cursor[0], cursor[0], cursor[1]);
    }
    const limit = limitOf(filters.limit);
    const page = this.all(`SELECT o.*, ${sort} AS sortValue FROM objects o JOIN libraries l USING(source,library)
      LEFT JOIN local u ON u.id=o.id WHERE ${where.join(' AND ')} ORDER BY sortValue ${direction},o.id LIMIT ?`, ...args, limit + 1);
    return { items: page.slice(0,limit).map(row => this.summary(hydrate(row))),
      nextCursor: page.length > limit ? packCursor(page[limit - 1].sortValue, page[limit - 1].id) : null, revision: this.revision, total };
  }
  annotations(attachmentId: string, archived = false) {
    return this.all(`SELECT * FROM objects WHERE parent=? AND kind='annotation' AND state ${archived ? "!='deleted'" : "='active'"}
      ORDER BY json_extract(data,'$.sortIndex'),id`, attachmentId).map(row => {
      const annotation = hydrate(row);
      const { quote = '', comment = '', type, pageLabel } = annotation.data;
      const summary = firstLine(comment) || firstLine(quote) || [annotationType(type), pageLabel ? '第 ' + pageLabel + ' 页' : ''].filter(Boolean).join(' · ');
      return { id: row.id, key: row.key, ...annotation.data, summary, quotePreview: previewQuote(quote) };
    });
  }
  attachment(row: any, archived = false) {
    const local = this.local(row.id);
    const role = local.role ?? 'unmarked';
    const suggestion = /supp|补充|appendix/i.test(row.title) ? 'supplement' : /pdf/.test(row.data.mime ?? '') ? 'main' : null;
    return { ...row, role, suggestion, localRevision: local.revision, sourceUri: sourceURL(row), annotations: this.annotations(row.id, archived) };
  }
  attachments(row: any) {
    if (row.kind === 'attachment') return [this.attachment(row, row.state === 'trash')];
    const archived = row.state === 'trash';
    return this.all(`SELECT * FROM objects WHERE parent=? AND kind='attachment' AND state ${archived ? "!='deleted'" : "='active'"}`, row.id)
      .map(value => this.attachment(hydrate(value), archived)).sort((a,b) => (roleOrder(a.role) - roleOrder(b.role))
        || a.title.localeCompare(b.title,'zh') || a.id.localeCompare(b.id));
  }
  summary(row: any) {
    const local = this.local(row.id);
    const attachments = this.attachments(row);
    const notes = this.paperNotes(row.id);
    const noteCounts: Record<string, { child: number; all: number }> = {};
    for (const note of notes) for (const category of new Set<string>(note.categories.map((cat: any) => cat.id))) {
      const count = noteCounts[category] ??= { child: 0, all: 0 };
      count.all++;
      if (note.relation === 'child') count.child++;
    }
    return { id: row.id, kind: row.kind, title: row.title, libraryId: row.libraryId, year: row.year,
      date: row.data.date ?? '', dateAdded: row.date_added, publication: publication(row.data),
      creators: row.data.creators ?? [], itemType: row.data.itemType, state: row.state, local, noteCounts, noteCount: notes.length, childNoteCount: notes.filter(note => note.relation === 'child').length,
      attachmentCount: attachments.length, annotationCount: attachments.reduce((sum, att) => sum + att.annotations.length, 0),
      annotations: attachments.flatMap(att => att.annotations.slice(0, 6).map((annotation: any) => ({
        id: annotation.id, attachmentId: att.id, summary: annotation.summary, quotePreview: annotation.quotePreview,
        comment: annotation.comment, pageLabel: annotation.pageLabel, color: annotation.color, attachmentTitle: att.title,
      }))).slice(0, 9) };
  }
  card(id: string) {
    const row = this.row(id);
    requireValue(row && ['item','attachment'].includes(row.kind) && row.state !== 'deleted', '找不到文献或附件。', 404);
    return { ...this.summary(row), metadata: row.data.raw ?? row.data, collections: this.collectionPaths(id),
      attachments: this.attachments(row), notes: this.paperNotes(id), sourceUri: sourceURL(row),
      mergeConflicts: this.all('SELECT original,conflicts FROM merge_log WHERE target=?', id).map(r => ({ original: r.original, values: json(r.conflicts) })),
    };
  }
  paperNotes(id: string, childrenOnly = false) {
    const paper = this.row(id);
    const explicit = childrenOnly || !paper ? [] : (paper.data.relations ?? []).map((uri: string) => parseTarget(uri,paper.library))
      .filter(Boolean).map((link: any) => objectId(paper.source,link.library,link.key));
    const direct = "SELECT id FROM objects WHERE parent=? AND kind='note' AND state='active'";
    const related = `UNION SELECT note FROM note_links WHERE target=?
      UNION SELECT n.note FROM objects a INDEXED BY objects_parent CROSS JOIN note_links n ON n.target=a.id
        WHERE a.parent=? AND a.kind='attachment' AND a.state='active'`;
    const named = explicit.length ? `UNION SELECT id FROM objects WHERE id IN (${marks(explicit)})` : '';
    const candidates = this.all(`SELECT o.* FROM (${direct} ${childrenOnly ? '' : related} ${named}) matches
      CROSS JOIN objects o ON o.id=matches.id WHERE o.kind='note' AND o.state='active'
      ORDER BY json_extract(o.data,'$.dateModified') DESC,o.title,o.id`, id,...(childrenOnly ? [] : [id,id]),...explicit);
    return candidates.filter(row => this.active(row)).map(row => ({ ...this.noteSummary(hydrate(row)), relation: row.parent === id ? 'child' : 'cited_by_note' }));
  }
  notePapers(id: string) {
    const note = this.row(id);
    const ids = new Set<string>();
    if (note?.parent) {
      const root = this.root(note.parent);
      if (root) ids.add(root);
    }
    for (const link of this.all('SELECT target FROM note_links WHERE note=?', id)) {
      const root = this.root(link.target);
      if (root) ids.add(root);
    }
    if (note?.data.uri) {
      for (const row of this.all("SELECT o.id FROM objects o,json_each(o.data,'$.relations') r WHERE o.kind='item' AND r.value=?", note.data.uri)) ids.add(row.id);
    }
    return [...ids].map(key => this.row(key)).filter(row => row && row.kind === 'item' && this.active(row))
      .map(row => ({ id: row.id, title: row.title }));
  }
  noteSummary(row: any) {
    const parsed = json(this.get('SELECT parsed FROM note_render WHERE id=?', row.id)?.parsed, { blocks: [] });
    return { id: row.id, title: row.title, parentId: row.parent, libraryId: row.libraryId, modified: row.data.dateModified,
      excerpt: parsed.blocks[0]?.text ?? '', categories: this.categories(row.id), tags: row.data.tags ?? [] };
  }
  note(id: string) {
    const row = this.row(id);
    requireValue(row?.kind === 'note' && this.active(row), '找不到笔记。', 404);
    const parsed = json(this.get('SELECT parsed FROM note_render WHERE id=?', id)?.parsed, { html:'', blocks:[], text:'', resources:[] });
    const links = this.all(`SELECT n.*,o.title,o.kind,o.state,a.state AS annotationState FROM note_links n
      LEFT JOIN objects o ON o.id=n.target LEFT JOIN objects a ON a.id=n.annotation WHERE n.note=? ORDER BY n.idx`, id)
      .map(link => ({ ...json(link.data), targetId: link.state === 'active' ? link.target : null, targetKind: link.kind,
        title: link.title, annotationId: link.annotationState === 'active' ? link.annotation : null }));
    return { ...this.noteSummary(row), ...parsed, links, relatedPapers: this.notePapers(id),
      localRevision: this.local(id).revision, sourceUri: sourceURL(row) };
  }
  noteScope(row: any, filters: any) {
    if (!this.active(row)) return false;
    if (filters.independent === true || filters.independent === 'true') {
      if (row.parent) return false;
    }
    if (filters.libraryId && row.libraryId !== filters.libraryId) return false;
    if (filters.categoryId) {
      const categories = this.categories(row.id);
      if (filters.categoryId === 'uncategorized' ? categories.length > 0 : !categories.some(category => category.id === filters.categoryId)) return false;
    }
    if (filters.collectionId) {
      const valid = new Set(this.collectionIds(filters.collectionId, filters.recursive === true || filters.recursive === 'true'));
      if (![row.id, ...this.notePapers(row.id).map(p => p.id)].some(id => this.collectionPaths(id).some(c => valid.has(c.id)))) return false;
    }
    if (filters.paperId) return filters.relation === 'child' ? row.parent === filters.paperId : this.notePapers(row.id).some(p => p.id === filters.paperId);
    return true;
  }
  listNotes(filters: any) {
    const limit = limitOf(filters.limit);
    const cursor = unpackCursor(filters.cursor);
    let after = cursor?.[1] ?? '';
    const output = [];
    while (output.length <= limit) {
      const rows = this.all("SELECT * FROM objects WHERE kind='note' AND state='active' AND id>? ORDER BY id LIMIT 150", after);
      if (!rows.length) break;
      for (const value of rows) {
        const row = hydrate(value);
        if (this.noteScope(row, filters)) output.push(this.noteSummary(row));
        if (output.length > limit) break;
      }
      after = rows.at(-1).id;
    }
    return { items: output.slice(0,limit), nextCursor: output.length > limit ? packCursor('',output[limit-1].id) : null, revision: this.revision };
  }
  reindex(id: string) {
    this.run('DELETE FROM segments WHERE doc=?', id);
    this.run('DELETE FROM asset_refs WHERE owner=?', id);
    const row = this.row(id);
    if (!row || !this.active(row) || !['item','attachment','note'].includes(row.kind) || (row.kind === 'attachment' && row.parent)) return;
    const segment = (field: string, value: any, owner = id, location: any = null) => {
      if (value == null || value === '') return;
      const text = String(value);
      this.run('INSERT INTO segments(doc,owner,field,text,folded,location) VALUES (?,?,?,?,?,?)',
        id, owner, field, text, normalize(text), location ? JSON.stringify(location) : null);
    };
    const picture = (asset: string, owner: string, location: any) => {
      if (!assetIdValid(asset)) return;
      this.run('INSERT OR IGNORE INTO asset_refs VALUES (?,?)', asset, id);
      const value = this.get('SELECT name,ocr FROM assets WHERE id=?', asset);
      if (value) {
        segment('图片文件名',value.name,owner,location);
        segment('图片 OCR',value.ocr,owner,{ ...location, origin:'OCR' });
      }
    };
    segment('标题',row.title);
    for (const path of this.collectionPaths(id)) segment('分类',path.path);
    for (const tag of row.data.tags ?? []) segment('标签',tag.tag ?? tag);
    if (row.kind === 'note') {
      const parsed = json(this.get('SELECT parsed FROM note_render WHERE id=?',id)?.parsed, { text:'',resources:[],blocks:[] });
      segment('笔记正文',parsed.text,id,{ kind:'note' });
      for (const block of parsed.blocks) if (/^h[1-6]$/.test(block.tag)) segment('小节',block.text,id,{ kind:'note',paragraphId:block.id });
      for (const cat of this.categories(id)) segment('笔记类别',cat.name);
      for (const resource of parsed.resources) {
        segment('图片说明',resource.label);
        picture(resource.assetId,id,{kind:'note'});
      }
      return;
    }
    const local = this.local(id);
    segment('评分',local.rating);
    segment('出版物',publication(row.data));
    segment('原始日期',row.data.date);
    segment('年份',row.year);
    segment('添加日期',row.date_added);
    segment('本地添加日期',row.date_added && displayDate(row.date_added));
    for (const author of row.data.creators ?? []) {
      segment('作者',author.name || [author.firstName,author.lastName].filter(Boolean).join(' '));
      if (author.name == null && author.lastName && author.firstName) segment('作者',author.lastName + author.firstName);
    }
    for (const [field, value] of Object.entries(row.data.raw ?? {})) {
      if (['note','title','dateAdded','date','key','version'].includes(field)) continue;
      if (typeof value === 'string' || typeof value === 'number') segment(field,value);
    }
    for (const field of this.defs('field')) {
      const value = local.fields[field.id];
      if (value == null) continue;
      const location = { fieldId:field.id };
      segment('自定义字段名称',field.name,id,location);
      if (field.type !== 'rich') segment(field.name,value,id,location);
      else for (const [blockIndex,block] of value.entries()) {
        if (block.type === 'text') segment(field.name,block.text,id,{ ...location,blockIndex });
        else {
          segment(field.name,block.caption,id,{ ...location,blockIndex });
          segment('图片说明',block.alt,id,{ ...location,blockIndex });
          picture(block.assetId,id,{ ...location,blockIndex });
        }
      }
    }
    for (const att of this.attachments(row)) {
      const location = { attachmentId:att.id };
      segment('附件名',att.title,att.id,location);
      segment('附件用途',roleLabel(att.role),att.id,location);
      segment('附件备注',readNote(String(att.data.note ?? ''),row.library).text,att.id,location);
      for (const annotation of att.annotations) {
        const position = { ...location, annotationId:annotation.id, pageLabel:annotation.pageLabel };
        segment('批注',annotation.comment,annotation.id,position);
        segment('PDF 引文',annotation.quote,annotation.id,position);
        segment('页码',annotation.pageLabel,annotation.id,position);
        picture(annotation.assetId,annotation.id,position);
      }
    }
  }
  openSource(body: any) {
    requireValue(typeof body.id === 'string', '缺少源对象 ID。');
    let row = this.row(body.id);
    requireValue(row && this.active(row), '源对象已移除或暂不可用。', 404);
    let annotation = null;
    if (body.annotationId || row.kind === 'annotation') {
      annotation = row.kind === 'annotation' ? row : this.row(body.annotationId);
      if (row.kind === 'annotation') row = this.row(row.parent);
      requireValue(annotation && row?.kind === 'attachment' && annotation.kind === 'annotation' && annotation.parent === row.id
        && this.active(annotation), '注释与附件不匹配。');
    }
    const line = Number.isSafeInteger(body.line) && body.line >= 0 ? body.line : null;
    const url = sourceURL(row,annotation,line);
    return { url, status: url ? 'available' : 'unavailable', message: url ? null : '原文件或定位链接暂不可用。' };
  }
}

function checkChanges(changes: any) {
  requireValue(Array.isArray(changes) && changes.length <= 1000, '变更批次无效或过大。');
  for (const change of changes) {
    requireValue(change && safeIdentifier(change.key) && kinds.has(change.kind) && operations.has(change.op), '变更对象无效。');
    requireValue(change.parent == null || (safeIdentifier(change.parent) && change.parent !== change.key), '父对象无效。');
    requireValue(!change.mergeTarget || safeIdentifier(change.mergeTarget), '合并目标无效。');
    requireValue(change.op !== 'upsert' || change.data && typeof change.data === 'object' && !Array.isArray(change.data), '缺少当前对象状态。');
  }
}
function hydrate(row: any) {
  return row ? { ...row, data: json(row.data, {}), libraryId: publicLibraryId(row.source,row.library) } : null;
}
export const marks = (values: any[]) => values.map(() => '?').join(',');
export const limitOf = (limit: any) => Math.max(1,Math.min(120,Number.parseInt(limit,10) || 50));
export const packCursor = (sort: any, id: string) => Buffer.from(JSON.stringify([sort,id])).toString('base64url');
export function unpackCursor(cursor: string | undefined) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor,'base64url').toString());
    if (Array.isArray(parsed) && parsed.length === 2 && ['string','number'].includes(typeof parsed[0]) && typeof parsed[1] === 'string') return parsed;
  } catch { /* Report an invalid cursor. */ }
  throw new ApiError(422,'分页游标无效。');
}
function roleOrder(role: string) { return ['main','supplement','data','unmarked'].indexOf(role); }
export function roleLabel(role: string) {
  return ({ main:'正文', supplement:'补充材料', data:'数据', unmarked:'未标记' } as Record<string,string>)[role] ?? role;
}
function annotationType(type: string) {
  return ({ image:'图像批注', ink:'手绘', note:'便签', text:'文字批注', underline:'下划线', highlight:'高亮' } as Record<string,string>)[type] ?? '批注';
}
export function publication(data: any) {
  if (data.itemType === 'conferencePaper') return data.proceedingsTitle ?? data.publicationTitle ?? '';
  if (data.itemType === 'bookSection') return data.bookTitle ?? data.publicationTitle ?? '';
  return data.publicationTitle ?? data.publication ?? data.bookTitle ?? data.proceedingsTitle ?? '';
}
const displayDate = (date: string) => {
  const value = new Date(date.replace(' ','T') + (/Z$|[+-]\d\d:\d\d$/.test(date) ? '' : 'Z'));
  return Number.isNaN(value.getTime()) ? '' : new Intl.DateTimeFormat('sv-SE').format(value);
};
