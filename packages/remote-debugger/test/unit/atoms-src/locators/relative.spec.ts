import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {loadAtomsModule} from '../../helpers/atoms-module.js';
import {openPage} from '../../helpers/webkit.js';

const NAMES = [
  'above',
  'below',
  'leftOf',
  'rightOf',
  'straightAbove',
  'straightBelow',
  'straightLeftOf',
  'straightRightOf',
  'near',
];

interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

describe('atoms/src/core/locators/relative.ts', function () {
  // A 100x100 anchor at (100, 100)-(200, 200); each filter is `filter(anchorEl)(candidateEl)`.
  const ANCHOR: RectLike = {left: 100, top: 100, width: 100, height: 100};

  /** Applies `filter(anchor)` to each candidate, the elements being laid out at the given rects. */
  async function matches(filter: string, candidates: (RectLike | 'anchor')[], distance?: number): Promise<boolean[]> {
    const page = await openPage();
    const relative = await loadAtomsModule(page, ['core', 'locators', 'relative.ts'], NAMES);
    return await relative.evaluate(
      (filters, args) => {
        const makeEl = ({left, top, width, height}: RectLike) => {
          const el = document.body.appendChild(document.createElement('div'));
          el.style.cssText = `position: absolute; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px`;
          return el;
        };
        const anchor = makeEl(args.anchor);
        const matcher = filters[args.filter](anchor, ...(args.distance === undefined ? [] : [args.distance]));
        return args.candidates.map((rect) => matcher(rect === 'anchor' ? anchor : makeEl(rect)) as boolean);
      },
      {filter, candidates, distance, anchor: ANCHOR},
    );
  }

  describe('above / below / leftOf / rightOf (private helpers)', function () {
    it("above is true only for a candidate whose bottom edge is at/above the anchor's top edge", async function () {
      const candidateAbove = {left: 120, top: 0, width: 60, height: 80}; // bottom=80
      assert.deepStrictEqual(await matches('above', [candidateAbove, ANCHOR]), [true, false]);
    });

    it("below is true only for a candidate whose top edge is at/below the anchor's bottom edge", async function () {
      const candidateBelow = {left: 120, top: 220, width: 60, height: 80};
      assert.deepStrictEqual(await matches('below', [candidateBelow, ANCHOR]), [true, false]);
    });

    it("leftOf is true only for a candidate whose right edge is at/left of the anchor's left edge", async function () {
      const candidateLeft = {left: 0, top: 120, width: 80, height: 60};
      assert.deepStrictEqual(await matches('leftOf', [candidateLeft, ANCHOR]), [true, false]);
    });

    it("rightOf is true only for a candidate whose left edge is at/right of the anchor's right edge", async function () {
      const candidateRight = {left: 220, top: 120, width: 80, height: 60};
      assert.deepStrictEqual(await matches('rightOf', [candidateRight, ANCHOR]), [true, false]);
    });
  });

  describe('straightAbove / straightBelow / straightLeftOf / straightRightOf (private helpers)', function () {
    it('straightAbove additionally requires horizontal (column) overlap with the anchor', async function () {
      const aligned = {left: 120, top: 0, width: 60, height: 80}; // x: [120,180] is inside [100,200]
      const notAligned = {left: 300, top: 0, width: 60, height: 80}; // x: [300,360]
      assert.deepStrictEqual(await matches('straightAbove', [aligned, notAligned]), [true, false]);
    });

    it('straightBelow additionally requires horizontal (column) overlap with the anchor', async function () {
      const aligned = {left: 120, top: 220, width: 60, height: 80};
      const notAligned = {left: 300, top: 220, width: 60, height: 80};
      assert.deepStrictEqual(await matches('straightBelow', [aligned, notAligned]), [true, false]);
    });

    it('straightLeftOf additionally requires vertical (row) overlap with the anchor', async function () {
      const aligned = {left: 0, top: 120, width: 80, height: 60}; // y: [120,180] is inside [100,200]
      const notAligned = {left: 0, top: 300, width: 80, height: 60};
      assert.deepStrictEqual(await matches('straightLeftOf', [aligned, notAligned]), [true, false]);
    });

    it('straightRightOf additionally requires vertical (row) overlap with the anchor', async function () {
      const aligned = {left: 220, top: 120, width: 80, height: 60};
      const notAligned = {left: 220, top: 300, width: 80, height: 60};
      assert.deepStrictEqual(await matches('straightRightOf', [aligned, notAligned]), [true, false]);
    });
  });

  describe('near (private helper)', function () {
    it('is true for a candidate within the default 50px distance, false just outside it', async function () {
      // 40px gap above the anchor: within the default 50px "near" radius.
      const nearby = {left: 100, top: 20, width: 100, height: 40};
      // 60px gap above the anchor: outside the default 50px radius.
      const farAway = {left: 100, top: 0, width: 100, height: 40};
      assert.deepStrictEqual(await matches('near', [nearby, farAway]), [true, false]);
    });

    it('is never true for an element compared to itself', async function () {
      assert.deepStrictEqual(await matches('near', ['anchor']), [false]);
    });

    it('honors an explicit distance override', async function () {
      const gap60 = {left: 100, top: 0, width: 100, height: 40};
      assert.deepStrictEqual(await matches('near', [gap60], 50), [false]);
      assert.deepStrictEqual(await matches('near', [gap60], 100), [true]);
    });
  });
});
