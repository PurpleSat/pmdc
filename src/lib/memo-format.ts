export type MemoFontSize = 'sm' | 'base' | 'lg' | 'xl';
export type MemoFontColor =
  | 'default'
  | 'red'
  | 'amber'
  | 'green'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'gray';

export type MemoFormatNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: MemoFormatNode[] }
  | { type: 'italic'; children: MemoFormatNode[] }
  | { type: 'underline'; children: MemoFormatNode[] }
  | { type: 'strike'; children: MemoFormatNode[] }
  | { type: 'size'; size: MemoFontSize; children: MemoFormatNode[] }
  | { type: 'color'; color: MemoFontColor; children: MemoFormatNode[] };

const MAX_PARSE_DEPTH = 4;
const VALID_SIZES = new Set<MemoFontSize>(['sm', 'base', 'lg', 'xl']);
const VALID_COLORS = new Set<MemoFontColor>([
  'default',
  'red',
  'amber',
  'green',
  'blue',
  'purple',
  'pink',
  'gray',
]);

/**
 * 安全的纯文本轻标记解析器（不解析任何 HTML 标签，彻底免疫 XSS；线性扫描无 ReDoS）：
 * 支持 **加粗**、*倾斜*、__下划线__、~~删除线~~、[size=sm|lg|xl]...[/size]
 */
export function parseMemoFormat(input: string, depth = 0): MemoFormatNode[] {
  if (!input) return [];
  if (depth >= MAX_PARSE_DEPTH) {
    return [{ type: 'text', text: input }];
  }

  const nodes: MemoFormatNode[] = [];
  let buf = '';
  let i = 0;

  const flushBuf = () => {
    if (buf) {
      nodes.push({ type: 'text', text: buf });
      buf = '';
    }
  };

  while (i < input.length) {
    // 1. [size=sm|base|lg|xl]...[/size]
    if (input[i] === '[' && input.startsWith('[size=', i)) {
      const closeBracket = input.indexOf(']', i + 6);
      if (closeBracket !== -1 && closeBracket - (i + 6) <= 6) {
        const sizeVal = input.slice(i + 6, closeBracket) as MemoFontSize;
        if (VALID_SIZES.has(sizeVal)) {
          const endTag = input.indexOf('[/size]', closeBracket + 1);
          if (endTag !== -1) {
            flushBuf();
            const inner = input.slice(closeBracket + 1, endTag);
            nodes.push({
              type: 'size',
              size: sizeVal,
              children: parseMemoFormat(inner, depth + 1),
            });
            i = endTag + 7;
            continue;
          }
        }
      }
    }

    // 1b. [color=red|amber|green|blue|purple|pink|gray|default]...[/color]
    if (input[i] === '[' && input.startsWith('[color=', i)) {
      const closeBracket = input.indexOf(']', i + 7);
      if (closeBracket !== -1 && closeBracket - (i + 7) <= 10) {
        const colorVal = input.slice(i + 7, closeBracket) as MemoFontColor;
        if (VALID_COLORS.has(colorVal)) {
          const endTag = input.indexOf('[/color]', closeBracket + 1);
          if (endTag !== -1) {
            flushBuf();
            const inner = input.slice(closeBracket + 1, endTag);
            nodes.push({
              type: 'color',
              color: colorVal,
              children: parseMemoFormat(inner, depth + 1),
            });
            i = endTag + 8;
            continue;
          }
        }
      }
    }

    // 2. **加粗**
    if (input[i] === '*' && input[i + 1] === '*') {
      const end = input.indexOf('**', i + 2);
      if (end > i + 2) {
        flushBuf();
        nodes.push({
          type: 'bold',
          children: parseMemoFormat(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // 3. __下划线__
    if (input[i] === '_' && input[i + 1] === '_') {
      const end = input.indexOf('__', i + 2);
      if (end > i + 2) {
        flushBuf();
        nodes.push({
          type: 'underline',
          children: parseMemoFormat(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // 4. ~~删除线~~
    if (input[i] === '~' && input[i + 1] === '~') {
      const end = input.indexOf('~~', i + 2);
      if (end > i + 2) {
        flushBuf();
        nodes.push({
          type: 'strike',
          children: parseMemoFormat(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // 5. *倾斜*（避免误匹配 ** 与单行内跨段孤立星号）
    if (input[i] === '*' && input[i + 1] !== '*' && input[i + 1] !== ' ') {
      const end = input.indexOf('*', i + 1);
      if (end > i + 1 && input[end - 1] !== ' ') {
        const inner = input.slice(i + 1, end);
        if (!inner.includes('\n')) {
          flushBuf();
          nodes.push({
            type: 'italic',
            children: parseMemoFormat(inner, depth + 1),
          });
          i = end + 1;
          continue;
        }
      }
    }

    buf += input[i];
    i += 1;
  }

  flushBuf();
  return nodes;
}

function collectPlainText(nodes: MemoFormatNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') out += node.text;
    else out += collectPlainText(node.children);
  }
  return out;
}

/** 剥离轻标记符号，返回用于回复摘要与搜索匹配的纯文本 */
export function stripMemoFormatting(input: string): string {
  return collectPlainText(parseMemoFormat(input));
}

export interface EditorNodeLike {
  nodeType: number;
  nodeName: string;
  nodeValue?: string | null;
  childNodes?: ArrayLike<EditorNodeLike>;
  getAttribute?: (name: string) => string | null;
  style?: {
    fontWeight?: string;
    fontStyle?: string;
    textDecoration?: string;
    textDecorationLine?: string;
  };
}

function wrapPerLine(text: string, prefix: string, suffix: string): string {
  if (!text) return '';
  if (!text.includes('\n')) return `${prefix}${text}${suffix}`;
  return text
    .split('\n')
    .map((line) => (line ? `${prefix}${line}${suffix}` : ''))
    .join('\n');
}

function serializeChildList(nodes: ArrayLike<EditorNodeLike>): string {
  let out = '';
  const len = nodes.length;
  for (let i = 0; i < len; i++) {
    const child = nodes[i];
    const tag = child.nodeName.toUpperCase();
    const isBlock = tag === 'DIV' || tag === 'P';

    if (isBlock && out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }

    const piece = serializeNode(child);
    out += piece;

    if (isBlock && i < len - 1 && !out.endsWith('\n')) {
      out += '\n';
    }
  }
  return out;
}

function serializeNode(node: EditorNodeLike): string {
  // TEXT_NODE
  if (node.nodeType === 3) {
    return (node.nodeValue || '').replace(/\u200B/g, '');
  }
  // ELEMENT_NODE
  if (node.nodeType !== 1) {
    return '';
  }

  const tag = node.nodeName.toUpperCase();
  if (tag === 'BR') {
    return '\n';
  }

  const children = node.childNodes;
  if (!children || children.length === 0) {
    return '';
  }

  // 浏览器在空行 <div><br></div> 中只放一个 BR，避免产生多余双换行
  if (
    (tag === 'DIV' || tag === 'P') &&
    children.length === 1 &&
    children[0].nodeName.toUpperCase() === 'BR'
  ) {
    return '\n';
  }

  let inner = serializeChildList(children);
  if (!inner) return '';

  const style = node.style;
  const weight = style?.fontWeight || '';
  const deco = `${style?.textDecoration || ''} ${style?.textDecorationLine || ''}`;

  const isBold =
    tag === 'STRONG' ||
    tag === 'B' ||
    weight === 'bold' ||
    weight === '700' ||
    weight === '600';
  const isItalic =
    tag === 'EM' || tag === 'I' || style?.fontStyle === 'italic';
  const isUnderline = tag === 'U' || deco.includes('underline');
  const isStrike =
    tag === 'S' ||
    tag === 'STRIKE' ||
    tag === 'DEL' ||
    deco.includes('line-through');

  const rawSize = node.getAttribute?.('data-memo-size') as MemoFontSize | null;
  const rawColor = node.getAttribute?.('data-memo-color') as MemoFontColor | null;

  if (isBold) inner = wrapPerLine(inner, '**', '**');
  if (isItalic) inner = wrapPerLine(inner, '*', '*');
  if (isUnderline) inner = wrapPerLine(inner, '__', '__');
  if (isStrike) inner = wrapPerLine(inner, '~~', '~~');
  if (rawSize && rawSize !== 'base' && VALID_SIZES.has(rawSize)) {
    inner = `[size=${rawSize}]${inner}[/size]`;
  }
  if (rawColor && rawColor !== 'default' && VALID_COLORS.has(rawColor)) {
    inner = `[color=${rawColor}]${inner}[/color]`;
  }

  return inner;
}

/**
 * 将 contentEditable 富文本编辑区的 DOM 树无损序列化为安全纯文本轻标记，
 * 供 POST /api/memos 提交；不输出任何 HTML 标签，彻底免疫 XSS。
 */
export function serializeEditorDomToMemo(root: EditorNodeLike): string {
  if (!root || !root.childNodes) return '';
  return serializeChildList(root.childNodes)
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n+$/, '');
}
