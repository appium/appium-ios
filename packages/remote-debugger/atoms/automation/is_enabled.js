function(){var AtomExport=(()=>{var l=Object.defineProperty;var a=Object.getOwnPropertyDescriptor;var c=Object.getOwnPropertyNames;var N=Object.prototype.hasOwnProperty;var f=(t,e)=>{for(var n in e)l(t,n,{get:e[n],enumerable:!0})},T=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let o of c(e))!N.call(t,o)&&o!==n&&l(t,o,{get:()=>e[o],enumerable:!(r=a(e,o))||r.enumerable});return t};var O=t=>T(l({},"__esModule",{value:!0}),t);var R={};f(R,{default:()=>s,isBotError:()=>u});var p=[];function u(t){return p.includes(t)}function E(t,e){return t[e]}function i(t,e){return t instanceof HTMLFormElement?t.nodeType===Node.ELEMENT_NODE&&(!e||e==="FORM"):!!t&&t.nodeType===Node.ELEMENT_NODE&&(!e||t.tagName.toUpperCase()===e)}var I=["BUTTON","INPUT","OPTGROUP","OPTION","SELECT","TEXTAREA"];function s(t){if(!I.some(r=>i(t,r)))return!0;if(E(t,"disabled"))return!1;if(t.parentNode&&t.parentNode.nodeType===Node.ELEMENT_NODE&&i(t,"OPTGROUP")||i(t,"OPTION"))return s(t.parentNode);let n=t;for(;n;){let r=n.parentNode;if(r&&i(r,"FIELDSET")&&E(r,"disabled")){if(!i(n,"LEGEND"))return!1;let o=n.previousElementSibling;for(;o;){if(i(o,"LEGEND"))return!1;o=o.previousElementSibling}}n=r}return!0}return O(R);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
