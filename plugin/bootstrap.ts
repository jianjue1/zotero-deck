type SourceChange = { op: string; kind: string; key: string; parent?: string | null; data?: any; mergeTarget?: string };
type Stream = { epoch: string; seq: number; ack: number; keys: Record<string, any>; queue: { seq: number; change: SourceChange }[]; reconcile: boolean };
const pluginId = 'desk-collector@local.zoterodesk';
const addressPref = 'extensions.zotero-desk.address';
const pairPref = 'extensions.zotero-desk.pair';
const statePath = () => PathUtils.join(Zotero.Profile.dir,'zotero-desk-collector.json');
const libraryKey = (library: any) => library.libraryType === 'group' ? 'group-' + library.groupID : 'personal';
let state: { source: string; account: string; streams: Record<string,Stream> };
let listener: string;
let menuId: string;
let timer: any, scheduled: any;
let running = false, stopped = true;
let capture = Promise.resolve();
let persists = Promise.resolve();
let lastAssetPass = 0;
let lastFullScan = Date.now();
const resources = new Map<number,any>();
const assetCache = new Map<string,{fingerprint:string,id:string}>();

async function startup() {
  await Zotero.initializationPromise;
  stopped = false;
  const currentIdentity = identity();
  try {
    state = JSON.parse(await IOUtils.readUTF8(statePath()));
    if (!state.source || !state.streams || state.account !== currentIdentity
      || !Object.values(state.streams).every(validStream)) throw new Error('state');
  } catch {
    state = { source:crypto.randomUUID(),account:currentIdentity,streams:{} };
  }
  for (const stream of Object.values(state.streams)) stream.reconcile = true;
  listener = Zotero.Notifier.registerObserver({
    notify(action: string,type: string,ids: Array<number|string>,extra: any) {
      if (stopped) return;
      capture = capture.then(() => observe(action,type,ids,extra)).catch(() => {
        for (const stream of Object.values(state.streams)) stream.reconcile = true;
        Zotero.debug('Zotero Desk: source event requires reconciliation');
      });
      return capture;
    },
  },['item','collection','collection-item','item-tag','group'],'zotero-desk');
  menuId = Zotero.MenuManager.registerMenu({
    menuID:'zotero-desk-connection',pluginID:pluginId,target:'main/menubar/tools',
    menus:[{ menuType:'menuitem',onShowing(_event: any, context: any) {
      const item = context.menuElem;
      item?.setAttribute('label','Zotero Desk…');
    },onCommand:() => configure() }],
  });
  await persist();
  timer = setInterval(() => void flush(),10000);
  schedule();
}
function shutdown() {
  stopped = true;
  if (listener) Zotero.Notifier.unregisterObserver(listener);
  if (menuId) Zotero.MenuManager.unregisterMenu(menuId);
  clearInterval(timer);
  clearTimeout(scheduled);
  scheduled = null;
}
function identity() {
  const existing = Zotero.Users.getCurrentUserID?.();
  if (existing) return 'user-' + existing;
  return 'local-' + (Zotero.Users.getLocalUserKey?.() ?? 'default');
}
function validStream(stream: any) {
  return stream && typeof stream.epoch === 'string' && stream.keys && Number.isSafeInteger(stream.seq)
    && Number.isSafeInteger(stream.ack) && stream.seq >= stream.ack && Array.isArray(stream.queue)
    && stream.queue.length === stream.seq - stream.ack && stream.queue.every((event: any,i: number) =>
      event && event.seq === stream.ack + i + 1 && event.change && typeof event.change.key === 'string');
}
function persist() {
  const saved = JSON.stringify(state);
  const pending = persists.catch(() => {}).then(async () => {
    await IOUtils.writeUTF8(statePath(),saved,{tmpPath:statePath() + '.tmp'});
    await IOUtils.setPermissions(statePath(),0o600);
  });
  persists = pending;
  return pending;
}
function currentConfig() {
  const address = (Zotero.Prefs.get(addressPref,true) || 'http://127.0.0.1:27183').replace(/\/$/,'');
  const code = Zotero.Prefs.get(pairPref,true) || '';
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(address) || !/^[a-f0-9]{64}$/.test(code)) return null;
  return { address,code };
}
function configure() {
  const win = Zotero.getMainWindow();
  const config = currentConfig();
  const address = { value:config?.address ?? 'http://127.0.0.1:27183' };
  if (!Services.prompt.prompt(win,'Zotero Desk','请输入本机应用的地址',address,null,{})) return;
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(address.value.trim())) {
    Services.prompt.alert(win,'Zotero Desk','地址必须为 http://127.0.0.1:端口。');
    return;
  }
  const code = { value:config?.code ?? '' };
  if (!Services.prompt.promptPassword(win,'Zotero Desk','请粘贴应用「同步状态」中的配对码',code,null,{})) return;
  if (!/^[a-f0-9]{64}$/.test(code.value.trim())) {
    Services.prompt.alert(win,'Zotero Desk','配对码格式无效。');
    return;
  }
  if (config?.address !== address.value.trim().replace(/\/$/,'') || config?.code !== code.value.trim()) {
    for (const stream of Object.values(state.streams)) stream.reconcile = true;
    assetCache.clear();
  }
  Zotero.Prefs.set(addressPref,address.value.trim().replace(/\/$/,''),true);
  Zotero.Prefs.set(pairPref,code.value.trim(),true);
  void flush();
}
function streamFor(library: any) {
  return state.streams[libraryKey(library)] ??= {epoch:crypto.randomUUID(),seq:0,ack:0,keys:{},queue:[],reconcile:true};
}
function libraries() { return Zotero.Libraries.getAll().filter((library: any) => ['user','group'].includes(library.libraryType)); }
function schedule() {
  if (scheduled || stopped) return;
  scheduled = setTimeout(() => { scheduled = null; void flush(); },400);
}
function enqueue(stream: Stream,change: SourceChange) {
  stream.queue.push({seq:++stream.seq,change});
}
async function observe(action: string,type: string,ids: Array<number|string>,extra: any) {
  if (type === 'group') {
    if (action === 'delete' && currentConfig()) {
      for (const id of ids) {
        const key = 'group-' + id;
        if (state.streams[key]) state.streams[key].reconcile = true;
      }
    }
    schedule();
    return;
  }
  if (!['add','modify','delete','trash','remove','refresh'].includes(action)) return;
  const manager = type === 'collection' ? Zotero.Collections : Zotero.Items;
  for (const id of ids) {
    const parts = String(id).split('-');
    const numericId = Number(type === 'collection-item' ? parts[1] : parts[0]);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) continue;
    const keyName = (type === 'collection' ? 'c' : 'i') + numericId;
    const sourceDeleted = action === 'delete' && (type === 'item' || type === 'collection');
    const object = sourceDeleted ? null : await manager.getAsync(numericId);
    const metadata = extra?.[id];
    const library = object?.library ?? Zotero.Libraries.get(metadata?.libraryID);
    if (!library || !['user','group'].includes(library.libraryType)) continue;
    const stream = streamFor(library);
    if (object) {
      const change = encode(object,type === 'collection');
      if (!change) continue;
      stream.keys[keyName] = { key:change.key,kind:change.kind,parent:change.parent };
      enqueue(stream,change);
      if (change.kind === 'item' && object.getRelations) {
        for (const oldUri of object.getRelationsByPredicate(Zotero.Relations.replacedItemPredicate) || []) {
          const oldKey = oldUri.match(/\/items\/([A-Z0-9]+)$/)?.[1];
          if (!oldKey || oldKey === change.key) continue;
          const old = await Zotero.Items.getByLibraryAndKeyAsync(library.libraryID,oldKey);
          if (old?.deleted) enqueue(stream,{op:'trash',kind:'item',key:oldKey,mergeTarget:change.key});
        }
      }
    } else if (sourceDeleted && metadata?.key) {
      const values = stream.keys[keyName];
      enqueue(stream,{ op:'delete',kind:values?.kind ?? (type === 'collection' ? 'collection' : 'item'),key:metadata.key,parent:values?.parent ?? null });
      delete stream.keys[keyName];
    }
  }
  await persist();
  schedule();
}
function encode(object: any, collection = false): SourceChange | null {
  if (collection) return { op:'upsert',kind:'collection',key:object.key,parent:object.parentKey || null,
    data:{ name:object.name,deleted:!!object.deleted } };
  if (object.isEmbeddedImageAttachment()) {
    if (object.parentItemID) resources.set(object.parentItemID,true);
    return null;
  }
  const raw = object.toJSON({skipStorageProperties:true});
  const kind = object.isAnnotation() ? 'annotation' : object.isNote() ? 'note' : object.isAttachment() ? 'attachment' : 'item';
  const base = { op:'upsert',kind,key:object.key,parent:object.parentKey || null };
  const relationURIs = raw.relations?.['dc:relation'] ?? [];
  const data = { title:raw.title ?? (kind === 'note' ? object.getNoteTitle() : ''), deleted:!!object.deleted, dateAdded:raw.dateAdded,
    dateModified:raw.dateModified, tags:raw.tags ?? [], collections:raw.collections ?? [],
    relations:Array.isArray(relationURIs) ? relationURIs : [relationURIs], uri:Zotero.URI.getItemURI(object) };
  if (kind === 'annotation') {
    const type = raw.annotationType;
    const imageRef = resourceKey(object.key,object.libraryID);
    if (['image','ink'].includes(type) && !assetCache.has(imageRef)) resources.set(object.id,true);
    let position = null;
    try { position = JSON.parse(raw.annotationPosition); } catch { /* Preserve the original position string. */ }
    return { ...base,data:{ ...data,type,comment:raw.annotationComment ?? '',quote:raw.annotationText ?? '',
      pageLabel:raw.annotationPageLabel,sortIndex:raw.annotationSortIndex,color:raw.annotationColor,
      assetId:assetCache.get(imageRef)?.id ?? null,position,rawPosition:raw.annotationPosition } };
  }
  if (kind === 'note') {
    const images: Record<string,string> = {};
    const html = raw.note ?? '';
    const matches = html.matchAll(/data-(?:attachment|image)-key=["']([A-Z0-9]{8})["']/g);
    for (const match of matches) {
      const image = assetCache.get(resourceKey(match[1],object.libraryID));
      if (image) images[match[1]] = image.id;
      else resources.set(object.id,true);
    }
    return { ...base,data:{ ...data,html,images } };
  }
  if (kind === 'attachment') {
    let available = raw.linkMode === 'linked_url' ? !!raw.url : object.fileExistsCached?.();
    if (available === null || available === undefined) {
      resources.set(object.id,true);
      available = null;
    }
    return { ...base,data:{ ...data,mime:raw.contentType,linkMode:raw.linkMode,filename:raw.filename,
      available,note:raw.note ?? '',url:raw.url } };
  }
  delete raw.path;
  return { ...base,data:{ ...data,itemType:raw.itemType,date:raw.date,creators:raw.creators ?? [],publicationTitle:raw.publicationTitle,
    proceedingsTitle:raw.proceedingsTitle,bookTitle:raw.bookTitle,raw } };
}
function resourceKey(key:string,libraryId:number) { return libraryId + ':' + key; }
async function request(path: string,payload: any,binary?: Uint8Array,name?: string) {
  const config = currentConfig();
  if (!config) throw new Error('pairing');
  const headers = { Authorization:'Bearer ' + config.code,
    'Content-Type':binary ? 'application/octet-stream' : 'application/json', ...(name ? {'X-Filename':encodeURIComponent(name)} : {}) };
  const response = await Zotero.HTTP.request('POST',config.address + '/v1/sync/' + path,{
    headers, body:binary ? binary.buffer.slice(binary.byteOffset,binary.byteOffset+binary.byteLength) : JSON.stringify(payload),
    responseType:'json', successCodes:[200,201,401,409,422,426], timeout:9000, errorDelayMax:0, anon:true, logBodyLength:0,
  });
  if (response.status >= 400) {
    const error = new Error('http-' + response.status) as Error & {status?:number;payload?:any};
    error.status = response.status;
    error.payload = response.response;
    throw error;
  }
  return response.response;
}
function protocol(library: any,stream: Stream) {
  return {protocol:1,source:state.source,library:libraryKey(library),title:library.name,epoch:stream.epoch};
}
function ack(stream: Stream,through: number) {
  if (!Number.isSafeInteger(through) || through < stream.ack || through > stream.seq) throw new Error('invalid-ack');
  stream.ack = through;
  stream.queue = stream.queue.filter(event => event.seq > through);
  return persist();
}
function collapse(entries: Stream['queue']) {
  const values = new Map<string,SourceChange>();
  for (const {change} of entries) {
    const prior = values.get(change.key);
    if (prior?.data && !change.data && change.mergeTarget) values.set(change.key,{...prior,mergeTarget:change.mergeTarget});
    else values.set(change.key,change);
  }
  return [...values.values()];
}
async function reconcile(library: any,stream: Stream) {
  const metadata = protocol(library,stream);
  const token = crypto.randomUUID();
  await request('snapshots',{...metadata,action:'begin',token});
  let part = 0;
  const start = stream.seq;
  const stage = async (changes: SourceChange[]) => {
    if (stopped) throw new Error('stop');
    if (!changes.length) return;
    await request('snapshots',{...metadata,action:'part',token,part,changes});
    part++;
  };
  const collections = Zotero.Collections.getByLibrary(library.libraryID,true,true);
  for (let i=0;i<collections.length;i+=150) {
    const changes = collections.slice(i,i+150).map((collection: any) => {
      const change = encode(collection,true);
      stream.keys['c'+collection.id] = {key:change.key,kind:change.kind,parent:change.parent};
      return change;
    });
    await stage(changes);
  }
  const ids = await Zotero.Items.getAll(library.libraryID,false,true,true);
  for (let i=0;i<ids.length;i+=125) {
    const objects = await Zotero.Items.getAsync(ids.slice(i,i+125));
    const changes = [];
    for (const item of objects) {
      const change = encode(item);
      if (!change) continue;
      stream.keys['i'+item.id] = {key:change.key,kind:change.kind,parent:change.parent};
      changes.push(change);
    }
    await stage(changes);
  }
  await capture;
  const target = stream.seq;
  const events = stream.queue.filter(event => event.seq > start && event.seq <= target);
  for (let i=0;i<events.length;i+=125) await stage(collapse(events.slice(i,i+125)));
  const result = await request('snapshots',{...metadata,action:'commit',token,part,through:target});
  stream.reconcile = false;
  await ack(stream,result.ackThrough);
}
async function flush() {
  if (running || stopped || !currentConfig()) return;
  running = true;
  try {
    await capture;
    if (state.account !== identity()) {
      state = {source:crypto.randomUUID(),account:identity(),streams:{}};
      assetCache.clear();
      await persist();
    }
    if (Date.now() - lastFullScan > 30*60*1000) {
      for (const stream of Object.values(state.streams)) stream.reconcile = true;
      lastFullScan = Date.now();
    }
    const currentLibraries = libraries();
    for (const library of currentLibraries) {
      if (stopped) return;
      const stream = streamFor(library);
      const metadata = protocol(library,stream);
      const heartbeat = await request('heartbeat',{...metadata,pending:stream.queue.length,
        phase:stream.reconcile ? '正在导入' : stream.queue.length ? '同步中' : '已同步'});
      if (stream.reconcile || heartbeat.ackThrough === null || heartbeat.ackThrough < stream.ack || heartbeat.ackThrough > stream.seq) {
        if (heartbeat.ackThrough > stream.seq) {
          stream.epoch = crypto.randomUUID();
          await persist();
        }
        await reconcile(library,stream);
      } else if (heartbeat.ackThrough > stream.ack) await ack(stream,heartbeat.ackThrough);
      while (stream.queue.length && !stopped) {
        const batch = stream.queue.slice(0,125);
        try {
          const result = await request('batches',{...protocol(library,stream),from:batch[0].seq,to:batch.at(-1).seq,changes:collapse(batch)});
          await ack(stream,result.ackThrough);
        } catch (error) {
          if (error.status === 409) stream.reconcile = true;
          throw error;
        }
      }
    }
    if (Date.now() - lastAssetPass > 1000 && resources.size) {
      lastAssetPass = Date.now();
      await sendResources();
    }
  } catch (error) {
    Zotero.debug('Zotero Desk: sync deferred (' + (error.status ?? error.name ?? 'error') + ')');
  } finally {
    running = false;
  }
}
async function uploadImage(key: string, libraryId: number, path: string) {
  if (!path || !await IOUtils.exists(path)) return false;
  const stat = await IOUtils.stat(path);
  if (stat.size > 20*1024*1024) return false;
  const fingerprint = stat.size + ':' + stat.lastModified;
  const ref = resourceKey(key,libraryId);
  if (assetCache.get(ref)?.fingerprint === fingerprint) return false;
  const result = await request('assets',null,await IOUtils.read(path),PathUtils.filename(path));
  assetCache.set(ref,{ fingerprint,id:result.assetId });
  return true;
}
async function sendResources() {
  for (const id of [...resources.keys()].slice(0,12)) {
    resources.delete(id);
    try {
      const item = await Zotero.Items.getAsync(id);
      if (!item || item.deleted) continue;
      let changed = false;
      if (item.isNote()) {
        for (const match of item.getNote().matchAll(/data-(?:attachment|image)-key=["']([A-Z0-9]{8})["']/g)) {
          const image = await Zotero.Items.getByLibraryAndKeyAsync(item.libraryID,match[1]);
          if (image?.isEmbeddedImageAttachment()) changed = await uploadImage(image.key,item.libraryID,await image.getFilePathAsync()) || changed;
        }
      } else if (item.isAnnotation()) {
        changed = await uploadImage(item.key,item.libraryID,Zotero.Annotations.getCacheImagePath(item));
      } else if (item.isFileAttachment()) {
        const previous = item.fileExistsCached();
        changed = await item.fileExists() !== previous;
      }
      if (changed) {
        const current = encode(item);
        if (current) enqueue(streamFor(item.library),current);
      }
    } catch (error) {
      if (!error.status || error.status >= 500 || error.status === 401) resources.set(id,true);
    }
  }
  await persist();
  if (Object.values(state.streams).some(stream => stream.queue.length)) schedule();
}
