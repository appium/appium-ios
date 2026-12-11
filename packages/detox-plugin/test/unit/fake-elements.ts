/** Element of the fake app; fields mirror Detox's `getAttributes` answer. */
export interface FakeElement {
  identifier?: string;
  label?: string;
  type?: string;
  text?: string;
  value?: string;
  enabled?: boolean;
  visible?: boolean;
}

/** Reply function for {@link FakeApp} that answers Detox `invoke` messages from a list of elements. */
export function elementsReply(elements: FakeElement[], base: (msg: any) => any) {
  const matches = (el: FakeElement, p: any): boolean => {
    switch (p.type) {
      case 'id':
        return el.identifier === p.value;
      case 'label':
        return el.label === p.value;
      case 'type':
        return el.type === p.value;
      default:
        throw new Error(`fake app: unsupported predicate ${JSON.stringify(p)}`);
    }
  };
  return (msg: any) => {
    if (msg.type !== 'invoke') {
      return base(msg);
    }
    const {type, action, expectation, predicate, atIndex, params} = msg.params;
    const found = elements.filter((el) => matches(el, predicate));
    const target = found[atIndex ?? 0];
    const matcher = `MATCHER(${JSON.stringify(predicate)}) AT INDEX(${atIndex ?? 0})`;
    if (found.length === 0) {
      return {type: 'testFailed', params: {details: `No elements found for “${matcher}”`}};
    }
    if (!target) {
      return {
        type: 'testFailed',
        params: {details: `Index ${atIndex} beyond bounds [0 .. ${found.length - 1}] for “${matcher}”`},
      };
    }
    if (type === 'expectation') {
      return expectation === 'toBeVisible' && target.visible === false
        ? {
            type: 'testFailed',
            params: {
              details:
                "Failed expectation: TOBEVISIBLE WITH MATCHER(...), View “<UIView: 0x1>” is not visible: View is clipped by one or more of its superviews' bounds",
            },
          }
        : {type: 'invokeResult', params: {}};
    }
    switch (action) {
      case 'getAttributes':
        return {
          type: 'invokeResult',
          params: atIndex === undefined && found.length > 1 ? {elements: found} : target,
        };
      case 'tap':
        if (target.enabled === false) {
          return {type: 'testFailed', params: {details: 'The view is not hittable'}};
        }
        return {type: 'invokeResult', params: {}};
      case 'typeText':
        target.text = (target.text ?? '') + params[0];
        return {type: 'invokeResult', params: {}};
      case 'clearText':
        target.text = '';
        return {type: 'invokeResult', params: {}};
      default:
        return {type: 'error', params: {error: `fake app: unsupported action ${action}`}};
    }
  };
}
