import { Notice, Plugin, PluginSettingTab } from 'obsidian';
import type { Memo } from './daily';
import type { History } from './history';
import { TYPE } from './view-type';

// esbuild bundles this module into main.js and runs its factory only on first use.
declare function require(name: './sidebar'): typeof import('./sidebar');

class Preferences extends PluginSettingTab {
  display() { require('./sidebar').settings(this.app,this.containerEl); }
}

class Memos extends Plugin {
  draft = '';
  edit?: { original: Memo; text: string; warning: string };
  history?: History;
  private opening = false;

  onload() {
    this.registerView(TYPE, leaf => new (require('./sidebar').Sidebar)(leaf,this));
    this.addCommand({id:'open',name:'打开并聚焦输入框',callback:()=>void this.open()});
    let active = true;
    this.register(() => { active = false; });
    this.app.workspace.onLayoutReady(() => {
      if (!active) return;
      this.addRibbonIcon('notebook-pen','打开 Memos',() => void this.open());
      this.addSettingTab(new Preferences(this.app,this));
      // Let Obsidian finish restoring any deferred view before creating a new tab.
      if (!this.app.loadLocalStorage(TYPE)) window.setTimeout(() => {
        if (active) void this.open(false);
      },0);
    });
  }

  index() {
    if (!this.history) {
      const {History, Sidebar} = require('./sidebar');
      this.history = this.addChild(new History(this.app, () => {
        for (const leaf of this.app.workspace.getLeavesOfType(TYPE))
          if (leaf.view instanceof Sidebar) leaf.view.render();
      }));
    }
    return this.history;
  }

  private async open(focus = true) {
    if (this.opening) return;
    this.opening = true;
    try {
      const ws = this.app.workspace;
      let leaf = ws.getLeavesOfType(TYPE)[0];
      if (!leaf) {
        const right = ws.getRightLeaf(false);
        if (!right) { new Notice('无法打开右侧栏，请稍后重试。'); return; }
        leaf = right;
        await leaf.setViewState({type:TYPE,active:focus});
      }
      await ws.revealLeaf(leaf);
      if (leaf.view instanceof require('./sidebar').Sidebar) {
        if (focus) leaf.view.focus();
        else this.app.saveLocalStorage(TYPE,true);
      }
    } catch { new Notice('无法打开 Memos，请重新打开侧栏。'); }
    finally { this.opening = false; }
  }
}

export = Memos;
