function(){var AtomExport=(()=>{var l=Object.defineProperty;var c=Object.getOwnPropertyDescriptor;var f=Object.getOwnPropertyNames;var E=Object.prototype.hasOwnProperty;var d=(e,t)=>{for(var o in t)l(e,o,{get:t[o],enumerable:!0})},N=(e,t,o,r)=>{if(t&&typeof t=="object"||typeof t=="function")for(let n of f(t))!E.call(e,n)&&n!==o&&l(e,n,{get:()=>t[n],enumerable:!(r=c(t,n))||r.enumerable});return e};var m=e=>N(l({},"__esModule",{value:!0}),e);var _={};d(_,{default:()=>i,isBotError:()=>u});var p=[];function u(e){return p.includes(e)}function i(e,t){return t.toLowerCase()==="style"?O(e.style.cssText):e.getAttribute(t)}var b=/[;]+(?=(?:(?:[^"]*"){2})*[^"]*$)(?=(?:(?:[^']*'){2})*[^']*$)(?=(?:[^()]*\([^()]*\))*[^()]*$)/;function O(e){let t=e.split(b),o=[];for(let n of t){let s=n.indexOf(":");if(s>0){let a=[n.slice(0,s),n.slice(s+1)];o.push(a[0].toLowerCase(),":",a[1],";")}}let r=o.join("");return r.charAt(r.length-1)===";"?r:`${r};`}return m(_);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
