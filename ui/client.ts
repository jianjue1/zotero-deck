type Attributes = Record<string,any>;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
function el(tag: string, props: Attributes = {}, ...children: any[]) {
  const node = document.createElement(tag);
  for (const [key,value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2),value);
    else if (key === 'class') node.className = value;
    else if (key === 'checked' || key === 'selected' || key === 'disabled') node[key] = !!value;
    else node.setAttribute(key,value);
  }
  for (const child of children.flat(Infinity)) if (child != null && child !== false) node.append(child);
  return node;
}
function add(target: HTMLElement,...children: any[]) {
  for (const child of children.flat(Infinity)) if (child != null && child !== false) target.append(child);
}
function replace(target: HTMLElement,...children: any[]) {
  target.replaceChildren();
  add(target,...children);
}
const button = (text: string,action: any,cls = '',attrs: Attributes = {}) => el('button',{
  type:'button',class:'button ' + cls,onclick:action,...attrs,
},text);
const iconPaths = {
  documents:'M5 4h11a2 2 0 0 1 2 2v13H7a2 2 0 0 1-2-2V4Zm0 12a2 2 0 0 1 2-2h11M9 8h5',
  note:'M5 4h14v11l-5 5H5V4Zm9 16v-5h5M8 8h8m-8 4h5',
  search:'M16 16l4 4m-2-9a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  unfiled:'M4 13l2-7h12l2 7v5H4v-5Zm0 0h5l1 2h4l1-2h5',
  trash:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v6m4-6v6',
  folder:'M3 6h7l2 2h9v11H3V6Z',
  library:'M4 5h4v14H4V5Zm4 0h4v14H8M15 5l3-1 3 14-3 1-3-14Z',
  group:'M16 20v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m14-6a4 4 0 0 1 3 4v2M13 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm3-3a3 3 0 0 1 0 6',
  plus:'M12 5v14M5 12h14',
  tag:'M3 4h8l10 10-7 7L3 10V4Zm4 4h.01',
  file:'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6',
  attachment:'M9 12l5-5a3 3 0 0 1 4 4l-7 7a4 4 0 0 1-6-6l7-7m4 4-7 7',
  chevron:'m10 6 6 6-6 6',
  download:'M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4',
  palette:'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 .8-2.8H18a3 3 0 0 0 3-3c0-4.7-4-8.5-9-8.5ZM7 11h.01M10 7h.01M15 7h.01M18 11h.01',
};
type IconName = keyof typeof iconPaths;
function icon(name: IconName) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace,'svg');
  svg.setAttribute('class','icon');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path = document.createElementNS(namespace,'path');
  path.setAttribute('d',iconPaths[name]);
  svg.append(path);
  return svg;
}
const actionButton = (name: IconName,text: string,action: any,cls = '',attrs: Attributes = {}) => {
  const control = button(text,action,cls,attrs);
  control.prepend(icon(name));
  return control;
};
const label = (caption: string,input: HTMLElement) => el('label',{},caption,input);
const option = (value: string,text: string,selected = false) => el('option',{value,selected},text);
const select = (values: Array<[string,string]>,value: string,onchange: any,caption: string) =>
  el('select',{class:'select','aria-label':caption,onchange},values.map(([key,name]) => option(key,name,key===value))) as HTMLSelectElement;
const toggle = (title: string,value: boolean,onchange: any) => el('label',{class:'switch'},
  el('input',{type:'checkbox',checked:value,onchange}),title);
const roles = [['unmarked','未标记'],['main','正文'],['supplement','补充材料'],['data','数据']];
const escapeAttr = (id: string) => CSS.escape(id);
const state = {
  csrf:'',demo:false,info:{libraries:[],items:[],categories:[],fields:[],revision:0},
  page:'items',view:'all',libraryId:'',collectionId:'',categoryId:'',recursive:false,independent:false,paperId:'',
  rating:'',sort:'added',direction:'desc',childrenOnly:false,rows:[],cursor:null,total:0,revision:0,lifetime:0,
  search:{pattern:'',mode:'keyword',filters:{},caseSensitive:false,multiline:false,dotAll:false},
  activeSearch:null,lastSearch:null,expanded:new Set<string>(),status:'',loading:false,
};
const ui = {
  nav:$('#main-nav'),tree:$('#tree'),categories:$('#categories'),heading:$('#view-title'),
  meta:$('#view-meta'),breadcrumb:$('#breadcrumb'),actions:$('#view-actions'),controls:$('#controls'),results:$('#results'),
  notice:$('#notice'),dialog:$('#dialog') as HTMLDialogElement,preview:$('#annotation-preview'),toast:$('#toast'),
  quick:$('#quick-input') as HTMLInputElement,
  sidebar:$('#sidebar'),sidebarToggle:$('#toggle-sidebar'),scrim:$('.nav-scrim'),main:$('main'),
};
let toastTimer: any, refreshTimer: any, previewTimer: any, previewId:string|null=null, currentDialog: string | null = null;
let itemTableObserver: ResizeObserver | undefined;
function toast(message: string) {
  clearTimeout(toastTimer); ui.toast.textContent = message; ui.toast.hidden = false;
  toastTimer = setTimeout(() => { ui.toast.hidden = true; },3800);
}
async function api(path: string,method='GET',payload?: any, signal?: AbortSignal,headers: Attributes = {}) {
  const body = payload == null ? undefined : payload instanceof Blob ? payload : JSON.stringify(payload);
  const response = await fetch('/v1' + path,{ method,body,signal,headers:{
    ...(body && !(payload instanceof Blob) ? {'Content-Type':'application/json'} : {}),
    ...(method !== 'GET' ? {'X-CSRF-Token':state.csrf} : {}), ...headers,
  }});
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error ?? '请求失败。') as Error & {status?:number;detail?:string;current?:any};
    error.status = response.status; error.detail = result.detail; error.current = result.current;
    throw error;
  }
  return result;
}
function query(filters: Record<string,any>) {
  return '?' + new URLSearchParams(Object.entries(filters).filter(([,value]) => value !== undefined && value !== null && value !== '').map(([key,value]) => [key,String(value)]));
}
const fail = (error: any) => { if (error.name !== 'AbortError') toast(error.message); };
function date(value: string | undefined) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat('sv-SE').format(parsed);
}
const authors = (values: any[]) => (values ?? []).map(v => v.name ?? [v.firstName,v.lastName].filter(Boolean).join(' ')).join('、');
const activeLibrary = () => state.info.libraries.find(lib => lib.id === state.libraryId);
const activeCollection = () => state.info.items.find(row => row.id === state.collectionId);
const activeCategory = () => state.info.categories.find(row => row.id === state.categoryId);
const fieldNames = () => ['标题','作者','年份','出版物','评分','分类','附件名','附件用途','批注','PDF 引文','页码','笔记正文','笔记类别','标签','图片 OCR',...state.info.fields.map(field => field.name)];
const empty = (title: string,detail = '',action?: HTMLElement) =>
  el('div',{class:'empty'},el('strong',{},title),detail && el('p',{},detail),action);

function navLink(title: string,glyph: IconName,action: any,active=false,depth=0,branch?: {open: boolean; toggle: () => void}) {
  const expander = branch
    ? el('button',{
      type:'button',class:'side-expander','aria-expanded':String(branch.open),
      'aria-label':(branch.open ? '折叠 ' : '展开 ') + title,onclick:branch.toggle,
    })
    : el('span',{'aria-hidden':'true'});
  const row = el('div',{class:'side-row'},expander,
    el('button',{class:'side-link' + (active ? ' active' : ''),type:'button','aria-current':active ? 'page' : null,onclick:action},
      icon(glyph),el('span',{class:'label',title},title)));
  row.style.setProperty('--side-indent', Math.min(depth,5) * 10 + 'px');
  return row;
}
function setSidebar(open: boolean) {
  ui.sidebar.classList.toggle('show',open);
  ui.scrim.hidden = !open;
  ui.main.inert = open;
  ui.sidebarToggle.setAttribute('aria-expanded',String(open));
  ui.sidebarToggle.setAttribute('aria-label',open ? '收起导航' : '展开导航');
  if (open) (ui.sidebar.querySelector<HTMLElement>('[aria-current="page"]') ?? ui.sidebar.querySelector<HTMLElement>('.side-link'))?.focus();
  else ui.sidebarToggle.focus();
}
function choose(page: string, options: Attributes = {}) {
  stopSearch(false);
  state.lastSearch=null;
  Object.assign(state,{page,view:'all',libraryId:'',collectionId:'',categoryId:'',paperId:'',independent:false,rating:'',rows:[],cursor:null},options);
  if (!ui.scrim.hidden) setSidebar(false);
  renderNavigation();
  renderPage();
}
function renderNavigation() {
  const libraryView = (view: string,label: string,glyph: IconName) => navLink(label,glyph,() => choose('items',{view}),
    state.page === 'items' && !state.libraryId && !state.collectionId && state.view === view);
  ui.nav.replaceChildren(libraryView('all','全部文献','documents'),navLink('全部笔记','note',() => choose('notes'),state.page === 'notes' && !state.categoryId && !state.independent),
    navLink('全库搜索','search',() => choose('search'),state.page === 'search'),libraryView('unfiled','未分类文献','unfiled'),libraryView('trash','回收站','trash'));
  const tree = (library: any,parent: string | null,seen: Set<string>) =>
    state.info.items.filter(row => row.libraryId === library.id && row.parentId === parent && !seen.has(row.id)).map(row => {
      const hasChildren = state.info.items.some(child => child.parentId === row.id);
      const open = state.expanded.has(row.id);
      const branch = hasChildren ? {open,toggle:() => {
        if (open) state.expanded.delete(row.id);
        else state.expanded.add(row.id);
        renderNavigation();
      }} : undefined;
      return el('div',{},navLink(row.name,'folder',() => choose('items',{collectionId:row.id,libraryId:library.id}),
        state.page==='items'&&state.collectionId===row.id,seen.size+1,branch),
        hasChildren && open && tree(library,row.id,new Set([...seen,row.id])));
    });
  replace(ui.tree,...state.info.libraries.map(lib => {
    const closedKey = 'closed-' + lib.id;
    const open = !state.expanded.has(closedKey);
    const branch = {open,toggle:() => {
      if (open) state.expanded.add(closedKey);
      else state.expanded.delete(closedKey);
      renderNavigation();
    }};
    const link = navLink(lib.title,lib.library==='personal'?'library':'group',() => choose('items',{libraryId:lib.id}),
      state.libraryId===lib.id&&!state.collectionId&&state.page==='items',0,branch);
    link.classList.add('side-library');
    return el('div',{},link,open && tree(lib,null,new Set()));
  }));
  if (!state.info.libraries.length) add(ui.tree,navLink('连接 Zotero','plus',showStatus));
  replace(ui.categories,
    ...state.info.categories.map(category => navLink(category.name,'tag',() => choose('notes',{categoryId:category.id}),state.page==='notes'&&state.categoryId===category.id)),
    navLink('独立笔记','note',() => choose('notes',{independent:true}),state.page==='notes'&&state.independent),
    navLink('未分类笔记','unfiled',() => choose('notes',{categoryId:'uncategorized'}),state.page==='notes'&&state.categoryId==='uncategorized'));
}
async function getInfo() {
  state.info = await api('/collections');
  renderNavigation();
  const values = state.info.libraries;
  const active = values.filter(lib => lib.phase !== 'Zotero 离线');
  const busy = active.some(lib => lib.phase !== '已同步');
  const pending = values.reduce((sum,lib) => sum + lib.pending,0);
  state.status = state.demo ? '样本库' : !values.length ? '等待 Zotero 配对' : busy ? '同步中 · ' + pending + ' 条待处理'
    : active.length === values.length ? '已同步' : active.length ? '部分库离线' : 'Zotero 离线';
  const bar = $('#sync-status');
  bar.querySelector('small').textContent = state.status;
  bar.querySelector('.status-dot').className = 'status-dot ' + (!state.demo && active.length ? busy ? 'busy' : 'online' : '');
}
function renderPage() {
  itemTableObserver?.disconnect();
  state.lifetime++;
  state.loading = false;
  const {page,view,collectionId,categoryId,libraryId} = state;
  let title = '全部文献';
  let context = activeLibrary()?.title ?? '工作台';
  if (page === 'notes') {
    title = activeCategory()?.name ?? (state.independent ? '独立笔记' : categoryId === 'uncategorized' ? '未分类笔记' : '全部笔记');
    context = '笔记';
  } else if (page === 'search') {
    title = '全库搜索';
    context = '搜索';
  } else if (view === 'trash') title = '回收站';
  else if (view === 'unfiled') title = '未分类文献';
  else if (collectionId) title = activeCollection()?.name ?? '文献分类';
  else if (libraryId) title = activeLibrary()?.title ?? '文库';
  ui.heading.textContent = title;
  ui.breadcrumb.replaceChildren(el('span',{},context),el('b',{},title));
  ui.notice.hidden = !state.demo;
  ui.notice.textContent = state.demo ? '样本库 · 可试用评分、笔记分类、检索与导出。' : '';
  ui.meta.textContent = '';
  replace(ui.actions,);
  if (page === 'items') add(ui.actions,actionButton('plus','自定义字段',() => editDefinition('field'),'tonal'),
    actionButton('download','导出',showExport,'primary',{disabled:view==='trash'}));
  if (page === 'notes') add(ui.actions,button('管理类别',() => showDefinitions('category')),actionButton('plus','新增类别',() => editDefinition('category'),'primary'));
  if (page === 'search') add(ui.actions,actionButton('download','导出搜索结果',showExport,'primary',{id:'export-search',disabled:!state.lastSearch}));
  replace(ui.controls,);
  replace(ui.results,);
  if (page === 'items') {
    add(ui.controls,select([['','全部评分'],['0','0 星'],['1','1 星'],['2','2 星'],['3','3 星']],state.rating,e => { state.rating=e.target.value; reloadItems(); },'评分筛选'));
    if (collectionId) add(ui.controls,toggle('包含子分类',state.recursive,e => {state.recursive=e.target.checked;reloadItems();}));
    add(ui.controls,toggle('仅计子笔记',state.childrenOnly,e => {state.childrenOnly=e.target.checked;drawItems();}),
      button('字段管理',() => showDefinitions('field'),'sm right'));
    void reloadItems();
  } else if (page === 'notes') {
    add(ui.controls,select([['','全部文库'],...state.info.libraries.map(lib=>[lib.id,lib.title])],state.libraryId,e => {
      state.libraryId=e.target.value; state.collectionId=''; renderPage();
    },'笔记所属文库'),select([['','全部文献分类'],...state.info.items.filter(row=>!state.libraryId||row.libraryId===state.libraryId).map(row=>[row.id,row.path])],
      state.collectionId,e=>{ state.collectionId=e.target.value; void reloadNotes(); },'文献分类'),
      el('form',{class:'inline',onsubmit:(event:any)=>{event.preventDefault();state.paperId=(event.currentTarget.elements.paper.value ?? '').trim();void reloadNotes();}},
        el('input',{class:'textbox',name:'paper',placeholder:'关联论文 ID',value:state.paperId,'aria-label':'关联论文 ID'}),el('button',{class:'button sm',type:'submit'},'筛选')));
    void reloadNotes();
  } else drawSearchForm();
}
async function reloadItems(more=false,preserve=false) {
  if (state.loading) { if (!more) refreshTimer = setTimeout(() => reloadItems(false,preserve),150); return; }
  state.loading = true;
  const cycle = state.lifetime;
  try {
    const data = await api('/items' + query({
      view:state.view,collectionId:state.collectionId,libraryId:state.libraryId,recursive:state.recursive,rating:state.rating,
      sort:state.sort,direction:state.direction,cursor:more ? state.cursor : '',limit:60,
    }));
    if (state.lifetime !== cycle) return;
    state.rows = more ? [...state.rows,...data.items] : data.items;
    state.cursor = data.nextCursor; state.total = data.total; state.revision = data.revision;
    drawItems(more || preserve);
  } catch (error) { fail(error); } finally { if (state.lifetime === cycle) state.loading = false; }
}
function noteButton(count: number,row: any,categoryId='') {
  if (!count) return el('span',{class:'muted'},'—');
  return el('button',{type:'button',class:'note-pill',title:'打开 ' + count + ' 篇笔记',onclick:async (e:any) => {
    e.stopPropagation();
    try {
      const data = await api('/notes' + query({paperId:row.id,categoryId,relation:state.childrenOnly?'child':'all'}));
      if (data.items.length === 1) return showNote(data.items[0].id);
      const body = showDialog('相关笔记',true,'notes-list');
      add(body,el('div',{class:'result-list'}, data.items.map(noteRow)));
    } catch (error) { fail(error); }
  }},count + ' 篇');
}
function stars(row: any,onSaved?: any) {
  const score = row.local.rating;
  const wrapper = el('div',{class:'stars',tabindex:0,role:'group','aria-label':'评分 ' + score + ' 星，键盘输入 0 到 3'});
  let saving = false;
  const save = async (value: number) => {
    if (saving) return;
    saving = true;
    try {
      const result = await api('/items/' + row.id + '/local','PATCH',{expectedRevision:row.local.revision,rating:value});
      row.local = result.local;
      if (onSaved) onSaved(); else drawItems();
      toast('已保存 ' + value + ' 星');
    } catch (error) {
      fail(error);
      if (error.current) { row.local=error.current; if (onSaved) onSaved(); else drawItems(); }
    } finally { saving = false; }
  };
  const paint = (value: number) => Array.from(wrapper.querySelectorAll('.star')).forEach((star,index) => {
    star.classList.toggle('filled',index < value);
    star.textContent = index < value ? '★' : '☆';
  });
  wrapper.onkeydown = (event) => {
    if (/^[0-3]$/.test(event.key)) { event.stopPropagation(); event.preventDefault(); void save(Number(event.key)); }
  };
  wrapper.onmouseleave = () => paint(row.local.rating);
  for (let i=1;i<=3;i++) wrapper.append(el('button',{
    type:'button',class:'star','aria-label':i+' 星','aria-pressed':String(i === score),
    onmouseenter:() => paint(i),onclick:(event:any) => {event.stopPropagation();void save(i);},
  },'☆'));
  wrapper.append(el('button',{type:'button',class:'star-reset','aria-label':'清除评分',title:'清除评分',
    onclick:(event:any)=>{event.stopPropagation();void save(0);}},'↺'));
  paint(score);
  wrapper.ondblclick = event => event.stopPropagation();
  return wrapper;
}
function drawItems(keepPosition = true) {
  if (state.page !== 'items') return;
  itemTableObserver?.disconnect();
  const previous = ui.results.querySelector('.table-scroll');
  const scrollTop = keepPosition ? previous?.scrollTop ?? 0 : 0;
  const scrollLeft = previous?.scrollLeft ?? 0;
  const fields = state.info.fields;
  const categories = state.info.categories.filter(cat => cat.config.pinned);
  const total = state.total;
  ui.meta.textContent = total + ' 条记录';
  if (!state.rows.length) {
    replace(ui.results,empty(state.view === 'trash' ? '回收站为空' : '这里还没有文献',
      state.info.libraries.length ? '当前范围没有匹配记录。' : '配对 Zotero 采集器后，文献会自动出现在这里。',
      !state.info.libraries.length ? button('连接 Zotero',showStatus,'primary') : undefined));
    return;
  }
  const head = (name:string,sort?:string) => el('div',{class:'grid-cell',role:'columnheader',
    'aria-sort':sort === state.sort ? (state.direction === 'asc' ? 'ascending' : 'descending') : null},sort
    ? el('button',{type:'button',class:'sort-button',onclick:() => {
      state.direction=state.sort===sort&&state.direction==='desc'?'asc':'desc';state.sort=sort;void reloadItems();
    }},name+(state.sort===sort?(state.direction==='asc'?' ↑':' ↓'):'')) : name);
  const heading = el('div',{class:'grid-layout grid-head',role:'row'},head('标题 / 作者','title'),head('年份','year'),head('出版物'),
    head('添加日期','added'),head('评分','rating'),head('PDF 批注'),head('笔记'),categories.map(category=>head(category.name)),
    fields.map(field=>head(field.name)),el('div',{class:'grid-cell',role:'columnheader'},el('button',{class:'icon-button',type:'button',title:'新增字段','aria-label':'新增字段',onclick:()=>editDefinition('field')},icon('plus'))));
  const top = el('div',{'aria-hidden':'true'});
  const bottom = el('div',{'aria-hidden':'true'});
  const rows = el('div',{role:'rowgroup'},bottom);
  const scroller = el('div',{class:'table-scroll',role:'table','aria-label':'文献表格','aria-rowcount':total + 1},heading,rows);
  scroller.style.setProperty('--columns','minmax(224px,1.65fr) 52px minmax(104px,.7fr) 90px 88px minmax(142px,1.15fr) 52px'
    + ' 68px'.repeat(categories.length) + ' minmax(86px,.75fr)'.repeat(fields.length) + ' 36px');
  scroller.style.setProperty('--table-min',(788 + 68*categories.length + 86*fields.length)+'px');
  const footer = el('div',{class:'footer'},el('span',{},'已载入 ' + state.rows.length + ' / ' + total),
    state.cursor && button('加载更多',() => reloadItems(true),'sm'));
  replace(ui.results,el('div',{class:'panel'},scroller,footer));
  const rowHeight = parseFloat(getComputedStyle(scroller).getPropertyValue('--row-height'));
  bottom.style.height = state.rows.length * rowHeight + 'px';
  scroller.scrollTop = scrollTop;
  scroller.scrollLeft = scrollLeft;
  let rangeStart = -1, rangeEnd = -1;
  function renderVisible() {
    const start = Math.max(0,Math.floor(scroller.scrollTop / rowHeight) - 3);
    const viewHeight = scroller.clientHeight - heading.offsetHeight;
    const end = Math.min(state.rows.length,Math.ceil((scroller.scrollTop + viewHeight) / rowHeight) + 3);
    if (rangeStart===start && rangeEnd===end) return;
    rangeStart=start;rangeEnd=end;
    top.style.height = start * rowHeight + 'px';
    bottom.style.height = (state.rows.length - end) * rowHeight + 'px';
    rows.replaceChildren(top,...state.rows.slice(start,end).map((row,index)=>renderItemRow(row,fields,categories,start+index)),bottom);
  }
  scroller.addEventListener('scroll',renderVisible,{passive:true});
  itemTableObserver = new ResizeObserver(renderVisible);
  itemTableObserver.observe(scroller);
  renderVisible();
}
function renderItemRow(row:any,fields:any[],categories:any[],index:number) {
  const cell = (...content:any[]) => el('div',{class:'grid-cell',role:'cell'},content);
  const title = row.title || '未命名';
  const annotations = row.annotations ?? [];
  const preview = annotations.length ? el('button',{class:'annotation-cell',type:'button','aria-label':'预览 ' + row.annotationCount + ' 条批注',
    onmouseenter:(event:any)=>showPreview(event.currentTarget,row),onfocus:(event:any)=>showPreview(event.currentTarget,row),
    onmouseleave:queueHidePreview,onblur:queueHidePreview,onclick:(event:any)=>{event.stopPropagation();showPreview(event.currentTarget,row);},
  },el('ol',{},annotations.map(x=>el('li',{},x.summary)))) : el('span',{class:'muted'},'—');
  return el('div',{class:'grid-layout grid-row',role:'row',tabindex:0,'aria-rowindex':index+2,
    ondblclick:(event:any)=>{if (!event.target.closest('button,input,select,a')) void showCard(row.id);},
    onkeydown:(event:any)=>{if (event.key==='Enter'&&event.target===event.currentTarget) void showCard(row.id);},
  },cell(el('span',{class:'doc-icon','aria-hidden':'true'},icon(row.kind==='attachment'?'attachment':'file')),el('button',{class:'title-button',type:'button',onclick:()=>showCard(row.id)},
    el('span',{class:'row-title',title},title),el('span',{class:'row-sub'},authors(row.creators)|| (row.kind==='attachment'?'独立附件':'—')))),
  cell(row.year == null ? '—' : String(row.year)),cell(el('span',{class:'publication small-text',title:row.publication},row.publication||'—')),
  cell(el('span',{class:'small-text'},date(row.dateAdded))),cell(stars(row)),cell(preview),
  cell(noteButton(state.childrenOnly ? row.childNoteCount : row.noteCount,row)),categories.map(category=>cell(
    noteButton(row.noteCounts[category.id]?.[state.childrenOnly?'child':'all'] ?? 0,row,category.id))),
  fields.map(field=>cell(el('button',{class:'annotation-cell',type:'button',onclick:()=>editField(row,field),'aria-label':'编辑 ' + field.name},
    renderValue(field,row.local.fields[field.id],true)))),cell(el('span',{class:'row-chevron'},icon('chevron'))));
}
function showPreview(anchor: HTMLElement,row:any,expanded=false) {
  previewId=row.id;
  const groups = new Map();
  for (const item of row.annotations) {
    if (!groups.has(item.attachmentId)) groups.set(item.attachmentId,[]);
    groups.get(item.attachmentId).push(item);
  }
  clearTimeout(previewTimer);
  let index=0;
  replace(ui.preview,...[...groups.values()].map(group=>el('section',{},el('b',{},group[0].attachmentTitle),
    group.map(annotation=>el('div',{},el('p',{class:'small-text'},String(++index)+' · 第 '+(annotation.pageLabel||'—')+' 页'),
      annotation.comment && el('p',{},annotation.comment),el('blockquote',{},annotation.quotePreview||'无选中文字'))))),
    row.annotationCount > row.annotations.length && button('查看全部批注',()=>showCard(row.id),'sm'));
  ui.preview.hidden=false;
  const bounds = anchor.getBoundingClientRect();
  const top = Math.min(bounds.bottom+5,window.innerHeight-ui.preview.offsetHeight-10);
  ui.preview.style.top=Math.max(8,top)+'px';
  ui.preview.style.left=Math.max(9,Math.min(bounds.left,window.innerWidth-ui.preview.offsetWidth-10))+'px';
  if (!expanded && row.annotationCount>row.annotations.length) {
    api('/items/'+row.id).then(card=>{
      if(previewId!==row.id || ui.preview.hidden || !anchor.isConnected)return;
      const all=card.attachments.flatMap(att=>att.annotations.map(annotation=>({
        ...annotation,attachmentId:att.id,attachmentTitle:att.title,
      })));
      showPreview(anchor,{...row,annotations:all},true);
    }).catch(()=>{});
  }
}
const queueHidePreview = () => {clearTimeout(previewTimer);previewTimer=setTimeout(()=>{ui.preview.hidden=true;},180);};
ui.preview.onmouseenter=()=>clearTimeout(previewTimer);
ui.preview.onmouseleave=queueHidePreview;
function showDialog(title:string,narrow=false,key='dialog') {
  ui.preview.hidden = true; currentDialog = key;
  ui.dialog.classList.toggle('narrow',narrow);
  const head = el('header',{class:'dialog-head'},el('h2',{id:'dialog-title'},title),
    button('关闭',()=>ui.dialog.close(),'sm',{'aria-label':'关闭窗口'}));
  const body = el('div',{class:'dialog-body'});
  ui.dialog.replaceChildren(head,body);
  if (!ui.dialog.open) ui.dialog.showModal();
  ui.dialog.scrollTop = 0;
  return body;
}
ui.dialog.addEventListener('close',()=>{if (!ui.dialog.open) currentDialog=null;});

const defaultThemeColor = '#5745a1';
const themePresets = [
  {name:'默认紫', color:defaultThemeColor},
  {name:'海蓝', color:'#278bdc'},
  {name:'青绿', color:'#16a085'},
  {name:'玫瑰', color:'#dc577b'},
];
const themeStorageKey = 'zotero-desk.theme-color';

function applyThemeColor(color: string) {
  const root = document.documentElement;
  if (color === defaultThemeColor) {
    delete root.dataset.theme;
    root.style.removeProperty('--theme-color');
  } else {
    root.dataset.theme = 'custom';
    root.style.setProperty('--theme-color',color);
  }
}

function showTheme() {
  const body = showDialog('主题颜色',true,'theme');
  const currentColor = document.documentElement.style.getPropertyValue('--theme-color') || defaultThemeColor;
  const custom = el('input',{type:'color',value:currentColor,oninput:() => chooseColor(custom.value)}) as HTMLInputElement;
  const presets = themePresets.map(({name,color}) => {
    const swatch = el('span',{class:'theme-swatch','aria-hidden':'true'});
    swatch.style.backgroundColor = color;
    const control = button(name,() => chooseColor(color),'theme-preset',{'aria-pressed':String(color === currentColor)});
    control.prepend(swatch);
    return control;
  });
  function chooseColor(color: string) {
    applyThemeColor(color);
    if (custom.value !== color) custom.value = color;
    presets.forEach((control,index) => control.setAttribute('aria-pressed',String(themePresets[index].color === color)));
    try {
      localStorage.setItem(themeStorageKey,color);
    } catch {
      // Storage may be disabled. The active page still uses the chosen color.
    }
  }
  add(body,el('div',{class:'theme-presets',role:'group','aria-label':'预设主题色'},presets),
    el('label',{class:'theme-picker'},'自定义颜色',custom));
}

function formError(node: HTMLElement,error: any) { node.textContent = [error.message,error.detail].filter(Boolean).join(' '); }
function renderValue(def:any,value:any,compact=false) {
  if (value == null || value === '') return el('span',{class:'muted'},'—');
  if (def.type !== 'rich') return el('span',{class:compact?'clip':''},String(value));
  if (compact) return el('div',{},value.filter(block=>block.type==='image').slice(0,3).map(block=>el('img',{class:'thumb',src:'/v1/assets/'+block.assetId+'?thumb=1',alt:block.alt??block.caption??''})),
    el('span',{class:'clip'},value.find(block=>block.type==='text')?.text??''));
  return el('div',{},value.map(block => block.type === 'text' ? el('p',{},block.text) :
    el('figure',{},el('img',{class:'content-image',src:'/v1/assets/'+block.assetId,alt:block.alt??block.caption??''}),block.caption&&el('figcaption',{},block.caption))));
}
function normalizedFocus(id:string | null) {
  if (!id) return;
  requestAnimationFrame(() => {
    const target = ui.dialog.querySelector('#' + escapeAttr(id));
    if (!target) return;
    target.classList.add('focus-hit');target.scrollIntoView({block:'center'});target.focus?.({preventScroll:true});
  });
}
async function openSource(id:string,annotationId?:string,line?:number) {
  try {
    const data=await api('/open-source','POST',{id,annotationId,line});
    if (!data.url) return toast(data.message);
    const link = el('a',{href:data.url});
    ui.dialog.append(link);link.click();link.remove();
  } catch (error) { fail(error); }
}
async function showCard(id:string,focus:any={}) {
  const key='card-'+id;
  const body=showDialog('文献详情',false,key);
  add(body,el('p',{class:'muted'},'正在载入…'));
  try {
    const card=await api('/items/'+id);
    if (currentDialog !== key) return;
    ui.dialog.querySelector('h2').textContent=card.title || '未命名';
    const roleSelect = (att:any) => select(roles,att.role,async (event:any)=> {
      try {
        const saved = await api('/items/'+att.id+'/local','PATCH',{expectedRevision:att.localRevision,role:event.target.value});
        att.localRevision=saved.local.revision;att.role=saved.local.role??'unmarked'; toast('已保存附件用途');
      } catch (error) { event.target.value=error.current?.role??att.role; if(error.current) att.localRevision=error.current.revision; fail(error); }
    },'附件用途');
    const head = el('div',{class:'dialog-actions'},el('span',{class:'muted'},'评分'),stars(card,()=>showCard(id)),
      button('在 Zotero 中查看',()=>openSource(id),'sm open-source',{disabled:state.demo||card.state==='trash'}));
    replace(body,el('p',{class:'small-text'},[authors(card.creators),card.publication,card.year].filter(Boolean).join(' · ')),
      el('p',{class:'small-text'},'添加于 '+date(card.dateAdded)),head,
      el('div',{class:'inline'},card.collections.map(c=>el('span',{class:'chip'},c.path))));
    if (state.info.fields.length) add(body,el('h3',{},'自定义字段'),state.info.fields.map(field=>el('div',{class:'details-section',id:'field-'+field.id,tabindex:-1},
      el('header',{},el('b',{},field.name),button('编辑',()=>editField(card,field,()=>showCard(id)),'sm')),
      renderValue(field,card.local.fields[field.id]))));
    add(body,el('h3',{},'附件与批注'),card.attachments.length ? card.attachments.map(att=>el('section',{
      class:'details-section',id:'attachment-'+att.id,tabindex:-1,
    },el('header',{},el('b',{},att.title||'附件'),el('div',{class:'inline'},
      roleSelect(att),button(att.data.available===false?'原件暂不可用':'打开原件',()=>openSource(att.id),'sm',{disabled:att.data.available===false||state.demo}))),
      att.role==='unmarked'&&att.suggestion&&el('p',{class:'small-text'},'建议用途 · '+roles.find(([key])=>key===att.suggestion)?.[1]),
      att.data.note&&el('details',{},el('summary',{},'附件备注'),el('p',{},new DOMParser().parseFromString(att.data.note,'text/html').body.textContent)),
      att.annotations.map((annotation:any,index:number)=>el('article',{class:'annotation-full',id:'annotation-'+annotation.id,tabindex:-1},
        el('div',{class:'inline'},el('b',{},String(index+1)+' · '+(annotation.pageLabel?'第 '+annotation.pageLabel+' 页':'页码未知')),
          button('在原件定位',()=>openSource(att.id,annotation.id),'sm',{disabled:att.data.available===false||state.demo})),
        annotation.comment&&el('p',{},annotation.comment),el('blockquote',{},annotation.quote||'无选中文字'),
        annotation.assetId ? el('img',{class:'content-image',src:'/v1/assets/'+annotation.assetId,alt:'图像批注'}) :
          ['image','ink'].includes(annotation.type)&&el('p',{class:'muted'},'批注图像暂不可用'),
        annotation.position&&el('details',{},el('summary',{},'原始定位'),el('pre',{},JSON.stringify(annotation.position,null,2))),
        annotation.quote&&button('复制引文',()=>navigator.clipboard.writeText(annotation.quote).then(()=>toast('已复制引文'),fail),'sm')))))
      : el('p',{class:'muted'},'没有附件。'));
    for (const [relation,title] of [['child','本文子笔记'],['cited_by_note','引用本文的笔记']]) {
      const group=card.notes.filter(note=>note.relation===relation);
      add(body,el('h3',{},title),group.length?el('div',{class:'result-list'},group.map(noteRow)):el('p',{class:'muted'},'没有笔记。'));
    }
    if (card.mergeConflicts.length) add(body,el('details',{},el('summary',{},'待处理的合并冲突'),
      el('p',{class:'small-text'},'以下为现值和合并来源值。可在上方编辑保留的字段。'),
      el('pre',{},JSON.stringify(card.mergeConflicts,null,2))));
    const values=Object.entries(card.metadata).filter(([,value])=>typeof value==='string'&&value).slice(0,35);
    if (values.length) add(body,el('details',{},el('summary',{},'原始书目信息'),el('dl',{},
      values.map(([key,value])=>[el('dt',{},key),el('dd',{},value)]))));
    normalizedFocus(focus.annotationId?'annotation-'+focus.annotationId:focus.attachmentId?'attachment-'+focus.attachmentId:focus.fieldId?'field-'+focus.fieldId:null);
  } catch (error) { if(currentDialog===key) replace(body,empty('无法打开文献',error.message)); }
}
function noteRow(note:any) {
  return el('article',{class:'result'},el('h2',{},button(note.title||'未命名笔记',()=>showNote(note.id),'sm')),
    note.excerpt&&el('p',{},note.excerpt.slice(0,160)),
    el('div',{class:'inline'},el('span',{class:'small-text'},date(note.modified)),
      [...new Map(note.categories.map(cat=>[cat.id,cat])).values()].map((cat:any)=>el('span',{class:'chip'},cat.name))));
}
async function reloadNotes(more=false) {
  const cycle=state.lifetime;
  try {
    const data=await api('/notes'+query({libraryId:state.libraryId,collectionId:state.collectionId,recursive:state.recursive,
      categoryId:state.categoryId,paperId:state.paperId,independent:state.independent,cursor:more?state.cursor:'',limit:40}));
    if(cycle!==state.lifetime) return;
    state.rows=more?[...state.rows,...data.items]:data.items;state.cursor=data.nextCursor;state.revision=data.revision;
    ui.meta.textContent=(state.cursor?'已载入 ':'')+state.rows.length+' 篇笔记';
    replace(ui.results,state.rows.length?el('div',{class:'result-list'},state.rows.map(noteRow),
      state.cursor&&button('加载更多',()=>reloadNotes(true),'sm')):empty('没有匹配的笔记','可切换类别或文献范围。'));
  } catch(error){fail(error);}
}
function resolveLinkPosition(note:any, focus:any) {
  if (focus.paragraphId) return {id:focus.paragraphId,warning:!note.blocks.some(block=>block.id===focus.paragraphId)};
  if (focus.heading || focus.text) {
    const candidates=note.blocks.filter(block=>(!focus.heading||block.headingPath.includes(focus.heading))&&(!focus.text||block.text.includes(focus.text)));
    if (candidates.length===1) return {id:candidates[0].id,warning:false};
    const heading=note.blocks.filter(block=>/^h[1-6]$/.test(block.tag)&&block.text===focus.heading);
    if (heading.length===1) return {id:heading[0].id,warning:false};
    return {id:null,warning:true};
  }
  if (Number.isInteger(focus.line)) return {id:note.blocks[focus.line]?.id,warning:!note.blocks[focus.line]};
  return {id:null,warning:false};
}
async function showNote(id:string,focus:any={}) {
  const key='note-'+id;
  const body=showDialog('笔记详情',false,key);
  add(body,el('p',{class:'muted'},'正在载入…'));
  try {
    const note=await api('/notes/'+id);
    if (currentDialog!==key) return;
    ui.dialog.querySelector('h2').textContent=note.title||'未命名笔记';
    const content=el('div',{class:'rich-note'});
    content.innerHTML=note.html;
    content.addEventListener('click',(event:any)=>{
      const anchor=event.target.closest('[data-note-link]');
      if (!anchor) return;
      event.preventDefault();
      const link=note.links[Number(anchor.dataset.noteLink)];
      if (!link) return;
      const preview=showDialog(link.title||link.label||'笔记链接',true,'link-preview');
      if (link.targetId) {
        if (link.targetKind==='note') api('/notes/'+link.targetId).then(value=> {
          if (currentDialog==='link-preview'&&value.excerpt) preview.prepend(el('p',{},value.excerpt));
        }).catch(()=>{});
        preview.append(button('打开链接',()=>{
          if (link.targetKind==='note') return showNote(link.targetId,link);
          if (link.annotationId || link.targetKind==='attachment') return openSource(link.targetId,link.annotationId);
          return showCard(link.targetId);
        },'primary'));
        if (link.kind==='note'&&link.line!=null&&!state.demo) preview.append(button('在 Zotero 中打开定位',()=>openSource(link.targetId,undefined,link.line),'sm'));
      } else preview.append(empty('目标暂不可用','目标可能已移除，或尚未同步到本机。'));
      preview.append(el('p',{class:'small-text'},link.uri),button('返回笔记',()=>showNote(id,{paragraphId:link.position}),'sm'));
    });
    const position=resolveLinkPosition(note,focus);
    replace(body,el('p',{class:'small-text'},'更新于 '+date(note.modified)),
      position.warning&&el('div',{class:'notice'},'原定位已变化，请使用目录或阅读笔记正文。'),
      el('div',{class:'dialog-actions'},button('编辑类别',()=>editNoteCategories(note),'sm'),
        button('在 Zotero 中查看',()=>openSource(id),'sm',{disabled:state.demo}),
        note.relatedPapers.map(paper=>button(paper.title,()=>showCard(paper.id),'sm')),
        note.relatedPapers.length===1&&button('查看同论文笔记',()=>{ui.dialog.close();choose('notes',{paperId:note.relatedPapers[0].id});},'sm')),
      el('div',{class:'inline'},[...new Map(note.categories.map(cat=>[cat.id,cat])).values()].map((cat:any)=>el('span',{class:'chip'},cat.name))),
      note.blocks.some(block=>/^h[1-6]$/.test(block.tag))&&el('nav',{class:'toc','aria-label':'笔记目录'},note.blocks.filter(block=>/^h[1-6]$/.test(block.tag))
        .map(block=>button(block.text,()=>normalizedFocus(block.id),'sm'))),content);
    normalizedFocus(position.id);
  } catch(error){if(currentDialog===key) replace(body,empty('无法打开笔记',error.message));}
}
function editNoteCategories(note:any) {
  const body=showDialog('编辑笔记类别',true,'note-categories');
  const selected=new Set(note.categories.filter(x=>x.origin==='manual').map(x=>x.id));
  const ruled=new Set(note.categories.filter(x=>x.origin==='rule').map(x=>x.id));
  const error=el('p',{class:'form-error',role:'alert'});
  add(body,el('div',{class:'form-stack'},state.info.categories.map(cat=>toggle(cat.name+(ruled.has(cat.id)?'（标签规则已匹配）':''),selected.has(cat.id),event=>{
    if(event.target.checked)selected.add(cat.id);else selected.delete(cat.id);
  })),error,el('div',{class:'dialog-actions end'},button('返回',()=>showNote(note.id)),button('保存',async()=>{
    try{await api('/notes/'+note.id+'/categories','PUT',{categoryIds:[...selected],expectedRevision:note.localRevision});toast('已保存笔记类别');await showNote(note.id);}
    catch(e){formError(error,e);}
  },'primary'))));
}
async function showDefinitions(family:string) {
  const path=family==='field'?'/field-defs':'/note-categories';
  const body=showDialog(family==='field'?'自定义字段':'笔记类别',true,'definitions');
  try{
    const data=await api(path);
    add(body,el('div',{class:'form-stack'},data.items.map(def=>el('div',{class:'details-section'},
      el('header',{},el('b',{},def.name+(def.archived?'（已归档）':'')),button('编辑',()=>editDefinition(family,def),'sm')))),
      button(family==='field'?'新增字段':'新增类别',()=>editDefinition(family),'primary')));
  }catch(error){fail(error);}
}
function editDefinition(family:string,def?:any) {
  const isField=family==='field';
  const body=showDialog(def?'编辑定义':isField?'新增自定义字段':'新增笔记类别',true,'def-edit');
  const types=[['text','文本'],['number','数值'],['date','日期'],['enum','枚举'],['rich','图文混排']];
  const name=el('input',{class:'textbox',required:true,maxlength:100,value:def?.name??'',name:'title'});
  const type=select(types,def?.type??'text',()=>{choices.hidden=type.value!=='enum';},'字段类型');
  if(def) type.disabled=true;
  const configuration=el('input',{class:'textbox',placeholder:isField?'用逗号分隔选项':'用逗号分隔 Zotero 标签',
    value:(isField?def?.config.options:def?.config.tags)?.join('，')??''});
  const choices=label(isField?'枚举选项':'标签规则',configuration);choices.hidden=isField&&type.value!=='enum';
  const pinned=toggle('固定为论文表格列',!!def?.config.pinned,()=>{});
  const archived=toggle('归档',!!def?.archived,()=>{});
  const error=el('p',{class:'form-error',role:'alert'});
  add(body,el('form',{class:'form-stack',onsubmit:async (event:any)=>{
    event.preventDefault();
    const values=configuration.value.split(/[，,]/).map(value=>value.trim()).filter(Boolean);
    const config=isField?(type.value==='enum'?{options:values}:{}):{tags:values,pinned:pinned.querySelector('input').checked};
    try{
      const path=(isField?'/field-defs':'/note-categories')+(def?'/'+def.id:'');
      await api(path,def?'PATCH':'POST',{name:name.value,...(isField?{type:type.value}:{}),config,archived:archived.querySelector('input').checked});
      toast('已保存 '+name.value);ui.dialog.close();await getInfo();renderPage();
    }catch(e){formError(error,e);}
  }},label('名称',name),isField&&label('字段类型',type),choices,!isField&&pinned,def&&archived,error,
    el('div',{class:'dialog-actions end'},button('取消',()=>ui.dialog.close()),el('button',{class:'button primary',type:'submit'},'保存'))));
  name.focus();
}
async function editField(row:any,field:any,onSaved?:any) {
  const body=showDialog('编辑 '+field.name,true,'field-edit');
  const original=row.local.fields[field.id];
  const error=el('p',{class:'form-error',role:'alert'});
  const valueType=field.type;
  const input=valueType==='enum'?select([['','无'],...field.config.options.map(value=>[value,value])],original??'',()=>{},field.name)
    : valueType==='text'?el('textarea',{'aria-label':field.name},original??'')
      : el('input',{class:'textbox',type:valueType==='rich'?'text':valueType,value:original??'',step:valueType==='number'?'any':null,'aria-label':field.name});
  const blocks=valueType==='rich'&&Array.isArray(original)?structuredClone(original):[];
  const editor=el('div',{});
  let uploading=0;
  function drawBlocks() {
    editor.replaceChildren(...blocks.map((block,index)=>el('div',{class:'block'},
      block.type==='text'?el('textarea',{'aria-label':'文字块 '+(index+1),oninput:(event:any)=>{block.text=event.target.value;}},block.text)
        : el('div',{},el('img',{src:'/v1/assets/'+block.assetId,alt:block.alt??''}),
          label('图注',el('input',{class:'textbox',value:block.caption??'',oninput:(event:any)=>{block.caption=event.target.value;}})),
          label('图片说明',el('input',{class:'textbox',value:block.alt??'',oninput:(event:any)=>{block.alt=event.target.value;}}))),
      el('div',{class:'inline'},button('上移',()=>{[blocks[index-1],blocks[index]]=[blocks[index],blocks[index-1]];drawBlocks();},'sm',{disabled:index===0}),
        button('下移',()=>{[blocks[index],blocks[index+1]]=[blocks[index+1],blocks[index]];drawBlocks();},'sm',{disabled:index===blocks.length-1}),
        button('移除',()=>{blocks.splice(index,1);drawBlocks();},'sm danger')))));
  }
  async function images(files:File[]) {
    if (!files.length) return;
    uploading++;error.textContent='正在保存图片…';
    try {
      for(const file of files){
        const asset=await api('/assets','POST',file,undefined,{'X-Filename':encodeURIComponent(file.name||'粘贴图片')});
        blocks.push({type:'image',assetId:asset.assetId,caption:'',alt:''});
      }
      error.textContent='';drawBlocks();
    }catch(e){formError(error,e);}finally{uploading--;}
  }
  const form=el('form',{class:'form-stack',onsubmit:async (event:any)=>{
    event.preventDefault();
    if(uploading)return;
    const value=valueType==='rich'?blocks:input.value===''?null:valueType==='number'?Number(input.value):input.value;
    try{
      const result=await api('/items/'+row.id+'/local','PATCH',{expectedRevision:row.local.revision,fields:{[field.id]:value}});
      row.local=result.local;toast('已保存 '+field.name);
      if(onSaved)onSaved();else {ui.dialog.close();drawItems();}
    }catch(e){if(e.current)row.local=e.current;formError(error,e);}
  }});
  if(valueType==='rich'){
    const picker=el('input',{type:'file',multiple:true,accept:'image/png,image/jpeg,image/gif,image/webp','aria-label':'选择图片',onchange:event=>images([...event.target.files])});
    const drop=el('div',{class:'drop-zone',tabindex:0,
      ondragover:event=>event.preventDefault(),ondrop:event=>{event.preventDefault();void images([...event.dataTransfer.files]);}},'拖入图片，或在此粘贴文字与图片');
    form.addEventListener('paste',(event:ClipboardEvent)=>{
      const files=[...(event.clipboardData?.files??[])].filter(file=>file.type.startsWith('image/'));
      if(files.length){event.preventDefault();void images(files);}
      else if(event.target===drop){const text=event.clipboardData?.getData('text/plain');if(text){event.preventDefault();blocks.push({type:'text',text});drawBlocks();}}
    });
    form.append(editor,drop,el('div',{class:'inline'},button('＋ 文字',()=>{blocks.push({type:'text',text:''});drawBlocks();editor.querySelector('textarea:last-of-type')?.focus();}),picker));
    drawBlocks();
  } else form.append(input);
  form.append(error,el('div',{class:'dialog-actions end'},button('取消',()=>onSaved?onSaved():ui.dialog.close()),el('button',{class:'button primary',type:'submit'},'保存')));
  add(body,form);
}
function drawSearchForm(auto=false) {
  const request=state.search;
  const filters=request.filters;
  const field=el('input',{class:'textbox',type:'search',name:'pattern',placeholder:'输入关键词，或选择正则表达式',value:request.pattern,
    'aria-label':'搜索表达式',required:true,maxlength:1000});
  const mode=select([['keyword','关键词'],['regex','正则表达式']],request.mode,event=>{
    request.mode=event.target.value;
    regexSettings.hidden=request.mode!=='regex';
  },'搜索模式');
  const submit=el('button',{type:'submit',class:'button primary'},'搜索');
  const cancel=button('取消搜索',()=>stopSearch(true),'',{id:'cancel-search',disabled:true});
  const regexSettings=el('div',{class:'inline',hidden:request.mode!=='regex'},
    toggle('区分大小写',request.caseSensitive,event=>{request.caseSensitive=event.target.checked;}),
    toggle('多行锚点',request.multiline,event=>{request.multiline=event.target.checked;}),
    toggle('点号匹配换行',request.dotAll,event=>{request.dotAll=event.target.checked;}));
  const rating=select([['','全部评分'],['0','0 星'],['1','1 星'],['2','2 星'],['3','3 星']],filters.rating??'',e=>{filters.rating=e.target.value;},'评分');
  const library=select([['','全部文库'],...state.info.libraries.map(lib=>[lib.id,lib.title])],filters.libraryId??'',e=>{filters.libraryId=e.target.value;},'文库');
  const collection=select([['','全部文献分类'],...state.info.items.map(item=>[item.id,item.path])],filters.collectionId??'',e=>{filters.collectionId=e.target.value;},'分类');
  const category=select([['','全部笔记类别'],['uncategorized','未分类笔记'],...state.info.categories.map(cat=>[cat.id,cat.name])],
    filters.categoryId??'',e=>{filters.categoryId=e.target.value;},'笔记类别');
  const fieldName=select([['','全部字段'],...[...new Set(fieldNames())].map(name=>[name,name])],filters.field??'',e=>{filters.field=e.target.value;},'字段');
  const kind=select([['','全部对象'],['item','文献'],['note','笔记'],['attachment','独立附件']],filters.kind??'',e=>{filters.kind=e.target.value;},'对象类型');
  replace(ui.controls,el('form',{class:'search-form',onsubmit:(event:any)=>{
    event.preventDefault();request.pattern=field.value;void runSearch(null);
  }},el('div',{class:'search-main'},mode,field,submit,cancel),
    el('div',{class:'search-filter'},library,collection,toggle('含子分类',!!filters.recursive,e=>{filters.recursive=e.target.checked;}),category,kind,fieldName,rating,regexSettings)));
  if(auto)void runSearch(null);
  else if(state.lastSearch) drawSearchResults();
  else add(ui.results,empty('搜索文献和笔记','支持中文短词、引号短语和 RE2 正则。'));
}
function stopSearch(show:boolean) {
  if(!state.activeSearch)return;
  state.activeSearch.abort();
  state.activeSearch=null;
  if(show){
    $('#cancel-search')?.setAttribute('disabled','');
    toast('搜索已取消');
  }
}
async function runSearch(cursor:string|null) {
  stopSearch(false);
  const controller=new AbortController();
  state.activeSearch=controller;
  $('#cancel-search')?.removeAttribute('disabled');
  if(!cursor){
    state.rows=[];state.cursor=null;state.lastSearch=null;
    $('#export-search')?.setAttribute('disabled','');
    replace(ui.results,empty('正在搜索'));
  }
  const request=cursor?state.lastSearch:structuredClone(state.search);
  try{
    const page=await api('/search','POST',{...request,cursor,limit:32},controller.signal);
    if(state.activeSearch!==controller||state.page!=='search')return;
    state.lastSearch=request;
    state.rows=cursor?[...state.rows,...page.items]:page.items;state.cursor=page.nextCursor;state.revision=page.revision;
    state.searchPartial=page.partial;
    $('#export-search')?.removeAttribute('disabled');
    drawSearchResults();
  }catch(error){
    if(error.name!=='AbortError'&&state.activeSearch===controller)replace(ui.results,empty(error.message,error.detail??''));
  }finally{
    if(state.activeSearch===controller){state.activeSearch=null;$('#cancel-search')?.setAttribute('disabled','');}
  }
}
function drawSearchResults(){
  ui.meta.textContent=(state.searchPartial?'部分结果 · ':'')+state.rows.length+' 个命中对象';
  const open=(row:any,location:Attributes={})=>row.kind==='note'?showNote(row.id,location):showCard(row.id,location);
  const results=state.rows.map(row=>el('article',{class:'result'},el('h2',{},button(row.title||'未命名',()=>open(row),'sm')),
    row.hits.map(hit=>el('button',{class:'hit',type:'button',onclick:()=>open(row,hit.location)},
      el('b',{},hit.field+(hit.location?.pageLabel?' · 第 '+hit.location.pageLabel+' 页':'')+'　'),
      hit.before,el('mark',{},hit.match),hit.after))));
  replace(ui.results,...(results.length?[el('div',{class:'result-list'},results)]:
    [empty(state.cursor?'当前分片暂无匹配':'没有找到匹配结果',state.cursor?'继续扫描其余候选对象。':'可调整关键词或筛选范围。')]),
    state.cursor&&el('div',{class:'dialog-actions'},button(state.searchPartial?'继续扫描':'加载更多',()=>runSearch(state.cursor),'sm')));
}
async function showStatus() {
  const body=showDialog('同步状态',true,'status');
  try{
    const info=await api('/status');
    add(body,el('p',{class:'small-text'},state.status),
      info.libraries.map(lib=>el('div',{class:'details-section'},el('b',{},lib.title),el('p',{class:'small-text'},
        '状态 '+lib.phase+' · 待处理 '+lib.pending+' · 最后成功 '+(lib.last_success?new Date(lib.last_success).toLocaleString('zh-CN'):'—')))),
      info.resources.map(row=>el('p',{class:'small-text'},({pending:'资源待处理',ready:'OCR 完成',ocrUnavailable:'OCR 不可用',error:'OCR 处理失败'}[row.status]??row.status)+' · '+row.count+' 张')),
      info.mergeConflicts>0&&el('p',{class:'small-text'},'待处理合并冲突 '+info.mergeConflicts+' 条'));
    if(!state.demo){
      add(body,el('h3',{},'配对采集器'),el('p',{},'在 Zotero 的「工具 → Zotero Desk…」中输入本机地址和配对码。'),
        button('显示配对信息',async(event:any)=>{
          try{
            const trigger=event.currentTarget;
            const pairing=await api('/pairing');
            trigger.remove();
            add(body,el('input',{class:'textbox',value:pairing.origin,readonly:true,'aria-label':'本机地址'}),
              el('input',{class:'textbox',value:pairing.code,readonly:true,'aria-label':'配对码'}),
              button('复制配对码',()=>navigator.clipboard.writeText(pairing.code).then(()=>toast('已复制配对码'),fail),'sm'));
          }catch(error){fail(error);}
        },'primary'));
    }
  }catch(error){fail(error);}
}
function showExport(){
  const body=showDialog('导出 AI 可读快照',true,'export');
  const captures={
    collectionId:state.collectionId,recursive:state.recursive,search:state.lastSearch,
  };
  const choices=[['all','全库']];
  if(captures.collectionId)choices.push(['collection','当前分类'+(captures.recursive?'（含子分类）':'')]);
  if(state.page==='search'&&captures.search)choices.push(['search','当前搜索的完整结果']);
  const scope=select(choices,choices.at(-1)[0],()=>{},'导出范围');
  const status=el('p',{class:'small-text',role:'status'});
  const actions=el('div',{class:'dialog-actions end'});
  add(body,el('div',{class:'form-stack'},label('导出范围',scope),el('p',{class:'small-text'},'ZIP 包含 UTF-8 JSONL、分类结构和可用图片。PDF 保留 Zotero 定位链接。'),status,actions));
  const start=button('开始导出',async()=>{
    start.disabled=true;
    try{
      const request={scope:scope.value,format:'zip-jsonl',...(scope.value==='collection'?{collectionId:captures.collectionId,recursive:captures.recursive}:{}),
        ...(scope.value==='search'?{search:captures.search}:{})};
      const {jobId}=await api('/exports','POST',request);
      const cancel=button('取消导出',()=>api('/jobs/'+jobId,'DELETE').catch(fail),'sm');
      actions.append(cancel);
      const poll=async()=>{
        try{
          const job=await api('/jobs/'+jobId);
          if(job.status==='running'){
            status.textContent=(job.progress?.phase??'正在准备')+(job.progress?.total?' · '+job.progress.done+' / '+job.progress.total:'');
            setTimeout(poll,550);
          }else{
            cancel.remove();start.disabled=false;
            status.textContent=job.status==='complete'?'导出完成 · 版本 '+job.result.revision+(job.result.missing?' · '+job.result.missing+' 项资源缺失':'')
              : job.status==='cancelled'?'已取消':job.error??'导出失败';
            if(job.download){
              actions.append(el('a',{class:'button primary',href:job.download},'下载 ZIP'));
              if(!ui.dialog.open)toast('导出完成');
            }
          }
        }catch(error){formError(status,error);start.disabled=false;}
      };
      void poll();
    }catch(error){formError(status,error);start.disabled=false;}
  },'primary');
  actions.append(start);
}
$('#quick-search').addEventListener('submit',event=>{
  event.preventDefault();
  const pattern=ui.quick.value.trim();
  if(!pattern)return;
  state.search={pattern,mode:'keyword',filters:{},caseSensitive:false,multiline:false,dotAll:false};
  state.lastSearch=null;
  choose('search');
  drawSearchForm(true);
});
$('#sync-status').onclick=showStatus;
$('#category-add').onclick=()=>editDefinition('category');
const themeButton = $('#theme-button');
themeButton.prepend(icon('palette'));
themeButton.onclick=showTheme;
try {
  const savedColor = localStorage.getItem(themeStorageKey)?.toLowerCase();
  if (savedColor && /^#[0-9a-f]{6}$/.test(savedColor)) applyThemeColor(savedColor);
} catch {
  // Keep the default theme when browser storage is unavailable.
}
ui.sidebarToggle.onclick=()=>setSidebar(true);
ui.scrim.onclick=()=>setSidebar(false);
matchMedia('(max-width: 680px)').addEventListener('change',event=>{
  if (!event.matches && !ui.scrim.hidden) setSidebar(false);
});
document.addEventListener('keydown',event=>{
  if(event.key==='/'&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!ui.dialog.open&&!event.target.closest('input,textarea,select,[contenteditable]')){
    event.preventDefault();ui.quick.focus();
  }
  if(event.key==='Escape'){
    ui.preview.hidden=true;
    if(!ui.dialog.open&&!ui.scrim.hidden)setSidebar(false);
  }
});
async function boot(){
  try{
    const session=await api('/session');state.csrf=session.csrf;state.demo=session.demo;
    await getInfo();renderPage();
    const events=new EventSource('/v1/events');
    events.onmessage=event=>{
      const data=JSON.parse(event.data);
      if(data.revision<=state.revision&&!data.fullRefresh)return;
      clearTimeout(refreshTimer);
      refreshTimer=setTimeout(async()=>{
        try{
          await getInfo();
          if(state.page==='items')await reloadItems(false,true);
          if(state.page==='notes')await reloadNotes();
        }catch(e){fail(e);}
      },100);
    };
    setInterval(()=>getInfo().catch(()=>{}),9000);
  }catch(error){replace(ui.results,empty('无法连接本机服务',error.message));}
}
void boot();
