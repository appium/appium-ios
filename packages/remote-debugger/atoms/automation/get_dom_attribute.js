function(){var AtomExport=(()=>{var l=Object.defineProperty;var c=Object.getOwnPropertyDescriptor;var f=Object.getOwnPropertyNames;var E=Object.prototype.hasOwnProperty;var d=(t,e)=>{for(var n in e)l(t,n,{get:e[n],enumerable:!0})},N=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let o of f(e))!E.call(t,o)&&o!==n&&l(t,o,{get:()=>e[o],enumerable:!(r=c(e,o))||r.enumerable});return t};var m=t=>N(l({},"__esModule",{value:!0}),t);var _={};d(_,{default:()=>i,isBotError:()=>u});var p=[];function u(t){return p.includes(t)}function i(t,e){if(e=e.toLowerCase(),e==="style")return O(t.style.cssText);let n=t.getAttributeNode(e);return n&&n.specified?n.value:null}var b=/[;]+(?=(?:(?:[^"]*"){2})*[^"]*$)(?=(?:(?:[^']*'){2})*[^']*$)(?=(?:[^()]*\([^()]*\))*[^()]*$)/;function O(t){let e=t.split(b),n=[];for(let o of e){let s=o.indexOf(":");if(s>0){let a=[o.slice(0,s),o.slice(s+1)];n.push(a[0].toLowerCase(),":",a[1],";")}}let r=n.join("");return r.charAt(r.length-1)===";"?r:`${r};`}return m(_);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
