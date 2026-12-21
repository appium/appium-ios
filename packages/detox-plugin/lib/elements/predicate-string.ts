import {errors} from 'appium/driver.js';

import type {DetoxPredicate} from './types.js';

/** Attributes of a predicate string and the Detox matcher each one becomes. */
const ATTRIBUTES: Record<string, 'id' | 'label' | 'text' | 'value' | 'type' | 'traits'> = {
  id: 'id',
  identifier: 'id',
  label: 'label',
  text: 'text',
  value: 'value',
  type: 'type',
  traits: 'traits',
};

/** The accessibility traits Detox knows. */
const TRAITS = new Set([
  'none',
  'button',
  'link',
  'searchField',
  'image',
  'selected',
  'playsSound',
  'keyboardKey',
  'staticText',
  'summaryElement',
  'notEnabled',
  'updatesFrequently',
  'startsMediaSession',
  'adjustable',
  'allowsDirectInteraction',
  'causesPageTurn',
  'tabBar',
]);

/** Nesting of parentheses and NOT, so that a hostile string cannot exhaust the stack. */
const MAX_DEPTH = 64;

type Operator = 'eq' | 'ne' | 'matches' | 'beginswith' | 'endswith' | 'contains' | 'like' | 'in';

const OPERATORS: Record<string, Operator> = {
  '==': 'eq',
  '=': 'eq',
  '!=': 'ne',
  '<>': 'ne',
  matches: 'matches',
  beginswith: 'beginswith',
  endswith: 'endswith',
  contains: 'contains',
  like: 'like',
  in: 'in',
};

interface Token {
  kind: 'string' | 'word' | 'symbol' | 'modifier' | 'end';
  text: string;
  pos: number;
}

const SPACE = /\s*/y;
const TOKEN =
  /(?<string>'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(?<word>[A-Za-z_]\w*)|(?<modifier>\[[A-Za-z]*\])|(?<symbol>==|=|!=|<>|&&|\|\||!|\(|\)|\{|\}|,)/y;

/**
 * Detox matcher for a predicate string: a subset of NSPredicate that Detox can match.
 *
 * Comparisons `attribute OPERATOR 'literal'`, joined by `AND`, `OR`, `NOT` and parentheses. Attributes: `id`
 * (`identifier`), `label`, `text`, `value`, `type`, `traits`. Operators: `==`, `!=`, `MATCHES`, `BEGINSWITH`,
 * `ENDSWITH`, `CONTAINS`, `LIKE`, each with `[c]` (case-insensitive) except where Detox has no regex.
 * @throws {errors.InvalidSelectorError} If the string is not in the subset
 */
export function predicateStringToPredicate(source: string): DetoxPredicate {
  return new PredicateParser(source).parse();
}

class PredicateParser {
  private readonly tokens: Token[];
  private at = 0;
  private depth = 0;

  constructor(private readonly source: string) {
    this.tokens = tokenize(source);
  }

  parse(): DetoxPredicate {
    const predicate = this.or();
    const rest = this.peek();
    if (rest.kind !== 'end') {
      this.fail(rest, `Unexpected '${rest.text}'`);
    }
    return predicate;
  }

  private or(): DetoxPredicate {
    const parts = [this.and()];
    while (this.isWord('or') || this.isSymbol('||')) {
      this.at++;
      parts.push(this.and());
    }
    return combine('or', parts);
  }

  private and(): DetoxPredicate {
    const parts = [this.unary()];
    while (this.isWord('and') || this.isSymbol('&&')) {
      this.at++;
      parts.push(this.unary());
    }
    return combine('and', parts);
  }

  private unary(): DetoxPredicate {
    const token = this.peek();
    if (++this.depth > MAX_DEPTH) {
      this.fail(token, `The predicate is nested more than ${MAX_DEPTH} levels deep`);
    }
    try {
      if (this.isWord('not') || this.isSymbol('!')) {
        this.at++;
        return negate(this.unary());
      }
      if (this.isSymbol('(')) {
        this.at++;
        const inner = this.or();
        if (!this.isSymbol(')')) {
          this.fail(this.peek(), `Expected ')' but found '${this.peek().text}'`);
        }
        this.at++;
        return inner;
      }
      return this.comparison();
    } finally {
      this.depth--;
    }
  }

  private comparison(): DetoxPredicate {
    const attribute = this.next();
    const kind = attribute.kind === 'word' ? ATTRIBUTES[attribute.text] : undefined;
    if (!kind) {
      this.fail(
        attribute,
        `Expected an attribute (${Object.keys(ATTRIBUTES).join(', ')}) but found '${attribute.text || 'the end'}'`,
      );
    }
    const operatorToken = this.next();
    if (operatorToken.text.toLowerCase() === 'not') {
      this.fail(operatorToken, `'NOT' is only supported as a prefix, e.g. NOT (label CONTAINS 'a')`);
    }
    const operator = OPERATORS[operatorToken.text.toLowerCase()];
    if (!operator || (operatorToken.kind !== 'word' && operatorToken.kind !== 'symbol')) {
      this.fail(operatorToken, `Expected an operator but found '${operatorToken.text || 'the end'}'`);
    }
    let caseInsensitive = false;
    if (this.peek().kind === 'modifier') {
      const modifier = this.next();
      if (modifier.text.toLowerCase() !== '[c]') {
        this.fail(modifier, `Unsupported modifier '${modifier.text}': only [c] is supported`);
      }
      caseInsensitive = true;
    }
    if (operator === 'in') {
      const leaves = this.aggregate().map((value) => this.leaf(operatorToken, kind, 'eq', caseInsensitive, value));
      return combine('or', leaves);
    }
    return this.leaf(operatorToken, kind, operator, caseInsensitive, this.literal());
  }

  private literal(): string {
    const token = this.next();
    if (token.kind !== 'string') {
      this.fail(token, `Expected a quoted string but found '${token.text || 'the end'}'`);
    }
    return unquote(token.text, (message) => this.fail(token, message));
  }

  /** `{'a', 'b'}` */
  private aggregate(): string[] {
    if (!this.isSymbol('{')) {
      this.fail(this.peek(), `Expected '{' to start a list of values, e.g. {'a', 'b'}`);
    }
    this.at++;
    const values = [this.literal()];
    while (this.isSymbol(',')) {
      this.at++;
      values.push(this.literal());
    }
    if (!this.isSymbol('}')) {
      this.fail(this.peek(), `Expected ',' or '}' but found '${this.peek().text || 'the end'}'`);
    }
    this.at++;
    return values;
  }

  private leaf(
    at: Token,
    kind: (typeof ATTRIBUTES)[string],
    operator: Operator,
    caseInsensitive: boolean,
    literal: string,
  ): DetoxPredicate {
    if (kind === 'traits') {
      if (operator !== 'contains' || caseInsensitive) {
        this.fail(at, `'traits' supports CONTAINS only`);
      }
      if (!TRAITS.has(literal)) {
        this.fail(at, `Unknown trait '${literal}'. Known: ${[...TRAITS].join(', ')}`);
      }
      return {type: 'traits', value: [literal]};
    }
    if (kind === 'type' || kind === 'value') {
      if ((operator !== 'eq' && operator !== 'ne') || caseInsensitive) {
        this.fail(at, `'${kind}' supports == and != only, without [c]: Detox has no pattern for it`);
      }
      const matcher = {type: kind, value: literal};
      return operator === 'ne' ? negate(matcher) : matcher;
    }
    const plain = (operator === 'eq' || operator === 'ne') && !caseInsensitive;
    const matcher = plain
      ? {type: kind, value: literal, isRegex: false}
      : {type: kind, value: toJsRegex(operator, literal, caseInsensitive), isRegex: true};
    return operator === 'ne' ? negate(matcher) : matcher;
  }

  private peek(): Token {
    return this.tokens[this.at];
  }

  private next(): Token {
    const token = this.tokens[this.at];
    if (token.kind !== 'end') {
      this.at++;
    }
    return token;
  }

  private isWord(word: string): boolean {
    const token = this.peek();
    return token.kind === 'word' && token.text.toLowerCase() === word;
  }

  private isSymbol(symbol: string): boolean {
    const token = this.peek();
    return token.kind === 'symbol' && token.text === symbol;
  }

  private fail(token: Token, message: string): never {
    throw new errors.InvalidSelectorError(
      `Invalid predicate '${this.source.slice(0, 200)}': ${message} at position ${token.pos}`,
    );
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  for (let pos = 0; ;) {
    SPACE.lastIndex = pos;
    SPACE.exec(source);
    pos = SPACE.lastIndex;
    if (pos >= source.length) {
      break;
    }
    TOKEN.lastIndex = pos;
    const groups = TOKEN.exec(source)?.groups;
    const kind = groups && (['string', 'word', 'modifier', 'symbol'] as const).find((name) => groups[name]);
    if (!groups || !kind) {
      throw new errors.InvalidSelectorError(
        `Invalid predicate '${source.slice(0, 200)}': Unexpected '${source[pos]}' at position ${pos}`,
      );
    }
    tokens.push({kind, text: groups[kind], pos});
    pos = TOKEN.lastIndex;
  }
  tokens.push({kind: 'end', text: '', pos: source.length});
  return tokens;
}

const ESCAPES: Record<string, string> = {'\\': '\\', "'": "'", '"': '"', n: '\n', r: '\r', t: '\t'};

function unquote(quoted: string, fail: (message: string) => never): string {
  return quoted
    .slice(1, -1)
    .replace(/\\(?:([xX])([0-9a-fA-F]{2})|([uU])([0-9a-fA-F]{4})|(.))/gs, (all, x, xs, u, us, char) => {
      if (x || u) {
        return String.fromCharCode(parseInt(xs ?? us, 16));
      }
      return ESCAPES[char] ?? fail(`Unsupported escape '\\${char}'. Use '\\\\' for a backslash`);
    });
}

/** `and`/`or` of the parts (nested ones of the same kind are merged); a single part stays as it is. */
function combine(type: 'and' | 'or', parts: DetoxPredicate[]): DetoxPredicate {
  if (parts.length === 1) {
    return parts[0];
  }
  return {
    type,
    predicates: parts.flatMap((part) => (part.type === type && !part.modifiers ? part.predicates : [part])),
  };
}

/** The same matcher with the Detox `not` modifier turned on or off. */
function negate(predicate: DetoxPredicate): DetoxPredicate {
  const {modifiers, ...rest} = predicate;
  return modifiers?.includes('not') ? rest : {...rest, modifiers: ['not']};
}

/** Detox takes a JS-style `/pattern/flags` that must match the whole string. */
function toJsRegex(operator: Operator, literal: string, caseInsensitive: boolean): string {
  let body: string;
  switch (operator) {
    case 'matches':
      body = literal;
      break;
    case 'beginswith':
      body = `${escapeRegex(literal)}.*`;
      break;
    case 'endswith':
      body = `.*${escapeRegex(literal)}`;
      break;
    case 'contains':
      body = `.*${escapeRegex(literal)}.*`;
      break;
    case 'like':
      body = Array.from(literal, (char) => (char === '*' ? '.*' : char === '?' ? '.' : escapeRegex(char))).join('');
      break;
    default:
      body = escapeRegex(literal);
  }
  const dotAll = operator === 'beginswith' || operator === 'endswith' || operator === 'contains' || operator === 'like';
  return `/${body}/${caseInsensitive ? 'i' : ''}${dotAll ? 's' : ''}`;
}

function escapeRegex(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}
