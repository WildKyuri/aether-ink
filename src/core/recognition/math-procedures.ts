import type Token from 'markdown-it/lib/token.mjs';
import type { Rect } from '../recognition';
import { adjacentInkRows } from './math-layout';

interface Equation {
  readonly start: number;
  readonly end: number;
  readonly left: string;
  readonly relation: string;
  readonly right: string;
}

// Existing environments, alignment marks and explicit line breaks are already structured.
const STRUCTURED = /[&$%\n]|\\\\|\\(?:begin|end|cr|tag|label|notag|nonumber|left|right|middle|not)\b/;
const RELATION = /^(?:=|[<>≤≥≈≠≡]|\\(?:approx|simeq|equiv|leq?|geq?|neq?|lt|gt)(?![a-zA-Z]))/;
const FORMAT = /\\(?:,|;|!|:| |quad\b|qquad\b)/g;
const DERIVATIVE = /\\(?:frac|dfrac)\{d\}\{d/;
const DIFFERENTIAL = /\\(?:frac|dfrac)\{d\}\{d[A-Za-z]\}|d[A-Za-z](?=[+\-)]|$)/g;

function readEquation(latex: string, start: number, end: number): Equation | undefined {
  // shortcut: long or structured rows stay intact; use a TeX parser if they need alignment.
  if (latex.length > 1_000 || STRUCTURED.test(latex)) return;
  const closing: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  const groups: string[] = [];
  let equation: Equation | undefined;
  for (let index = 0; index < latex.length; index++) {
    const char = latex[index];
    const expected = closing[char];
    if (expected) {
      groups.push(expected);
      continue;
    }
    if ('})]'.includes(char)) {
      if (groups.pop() !== char) return;
      continue;
    }
    const relation = groups.length === 0 && '\\=<>≤≥≈≠≡'.includes(char)
      ? RELATION.exec(latex.slice(index))?.[0] : undefined;
    if (relation) {
      if (equation) return; // chained relations have no single alignment point
      const left = latex.slice(0, index).trimEnd();
      const right = latex.slice(index + relation.length).trimStart();
      if (!left.trim() || !right.trim()) return;
      equation = { start, end, left, relation, right };
      index += relation.length - 1;
    } else if (char === '\\') {
      const command = /^\\(?:[a-zA-Z]+|.)/.exec(latex.slice(index))?.[0];
      if (!command) return;
      index += command.length - 1;
    }
  }
  return groups.length === 0 ? equation : undefined;
}

function compact(latex: string): string {
  // Removing a space after a control word must not turn it into a different command.
  return latex.replace(FORMAT, ' ').replace(/(\\[A-Za-z]+)\s+(?=[A-Za-z])/g, '$1\u0001').replace(/\s+/g, '');
}

function numbers(side: string): string[] {
  return side.match(/\d+(?:[.,]\d+)?/g) ?? [];
}

function variables(side: string): string {
  const symbols = side.replace(/\\[a-zA-Z]+|\\./g, '').match(/\p{L}/gu) ?? [];
  return [...new Set(symbols)].sort().join('');
}

function sharesNumber(first: string, second: string): boolean {
  const other = numbers(second);
  return numbers(first).some((number) => other.includes(number));
}

function numericReduction(first: string, second: string): boolean {
  // Detect the shape of an evaluation, never evaluate it (including deliberately wrong work).
  const number = /^-?\d+(?:[.,]\d+)?$/;
  const carry = /^(.+?)([+-][A-Za-z])?$/.exec(second);
  if (!carry || !number.test(carry[1])) return false;
  const suffix = carry[2] ?? '';
  if (suffix && !first.endsWith(suffix)) return false;
  const expression = suffix ? first.slice(0, -suffix.length) : first;
  return numbers(expression).length > 1 && /[+\-*/^]|\\(?:[dt]?frac|cdot|times|div)/.test(expression) &&
    /^[0-9.,+\-*/^{}()[\]]+$/.test(expression.replace(/\\(?:frac|dfrac|tfrac|cdot|times|div)/g, ''));
}

type Continuity = 'strong' | 'reduction';

function substitution(first: string, second: string): boolean {
  const values = new Set(second.match(/\(-?\d+(?:[.,]\d+)?\)/g) ?? []);
  const symbols = first.match(/\\[A-Za-z]+|[A-Za-z]/g) ?? [];
  return [...new Set(symbols.filter((symbol) => symbol.length === 1))].some((symbol) =>
    [...values].some((value) => first.replace(/\\[A-Za-z]+|[A-Za-z]/g, (part) => part === symbol ? value : part) === second));
}

function continuity(before: Equation, after: Equation): Continuity | undefined {
  const left = compact(before.left);
  const right = compact(before.right);
  const nextLeft = compact(after.left);
  const nextRight = compact(after.right);
  if (left === nextLeft && right === nextRight) return;

  const sameLeft = left === nextLeft;
  const sameRight = right === nextRight;
  if (sameLeft || sameRight) {
    const first = sameLeft ? right : left;
    const second = sameLeft ? nextRight : nextLeft;
    if (numericReduction(first, second)) {
      const anchor = sameLeft ? left : right;
      return before.relation === '=' && after.relation === '=' && variables(anchor)
        ? 'strong' : 'reduction';
    }
    if (substitution(first, second)) return 'strong';
    if (sharesNumber(first, second)) {
      const integral = /\\(?:int|iint)(?![A-Za-z])/;
      const quadratic = /\\(?:frac|dfrac)\{[^{}]*\\pm/;
      const product = /\\(?:cdot|times)(?![A-Za-z])/;
      // When a repeated side anchors the step, require more than reused letters or numbers.
      if (((integral.test(first) || DERIVATIVE.test(first)) &&
           variables(first.replace(DIFFERENTIAL, '')) === variables(second.replace(DIFFERENTIAL, '').replace(/\+C$/, ''))) ||
          (quadratic.test(first) && quadratic.test(second)) ||
          (product.test(first) && !product.test(second) && variables(first) === variables(second))) return 'strong';
    }
  }

  // Moving a term or a coefficient needs evidence on both sides, beyond a shared unknown.
  const unknown = variables(left);
  if (unknown.length === 1 && unknown === variables(nextLeft) &&
      sharesNumber(right, nextRight) &&
      (left.includes(nextLeft) || nextLeft.includes(left)) &&
      (sharesNumber(left, nextLeft) || sharesNumber(left, nextRight) || sharesNumber(right, nextLeft))) return 'strong';
}

function hasAdjacentBands(inkRows: readonly Rect[], rowCount: number, row: number): boolean {
  const drift = inkRows.length - rowCount;
  // Allow limited wrapping or fragmentation elsewhere. Every plausible placement of this
  // pair must still be contiguous; never choose an arbitrary match across a gap.
  if (Math.abs(drift) > 3) return false;
  const first = Math.max(0, row + Math.min(0, drift));
  const last = Math.min(inkRows.length - 2, row + Math.max(0, drift));
  if (first > last) return false;
  for (let candidate = first; candidate <= last; candidate++) {
    if (!adjacentInkRows(inkRows[candidate], inkRows[candidate + 1])) return false;
  }
  return true;
}

function anchoredRun(inkRows: readonly Rect[], rowCount: number, row: number, length: number): boolean {
  const drift = inkRows.length - rowCount;
  if (!drift || Math.abs(drift) > 3 || length < 3) return false;
  const atStart = row === 0;
  const atEnd = row + length === rowCount;
  if (!atStart && !atEnd) return false;
  const first = Math.max(0, row + Math.min(0, drift));
  const last = Math.min(inkRows.length - length, row + Math.max(0, drift));
  const fits = (start: number): boolean => inkRows.slice(start, start + length - 1)
    .every((band, index) => adjacentInkRows(band, inkRows[start + index + 1]));
  const anchor = atStart ? 0 : inkRows.length - length;
  if (anchor < first || anchor > last || !fits(anchor)) return false;
  for (let start = first; start <= last; start++) {
    if (start !== anchor && fits(start)) return false;
  }
  return true;
}

/** Adds alignment markers to an already normalized OCR region, without changing its equations. */
export function groupMathProcedures(
  markdown: string,
  tokens: readonly Pick<Token, 'type' | 'level' | 'nesting' | 'map' | 'content'>[],
  inkRows: readonly Rect[],
): string {
  const lines = markdown.split('\n');
  const rowByStart = new Map<number, number>();
  let rowCount = 0;
  for (const token of tokens) {
    if (token.level !== 0 || token.nesting < 0 || !token.map) continue;
    const [start, end] = token.map;
    rowByStart.set(start, rowCount);
    if (token.type === 'math_block') {
      // An aligned block created by this pass still occupies its original number of rows.
      const aligned = /^\\begin\{aligned\}\s*\n([\s\S]+)\n\\end\{aligned\}\s*$/.exec(token.content);
      rowCount += aligned ? 1 + (aligned[1].match(/\\\\[ \t]*\n/g)?.length ?? 0) : 1;
    } else {
      rowCount += lines.slice(start, end).filter((line) => line.trim()).length;
    }
  }

  const output: string[] = [];
  let run: Equation[] = [];
  let links: Continuity[] = [];
  let cursor = 0;
  const emit = (start: number, end: number) => {
    const eqs = run.slice(start, end);
    if (eqs.length < 2 || eqs.length > inkRows.length || !links.slice(start, end - 1).includes('strong')) return;
    for (; cursor < eqs[0].start; cursor++) output.push(lines[cursor]);
    if (output.at(-1)?.trim()) output.push('');
    const rows = eqs.map(({ left, relation, right }) => `${left} &${relation} ${right}`);
    output.push('$$', '\\begin{aligned}', rows.join(' \\\\\n'), '\\end{aligned}', '$$');
    cursor = eqs.at(-1)!.end;
    if (lines[cursor]?.trim()) output.push('');
  };
  const flush = () => {
    if (links.includes('strong')) {
      const row = rowByStart.get(run[0].start)!;
      if (anchoredRun(inkRows, rowCount, row, run.length)) {
        emit(0, run.length);
      } else {
        let start = 0;
        for (let index = 0; index < links.length; index++) {
          if (hasAdjacentBands(inkRows, rowCount, row + index)) continue;
          emit(start, index + 1);
          start = index + 1;
        }
        emit(start, run.length);
      }
    }
    run = [];
    links = [];
  };
  for (const token of tokens) {
    if (token.level !== 0 || token.nesting < 0 || !token.map) continue;
    const [start, end] = token.map;
    const equation = token.type === 'math_block' && lines[end - 1]?.trimEnd().endsWith('$$')
      ? readEquation(token.content.trim(), start, end) : undefined;
    const previous = run.at(-1);
    let link: Continuity | undefined;
    if (previous && equation && lines.slice(previous.end, start).every((line) => !line.trim())) {
      link = continuity(previous, equation);
    }
    if (!link) flush();
    if (equation) run.push(equation);
    if (link) links.push(link);
  }
  flush();
  return output.concat(lines.slice(cursor)).join('\n');
}
