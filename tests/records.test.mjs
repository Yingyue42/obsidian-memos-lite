import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({entryPoints:['src/records.ts'],format:'esm',bundle:true,write:false});
const { scan, changePatch, appendPatch, applyPatch } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
const rows = s => scan(s).entries;
const write = (s, text) => applyPatch(s,appendPatch(s,'07:03',text));
const change = (s, row, text) => applyPatch(s,changePatch(s,row,text));

test('无需指定标题，识别时间、任务、缩进、旧版 time 标签和多种列表',()=>{
  const data = ['- 0:01 无标题','# 早上','* [ ] 09:15 待办','    - [x] 09:45 完成',
    '# 晚上','1. 22:30 回顾','+ <time>23:59</time> 休息'].join('\n');
  assert.deepEqual(rows(data).map(x=>x.time),['00:01','09:15','09:45','22:30','23:59']);
});

test('普通段落、无效时间、属性、注释和代码不纳入记录',()=>{
  const data = ['---','- 12:10 属性','---','09:12 段落','- 明天 09:20 开会','- 24:01 错',
    '- 12:60 错','- 12:11:10 秒','~~~md','- 07:30 示例','~~~','    - 12:00 缩进代码',
    '<!--','- 11:12 注释','-->','%%','- 11:15 忽略','%%','- 09:20 真正记录'].join('\n');
  assert.deepEqual(rows(data).map(r=>r.text),['真正记录']);
});

test('追加不覆盖属性和正文，沿用 CRLF，恢复空行',()=>{
  const base='---\r\n日期: 2026-11-25\r\n---\r\n# 工作';
  const result=write(base,'第一段\n\n第二段');
  assert.equal(result,base+'\r\n- 07:03 第一段<br><br>第二段\r\n');
  assert.equal(rows(result)[0].text,'第一段\n\n第二段');
  assert.equal(write('','你好'),'- 07:03 你好\n');
  assert.equal(write('正文\n','你好'),'正文\n- 07:03 你好\n');
});

test('空白内容以及未封闭的 Markdown 区域会阻止写入',()=>{
  assert.throws(()=>write('',' \n '));
  for(const s of ['---\ntitle: 示例','~~~md\n','<!--','%%']) assert.throws(()=>write(s,'内容'));
});

test('修改第二条时，保留任务标记、块引用、同行时间和相邻行',()=>{
  const s='- 09:01 一\r\n  - [x] 09:01 二 ^block-2\r\n正文\r\n';
  const target=rows(s)[1];
  assert.equal(change(s,target,'更新\n文字'),s.replace('二','更新<br>文字'));
  assert.equal(change(s,target,null),'- 09:01 一\r\n正文\r\n');
});

test('前面插行后重新匹配原文，已修改、已消失及存在歧义时拒绝覆盖',()=>{
  const s='- 08:05 原文\n', target=rows(s)[0];
  assert.equal(change('另一个段落\n'+s,target,'新内容'),'另一个段落\n- 08:05 新内容\n');
  for(const next of [s+s,'',s.replace('原文','外部变化')]) assert.throws(()=>change(next,target,null));
  assert.throws(()=>change(s.repeat(4),rows(s.repeat(4))[1],'不确定'));
});

test('有下级内容的记录禁止直接删除，独立末行可以删除',()=>{
  const s='- 08:05 父项\n  - 子项';
  assert.throws(()=>change(s,rows(s)[0],null));
  const last='首行\n- 23:58 末行';
  assert.equal(change(last,rows(last)[0],null),'首行\n');
});
