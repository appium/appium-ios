function(){var AtomExport=(()=>{var s=Object.defineProperty;var c=Object.getOwnPropertyDescriptor;var N=Object.getOwnPropertyNames;var f=Object.prototype.hasOwnProperty;var T=(t,e)=>{for(var i in e)s(t,i,{get:e[i],enumerable:!0})},O=(t,e,i,E)=>{if(e&&typeof e=="object"||typeof e=="function")for(let o of N(e))!f.call(t,o)&&o!==i&&s(t,o,{get:()=>e[o],enumerable:!(E=c(e,o))||E.enumerable});return t};var p=t=>O(s({},"__esModule",{value:!0}),t);var A={};T(A,{default:()=>l,isBotError:()=>u});var m=[];function u(t){return m.includes(t)}function a(t,e){return t[e]}function r(t,e){return t instanceof HTMLFormElement?t.nodeType===Node.ELEMENT_NODE&&(!e||e==="FORM"):!!t&&t.nodeType===Node.ELEMENT_NODE&&(!e||t.tagName.toUpperCase()===e)}var R=["text","search","tel","url","email","password","number"];function h(t){if(r(t,"TEXTAREA"))return!0;if(r(t,"INPUT")){let e=t.type.toLowerCase();return R.includes(e)}return g(t)}function S(t){return r(t,"INPUT")&&t.type.toLowerCase()==="file"}function n(t,e){return r(t,"INPUT")&&t.type.toLowerCase()===e}function g(t){return!!t.isContentEditable}function l(t){return(h(t)||S(t)||n(t,"range")||n(t,"date")||n(t,"month")||n(t,"week")||n(t,"time")||n(t,"datetime-local")||n(t,"color"))&&!a(t,"readOnly")}return p(A);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
