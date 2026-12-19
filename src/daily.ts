import { App, MarkdownView, TFile, TFolder, moment, normalizePath } from 'obsidian';
import { appendPatch, applyPatch, changePatch, MemoError, type Patch, type RecordLine } from './records';

export interface Config { folder: string; format: string; template: string }
export interface Memo extends RecordLine { path: string; day: string }
type DateValue = ReturnType<typeof moment>;
type CoreBridge = {internalPlugins?: { getPluginById?(id: string): {
  enabled?: boolean; instance?: { options?: Partial<Config> & {dateFormat?: string; timeFormat?: string} }
} | null }};

function clean(path: string) {
  if (/(^|[\\/])\.\.?(?:[\\/]|$)|^[A-Za-z]:|[\r\n\0]/.test(path))
    throw new MemoError('日记路径无效，请检查核心「日记」设置。');
  return path && path !== '/' ? normalizePath(path).replace(/^\/+|\/+$/g,'') : '';
}

// This is the only dependency on internal Daily Notes options. Never guess a vault path on failure.
export function config(app: App): Config {
  const plugin = (app as App & CoreBridge).internalPlugins?.getPluginById?.('daily-notes');
  if (!plugin?.enabled) throw new MemoError('请在「设置 → 核心插件」启用「日记」后重试。');
  const o = plugin.instance?.options;
  if (!o || typeof o !== 'object' || [o.folder,o.format,o.template].some(x => x != null && typeof x !== 'string'))
    throw new MemoError('无法读取日记配置，请检查核心「日记」后重试。');
  return {folder: clean(o.folder || ''), format: o.format || 'YYYY-MM-DD', template: clean(o.template || '')};
}

export function signature(c: Config) { return JSON.stringify(c); }
function fileName(c: Config, d: DateValue) {
  return clean((c.folder ? c.folder + '/' : '') + d.format(c.format) + '.md');
}
export function matchDay(c: Config, path: string) {
  const base = c.folder ? c.folder + '/' : '';
  if (!path.startsWith(base) || !path.endsWith('.md')) return '';
  const part = path.slice(base.length,-3);
  // Quickly reject unrelated notes, especially in vaults with daily notes in the root.
  if (c.format === 'YYYY-MM-DD' && !/^\d{4}-\d\d-\d\d$/.test(part)) return '';
  const d = moment(part,c.format,true);
  return d.isValid() && fileName(c,d) === path ? d.format('YYYY-MM-DD') : '';
}
export function message(e: unknown) {
  return e instanceof MemoError ? e.message : '操作失败，请检查日记路径、文件权限或同步状态后重试。';
}

async function template(app: App, c: Config, date: DateValue, path: string) {
  if (!c.template) return '';
  const name = c.template.replace(/\.md$/i,'');
  const note = app.vault.getAbstractFileByPath(name + '.md');
  if (!(note instanceof TFile) || note.path === path)
    throw new MemoError('找不到有效的日记模板，请检查核心「日记」中的模板位置。');
  const data = await app.vault.read(note);
  const title = path.split('/').pop()!.slice(0,-3);
  const defaults = (app as App & CoreBridge).internalPlugins?.getPluginById?.('templates')?.instance?.options;
  return data.replace(/\{\{(date|time|title)(?::([^}]+))?\}\}/gi,(_,key: string,fmt?: string) => {
    switch (key.toLowerCase()) {
      case 'title': return title;
      case 'time': return date.format(fmt || defaults?.timeFormat || 'HH:mm');
      default: return date.format(fmt || defaults?.dateFormat || 'YYYY-MM-DD');
    }
  });
}

function editorFor(app: App, file: TFile) {
  for (const leaf of app.workspace.getLeavesOfType('markdown')) {
    const view = leaf.view;
    if (view instanceof MarkdownView && view.file === file && view.getMode() === 'source') return view;
  }
  return null;
}

export function readFile(app: App, file: TFile) {
  return editorFor(app,file)?.editor.getValue() ?? app.vault.cachedRead(file);
}

async function update(app: App, file: TFile, c: Config, path: string, patch: (s: string) => Patch) {
  const check = () => {
    if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file ||
        signature(config(app)) !== signature(c))
      throw new MemoError('日记配置或文件已变化，请检查后重试。');
  };
  check();
  const view = editorFor(app,file);
  if (view) {
    const editor = view.editor;
    const edit = patch(editor.getValue());
    editor.replaceRange(edit.insert,editor.offsetToPos(edit.from),editor.offsetToPos(edit.to));
    try { await view.save(); }
    catch { throw new MemoError('编辑器已更新，但保存失败，请检查日记后再操作。'); }
    return;
  }
  await app.vault.process(file, data => {
    check();
    if (editorFor(app,file)) throw new MemoError('日记刚在编辑器中打开，请重新确认。');
    return applyPatch(data,patch(data));
  });
}

export async function saveNew(app: App, text: string, date = moment()) {
  const c = config(app);
  const path = fileName(c,date);
  if (matchDay(c,path) !== date.format('YYYY-MM-DD'))
    throw new MemoError('无法从日记文件名还原日期，请检查「日记」日期格式。');
  const transform = (s: string) => appendPatch(s,date.format('HH:mm'),text);
  let file = app.vault.getAbstractFileByPath(path);
  if (!file) {
    const initial = await template(app,c,date,path);
    const value = applyPatch(initial,transform(initial));
    const parent = path.slice(0,Math.max(0,path.lastIndexOf('/')));
    if (parent && !app.vault.getAbstractFileByPath(parent)) {
      try { await app.vault.createFolder(parent); }
      catch (e) { if (!(app.vault.getAbstractFileByPath(parent) instanceof TFolder)) throw e; }
    }
    if (signature(config(app)) !== signature(c)) throw new MemoError('日记配置已变化，请重试。');
    if (!app.vault.getAbstractFileByPath(path)) {
      try { return await app.vault.create(path,value); }
      catch { throw new MemoError('新建日记失败或文件已存在，请检查后再试。'); }
    }
    file = app.vault.getAbstractFileByPath(path);
  }
  if (!(file instanceof TFile)) throw new MemoError('日记位置不是文件，请检查路径。');
  await update(app,file,c,path,transform);
  return file;
}

export async function revise(app: App, original: Memo, text: string | null) {
  const c = config(app);
  const file = app.vault.getAbstractFileByPath(original.path);
  if (!(file instanceof TFile) || matchDay(c,file.path) !== original.day)
    throw new MemoError('原日记已移动、删除或不在日记范围内，请核对后重试。');
  await update(app,file,c,original.path,s => changePatch(s,original,text));
  return file;
}
