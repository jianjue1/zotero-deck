import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { stripTypeScriptTypes } from 'node:module';
import { ApiError, assetIdValid, hash, requireValue } from './model.ts';
import { Store } from './store.ts';
import { assetProcessor, saveAsset } from './assets.ts';
import { seed } from './demo.ts';

const root = fileURLToPath(new URL('../',import.meta.url));
const { version } = JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const demo = process.argv.includes('--demo');
const port = Number(process.env.ZOTERO_DESK_PORT ?? '27183');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效。');
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const directory = resolve(process.env.ZOTERO_DESK_HOME ?? join(homedir(),'Library','Application Support',demo ? 'Zotero Desk Demo' : 'Zotero Desk'));
const workspaceId = hash(directory);
const session = randomBytes(32).toString('hex');
const csrf = randomBytes(32).toString('hex');
const database = join(directory,'library.sqlite');
const streams = new Set<any>();
const jobs = new Map<string,any>();

async function runningDesk() {
  try {
    const options = { signal:AbortSignal.timeout(2000),redirect:'error' as const };
    const page = await fetch(origin,options);
    const cookie = /^desk=[a-f0-9]{64}(?=;|$)/.exec(page.headers.get('set-cookie') ?? '')?.[0];
    await page.body?.cancel();
    if (!page.ok || !cookie) return null;
    const status = await fetch(origin + '/v1/session',{ ...options,headers:{cookie} });
    if (!status.ok) { await status.body?.cancel(); return null; }
    const info = await status.json();
    if (typeof info.demo !== 'boolean' || !/^[a-f0-9]{64}$/.test(info.csrf)) return null;
    return info;
  } catch {
    return null;
  }
}

async function reportListenError(error: NodeJS.ErrnoException) {
  if (error.code !== 'EADDRINUSE') {
    console.error('本机服务未能绑定回环地址。',error.code);
    return 1;
  }
  const running = await runningDesk();
  const sameWorkspace = running?.workspaceId === workspaceId
    || (!running?.workspaceId && !process.env.ZOTERO_DESK_HOME);
  if (running?.demo === demo && sameWorkspace) {
    const runningVersion = /^\d+\.\d+\.\d+$/.test(running.version) ? ' v' + running.version : '';
    console.info('Zotero Desk' + runningVersion + ' 已在运行。请打开 ' + origin);
    return 0;
  }
  const alternatePort = port === 27184 ? 27185 : 27184;
  console.error('本机端口 ' + port + (running ? ' 已被另一个 Zotero Desk 实例占用。' : ' 已被其他服务占用。'));
  console.error('可使用其他可用端口启动，例如 ZOTERO_DESK_PORT=' + alternatePort + ' ./' + (demo ? '样本库.command' : '启动.command'));
  if (!demo) console.error('若改用其他端口，也请在 Zotero 采集器中更新本机地址。');
  return 1;
}

function secretsMatch(actual: any, expected: string) {
  return typeof actual === 'string' && actual.length === expected.length
    && Buffer.byteLength(actual) === expected.length && timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
}
function emit(changed: string[] = []) {
  const body = JSON.stringify({ revision:store.revision, changed:changed.slice(0,750), fullRefresh:changed.length > 750 });
  for (const stream of streams) stream.write('id: ' + store.revision + '\ndata: ' + body + '\n\n');
}
function response(res: any,payload: any,status = 200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(payload));
}
async function bytes(req: any,max: number) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    requireValue(length <= max,'请求正文过大。',413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function body(req: any) {
  requireValue(/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''),'需要 JSON 请求正文。',415);
  try {
    const value = JSON.parse((await bytes(req,24*1024*1024)).toString());
    requireValue(value && typeof value === 'object' && !Array.isArray(value),'需要 JSON 对象。',400);
    return value;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400,'JSON 请求无效。');
  }
}
function file(res: any,path: string,mime: string,download?: string) {
  requireValue(existsSync(path),'文件暂不可用。',404);
  const headers: Record<string,any> = { 'Content-Type':mime,'Content-Length':statSync(path).size,'Cache-Control':download ? 'no-store' : 'private, max-age=600' };
  if (download) headers['Content-Disposition'] = 'attachment; filename="' + download + '"';
  res.writeHead(200,headers);
  const stream = createReadStream(path);
  res.on('close',() => stream.destroy());
  stream.on('error',() => res.destroy());
  stream.pipe(res);
}
function worker(kind: string,request: any,id?: string) {
  const signal = new SharedArrayBuffer(4);
  const view = new Int32Array(signal);
  const output = id ? join(directory,'jobs',id + '.zip') : null;
  const works = new Worker(new URL('./worker.ts',import.meta.url),{workerData:{kind,request,signal,output,directory,database}});
  const result = new Promise((resolve,reject) => {
    works.on('message',message => {
      if (message.progress && id && jobs.has(id)) jobs.get(id).progress = message.progress;
      if ('result' in message) resolve(message.result);
      if (message.error) {
        if (message.error.reason) console.error('worker',kind,message.error.reason);
        reject(new ApiError(message.error.status,message.error.message,message.error.extra));
      }
    });
    works.once('error',error => { console.error('worker',kind,error.code ?? error.name); reject(new ApiError(500,'后台任务启动失败。')); });
    works.once('exit',code => { if (code) reject(new ApiError(500,'后台任务提前结束。')); });
  });
  return { result, cancel:() => Atomics.store(view,0,1), output };
}
function startJob(kind: string,request: any) {
  requireValue([...jobs.values()].filter(job => job.status === 'running').length < 4,'后台任务繁忙。',429);
  const jobId = randomBytes(16).toString('hex');
  const work = worker(kind,request,jobId);
  const job = { kind,status:'running',progress:{phase:'准备中'},result:null,error:null,work };
  jobs.set(jobId,job);
  work.result.then(result => { job.result = result; job.status = 'complete'; },error => {
    job.error = error.message;
    job.status = error.status === 499 ? 'cancelled' : 'error';
  });
  return { jobId };
}

const uiJS = stripTypeScriptTypes(readFileSync(join(root,'ui','client.ts'),'utf8'),{mode:'strip'});
const uiHTML = readFileSync(join(root,'ui','index.html'),'utf8').replaceAll('__APP_VERSION__',version);
let activeSearches = 0;
const server = createServer(async (req,res) => {
  const started = performance.now();
  let path = '';
  const method = req.method;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    requireValue(req.headers.host === host,'请使用应用的 127.0.0.1 地址。',421);
    const url = new URL(req.url,origin);
    path = url.pathname;
    requireValue(url.origin === origin,'无效的请求地址。',400);
    const filters = Object.fromEntries(url.searchParams);
    const sameOrigin = !req.headers.origin || req.headers.origin === origin;
    requireValue(sameOrigin || (path.startsWith('/v1/sync/') && req.headers.origin === 'null'),'请求来源不允许。',403);
    if (method === 'GET' && path === '/') {
      res.setHeader('Set-Cookie','desk=' + session + '; HttpOnly; SameSite=Strict; Path=/');
      res.setHeader('Cache-Control','no-store');
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      return res.end(uiHTML);
    }
    if (method === 'GET' && path === '/client.js') {
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-cache'});
      return res.end(uiJS);
    }
    if (method === 'GET' && path === '/zotero-desk-updates.json') return response(res,{ addons:{} });
    if (method === 'GET' && path === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (method === 'GET' && path === '/desk.css') return file(res,join(root,'ui','desk.css'),'text/css; charset=utf-8');
    const font = path.match(/^\/fonts\/(IBMPlexSansSC-(?:Regular|SemiBold|Bold)\.woff2)$/);
    if (method === 'GET' && font) return file(res,join(root,'ui','fonts',font[1]),'font/woff2');
    const sync = path.startsWith('/v1/sync/');
    if (sync) {
      requireValue(!req.headers.origin || req.headers.origin === 'null','采集请求必须来自本机插件。',403);
      requireValue(secretsMatch(req.headers.authorization,'Bearer ' + pair),'采集器未配对。',401);
    } else {
      const cookie = (req.headers.cookie ?? '').split(';').find(part => part.trim().startsWith('desk='))?.trim().slice(5);
      requireValue(secretsMatch(cookie,session),'请重新打开本机应用。',401);
      if (method !== 'GET') requireValue(req.headers.origin === origin && secretsMatch(req.headers['x-csrf-token'],csrf),'写入会话已失效，请刷新页面。',403);
    }
    const api = path.match(/^\/v1\/(items|notes|assets|field-defs|note-categories|jobs)\/([^/]+)(?:\/(local|categories|download))?$/);
    if (method === 'GET' && path === '/v1/session') return response(res,{ csrf,demo,version,workspaceId });
    if (method === 'GET' && path === '/v1/status') return response(res,{
      ...store.collections(),resources:store.all('SELECT status,count(*) AS count FROM assets GROUP BY status'),
      mergeConflicts:store.get("SELECT count(*) AS n FROM merge_log WHERE conflicts!='{}'").n,demo,
    });
    if (method === 'GET' && path === '/v1/pairing') return response(res,{ code:pair,origin });
    if (method === 'GET' && path === '/v1/events') {
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
      res.write('retry: 2000\nid: ' + store.revision + '\ndata: ' + JSON.stringify({ revision:store.revision, fullRefresh:true }) + '\n\n');
      streams.add(res);
      res.on('close',() => streams.delete(res));
      return;
    }
    if (method === 'POST' && path === '/v1/sync/heartbeat') return response(res,store.heartbeat(await body(req)));
    if (method === 'POST' && (path === '/v1/sync/batches' || path === '/v1/sync/snapshots')) {
      const payload = await body(req);
      const before = store.revision;
      const result = path.endsWith('/batches') ? store.applyBatch(payload) : store.snapshot(payload);
      if (result.revision > before) {
        emit(result.changed);
        console.info('sync',JSON.stringify({ revision:result.revision, changed:result.changed.length,
          batchSize:payload.changes?.length, durationMs:Math.round(performance.now()-started) }));
      }
      return response(res,{ ...result,changed:undefined });
    }
    if (method === 'GET' && path === '/v1/collections') return response(res,store.collections());
    if (method === 'GET' && path === '/v1/items') return response(res,store.listItems(filters));
    if (method === 'GET' && path === '/v1/notes') return response(res,store.listNotes(filters));
    if (api?.[1] === 'items' && method === 'GET' && !api[3]) return response(res,store.card(api[2]));
    if (api?.[1] === 'notes' && method === 'GET' && !api[3]) return response(res,store.note(api[2]));
    if (method === 'PATCH' && api?.[1] === 'items' && api[3] === 'local') {
      const result = store.patchLocal(api[2],await body(req));
      emit(result.changed);
      return response(res,result);
    }
    if (method === 'PUT' && api?.[1] === 'notes' && api[3] === 'categories') {
      const result = store.setCategories(api[2],await body(req));
      emit(result.changed);
      return response(res,result);
    }
    if (['/v1/field-defs','/v1/note-categories'].includes(path) && method === 'GET') {
      return response(res,{ items:store.defs(path.endsWith('field-defs') ? 'field' : 'category',true),revision:store.revision });
    }
    if ((['/v1/field-defs','/v1/note-categories'].includes(path) && method === 'POST')
        || (api && ['field-defs','note-categories'].includes(api[1]) && method === 'PATCH' && !api[3])) {
      const result = store.def(path.includes('field-defs') ? 'field' : 'category',api?.[2] ?? null,await body(req));
      emit();
      return response(res,result,method === 'POST' ? 201 : 200);
    }
    if (method === 'POST' && ['/v1/assets','/v1/sync/assets'].includes(path)) {
      let name = '';
      try { name = decodeURIComponent(req.headers['x-filename'] ?? '图片'); } catch { /* Keep fallback name. */ }
      const result = saveAsset(store,directory,await bytes(req,20*1024*1024),name || '图片');
      return response(res,result,201);
    }
    if (method === 'GET' && api?.[1] === 'assets') {
      const id = api[2];
      requireValue(assetIdValid(id),'图片标识无效。',404);
      const asset = store.get('SELECT mime FROM assets WHERE id=?',id);
      requireValue(asset,'图片暂不可用。',404);
      const thumb = join(directory,'thumbnails',id + '.jpg');
      return filters.thumb && existsSync(thumb) ? file(res,thumb,'image/jpeg') : file(res,join(directory,'assets',id),asset.mime);
    }
    if (method === 'POST' && path === '/v1/search') {
      const request = await body(req);
      if (request.background) return response(res,startJob('search',request),202);
      requireValue(activeSearches < 5,'搜索任务繁忙。',429);
      const work = worker('search',request);
      activeSearches++;
      res.once('close',work.cancel);
      try { return response(res,await work.result); } finally { activeSearches--; }
    }
    if (method === 'POST' && path === '/v1/open-source') return response(res,store.openSource(await body(req)));
    if (method === 'POST' && path === '/v1/exports') return response(res,startJob('export',await body(req)),202);
    if (api?.[1] === 'jobs') {
      const job = jobs.get(api[2]);
      requireValue(job,'找不到后台任务。',404);
      if (method === 'DELETE' && !api[3]) {
        if (job.status === 'running') job.work.cancel();
        return response(res,{status:job.status});
      }
      if (method === 'GET' && api[3] === 'download') {
        requireValue(job.status === 'complete' && job.kind === 'export','文件尚未准备好。',409);
        return file(res,job.work.output,'application/zip','zotero-desk-' + api[2].slice(0,8) + '.zip');
      }
      if (method === 'GET' && !api[3]) return response(res,{ status:job.status,progress:job.progress,error:job.error,result:job.result,
        download:job.kind === 'export' && job.status === 'complete' ? path + '/download' : null });
    }
    throw new ApiError(404,'接口不存在。');
  } catch (error) {
    if (res.writableEnded || res.destroyed) return;
    const typed = error instanceof ApiError;
    if (!typed) console.error('request',method,path.replace(/[a-f0-9-]{20,}/g,'{id}'),error.code ?? error.name);
    if (!res.headersSent) response(res,{ error:typed ? error.message : '本机服务发生错误。', ...(typed ? error.extra : {}) },typed ? error.status : 500);
    else res.end();
  }
});
try {
  await new Promise<void>((ready,fail) => {
    server.once('error',fail);
    server.listen(port,'127.0.0.1',() => {
      server.off('error',fail);
      ready();
    });
  });
} catch (error) {
  process.exit(await reportListenError(error));
}

mkdirSync(directory,{recursive:true,mode:0o700});
mkdirSync(join(directory,'jobs'),{recursive:true,mode:0o700});
const pairingFile = join(directory,'pairing.txt');
if (!existsSync(pairingFile)) writeFileSync(pairingFile,randomBytes(32).toString('hex') + '\n',{mode:0o600,flag:'wx'});
const pair = readFileSync(pairingFile,'utf8').trim();
const store = new Store(database);
if (demo) seed(store,directory);
const assetsLoop = assetProcessor(store,directory,join(root,'native','zotero-ocr'),ids => emit(ids));
const pulse = setInterval(() => { for (const client of streams) client.write(': keepalive\n\n'); },10000);
console.info('Zotero Desk' + (demo ? '（样本库）' : '') + ' ' + origin);
process.once('SIGTERM',() => { clearInterval(pulse); clearInterval(assetsLoop); for (const response of streams) response.end(); server.close(() => store.db.close()); });
