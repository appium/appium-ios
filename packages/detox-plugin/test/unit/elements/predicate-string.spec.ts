import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {locatorToPredicate} from '../../../lib/elements/index.js';

const never = {type: 'id', value: '/(?!)/', isRegex: true};
const parse = (source: string) => locatorToPredicate('-detox predicate', source);

/** What Detox does: the first match from the start of the value must span all of it (`\z` is ICU's end of input). */
function wholeMatch(jsRegex: string, text: string): boolean {
  const [, pattern, flags] = /^\/(.*)\/([a-z]*)$/s.exec(jsRegex)!;
  const match = new RegExp(pattern.replaceAll('\\z', '$'), flags).exec(text);
  return match?.index === 0 && match[0].length === text.length;
}

describe('-detox predicate', () => {
  it('maps equality to plain matchers, and the attribute aliases', () => {
    assert.deepEqual(parse("id == 'a'"), {type: 'id', value: 'a', isRegex: false});
    assert.deepEqual(parse('identifier = "a"'), {type: 'id', value: 'a', isRegex: false});
    assert.deepEqual(parse("label == 'Save'"), {type: 'label', value: 'Save', isRegex: false});
    assert.deepEqual(parse("text == 'x'"), {type: 'text', value: 'x', isRegex: false});
    assert.deepEqual(parse("value == '1'"), {type: 'value', value: '1'});
    assert.deepEqual(parse("type == 'UIButton'"), {type: 'type', value: 'UIButton'});
    assert.deepEqual(parse("traits CONTAINS 'button'"), {type: 'traits', value: ['button']});
  });

  it('unescapes the literal', () => {
    assert.equal(parse(String.raw`label == 'it\'s a \\ b'`).value, String.raw`it's a \ b`);
    assert.equal(parse(String.raw`label == "say \"hi\""`).value, 'say "hi"');
  });

  it('reads \\n, \\t and hex escapes', () => {
    assert.equal(parse(String.raw`label == 'a\nb\t\x41\u00e9'`).value, 'a\nb\tAé');
  });

  it('turns IN into OR', () => {
    const one = (value: string) => ({type: 'id', value, isRegex: false});
    assert.deepEqual(parse("id IN {'a', 'b'}"), {type: 'or', predicates: [one('a'), one('b')]});
    assert.deepEqual(parse("id IN {'a'}"), one('a'));
    assert.deepEqual(parse("type IN {'UIButton', 'UILabel'}"), {
      type: 'or',
      predicates: [{type: 'type', value: 'UIButton'}, {type: 'type', value: 'UILabel'}, never],
    });
    assert.equal((parse("id IN[c] {'a', 'b'}") as any).predicates[1].isRegex, true);
  });

  it('joins with AND, OR and NOT, merging the same kind', () => {
    const a = {type: 'id', value: 'a', isRegex: false};
    const b = {type: 'label', value: 'b', isRegex: false};
    const c = {type: 'type', value: 'UIButton'};
    assert.deepEqual(parse("id == 'a' AND label == 'b' && type == 'UIButton'"), {type: 'and', predicates: [a, b, c]});
    const either = {type: 'or', predicates: [a, {type: 'and', predicates: [b, c]}, never]};
    assert.deepEqual(parse("id == 'a' or (label == 'b' AND type == 'UIButton')"), either);
    assert.deepEqual(parse("id == 'a' OR label == 'b' AND type == 'UIButton'"), either);
    assert.deepEqual(parse("id == 'a' OR label == 'b'"), {type: 'or', predicates: [a, b]});
  });

  it('negates with the Detox `not` modifier', () => {
    const a = {type: 'id', value: 'a', isRegex: false};
    assert.deepEqual(parse("id != 'a'"), {...a, modifiers: ['not']});
    assert.deepEqual(parse("NOT id == 'a'"), {...a, modifiers: ['not']});
    assert.deepEqual(parse("!(id != 'a')"), a);
    const button = {type: 'type', value: 'UIButton'};
    assert.deepEqual(parse("NOT (id == 'a' AND type == 'UIButton')"), {
      type: 'or',
      predicates: [{...a, modifiers: ['not']}, {...button, modifiers: ['not']}, never],
    });
    assert.deepEqual(parse("type != 'UIButton'"), {type: 'type', value: 'UIButton', modifiers: ['not']});
  });

  it('negates a compound through its parts, a text too', () => {
    const not = (matcher: object) => ({...matcher, modifiers: ['not']});
    const save = {type: 'label', value: 'Save', isRegex: false};
    const ok = {type: 'label', value: 'OK', isRegex: false};
    assert.deepEqual(parse("NOT label IN {'Save', 'OK'}"), {type: 'and', predicates: [not(save), not(ok)]});
    assert.deepEqual(parse("NOT (label != 'Save' AND NOT label == 'OK')"), {type: 'or', predicates: [save, ok]});
    const text = {type: 'text', value: 'a', isRegex: false};
    const same = parse("NOT text IN {'a', 'b'}");
    assert.deepEqual(same, parse("text != 'a' AND text != 'b'"));
    assert.deepEqual(parse("NOT (text == 'a' OR label == 'Save')"), {type: 'and', predicates: [not(text), not(save)]});
    assert.deepEqual(parse("NOT (text != 'a' OR id == 'x')"), parse("text == 'a' AND id != 'x'"));
  });

  it('turns the string operators into whole-string regexes', () => {
    const regex = (source: string) => {
      const predicate = parse(source);
      assert.equal(predicate.isRegex, true);
      return predicate.value as string;
    };
    const contains = regex("label CONTAINS 'a.b'");
    assert.ok(wholeMatch(contains, 'xa.by'));
    assert.ok(wholeMatch(contains, 'a.b'));
    assert.ok(!wholeMatch(contains, 'xaxb'));
    assert.ok(wholeMatch(contains, 'line\na.b\nline'));
    const begins = regex("label BEGINSWITH 'Save'");
    assert.ok(wholeMatch(begins, 'Save as'));
    assert.ok(!wholeMatch(begins, 'Do Save'));
    const ends = regex("label ENDSWITH '(1)'");
    assert.ok(wholeMatch(ends, 'Item (1)'));
    assert.ok(!wholeMatch(ends, 'Item 1'));
    const like = regex("label LIKE 'a*b?c'");
    assert.ok(wholeMatch(like, 'aXXbYc'));
    assert.ok(!wholeMatch(like, 'abc'));
    assert.ok(!wholeMatch(like, 'aXbYcZ'));
    const matches = regex("label MATCHES '[0-9]+/[0-9]+'");
    assert.ok(wholeMatch(matches, '1/20'));
    assert.ok(!wholeMatch(matches, 'x1/20'));
  });

  it('anchors the regex, so that the first match is the whole value', () => {
    const regex = (source: string) => parse(source).value as string;
    assert.match(regex("label CONTAINS 'a'"), /^\/\^\(\?:\.\*a\.\*\)\\z\/s$/);
    assert.ok(wholeMatch(regex("label MATCHES 'Save|Save as'"), 'Save as'));
    assert.ok(wholeMatch(regex("label MATCHES 'a.b'"), 'a\nb'));
    assert.ok(!wholeMatch(regex("label MATCHES 'a'"), 'a\n'));
  });

  it('lets a backslash in LIKE make the next character itself', () => {
    const like = parse(String.raw`label LIKE 'a\\*b\\?*'`).value as string;
    assert.ok(wholeMatch(like, 'a*b?xyz'));
    assert.ok(!wholeMatch(like, 'aXb?'));
    assert.ok(wholeMatch(parse(String.raw`label LIKE 'a\\'`).value as string, 'a\\'));
  });

  it('keeps two branches of an OR that has a class, which Detox may drop', () => {
    const id = {type: 'id', value: 'a', isRegex: false};
    const button = {type: 'type', value: 'UIButton'};
    assert.deepEqual(parse("type IN {'UIButton', 'UILabel'}").predicates.slice(2), [never]);
    assert.deepEqual(parse("type == 'UIButton' OR id == 'a'"), {
      type: 'or',
      predicates: [button, id, never],
    });
    assert.deepEqual(parse("id == 'a' AND (id == 'a' OR (id == 'a' AND type == 'UIButton'))"), {
      type: 'and',
      predicates: [id, {type: 'or', predicates: [id, {type: 'and', predicates: [id, button]}, never]}],
    });
    assert.equal(parse("id IN {'a', 'b'}").predicates.length, 2);
  });

  it('does not take the names of Object.prototype for attributes or operators', () => {
    assert.throws(() => parse("constructor == 'a'"), /Expected an attribute/);
    assert.throws(() => parse("label constructor 'a'"), /Expected an operator/);
    assert.throws(() => parse("toString == 'a'"), /Expected an attribute/);
  });

  it('makes a comparison case-insensitive with [c], even an equality', () => {
    const equals = parse("label ==[c] 'Save.'").value as string;
    assert.ok(wholeMatch(equals, 'SAVE.'));
    assert.ok(!wholeMatch(equals, 'SAVEX'));
    assert.ok(wholeMatch(parse("text contains[c] 'ok'").value as string, 'Not OK!'));
    assert.deepEqual(parse("id !=[C] 'a'").modifiers, ['not']);
  });

  it('allows 64 levels of parentheses and NOT', () => {
    assert.equal(parse(`${'('.repeat(64)}label == 'a'${')'.repeat(64)}`).value, 'a');
    assert.equal(parse(`${'NOT '.repeat(64)}label == 'a'`).value, 'a');
  });

  it('is exact about what it does not support', () => {
    const rejects = (source: string, message: RegExp) =>
      assert.throws(
        () => parse(source),
        (err: Error) => err.name === 'InvalidSelectorError' && message.test(err.message),
      );
    rejects('', /Expected an attribute/);
    rejects("name == 'a'", /Expected an attribute \(id, identifier/);
    rejects('label == a', /Expected a quoted string/);
    rejects("label IN 'a'", /Expected '\{'/);
    rejects("label IN {'a' 'b'}", /Expected ',' or '\}'/);
    rejects('label IN {}', /Expected a quoted string/);
    rejects("label NOT CONTAINS 'a'", /only supported as a prefix/);
    rejects("traits IN {'button'}", /CONTAINS only/);
    rejects("label == 'a' x", /Unexpected 'x'/);
    rejects("(label == 'a'", /Expected '\)'/);
    rejects("label == 'a' AND", /Expected an attribute.*found 'the end'/);
    rejects("label ==[d] 'a'", /only \[c\]/);
    rejects("label == 'a\\q'", /Unsupported escape '\\q'/);
    rejects("label == 'a", /Unexpected '''/);
    rejects("value CONTAINS 'a'", /'value' supports == and != only/);
    rejects("type BEGINSWITH 'UI'", /'type' supports == and != only/);
    rejects("traits == 'button'", /CONTAINS only/);
    rejects("traits CONTAINS 'bold'", /Unknown trait 'bold'/);
    rejects("label MATCHES '('", /Invalid regular expression/);
    rejects(`${'('.repeat(65)}label == 'a'${')'.repeat(65)}`, /nested more than 64/);
    rejects(`${'('.repeat(100)}label == 'a'${')'.repeat(100)}`, /nested more than 64/);
    rejects(`${'NOT '.repeat(100)}label == 'a'`, /nested more than 64/);
  });
});
