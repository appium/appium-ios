function(){var AtomExport=(()=>{var l=Object.defineProperty;var a=Object.getOwnPropertyDescriptor;var c=Object.getOwnPropertyNames;var N=Object.prototype.hasOwnProperty;var T=(t,e)=>{for(var o in e)l(t,o,{get:e[o],enumerable:!0})},f=(t,e,o,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of c(e))!N.call(t,n)&&n!==o&&l(t,n,{get:()=>e[n],enumerable:!(r=a(e,n))||r.enumerable});return t};var O=t=>f(l({},"__esModule",{value:!0}),t);var h={};T(h,{default:()=>i,isBotError:()=>u});var p=[];function u(t){return p.includes(t)}function i(t,e){return e.toLowerCase()==="style"?L(t.style.cssText):t.getAttribute(e)}var d=/[;]+(?=(?:(?:[^"]*"){2})*[^"]*$)(?=(?:(?:[^']*'){2})*[^']*$)(?=(?:[^()]*\([^()]*\))*[^()]*$)/;function L(t){let e=t.split(d),o=[];for(let n of e){let s=n.indexOf(":");if(s>0){let E=[n.slice(0,s),n.slice(s+1)];o.push(E[0].toLowerCase(),":",E[1],";")}}let r=o.join("");return r.charAt(r.length-1)===";"?r:`${r};`}return O(h);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
