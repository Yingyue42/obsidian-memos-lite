import { App, Component, TFile, TFolder } from 'obsidian';
import { config, matchDay, message, readFile, signature, type Config, type Memo } from './daily';
import { scan } from './records';

const pause = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

/** One lazy in-memory index. A new scan invalidates pending reads from the old configuration. */
export class History extends Component {
  private key = '';
  private epoch = 0;
  private notes = new Map<string, Memo[]>();
  private ordered?: Memo[][];
  private revisions = new Map<string, number>();
  private dirty = new Set<string>();
  private errors = new Set<string>();
  private timer = 0;
  private poll = 0;
  private delayed = 0;
  private disposed = false;
  busy = false;
  error = '';
  constructor(private app: App, private changed: () => void) { super(); }

  onload() {
    const vault = this.app.vault;
    const mark = (path: string) => {
      this.revisions.set(path,(this.revisions.get(path) ?? 0)+1);
      this.dirty.add(path);
      window.clearTimeout(this.delayed);
      this.delayed = window.setTimeout(() => {
        const files = [...this.dirty];
        this.dirty.clear();
        for (const path of files) void this.refresh(path);
      },90);
    };
    const touch = (file: TFile | TFolder | {path: string}) => {
      if (file instanceof TFile && file.extension === 'md') mark(file.path);
    };
    this.registerEvent(vault.on('create',touch));
    this.registerEvent(vault.on('modify',touch));
    this.registerEvent(vault.on('delete',touch));
    this.registerEvent(vault.on('rename',(file,old) => {
      if (file instanceof TFolder) {
        // Folder renames may not emit a separate event for every child.
        this.key = '';
      } else { mark(old); touch(file); }
    }));
    this.poll = window.setInterval(() => this.check(),2000);
    this.check();
  }

  onunload() {
    this.disposed = true;
    this.epoch++;
    window.clearTimeout(this.timer);
    window.clearTimeout(this.delayed);
    window.clearInterval(this.poll);
    this.notes.clear(); this.ordered = undefined;
  }

  private notify() {
    if (this.timer || this.disposed) return;
    this.timer = window.setTimeout(() => { this.timer = 0; this.changed(); },70);
  }

  check(force = false) {
    if (this.disposed) return;
    let c: Config;
    try { c = config(this.app); }
    catch (e) {
      const msg = message(e);
      if (this.error !== msg) {
        this.epoch++; this.key = ''; this.notes.clear(); this.ordered = undefined; this.errors.clear();
        this.busy = false; this.error = msg; this.notify();
      }
      return;
    }
    if (!force && this.key === signature(c)) return;
    this.key = signature(c);
    this.error = ''; this.busy = true;
    this.notes.clear(); this.ordered = undefined; this.errors.clear(); this.revisions.clear();
    this.notify();
    void this.loadAll(c, ++this.epoch);
  }

  private async loadAll(c: Config, epoch: number) {
    try {
      const files = this.app.vault.getMarkdownFiles();
      const queue: {file: TFile; day: string}[] = [];
      let t = performance.now();
      for (const file of files) {
        if (epoch !== this.epoch) return;
        const day = matchDay(c,file.path);
        if (day) queue.push({file,day});
        if (performance.now()-t > 6) { await pause(); t = performance.now(); }
      }
      queue.sort((a,b) => b.day.localeCompare(a.day));
      for (let i = 0; i < queue.length; i += 8) {
        if (epoch !== this.epoch) return;
        await Promise.all(queue.slice(i,i+8).map(({file,day}) => this.ingest(file,day,epoch)));
        if (i === 0 || performance.now()-t > 8) { this.notify(); await pause(); t = performance.now(); }
      }
    } catch (e) {
      if (epoch === this.epoch) this.error = message(e);
    } finally {
      if (epoch === this.epoch) { this.busy = false; this.notify(); }
    }
  }

  private async ingest(file: TFile, day: string, epoch: number) {
    const path = file.path;
    const rev = this.revisions.get(path);
    try {
      const data = await readFile(this.app,file);
      if (epoch !== this.epoch || path !== file.path || rev !== this.revisions.get(path)) return;
      const entries = scan(data).entries.map(row => ({...row,day,path}));
      this.ordered = undefined;
      if (entries.length) this.notes.set(path,entries.sort((a,b) => b.time.localeCompare(a.time) || b.start-a.start));
      else this.notes.delete(path);
      this.errors.delete(path);
    } catch {
      if (epoch === this.epoch && rev === this.revisions.get(path)) {
        this.notes.delete(path); this.ordered = undefined; this.errors.add(path);
      }
    }
  }

  async refresh(path: string) {
    if (this.disposed) return;
    this.check();
    if (!this.key) return;
    const day = matchDay(config(this.app),path);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!day || !(file instanceof TFile)) {
      const wasError = this.errors.delete(path);
      if (this.notes.delete(path) || wasError) { this.ordered = undefined; this.notify(); }
      this.revisions.delete(path);
      return;
    }
    this.revisions.set(path,(this.revisions.get(path) ?? 0)+1);
    await this.ingest(file,day,this.epoch);
    this.notify();
  }

  get failedCount() { return this.errors.size; }
  search(value: string, limit: number) {
    const query = value.toLowerCase().trim();
    const rows: Memo[] = [];
    const groups = this.ordered ??= [...this.notes.values()].sort((a,b) => b[0].day.localeCompare(a[0].day));
    for (const group of groups) {
      for (const row of group) {
        if (!query || row.text.toLowerCase().includes(query)) rows.push(row);
        if (rows.length > limit) return rows;
      }
    }
    return rows;
  }
}
