import { existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { hash, requireValue } from './model.ts';
import type { Store } from './store.ts';

export const extensions: Record<string,string> = { 'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp' };
export function saveAsset(store: Store, directory: string, bytes: Buffer, name: string) {
  const is = (hex: string) => bytes.subarray(0,hex.length/2).toString('hex') === hex;
  const mime = is('89504e470d0a1a0a') ? 'image/png' : is('ffd8ff') ? 'image/jpeg'
    : /^GIF8[79]a$/.test(bytes.subarray(0,6).toString('ascii')) ? 'image/gif'
      : is('52494646') && bytes.subarray(8,12).toString() === 'WEBP' ? 'image/webp' : null;
  requireValue(mime && bytes.length >= 24,'仅支持 PNG、JPEG、GIF 和 WebP 图片。');
  const assetId = hash(bytes);
  const root = join(directory,'assets');
  mkdirSync(root,{recursive:true,mode:0o700});
  const destination = join(root,assetId);
  if (!existsSync(destination)) {
    writeFileSync(destination + '.tmp',bytes,{mode:0o600});
    renameSync(destination + '.tmp',destination);
  }
  const width = mime === 'image/png' ? bytes.readUInt32BE(16) : mime === 'image/gif' ? bytes.readUInt16LE(6) : null;
  const height = mime === 'image/png' ? bytes.readUInt32BE(20) : mime === 'image/gif' ? bytes.readUInt16LE(8) : null;
  store.run('INSERT OR IGNORE INTO assets(id,mime,name,width,height,bytes) VALUES(?,?,?,?,?,?)',
    assetId,mime,name.replaceAll(/[\x00-\x1f/\\]/g,'').slice(0,240),width,height,bytes.length);
  return { assetId,mime };
}

export function assetProcessor(store: Store,directory: string,nativeOCR: string,changed: (ids: string[]) => void) {
  let running = false;
  const done = (id: string, status: string, ocr: string | null, width: number | null, height: number | null) => {
    if (!store.db.isOpen) return;
    const ids = store.tx(() => {
      store.run('UPDATE assets SET ocr=?,status=?,width=COALESCE(?,width),height=COALESCE(?,height) WHERE id=?',ocr,status,width,height,id);
      const ids = store.all('SELECT owner FROM asset_refs WHERE asset=?',id).map(row => row.owner);
      ids.forEach(owner => store.reindex(owner));
      if (ids.length) store.bump();
      return ids;
    });
    running = false;
    if (ids.length) changed(ids);
  };
  return setInterval(() => {
    if (running) return;
    const asset = store.get("SELECT * FROM assets WHERE status='pending' LIMIT 1");
    if (!asset) return;
    const file = join(directory,'assets',asset.id);
    const thumbnails = join(directory,'thumbnails');
    mkdirSync(thumbnails,{recursive:true,mode:0o700});
    const thumb = join(thumbnails,asset.id + '.jpg');
    const hasOCR = process.platform === 'darwin' && existsSync(nativeOCR);
    let width = asset.width, height = asset.height;
    running = true;
    const ocr = () => {
      if (!hasOCR) return done(asset.id,'ocrUnavailable',null,width,height);
      execFile('/usr/bin/nice',['-n','15',nativeOCR,file],{timeout:40000,maxBuffer:2*1024*1024},
        (error,output) => done(asset.id,error ? 'error' : 'ready',output?.trim() || null,width,height));
    };
    if (process.platform !== 'darwin') return ocr();
    execFile('/usr/bin/sips',['-g','pixelWidth','-g','pixelHeight',file],{timeout:10000},(_error,output) => {
      width = Number(output?.match(/pixelWidth: (\d+)/)?.[1]) || width;
      height = Number(output?.match(/pixelHeight: (\d+)/)?.[1]) || height;
      execFile('/usr/bin/sips',['-s','format','jpeg','-Z','480',file,'--out',thumb],{timeout:15000},ocr);
    });
  },1000);
}
