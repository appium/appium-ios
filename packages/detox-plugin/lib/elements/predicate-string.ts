import {errors} from 'appium/driver.js';

import type {DetoxPredicate} from './types.js';

/** Attributes of a predicate string and the Detox matcher each one becomes. */
type Attribute = 'id' | 'label' | 'text' | 'value' | 'type' | 'traits';
const ATTRIBUTES = new Map<string, Attribute>(
  Object.entries({
    id: 'id',
    identifier: 'id',
    label: 'label',
    text: 'text',
    value: 'value',
    type: 'type',
    traits: 'traits',
  }),
);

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

const OPERATORS = new Map<string, Operator>(
  Object.entries({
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
  } as Record<string, Operator>),
);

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
 * `ENDSWITH`, `CONTAINS`, `LIKE`, `IN`, each with `[c]` (case-insensitive) except where Detox has no regex.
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
    return guardOrs(predicate);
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
    if (this.isWord('not') || this.isSymbol('!')) {
      return this.nested(() => {
        this.at++;
        return negate(this.unary());
      });
    }
    if (this.isSymbol('(')) {
      return this.nested(() => {
        this.at++;
        const inner = this.or();
        if (!this.isSymbol(')')) {
          this.fail(this.peek(), `Expected ')' but found '${this.peek().text || 'the end'}'`);
        }
        this.at++;
        return inner;
      });
    }
    return this.comparison();
  }

  /** Runs one level of NOT or parentheses. */
  private nested(read: () => DetoxPredicate): DetoxPredicate {
    if (++this.depth > MAX_DEPTH) {
      this.fail(this.peek(), `The predicate is nested more than ${MAX_DEPTH} levels deep`);
    }
    try {
      return read();
    } finally {
      this.depth--;
    }
  }

  private comparison(): DetoxPredicate {
    const attribute = this.next();
    const kind = attribute.kind === 'word' ? ATTRIBUTES.get(attribute.text) : undefined;
    if (!kind) {
      this.fail(
        attribute,
        `Expected an attribute (${[...ATTRIBUTES.keys()].join(', ')}) but found '${attribute.text || 'the end'}'`,
      );
    }
    const operatorToken = this.next();
    if (operatorToken.text.toLowerCase() === 'not') {
      this.fail(operatorToken, `'NOT' is only supported as a prefix, e.g. NOT (label CONTAINS 'a')`);
    }
    const operator = OPERATORS.get(operatorToken.text.toLowerCase());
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
    kind: Attribute,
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
    if (operator === 'matches') {
      try {
        new RegExp(literal);
      } catch (err) {
        this.fail(
          at,
          `Invalid regular expression '${literal}': ${(err as Error).message}${literal.includes('(?i)') ? ' (use [c] for case-insensitive)' : ''}`,
        );
      }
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

const ESCAPES = new Map([
  ['\\', '\\'],
  ["'", "'"],
  ['"', '"'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);

function unquote(quoted: string, fail: (message: string) => never): string {
  return quoted
    .slice(1, -1)
    .replace(/\\(?:([xX])([0-9a-fA-F]{2})|([uU])([0-9a-fA-F]{4})|(.))/gs, (all, x, xs, u, us, char) => {
      if (x || u) {
        return String.fromCharCode(parseInt(xs ?? us, 16));
      }
      return ESCAPES.get(char) ?? fail(`Unsupported escape '\\${char}'. Use '\\\\' for a backslash`);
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

/**
 * The matcher for NOT of this one. A compound is negated through its parts (De Morgan), because Detox applies `not` to a
 * `label` inside the matcher and an outer one would not agree with `!=`; a `text` keeps its `not` outside.
 */
function negate(predicate: DetoxPredicate): DetoxPredicate {
  const {modifiers, ...rest} = predicate;
  if (modifiers?.includes('not')) {
    return rest;
  }
  if (predicate.type === 'and' || predicate.type === 'or') {
    const predicates: DetoxPredicate[] = predicate.predicates.map(negateInside);
    return {type: predicate.type === 'and' ? 'or' : 'and', predicates};
  }
  return {...rest, modifiers: ['not']};
}

function negateInside(predicate: DetoxPredicate): DetoxPredicate {
  // A `not` of a `text` matcher is not the complement; an `or` with a branch that matches nothing has the outer one
  return predicate.type === 'text'
    ? {type: 'or', predicates: [predicate, NEVER], modifiers: ['not']}
    : negate(predicate);
}

/** Matches no value: pads an `or`, see `guardOrs`. */
const NEVER: DetoxPredicate = {type: 'id', value: '/(?!)/', isRegex: true};

function hasType(predicate: DetoxPredicate): boolean {
  return (
    predicate.type === 'type' ||
    (Array.isArray(predicate.predicates) && predicate.predicates.some(hasType)) ||
    (predicate.predicate !== undefined && hasType(predicate.predicate))
  );
}

/** Detox drops an `or` branch it cannot build (an unknown class), traps with none left, and loses the `not` with one: two never-matching ones prevent it. */
function guardOrs(predicate: DetoxPredicate): DetoxPredicate {
  if (!Array.isArray(predicate.predicates)) {
    return predicate;
  }
  const predicates: DetoxPredicate[] = predicate.predicates.map(guardOrs);
  return {
    ...predicate,
    predicates: predicate.type === 'or' && predicates.some(hasType) ? [...predicates, NEVER, NEVER] : predicates,
  };
}

/** Detox tries an unanchored pattern at every position and takes the first match (`a|ab` misses `ab`); `.` takes a new line. */
function toJsRegex(operator: Operator, literal: string, caseInsensitive: boolean): string {
  const escaped = escapeRegex(literal);
  const body = {
    matches: literal,
    beginswith: `${escaped}.*`,
    endswith: `.*${escaped}`,
    contains: `.*${escaped}.*`,
    like: likeToRegex(literal),
    eq: escaped,
    ne: escaped,
    in: escaped,
  }[operator];
  return `/^(?:${body})\\z/${caseInsensitive ? 'i' : ''}s`;
}

/** `*` and `?` are wildcards, and a backslash makes the next character itself. */
function likeToRegex(pattern: string): string {
  let regex = '';
  const chars = Array.from(pattern);
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char === '\\' && i + 1 < chars.length) {
      regex += escapeRegex(chars[++i]);
    } else {
      regex += char === '*' ? '.*' : char === '?' ? '.' : escapeRegex(char);
    }
  }
  return regex;
}

function escapeRegex(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}
