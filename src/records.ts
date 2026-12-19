/** Offsets refer to the exact source passed to scan(), including CRLF. */
export interface RecordLine {
  start: number;
  end: number;
  raw: string;
  before?: string;
  after?: string;
  prefix: string;
  suffix: string;
  time: string;
  text: string;
  nested: boolean;
  duplicate: boolean;
}
export interface Patch { from: number; to: number; insert: string }
export class MemoError extends Error {}
const conflict = '日记中的记录已变化或无法唯一定位。请核对原文后重试。';
const list = /^([ \t]*)(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[^\]\r\n]\][ \t]+)?/;
const time = /^(<time>)?([01]?\d|2[0-3]):([0-5]\d)(<\/time>)?([ \t]+)/i;
const marker = /([ \t]+\^[a-zA-Z0-9-]+[ \t]*|[ \t]+)$/;
const width = (s: string) => s.replace(/\t/g, '    ').length;
const unescapeText = (s: string) => s.replace(/<br\s*\/?>/gi, '\n');
function encode(text: string) {
  if (!text.trim()) throw new MemoError('请先输入记录内容。');
  return text.replace(/\r\n?|\n/g, '<br>');
}

export function scan(source: string) {
  const rows = source.split(/\r?\n/);
  const out: RecordLine[] = [];
  const seen = new Map<string, RecordLine>();
  let yaml = /^\uFEFF?---[ \t]*$/.test(rows[0]);
  let fence = '', comment = '', offset = 0;
  const levels: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i], start = offset, end = start + raw.length;
    offset = end + (source[end] === '\r' ? 2 : 1);
    if (yaml) {
      if (i > 0 && /^(---|\.\.\.)[ \t]*$/.test(raw)) yaml = false;
      continue;
    }
    const line = raw.trimStart();
    if (fence) {
      const close = line.trimEnd();
      if (close.startsWith(fence) && [...close].every(c => c === fence[0])) fence = '';
      continue;
    }
    if (comment) {
      if (line.includes(comment)) comment = '';
      continue;
    }
    if (!line) continue;
    const indent = width(raw.slice(0, raw.length - line.length));
    while (levels.length && levels[levels.length - 1] > indent) levels.pop();
    const base = levels[levels.length - 1] ?? 0;
    if (indent - base >= 4) continue;
    const bullet = list.exec(raw);
    const body = bullet ? raw.slice(bullet[0].length) : line;
    if (bullet) levels.push(width(bullet[0].replace(/\[[^\]]\]\s+$/, '')));
    if (body.startsWith('<!--') || body.startsWith('%%')) {
      const delimiter = body.startsWith('%%') ? '%%' : '-->';
      if (!body.slice(delimiter.length).includes(delimiter)) comment = delimiter;
      continue;
    }
    const open = /^(~{3,}|\x60{3,})/.exec(body);
    if (open) { fence = open[0]; continue; }
    if (!bullet) continue;
    const stamp = time.exec(body);
    if (!stamp || !!stamp[1] !== !!stamp[4]) continue;
    const prefix = bullet[0] + stamp[0];
    const content = raw.slice(prefix.length);
    const suffix = marker.exec(content)?.[0] ?? '';
    const text = unescapeText(content.slice(0, content.length - suffix.length));
    if (!text.trim()) continue;
    let j = i + 1;
    while (j < rows.length && !rows[j].trim()) j++;
    const nested = j < rows.length && width(/^[ \t]*/.exec(rows[j])![0]) > indent;
    const prev = seen.get(raw);
    if (prev) prev.duplicate = true;
    const entry: RecordLine = {
      start, end, raw, before: rows[i-1], after: rows[i+1], prefix, suffix,
      time: stamp[2].padStart(2,'0') + ':' + stamp[3], text, nested, duplicate: !!prev,
    };
    seen.set(raw,entry);
    out.push(entry);
  }
  return { entries: out, incomplete: !!(fence || yaml || comment) };
}

export function appendPatch(source: string, clock: string, text: string): Patch {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const line = '- ' + clock + ' ' + encode(text);
  const from = source.length;
  const insert = (from && !source.endsWith('\n') ? eol : '') + line + eol;
  const result = scan(source + insert);
  const last = result.entries[result.entries.length - 1];
  if (!last || last.end !== from + insert.length - eol.length)
    throw new MemoError('日记末尾无法识别为列表，请检查未闭合的代码块、属性或注释。');
  return { from, to: from, insert };
}

export function changePatch(source: string, original: RecordLine, text: string | null): Patch {
  const matches = scan(source).entries.filter(entry => entry.raw === original.raw);
  if (!matches.length || original.duplicate !== (matches.length > 1)) throw new MemoError(conflict);
  const candidates = matches.filter(m => m.before === original.before && m.after === original.after);
  const item = matches.length === 1 ? matches[0] : candidates.length === 1 ? candidates[0] : undefined;
  if (!item) throw new MemoError(conflict);
  if (text !== null) {
    return {from: item.start, to: item.end, insert: item.prefix + encode(text) + item.suffix};
  }
  if (item.nested) throw new MemoError('记录包含缩进内容，请在原日记中确认后删除。');
  const newline = source.indexOf('\n',item.end);
  return {from: item.start, to: newline < 0 ? item.end : newline + 1, insert: ''};
}

export function applyPatch(source: string, edit: Patch) {
  return source.slice(0,edit.from) + edit.insert + source.slice(edit.to);
}
