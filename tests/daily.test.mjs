import { test } from 'node:test';
import assert from 'node:assert/strict';
import moment from 'moment';
import 'moment/locale/zh-cn.js';
import { build } from 'esbuild';

const source = await build({
  entryPoints: ['src/daily.ts'], platform: 'node', format: 'esm', bundle: true, write: false,
  plugins: [{
    name: 'obsidian-test-double',
    setup(b) {
      b.onResolve({filter:/^obsidian$/}, () => ({path:'obsidian', namespace:'test'}));
      b.onLoad({filter:/.*/,namespace:'test'}, () => ({
        contents:'export const {moment,TFile,TFolder,MarkdownView,normalizePath}=globalThis.testApi;'
      }));
    }
  }]
});
class TFile { constructor(path, text) { this.path=path;this.text=text; } }
class TFolder {}
globalThis.testApi={TFile,TFolder,MarkdownView:class {},moment,normalizePath:path=>path.replace(/\/+/g,'/')};
const api=await import('data:text/javascript;base64,'+Buffer.from(source.outputFiles[0].contents).toString('base64'));
delete globalThis.testApi;

function mock(options) {
  const core={enabled:true,instance:{options}};
  const files=new Map();
  const vault={
    getAbstractFileByPath:p=>files.get(p),
    async createFolder(path){files.set(path,new TFolder())},
    async create(path,text){assert.ok(!files.has(path));const f=new TFile(path,text);files.set(path,f);return f},
    async read(f){return f.text},
    async process(f,fn){f.text=fn(f.text)}
  };
  const app={vault,workspace:{getLeavesOfType:()=>[]},internalPlugins:{getPluginById:id=>id==='daily-notes'?core:null}};
  return {app,core,files};
}
const at=str=>moment(str,'YYYY-MM-DD HH:mm',true);
test('空配置采用核心默认值，未启用或无法读取时拒绝写入',async()=>{
  const {app,files,core}=mock({});
  assert.deepEqual(api.config(app),{folder:'',format:'YYYY-MM-DD',template:''});
  core.enabled=false;
  await assert.rejects(api.saveNew(app,'内容'),/启用/);
  core.enabled=true;core.instance.options=undefined;
  await assert.rejects(api.saveNew(app,'内容'),/读取/);
  assert.equal(files.size,0);
});
test('创建子目录、套用模板、再次追加、跨午夜切换日期',async()=>{
  const {app,files}=mock({folder:'日记',format:'YYYY/MM/YYYY-MM-DD',template:'模板/日记'});
  await app.vault.create('模板/日记.md','# {{title}}\n{{date}} / {{time:HH:mm}}');
  const f=await api.saveNew(app,'多行\n输入',at('2026-12-31 23:58'));
  await api.saveNew(app,'末尾',at('2026-12-31 23:59'));
  assert.equal(f.path,'日记/2026/12/2026-12-31.md');
  assert.equal(f.text,'# 2026-12-31\n2026-12-31 / 23:58\n- 23:58 多行<br>输入\n- 23:59 末尾\n');
  const next=await api.saveNew(app,'新年',at('2027-01-01 00:00'));
  assert.equal(next.path,'日记/2027/01/2027-01-01.md');
  assert.ok(files.has('日记/2027/01'));
});
test('严格检查日期、星期、目录名和扩展名',()=>{
  const {app}=mock({format:'YYYYMMDD@周dd',folder:'日记'});
  const c=api.config(app);
  assert.equal(api.matchDay(c,'日记/20261125@周三.md'),'2026-11-25');
  for(const path of ['其它/20261125@周三.md','日记/20261125@周日.md','日记/20260230@周一.md','日记/20261125@周三.txt'])
    assert.equal(api.matchDay(c,path),'');
});
test('缺失模板不创建空文件，已有日记可直接追加',async()=>{
  const {app,files}=mock({template:'未找到.md'});
  const d=at('2026-12-31 23:58');
  await assert.rejects(api.saveNew(app,'文本',d),/模板/);
  assert.equal(files.size,0);
  await app.vault.create('2026-12-31.md','原日记');
  assert.equal((await api.saveNew(app,'内容',d)).text,'原日记\n- 23:58 内容\n');
});
