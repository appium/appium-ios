function(){var AtomExport=(()=>{var i=Object.defineProperty;var E=Object.getOwnPropertyDescriptor;var u=Object.getOwnPropertyNames;var a=Object.prototype.hasOwnProperty;var c=(t,e)=>{for(var o in e)i(t,o,{get:e[o],enumerable:!0})},N=(t,e,o,s)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of u(e))!a.call(t,n)&&n!==o&&i(t,n,{get:()=>e[n],enumerable:!(s=E(e,n))||s.enumerable});return t};var f=t=>N(i({},"__esModule",{value:!0}),t);var m={};c(m,{default:()=>r,isBotError:()=>l});var T=[];function l(t){return T.includes(t)}function r(t,e){return t[e]}return f(m);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
