import { App, ItemView, Menu, Modal, Notice, Platform, Scope, Setting, TFile, WorkspaceLeaf, setIcon } from 'obsidian';
import type Memos = require('./main');
import { config, message, revise, saveNew, type Memo } from './daily';
import { History } from './history';
import { TYPE } from './view-type';

const PAGE = 35;
const FOLD_AT = 120;
const REOPEN_AT = 24;
const DOUBLE_TAP_MS = 350;

function sameMemo(a: Memo, b: Memo) {
  return a.path === b.path && a.start === b.start && a.raw === b.raw;
}

function settings(app: App, root: HTMLElement) {
    root.empty();
    new Setting(root).setName('日记设置').setHeading();
    root.createEl('p',{text:'以下设置来自核心插件「日记」，请在「设置 → 日记」中修改。'});
    try {
      const cfg = config(app);
      for (const [key,value] of [
        ['核心日记','已启用'],['存放目录',cfg.folder || '仓库根目录'],
        ['日期格式',cfg.format],['日记模板',cfg.template || '未设置'],
      ]) new Setting(root).setName(key).setDesc(value);
    } catch (e) { new Setting(root).setName('暂停写入').setDesc(message(e)); }
    new Setting(root).setName('记录方式').setHeading();
    root.createEl('p',{text:'按 Enter 换行。点输入框右下角的铅笔图标，或按 Ctrl / ⌘ + Enter 保存到当天日记末尾。'});
    root.createEl('p',{text:'单击卡片打开对应日期的日记，双击直接编辑。触屏可轻点或连点两次，也可用「···」菜单编辑。'});
    root.createEl('p',{text:'向下浏览时输入框自动收起，悬停或点按顶部即可展开。搜索框失焦后收起并保留筛选。重新打开搜索框按 Esc 可清除筛选。'});
    root.createEl('p',{text:'所有日记中以时间开头的列表项都会显示在侧栏，包括任务。编辑和删除会直接修改原日记。'});
}

class RemoveDialog extends Modal {
  constructor(app: App, private record: Memo, private confirm: () => void) { super(app); }
  onOpen() {
    this.setTitle('删除这条记录？');
    this.contentEl.createDiv({text:this.record.day+'  '+this.record.time,cls:'ml-muted'});
    this.contentEl.createDiv({text:this.record.text,cls:'ml-body ml-confirm'});
    new Setting(this.contentEl)
      .addButton(b=>b.setButtonText('取消').onClick(()=>this.close()))
      .addButton(b=>b.setButtonText('从日记删除').setWarning().onClick(()=>{this.close();this.confirm();}));
  }
  onClose() {this.contentEl.empty();}
}

const commands = new WeakMap<EventTarget, (e: KeyboardEvent) => void>();
function shortcut(area: HTMLTextAreaElement, action: () => void) {
  let composing = false;
  area.addEventListener('compositionstart',()=>composing=true);
  area.addEventListener('compositionend',()=>composing=false);
  commands.set(area,e=>{
    if (composing || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) action();
  });
  area.addEventListener('keydown',e=>{
    if (!e.defaultPrevented && e.key === 'Enter' && (e.ctrlKey || e.metaKey))
      commands.get(area)?.(e);
  });
}

class Sidebar extends ItemView {
  private writer!: HTMLElement;
  private handle!: HTMLButtonElement;
  private preview!: HTMLElement;
  private compact = false;
  private composing = false;
  private input!: HTMLTextAreaElement;
  private submit!: HTMLButtonElement;
  private search!: HTMLInputElement;
  private searchBox!: HTMLElement;
  private searchButton!: HTMLButtonElement;
  private searchOrigin?: {offset: number; limit: number};
  private status!: HTMLElement;
  private warning!: HTMLElement;
  private feed!: HTMLElement;
  private limit = PAGE;
  private saving = false;
  private updating = false;
  private active = false;
  private later = 0;
  private debounce = 0;
  private form?: HTMLElement;
  private pending?: {row: Memo; timer: number};
  private cards = new WeakMap<EventTarget,Memo>();

  constructor(leaf: WorkspaceLeaf, private owner: Memos) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    for (const key of ['Enter','F2']) this.scope.register([],key,e=>{
      const row = e.target && this.cards.get(e.target);
      if (!row) return;
      this.cancelTap();
      if (key === 'F2') this.startEdit(row);
      else void this.openDay(row);
      return false;
    });
    this.scope.register(['Mod'],'Enter',e=>{
      if (e.target && this.contentEl.contains(e.target as Node) && commands.has(e.target)) {
        commands.get(e.target)!(e);
        return false;
      }
    });
    this.scope.register([], 'Escape', e => {
      if (e.target === this.search && !e.isComposing && !this.owner.edit) {
        this.closeSearch();
        return false;
      }
    });
  }
  getViewType() { return TYPE; }
  getDisplayText() { return this.owner.manifest.name; }
  getIcon() { return 'notebook-pen'; }
  focus() {
    if (!this.input) return;
    this.setFolded(false);
    this.input.focus({preventScroll:true});
  }

  private setFolded(fold: boolean) {
    if (fold === this.writer.hasClass('ml-folded')) return;
    if (fold) {
      this.preview.setText(this.input.value.trim().split(/\r?\n/,1)[0] || '记下此刻的想法…');
      if (this.input.ownerDocument.activeElement === this.input) this.input.blur();
    }
    this.writer.toggleClass('ml-folded',fold);
    this.handle.hidden = !fold;
  }

  private followScroll() {
    const y = this.feed.scrollTop;
    if (y <= REOPEN_AT) this.compact = false;
    else if (y >= FOLD_AT) this.compact = true;
    if (!this.compact) this.setFolded(false);
    else if (!this.composing && (Platform.isMobile || !this.writer.matches(':hover'))) this.setFolded(true);
  }

  private openSearch() {
    this.cancelTap();
    if (this.owner.edit) return;
    if (!this.searchOrigin || !this.search.value) this.searchOrigin = {offset:this.feed.scrollTop,limit:this.limit};
    this.searchButton.hidden = true;
    this.searchButton.setAttribute('aria-expanded','true');
    this.searchBox.hidden = false;
    this.search.focus({preventScroll:true});
    this.search.select();
  }

  private hideSearch() {
    // Keep results mounted so that a click on a matching card still reaches its menu.
    const query = this.search.value.trim();
    this.searchButton.toggleClass('ml-filtered',!!query);
    this.searchButton.setAttribute('aria-label',query ? '正在筛选：'+query : '搜索记录');
    this.searchButton.setAttribute('aria-expanded','false');
    this.searchButton.hidden = false;
    this.searchBox.hidden = true;
  }

  private closeSearch(restore = true) {
    const origin = this.searchOrigin;
    if (!origin) return;
    window.clearTimeout(this.debounce);
    this.searchOrigin = undefined;
    this.search.value = '';
    this.hideSearch();
    if (restore) {
      this.limit = origin.limit;
      this.render();
      this.feed.scrollTop = origin.offset;
      this.followScroll();
      this.searchButton.focus({preventScroll:true});
    }
  }

  private buildSearch(el: HTMLElement) {
    const dock = el.createDiv('ml-dock');
    this.searchButton = dock.createEl('button',{cls:'ml-find',attr:{'aria-label':'搜索记录','aria-expanded':'false'}});
    setIcon(this.searchButton,'search');
    this.searchButton.onclick = () => this.openSearch();
    const box = this.searchBox = dock.createDiv({cls:'ml-search',attr:{role:'search'}});
    box.hidden = true;
    setIcon(box.createSpan(),'search');
    this.search = box.createEl('input',{type:'search',placeholder:'搜索记录',attr:{'aria-label':'搜索记录'}});
    const close = box.createEl('button',{cls:'ml-dismiss clickable-icon',attr:{'aria-label':'关闭搜索'}});
    setIcon(close,'x');
    close.onpointerdown = e => e.preventDefault();
    close.onclick = () => this.closeSearch();
    box.addEventListener('focusout', e => {
      if (!box.contains(e.relatedTarget as Node | null)) this.hideSearch();
    });
    this.search.onkeydown = e => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        this.closeSearch();
      }
    };
    this.search.oninput = () => {
      window.clearTimeout(this.debounce);
      this.debounce = window.setTimeout(()=>{
        this.limit = PAGE; this.feed.scrollTop = 0; this.render();
      },100);
    };
  }

  async onOpen() {
    this.active = true;
    const el = this.contentEl;
    el.empty();
    el.addClass('ml-root');
    const top = el.createDiv('ml-top');
    this.compact = this.composing = false;
    this.searchOrigin = undefined;
    this.writer = top.createDiv('ml-writer');
    this.handle = this.writer.createEl('button',{cls:'ml-handle',attr:{'aria-label':'展开记录框'}});
    this.handle.hidden = true;
    setIcon(this.handle.createSpan(),'square-pen');
    this.preview = this.handle.createSpan('ml-preview');
    this.handle.onclick = () => this.focus();
    this.writer.onpointerenter = e => {
      if (e.pointerType === 'mouse') this.setFolded(false);
    };
    this.writer.onpointerleave = () => {
      if (this.compact && !this.composing && !this.writer.matches(':focus-within')) this.setFolded(true);
    };
    this.writer.addEventListener('focusout', () => queueMicrotask(()=>{
      if (this.active && this.compact && !this.composing && !this.writer.matches(':hover,:focus-within'))
        this.setFolded(true);
    }));
    const composer = this.writer.createDiv('ml-composer');
    this.input = composer.createEl('textarea',{attr:{placeholder:'记下此刻的想法…',rows:'3','aria-label':'记录内容'}});
    this.input.value = this.owner.draft;
    this.input.oninput = () => this.owner.draft = this.input.value;
    this.input.addEventListener('compositionstart', () => this.composing = true);
    this.input.addEventListener('compositionend', () => this.composing = false);
    shortcut(this.input,()=>void this.add());
    this.submit = composer.createEl('button',{cls:'ml-save clickable-icon',attr:{'aria-label':'保存记录'}});
    setIcon(this.submit,'square-pen');
    this.submit.onclick = () => void this.add();
    this.warning = top.createDiv({cls:'ml-warning',attr:{role:'alert'}});
    this.status = top.createDiv({cls:'ml-status',attr:{role:'status'}});
    this.feed = el.createDiv('ml-feed');
    this.feed.onscroll = () => { this.cancelTap(); this.followScroll(); };
    this.buildSearch(el);
    if (this.owner.edit) this.showEditor();
    this.app.workspace.onLayoutReady(()=>{
      if (!this.active) return;
      this.later = window.setTimeout(()=>{
        if (!this.active) return;
        const index = this.owner.index();
        index.check(); this.render();
      },30);
    });
  }

  async onClose() {
    this.active = false;
    this.cancelTap();
    window.clearTimeout(this.later);
    window.clearTimeout(this.debounce);
    this.form = undefined;
    this.contentEl.empty();
  }

  private async add() {
    if (this.saving) return;
    const value = this.input.value;
    if (!value.trim()) { this.focus(); return; }
    this.saving = true;
    this.submit.disabled = true;
    this.warning.empty();
    try {
      const file = await saveNew(this.app,value);
      if (this.owner.draft === value) this.owner.draft = '';
      if (this.input.value === value) this.input.value = '';
      if (this.active) {
        this.closeSearch(false);
        this.compact = false; this.limit = PAGE; this.feed.scrollTop = 0;
        this.focus();
      }
      void this.owner.history?.refresh(file.path);
    } catch (e) {
      if (this.active) {
        this.owner.history?.check();
        if (!this.owner.history?.error) this.warning.setText(message(e));
      }
      else new Notice(message(e));
    } finally { this.saving = this.submit.disabled = false; }
  }

  private cancelTap() {
    if (this.pending) window.clearTimeout(this.pending.timer);
    this.pending = undefined;
  }

  private async openDay(row: Memo) {
    const file = this.app.vault.getAbstractFileByPath(row.path);
    if (!(file instanceof TFile)) {
      new Notice('找不到这篇日记，文件可能已移动或删除。');
      void this.owner.history?.refresh(row.path);
      return;
    }
    const ws = this.app.workspace;
    try {
      const existing = ws.getLeavesOfType('markdown').find(leaf =>
        leaf.getRoot() === ws.rootSplit && leaf.getViewState().state?.file === file.path);
      if (existing) {
        await ws.revealLeaf(existing);
        ws.setActiveLeaf(existing,{focus:true});
      } else await ws.getLeaf(false).openFile(file,{active:true});
      if (Platform.isMobile) ws.rightSplit.collapse();
    } catch { new Notice('无法打开这篇日记，请检查文件后重试。'); }
  }

  private startEdit(row: Memo) {
    if (this.owner.edit) { new Notice('请先保存或取消当前编辑。'); return; }
    this.owner.edit = {original:row,text:row.text,warning:''};
    this.render();
    const area = this.form?.querySelector('textarea');
    area?.focus();
    area?.setSelectionRange(area.value.length,area.value.length);
  }

  private bindCard(card: HTMLElement, row: Memo) {
    card.tabIndex = 0;
    card.setAttribute('aria-keyshortcuts','Enter F2');
    this.cards.set(card,row);
    card.onmousedown = e => {
      if (e.detail === 2 && this.pending) e.preventDefault();
    };
    card.onclick = e => {
      const last = this.pending;
      this.cancelTap();
      if ((e.target as Element).closest('button')) return;
      const selection = card.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && card.contains(selection.anchorNode)) return;
      // Touch browsers may emit two independent clicks without a dblclick event.
      if (last && sameMemo(last.row,row)) { this.startEdit(row); return; }
      this.pending = {row,timer:window.setTimeout(()=>{
        this.pending = undefined;
        void this.openDay(row);
      }, DOUBLE_TAP_MS)};
    };
  }

  private options(event: MouseEvent, row: Memo) {
    const menu = new Menu();
    menu.addItem(item=>item.setTitle('编辑').setIcon('pencil').onClick(()=>this.startEdit(row)));
    menu.addItem(item=>item.setTitle('删除').setIcon('trash-2').onClick(()=>{
      if (this.owner.edit) {new Notice('请先保存或取消当前编辑。');return;}
      new RemoveDialog(this.app,row,()=>void this.mutate(row,null)).open();
    }));
    menu.showAtMouseEvent(event);
  }

  private async mutate(row: Memo, text: string | null) {
    if (this.updating) return;
    this.updating = true;
    const form = this.form;
    const controls = form?.querySelectorAll('button,textarea') as NodeListOf<HTMLInputElement> | undefined;
    controls?.forEach(c=>c.disabled=true);
    try {
      const file = await revise(this.app,row,text);
      if (text !== null) {this.owner.edit = undefined;this.form?.remove();this.form = undefined;}
      await this.owner.history?.refresh(file.path);
      this.render();
    } catch (e) {
      const msg = message(e);
      if (this.owner.edit && text !== null) {
        this.owner.edit.warning = msg;
        this.form?.querySelector('.ml-warning')?.setText(msg);
      } else new Notice(msg);
      void this.owner.history?.refresh(row.path);
    } finally {
      controls?.forEach(c=>c.disabled=false);
      this.updating = false;
    }
  }

  private showEditor() {
    const edit = this.owner.edit!;
    this.search.disabled = true;
    this.searchButton.disabled = true;
    const form = this.form = this.feed.createDiv('ml-card ml-edit');
    this.stamp(form, edit.original);
    const area = form.createEl('textarea',{attr:{'aria-label':'编辑记录',rows:'4'}});
    area.value = edit.text;
    area.oninput = () => edit.text = area.value;
    const save = () => void this.mutate(edit.original,area.value);
    shortcut(area,save);
    form.createDiv({cls:'ml-warning',text:edit.warning,attr:{role:'alert'}});
    const actions = form.createDiv('ml-actions');
    actions.createEl('button',{text:'取消'}).onclick = () => {
      this.owner.edit = undefined; form.remove(); this.form = undefined; this.render();
    };
    actions.createEl('button',{text:'保存',cls:'ml-primary'}).onclick = save;
  }

  private stamp(el: HTMLElement, row: Memo) {
    const [y,m,d] = row.day.split('-').map(Number);
    const year = y === new Date().getFullYear() ? '' : y+'年';
    const weekday = '日一二三四五六'[new Date(y,m-1,d).getDay()];
    el.createEl('time',{
      text:year+m+'月'+d+'日  周'+weekday+'  '+row.time,
      attr:{datetime:row.day+'T'+row.time}
    });
  }

  render() {
    const h = this.owner.history;
    if (!this.active || !h) return;
    this.searchButton.disabled = this.search.disabled = !!this.owner.edit;
    this.status.empty();
    if (h.error || h.failedCount) {
      this.status.createSpan({text:h.error || h.failedCount+' 篇日记读取失败'});
      this.status.createEl('button',{text:'重试'}).onclick=()=>h.check(true);
    } else if (h.busy) this.status.setText('正在加载历史记录…');
    // Keep the editor node in place while the index or query changes, preserving IME and selection.
    if (this.form && this.owner.edit && this.form.isConnected) return;
    const previous = this.feed.scrollTop;
    this.feed.empty();
    const rows = h.search(this.search.value,this.limit);
    let placed = false;
    const editing = this.owner.edit?.original;
    for (const row of rows.slice(0,this.limit)) {
      if (editing && sameMemo(row,editing)) {
        this.showEditor(); placed = true; continue;
      }
      const card = this.feed.createEl('article',{cls:'ml-card'});
      this.bindCard(card,row);
      const head = card.createDiv('ml-head');
      this.stamp(head,row);
      const btn = head.createEl('button',{cls:'ml-more clickable-icon',attr:{'aria-label':'更多操作'}});
      setIcon(btn,'ellipsis');
      btn.onclick=e=>this.options(e,row);
      card.createDiv({text:row.text,cls:'ml-body'});
    }
    if (editing && !placed) { this.showEditor();this.feed.prepend(this.form!); }
    if (rows.length > this.limit)
      this.feed.createEl('button',{text:'加载更多',cls:'ml-next'}).onclick=()=>{this.limit+=PAGE;this.render();};
    if (!rows.length && !h.busy && !h.error && !h.failedCount && !editing)
      this.feed.createDiv({text:this.search.value.trim() ? '没有匹配的记录' : '还没有记录',cls:'ml-empty'});
    this.feed.scrollTop = previous;
  }
}

export = {Sidebar, History, settings};
