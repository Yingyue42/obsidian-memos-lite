import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';

const bundle = await build({
  entryPoints:['src/main.ts'], bundle:true, write:false, format:'cjs', external:['obsidian']
});

function setup() {
  const tasks = new Map(), flags = new Map(), opened = [], leaves = [];
  let next = 0, hides = 0;
  class TFile { constructor(path) { this.path = path; } }
  const file = new TFile('2026/12/2026-12-19.md');
  const app = {
    scope: {}, vault:{getAbstractFileByPath:p=>p===file.path ? file : null},
    loadLocalStorage:k=>flags.get(k), saveLocalStorage:(k,v)=>flags.set(k,v),
    workspace:{
      onLayoutReady:f=>f(),getLeavesOfType:type=>type==='markdown'?[]:leaves,
      getRightLeaf() {
        const leaf = { setViewState:async()=>{ leaf.view = app.factory(leaf); } };
        leaves.push(leaf);
        return leaf;
      },
      revealLeaf:async()=>{},rightSplit:{ collapse(){hides++} },
      getLeaf:()=>({openFile:async f=>{opened.push(f.path)}})
    }
  };
  class Plugin {
    app=app;
    registerView(_,fn) { app.factory=fn; }
    register(fn) { this.cleanup=fn; }
    addCommand(){} addRibbonIcon(){} addSettingTab(){}
  }
  const mod = {};
  const api = {Plugin,TFile,Platform:{isMobile:true},Notice:class {},PluginSettingTab:class {},
    Modal:class {},Component:class {},ItemView:class {app=app},Scope:class {register(){}}};
  const window = {
    setTimeout(fn){tasks.set(++next,fn);return next},clearTimeout:id=>tasks.delete(id)
  };
  runInNewContext(bundle.outputFiles[0].text,{module:mod,require:()=>api,window});
  const plugin = new mod.exports();
  const flush = async()=>{
    const queue = [...tasks.values()];tasks.clear();
    for (const fn of queue) fn();
    await new Promise(resolve=>setImmediate(resolve));
  };
  return {app,file,plugin,flush,flags,leaves,opened,get hides(){return hides}};
}

test('首次展开一次，复用恢复的标签，再次加载尊重关闭状态',async()=>{
  const s=setup();
  s.plugin.onload();
  await s.app.workspace.getRightLeaf().setViewState();
  await s.flush();
  assert.equal(s.leaves.length,1);
  assert.equal(s.flags.size,1);
  s.leaves.length=0;
  s.plugin.cleanup();
  s.plugin.onload();
  await s.flush();
  assert.equal(s.leaves.length,0);
});

test('卸载时取消首次展开',async()=>{
  const s=setup();
  s.plugin.onload();s.plugin.cleanup();await s.flush();
  assert.equal(s.leaves.length,0);
  assert.equal(s.flags.size,0);
});

async function cardTest(){
  const s=setup();s.plugin.onload();await s.flush();
  const view=s.leaves[0].view;
  view.render=()=>{};
  const row={path:s.file.path,start:7,raw:'- 09:08 想法',text:'想法'};
  function card(record){
    const el={setAttribute(){},ownerDocument:{getSelection:()=>null}};
    view.bindCard(el,record);
    return (button=false)=>el.onclick({target:{closest:()=>button}});
  }
  return {...s,view,row,card,checkHides:()=>s.hides};
}

test('一次轻点按原文件路径打开日记，移动端收起抽屉，文件缺失不创建',async()=>{
  const s=await cardTest();
  s.card(s.row)();assert.deepEqual(s.opened,[]);
  await s.flush();
  assert.deepEqual(s.opened,[s.file.path]);assert.equal(s.checkHides(),1);
  s.card({...s.row,path:'丢失.md'})();await s.flush();
  assert.equal(s.opened.length,1);
});

test('同一条记录重绘后再次轻点仍进入编辑，取消待处理的跳转',async()=>{
  const s=await cardTest();
  s.card(s.row)();s.card({...s.row})();await s.flush();
  assert.equal(s.plugin.edit.text,'想法');assert.deepEqual(s.opened,[]);
});

test('同一天的不同记录、菜单操作与关闭侧栏不会误触发编辑或跳转',async()=>{
  const s=await cardTest();
  const click=s.card(s.row);
  click();s.card({...s.row,start:30})();click(true);await s.flush();
  assert.equal(s.plugin.edit,undefined);
  click();s.view.contentEl={empty(){}};await s.view.onClose();await s.flush();
  assert.deepEqual(s.opened,[]);
});
