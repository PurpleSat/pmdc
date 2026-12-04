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
