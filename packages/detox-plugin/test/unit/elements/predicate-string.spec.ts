import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {locatorToPredicate} from '../../../lib/elements/index.js';

const parse = (source: string) => locatorToPredicate('-detox predicate', source);

/** Detox's rule: `/pattern/flags` must match the whole string. */
function wholeMatch(jsRegex: string, text: string): boolean {
  const [, pattern, flags] = /^\/(.*)\/([a-z]*)$/s.exec(jsRegex)!;
  return new RegExp(`^(?:${pattern})$`, flags).test(text);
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
      predicates: [
        {type: 'type', value: 'UIButton'},
        {type: 'type', value: 'UILabel'},
      ],
    });
    assert.equal((parse("id IN[c] {'a', 'b'}") as any).predicates[1].isRegex, true);
  });

  it('joins with AND, OR and NOT, merging the same kind', () => {
    const a = {type: 'id', value: 'a', isRegex: false};
    const b = {type: 'label', value: 'b', isRegex: false};
    const c = {type: 'type', value: 'UIButton'};
    assert.deepEqual(parse("id == 'a' AND label == 'b' && type == 'UIButton'"), {type: 'and', predicates: [a, b, c]});
    assert.deepEqual(parse("id == 'a' or (label == 'b' AND type == 'UIButton')"), {
      type: 'or',
      predicates: [a, {type: 'and', predicates: [b, c]}],
    });
    assert.deepEqual(parse("id == 'a' OR label == 'b' AND type == 'UIButton'"), {
      type: 'or',
      predicates: [a, {type: 'and', predicates: [b, c]}],
    });
  });

  it('negates with the Detox `not` modifier', () => {
    const a = {type: 'id', value: 'a', isRegex: false};
    assert.deepEqual(parse("id != 'a'"), {...a, modifiers: ['not']});
    assert.deepEqual(parse("NOT id == 'a'"), {...a, modifiers: ['not']});
    assert.deepEqual(parse("!(id != 'a')"), a);
    assert.deepEqual(parse("NOT (id == 'a' AND type == 'UIButton')"), {
      type: 'and',
      predicates: [a, {type: 'type', value: 'UIButton'}],
      modifiers: ['not'],
    });
    assert.deepEqual(parse("type != 'UIButton'"), {type: 'type', value: 'UIButton', modifiers: ['not']});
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

  it('makes a comparison case-insensitive with [c], even an equality', () => {
    const equals = parse("label ==[c] 'Save.'").value as string;
    assert.ok(wholeMatch(equals, 'SAVE.'));
    assert.ok(!wholeMatch(equals, 'SAVEX'));
    assert.ok(wholeMatch(parse("text contains[c] 'ok'").value as string, 'Not OK!'));
    assert.deepEqual(parse("id !=[C] 'a'").modifiers, ['not']);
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
    rejects(`${'('.repeat(100)}label == 'a'${')'.repeat(100)}`, /nested more than 64/);
    rejects(`${'NOT '.repeat(100)}label == 'a'`, /nested more than 64/);
  });
});
