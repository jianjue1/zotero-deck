import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ApiError, assetIdValid, hash, requireValue } from './model.ts';
import { Store } from './store.ts';
import { searchPage } from './search.ts';

const run = promisify(execFile);
export async function exportSnapshot(store: Store, directory: string, output: string, request: any,
  cancel: () => boolean, progress: (value: any) => void) {
  requireValue(['all','collection','search'].includes(request.scope), '导出范围无效。');
  requireValue(!request.format || request.format === 'zip-jsonl', '导出格式无效。');
  requireValue(request.scope !== 'collection' || typeof request.collectionId === 'string' && !!store.collectionInfo(request.collectionId), '分类不存在。');
  const check = () => { if (cancel()) throw new ApiError(499,'导出已取消。'); };
  const temporary = output + '.part.zip';
  const stage = output + '.stage';
  mkdirSync(stage,{recursive:true});
  store.db.exec('BEGIN');
  try {
    const revision = store.revision;
    const filters = request.scope === 'collection' ? { collectionId:request.collectionId,recursive:request.recursive } : {};
    const papers = new Set<string>(), notes = new Set<string>(), attachments = new Set<string>();
    const add = (record: any) => (record.kind === 'item' ? papers : record.kind === 'note' ? notes : attachments).add(record.id);
    if (request.scope === 'search') {
      let cursor = null;
      do {
        check();
        const page = searchPage(store,{ ...request.search,cursor,limit:120 },cancel,1500);
        page.items.forEach(add);
        cursor = page.nextCursor;
      } while (cursor);
    } else {
      let cursor = null;
      do {
        check();
        const page = store.listItems({ ...filters,cursor,limit:120 });
        page.items.forEach(add);
        cursor = page.nextCursor;
      } while (cursor);
      cursor = null;
      do {
        check();
        const page = store.listNotes({ ...filters,cursor,limit:120 });
        page.items.forEach(record => notes.add(record.id));
        cursor = page.nextCursor;
      } while (cursor);
    }
    progress({phase:'正在写入',done:0,total:papers.size+notes.size+attachments.size});
    const structure = store.collections();
    const fieldDefs = store.defs('field',true);
    const assets = new Map<string,any>();
    const missing: any[] = [];
    const usedPapers = new Set([...papers]);
    const includedTargets = new Set([...papers,...notes,...attachments]);
    const mark = (id: string, range: Set<string>) => ({ id,inScope:range.has(id) });
    const addAsset = (id: string, ownerId: string, hint?: string) => {
      if (assetIdValid(id)) assets.set(id,store.get('SELECT * FROM assets WHERE id=?',id));
      else if (hint) missing.push({ ownerId,reference:hint,reason:'源图片暂不可用' });
    };
    const extendedAttachments = (values: any[]) => values.map(attachment => {
      includedTargets.add(attachment.id);
      return { id:attachment.id,title:attachment.title,role:attachment.role,linkMode:attachment.data.linkMode,
      fileName:attachment.data.filename,mime:attachment.data.mime,available:attachment.data.available,
      sourceUri:attachment.sourceUri,note:attachment.data.note ?? '',
      annotations:attachment.annotations.map((annotation: any) => {
        includedTargets.add(annotation.id);
        if (annotation.assetId || ['image','ink'].includes(annotation.type)) addAsset(annotation.assetId,annotation.id,'annotation-image');
        const { quotePreview,summary,key,...full } = annotation;
        return full;
      }),
      };
    });
    if (request.scope !== 'search') for (const id of papers) for (const note of store.paperNotes(id)) {
      notes.add(note.id);
      includedTargets.add(note.id);
    }
    let done = 0;
    const counts: Record<string,number> = {};
    async function writeRecords(name: string, ids: Set<string>, create: (id: string) => any) {
      const stream = createWriteStream(join(stage,name),{encoding:'utf8'});
      let failed: Error | null = null;
      stream.on('error',error => { failed = error; });
      try {
        for (const id of ids) {
          check();
          if (failed) throw failed;
          const line = JSON.stringify(create(id)) + '\n';
          if (!stream.write(line)) await once(stream,'drain');
          if (++done % 50 === 0) progress({phase:'正在写入',done,total:papers.size+notes.size+attachments.size});
        }
        stream.end();
        await once(stream,'finish');
      } catch (error) {
        stream.destroy();
        throw error;
      }
      counts[name] = ids.size;
    }
    await writeRecords('papers.jsonl',papers,id => {
      const card = store.card(id);
      const fields = fieldDefs.filter(def => def.id in card.local.fields).map(def => {
        const value = card.local.fields[def.id];
        if (def.type === 'rich') for (const block of value) if (block.type === 'image') addAsset(block.assetId,id);
        return { id:def.id,name:def.name,type:def.type,value };
      });
      return { id,title:card.title,authors:card.creators,originalDate:card.date,year:card.year,publication:card.publication,
        dateAdded:card.dateAdded,libraryId:card.libraryId,collections:card.collections,rating:card.local.rating,metadata:card.metadata,
        sourceUri:card.sourceUri,fields,attachments:extendedAttachments(card.attachments),
        noteRefs:card.notes.map((note: any) => ({ ...mark(note.id,notes),relation:note.relation })) };
    });
    await writeRecords('standalone-attachments.jsonl',attachments,id => {
      const card = store.card(id);
      return { ...extendedAttachments(card.attachments)[0],libraryId:card.libraryId,collections:card.collections };
    });
    await writeRecords('notes.jsonl', notes,id => {
      const note = store.note(id);
      for (const res of note.resources) addAsset(res.assetId,id,res.key || 'embedded-image');
      return { noteId:id,title:note.title,libraryId:note.libraryId,parentId:note.parentId,parent:note.parentId ? mark(note.parentId,usedPapers) : null,
        relatedPaperIds:note.relatedPapers.map(paper => paper.id),relatedPapers:note.relatedPapers.map(paper => mark(paper.id,usedPapers)),
        categoryIds:[...new Set(note.categories.map(cat => cat.id))],text:note.text,blocks:note.blocks,html:note.html,
        links:note.links.map((link: any) => ({ ...link,inScope:link.targetId ? includedTargets.has(link.targetId) : false })),
        resources:note.resources,sourceUri:note.sourceUri,tags:note.tags,modified:note.modified };
    });
    const resources = [];
    if (assets.size) mkdirSync(join(stage,'assets'));
    for (const [id,asset] of assets) {
      check();
      const file = join(directory,'assets',id);
      if (!asset || !existsSync(file) || hash(readFileSync(file)) !== id) {
        missing.push({ assetId:id,reason:'资源缺失或校验失败' });
        continue;
      }
      const ext = String(asset.mime).split('/')[1].replace('jpeg','jpg');
      const path = 'assets/' + id + '.' + ext;
      copyFileSync(file,join(stage,path));
      resources.push({ assetId:id,mime:asset.mime,hash:id,path,width:asset.width,height:asset.height });
    }
    const included = new Set([...papers,...notes,...attachments].map(id => store.row(id)?.libraryId));
    if (request.scope === 'collection') included.add(store.collectionInfo(request.collectionId).libraryId);
    if (request.scope === 'all') for (const lib of structure.libraries) included.add(lib.id);
    const libraries = structure.libraries.filter(lib => included.has(lib.id)).map(lib => ({ id:lib.id,title:lib.title }));
    writeFileSync(join(stage,'structure.json'),JSON.stringify({
      collections:structure.items.filter(item => included.has(item.libraryId)),fieldDefs, noteCategories:store.defs('category',true),
    },null,2));
    writeFileSync(join(stage,'manifest.json'),JSON.stringify({
      schemaVersion:1, exportedAt:new Date().toISOString(), sourceLibraries:libraries, revision, scope:request,
      timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone, counts, searchComplete:true, missingResources:missing, assets:resources,
    },null,2));
    store.db.exec('COMMIT');
    check();
    progress({phase:'正在打包',done,total:done});
    await run('zip',['-q','-r',temporary,'.'],{cwd:stage});
    check();
    await run('unzip',['-tq',temporary]);
    check();
    renameSync(temporary,output);
    return { revision,counts,missing:missing.length };
  } finally {
    if (store.db.isTransaction) store.db.exec('ROLLBACK');
    rmSync(temporary,{force:true});
    rmSync(stage,{recursive:true,force:true});
  }
}
